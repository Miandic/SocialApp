#!/usr/bin/env bash
set -euo pipefail

if [[ $EUID -ne 0 || $# -ne 1 ]]; then
    echo "Usage (as root): bash bootstrap.sh <GitHub Actions public key file>" >&2
    exit 2
fi

key=$(<"$1")
ssh-keygen -lf "$1" >/dev/null
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
docker compose version

install -d -m 700 /srv/diffract-staging
install -m 644 compose.yml compose.public.yml public.Caddyfile /srv/diffract-staging/
install -m 755 deploy.sh /usr/local/sbin/diffract-staging-deploy

if [[ ! -e /srv/diffract-staging/.env ]]; then
    (
        umask 077
        for secret in POSTGRES_PASSWORD REDIS_PASSWORD S3_SECRET_KEY JWT_SECRET; do
            printf '%s=%s\n' "$secret" "$(openssl rand -hex 32)"
        done > /srv/diffract-staging/.env
    )
fi

if ! id diffract-deploy >/dev/null 2>&1; then
    useradd --system --create-home --home-dir /var/lib/diffract-deploy --shell /bin/bash diffract-deploy
fi
install -d -o diffract-deploy -g diffract-deploy -m 700 /var/lib/diffract-deploy/.ssh
printf 'restrict,command="sudo -n /usr/local/sbin/diffract-staging-deploy" %s\n' "$key" |
    install -o diffract-deploy -g diffract-deploy -m 600 /dev/stdin /var/lib/diffract-deploy/.ssh/authorized_keys

sudo_rule=$(mktemp)
trap 'rm -f -- "$sudo_rule"' EXIT
cat > "$sudo_rule" <<'EOF'
Defaults!/usr/local/sbin/diffract-staging-deploy env_keep += "SSH_ORIGINAL_COMMAND"
diffract-deploy ALL=(root) NOPASSWD: /usr/local/sbin/diffract-staging-deploy ""
EOF
visudo -cf "$sudo_rule"
install -m 440 "$sudo_rule" /etc/sudoers.d/diffract-staging
