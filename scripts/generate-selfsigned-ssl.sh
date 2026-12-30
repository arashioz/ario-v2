#!/usr/bin/env bash
# Self-signed TLS for nginx. Enables https://<server-ip> so the browser treats the origin as
# a SECURE CONTEXT and allows navigator.geolocation (http://<ip> does not).
#
# Usage:
#   ./scripts/generate-selfsigned-ssl.sh              # CN=localhost, SAN=IP,localhost
#   ./scripts/generate-selfsigned-ssl.sh 192.168.1.10 # add your LAN/public IP to SAN
set -euo pipefail
cd "$(dirname "$0")/.."

OUT_DIR="nginx/certs/selfsigned"
IP="${1:-}"
mkdir -p "$OUT_DIR"

SAN="DNS:localhost,DNS:host.docker.internal"
if [ -n "$IP" ]; then
  SAN="$SAN,IP:$IP"
fi

CONF="$(mktemp)"
trap 'rm -f "$CONF"' EXIT
cat >"$CONF" <<EOF
[req]
default_bits = 2048
prompt = no
default_md = sha256
distinguished_name = dn
x509_extensions = v3
[dn]
CN = ario-local
[v3]
subjectAltName = $SAN
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
EOF

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$OUT_DIR/privkey.pem" \
  -out "$OUT_DIR/fullchain.pem" \
  -days 825 \
  -config "$CONF"

chmod 644 "$OUT_DIR/fullchain.pem"
chmod 600 "$OUT_DIR/privkey.pem"
echo "Wrote $OUT_DIR/fullchain.pem and privkey.pem"
echo "Enable ENABLE_HTTPS=true in .env and restart nginx (docker compose up -d nginx)."