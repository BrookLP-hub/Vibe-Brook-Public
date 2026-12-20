#!/data/data/com.termux/files/usr/bin/bash
# tt-transcribe - TikTok-Video mit Mistral Voxtral transkribieren (Termux)
# Nutzung: bash tt-transcribe.sh <tiktok-url> [sprachcode]
set -euo pipefail

URL="${1:?Nutzung: bash tt-transcribe.sh <tiktok-url> [sprachcode]}"
LANG_CODE="${2:-}"

for cmd in curl ffmpeg python; do
  command -v "$cmd" >/dev/null || { echo "Fehlt: pkg install curl ffmpeg python ($cmd)"; exit 1; }
done
[ -n "${MISTRAL_API_KEY:-}" ] || { echo "MISTRAL_API_KEY ist nicht gesetzt (export MISTRAL_API_KEY=...)"; exit 1; }

# 1) Video ueber tikwm aufloesen (Free-Tier ca. 1 req/s -> bei Fehlern 2x mit 2s Pause)
resp=""
for attempt in 1 2 3; do
  resp="$(curl -s --max-time 30 "https://www.tikwm.com/api/?url=${URL}&hd=1" || true)"
  if printf '%s' "$resp" | grep -q '"play"'; then
    break
  fi
  if [ "$attempt" -eq 3 ]; then
    echo "tikwm konnte das Video nicht aufloesen:"
    printf '%s' "$resp" | head -c 300
    echo
    exit 1
  fi
  sleep 2
done

video_url="$(printf '%s' "$resp" | python -c 'import json,sys; d=json.load(sys.stdin)["data"]; print(d.get("hdplay") or d.get("play"))')"

# 2) Tonspur als Mono-MP3
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -sL --max-time 120 "$video_url" -o "$tmp/raw"
ffmpeg -hide_banner -loglevel error -y -i "$tmp/raw" -vn -ac 1 -b:a 64k "$tmp/audio.mp3"

# 3) Voxtral mit Diarisierung; Sprachcode pinnen und return_language schliessen sich aus (422)
args=(-s "https://api.mistral.ai/v1/audio/transcriptions"
  -H "Authorization: Bearer ${MISTRAL_API_KEY}"
  -F "file=@${tmp}/audio.mp3"
  -F "model=voxtral-mini-transcribe-3"
  -F "timestamp_granularities[]=segment"
  -F "diarize=true")
if [ -n "$LANG_CODE" ]; then
  args+=(-F "language=${LANG_CODE}")
else
  args+=(-F "return_language=true")
fi
curl -s --max-time 600 "${args[@]}" -o "$tmp/result.json"

# 4) Sprecher-getrennte Segmente ausgeben
python - "$tmp/result.json" <<'PY'
import json, sys
try:
    with open(sys.argv[1]) as f:
        d = json.load(f)
except Exception as e:
    print("Antwort war kein JSON:", e)
    sys.exit(1)
if isinstance(d, dict) and d.get("message"):
    print("API-Fehler:", d["message"])
    sys.exit(1)
segs = (d.get("segments") or []) if isinstance(d, dict) else []
if not segs:
    print(d.get("text") if isinstance(d, dict) else d)
    sys.exit(0)
for s in segs:
    st, en = int(s.get("start", 0)), int(s.get("end", 0))
    spk = s.get("speaker", "?")
    txt = (s.get("text") or "").strip()
    print("[%02d:%02d-%02d:%02d] Sprecher %s: %s" % (st // 60, st % 60, en // 60, en % 60, spk, txt))
if isinstance(d, dict) and d.get("language"):
    print("Erkannte Sprache:", d["language"])
PY
