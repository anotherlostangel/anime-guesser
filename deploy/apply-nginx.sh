#!/usr/bin/env bash
#
# Применяет deploy/nginx/anime.lorxray.ru.conf на сервере.
#
# Что делает:
#   1. Кладёт новый конфиг рядом со старым (suffix .new).
#   2. Делает таймстемп-бэкап существующего vhost (.bak.YYYYmmdd-HHMMSS).
#   3. Переименовывает .new -> рабочее имя.
#   4. nginx -t — если падает, откатывает на бэкап и выходит с ошибкой.
#   5. systemctl reload nginx.
#
# Откат вручную:
#   sudo cp /etc/nginx/sites-available/anime.lorxray.ru.bak.<ts> \
#           /etc/nginx/sites-available/anime.lorxray.ru
#   sudo nginx -t && sudo systemctl reload nginx

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
SRC="${SCRIPT_DIR}/nginx/anime.lorxray.ru.conf"
SNIPPET_SRC="${SCRIPT_DIR}/nginx/anime-security-headers.conf"
SNIPPET_DEST="/etc/nginx/snippets/anime-security-headers.conf"
DEST="/etc/nginx/sites-available/anime.lorxray.ru"
ENABLED="/etc/nginx/sites-enabled/anime.lorxray.ru"
TS="$(date +%Y%m%d-%H%M%S)"
BACKUP="${DEST}.bak.${TS}"

if [[ ! -f "${SRC}" ]]; then
    echo "ERROR: ${SRC} not found" >&2
    exit 1
fi

# Запускаем все привилегированные действия одним sudo-вызовом,
# чтобы не дёргать пароль несколько раз.
sudo bash -s -- "${SRC}" "${DEST}" "${ENABLED}" "${BACKUP}" "${SNIPPET_SRC}" "${SNIPPET_DEST}" <<'PRIV'
set -euo pipefail
SRC="$1"
DEST="$2"
ENABLED="$3"
BACKUP="$4"
SNIPPET_SRC="$5"
SNIPPET_DEST="$6"

mkdir -p "$(dirname "${SNIPPET_DEST}")"
if [[ -f "${SNIPPET_SRC}" ]]; then
    install -o root -g root -m 644 "${SNIPPET_SRC}" "${SNIPPET_DEST}"
fi

install -o root -g root -m 644 "${SRC}" "${DEST}.new"

if [[ -f "${DEST}" ]]; then
    cp -a "${DEST}" "${BACKUP}"
    echo "Backup: ${BACKUP}"
fi

mv "${DEST}.new" "${DEST}"

if [[ ! -L "${ENABLED}" && ! -e "${ENABLED}" ]]; then
    ln -s "${DEST}" "${ENABLED}"
    echo "Symlinked ${ENABLED} -> ${DEST}"
fi

if ! nginx -t; then
    echo "nginx -t FAILED — rolling back" >&2
    if [[ -f "${BACKUP}" ]]; then
        cp -a "${BACKUP}" "${DEST}"
        echo "Rolled back to ${BACKUP}"
    fi
    exit 1
fi

if systemctl is-active --quiet nginx; then
    systemctl reload nginx
else
    systemctl restart nginx
fi
echo OK
PRIV
