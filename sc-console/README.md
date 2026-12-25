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

## Einmaliger Normalunpack aus den Original-BINs

`prepare-bin-unpack.js` bereitet einen vollständigen SC-Normalunpack aus den vier
Original-BINs vor. Das ist nötig, weil der eigenständige Archiv-Extractor keine
SC-Transformationen wie Engine-Overlays, CTMD-Konvertierung oder XA-Transkodierung
ausführt. Ein bloßer Merge der vier Extractor-Ausgaben ist daher kein gültiger
Severed-Chains-`files/`-Baum.

Vor der Vorbereitung den automatischen Release-Poll pausieren, damit keine Runde
während des Transfers dazwischenstartet; der manuelle Start weiter unten bleibt
möglich:

```bash
curl -sS -X POST -H 'Content-Type: application/json' \
  --data '{"enabled":false}' \
  http://127.0.0.1:8192/api/autoloop/settings
```

Aus dem Repository-Root auf dem Homedroid zuerst ohne Änderungen prüfen:

```bash
node sc-console/prepare-bin-unpack.js
```

Danach die eigentliche Vorbereitung ausführen:

```bash
node sc-console/prepare-bin-unpack.js --apply
```

Das Skript erwartet die vier Originaldateien in
`/storage/emulated/0/Roms/TloD roms` und prüft ihre exakten Namen und Grössen.
Es überträgt die BINs einzeln nach `games/severedchains/isos`, überspringt bereits
korrekt grosse Remote-Dateien und verifiziert jede Übertragung anhand der Remote-
Dateigrösse. Erst nach allen vier BINs schreibt es `files/version=0` in das
Z-Overlay und danach `use_existing_files=false` in die dortige `config.conf`.
Der Versionswert zwingt den normalen Unpacker, den bisherigen partiellen
`files/`-Baum über seinen eigenen Delete-/Rebuild-Pfad neu aufzubauen. Tiramisus
Whiteouts werden dabei durch die normalen Gast-Lösch- und Schreiboperationen
gepflegt; `_z_whiteouts.idx` soll nicht manuell gelöscht werden.

**Das Skript startet keine Runde und wechselt nicht automatisch zurück zu Direct
Mode.** Nach erfolgreichem Apply genau eine normale Runde mit ausreichend Zeit
starten und währenddessen kein Redeploy auslösen:

```bash
curl -sS http://127.0.0.1:8192/api/autoloop/status
curl -sS -X POST -H 'Content-Type: application/json' \
  --data '{"runSeconds":600}' \
  http://127.0.0.1:8192/api/autoloop/settings
curl -sS -X POST http://127.0.0.1:8192/api/autoloop/run
```

Den zuvor angezeigten `runSeconds`-Wert notieren und nach dem Normalunpack wieder
herstellen. Erst nach dem normalen Unpack Log und Zielbaum prüfen. Direktmodus erst
danach wieder aktivieren; `lastRun.ok:true` oder `gameStart:"ok"` allein gelten
nicht als Boot-Nachweis.

## Abhängigkeiten

Keine. Node >= 18.
