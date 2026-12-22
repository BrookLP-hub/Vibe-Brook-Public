# Homedroid-Handoff: sc-console Reliability und API-Sicherheit

## Produktiv-Snapshot aus der Read-only-Prüfung

- Deployment `sc-console`: Commit `39e3b1a3477bd78e190145d77b4b5652adef70b2`, Branch `main`, Port `8191`, `autoDeploy: false`.
- `autoloop.json`: `enabled: true`, zuletzt `installedVersion: 0.2.54.50` und `lastRun.ok: true`.
- Tailscale Serve/Funnel und Cloudflare Tunnel waren aktiv. Der Konnektor bietet nur Status, Logs, Dateien, Restart und Redeploy; er kann Autoloop-State, Env-Variablen und Tunnel-Routen nicht ändern.
- Der frühere Fehler ist im Log belegt: WDP meldete für `0.2.54.49` Code 0, die Konsole blieb auf `0.2.54.48`, der State wurde trotzdem auf `0.2.54.49` gesetzt.

Dieser Snapshot beschreibt den Prüfzeitpunkt, nicht automatisch den aktuellen Produktivzustand.

## Enthaltene Änderungen

1. **API-Sicherheit**: neue `security.js`, SHA-256-gehashter Token-Vergleich in konstanter Zeit, `SC_API_TOKEN` standardmäßig Pflicht, Standard-Host `127.0.0.1`, Remote-Bind nur mit ausdrücklichem `SC_HOST` und Token. `SC_ALLOW_LOOPBACK_NO_AUTH=1` gilt nur für ausdrückliche Loopback-Ausnahmen.
2. **Download-Roots**: das Konfigurationsverzeichnis ist aus `/api/download` und `/api/file` entfernt. Die Web-UI hat keine App-Config-Schaltfläche mehr.
3. **Web-UI**: Session-Token-Eingabe, authentifizierte Fetches, Blob-Downloads und Screenshots sowie sichtbare Autoloop-Sperre.
4. **Autoloop-Kill-Switch**: Automatik nur mit `SC_AUTOLOOP=1` und `enabled: true`; neuer Standard `enabled: false`. Der alte One-shot-Autostart ist entfernt. Manuelle authentifizierte Diagnoserunden bleiben möglich.
5. **Artifact-Integrität**: neue `release-utils.js`, Asset-Allowlist, SHA-256 aus Metadaten oder `SHA256SUMS`, Hash-basierte Cache-Prüfung, temporäre Downloads und Verifikation vor dem Umbenennen.
6. **Paketversion**: Poll und Runde lesen die reale Konsolenversion. Vor dem Start ist exakte Übereinstimmung mit dem Release Pflicht. Bei Mismatch wird die Ist-Version gespeichert und abgebrochen.
7. **Rundenstatus**: `lastRun.ok` nur bei verifizierter Version, Spielstart und mindestens einer Log-Datei; strukturierte Warnungen in `lastRun.warnings`.
8. **Tests und Doku**: 23 Regressionstests, `npm test`, aktualisierte README und `config.example.json`.

## Lokales Verifikationsziel

```sh
npm test
node --check server.js
node --check autoloop.js
node --check security.js
node --check release-utils.js
git diff --check
```

Kein produktiver Redeploy, kein externer Tunnel-Test und kein echter Xbox-/WDP-Integrationstest sind allein durch diese lokalen Checks belegt.

## P0 vor einem Deployment

Diese Schritte erfordern ausdrückliche Freigabe und gegebenenfalls manuelle Aktionen im Homedroid-Dashboard oder per SSH:

1. Autoloop deaktivieren und weitere automatische Installationen stoppen.
2. `sc-console` aus LAN-Freigaben, Tailscale Funnel und Cloudflare-Routen entfernen; einen bloßen Neustart nicht als Sicherungsmaßnahme behandeln.
3. `autoloop.json` und benötigte Logs an einem freigegebenen Ort sichern. `config.json` und Secrets niemals ins Repository kopieren.
4. Einen langen zufälligen `SC_API_TOKEN` als Deployment-Env konfigurieren. `SC_HOST` und `SC_AUTOLOOP` zunächst nicht setzen.

## Kontrolliertes Deployment

1. Den Fix reviewen und in `main` mergen; erst danach `redeploy`, weil das Deployment `main` bei `autoDeploy: false` zieht.
2. Startlog und authentifizierten Status prüfen:
   - Bind an `127.0.0.1`
   - `automaticAllowed: false`
   - `enabled: false`
3. Eine manuelle authentifizierte Runde fahren.
4. Reale Paketversion auf der Xbox unabhängig kontrollieren und mit Release sowie `lastRun.consoleVersion` vergleichen.
5. `lastRun.ok`, Spielstart, Log-Anzahl und Warnungen prüfen.
6. Erst nach erfolgreichen manuellen Runden und erneuter Freigabe die Automatik aktivieren. Vor jeder externen Freigabe sämtliche Tunnel-Routen erneut prüfen.

## Bewusst offene Risiken

- `xbox.js` verwendet weiterhin `rejectUnauthorized: false` und wiederholt bei 401/403 ohne Zugangsdaten.
- `/api/fs` erlaubt authentifizierten Benutzern weiterhin beliebige Pfadauflistungen; Root-Beschränkung und Rate-Limits fehlen.
- Cloudflared-DNS-Fehler sowie tailscaled-Proxy-/Handshake-Fehler benötigen eine separate Netzwerkdiagnose.
- Für diesen Fix gibt es keinen echten WDP-/Xbox-Integrationstest.
- Tiramisu-Branch-Kanonikalität, Release-Workflow (`SKIP_GATE=1`, Tag-Überschreibung) und MSIX-Identitätsprüfung sind separate Follow-ups.
