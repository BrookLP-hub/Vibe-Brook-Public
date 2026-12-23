# lod-archive-extractor

Eigenständiger, abhängigkeitsfreier Node.js-Extractor für die Legend-of-Dragoon-BIN/CUEs auf dem Homedroid. Er verarbeitet **ein Image nach dem anderen** und zerlegt rekursiv **MRG-, DEFF- und BPE-Archive**. Die Original-BINs und CUEs bleiben unverändert.

## Aktueller Umfang

- Single-File-CUE mit genau einem `TRACK 01 MODE2/2352` und `INDEX 01 00:00:00`
- Raw-BIN ohne CUE im selben Format
- ISO9660-Verzeichnisse und Dateien aus 2352-Byte-Sektoren
- Rohe `.XA`- und `.IKI`-Dateien inklusive vollständiger 2352-Byte-Sektoren
- MRG inklusive sektoralignierter `DRGN*.BIN`, doppelter/virtueller Einträge und `mrg`-Map
- DEFF
- BPE blockweise mit 64-KiB-Ausgabepuffer
- Rekursive Verarbeitung entpackter Kinder bis Tiefe 32
- Resume nach Abbruch über hidden `.lod-part`-, `.lod-packed`- und `.lod-bpe-source`-Marker

**Nicht enthalten:** SC-Scriptpatches, XA-Audio-Transkodierung, CTMD-Konvertierung, Modell-/Textur-Transformationen und der vollständige Severed-Chains-`files/`-Baum. Multi-Track-CUEs, von null verschiedene INDEX-Offsets, ISO-2048-Images, Multi-Extent-Dateien und Interleaving werden ausdrücklich abgelehnt statt still falsch entpackt zu werden.

## Vorhandene Homedroid-Images

Eingabe: `/storage/emulated/0/Roms/TloD roms`

| Disc | BIN-Grösse | CUE-Layout |
| --- | ---: | --- |
| 1 | 484.951.824 Bytes | ein BIN, MODE2/2352, INDEX 00:00:00 |
| 2 | 576.009.504 Bytes | ein BIN, MODE2/2352, INDEX 00:00:00 |
| 3 | 559.173.888 Bytes | ein BIN, MODE2/2352, INDEX 00:00:00 |
| 4 | 748.204.128 Bytes | ein BIN, MODE2/2352, INDEX 00:00:00 |

Zusammen etwa 2,37 GB Input. Beim Prüfen waren etwa 19 GB auf dem Homedroid frei.

## Voraussetzung

Node.js >= 18.15, keine npm-Dependencies. Das Projekt ist für einen **einmaligen Termux-Job** gedacht, nicht für einen dauerhaft neu startenden Dienst.

## Zuerst nur auflisten

```bash
node lod-archive-extractor/cli.js \
  --input-dir "/storage/emulated/0/Roms/TloD roms" \
  --list
```

## Erste Disc entpacken

```bash
NODE_MAX_OLD_SPACE_SIZE=64 node lod-archive-extractor/cli.js \
  --input-dir "/storage/emulated/0/Roms/TloD roms" \
  --output-dir "/storage/emulated/0/Roms/TloD unpacked" \
  --only "Disc 1" \
  --reserve-mb 1024 \
  --max-rss-mb 256 \
  --max-file-mb 2048
```

Danach dieselbe Befehlsform mit `--only "Disc 2"`, `--only "Disc 3"` und `--only "Disc 4"`. Ohne `--only` werden alle gefundenen Images sortiert und strikt nacheinander verarbeitet.

## Nach einem Abbruch fortsetzen

```bash
NODE_MAX_OLD_SPACE_SIZE=64 node lod-archive-extractor/cli.js \
  --input-dir "/storage/emulated/0/Roms/TloD roms" \
  --output-dir "/storage/emulated/0/Roms/TloD unpacked" \
  --only "Disc 1" \
  --resume
```

Vollständige Zieldateien werden übersprungen. Eine `.part`-Datei wird neu geschrieben; bei Archiven bleiben die gepackte Quelle und das partielle Zielverzeichnis für den Resume erhalten. Marker werden erst nach erfolgreicher Verarbeitung entfernt.

## RAM- und Speicherschutz

- Genau ein geöffneter Disc-Image pro Job; keine parallelen Discs oder Worker.
- `.lod-archive-extractor.lock` am Output-Root verhindert parallele Extractor-Prozesse; ein Lock einer nachweislich beendeten PID wird beim nächsten Start entfernt.
- 64-KiB-I/O-Puffer; ISO-Lesezugriffe bündeln 27 Sektoren (63.504 Bytes).
- BPE: maximal 2.048 Bytes pro Block, 256 Dictionary-Einträge und ein gedeckelter 128-KiB-Expansionsstack.
- MRG: maximal 65.536 Einträge pro Archiv; typisierte Arrays und Offset-Map statt unbegrenzter Objektlisten.
- ISO-Verzeichnistiefe maximal 64, Archivtiefe maximal 32.
- Standard-Abbruch bei mehr als 256 MiB beobachtetem RSS.
- Standard-Reserve: 1 GiB freier Speicher; vor jeder Ausgabedatei wird erneut geprüft.
- Standard-Maximum pro Ausgabedatei: 2 GiB.
- `report.json` pro Disc enthält Zähler, freien Speicher und maximal **beobachteten** RSS. Das ist eine Stichprobe, kein externer Peak-Nachweis.

## Verifikation

```bash
cd lod-archive-extractor
npm test
```

Die Tests erzeugen eigene MODE2/2352-Images mit PVD, ISO-Verzeichnissen, sektoraligniertem `DRGN22.BIN`, verschachtelten MRG-/DEFF-Archiven, mehrblockigem BPE und rohem XA. Sie prüfen Inhalte, `mrg`-Maps, Resume, fehlerhafte Offsets, Pfad-Traversal und Speicherreserve.

Zusätzlicher Stresslauf mit 64 MiB Plain-Datei und 4 MiB BPE-Ausgabe:

- Input-Image: 81.957.792 Bytes
- Extern über Linux `VmHWM` gemessener Peak: **48.404 KiB** (etwa 47,3 MiB)
- Eingestelltes RSS-Limit: 96 MiB
- BPE-SHA-256 und Plain-Datei-SHA-256 jeweils identisch mit der Erwartung
- Laufzeit in der Sandbox: etwa 1,1 Sekunden

## Fehlerverhalten

Der Lauf stoppt beim ersten Fehler. Es wird nicht still mit einer möglicherweise unvollständigen Disc weitergemacht. Nach der Korrektur dient `--resume` dem kontrollierten Weitermachen. Ein erfolgreicher Lauf endet mit `complete: true` in der `report.json` der jeweiligen Disc.
