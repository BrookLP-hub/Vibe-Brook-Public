#!/bin/sh
set -eu

DISC=${1:-1}
case "$DISC" in
  1|2|3|4) ;;
  *)
    printf '%s\n' 'Nutzung: sh run-disc.sh [1|2|3|4]' >&2
    exit 2
    ;;
esac

SCRIPT_DIR=$(dirname "$0")
CLI="$SCRIPT_DIR/cli.js"
ROMS="/storage/emulated/0/Roms/TloD roms"

if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js fehlt.' >&2
  exit 1
fi
if [ ! -f "$CLI" ]; then
  printf '%s\n' "Extractor nicht gefunden: $CLI" >&2
  exit 1
fi
if [ ! -d "$ROMS" ]; then
  printf '%s\n' "ROM-Ordner nicht gefunden: $ROMS" >&2
  exit 1
fi

NODE_MAX_OLD_SPACE_SIZE=${NODE_MAX_OLD_SPACE_SIZE:-64}
export NODE_MAX_OLD_SPACE_SIZE

exec node "$CLI" \
  --input-dir "$ROMS" \
  --output-dir "/storage/emulated/0/Roms/TloD unpacked" \
  --only "Disc $DISC" \
  --reserve-mb 1024 \
  --max-rss-mb 256 \
  --max-file-mb 2048 \
  --resume
