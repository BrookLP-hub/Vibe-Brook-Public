# CI-Standard für Vibe Code Sessions

Diese Anleitung gilt für alle Projekte in diesem Repository und ist als Vorlage für andere Repositories gedacht. Sie erzwingt weder Node.js noch Xbox-Werkzeuge; der vorhandene Build- und Testbefehl des jeweiligen Projekts bleibt maßgeblich.

## Ziel

CI-Änderungen über den Git-/Workflow-Write-Zugang und Draft-Pull-Requests prüfen, ohne die Actions-API zu benötigen und ohne ungefragte Merges auf `main`.

## Verbindlicher Ablauf

### 1. Einen CI-Arbeitsbranch verwenden

- Verwende `vibe/ci-standard-<suffix>`. `<suffix>` kommt bei Vibe aus `git config --global vibe.branch-suffix`.
- Beginne einen neuen Task-Branch vom aktuellen `origin/main`, damit sich unabhängige Changes nicht stapeln. Existieren Branch und PR bereits, verwende sie weiter statt Duplikate zu öffnen.
- Zu Beginn einer CI-Aufgabe darf einmalig gefragt werden: „Darf ich für diese CI-Arbeit `vibe/ci-standard-<suffix>` in diesem Repository erstellen und einen Draft-PR zum Testen öffnen?“
- Nach dieser einmaligen Freigabe sind Branch, Commits, Pushes, Draft-PRs und Workflow-Checks abgedeckt. Nicht bei jedem einzelnen Schritt erneut nachfragen.

```bash
suffix=$(git config --global vibe.branch-suffix)
branch="vibe/ci-standard-$suffix"
git fetch origin main
git checkout "$branch" 2>/dev/null || git checkout -b "$branch" origin/main
```

### 2. Workflows über Git ändern

- Lege oder ändere `.github/workflows/*.yml` auf dem CI-Arbeitsbranch und pushe die Datei über Git. Das ist der Weg über die Workflow-Write-Berechtigung.
- Verwende keine Actions-API und fordere keine zusätzlichen Actions- oder Administrationsrechte an, nur weil ein manueller API-Run oder das Auslesen der Actions-Einstellungen fehlt.
- Starte mit den geringsten nötigen Workflow-Permissions und führe den vorhandenen Test- oder Build-Befehl des Projekts aus.
- `pull_request` ist der zuverlässige Trigger auf einem Arbeitsbranch. `push` auf `main` wird erst nach einem freigegebenen Merge relevant.
- `release` und `workflow_dispatch` benötigen eine Workflow-Datei auf dem Default-Branch. Verlasse dich für die Arbeit auf `ci-standard` nicht allein auf diese Trigger.
- Pfadfilter müssen die tatsächlich geänderten Workflow-, Konfigurations- und Anleitungsdateien enthalten. Sonst bleibt der erwartete Check trotz PR aus.

### 3. Einen sichtbaren PR-Diff erstellen

- GitHub kann für einen Branch ohne Commits oder Dateiunterschiede keinen PR öffnen.
- Erstelle für den ersten PR eine kleine, sachliche Änderung, beispielsweise eine CI-Dokumentation, eine Workflow-Datei oder eine passende Konfiguration. Keine leeren Schein-Commits und keine sinnlosen Dateiänderungen nur für einen grünen Haken.
- Öffne einen Draft-PR gegen `main`. Der PR ist der Auslöser und die sichtbare Arbeitseinheit für den CI-Standard.
- Ein Draft-PR wird nicht allein wegen erfolgreicher Checks gemergt.

### 4. Checks beobachten und Fehler auf demselben Branch beheben

```bash
gh pr checks <pr-nummer> --watch --interval 10
```

- Prüfe bei einem Fehler zuerst das konkrete Log und die auslösende Datei oder den Pfadfilter.
- Behebe die Ursache auf demselben CI-Arbeitsbranch, pushe und beobachte den neuen Check.
- Wiederhole das, bis die Checks bestehen oder ein klarer externer Blocker bleibt.

### 5. Merge und weitere externe Aktionen bleiben separat freigegeben

- Kein direkter Push auf `main` und kein Merge ohne ausdrückliche Freigabe eines fachlichen Meilensteins.
- Keine Releases, Deployments, Tunnel, Produktionszugriffe oder sonstigen öffentlich sichtbaren Aktionen ohne separate ausdrückliche Freigabe.
- Eine Freigabe für den CI-Arbeitsbranch ist keine Freigabe für `main`, ein Release oder ein produktives Zielsystem.
- Wird das Erstellen eines Releases verweigert, diese Verweigerung nicht durch alternative Wege umgehen. Den Stand und die genaue Fehlermeldung berichten.

## Merksatz

**Workflow-Datei über Git → sinnvoller Diff → Draft-PR → Checks beobachten → auf die Meilenstein-Freigabe warten.**
