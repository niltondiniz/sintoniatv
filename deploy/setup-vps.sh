#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Execute como root na VPS.' >&2; exit 1; }
[[ $# -eq 1 && -f $1 ]] || { echo 'Uso: bash deploy/setup-vps.sh /caminho/chave.pub' >&2; exit 1; }
root=/opt/sintonia
public_key=$(cat "$1")
[[ $public_key =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ .*)?$ ]] || { echo 'Use uma chave pública Ed25519.' >&2; exit 1; }
[[ $public_key != *$'\n'* ]] || { echo 'Informe somente uma chave pública.' >&2; exit 1; }
ssh-keygen -lf "$1" >/dev/null
command -v python3 >/dev/null
test -x /usr/bin/sudo || { echo 'Instale sudo: apt-get install -y sudo' >&2; exit 1; }
test -x /usr/bin/node
test -f "$root/.env"
test -f "$root/data/sintonia.sqlite"
systemctl is-active --quiet sintonia.service
[[ $(uname -m) == x86_64 ]] || { echo 'Este pacote é preparado para Ubuntu x86_64.' >&2; exit 1; }
test "$(/usr/bin/node -p 'process.versions.node.split(".")[0]')" = 24
home_dir=$(getent passwd sintonia | cut -d: -f6)
test -n "$home_dir"
script_dir=$(cd "$(dirname "$0")" && pwd)

install -o root -g root -m 0755 "$script_dir/receive.py" /usr/local/sbin/sintonia-deploy
sudo_file=$(mktemp)
trap 'rm -f "$sudo_file"' EXIT
printf '%s\n' 'sintonia ALL=(root) NOPASSWD: /usr/bin/systemctl restart sintonia.service' > "$sudo_file"
visudo -cf "$sudo_file"
install -o root -g root -m 0440 "$sudo_file" /etc/sudoers.d/sintonia-deploy

install -d -o sintonia -g sintonia -m 0700 "$home_dir/.ssh" "$root/releases" "$root/backups"
touch "$home_dir/.ssh/authorized_keys"
key_type_and_data=$(printf '%s\n' "$public_key" | cut -d' ' -f1,2)
if ! grep -Fq "$key_type_and_data" "$home_dir/.ssh/authorized_keys"; then
  printf 'restrict,command="/usr/local/sbin/sintonia-deploy" %s\n' "$public_key" >> "$home_dir/.ssh/authorized_keys"
else
  grep -F "$key_type_and_data" "$home_dir/.ssh/authorized_keys" | grep -Fq 'restrict,command="/usr/local/sbin/sintonia-deploy"' || {
    echo 'Essa chave já existe sem a restrição esperada. Use uma chave nova exclusiva para CI/CD.' >&2; exit 1;
  }
fi
chown sintonia:sintonia "$home_dir/.ssh/authorized_keys"
chmod 0600 "$home_dir/.ssh/authorized_keys" "$root/.env"

# O primeiro alvo é o checkout já em produção. Não move nem modifica seus arquivos.
if [[ ! -e $root/current && ! -L $root/current ]]; then
  runuser -u sintonia -- ln -s "$root" "$root/current"
fi
[[ -L $root/current && -d $root/current ]] || { echo 'current deve ser um link válido.' >&2; exit 1; }
install -d -m 0755 /etc/systemd/system/sintonia.service.d
cat > /etc/systemd/system/sintonia.service.d/deploy.conf <<'UNIT'
[Service]
WorkingDirectory=/opt/sintonia/current
ExecStart=
ExecStart=/usr/bin/node /opt/sintonia/current/scripts/serve.cjs
Environment=NODE_ENV=production
Environment=TV_HOST=127.0.0.1
Environment=TV_PORT=3000
UNIT
systemctl daemon-reload
# A mudança de caminho valerá no próximo deploy; o processo atual continua atendendo.
echo 'VPS preparada. Configure os secrets do GitHub e execute o workflow.'
