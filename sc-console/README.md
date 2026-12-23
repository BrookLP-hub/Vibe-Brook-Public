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

## MCP-Sidecar `run_autoloop`

`mcp-server.js` stellt einen separaten, abhängigkeitsfreien MCP-Server mit
genau einem Tool bereit: `run_autoloop` ohne Argumente. Das Tool ruft
ausschliesslich `POST http://127.0.0.1:<SC_CONSOLE_PORT>/api/autoloop/run` auf
und startet dadurch eine Runde im bereits laufenden sc-console. Es startet
keine zweite Autoloop-Instanz.

- `SC_MCP_TOKEN` ist Pflicht und muss mindestens 32 Zeichen lang sein. Der
  Vergleich erfolgt über SHA-256-Digests in konstanter Zeit.
- Der MCP-Listener und der sc-console-Upstream sind fest auf Loopback
  beschränkt. `SC_MCP_HOST` akzeptiert nur `127.0.0.1` oder `::1`; ein
  öffentlicher Direkt-Bind ist damit nicht konfigurierbar.
- Standardports: MCP `8193` (`SC_MCP_PORT`), sc-console `8192`
  (`SC_CONSOLE_PORT`).
- `SC_CONSOLE_TOKEN` ist optional und wird als zusätzlicher Bearer-Token an
  sc-console mitgesendet. Der Sidecar ersetzt nicht die Absicherung der
  bestehenden sc-console-API.
- Jede Ausführung schreibt `tool_start` und `tool_end` als JSONL nach
  `SC_MCP_AUDIT` (Standard: `/storage/emulated/0/sc-console/mcp-audit.jsonl`).
  Die Datei rotiert bei 1 MiB; MCP- und Upstream-Tokens werden in Antworten
  und Audit-Einträgen maskiert.

Lokaler Start ohne Deployment:

```sh
SC_MCP_TOKEN='<mindestens-32-zufaellige-zeichen>' \
SC_MCP_AUDIT=/storage/emulated/0/sc-console/mcp-audit.jsonl \
npm run start:mcp
```

MCP-Endpunkt: `POST /mcp` mit `Authorization: Bearer <SC_MCP_TOKEN>`.
Der vorhandene Homedroid-Connector wird durch diesen Code nicht verändert.
Deployment, eine Reverse-Proxy-/Connector-Umstellung und das Auslösen einer
Runde sind separate Schritte mit ausdrücklicher Freigabe.

## Telegram

Der Autoloop **sendet nur** (sendMessage). Der pollende Bot (Magnets, /xbox
Wake-on-LAN) lebt im Hörbuch-Deployment — derselbe Bot-Token kann für beides
genutzt werden, senden und getUpdates beißen sich nicht.

## Abhängigkeiten

Keine. Node >= 18.
