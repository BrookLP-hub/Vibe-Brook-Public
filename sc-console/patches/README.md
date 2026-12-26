# Severed-Chains-Patches

## Vorhandene `files` direkt verwenden

`severed-chains-use-existing-files.patch` basiert exklusiv auf dem upstream-Commit
`ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb` aus
`Legend-of-Dragoon-Modding/Severed-Chains`.

Der Patch ergaenzt die Config-Option `use_existing_files` mit Standardwert `false`.
Bei `true` kehrt `Unpacker.unpack()` vor dem Anlegen des ISO-Verzeichnisses, der
Versionspruefung und jedem ISO-Zugriff zurück. Ohne die Option laeuft der bisherige ISO-Unpacker weiter.

## Patch-Cache ohne Zeitstempel

`severed-chains-no-preserve-times.patch` basiert auf demselben Upstream-Commit
und wird nach dem Existing-Files-Patch angewendet. Er aendert genau einen
Aufruf in `ScriptPatcher.apply()`: `FileUtils.copyDirectory(..., false)`.
Dadurch bleiben beim Kopieren des Patch-Caches die Zeitstempel unveraendert und
der auf Tiramisu beobachtete `SetFileTime`-Pfad mit `The handle is invalid`
wird nicht durchlaufen.

### Anwenden und bauen

Java 25 ist erforderlich.

```bash
git clone https://github.com/Legend-of-Dragoon-Modding/Severed-Chains.git
cd Severed-Chains
git checkout ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb
git apply /pfad/zu/sc-console/patches/severed-chains-use-existing-files.patch
git apply /pfad/zu/sc-console/patches/severed-chains-no-preserve-times.patch
GITHUB_SHA=ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb ./gradlew build -Pos=windows -Parch=x86_64
```

Das Spiel-JAR liegt danach unter
`build/libs/lod-game-ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb.jar`. Fuer den
enthaltenen Testbuild wurden zusaetzlich `BUILD=1816`,
`HASH=ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb` und `CHANNEL=release` gesetzt;
`TIMESTAMP=null` kennzeichnet den Custom-Build.

Der experimentelle Drop-in ist nicht der Komplett-Build: Um die weiteren Custom-Klassen
der bisherigen Drop-in-JAR zu erhalten, wurde aus diesem Build ausschliesslich
`legend/game/unpacker/scripts/ScriptPatcher.class` ersetzt. Alle anderen 1681
JAR-Eintraege bleiben byte-identisch zur vorherigen Drop-in-JAR. Diese Hybrid-JAR hat
SHA-256 `4fc80a4b6d3b378800ac11639cc3e81e21c4695056e9f11cc65708edf376bcb6` und ist
derzeit nicht die aktive Kontroll-JAR.

### Auf dem Homedroid bereitstellen

Der fertige Drop-in-JAR liegt unter `sc-console/artifacts/` und hat denselben
Dateinamen wie der bisherige Classpath-Eintrag. Beim Start von sc-console kopiert
`game-artifact.js` ihn in den konfigurierten ROM-Ordner. Nach einem Redeploy ist
er dort direkt als Push-Quelle sichtbar.

SHA-256 des aktuell enthaltenen Kontroll-JAR:
`f6bd71b91efd5a7f2679ca10640b2f63bc11671a474c53a80ee99626a4c89e4a`.

### Automatische Xbox-Testrunde

Nach einem Redeploy fuehrt `oneShotExistingFiles` die Testvorbereitung selbst
aus: Tiramisu stoppen, JAR nach `games/severedchains` pushen, die vorhandene
`config.conf` zuerst im `drive_c/_z_write`-Overlay und sonst im Spielroot lesen,
ausschliesslich `use_existing_files=true` aendern oder ergaenzen und die Config
ins Overlay zurueckpushen. Das Overlay hat beim Lesen ueber `Z:` Vorrang. Erst danach
startet die normale Runde. Vorher prueft eine Metadatenabfrage in Base und
Overlay, ob `files/SECT/DRGN22.BIN/1104/6` als File existiert; fehlt sie, bricht
der Start mit den gelisteten Metadaten ab. Der Flag
`oneShotExistingFilesValidatedDone` verhindert eine Wiederholung. Ist die
vorhandene Config an beiden Orten unlesbar, wird ebenfalls keine Runde gestartet.

Voraussetzung bleibt der vollstaendige entpackte `files`-Baum insbesondere mit
`files/SECT/DRGN22.BIN/1104/6`. Im Log muss `Using existing files ... skipping
ISO unpacking` erscheinen; danach muss `ScriptPatcher` ueber die bisherige
`backupFile`-Fehlerstelle hinauslaufen.

Es werden keine ISOs oder entpackten Spieldateien committed. Der Engine-JAR ist
als ausfuehrbarer Test-Build unter `sc-console/artifacts/` enthalten.

## Serialer Reflections-Scan

`mod-loader-serial-reflections.patch` basiert auf den Maven-Central-Quellen von
Mod-Loader 4.3.5 und aendert ausschließlich den Reflections-`ConfigurationBuilder`
mit `setParallel(false)`. Die zugehörige Test-JAR liegt getrennt vom
Kontroll-JAR unter `sc-console/artifacts/serial-reflections/`; Herleitung,
Hashes und die lokale Mod-Scan-Prüfung stehen in deren `README.md`.
