# sc-console

Xbox-Konsole für **Severed Chains auf Tiramisu** auf dem Homedroid — bewusst
getrennt vom Hörbuch-Deployment, weil die SC-Seite ein schnell iterierendes
Experimentalfeld mit unbeaufsichtigtem Autoloop ist, während die Hörbuch-Seite
stabil und familietauglich bleiben soll.

## Was drin ist

- **Xbox-Pusher**: Apps listen, Dateien browsen, pushen (ZIP mit Entpacken auf
  der Konsole), Appx/MSIX installieren (dev.cer automatisch als Multipart-Part),
  Apps starten/beenden, Prozesse, TV-Screenshot, Dateien lesen/löschen.
  Spricht mit dem Xbox Device Portal (Dev Mode, https://IP:11443, Basic Auth
  + CSRF-Token).
- **SC-Startdateien**: legt `tiramisu_exe.txt` + `tiramisu_args.txt` (full
  oder `-version`-Diagnose) sowie `.tiramisu/steam-launch-exe.txt` mit
  Working Directory Spielroot im ROM-Ordner ab; der Autoloop pusht alle drei
  automatisch nach `games/severedchains`.
- **Autoloop**: beobachtet die GitHub-Releases des Tiramisu-Forks (CI
  publiziert jeden grünen Build als Release `v<Version>` mit Tiramisu.msix +
  dev.cer). Neue Version: Assets laden, per WDP installieren, App starten,
  Spielstart über Tiramisus eigenen HTTP-Server (Port 9127,
  `POST /launch/<game>`), warten, Logs ziehen, App beenden,
  Telegram-Kurzfassung (Fault-Code, TLS-Zeile, Sessions, Reg-Index).
  Same-Version-Redeploy ist verboten und wird übersprungen; nach 3
  Fehlversuchen Autostop. Status: `GET /api/autoloop/status`,
  Runde anstoßen: `POST /api/autoloop/run`, Einstellungen:
  `POST /api/autoloop/settings` (auch per Web-UI-Karte im Xbox-Tab).
- **Log-Diagnose**: Große Pull-Logs liegen zusätzlich zur Voll datei und zum
  bisherigen 256-KiB-Tail als lückenlose `.chunk000.txt`-Sidecars vor (max.
  262144 Bytes pro Chunk, UTF-8-Grenzen bleiben intakt). Damit sind auch
  Mittel passagen über den Homedroid-Dateibrowser lesbar.
- **Dateien**: Upload in den ROM-Ordner (mit ROM-Sortierung), Vorschau
  (letzte 64k) und Download aus XboxLogs/Roms/sc-console.
- **Kontrollierter Release-Raw-Boot**: Jobmodus `sc-release-raw-boot` lädt
  `msixUrl` und `certUrl` direkt auf dem Phone, erzwingt den MSIX-SHA-256 und
  installiert über WDP. Danach läuft der vorhandene Raw-Boot mit dem unter
  `rawBoot` angegebenem JAR. `skipRawPush=true` und `expectedJarSha256` sind
  Pflicht; der Autoloop bleibt für diesen Start deaktiviert. Mit
  `skipInstallIfPresent=true` prüft der Job zuerst die exakte Release mit
  demselben Paketfamily-Fallback wie der Raw-Boot. Nur bei eindeutigem Fund
  werden Download und Installation übersprungen; bei fehlendem Fund oder
  Abfragefehler bricht er vor Download und Boot ab und nennt sichtbare
  Tiramisu-Kandidaten.
- **Session-sichere Lauf-Auswertung**: Nach dem Log-Pull schreibt der Raw-Boot
  `run-outcome.json` mit OpenGL-Stadium, Capability, Exit-Code, GC und
  Present-Markern. Dabei wird nur die letzte Tiramisu-Session ausgewertet;
  alte `hs_err`-Dateien gelten nicht als neuer Absturz. Das bisherige `ok`
  bleibt eine technische Automatisierungsaussage, kein Spielbarkeitsergebnis.
- **Inaktive GC/CPU-Vorlagen**: Unter `jobs/templates/` liegen drei
  nicht ausgeführte `.72`-Jobs mit explizitem Serial/G1 und unterschiedlicher
  CPU-Zahl. Ablauf und Erfolgskriterien stehen in der
  [Experiment-Matrix](artifacts/serial-reflections/experiment-matrix.md).

## Setup (Homedroid-Dashboard)

- Repository: `https://github.com/BrookLP-hub/Vibe-Brook-Public`
- Startkommando: `node sc-console/server.js`
- Port: 8192 (oder Env `SC_PORT`)
- Keine Secrets im Env nötig: Xbox-Zugänge + Telegram-Token/Chat-ID werden
  im Setup-Tab der Web-UI gesetzt (persistent unter
  `/storage/emulated/0/sc-console/config.json`).

## Telegram

Der Autoloop **sendet nur** (sendMessage). Der pollende Bot (Magnets, /xbox
Wake-on-LAN) lebt im Hörbuch-Deployment — derselbe Bot-Token kann für beides
genutzt werden, senden und getUpdates beißen sich nicht.

## Abhängigkeiten

Keine. Node >= 18.
