# Entkoppelte GC/CPU-Matrix für Tiramisu 0.2.54.72

## Ausgangslage

Der Lauf `2026-12-26T13-16-36-939Z` mit Tiramisu `.71`, serieller
Reflections-JAR, `-XX:-ClassUnloading` und `-XX:ActiveProcessorCount=1`
erreicht OpenGL und vier Kontexte. `jvm-gc.log` zeigt `Using Serial`.
Danach meldet SC `OpenGL 3.3 is not supported`; der JVM-Exit-Code ist `0x1`.
Es gibt keine nonzero Presents.

Der Lauf `2026-12-26T14-06-28-538Z` mit Tiramisu `.72` und denselben
JVM-Argumenten zeigt ebenfalls `Using Serial`, bricht aber nach `Loaded mod:
lod_core` während `EventManager: Scanning for event consumers...` vor
`Initializing OpenGL` mit `0xc0000374` ab. Die Diagnose meldet eine
16-Byte-In-Flight-Allokation, `seq=162468`, `caller=jvm.dll+0x7a2542` und vier
leere Stackframes. Die unterschiedlichen Verläufe bei gleichen Argumenten
beweisen weder eine Ursache im `.72`-Patch noch einen GC- oder CPU-Effekt.

## Vorbereitete, noch nicht ausgeführte Läufe

Die Vorlagen liegen unter `sc-console/jobs/templates/` und sind nicht aktiv.
Sie werden erst durch ausdrückliches Kopieren genau einer Vorlage nach
`jobs/pending.json` und ein anschließendes Deployment scharf geschaltet.
`skipInstallIfPresent=true` verlangt die bereits installierte exakte `.72`;
andernfalls bricht der Job vor Download und Boot ab.

| Vorlage | JVM-Zusatzargumente | Frage |
| --- | --- | --- |
| `sc-072-explicit-serial-onecpu.json` | `-XX:-ClassUnloading -XX:ActiveProcessorCount=1 -XX:+UseSerialGC` | Reproduziert die effektiven `.71`-Bedingungen mit explizitem GC und erreicht `.72` OpenGL? |
| `sc-072-explicit-g1-onecpu.json` | `-XX:-ClassUnloading -XX:ActiveProcessorCount=1 -XX:+UseG1GC` | Unterscheidet sich das Ergebnis bei gleicher CPU-Zahl allein durch G1 statt Serial? |
| `sc-072-explicit-serial-defaultcpu.json` | `-XX:-ClassUnloading -XX:+UseSerialGC` | Unterscheidet sich das Ergebnis bei Serial GC allein durch die CPU-Zahl? |

Sinnvolle Reihenfolge: zuerst Serial/One-CPU. Danach genau eine Gegenprobe,
abhängig davon, ob OpenGL erreicht wurde. Kein automatischer Matrix-Lauf.

## Abbruch- und Erfolgskriterien

- `raw-boot-result.json` muss `Xan.Tiramisu_0.2.54.72_x64__x81jywntpvgne`
  und den erwarteten JAR-SHA-256 enthalten.
- `jvm-gc.log` muss den tatsächlich ausgewählten GC zeigen. Weicht er von der
  Vorlage ab, ist der Lauf für die Matrix nicht auswertbar.
- `run-outcome.json` trennt `status`, `openGlReached`, `openGl33`, `exitCode`,
  `gc` und `nonzeroPresents`. Das bisherige `ok` bleibt nur die technische
  Automatisierungsaussage und ist kein Spielbarkeitsergebnis.
- Alte `hs_err_pid*.log`-Dateien werden nur aufgelistet, nicht als neuer
  Absturz dieses Laufs gewertet.
- `opengl33_capable` und nonzero Presents allein beweisen weiterhin keine
  sichtbare oder spielbare Ausgabe.

## Offene Diagnose am Allokationspfad

Die bisherige `RtlCaptureStackBackTrace`-Aufnahme liefert im JVM-Wrapper auf
der Hardware nur `0x0`-Frames. Für eine belastbare Zuordnung der
16-Byte-Allokation wird ein Gast-Stack-bewusster, begrenzter Stackwalk benötigt.
Bis dahin ist der Allokationsort nicht allein aus `caller=jvm.dll+0x7a2542`
zu bestimmen.
