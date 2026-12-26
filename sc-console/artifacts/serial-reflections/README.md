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
