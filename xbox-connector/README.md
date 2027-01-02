# vibe-xbox-connector

Eigenstaendiger MCP-Connector-Prototyp fuer eine spaetere gehostete Vibe-Code-Session. Der Connector spricht generisch mit dem Xbox Device Portal (WDP) und enthaelt keine Projektlogik aus Hoerbuch-, Severed-Chains-, DW1-, SCUWPP- oder Tiramisu-Projekten.

## Verbindliche Roadmap

**Phase 1 — dieser Stand:** lokaler Prototyp mit eigenem WDP-Client, statischen MCP-Tools, Loopback-Listener, Bearer-Auth und ausschliesslich Mock-basierten Tests.

**Phase 2 — ausdrücklich noch zu implementieren:** Produktiv-Haertung, HTTPS-Transport, Reverse Proxy beziehungsweise Tunnel, Homedroid-Deployment und Registrierung als benutzereigener Custom Connector in Vibe. Dabei werden Credential-Scope, Rate Limits, Lockout, Zertifikats-Pinning und die Freigabemodelle fuer Lese- und Schreib-Tools festgelegt.

**Phase 3 — ausdrücklich noch zu implementieren:** kontrollierte Tests gegen ein echtes Xbox-Testziel. Zuerst nur Lese-Tools, danach freigegebene Schreibaktionen mit Paket-Allowlists und nachvollziehbaren Job-Ergebnissen. Bis dahin wird keine Kompatibilitaet mit einer realen Series S behauptet.

**Phase 4 — ausdrücklich noch zu implementieren:** GitHub-Actions-Integration fuer Windows-Builds und signierte Releases sowie weitere Diagnose-Tools wie Remote Input, HTTP Monitor, Crash Dumps, ETW und Performance-Daten.

Diese Folgeschritte sind Teil des Vorhabens und nicht aufgegeben. Phase 1 ist nur die lokale technische Grundlage dafuer. In dieser Phase wurden **kein Deployment, kein Tunnel, keine Connector-Registrierung und keine echten Xbox-Aktionen** durchgefuehrt.

## Unabhängigkeit von bestehenden Implementierungen

`sc-console` und der vorhandene `sc-mcp`-Sidecar wurden ausschliesslich als Referenz fuer WDP-Endpunkte, CSRF und MCP-Verhalten gelesen. Dieser Connector:

- importiert oder startet keine davon,
- verlangt keine laufende Instanz davon,
- verwendet keine deren Konfiguration, Jobs, Pfade oder Paketnamen,
- hat keine npm-Abhaengigkeiten und braucht nur Node.js ab 18.15.

Der Unabhängigkeitstest prueft diesen Zustand bei jeder Aenderung.

## Architektur

```text
Vibe Code Web (spaeter)
        |
        | Custom MCP ueber HTTPS (Phase 2)
        v
MCP-Server, derzeit ausschliesslich 127.0.0.1 oder ::1
        |
        | eigener WDP-Client, HTTPS mit TLS-Pruefung
        v
Xbox Device Portal (echtes Ziel erst in Phase 3)
```

Der MCP-Server lauscht in Phase 1 standardmaessig auf Port 8194 und ausschliesslich auf Loopback. Schreib-Tools sind standardmaessig deaktiviert und Fail-closed.

## Statische Tools

| Tool | Typ | Funktion |
| --- | --- | --- |
| `get_device_info` | lesend | Geraeteinformationen ueber `/ext/xbox/info` |
| `list_installed_apps` | lesend | Installierte Pakete |
| `list_running_apps` | lesend | Laufende Prozesse und Apps |
| `get_install_state` | lesend | Letzter Installationsstatus |
| `list_app_files` | lesend | Dateiliste ausschliesslich in `LocalState` |
| `read_app_file` | lesend | Begrenzter Text-Tail aus `LocalState` |
| `capture_screenshot` | lesend | Aktueller PNG-Screenshot als MCP-Bildinhalt |
| `launch_app` | schreibend | Start einer freigegebenen App mit expliziter App-ID |
| `stop_app` | schreibend | Stopp ausschliesslich einer freigegebenen Ziel-App |
| `install_package` | schreibend | SHA-256-gepruefter Upload von MSIX/Appx und optionalem CER |

`install_package` meldet nur die Annahme des Uploads. Eine Installation gilt erst nach separat gelesenem Installationsstatus und spaeterer Paketidentitaetspruefung als bestaetigt.

## Konfiguration

| Variable | Bedeutung |
| --- | --- |
| `XBOX_CONNECTOR_TOKEN` | Pflicht, mindestens 32 Zeichen; Bearer-Token fuer MCP |
| `XBOX_CONNECTOR_HOST` | Nur `127.0.0.1` oder `::1`; Standard `127.0.0.1` |
| `XBOX_CONNECTOR_PORT` | Standard `8194` |
| `XBOX_CONNECTOR_AUDIT` | JSONL-Auditdatei; Standard im temporären Verzeichnis |
| `XBOX_CONNECTOR_ALLOW_WRITES` | `1` aktiviert Schreib-Tools nach zusätzlicher Paketfreigabe; sonst aus |
| `XBOX_CONNECTOR_PACKAGE_PREFIXES` | Kommagetrennte Allowlist; bei aktivierten Schreib-Tools Pflicht |
| `XBOX_CONNECTOR_ALLOWED_ROOT` | Root fuer lokale Paket-/Zertifikatsdateien; Symlink- und Traversal-Pruefung |
| `XBOX_HOST` | Spaeterer WDP-Hostname oder IP, ohne Protokoll und Pfad |
| `XBOX_PORT` | WDP-Port, Standard `11443` |
| `XBOX_USER` / `XBOX_PASS` | Spaetere WDP-Basic-Auth-Credentials, nur aus der Umgebung |
| `XBOX_CA_FILE` | Optionale CA fuer die ohnehin aktivierte TLS-Verifikation |
| `XBOX_TLS_SERVERNAME` | Optionaler TLS-Servername |

Fuer den lokalen Start ohne Xbox werden nur Token und Auditdatei benoetigt. Tool-Discovery funktioniert dann; Xbox-Toolaufrufe melden sauber, dass kein WDP konfiguriert ist.

```bash
cd xbox-connector
export XBOX_CONNECTOR_TOKEN="$(openssl rand -hex 32)"
npm start
```

Der Endpunkt ist `POST /mcp` auf dem Loopback-Listener. Es wird bewusst kein oeffentlicher Hostname oder Tunnel konfiguriert.

## Tests

```bash
cd xbox-connector
npm test
```

Die Tests verwenden einen lokalen HTTP-Mock als WDP. Der produktive Client verwendet dagegen standardmaessig HTTPS und verwirft unsichere Zertifikate. Geprueft werden unter anderem:

- MCP-Initialisierung, Tool-Discovery und Bearer-Auth,
- Lese-/Schreib-Trennung und Paket-Allowlists,
- Basic Auth sowie CSRF-Cookie und -Header,
- Base64-kodierte App-Parameter,
- LocalState- und Root-Traversal-Schutz,
- SHA-256-Pruefung und gestreamte Multipart-Uploads,
- Screenshot-Ausgabe,
- Protokollfehler, Request-Limits und Origin-Pruefung,
- Secret-Redaktion in Fehlern und Audit-Eintraegen,
- Unabhängigkeit von bestehenden Projekt-Implementierungen.

## CI-Standard

CI-Aenderungen werden auf einem eigenen `vibe/ci-standard-*`-Arbeitsbranch gebündelt. Der Workflow `xbox-connector-ci` laeuft bei passenden Pull Requests, auf `main` nach einem Merge, bei veroeffentlichten Releases und manuell ueber `workflow_dispatch`.

Ein Merge auf `main` erfolgt erst nach ausdrucklicher Freigabe eines fachlichen Meilensteins.

## Bewusste Grenzen dieses Prototyps

- Kein produktiver HTTPS-Transport und keine öffentliche Erreichbarkeit.
- Keine echte Xbox-Kompatibilitaetszusage ohne Phase 3.
- Keine Remote-Input-, ETW-, Crash-Dump- oder HTTP-Monitor-Tools bis zur jeweiligen Freigabe.
- Keine automatische Paketidentitaetspruefung nach dem Upload.
- Keine dauerhafte Job-Datenbank; lange produktive Jobs brauchen in Phase 2/3 eine eigene Statusverwaltung.
- Keine Speicherung realer Credentials im Repository oder in Tests.
