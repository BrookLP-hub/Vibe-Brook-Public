# Homedroid Bridge

Eine allgemeine, modulare MCP-Bridge für kontrollierte Zugriffe auf explizit freigegebene Homedroid-Verzeichnisse. Sie ist bewusst **nicht** an `sc-console`, an Autoloops oder an Xbox-Aktionen gekoppelt.

## Architektur

```text
MCP-Client / Verified-Download-Client
              |
              | Bearer Auth, remote nur HTTPS
              v
  Homedroid Bridge HTTP-Transport
              |
              v
     Capability-Registry
              |
              +-- files (read-only)
              +-- weitere Module später
              |
              v
     Ausschließlich konfigurierte Roots
```

Der Server akzeptiert nur `127.0.0.1` oder `::1` als Listener. Er öffnet keinen Tunnel, keine LAN-Freigabe und keinen öffentlichen Ingress. Ein vorhandener authentifizierter Konnektor oder Reverse Proxy kann getrennt davon auf diesen Loopback-Dienst zeigen; diese Bridge konfiguriert selbst keine solche Route.

Host und Origin werden gegen Allowlists geprüft; ohne explizite Proxy-Konfiguration sind nur Loopback-Hosts und gleiche Loopback-Origins gültig. MCP-POSTs verlangen `Accept: application/json, text/event-stream` und `Content-Type: application/json`.

## Security-Modell

- `HOMEDROID_BRIDGE_TOKEN` ist Pflicht und muss 32 bis 512 Zeichen haben. Vergleiche laufen über SHA-256-Digests in konstanter Zeit.
- Der mitgelieferte Client akzeptiert remote ausschließlich HTTPS. Klartext-HTTP ist nur für Loopback zulässig.
- Roots werden einzeln über `HOMEDROID_BRIDGE_ROOTS` freigegeben. Absolute Pfade, `..`-Traversal und Symlink-Ausbrüche werden abgelehnt.
- `config.json`, Credential-Dateien, Keys sowie Disc-, Save-, Patch-, Paket- und Binärformat-Dateien sind standardmäßig gesperrt.
- Maximal 16 MiB pro Datei, 128 KiB rohe Daten pro Binär-Chunk und 256 KiB pro Textantwort. Alle Limits sind konfigurierbar, dürfen aber nicht über diese harten Grenzen hinaus erhöht werden.
- Das aktuelle Files-Modul ist vollständig read-only. Es gibt keine Install-, Launch-, Kill-, Schreib- oder Autoloop-Funktion.
- Audit-Dateien enthalten Toolname und ausgewählte Pfad-/Offset-Metadaten, aber keine Tokens oder Dateiinhalte.

## Capabilities

| MCP-Tool | Zweck |
| --- | --- |
| `files_list` | Verzeichnisliste ohne Symlink-Nachverfolgung |
| `files_stat` | Dateigröße, MIME-Type und vollständiger SHA-256 |
| `files_read_chunk` | Base64-Chunk mit `offset`, `nextOffset` und `eof` |
| `files_read_text` | Begrenztes Fenster über UTF-8-Zeilen statt fragiler Byte-Offsets |

Zusätzlich werden `resources/list`, `resources/templates/list` und `resources/read` unterstützt. Kleine Dateien sind über `homedroid://<root>/<path>` lesbar; größere Dateien verweist die Bridge ausdrücklich auf `files_read_chunk`.

## Lokaler Start

```bash
cd homedroid-bridge
export HOMEDROID_BRIDGE_TOKEN='<lokal erzeugter langer Zufallswert>'
export HOMEDROID_BRIDGE_ROOTS='{"artifacts":"/storage/emulated/0/XboxLogs/dw1"}'
npm start
```

Der Standardport ist `8194`. Die optionalen Werte stehen in `config.example.json`; Secrets gehören nicht in diese Datei.

## Verifizierter Download

```bash
export HOMEDROID_BRIDGE_TOKEN='<derselbe lokale Wert>'
node scripts/fetch-artifact.js \
  --url http://127.0.0.1:8194 \
  --root artifacts \
  --path 'screenshot.png' \
  --output '/tmp/screenshot.png'
```

Der Client ruft zuerst `files_stat` ab, lädt anschließend alle Chunks in eine temporäre Datei, prüft Größe und SHA-256 und erst dann wird die Zieldatei atomar umbenannt. Bei einer Abweichung bleibt keine vermeintlich gültige Zieldatei zurück.

## Eigene Module

Ein Modul exportiert `name` und `tools`. Jeder Tool-Eintrag besitzt `name`, `description`, `inputSchema`, `annotations` und einen asynchronen `handler(args, context)`. Die Registry verhindert doppelte Namen. Neue Module werden in `src/server.js` an `createRegistry([...])` übergeben.

Destruktive Module gehören nicht in diese Read-only-Standardregistrierung. Sie benötigen ein separates Berechtigungs- und Bestätigungsmodell.

## Verifikation und aktueller Status

```bash
npm test
for f in src/*.js src/modules/*.js scripts/*.js test/*.js; do node --check "$f" || exit 1; done
```

Aktuell enthalten sind zehn fokussierte Tests für Konfiguration, Auth, Host-/Origin-Schutz, Registry, Pfad- und Symlink-Schutz, Binär-Chunks, Textfenster, MCP-Ressourcen, den verifizierten Client und den Hash-Mismatch-Abbruch. Die Bridge ist damit lokal getestet, aber **noch nicht auf dem Homedroid deployt und nicht mit der Xbox oder dem neuen DW1-Connector integriert**.

Protokolle Referenzen: [MCP Resources mit Base64-Blobs](https://modelcontextprotocol.io/specification/2025-06-18/server/resources) und [Streamable-HTTP-Security mit Origin-Validierung](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). Die Bridge implementiert einen stateless JSON-Transport mit diesen Security-Anforderungen, kein SSE-Streaming und keine Session-Verwaltung.
