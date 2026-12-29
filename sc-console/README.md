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

## SCUWPP-Autoloop

- Beobachtet nicht-draft Releases `spike1-<sha>` in `BrookLP-hub/SCUWPP`,
  lädt MSIX + Zertifikat, installiert über WDP, startet die App und zieht nach
  90 Sekunden `scuwpp.log`, `jit.log` und `spike1-result.txt`.
- Nach drei aufeinanderfolgenden Fehlversuchen stoppt er automatisch.
- Status: `GET /api/scuwpp/status`; manueller Lauf: `POST /api/scuwpp/run`;
  Einstellungen: `POST /api/scuwpp/settings`.
- Die Initialisierung läuft unabhängig vom Tiramisu-Autoloop und von alten
  Einmaljobs. Die beiden Loops sperren sich gegenseitig, damit nie zwei Runden
  gleichzeitig dieselbe Xbox steuern. Der SCUWPP-Loop ist standardmäßig
  aktiviert und kann über die API deaktiviert werden.

## SCUWPP-Einmalproben

- Der Jobmodus `scuwpp-release-probes` in `jobs/pending.json` führt mehrere
  explizite SCUWPP-Release-Tags nacheinander aus. Downloads werden gegen die
  im Auftrag gepinnten SHA-256-Werte geprüft; der vorhandene FIFO-Xbox-Lock
  wird für die gesamte Folge gehalten.
- Der erste Auftrag installierte `spike4-b87a6b5` und `spike5-ab4e307`; der
  aktuelle Retry enthält nur noch Spike 4 und schließt keine Apps. Bei
  `0x80073D02` wird das Framework als bereits in Benutzung protokolliert und
  sein Redeploy übersprungen. Die Registrierung des GL-Hauptpakets entscheidet
  anschließend über die Installation. Screenshots sind nach 20 und 60 Sekunden
  vorgesehen; Spike 5 lief 30 Sekunden. Andere Framework-Fehler enthalten die
  volle Microsoft-Meldung und die laufenden Apps.
- Ergebnisse liegen in `jobs/result.json`, die Logs und Screenshots unter
  `/storage/emulated/0/XboxLogs`. Ein erfolgreich abgeschlossener Job wird in
  `scuwpp-probes-completed.json` im persistenten Verzeichnis vermerkt und bei
  einem späteren Redeploy nicht erneut installiert.
- `ok=true` bedeutet hier nur, dass Installation, Start und Log-Pull
  automatisiert abgeschlossen wurden. GL-Fehler, WASAPI-Backend, sichtbare
  Ausgabe und tatsächlich hörbarer Ton werden separat aus Markern, Logs und
  menschlicher Beobachtung bewertet.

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
