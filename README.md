# Vibe-Brook-Public

Sammlung der Tools und Skripte, die ich mit Vibe fuer mein Phone-only-Setup gebaut
habe: ein Xiaomi 11T Pro als Homedroid-Server, ein Poco X6 als Alltags-Handy und
eine Xbox Series S im Dev Mode, alles hinter einem einfachen Router, ganz ohne
eigenen PC.

## Projekte

| Projekt | Was es tut |
| --- | --- |
| [hoerbuch-debrid/](hoerbuch-debrid/) | Debrid-Downloader fuer Hoerbuecher aufs Homedroid, direkt in die Audiobookshelf-Bibliothek. Inklusive Telegram-Bot, Datei-Upload mit ROM-Sortierung und Xbox-Pusher (Dev-Mode-Apps installieren, Dateien pushen, Konsole fernsteuern) |
| [tiktok-termux/](tiktok-termux/) | TikTok-Videos direkt auf dem Handy transkribieren (Termux, tikwm, ffmpeg, Mistral Voxtral mit Sprecher-Trennung) |
| [lod-archive-extractor/](lod-archive-extractor/) | Legend-of-Dragoon-BIN/CUEs sowie MRG/DEFF/BPE-Archive nacheinander und mit festem RAM-/Speicherlimit entpacken |
| [xbox-connector/](xbox-connector/) | Eigenstaendiger MCP-Connector-Prototyp fuer generische Xbox-Dev-Portal-Tools; bestehende Projekt-Tools dienen ausschliesslich als Referenz |

## CI-Standard

Die verbindliche Anleitung fuer Vibe Code Sessions und alle Projekte steht in [AGENTS.md](AGENTS.md): eigener `vibe/ci-standard-*`-Arbeitsbranch, Draft-PR zur Workflow-Ausloesung und kein Merge auf `main` ohne ausdrueckliche Meilenstein-Freigabe.

## Warum alles in einem oeffentlichen Repo?

Das Homedroid klont Deployments ohne GitHub-Credentials und kommt deshalb nicht an
private Repos heran. Geheimnisse (API-Keys, Tokens) liegen ausschliesslich in den
Umgebungsvariablen des Deployments bzw. in der per .gitignore ausgeschlossenen
config.json, nie im Code.

## Rechtliches

Der Downloader ist nur fuer Inhalte gedacht, zu deren Bezug du berechtigt bist
(gemeinfreie Werke, eigene Aufnahmen, lizenzierte Quellen).

Lizenz: MIT, siehe [LICENSE](LICENSE).
