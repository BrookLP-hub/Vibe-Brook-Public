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
  (letzte 64k) und Download aus XboxLogs/Roms. Der sc-console-Konfigurationsordner
  ist davon ausgenommen; fuer DW1-Artefakte gibt es zusaetzlich den unten
  dokumentierten authentifizierten Artifact-Download.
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
- Die Initialisierung läuft unabhängig von alten Einmaljobs. Alle Loops verwenden
  denselben FIFO-Xbox-Lock, damit nie zwei Runden gleichzeitig dieselbe Xbox
  steuern. Der SCUWPP-Loop ist standardmäßig aktiviert und kann über die API
  deaktiviert werden.

## SCUWPP-Spike-4-Autoloop

- Beobachtet nicht-draft Releases `spike4-<sha>` in `BrookLP-hub/SCUWPP` und
  wählt das jüngste Release unabhängig von der GitHub-API-Reihenfolge. Nach dem
  Start läuft die erste Prüfung nach 30 Sekunden, danach standardmäßig alle
  eine Minute. Für neue Releases ist kein manuell gepinntes
  `jobs/pending.json` nötig.
- Die GitHub-Asset-Angabe `digest: sha256:...` ist Pflicht für VCLibs, MSIX und
  Zertifikat. Der vorhandene Probe-Runner hasht jeden Download zusätzlich und
  bricht bei einer Abweichung vor der Installation ab.
- Installation, D02-Framework-Skip, Hauptpaket-Prüfung, Start, Screenshots nach
  20/60 Sekunden und Log-Pull werden aus `jobs/scuwpp-probes.js` wiederverwendet.
  Nach 90 Sekunden werden `scuwpp.log`, `scuwpp-gl-result.txt`,
  `scuwpp-gl-extensions.txt` und das ebenfalls im LocalState liegende
  `stderr.log` unter `/storage/emulated/0/XboxLogs` gesichert. Nur die
  jeweilige Ziel-App darf beendet werden.
- Ein Fehler beim optionalen Screenshot wird mit Zeitpunkt und Fehlermeldung
  protokolliert; spätere Screenshot-Termine, die volle Laufzeit sowie Log- und
  Ergebnisdatei-Pull laufen weiter. Installations-, Start-, Log-Pull-,
  fehlende Ergebnisdatei- und Finalmarkerfehler bleiben fatal.
- Vor dem Start werden nur die regenerierbaren Probe-Ergebnisdateien der
  Ziel-App entfernt, damit kein alter Fehler als aktueller Befund gelesen wird.
  Während des Laufs wird die erste Ergebnisdatei alle zwei Sekunden gelesen.
  Terminale Java-Marker wie `SCUWPP-RENDER-FAIL` oder `SCUWPP-SDL-HOST-FAIL`
  brechen den Lauf sofort ab: Nur die Ziel-App wird beendet, Logs und
  Ergebnisdateien werden sofort gezogen und die tatsächliche Java-Ursache
  bleibt im Status erhalten. Nichtfatale Diagnosen wie
  `SCUWPP-RENDER-READBACK-FAIL` lösen diesen Frühabbruch nicht aus.
- Steht in `LocalState\scuwpp-probe-mode.txt` der Modus `boot`, gilt stattdessen
  eine äußere Grenze von 900 Sekunden mit Screenshots bei 20/60/180/600/840
  Sekunden. `SCUWPP-BOOT-FAIL` bricht sofort ab. Bei `SCUWPP-BOOT-PASS` wird
  sofort ein Screenshot erzeugt, nur die Ziel-App beendet und der Log-Pull
  gestartet; für diesen bereits gemessenen Boot-Pass ist der native Endmarker
  nicht erforderlich. Der Titel bleibt bis zu diesem Eingriff sichtbar. Alle
  anderen Modi behalten 90 Sekunden, 300 Sekunden als Maximum und ihre
  bisherigen Screenshot-Termine.
- Der FIFO-Xbox-Lock wird für die gesamte Runde gehalten und in allen Fehlerpfaden
  freigegeben. Ein erfolgreicher Tag wird in `scuwpp-probe-autoloop.json`
  gespeichert und automatisch nicht erneut deployed. Ein fehlender Finalmarker
  zählt als Fehler, außer nach einem separat gepolten `SCUWPP-BOOT-PASS`.
  Nach drei Fehlversuchen pausiert nur dieser Tag über
  `lastFailedTag + retries`; ein neuer Tag setzt den Zähler auf 0 und startet
  automatisch. Manuelles Deaktivieren über die API bleibt davon unberührt.
- Ein erfolgreicher älterer Einmaljob wird über
  `scuwpp-probes-completed.json` als completed übernommen. Die veraltete
  `jobs/pending.json` wurde entfernt, damit ein Redeploy nicht wieder einen
  alten Tag installiert.
- Status: `GET /api/scuwpp/probes/status`; manueller Lauf:
  `POST /api/scuwpp/probes/run`; Einstellungen:
  `POST /api/scuwpp/probes/settings`.
- `ok=true` bedeutet nur, dass Installation, Start und Log-Pull automatisiert
  abgeschlossen wurden. Sichtbare Ausgabe, bewusste Controller-Reaktion und
  tatsächliche Spielfähigkeit werden separat aus Logs, Screenshots und
  menschlicher Beobachtung bewertet.

Der allgemeine Einmaljobmodus `scuwpp-release-probes` bleibt für die Migration
und explizite Sonderfälle erhalten; neue reguläre Spike-4-Builds laufen über
die Autoloop.

## DW1UWP-Autoloop

- Beobachtet nicht-draft Releases `dw1-<sha>` im öffentlichen, spielcodefreien
  `BrookLP-hub/DW1UWPP` und verwendet ausschließlich das Paket
  `BrookLP-hub.DW1UWP`. Die State-Migration von Version 3 übernimmt bestehende
  Installationen vom privaten nativen Engine-Repo, löscht deren
  Completed-/Retry-Zustand und stellt wieder auf 90 Sekunden um. Ein später
  ausdrücklicher Repo-Wechsel über die Einstellungen bleibt möglich. Die DW1-Runde
  hat einen eigenen Status in `dw1-autoloop.json` und einen eigenen Log-Ordner
  `/storage/emulated/0/XboxLogs/dw1/`; der FIFO-Xbox-Lock wird mit den anderen
  Loops geteilt.
- Das öffentliche Repo enthält weder Decomp-Quellen noch kompilierte Spiel-Objekte.
  Die App liest ausschließlich die lokal bereitgestellte BIN/CUE aus ihrem
  `LocalState`; Release-Metadaten und Assets können ohne Token geladen werden.
- Pflicht-Assets sind `DW1UWP.msix`, `DW1UWP-dev.cer` und das Microsoft-VCLibs-
  Framework. Deren GitHub-`digest`-Angaben werden vor der Installation gegen
  die heruntergeladenen Dateien geprüft. `SHA256SUMS.txt` und
  `dw1-build-info.txt` werden ebenfalls im Release abgelegt.
- Das DW1-Profil setzt `installFramework:false`, weil die Xbox-Runtime separat
  provisioniert wird. Die VCLibs-Datei bleibt zur Provisionierung im Release;
  der Probe lädt und installiert sie nicht erneut und schließt dafür niemals
  Dev Home.
- Die App schreibt `dw1.log`, `dw1-result.txt` und `dw1-disc-result.json` in ihr
  eigenes `LocalState`; der Runner sammelt alle drei Dateien ein. Die Disc-JSON ist
  bei einem erfolgreichen Lauf Pflicht, bei einem frühen Abbruch aber optional,
  damit sie die ursprüngliche Fehlerursache nicht überdeckt. `DW1UWP-FATAL` bricht
  die Runde sofort ab; `DW1UWP-RUNTIME-OK` und `DW1UWP-BOOT-PASS` gelten als
  terminale Erfolgsmarker. Vor dem Start werden nur die alten DW1-Ergebnisdateien
  entfernt.
- Bei `0x80073D02` sind höchstens drei Installationsversuche mit 5 Sekunden Pause
  vorgesehen. Vor einem Retry wird ausschließlich die DW1-Ziel-App gestoppt, niemals
  Dev Home oder eine andere App. Nach ausgeschöpftem Retry bricht DW1 ab, statt ein
  möglicherweise altes registriertes Paket als erfolgreichen Update-Lauf zu starten.
- Normalmodus: 90 Sekunden, Screenshots nach 20/60 Sekunden. Liegt in
  `LocalState\dw1-probe-mode.txt` der Modus `boot`, gelten die 900-Sekunden-
  Grenze und die Screenshots bei 20/60/180/600/840 Sekunden.
- Status: `GET /api/dw1/status`; manueller Lauf: `POST /api/dw1/run`;
  Einstellungen: `POST /api/dw1/settings`. Nach drei Fehlversuchen pausiert nur
  der aktuelle Tag; ein neuer Tag setzt den Zähler zurück.
- `ok=true` bedeutet nur, dass Installation, Start und Log-Pull automatisiert
  abgeschlossen wurden. Sichtbare Ausgabe, Ton, Controller-Reaktion und
  Spielbarkeit werden getrennt bewertet.

### Native Title-Boot-Einmaljob

- Der Einmaljobmodus `dw1-native-release` akzeptiert ausschließlich `BrookLP-hub/BrookLP-hub-DW1UWPP-Engine` und einen in `jobs/pending.json` gepinnten `dw1-<sha>`-Tag. Weicht das neueste Release vom Pin ab, bricht der Job vor der Installation ab.
- Das private MSIX und das passende CER werden erst auf dem Homedroid geladen; die vorhandenen GitHub-Asset-SHA-256-Digests werden vor der Installation geprüft. Token, MSIX, CER und spielcodehaltige Builds werden nicht ins öffentliche Repo oder in dessen Releases kopiert.
- Release-Fehler protokollieren Auth-Modus (`token` oder `anonymous`), Rate-Limit-Rest/Reset, GitHub-Request-ID und höchstens 500 Zeichen eines redigierten Fehlertexts. Token-Formate, Bearer-Werte sowie JSON-Felder für Token und Passwörter werden dabei entfernt.
- Der Job erzwingt den Boot-Modus mit 900 Sekunden unabhängig von einer vorhandenen `dw1-probe-mode.txt`, nutzt den gemeinsamen FIFO-Xbox-Lock und sammelt zusätzlich `dw1-native-result.json`. Diese Datei ist bei einem frühen Abbruch optional, bei `DW1UWP-TITLE-FRAME` dagegen Pflicht. `DW1UWP-FATAL` bricht weiterhin sofort ab; `DW1UWP-TITLE-FRAME` gilt nur als technischer Frame-Nachweis, nicht als menschliche Sichtbestätigung oder Gameplay.

### Authentifizierter Artifact-Download

- `GET` und `HEAD /api/artifact?path=<relativer-pfad>` liefern Binärdateien auschliesslich aus `/storage/emulated/0/XboxLogs/dw1`, auch aus dessen Log-Unterordnern. Absolute Pfade, `..`-Traversal und Symlinks aus diesem Root heraus werden abgelehnt.
- Der Endpunkt ist fail-closed: Ohne `SC_ARTIFACT_TOKEN` beziehungsweise `artifactToken` in der Konfiguration antwortet er mit `503`; bei fehlender oder falscher Bearer-Authentifizierung mit `401`. Das Token gehoert nicht in die URL und ist nicht mit `DW1_GITHUB_TOKEN` gleichzusetzen.
- Fuer das vorhandene Homedroid wird nur der Schluessel `artifactToken` in der bestehenden `/storage/emulated/0/sc-console/config.json` ergaenzt. Alle anderen Werte bleiben unveraendert; es ist keine Neuinitialisierung der Xbox-, GitHub- oder Telegram-Zugangsdaten noetig. Das Token wird lokal erzeugt und nicht in Chat, URLs, Logs oder Pull Requests uebertragen.
- Standardlimit sind 16 MiB pro Datei. `config.json`, `.env`-Dateien sowie Disc-, Save-, Patch- und Key-Formate sind gesperrt. Antworten verwenden `Cache-Control: no-store` und `X-Content-Type-Options: nosniff`; PNG wird als `image/png` ausgeliefert.
- Der aeltere UI-Download bleibt fuer Roms und XboxLogs bestehen, aber das sc-console-Konfigurationsverzeichnis wurde aus seinen Roots entfernt.

```bash
curl --fail --header 'Authorization: Bearer DEIN_TOKEN' \
  'http://HOMEDROID:PORT/api/artifact?path=dw1-dw1-f406fca-1798915606362.png' \
  --output dw1.png
```

## DW1-Disc-Provisionierung (Phase 2A)

- Status: `GET /api/dw1/provision/status`; Start: `POST /api/dw1/provision/run`.
  Der Start akzeptiert `id`, `profile` und `sourceDir`. Ergebnis- und Logpfade
  sowie das Xbox-Zielpaket werden serverseitig festgelegt.
- Derselbe Job kann über das vorhandene Homedroid-`redeploy` gestartet werden:
  `jobs/pending.json` enthält den DW1-Auftrag mit Modus `dw1-disc-provision`.
  Beim Serverstart läuft er über den vorhandenen Einmaljob-Runner und wird
  anschließend wie andere Einmaljobs nach `done-<ts>.json` verschoben. Dafür
  ist kein zusätzlicher MCP-Server oder Token erforderlich.
- Standardquelle ist direkt `/storage/emulated/0/DW1`, nicht ein Unterordner.
  Erwartet werden genau eine BIN und eine CUE im selben Verzeichnis. Die CUE
  muss die BIN referenzieren sowie `TRACK 01 MODE2/2352` und einen gültigen
  `INDEX 01` enthalten.
- Ausschliesslich das Profil `SLUS-01032` ist zulässig: 381771936 Bytes, CRC32
  `E6FDD00E`, SHA-1 `5611645da66183e30d11fb6c11a2784ff47e1fdb`. Vor dem
  FIFO-Lock oder einem sonstigen Xbox-Zugriff werden Größe, CRC32, SHA-1 und
  SHA-256 lokal in einem Streaming-Durchlauf geprüft.
- Nach bestandener lokaler Prüfung werden BIN und CUE als STORE-ZIP mit
  `discs/...`-Pfaden nach `LocalState` des Pakets `BrookLP-hub.DW1UWP`
  übertragen. Das Entpacken legt den Zielordner an; einzelne Uploads in den
  vorher nicht existierenden Ordner schlugen mit `0x80070003` fehl. Danach
  bestätigt der Job das Entpacken mit begrenztem Polling und prüft nur noch
  die beiden Ziel-Dateigrößen über die Dateiliste; das vollständige
  381-MB-HTTP-Rücklesen entfällt.
- `remoteContentHash` und `boot` blieben im Provisionierungsergebnis bewusst
  `PENDING_DW1UWP_BOOT` beziehungsweise `PENDING`; das damalige `ok=true` belegte
  nur den Transfer. Die anschließende lokale Prüfung in DW1UWP ist mit Release
  `dw1-30b9257` auf der Xbox bestanden: 381771936 Bytes, 162318 Sektoren, CRC32
  `E6FDD00E`, SHA-1 `5611645da66183e30d11fb6c11a2784ff47e1fdb`, Boot
  `SLUS_010.32` und `disc=PASS`. Das ist weiterhin kein Beleg für einen Spiel-Boot.
- Ergebnisse liegen unter
  `/storage/emulated/0/sc-console/dw1-disc-provision-result.json`, als Kopie
  unter `/storage/emulated/0/XboxLogs/dw1/` und als
  `LocalState\discs\dw1-provision-result.json`.

```json
{
  "id": "slus-01032-5611645d",
  "profile": "SLUS-01032",
  "sourceDir": "/storage/emulated/0/DW1"
}
```

- Disc-Images werden nicht heruntergeladen und nicht ins Git, in CI-Artefakte
  oder ins MSIX aufgenommen. Der echte Transfer und der anschließende Boot
  sind separate Freigabe- und Verifikationsschritte.

## SCUWPP-Runtime-Provisionierung

- Der Einmaljobmodus `scuwpp-runtime-provision` inventarisiert alle live
  installierten SCUWPP-Pakete und wählt standardmäßig ausschließlich
  `BrookLP-hub.SCUWPPGLProbe` (**SCUWPP GL Probe**) aus. `LocalState` ist pro
  Paket getrennt; **SCUWPP Probe**, **SCUWPP Spike 1** und **SCUWPP Audio
  Probe** sind keine Ziele für Renderer-Dateien oder Disc-Images.
- Der Job lädt zur Laufzeit genau 15 Dateien (zwei Fonts und 13 Desktop-Shader)
  aus dem gepinnten Severed-Chains-Stand `f69e89944bf299c98938e96949c3c6f362853d94`.
  Jede Datei wird vor dem Push und nach der Rücklesung von der Xbox per SHA-256
  geprüft. Die Dateien landen ausschließlich im Xbox-`LocalState\gfx`; weder
  Repo noch MSIX enthalten diese Assets.
- Das Ergebnis liegt unter
  `/storage/emulated/0/sc-console/scuwpp-runtime-provision-result.json` und
  enthält Paketinventar, Zielpaket, Listings und Prüfstatus. Eine erfolgreiche
  Job-`id` wird bei einem späteren Redeploy übersprungen. `pollMinutes` kann
  für den Probe-Autoloop gesetzt werden, ohne dessen übrige Einstellungen zu
  verändern. `resetProbeRetries: true` setzt nach erfolgreicher Provisionierung
  nur `retries` und `lastFailedTag` zurück, damit der aktuelle Tag erneut
  laufen darf; `completedTag` und die Aktivierung bleiben unverändert.
- Die Android-APK ist kein verlässlicher Ersatz für diesen Desktop-Stand:
  `MainActivity.extractAssets()` entpackt nach app-privatem `filesDir`, nicht
  in öffentliche Dokumente. Zehn der 15 Dateien sind byte-identisch, fünf
  Shader sind Android-spezifisch verändert; zusätzlich verwendet Android
  separate GLES-`.gles`-Assets.
- Disc-Images gehören ebenfalls nur in das `LocalState\isos` desselben **GL
  Probe**-Pakets. Die aktuelle Renderer-Probe bootet damit noch kein ROM; der
  Unpacker-/Boot-Integrationsschritt bleibt ein separater Meilenstein.

## Vollständige SCUWPP-Spielruntime und Discs

- Der Einmaljobmodus `scuwpp-game-runtime-provision` lädt das Archiv des gepinnten Desktop-Stands und extrahiert ausschließlich `gfx`, `lang`, `patches` und `mods`. Ein SHA-256-Root über alle 433 sortierten Pfade und Dateiinhalte muss exakt `b7b7152a051c694b29fc4440ddcd7c77ce575f8b51e1c666505eb7fb2e194e17` ergeben; jede Datei wird nach dem Push zusätzlich von der Xbox zurückgelesen und einzeln verglichen.
- `discImages` akzeptiert ausschließlich BIN-Dateien unter `/storage/emulated/0/Documents/Severed Chains/ISOs`. Jede Quelle wird gestreamt und gehasht, die Zielgröße auf der Xbox geprüft und erst danach die nächste Disc übertragen. Die Disc-Hashes bleiben im Phone-Ergebnis und werden nicht ins Git committed. Der echte Unpacker muss anschließend Lesbarkeit und Disc-IDs bestätigen.
- Erst nach erfolgreicher Runtime- und Disc-Bereitstellung schreibt der Job `LocalState\scuwpp-probe-mode.txt` mit `boot`. Die Job-ID verhindert eine Wiederholung der großen Übertragung bei späteren Redeploys. ROMs, extrahierte Spiel-Assets und Runtime-Dateien sind nicht Bestandteil des Repositories oder MSIX.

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
