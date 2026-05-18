#!/usr/bin/env bash
#
# Установка systemd-таймеров для AFG (SQLite vacuum + backup).

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)"
SRC="${SCRIPT_DIR}/systemd"

sudo bash -s -- "${SRC}" <<'PRIV'
set -euo pipefail
SRC="$1"

for f in anime-sqlite-maintenance.service anime-sqlite-maintenance.timer \
         anime-sqlite-backup.service anime-sqlite-backup.timer; do
    install -o root -g root -m 644 "${SRC}/${f}" "/etc/systemd/system/${f}"
    echo "Installed /etc/systemd/system/${f}"
done

systemctl daemon-reload

systemctl enable --now anime-sqlite-maintenance.timer
systemctl enable --now anime-sqlite-backup.timer

systemctl list-timers --all | grep -E "anime-sqlite" || true
echo OK
PRIV
