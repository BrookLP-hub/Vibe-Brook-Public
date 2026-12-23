# Severed-Chains-Patches

## Vorhandene `files` direkt verwenden

`severed-chains-use-existing-files.patch` basiert exklusiv auf dem upstream-Commit
`ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb` aus
`Legend-of-Dragoon-Modding/Severed-Chains`.

Der Patch ergaenzt die Config-Option `use_existing_files` mit Standardwert `false`.
Bei `true` kehrt `Unpacker.unpack()` vor dem Anlegen des ISO-Verzeichnisses, der
Versionspruefung und jedem ISO-Zugriff zurück. `ScriptPatcher.apply()` bleibt
unveraendert. Ohne die Option laeuft der bisherige ISO-Unpacker weiter.

### Anwenden und bauen

Java 25 ist erforderlich.

```bash
git clone https://github.com/Legend-of-Dragoon-Modding/Severed-Chains.git
cd Severed-Chains
git checkout ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb
git apply /pfad/zu/sc-console/patches/severed-chains-use-existing-files.patch
GITHUB_SHA=ab5dfe5-existing-files ./gradlew build
```

Das Spiel-JAR liegt danach unter
`build/libs/lod-game-ab5dfe5-existing-files.jar`.

### Auf der Xbox aktivieren

1. Den vollstaendigen entpackten `files`-Baum behalten; er muss insbesondere
   `files/SECT/DRGN22.BIN/1104/6` enthalten.
2. Das gepatchte JAR in den Spielroot pushen und seinen Dateinamen in der
   Classpath in `scgame.js` eintragen. Der bisherige Standard-Classpath zeigt
   weiterhin auf das unveraenderte upstream-JAR.
3. In `config.conf` im Spielroot `use_existing_files=true` setzen und die Config
   ebenfalls dorthin pushen.
4. Erst JAR und Config gemeinsam aktivieren. Die Config allein wird vom alten
   JAR ignoriert; das neue JAR allein verwendet ohne die Option weiter ISOs.

Es werden keine ISOs oder Spieldateien in dieses Repository committed.
