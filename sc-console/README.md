# sc-console

Xbox-Konsole für **Severed Chains auf Tiramisu** auf dem Homedroid — getrennt vom Hörbuch-Deployment, weil die SC-Seite ein schnell iterierendes Experimentalfeld mit Xbox-Installationen ist.

## Sicherheits- und Zuverlässigkeitsregeln

- Alle `/api/*`-Routen verlangen `Authorization: Bearer <SC_API_TOKEN>`. Die statische Web-UI enthält keine Betriebsdaten; ihr Token bleibt nur in `sessionStorage` der Browser-Session. Screenshots und Downloads verwenden ebenfalls authentifizierte Fetches.
- Standard-Bind ist `127.0.0.1`. Ein Remote-Bind erfordert ausdrücklich `SC_HOST` und `SC_API_TOKEN`. `SC_ALLOW_LOOPBACK_NO_AUTH=1` ist nur eine explizite Ausnahme für lokale Loopback-Clients.
- `/storage/emulated/0/sc-console` mit `config.json` und `autoloop.json` ist kein Download-Root mehr. Freigegeben sind nur `XboxLogs` und der ROM-Ordner.
- Die Automatik benötigt **beides**: `SC_AUTOLOOP=1` und `enabled: true` in `autoloop.json`. Der Standard ist `enabled: false`; ohne Env-Freigabe bleiben auch alte State-Werte wirkungslos. Manuelle authentifizierte Diagnoserunden sind weiterhin möglich.
- Releases verwenden nur `Tiramisu.msix`, `dev.cer` und optional `SHA256SUMS`. Ein SHA-256 aus GitHub-Asset-Metadaten oder `SHA256SUMS` ist Pflicht. Cache und Downloads werden per Hash geprüft; neue Downloads werden erst nach erfolgreicher Prüfung umbenannt.
- Poll und Rundencyklus lesen die reale Paketversion von der Konsole. Vor dem App-Start muss sie exakt dem Release entsprechen. Bei einem Mismatch wird die Ist-Version gespeichert und die Runde abgebrochen.
- `lastRun.ok` ist nur bei verifizierter Paketversion, erfolgreichem Spielstart und mindestens einer gelesenen Log-Datei `true`. Warnungen werden strukturiert in `lastRun.warnings` gespeichert.

## Funktionen

- **Xbox-Pusher**: Apps listen, Dateien browsen, pushen (ZIP mit Entpacken), Appx/MSIX installieren (`dev.cer` als Multipart-Part), Apps starten/beenden, Prozesse, TV-Screenshot, Dateien lesen/löschen. Das Xbox Device Portal verwendet Basic Auth und CSRF.
- **SC-Startdateien**: erzeugt `tiramisu_exe.txt` und `tiramisu_args.txt` für Vollstart oder `-version`-Diagnose.
- **Diagnoserunden**: Release prüfen, Assets verifiziert laden, bei neuerer Release-Version installieren, Tiramisu und Spiel starten, nach etwa 150 Sekunden beenden, Logs ziehen und eine Telegram-Kurzfassung senden.
- **Dateien**: Upload in den ROM-Ordner sowie Vorschau und Download aus `XboxLogs` und `Roms`.

## Setup auf Homedroid

- Repository: `https://github.com/BrookLP-hub/Vibe-Brook-Public`
- Startkommando: `node sc-console/server.js`
- Port: `SC_PORT`; Code-Standard `8192`, bestehendes Deployment derzeit `8191`.
- `SC_API_TOKEN`: lange Zufallszeichenkette, beispielsweise lokal mit `openssl rand -hex 32` erzeugen und als Deployment-Env setzen.
- `SC_HOST`: zunächst nicht setzen; dadurch bleibt der Dienst auf `127.0.0.1`.
- `SC_AUTOLOOP`: zunächst nicht setzen.
- Xbox-Zugang und Telegram werden über den authentifizierten Setup-Tab in der per `.gitignore` ausgeschlossenen `config.json` gespeichert. Niemals Secrets in dieses Repository committen.

Da `autoDeploy: false` ist und `redeploy` den konfigurierten `main` zieht, erst nach einem freigegebenen Merge in `main` deployen.

## Kontrollierte Inbetriebnahme

1. Nach dem Deployment `/api/autoloop/status` authentifiziert prüfen: `automaticAllowed: false` und `enabled: false`.
2. Im Startlog die Bindung an `127.0.0.1` und die gesperrte Automatik kontrollieren.
3. Eine manuelle Runde über `POST /api/autoloop/run` starten.
4. Reale Konsolenversion, `lastRun.versionVerified`, `lastRun.gameStart`, `lastRun.pulledFiles` und Warnungen prüfen.
5. Erst nach erfolgreichen manuellen Runden und ausdrücklicher Freigabe `SC_AUTOLOOP=1` sowie `enabled: true` setzen. Tunnel- und Funnel-Routen vorher gesondert prüfen.

Details und offene Risiken stehen in [HOMEDROID-HANDOFF.md](HOMEDROID-HANDOFF.md).

## Tests

Node >= 18, keine externen Abhängigkeiten:

```sh
npm test
```

Die Tests decken Auth und Bind-Defaults, Hash-Verifikation und Cache, Asset-Allowlist, Kill-Switch, reale Paketversionsprüfung sowie ehrliche Rundenergebnisse ab. Ein echter WDP-/Xbox-Integrationstest ist damit nicht ersetzt.

## Telegram

Der Autoloop **sendet nur** (`sendMessage`). Der pollende Bot lebt im Hörbuch-Deployment; derselbe Bot-Token kann senden, aber `getUpdates` nicht parallel verwenden.
