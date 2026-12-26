# Serialer Reflections-Scan – Ein-Variablen-Test

Ziel ist ausschließlich zu messen, ob der frische `jvm.dll+0x960c80`-Absturz im
`SymbolTable::do_lookup` ohne den parallelen Reflections-URL-Scan verschwindet.
Das ist ein Test, noch kein nachgewiesener Fix.

## Variante

Basis ist das unveränderte Kontroll-JAR mit SHA-256
`f6bd71b91efd5a7f2679ca10640b2f63bc11671a474c53a80ee99626a4c89e4a`.
Dieser Variante wurde genau ein Eintrag hinzugefügt:

`org/legendofdragoon/modloader/ModManager$Access.class`

Alle bereits vorhandenen JAR-Einträge sind byte-identisch. Die Klasse kommt aus
Mod-Loader 4.3.5 und enthält genau die eine Änderung aus
`patches/mod-loader-serial-reflections.patch`: `setParallel(false)` direkt nach
`new ConfigurationBuilder()`. Durch die Classpath-Reihenfolge überschreibt sie
nur diese innere Klasse aus `libs/mod-loader-4.3.5.jar`.

SHA-256 dieser Test-JAR:
`11a7e852d60beefd0b9a9151adaf3536722337da647004bfdb188ee689abfe3a`.

Die unveränderte Mod-Loader-4.3.5-JAR aus Maven Central hat SHA-256
`9d419537ed8d175031325414e5247471abf22e796329553a273383f2f41a7535`.
Die Ersatzklasse wurde mit `javac --release 21 -g` gegen diese JAR und die
vorhandenen Spiel-Bibliotheken kompiliert.

## Lokale Prüfung

Ein Harness rief den echten `ModManager.Access.findMods()`-Pfad mit beiden JARs
auf. Beide Varianten fanden `[lod, turn_order, lod_core]`, mit leeren
`WRONG`- und `FAILED`-Maps. Beim Original stammte `ModManager$Access` aus
`mod-loader-4.3.5.jar` und es existierte `ForkJoinPool.commonPool-worker-1`.
Bei dieser Variante stammte die Klasse aus der Test-JAR und die
ForkJoinPool-Liste war leer. Das belegt die wirksame Einzeländerung und den
erhaltenen Mod-Scan, nicht das Verhalten auf der Xbox.

Der kontrollierte Konsolenjob verwendet weiter Tiramisu `0.2.54.71`,
`skipRawPush=true` und den vorhandenen Raw-Baum. `skipInstallIfPresent=true`
überspringt Download und Installation nur bei exakt nachgewiesener `.71` mit
demselben Paketfamily-Fallback wie der Raw-Boot; andernfalls bricht der Job vor
Download und Boot ab und nennt sichtbare Tiramisu-Kandidaten.

## Hardware-Ergebnis

Der erste Konsolenlauf (`2026-12-26T12-53-14-706Z`) kam im Gegensatz zum
Kontroll-JAR über den alten `SymbolTable::do_lookup`-Absturz hinaus: Alle drei
Mods wurden gefunden und geladen. Danach stürzte `GC Thread#6` bei
`jvm.dll+0x3c3755` im parallelen G1-Code-Root-Cleanup ab. Die Disassembly und
die OpenJDK-25-Quellen ordnen die Stelle `G1CodeRootSetHashTable::bulk_remove`
beziehungsweise `ConcurrentHashTable::do_bulk_delete_locked_for` zu; ein Node-
Zeiger in der Kette war `0x9`. Das beweist einen veränderten Fehlerpfad, aber
nicht die Ursache der Speicherkorruption.

Ein zweiter Lauf mit zusätzlich `-XX:-ClassUnloading`
(`2026-12-26T13-05-33-374Z`) umging diesen GC-Pfad. Wieder wurden alle Mods
geladen und die Event-Verarbeitung gestartet. Kurz danach trat jedoch erneut
`0xc0000374` bei einer 16-Byte-Allokation auf (`seq=159568`, Detector
`jvm.dll+0x7a2542`). Kein Lauf erreichte den Renderer oder einen Present;
die serielle Reflections-Änderung ist daher kein Gesamtfix.

Die Gegenprobe mit dem originalen Kontroll-JAR und ebenfalls
`-XX:-ClassUnloading` (`2026-12-26T13-10-17-306Z`) lud `lod` und `turn_order`,
stürzte aber vor dem Abschluss von `lod_core` mit frischem `hs_err_pid4044.log`
ab. Bei `jvm.dll+0x80c4a0` las `Hardware`/`MethodHandleNatives.resolve` die
Adresse `0x11` mit `RBX=9` im `ResolvedMethodTable::find_method`-Pfad. Der
vorhandene Dump zeigt `next=9`, `state=allocated`, `alloc_tid=6320`,
`free_seq=0` und den lesenden Crash-Thread 1824. Damit verändert die serielle
Variante Fortschritt und Fehlerstelle, aber nicht die zugrunde liegende
Hash-Tabellen-/Heap-Korruption; ein gemeinsamer Schreiber ist weiter unbelegt.

Ein vierter Lauf mit der seriellen JAR, `-XX:-ClassUnloading` und
`-XX:ActiveProcessorCount=1` (`2026-12-26T13-16-36-939Z`) erreichte erstmals
OpenGL: Vier Kontexte und ein reales 960x720-Fenster wurden erzeugt. Danach
blieb `caps.OpenGL33=false`; SC zerstörte den Kontext und die JVM brach in
`GL11C.nglGetString` bei `GlApi.init:133` ab. Es gab keine nonzero Presents.
Das GC-Log beginnt mit `Using Serial`; die JVM-Ergonomics änderten damit neben
der CPU-Zahl auch den GC. Das Ergebnis ist weder ein isolierter CPU-Test noch
ein Fix.

Ein fünfter Lauf installierte Tiramisu `0.2.54.72` mit unveränderter serieller
JAR und denselben JVM-Argumenten (`2026-12-26T14-06-28-538Z`). MSIX-SHA-256:
`49062762c889481ae0ca18bc2e1f9b3d1ca20b2903435567c075d03fe4dcaf68`.
Der Raw-Push wurde übersprungen. Nach `Loaded mod: lod_core` und während
`EventManager: Scanning for event consumers...`, jedoch vor
`Initializing OpenGL`, trat erneut `0xc0000374` auf: TID `4340`, 16-Byte-
In-Flight-Allokation, `seq=162468`, Detector `jvm.dll+0x7a2542`, `overflow=0`.
Es entstanden keine OpenGL-Marker, nonzero Presents oder neue
`hs_err_pid*.log` außerhalb des älteren Bestands. Der `.72`-GL-Patch wurde auf
der Hardware daher nicht erreicht und ist weder bestätigt noch widerlegt.
Die unterschiedlichen `.71`- und `.72`-Verläufe mit identischen JVM-Argumenten
beweisen auch nicht, dass der Patch den Abort verursacht hat.
