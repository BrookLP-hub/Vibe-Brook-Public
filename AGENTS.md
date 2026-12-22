# Verbindlicher Betriebskontext: Xbox Dev Mode

## Zielsystem nicht mit einem Windows-PC verwechseln

- Die produktive Zielkonsole ist eine **Xbox Series S im Dev Mode**. Installation, Start, Dateizugriff und Log-Pull erfolgen über das **Xbox Device Portal (WDP)**.
- Der Controller `sc-console` läuft auf einem **Android-Homedroid**, nicht auf Windows. Pfade wie `/storage/emulated/0/...` sind Android-Pfade.
- Niemals stillschweigend von einem Windows-Host, einer lokalen `C:`-Partition oder Windows-only-Werkzeugen auf dem Homedroid ausgehen.

## `C:/`, `C:\` und `Z:/` in Tiramisu-Logs einordnen

- `C:/`, `C:\`, `D:\` und `Z:\` in Tiramisu-, Spiel- oder JDK-Logs sind zunächst **Gastpfade im VFS der Xbox-App**, keine Nachweise für entsprechende Host-Laufwerke.
- Die von Tiramisu dokumentierte Zuordnung ist: `C:\` → `LocalState\drive_c`, `D:\` → eingebundenes ISO, `Z:\` → Paketverzeichnis.
- Für WDP-Zugriffe auf das Gast-`C:` sind typischerweise `LocalAppData`, der aktuelle `PackageFullName` und ein Pfad unter `/LocalState/drive_c/...` zu verwenden.
- Bei jeder Pfadangabe in Analyse oder Anleitung die Ebene benennen: **Android-Host**, **Xbox/WDP/LocalState** oder **Tiramisu-Gast-VFS**.
- Nicht mit dem Vorschlag antworten, unter Android oder auf einem PC einfach `C:/...` anzulegen. Zuerst über WDP und die tatsächlichen Logs prüfen, welche Pfadebene gemeint ist.

## Diagnoseregeln

- Die reale Paketversion über WDP lesen; weder einem Autoloop-State noch allein einem WDP-Installationscode `0` als Versionsnachweis trauen.
- Vor produktiven Aktionen den aktuellen Zustand read-only prüfen. Deployments, Installationen, Tunnel-Änderungen und das Löschen von Xbox-Daten benötigen ausdrückliche Freigabe.
- Keine Secrets oder realen `config.json`-Inhalte committen. Commits signiert erstellen.

Weitere Betriebsdetails: [sc-console/HOMEDROID-HANDOFF.md](sc-console/HOMEDROID-HANDOFF.md).
