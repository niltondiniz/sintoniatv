# CI/CD — GitHub Actions → VPS

Um pull request para `main` executa os testes do app, testes do deploy e build do painel. Um push na `main` faz as mesmas verificações, instala apenas dependências de produção em uma pasta separada e envia o pacote pronto por SSH. A VPS faz backup do SQLite, troca a versão e reinicia `sintonia.service`. Se a nova versão não responder com o SHA esperado, restaura o código anterior e falha o workflow.

Não há instalação/build na VPS durante o deploy. Não são usados Docker, serviços adicionais ou tokens do GitHub na VPS para baixar código. O `.env`, banco, Caddy e certificado existentes continuam na VPS. A chave do YouTube fica somente no `.env` do servidor.

## Estrutura esperada na VPS

- Ubuntu 24.04 x86_64, Node.js 24 em `/usr/bin/node`, Python 3.12 e OpenSSH.
- Usuário/grupo `sintonia`, checkout existente em `/opt/sintonia` e serviço `sintonia.service` já funcionando.
- Banco em `/opt/sintonia/data/sintonia.sqlite`, `.env` em `/opt/sintonia/.env` com `ADMIN_PASSWORD` de pelo menos 16 caracteres e `PUBLIC_ORIGIN=https://sintoniatv.app`.
- Caddy encaminhando `sintoniatv.app` para `127.0.0.1:3000`. Não abra a porta 3000 à internet.
- As correções de `fix/deploy-producao` devem fazer parte da `main`. Esta branch de CI/CD já as incorpora.

Após a configuração:

```text
/opt/sintonia/
  .env                         # compartilhado, não vem do GitHub
  data/sintonia.sqlite         # compartilhado, não vem do GitHub
  backups/                     # cópias consistentes antes de cada deploy
  releases/<sha>-<sufixo>/      # código + painel compilado + node_modules
  current -> releases/...      # caminho usado pelo systemd
```

As versões têm links para o `.env` e `data/` compartilhados. O checkout original não é sobrescrito e permanece como opção de retorno no primeiro deploy.

## 1. Disponibilizar esta branch no GitHub

Abra um PR de `feat/cicd-vps` para `main`. Antes de fazer o merge, prepare a VPS e os secrets abaixo. O workflow só publica na `main`; o PR executa as verificações sem usar os secrets de produção.

Se você recebeu os ajustes como patch em vez de branch remota, aplique em um checkout limpo, atualizado a partir da `main`:

```sh
git fetch origin
git switch -c feat/cicd-vps origin/main
git am /caminho/sintonia-cicd.patch
git push -u origin feat/cicd-vps
```

O patch inclui também o commit das correções de produção. Se esse commit já tiver sido integrado na `main`, use `git am --skip` somente quando o Git indicar que aquele commit está vazio/já aplicado. Se houver conflito real, resolva e use `git am --continue`.

## 2. Preparar a VPS uma única vez

Execute como **root na VPS**. Faça isso a partir da branch que contém os arquivos de CI/CD (ainda não precisa estar na `main`). O checkout original é mantido; o processo que já está rodando não é reiniciado neste passo.

```sh
runuser -u sintonia -- git -C /opt/sintonia fetch origin
runuser -u sintonia -- git -C /opt/sintonia switch feat/cicd-vps
apt-get update
apt-get install -y sudo python3

# Chave exclusiva para o GitHub Actions, sem senha e sem reutilizar sua chave pessoal.
ssh-keygen -t ed25519 -f /root/sintonia-actions -C sintonia-github-actions -N ''
bash /opt/sintonia/deploy/setup-vps.sh /root/sintonia-actions.pub
```

Se o checkout tiver alterações locais, faça commit delas antes de trocar de branch. O script não executa `reset --hard`, não limpa o repositório e não mexe no firewall.

O instalador registra a chave com `restrict,command="/usr/local/sbin/sintonia-deploy"`, sem shell interativo, encaminhamento ou SCP/SFTP. Somente o comando `deploy <SHA de 40 caracteres>` é aceito; o pacote entra pelo stdin. O sudo fica limitado a `systemctl restart sintonia.service`. O receptor e a regra sudoers são instalados como root.

## 3. Configurar GitHub Actions

No GitHub: **Settings → Environments → New environment → `production`**. Em **Environment secrets**, crie:

| Secret | Valor |
|---|---|
| `VPS_HOST` | `95.182.89.182` |
| `VPS_PORT` | `22` (se o SSH usar outra porta, informe-a) |
| `VPS_SSH_KEY` | Conteúdo completo da chave privada `/root/sintonia-actions`, incluindo BEGIN/END |
| `VPS_KNOWN_HOSTS` | Linha da chave pública de host obtida pelo procedimento abaixo |

Se as opções de proteção de ambiente estiverem disponíveis no seu plano, limite o ambiente `production` à branch `main`. Não adicione aprovação manual se quiser publicação automática após o merge. O próprio workflow também restringe o deploy à `main`.

Na sessão SSH da VPS que você já verificou, obtenha o valor de `VPS_KNOWN_HOSTS`:

```sh
printf '95.182.89.182 '
cat /etc/ssh/ssh_host_ed25519_key.pub
```

O resultado deve ser **uma linha** como `95.182.89.182 ssh-ed25519 AAAA...`. Com porta diferente de 22, use `[95.182.89.182]:PORTA` no início da linha. Não obtenha a chave de host por um `ssh-keyscan` sem verificação no workflow.

Para copiar a chave privada para o secret, veja o arquivo **apenas no seu terminal**, sem colar em chat, issues ou commits:

```sh
cat /root/sintonia-actions
```

Depois de salvar o secret, remova a cópia privada da VPS:

```sh
rm /root/sintonia-actions
```

A chave pública continua em `authorized_keys`; o deploy não precisa da chave privada na VPS. Em uma rotação, instale uma nova chave, atualize o secret e remova a linha da antiga em `~sintonia/.ssh/authorized_keys`.

## 4. Fazer o primeiro deploy

Faça o merge do PR para `main`. Acompanhe **Actions → CI e deploy VPS**. Também é possível usar **Run workflow**, selecionando `main`, para repetir um deploy sem novo commit.

O fluxo é:

1. `npm ci`, `npm test`, testes do deploy, validação dos scripts e `npm run build:admin`.
2. Empacotamento sem `.env`, banco, backups ou dependências de desenvolvimento.
3. Upload SSH, validação de caminhos e do SHA, teste de inicialização com banco em memória.
4. Backup SQLite usando a API nativa de backup, incluindo o WAL, com `PRAGMA quick_check`.
5. Troca atômica de `current`, restart e verificação local por até cerca de 1 minuto.
6. Verificação HTTPS pública em `https://sintoniatv.app/api/health` com o SHA esperado.

Deploys ficam em fila e não são cancelados durante a publicação. Se, ao começar, já houver um commit mais novo na `main`, a execução antiga é ignorada. Há uma pequena interrupção das requisições durante o restart; esta versão não implementa troca sem interrupção.

Verifique na VPS:

```sh
readlink -f /opt/sintonia/current
systemctl status sintonia --no-pager
curl -fsS https://sintoniatv.app/api/health
journalctl -u sintonia -n 50 --no-pager
```

O health deve mostrar `{"ok":true,"revision":"<SHA publicado>"}`. Abra também o player e `/admin/`, confirme login e programação existente. As sessões administrativas são mantidas em memória; será necessário entrar novamente depois de um restart.

## Falhas e retorno

Falha de testes/build não acessa a VPS. Falha de upload, validação ou backup mantém a versão atual sem reiniciar. Falha após a troca restaura o link anterior, reinicia e testa a versão anterior; o workflow continua marcado como falho. Falha exclusivamente no HTTPS público marca o workflow como falho e pede inspeção do Caddy/DNS; não troca automaticamente uma versão que passou no teste local.

**Rollback automático reverte código, não o banco.** Migrações incompatíveis podem impedir a versão antiga de funcionar. Prefira migrações compatíveis com a versão anterior. O backup é para recuperação manual: não o restaure com o serviço ligado, não deixe arquivos WAL/SHM do banco novo junto de um banco restaurado e considere as gravações posteriores ao backup. Não é seguro restaurar automaticamente e descartar essas gravações.

Para voltar manualmente a uma release específica, como root, escolha um diretório real em `releases/` e use:

```sh
ls -lt /opt/sintonia/releases
# Substitua pelo diretório escolhido; confira antes de executar.
alvo=/opt/sintonia/releases/SHA-SUFIXO
test -f "$alvo/scripts/serve.cjs" && test -f "$alvo/REVISION"
runuser -u sintonia -- ln -s "$alvo" /opt/sintonia/.current-manual
runuser -u sintonia -- mv -Tf /opt/sintonia/.current-manual /opt/sintonia/current
systemctl restart sintonia
curl -fsS http://127.0.0.1:3000/api/health
```

As últimas cinco releases são mantidas (mais a imediatamente anterior, se necessário). Backups não são apagados automaticamente: monitore `du -sh /opt/sintonia/backups` e copie os backups importantes para fora da VPS antes de estabelecer uma retenção. Código pode ser reconstruído; o banco não pode ser reconstruído pelo Git.

Mudanças futuras no próprio receptor ou no instalador exigem executar `setup-vps.sh` novamente como root com uma chave pública. O deploy não substitui o script privilegiado automaticamente.

## Verificação local

```sh
npm ci
npm test
python3 -m unittest discover -s tests -p 'deploy_test.py' -v
bash -n deploy/setup-vps.sh deploy/package.sh
npm run build:admin
bash deploy/package.sh "$(git rev-parse HEAD)" /tmp/sintonia-release.tar.gz
```

Gere o pacote em Linux x86_64 com Node 24 para publicar na VPS. No GitHub esse ambiente já é escolhido pelo workflow. O teste de backup usa SQLite real com WAL; os testes de troca/rollback simulam systemd e nunca acessam a VPS.
