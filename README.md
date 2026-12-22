# Vibe-Brook-Public

Sammlung der Tools und Skripte, die ich mit Vibe fuer mein Phone-only-Setup gebaut
habe: ein Xiaomi 11T Pro als Homedroid-Server, ein Poco X6 als Alltags-Handy und
eine Xbox Series S im Dev Mode, alles hinter einem einfachen Router, ganz ohne
eigenen PC.

> **Wichtig für Coding-Agenten:** Das Zielsystem ist eine **Xbox Series S im Dev Mode**, kein Windows-PC. `C:/` oder `C:\` in Tiramisu-Logs bezeichnet zunächst einen **Gastpfad im VFS**, nicht ein Host-Laufwerk. Pfad- und Diagnoseregeln stehen verbindlich in [AGENTS.md](AGENTS.md).

## Projekte

| Projekt | Was es tut |
| --- | --- |
| [hoerbuch-debrid/](hoerbuch-debrid/) | Debrid-Downloader fuer Hoerbuecher aufs Homedroid, direkt in die Audiobookshelf-Bibliothek. Inklusive Telegram-Bot, Datei-Upload mit ROM-Sortierung und Xbox-Pusher (Dev-Mode-Apps installieren, Dateien pushen, Konsole fernsteuern) |
| [tiktok-termux/](tiktok-termux/) | TikTok-Videos direkt auf dem Handy transkribieren (Termux, tikwm, ffmpeg, Mistral Voxtral mit Sprecher-Trennung) |
| [sc-console/](sc-console/) | Authentifizierte Xbox-/Tiramisu-Diagnose mit verifizierten Release-Downloads, realer Paketversionsprüfung und standardmäßig gesperrtem Autoloop |

## Warum alles in einem oeffentlichen Repo?

Das Homedroid klont Deployments ohne GitHub-Credentials und kommt deshalb nicht an
private Repos heran. Geheimnisse (API-Keys, Tokens) liegen ausschliesslich in den
Umgebungsvariablen des Deployments bzw. in der per .gitignore ausgeschlossenen
config.json, nie im Code.

## Rechtliches

Der Downloader ist nur fuer Inhalte gedacht, zu deren Bezug du berechtigt bist
(gemeinfreie Werke, eigene Aufnahmen, lizenzierte Quellen).

Lizenz: MIT, siehe [LICENSE](LICENSE).
