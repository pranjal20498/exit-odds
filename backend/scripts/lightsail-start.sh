#!/usr/bin/env bash
if [ -z "${BASH_VERSION:-}" ]; then exec /usr/bin/bash "$0" "$@"; fi
set -euo pipefail
umask 077

: "${EXIT_ODDS_BUNDLE_SHA256:?}"
: "${EXIT_ODDS_PUBLIC_HOST:?}"
: "${EXIT_ODDS_RENDER_ORIGIN:?}"
[[ "$EXIT_ODDS_RENDER_ORIGIN" =~ ^https://[a-zA-Z0-9.-]+$ ]]
[[ "$EXIT_ODDS_PUBLIC_HOST" =~ ^[a-zA-Z0-9.-]+$ ]]

export DEBIAN_FRONTEND=noninteractive
install -d -m 0750 /opt/exit-odds
work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
bundle=${EXIT_ODDS_BUNDLE_PATH:-$work_dir/release.tar.gz}
if [[ -z "${EXIT_ODDS_BUNDLE_PATH:-}" ]]; then
  : "${EXIT_ODDS_BUNDLE_URL:?Set EXIT_ODDS_BUNDLE_PATH or EXIT_ODDS_BUNDLE_URL}"
  curl --proto '=https' --fail --silent --show-error --retry 5 --max-time 120 "$EXIT_ODDS_BUNDLE_URL" -o "$bundle"
fi
printf '%s  %s\n' "$EXIT_ODDS_BUNDLE_SHA256" "$bundle" | sha256sum --check --status
tar -xf "$bundle" -C /opt/exit-odds

apt-get update -q
apt-get install -qy ca-certificates caddy bzip2 curl unzip
node_version=v22.22.0
node_file="node-$node_version-linux-x64.tar.xz"
(
  cd "$work_dir"
  curl --proto '=https' --fail --silent --show-error --retry 3 "https://nodejs.org/dist/$node_version/$node_file" -O
  curl --proto '=https' --fail --silent --show-error --retry 3 "https://nodejs.org/dist/$node_version/SHASUMS256.txt" -O
  grep -F "  $node_file" SHASUMS256.txt | sha256sum --check --status
  tar -xJf "$node_file" --strip-components=1 -C /usr/local
)
mkdir -p /opt/exit-odds/solana
agave_archive=${EXIT_ODDS_AGAVE_ARCHIVE:-$work_dir/agave.tar.bz2}
if [[ -z "${EXIT_ODDS_AGAVE_ARCHIVE:-}" ]]; then
  curl --proto '=https' --fail --silent --show-error --retry 3 \
    'https://github.com/anza-xyz/agave/releases/download/v4.0.0/solana-release-x86_64-unknown-linux-gnu.tar.bz2?download=1&integrity=c839ba62' \
    -o "$agave_archive"
fi
printf '%s  %s\n' c839ba629d10edd5f99af68807dc25948fce62cd5176b56ad13e23f7562ef4f2 "$agave_archive" | sha256sum --check
tar -xjf "$agave_archive" --strip-components=1 -C /opt/exit-odds/solana

id exitodds >/dev/null 2>&1 || useradd --system --home /var/lib/exit-odds --shell /usr/sbin/nologin exitodds
install -d -o exitodds -g exitodds -m 0700 /var/lib/exit-odds
cd /opt/exit-odds/backend/api
npm ci --include=dev --no-audit --no-fund
node tools/secure-hosted-fixture.mjs
chmod -R a+rX /opt/exit-odds
chmod 0755 /opt/exit-odds
test -x /opt/exit-odds/solana/bin/solana-test-validator
if [[ ! -L /opt/exit-odds/http-current ]]; then
  ln -s /opt/exit-odds/backend/api /opt/exit-odds/http-current
fi

if [[ ! -e /var/lib/exit-odds/validator.env ]]; then
  {
    printf 'EXIT_ODDS_VENUE_SEED=%s\n' "$(openssl rand -hex 32)"
    printf 'EXIT_ODDS_NETWORK_DIR=/var/lib/exit-odds/network\n'
    printf 'EXIT_ODDS_ENABLE_PILOT=true\n'
    printf 'EXIT_ODDS_FRONTEND_ORIGIN=%s\n' "$EXIT_ODDS_RENDER_ORIGIN"
    printf 'EXIT_ODDS_API_PORT=8787\n'
    printf 'RISE_SDK_LOCALNET_ETERNAL_SO=/opt/exit-odds/venue/eternal.so\n'
    printf 'RISE_SDK_LOCALNET_EMBER_SO=/opt/exit-odds/venue/ember.so\n'
    printf 'RISE_SDK_LOCALNET_HAWKEYE_SO=/opt/exit-odds/venue/hawkeye.so\n'
    printf 'RISE_SDK_LOCALNET_FLIGHT_SO=/opt/exit-odds/venue/flight.so\n'
    printf 'RISE_SDK_LOCALNET_FLICKER_SO=/opt/exit-odds/venue/flicker.so\n'
  } > /var/lib/exit-odds/validator.env
fi
chown exitodds:exitodds /var/lib/exit-odds/validator.env
chmod 0600 /var/lib/exit-odds/validator.env

cat >/etc/systemd/system/exit-odds-validator.service <<'UNIT'
[Unit]
Description=Exit Odds isolated Phoenix exchange
After=network-online.target
Wants=network-online.target
[Service]
User=exitodds
Group=exitodds
WorkingDirectory=/opt/exit-odds/backend/api
Environment=PATH=/opt/exit-odds/solana/bin:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=/var/lib/exit-odds/validator.env
ExecStart=/usr/local/bin/npm run localnet
Restart=on-failure
RestartSec=6
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
IPAddressDeny=any
IPAddressAllow=localhost
ReadWritePaths=/var/lib/exit-odds
UMask=0077
[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/exit-odds-api.service <<'UNIT'
[Unit]
Description=Exit Odds signed-order API
After=exit-odds-validator.service
Wants=exit-odds-validator.service
[Service]
User=exitodds
Group=exitodds
WorkingDirectory=/opt/exit-odds/backend/api
ExecStart=/bin/bash -c 'while [ ! -s /var/lib/exit-odds/network/api.env ]; do sleep 1; done; source /var/lib/exit-odds/network/api.env; exec /usr/local/bin/node /opt/exit-odds/http-current/src/server.mjs'
Restart=on-failure
RestartSec=4
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
IPAddressDeny=any
IPAddressAllow=localhost
[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/caddy/Caddyfile <<CADDY
$EXIT_ODDS_PUBLIC_HOST {
  encode zstd gzip
  header {
    X-Content-Type-Options nosniff
    X-Frame-Options DENY
    Referrer-Policy strict-origin-when-cross-origin
  }
  @api path /v1/* /healthz
  handle @api {
    reverse_proxy 127.0.0.1:8787
  }
  respond 404
}
CADDY
chmod 0644 /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable --now exit-odds-validator.service exit-odds-api.service
systemctl restart caddy
