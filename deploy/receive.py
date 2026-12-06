#!/usr/bin/python3
"""Comando SSH restrito. Código root-owned; aplicação e releases pertencem a sintonia."""
import fcntl
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

ROOT = Path('/opt/sintonia')
SHA = re.compile(r'[a-f0-9]{40}')
ALLOWED = {'app', 'server', 'scripts', 'assets', 'dist', 'node_modules',
           'package.json', 'package-lock.json', 'REVISION'}


def unpack(archive, destination, revision):
    """Valida todo o arquivo antes de extrair; nunca aceita .env/data ou links."""
    with tarfile.open(archive, 'r:gz') as bundle:
        members = bundle.getmembers()
        if len(members) > 30000 or sum(item.size for item in members) > 512 * 1024 * 1024:
            raise ValueError('Pacote excede os limites de extração.')
        seen = set()
        for item in members:
            name = PurePosixPath(item.name)
            if (not name.parts or name.is_absolute() or '..' in name.parts
                    or name.parts[0] not in ALLOWED or name in seen
                    or not (item.isfile() or item.isdir())):
                raise ValueError('Caminho ou tipo proibido no pacote: ' + item.name)
            seen.add(name)
        bundle.extractall(destination, members=members, filter='data')
    for required in ['app/index.html', 'scripts/serve.cjs', 'server/database.cjs',
                     'dist/admin/index.html', 'package.json', 'REVISION']:
        if not (destination / required).is_file():
            raise ValueError('Arquivo obrigatório ausente: ' + required)
    if (destination / 'REVISION').read_text().strip() != revision:
        raise ValueError('REVISION não corresponde ao commit solicitado.')


class Deployer:
    def __init__(self, root=ROOT):
        self.root = root

    def restart(self):
        subprocess.run(['/usr/bin/sudo', '-n', '/usr/bin/systemctl',
                        'restart', 'sintonia.service'], check=True, timeout=60)

    def healthy(self, revision):
        # O proxy de ambiente não participa da checagem local.
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(30):
            try:
                with client.open('http://127.0.0.1:3000/api/health', timeout=2) as response:
                    data = json.load(response)
                if data.get('ok') is True and (revision is None or data.get('revision') == revision):
                    return True
            except (OSError, ValueError):
                pass
            time.sleep(1)
        return False

    def backup(self):
        folder = self.root / 'backups'
        folder.mkdir(mode=0o700, exist_ok=True)
        target = folder / (time.strftime('%Y%m%dT%H%M%S', time.gmtime()) + '-' + str(time.time_ns()) + '.sqlite')
        # A API de backup inclui as transações do WAL sem copiar um arquivo vivo.
        code = """
          const { DatabaseSync, backup } = require('node:sqlite');
          const path = require('node:path');
          process.loadEnvFile(path.join(process.argv[1], '.env'));
          const filename = process.env.SINTONIA_DATABASE_PATH || path.join(process.argv[1], 'data/sintonia.sqlite');
          const db = new DatabaseSync(filename, { readOnly: true });
          (async () => {
            try {
              await backup(db, process.argv[2]);
              const copy = new DatabaseSync(process.argv[2], { readOnly: true });
              try {
                if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('Backup inválido');
              } finally { copy.close(); }
            } finally { db.close(); }
          })().catch(error => { console.error(error.message); process.exitCode = 1; });
        """
        subprocess.run(['/usr/bin/node', '-e', code, str(self.root), str(target)],
                       cwd=self.root, check=True, timeout=120)
        print('Backup SQLite: ' + str(target), flush=True)
        return target

    def preflight(self, release):
        code = """
          process.loadEnvFile('.env');
          process.env.NODE_ENV = 'production';
          const { createDatabase } = require('./server/database.cjs');
          const { createServer } = require('./scripts/serve.cjs');
          const db = createDatabase({ filename: ':memory:' });
          createServer({ db });
          db.close();
        """
        subprocess.run(['/usr/bin/node', '-e', code], cwd=release, check=True, timeout=30)

    def switch(self, target):
        temporary = self.root / '.current-next'
        temporary.unlink(missing_ok=True)
        temporary.symlink_to(target, target_is_directory=True)
        temporary.replace(self.root / 'current')

    def deploy(self, stream, revision):
        if not SHA.fullmatch(revision):
            raise ValueError('Commit inválido.')
        current = self.root / 'current'
        if not current.is_symlink() or not current.is_dir():
            raise ValueError('Execute setup-vps.sh antes de publicar.')
        previous = current.resolve()
        releases = self.root / 'releases'
        releases.mkdir(mode=0o700, exist_ok=True)
        release = Path(tempfile.mkdtemp(prefix=revision[:12] + '-', dir=releases))
        activated = False
        try:
            archive = release / 'upload.tar.gz'
            with archive.open('wb') as output:
                received = 0
                while chunk := stream.read(1024 * 1024):
                    received += len(chunk)
                    if received > 100 * 1024 * 1024:
                        raise ValueError('Pacote comprimido excede 100 MiB.')
                    output.write(chunk)
            unpack(archive, release, revision)
            archive.unlink()
            (release / '.env').symlink_to(self.root / '.env')
            (release / 'data').symlink_to(self.root / 'data', target_is_directory=True)
            self.preflight(release)
            self.backup()
            self.switch(release)
            activated = True
            self.restart()
            if not self.healthy(revision):
                raise RuntimeError('A nova versão não passou na verificação de saúde.')
            print('Deploy concluído: ' + revision, flush=True)
            # Guarda cinco versões, incluindo a atual e a imediatamente anterior.
            keep = {release, previous}
            ordered = sorted((item for item in releases.iterdir() if item.is_dir() and not item.is_symlink()),
                             key=lambda item: item.stat().st_mtime, reverse=True)
            keep.update(ordered[:5])
            for old in ordered:
                if old not in keep:
                    try:
                        shutil.rmtree(old)
                    except OSError as error:
                        print('Não foi possível limpar release antiga: ' + str(error), file=sys.stderr)
        except BaseException:
            if activated:
                print('Falha no deploy. Restaurando o código anterior.', flush=True)
                self.switch(previous)
                try:
                    self.restart()
                    old_manifest = previous / 'REVISION'
                    old_revision = old_manifest.read_text().strip() if old_manifest.exists() else None
                    if not self.healthy(old_revision):
                        raise RuntimeError('A versão anterior também não respondeu; verifique o journal.')
                    print('Código anterior restaurado. O banco NÃO foi revertido.', flush=True)
                except Exception as error:
                    print('Falha no rollback: ' + str(error), file=sys.stderr, flush=True)
            if current.resolve() != release:
                shutil.rmtree(release)
            raise


def main():
    os.umask(0o077)
    match = re.fullmatch(r'deploy ([a-f0-9]{40})', os.environ.get('SSH_ORIGINAL_COMMAND', ''))
    if not match:
        raise ValueError('Esta chave aceita somente: deploy <SHA completo>.')
    version = subprocess.check_output(['/usr/bin/node', '-p', 'process.versions.node.split(".")[0]'], text=True).strip()
    if version != '24':
        raise ValueError('Instale Node.js 24 na VPS.')

    def interrupted(signum, frame):
        raise InterruptedError('Conexão/deploy interrompido por sinal ' + str(signum))

    for signum in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, interrupted)
    with (ROOT / '.deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        Deployer().deploy(sys.stdin.buffer, match[1])


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Deploy interrompido: ' + str(error), file=sys.stderr)
        sys.exit(1)
