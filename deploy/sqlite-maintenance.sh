#!/usr/bin/env bash
#
# Еженедельная гигиена БД: VACUUM (физическое сжатие после удалений)
# + ANALYZE (обновление статистики планировщика).
#
# Запускать от того же пользователя, что и бэкенд (anime-frame-guesser),
# чтобы не сломать permissions на dev.db / dev.db-wal / dev.db-shm.

set -euo pipefail

DB="${AFG_DB_PATH:-/mnt/anime/temp3/anime-frame-guesser/prisma/dev.db}"

if [[ ! -f "${DB}" ]]; then
    echo "DB not found: ${DB}" >&2
    exit 1
fi

# `WAL checkpoint` сбрасывает WAL в основной файл перед VACUUM, иначе
# VACUUM может перенести только часть данных.
sqlite3 "${DB}" "PRAGMA wal_checkpoint(TRUNCATE);"
sqlite3 "${DB}" "VACUUM;"
sqlite3 "${DB}" "ANALYZE;"

echo "VACUUM/ANALYZE done. Size: $(du -h "${DB}" | cut -f1)"
