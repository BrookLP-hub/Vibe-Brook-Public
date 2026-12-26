'use strict';
// Severed-Chains-Startzeilen (exe + JVM-Args) - gemeinsam genutzt von
// server.js (SC-Startdateien-Endpunkt) und autoloop.js (Runden-Push).
// .249: die full-Args tragen jetzt -Xlog:...:file=Z:/jvm.log - die JVM
// schreibt damit ihr EIGENES Diagnoselog in den Spieleordner (Z:\ zeigt
// dorthin), das der Log-Pull automatisch einsammelt. Der Grund fuer ein
// JNI_CreateJavaVM-Versagen ist seither lesbar statt ein stummer exit.
// .254 FIX 52: der .249-Dreher erzeugte ein wertloses ERSTES -cp, dessen
// WERT der Launcher als '-Xlog:...' nahm (=> Muell-Classpath PLUS echter
// Classpath doppelt). -Xlog erreichte die JVM NIE - die .16-Runde lieferte
// KEIN jvm.log und scheiterte auf Launcher-Ebene (exit code 1 aus der
// JLI_Launch-Rueckgabe nach main, null JVM-Threads, kein create_vm-Beweis).
// -Xlog jetzt eigener Token vor dem EINZIGEN -cp, sonst byte-identisch zur
// .248-Baseline.
const classpath = 'lod-game-ab5dfe5ba6d4c07464a2f0e67985b9e77e2f7bdb.jar;libs/mod-loader-4.3.5.jar;libs/script-recompiler-0.7.11.jar;libs/mogul-dabas-0.0.1.jar;libs/log4j-core-2.26.1.jar;libs/log4j-api-2.26.1.jar;libs/jansi-2.4.3.jar;libs/lwjgl-assimp-3.4.3.jar;libs/lwjgl-mimalloc-3.4.3.jar;libs/lwjgl-openal-3.4.3.jar;libs/lwjgl-opengl-3.4.3.jar;libs/lwjgl-opengles-3.4.3.jar;libs/lwjgl-opus-3.4.3.jar;libs/lwjgl-sdl-3.4.3.jar;libs/lwjgl-shaderc-3.4.3.jar;libs/lwjgl-spvc-3.4.3.jar;libs/lwjgl-stb-3.4.3.jar;libs/lwjgl-3.4.3.jar;libs/joml-1.10.8.jar;libs/discord-game-sdk4j-v1.0.0.jar;libs/gson-2.13.2.jar;libs/slugify-3.0.7.jar;libs/fastutil-8.5.15.jar;libs/json-20250107.jar;libs/opencsv-5.9.jar;libs/java-diff-utils-4.15.jar;libs/commons-io-2.18.0.jar;libs/jsr305-3.0.2.jar;libs/jna-5.16.0.jar;libs/javacv-1.5.13.jar;libs/ffmpeg-8.0.1-1.5.13-windows-x86_64.jar;libs/ffmpeg-8.0.1-1.5.13.jar;libs/javafx-fxml-21.0.1-win.jar;libs/javafx-controls-21.0.1-win.jar;libs/antlr4-4.13.2.jar;libs/jspecify-1.0.0.jar;libs/biz.aQute.bnd.annotation-7.1.0.jar;libs/error_prone_annotations-2.41.0.jar;libs/org.osgi.annotation.bundle-2.0.0.jar;libs/org.osgi.annotation.versioning-1.1.2.jar;libs/kotlin-stdlib-jdk8-1.8.20.jar;libs/commons-text-1.11.0.jar;libs/commons-lang3-3.13.0.jar;libs/commons-beanutils-1.9.4.jar;libs/commons-collections4-4.4.jar;libs/opencv-4.13.0-1.5.13.jar;libs/openblas-0.3.31-1.5.13.jar;libs/flycapture-2.13.3.31-1.5.9.jar;libs/libdc1394-2.2.6-1.5.9.jar;libs/libfreenect-0.5.7-1.5.9.jar;libs/libfreenect2-0.2.0-1.5.9.jar;libs/librealsense-1.12.4-1.5.9.jar;libs/librealsense2-2.53.1-1.5.9.jar;libs/videoinput-0.200-1.5.9.jar;libs/artoolkitplus-2.3.1-1.5.13.jar;libs/tesseract-5.5.2-1.5.13.jar;libs/leptonica-1.87.0-1.5.13.jar;libs/javacpp-1.5.13.jar;libs/javafx-graphics-21.0.1-win.jar;libs/antlr4-runtime-4.13.2.jar;libs/ST4-4.3.4.jar;libs/antlr-runtime-3.5.3.jar;libs/org.abego.treelayout.core-1.0.3.jar;libs/icu4j-72.1.jar;libs/org.osgi.resource-1.0.0.jar;libs/org.osgi.service.serviceloader-1.0.0.jar;libs/kotlin-stdlib-jdk7-1.8.20.jar;libs/kotlin-stdlib-1.8.20.jar;libs/commons-logging-1.2.jar;libs/commons-collections-3.2.2.jar;libs/javafx-base-21.0.1-win.jar;libs/kotlin-stdlib-common-1.8.20.jar;libs/annotations-13.0.jar;libs/lwjgl-assimp-3.4.3-natives-windows.jar;libs/lwjgl-mimalloc-3.4.3-natives-windows.jar;libs/lwjgl-openal-3.4.3-natives-windows.jar;libs/lwjgl-opengl-3.4.3-natives-windows.jar;libs/lwjgl-opengl-3.4.3-natives-linux.jar;libs/lwjgl-opengles-3.4.3-natives-windows.jar;libs/lwjgl-opus-3.4.3-natives-windows.jar;libs/lwjgl-sdl-3.4.3-natives-windows.jar;libs/lwjgl-shaderc-3.4.3-natives-windows.jar;libs/lwjgl-spvc-3.4.3-natives-windows.jar;libs/lwjgl-stb-3.4.3-natives-windows.jar;libs/lwjgl-stb-3.4.3-natives-linux.jar;libs/lwjgl-glfw-3.4.3.jar;libs/lwjgl-glfw-3.4.3-natives-linux.jar;libs/lwjgl-3.4.3-natives-windows.jar;libs/lwjgl-3.4.3-natives-linux.jar;libs/reflections-0.10.2.jar;libs/semver4j-3.1.0.jar;libs/slf4j-nop-2.0.7.jar;libs/commons-cli-1.6.0.jar;libs/disruptor-3.4.4.jar;libs/javassist-3.28.0-GA.jar;libs/slf4j-api-2.0.7.jar';
// .264 FIX 53d: die alte Auswahl 'os+thread+class+init' UND-verknuepft
// die Tags - nur Nachrichten mit ALLEN VIER Tags matchen, und davon gibt es
// keine: jvm.log blieb deshalb in jeder Runde 0 Bytes. Die .22-Runde
// bewies ausserdem, dass die JVM bis zu einer UNGEFANGENEN JAVA-EXCEPTION
// kommt (geordnetes exit(1)) - ihre Meldung ging an das nicht vorhandene
// stderr. 'exceptions=info' loggt JEDE geworfene Exception MIT Stacktrace
// in jvm.log (die JVM schreibt ihr UL-File selbst, ungepuffert, kein
// Host-CRT-Kontakt - der .263-freopen-Ansatz im Tiramisu wurde revertiert,
// er fastfailte den Launch-Worker).
// .264 FIX 53e: jvm.log war in JEDER Runde 0 Bytes - NICHT wegen der
// Tag-Auswahl, sondern wegen des Pfades: HotSpots UL-File-Output oeffnet
// via os::fopen (logFileOutput.cpp:243) = die ECHTE CRT des Prozesses,
// und der echte OS-Kernel kennt das VFS-Laufwerk Z: NICHT. Der Open
// schlug still fehl, die Fehlermeldung ging ins nichtexistente stderr
// ("Error opening log file"). Der Gast teilt die echte CRT - also
// bekommt sie einen ECHTEN, AppContainer-schreibbaren Pfad direkt ins
// vom Log-Pull gescannte Schatten-Verzeichnis. 'exceptions=info' loggt
// JEDE geworfene Exception MIT Stacktrace (inklusive der ungefangenen
// 'Exception in thread main', auf die die .22/.24-Sessions zusteuern).
// .266 FIX 53g: jvm.log blieb AUCH mit dem 53e-Q:-Pfad 0 Bytes - die
// .265-Runde bewies per 660-Zeichen-Kommandozeilen-Preview, dass -Xlog die
// JVM erreicht. Code-Beweis statt Hypothese: Der Gast bindet die CRT, und
// der PE-Loader biegt per .236-CRT/VFS-Bridge (pe_loader.cpp, trt_crt_
// vfs_override in bridge_msvcrt.cpp) die CRT-Datei-Familie (fopen/_wfopen/
// fwrite/fflush/_fileno) auf VFS-Implementationen um - os::fopen des JVM
// laeuft ALSO durch die VFS-Aufloesung, NICHT durch die blinde echte CRT
// (die Fix-53e-Praemisse war falsch). trt_vfs_resolve_utf16_rw liefert fuer
// NICHT GEMOUNTETE Laufwerke -1 (vfs.cpp:1020) - Q: ist nicht gemountet,
// der Open schlaegt STILL fehl, die UL-Fehlermeldung geht ins unsichtbare
// stderr. Z: IST gemountet, Schreibpfade mappen in den Pull-Bucket
// drive_c/_z_write (vfs.cpp:1056), den der Log-Pull komplett einsammelt.
// Deshalb jetzt: Z:-Pfad mit NEUTRALEM Namen (keine Kollision mit dem
// 0-Byte-Rest von jvm.log, dessen Erzeuger unklar ist) plus als Zweitprobe
// der Q:-Pfad nach jvm-real.log - falls irgendein Pfad doch die echte CRT
// erreicht, faengt ihn die Datei; schlaegt er fehl, ist es harmlos.
// exceptions=info loggt laut exceptions.cpp:151 JEDE geworfene Exception
// mit Klasse, Message und Wurfstelle (UL-File-Output: Append-Modus, Sync-
// Pfad mit fflush JE Zeile, logFileOutput.cpp:280) - inklusive der
// ungefangenen, auf die die Sessions zusteuern.
// .271 FIX 53j: Die .28-Runde bewies per fopen-Strtrace: BEIDE exceptions-
// Outputs werden als Bridge-Slots GEOEFFNET, der printf-Wrapper ist aktiv,
// _lock_file ist gebrueckt - aber NULL UL-Nachricht je geflossen (keine
// Bridge-Pfad-Telemetrie, Dateien 0 Bytes) und NULL stderr-Print (keine
// "msvcrt:"-Zeilen) => vermutlich KEINE ungefangene Exception, sondern
// ein stiller System.exit(1)-artiger Abbruch. NEU: class+load-Output als
// Pipeline-Ende-zu-Ende-Test mit GARANTIERTEN Nachrichten (hunderte
// Klassenladungen direkt nach create_vm) UND als Kontext: die LETZTE
// geladene Klasse vor dem exit(1) nennt die Phase des Scheiterns.
// .268 FIX 53n: ENTScheidungstest nach der .31/Re-Test-Runde. Beweise:
// (1) UL-Maschinerie lebt - Warnungen liefen auf STDOUT (via Fix-64-Capture
//     lesbar). (2) Die Datei-Outputs (Slots) bekamen NIE eine Nachricht -
//     nicht mal die bewiesene cafebabe-NPE (exceptions=info!).
// Testaufbau:
// - all=warning:file=Z:/jvm-warn.log (FRISCHER Name, keine Rotation!):
//   DIESELBEN Warnungen, die stdout erreicht haben, parallel in eine Datei.
//   Kommt Inhalt => Datei-Outputs funktionieren, Break ist tagset-spezifisch.
//   0 Bytes => Datei-Outputs sind generell tot.
// - class+load=info OHNE file= (stdout => Fix-64-Capture): wenn class,load-
//   Zeilen in guest-console.log erscheinen => Tagset emittiert, Break ist
//   am Output-Anhaengen; fehlen sie => Tagset emittiert nie (Fundamental).
// - exceptions-File bleibt als Kontrolle (erwartet weiter 0 B).
// .269 FIX 53o: Die 53n-Runde ENTSCHIED die halbe Saga: jvm-warn.log
// HAT INHALT (os,thread- und cds-Warnungen identisch zu stdout) => UL-
// Datei-Outputs arbeiten ENDE ZU ENDE (Slot->printf->fwrite->Bytes)!
// ABER: class+load=info auf stdout erzeugte NICHT EINE Zeile im Capture,
// exceptions=info blieb trotz bewiesener cafebabe-NPE leer. ALLE je
// gefangenen UL-Meldungen waren ausschliesslich WARNING-Level.
// => VERDACHT: INFO-LEVEL-LOGGING IST GLOBAL TOT (nur warning+ fliesst).
// Entscheidungstest: all=info in eine FRISCHE Datei. Inhalt => info lebt,
// Break ist tagset-spezifisch (dann Runde 3 mit class+load:file). Leer
// => Info-Emission global unterdrueckt => Level-Check-Quelle lesen
// (logTagSet/log-level Emission) und gezielt fixen.
// Fix-76-Runde (22.12.): Diagnose-Args. Beweislage .40: java.exe stirbt bei
// ~2.53s mit exit(1) aus dem jli-Pfad (TerminateProcess(-1,1)) und Tiramisu
// startet es neu - Endlos-Loop, kein Freeze. cafebabe-Fault in JIT-Code auf
// dem JavaMain-Thread dabei => -Xint umgeht den JIT komplett (Probe: stirbt
// der Boot auch interpretiert, ist der JIT entlastet). -Xlog-Reihenfolge
// gedreht: in der .40-Runde verschwand logging=debug aus jvm_args (Probe
// positional vs. arg-spezifisch), exceptions=debug fuer vollstaendige
// Exception-Events. RUECKBAU, sobald die Front das Jug-Verdaechtigt hat.
// Fix 97c (23.12., .62-Runde): Die erste Fix-97-Runde lief tiefer als je
// zuvor (DRGN0/2554 passiert, mitten in DRGN24) und endete im harten
// OS-Kill ohne jede Exception, ohne OOM-HeapDump, ohne Disk-Fehler.
// Ausschluss-Experiment gegen die Dateigroessen-Hypothese: 'all=info'
// (211 MB jvm-info.log, schreibt jede der 87k Unpack-Exceptions DOPPELT)
// und 'logging=debug' fliegen raus; 'gc=info' zeigt Heap/GC kurz vor dem
// Kill. exceptions=info bleibt als unbegrenzte Black-Box.
// Fix 97d (23.12., 14:21-Runde): Das gc.log bewies die Ursache - der
// Unpacker laedt Disc-Puffer als G1-Humongous-Objekte (68M -> 983M ->
// 1592M wachsend), der App-Speicher fraß bei EXAKT 2048 MiB ein
// (-Xmx2G-Heapdeckel), Gast-Commit 1882/4096, keine Dateiaktivitaet
// mehr, dann OS-Kill der eingefrorenen App. -Xmx3G gibt dem Unpack
// Luft (3072 MB Heap < 4096 MB Gast-Budget < 5120 MB OS-Kap).
const xlogArgs = '-Xlog:gc=info:file=Z:/jvm-gc.log::filecount=0 -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=Z:/';
function buildArgs(mode, extraJvmArgs) {
  if (mode === 'version') {
    // Fix-55-Sonde (22.12.): Die .41-Runde bewies die Ursache: 'Error occurred
    // during initialization of VM / java/lang/NoClassDefFoundError:
    // java/lang/Object' (jetzt per fd-Capture lesbar). -Xint aenderte NICHTS
    // => kein JIT-Problem, sondern VM-Init. Diese Sonde liest das jimage
    // (Z:/jdk25/lib/modules) ohne Spielklasse: druckt java.base-Modulinfo =>
    // jimage + Object-Load OK, Fehler liegt woanders. Gleiche Fehlerzeile =>
    // jimage/modules-Lesepfad oder Datei selbst kaputt.
    // SONDE LIEF (22.12., 17:0x): identischer NoClassDefFoundError auch ohne
    // Spielklasse/Klassenpfad/-Xlog => umgebungsunabhaengig, im JDK-Bootstrap.
    // Runde 2 = Obduktion: all=debug in die funktionierende UL-Datei zeigt
    // class,path/module/cds-Entscheidungen und die letzten Zeilen vor dem
    // Object-Tod. Achtung: Log wird pro Boot APPENDIERT (Multi-Boot wächst).
    return '-Xlog:all=debug:file=Z:/jvm-info.log --describe-module java.base';
  }
  const extra = String(extraJvmArgs || '').trim();
  return '-XX:-TieredCompilation -Xmx3G -ea -Djoml.fastmath -Djoml.sinLookup -Djoml.useMathFma --add-opens java.base/java.util=ALL-UNNAMED --add-exports java.base/jdk.internal.misc=ALL-UNNAMED --enable-native-access=ALL-UNNAMED ' + (extra ? extra + ' ' : '') + xlogArgs + ' -cp ' + classpath + ' legend.game.MainWindows';
}
const exe = 'jdk25\\bin\\java.exe';
const launchDir = '.tiramisu';
const launchName = 'steam-launch-exe.txt';
const launchContent = exe + '\n.\n';
module.exports = { exe: exe, classpath: classpath, xlog: xlogArgs, buildArgs: buildArgs, launchDir: launchDir, launchName: launchName, launchContent: launchContent };
