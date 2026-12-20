# hoerbuch-debrid

Debrid-Downloader fuer Hoerbuecher auf dem Homedroid: Der Dienst nimmt Magnet-Links
oder Hoster-Links entgegen, laesst den Debrid-Anbieter den Torrent laden, zieht die
fertigen Audiodateien auf das Handy in die Audiobookshelf-Bibliothek und stoesst
danach einen Bibliotheks-Scan an. Kurz spaeter taucht das Hoerbuch in der
Audiobookshelf-App auf.

Dazu kommen ein Telegram-Bot (Jobs vom Handy aus starten, Push-Nachricht bei
fertigem Download) und ein Xbox-Pusher (Apps und Dateien im Dev Mode der Xbox
Series S installieren bzw. pushen, Konsole fernsteuern).

Nur fuer Inhalte verwenden, zu deren Bezug du berechtigt bist (gemeinfreie Werke,
eigene Aufnahmen, lizenzierte Quellen).

## Funktionen

### Downloader
- Web-UI (Standardport 8190): Magnet oder Link einfügen, Fortschritt beobachten, Bibliotheks-Scan starten
- Anbieter: Real-Debrid (Standard), AllDebrid, TorBox (experimentell)
- Filtert nur Audiodateien (mp3, m4b, m4a, flac, ogg, opus, aac, wav); Ordnerstruktur des Torrents bleibt erhalten
- Bei mehreren Formaten im Torrent wird das beste Audioformat bevorzugt (m4b > m4a > mp3 > ...)
- Automatischer Audiobookshelf-Scan nach jedem Download
- Keine npm-Abhaengigkeiten, Node 18+ genuegt (geeignet fuer Android/Homedroid)

### Telegram-Bot (optional)
- Laeuft im selben Prozess wie der Downloader; aktiv, sobald ein Token gesetzt ist
- Magnet- oder Download-Link als Nachricht genuegt, um einen Job zu starten; bei Fertigstellung gibt es eine Push-Nachricht
- Befehle: /status, /scan, /xbox (Wake-on-LAN fuer die Xbox), /id, /help
- Dokumente bis 20 MiB (Telegram-Limit) landen im ROM-Ordner; groessere Dateien ueber die Web-UI
- Konfiguration (Token, Chat-ID, Xbox-MAC, Broadcast) ueber Umgebungsvariablen oder komfortabel ueber die Web-UI-Einstellungen; der Token wird nie zurueckgegeben

### Xbox-Pusher (Xbox Series S im Dev Mode)
- Spricht im LAN mit dem Xbox Device Portal (HTTPS, Basic Auth, selbstsigniertes Zertifikat, CSRF-Handling inklusive)
- Installiert Appx-/Msix-Dateien samt Zertifikat, mit Statusabfrage bis die Installation durch ist
- Pusht Dateien und Ordner in den LocalState eines Zielpakets; ZIP-Dateien werden auf der Konsole entpackt, die Ziel-Ordnerstruktur kann im ZIP mit angelegt werden
- Fernsteuerung: Apps starten und beenden, laufende Prozesse anzeigen, TV-Screenshot abrufen
- Zugangsdaten (Host, User, Pass) und ROM-Quellordner in den Einstellungen

### Datei-Management
- Upload beliebig grosser Dateien ueber die Web-UI in den ROM-Ordner (Mehrfachauswahl)
- ROM-Auto-Sortierung: Uploads (Web und Telegram) landen je nach Endung in System-Unterordnern (NES, SNES, N64, GB, GBC, GBA, MegaDrive, MasterSystem, GameGear, Dreamcast, PlayStation, PSP, GameCube, Wii); mehrdeutige Endungen und ZIPs bleiben im ROM-Wurzelordner
- Dateisystem-Test in der Web-UI: Ordner aus Sicht des Dienstes ansehen, inklusive Schreibbarkeit
- Dateibrowser mit Vorschau und Download: gezogene Xbox-Logs direkt als .log oder .txt aufs Handy laden

## Deployment auf dem Homedroid

1. Im Homedroid-Dashboard ein Deployment anlegen: Repository "BrookLP-hub/Vibe-Brook-Public", Branch main.
2. Startkommando: node hoerbuch-debrid/server.js, Port 8190.
3. Konfiguration ueber Umgebungsvariablen (HD_PROVIDER, HD_API_KEY, HD_OUTPUT_DIR, HD_ABS_URL, HD_ABS_TOKEN, HD_PORT, HD_CONFIG) oder config.json (Vorlage: config.example.json).

Achtung: Ein Redeploy loescht das Deployment-Verzeichnis und klont das Repository
neu. Einstellungen aus der Web-UI (Bot, Xbox-Pusher) werden deshalb persistent im
Shared-Storage gespeichert (Standard /storage/emulated/0/hoerbuch-debrid/config.json,
per HD_CONFIG aenderbar) und ueberleben ein Redeploy.

## config.json

    {
      "provider": "realdebrid",
      "apiKey": "DEIN_DEBRID_API_KEY",
      "outputDir": "/PFAD/ZUR/ABS_BIBLIOTHEK/Audiobooks",
      "absUrl": "http://127.0.0.1:13378",
      "absToken": "DEIN_AUDIOBOOKSHELF_API_TOKEN",
      "port": 8190,
      "pollMs": 10000
    }

outputDir muss genau der Ordner sein, den die Audiobookshelf-Bibliothek verwendet.
Auf dem Homedroid ist der gemeinsame Pfad fuer Dienst und Audiobookshelf
/storage/emulated/0/Audiobooks; er wird automatisch als Standard genutzt, wenn er
existiert (HD_OUTPUT_DIR/config.json ueberschreiben ihn).

- Real-Debrid-API-Key: https://real-debrid.com/apitoken
- Audiobookshelf-Token: Einstellungen, Benutzer, API-Token

## API

    POST      /api/add                  {"link": "magnet:..."}  Magnet oder Link hinzufuegen
    GET       /api/status                                         Jobs und Konfiguration
    POST      /api/scan?refresh=1                                  Bibliotheks-Scan anstossen
    GET       /api/fs?path=...                                    Dateisystem aus Sicht des Dienstes
    GET       /api/libraries                                       Audiobookshelf-Bibliotheken
    GET/POST  /api/settings                                         Bot- und Xbox-Einstellungen
    POST      /api/upload?name=...                                 Datei in den ROM-Ordner streamen
    GET       /api/download?path=...&txt=1                        Datei aus Roms/XboxLogs/Audiobooks/App-Config als Download (txt=1: als .txt)
    GET       /api/file?path=...                                   Textvorschau, bei grossen Dateien nur die letzten 64k

Alle Funktionen sind auch ueber die Web-UI erreichbar.

## Sicherheit

config.json enthaelt Geheimnisse (Debrid-Key, ABS-Token, Telegram-Token, Xbox-Pass)
und ist per .gitignore ausgeschlossen; im Deployment werden stattdessen
Umgebungsvariablen gesetzt. Die Web-UI bitte nur ueber Tailscale/Tunnel mit
Zugriffsschutz erreichen: Sie kann Bibliotheks-Scans anstossen, Dateien schreiben,
Wake-on-LAN senden und auf das Xbox Device Portal zugreifen.
