"""Simula troca de releases sem SSH, systemd ou acesso à VPS."""
import importlib.util
import io
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('receive', Path(__file__).parents[1] / 'deploy/receive.py')
receive = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(receive)
REVISION = 'a' * 40


def bundle(extra=None, revision=REVISION):
    stream = io.BytesIO()
    files = {'app/index.html': b'TV', 'dist/admin/index.html': b'admin',
             'scripts/serve.cjs': b'// test', 'server/database.cjs': b'// test',
             'package.json': b'{}', 'REVISION': revision.encode()}
    files.update(extra or {})
    with tarfile.open(fileobj=stream, mode='w:gz') as archive:
        for name, data in files.items():
            item = tarfile.TarInfo(name)
            if data is None:
                item.type = tarfile.SYMTYPE
                item.linkname = '/etc/passwd'
                archive.addfile(item)
            else:
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
    stream.seek(0)
    return stream


class SimulatedDeployer(receive.Deployer):
    def __init__(self, root):
        super().__init__(root)
        self.events = []
        self.fail_preflight = False
        self.fail_backup = False
        self.fail_health = False

    def preflight(self, release):
        self.events.append('preflight')
        if self.fail_preflight:
            raise RuntimeError('preflight')

    def backup(self):
        self.events.append('backup')
        if self.fail_backup:
            raise RuntimeError('backup')

    def restart(self):
        self.events.append('restart')

    def healthy(self, revision):
        self.events.append(('health', revision))
        return not (self.fail_health and revision == REVISION)


class DeployTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / '.env').write_text('ADMIN_PASSWORD=secret-shared-value')
        (self.root / 'data').mkdir()
        (self.root / 'data/sintonia.sqlite').write_bytes(b'unchanged database')
        # Mesmo bootstrap da VPS: current aponta para o checkout original.
        (self.root / 'current').symlink_to(self.root, target_is_directory=True)
        self.deployer = SimulatedDeployer(self.root)

    def assert_shared_preserved(self):
        self.assertEqual((self.root / '.env').read_text(), 'ADMIN_PASSWORD=secret-shared-value')
        self.assertEqual((self.root / 'data/sintonia.sqlite').read_bytes(), b'unchanged database')

    def test_success_switches_only_after_backup_and_links_shared_data(self):
        self.deployer.deploy(bundle(), REVISION)
        active = (self.root / 'current').resolve()
        self.assertNotEqual(active, self.root)
        self.assertEqual((active / 'REVISION').read_text(), REVISION)
        self.assertEqual((active / '.env').resolve(), self.root / '.env')
        self.assertEqual((active / 'data').resolve(), self.root / 'data')
        self.assertEqual(self.deployer.events, ['preflight', 'backup', 'restart', ('health', REVISION)])
        self.assert_shared_preserved()

    def test_failed_health_rolls_back_code_without_restoring_database(self):
        self.deployer.fail_health = True
        with self.assertRaisesRegex(RuntimeError, 'saúde'):
            self.deployer.deploy(bundle(), REVISION)
        self.assertEqual((self.root / 'current').resolve(), self.root)
        self.assertEqual(self.deployer.events.count('restart'), 2)
        self.assertEqual(list((self.root / 'releases').iterdir()), [])
        self.assert_shared_preserved()

    def test_failed_preflight_or_backup_does_not_restart_or_switch(self):
        for failure in ['fail_preflight', 'fail_backup']:
            with self.subTest(failure=failure):
                deployer = SimulatedDeployer(self.root)
                setattr(deployer, failure, True)
                with self.assertRaises(RuntimeError):
                    deployer.deploy(bundle(), REVISION)
                self.assertNotIn('restart', deployer.events)
                self.assertEqual((self.root / 'current').resolve(), self.root)
                self.assert_shared_preserved()

    def test_rejects_traversal_shared_files_links_and_wrong_commit(self):
        for extra in [{'../escape': b'bad'}, {'/tmp/escape': b'bad'},
                      {'.env': b'bad'}, {'data/sintonia.sqlite': b'bad'},
                      {'app/link': None}]:
            with self.subTest(extra=extra):
                with self.assertRaises(ValueError):
                    self.deployer.deploy(bundle(extra), REVISION)
                self.assertEqual((self.root / 'current').resolve(), self.root)
                self.assert_shared_preserved()
        with self.assertRaisesRegex(ValueError, 'REVISION'):
            self.deployer.deploy(bundle(revision='b' * 40), REVISION)

    def test_restricted_command_rejects_shell_and_missing_sha(self):
        for command in ['', 'bash', 'deploy main', 'deploy ' + REVISION + '; id']:
            with self.subTest(command=command), patch.dict(receive.os.environ, {'SSH_ORIGINAL_COMMAND': command}):
                with self.assertRaisesRegex(ValueError, 'somente'):
                    receive.main()

    def test_real_sqlite_backup_includes_uncheckpointed_wal(self):
        # Usa a implementação real de backup com o Node 24 do ambiente de teste.
        database = self.root / 'data/sintonia.sqlite'
        database.unlink()
        connection = sqlite3.connect(database)
        self.addCleanup(connection.close)
        connection.execute('PRAGMA journal_mode=WAL')
        connection.execute('PRAGMA wal_autocheckpoint=0')
        connection.execute('CREATE TABLE sample (value TEXT)')
        connection.execute("INSERT INTO sample VALUES ('committed in WAL')")
        connection.commit()
        self.assertTrue(Path(str(database) + '-wal').exists())
        original_run = subprocess.run

        def run_with_local_node(args, **kwargs):
            return original_run([shutil.which('node'), *args[1:]], **kwargs)

        with patch.object(receive.subprocess, 'run', side_effect=run_with_local_node):
            backup = receive.Deployer(self.root).backup()
        with sqlite3.connect(backup) as copy:
            self.assertEqual(copy.execute('SELECT value FROM sample').fetchone()[0], 'committed in WAL')
            self.assertEqual(copy.execute('PRAGMA quick_check').fetchone()[0], 'ok')


if __name__ == '__main__':
    unittest.main()
