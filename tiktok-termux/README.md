# tiktok-termux

Transkribiert ein TikTok-Video direkt auf dem Handy. Das Skript loest das Video
ueber die tikwm-API auf, ffmpeg zieht die Tonspur als Mono-MP3, dann transkribiert
Mistral Voxtral das Audio mit Sprecher-Trennung (Diarisierung). Gedacht als
Kontext, wenn man TikTok-Kommentare zu einem Video auswerten will.

## Setup (Termux)

    pkg install curl ffmpeg python
    export MISTRAL_API_KEY=...    # kostenloser Key: https://console.mistral.ai

## Nutzung

    bash tt-transcribe.sh <tiktok-url> [sprachcode]
    # Beispiel:
    bash tt-transcribe.sh https://www.tiktok.com/@name/video/1234567 de

Ohne Sprachcode wird die Sprache automatisch erkannt. Wichtig: Eine gepinnte
Sprache und die automatische Erkennung schliessen sich aus (Voxtral-Fehler 422);
deshalb sendet das Skript return_language nur mit, wenn kein Sprachcode angegeben
ist.

## Hinweise

- tikwm Free-Tier: ca. 1 Anfrage pro Sekunde; bei Fehlern wiederholt das Skript mit 2 Sekunden Pause.
- Ausgabe: zeitgestempelte Segmente mit Sprecher-Label, z.B. [00:03-00:11] Sprecher 1: ...
- Kosten: ca. 0,0035 USD pro Audio-Minute.
