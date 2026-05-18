#!/usr/bin/env bash
#
# Ежедневный бэкап SQLite через `.backup` (читает БД, не блокируя писателей).
# Хранится N последних снимков, старые ротуются.

set -euo pipefail

DB="${AFG_DB_PATH:-/mnt/anime/temp3/anime-frame-guesser/prisma/dev.db}"
BACKUP_DIR="${AFG_BACKUP_DIR:-/mnt/anime/temp3/anime-frame-guesser/prisma/backups}"
KEEP="${AFG_BACKUP_KEEP:-14}"

if [[ ! -f "${DB}" ]]; then
    echo "DB not found: ${DB}" >&2
    exit 1
fi

mkdir -p "${BACKUP_DIR}"

TS="$(date +%Y%m%d-%H%M%S)"
OUT="${BACKUP_DIR}/dev-${TS}.db"

sqlite3 "${DB}" ".backup '${OUT}'"

# gzip снимок (текстовые таблицы сжимаются хорошо).
gzip -f "${OUT}"
echo "Backup: ${OUT}.gz"

# Ротация — оставляем последние KEEP файлов.
ls -1t "${BACKUP_DIR}"/dev-*.db.gz 2>/dev/null \
    | tail -n +"$((KEEP + 1))" \
    | xargs -r rm -f --

echo "Kept last ${KEEP} backups in ${BACKUP_DIR}."
