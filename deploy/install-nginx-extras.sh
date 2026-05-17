#!/usr/bin/env bash
#
# Доустановка nginx-модулей и открытие портов для:
#   - brotli (libnginx-mod-http-brotli-filter / -static)
#   - HTTP/3 (требует UDP/443)
#
# Запускать перед apply-nginx.sh, если конфиг использует brotli или http3.

set -euo pipefail

sudo bash <<'PRIV'
set -euo pipefail

# 1) Brotli модули nginx.
if ! dpkg -s libnginx-mod-http-brotli-filter &>/dev/null \
   || ! dpkg -s libnginx-mod-http-brotli-static &>/dev/null; then
    apt update
    apt install -y libnginx-mod-http-brotli-filter libnginx-mod-http-brotli-static
    echo "Brotli modules installed."
else
    echo "Brotli modules already installed."
fi

# 2) UFW: открыть UDP/443 для QUIC, если ufw активен.
if command -v ufw &>/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
    if ! ufw status | grep -qE "443/udp.*ALLOW"; then
        ufw allow 443/udp
        echo "Opened 443/udp in ufw."
    else
        echo "443/udp already allowed."
    fi
fi

# 3) Проверка конфига и reload.
if nginx -t; then
    systemctl reload nginx
    echo OK
else
    echo "nginx -t failed — fix configuration and retry." >&2
    exit 1
fi
PRIV
