//! Windows-Aufgabenplanung (per-user, ohne Admin) für Native-Autostart,
//! Native-Backup-Zeitplan und die Ops-Skripte.
//!
//! Die Tasks laufen im Benutzerkontext (`schtasks` ohne `/RU`), damit weder
//! Admin-Rechte noch Dienstkonten nötig sind. Nach einem App-Umzug zeigen die
//! Tasks auf den alten Pfad und müssen neu gesetzt werden.
//!
//! [`ensure_tasks`] prüft alle Nexus-Tasks gegen ein zentral definiertes Soll
//! (Aktion, Argumente, `Hidden`) und setzt abweichende Tasks mit korrekter
//! Aktion neu — Trigger und Settings bleiben dabei erhalten. Fehlende Tasks
//! werden **nicht** neu erfunden, sondern gemeldet. Ohne Admin-Rechte schlägt
//! nur die Reparatur des jeweiligen Tasks fehl; der Rest läuft weiter.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};

pub const AUTOSTART_TASK: &str = "Nexus Native Autostart";
pub const BACKUP_TASK: &str = "Nexus Native Backup";
pub const AUTOSTART_FLAG: &str = "--native-autostart";
pub const BACKUP_FLAG: &str = "--native-backup";

pub const CERT_RENEW_TASK: &str = "Nexus Native Cert Renew";
pub const OFFSITE_BACKUP_TASK: &str = "Nexus Native Offsite Backup";
pub const RESTORE_DRILL_TASK: &str = "Nexus Native Restore Drill";
pub const WATCHDOG_TASK: &str = "Nexus Native Watchdog";
pub const RETENTION_TASK: &str = "Nexus Native Retention";
pub const DB_MAINTENANCE_TASK: &str = "Nexus Native DB Maintenance";
pub const STORAGE_REPORT_TASK: &str = "Nexus Native Storage Report";

/// Alle Nexus-Tasks, die der Manager kennt (Reihenfolge = Anzeige).
pub const TASK_NAMES: [&str; 9] = [
    AUTOSTART_TASK,
    BACKUP_TASK,
    CERT_RENEW_TASK,
    OFFSITE_BACKUP_TASK,
    RESTORE_DRILL_TASK,
    WATCHDOG_TASK,
    RETENTION_TASK,
    DB_MAINTENANCE_TASK,
    STORAGE_REPORT_TASK,
];

const SCHTASKS_TIMEOUT: Duration = Duration::from_secs(20);
/// `Set-ScheduledTask` kann bei großen Tasks einige Sekunden brauchen.
const TASK_REPAIR_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskStatus {
    pub supported: bool,
    pub enabled: bool,
    pub task_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetAutostartResult {
    pub enabled: bool,
}

// ── Soll-Definition (zentral) ─────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskKind {
    /// Manager-EXE mit einem Headless-Flag (`--native-backup`).
    Manager,
    /// `wscript //B <data>\run-hidden.vbs <data>\<skript>.ps1`.
    HiddenScript,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TaskSpec {
    pub name: &'static str,
    pub kind: TaskKind,
    /// Flag (Manager) oder Skriptname (HiddenScript).
    pub target: &'static str,
    pub description: &'static str,
    /// Soll-Trigger (Anzeige/Prüfung); `None` = Trigger bleibt unangetastet.
    pub schedule: Option<TaskSchedule>,
}

/// Soll-Zeitplan für wiederkehrende Tasks. Wird bei der Reparatur **nicht**
/// erzwungen (Trigger bleiben erhalten); er dient der Anzeige und der
/// Installationshilfe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskSchedule {
    Daily { time: &'static str },
    Weekly { day: Weekday, time: &'static str },
    Monthly { day: u32, time: &'static str },
    Interval { minutes: u32 },
}

impl TaskSchedule {
    /// `schtasks`-Argumente (`/SC …`), die den Soll-Zeitplan erzeugen.
    pub fn schtasks_args(&self) -> Vec<String> {
        match *self {
            Self::Daily { time } => vec!["/SC".into(), "DAILY".into(), "/ST".into(), time.into()],
            Self::Weekly { day, time } => vec![
                "/SC".into(),
                "WEEKLY".into(),
                "/D".into(),
                day.schtasks_name().into(),
                "/ST".into(),
                time.into(),
            ],
            Self::Monthly { day, time } => vec![
                "/SC".into(),
                "MONTHLY".into(),
                "/D".into(),
                day.to_string(),
                "/ST".into(),
                time.into(),
            ],
            Self::Interval { minutes } => vec![
                "/SC".into(),
                "MINUTE".into(),
                "/MO".into(),
                minutes.to_string(),
            ],
        }
    }

    /// Kurztext für Anzeige/Logs (z. B. "täglich 04:15").
    pub fn label(&self) -> String {
        match *self {
            Self::Daily { time } => format!("täglich {time}"),
            Self::Weekly { day, time } => format!("wöchentlich ({}) {time}", day.label()),
            Self::Monthly { day, time } => format!("monatlich am {day}. {time}"),
            Self::Interval { minutes } => format!("alle {minutes} Minuten"),
        }
    }
}

/// Wochentag laut `schtasks /D` (deutsche und englische Schreibweise).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Weekday {
    Monday,
}

impl Weekday {
    pub fn schtasks_name(self) -> &'static str {
        match self {
            Self::Monday => "MON",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Monday => "Montag",
        }
    }
}

/// Erwartete Aktionen aller Nexus-Tasks. Eine Änderung hier ist die einzige
/// Stelle, an der die Soll-Aktion gepflegt wird.
pub const TASK_SPECS: [TaskSpec; 9] = [
    TaskSpec {
        name: AUTOSTART_TASK,
        kind: TaskKind::HiddenScript,
        target: "autostart-wrapper.ps1",
        description: "Nexus Native-Stack beim Anmelden starten (ohne Fenster).",
        schedule: None,
    },
    TaskSpec {
        name: BACKUP_TASK,
        kind: TaskKind::Manager,
        target: BACKUP_FLAG,
        description: "Nexus Native-Backup (taeglich, Aufbewahrung laut manager-settings.json).",
        schedule: None,
    },
    TaskSpec {
        name: CERT_RENEW_TASK,
        kind: TaskKind::HiddenScript,
        target: "cert-renew.ps1",
        description: "TLS-Zertifikat erneuern, wenn die Restlaufzeit knapp wird.",
        schedule: Some(TaskSchedule::Weekly {
            day: Weekday::Monday,
            time: "04:10",
        }),
    },
    TaskSpec {
        name: OFFSITE_BACKUP_TASK,
        kind: TaskKind::HiddenScript,
        target: "offsite-backup.ps1",
        description: "Verschluesseltes Off-site-Backup.",
        schedule: Some(TaskSchedule::Daily { time: "03:30" }),
    },
    TaskSpec {
        name: RESTORE_DRILL_TASK,
        kind: TaskKind::HiddenScript,
        target: "restore-drill.ps1",
        description: "Restore-Drill des neuesten Off-site-Backups.",
        schedule: Some(TaskSchedule::Monthly {
            day: 1,
            time: "05:00",
        }),
    },
    TaskSpec {
        name: WATCHDOG_TASK,
        kind: TaskKind::HiddenScript,
        target: "watchdog.ps1",
        description: "Betriebspruefungen und Neustart bei Stoerung.",
        schedule: Some(TaskSchedule::Interval { minutes: 5 }),
    },
    TaskSpec {
        name: RETENTION_TASK,
        kind: TaskKind::HiddenScript,
        target: "retention.ps1",
        description: "Aufbewahrung: lokale GFS-Backups, Off-site-Monatsarchiv, DB-Retention.",
        schedule: Some(TaskSchedule::Daily { time: "04:15" }),
    },
    TaskSpec {
        name: DB_MAINTENANCE_TASK,
        kind: TaskKind::HiddenScript,
        target: "db-maintenance.ps1",
        description: "Monatliche DB-Wartung: VACUUM (ANALYZE) und Groesse/Bloat-Bericht.",
        schedule: Some(TaskSchedule::Monthly {
            day: 1,
            time: "04:30",
        }),
    },
    TaskSpec {
        name: STORAGE_REPORT_TASK,
        kind: TaskKind::HiddenScript,
        target: "storage-report.ps1",
        description: "Woechentlicher Dateispeicher-Bericht (nur Bericht, loescht nichts).",
        schedule: Some(TaskSchedule::Weekly {
            day: Weekday::Monday,
            time: "06:00",
        }),
    },
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpectedAction {
    pub execute: String,
    pub arguments: String,
}

impl ExpectedAction {
    /// Eine Zeile für Anzeige/Logs.
    pub fn display(&self) -> String {
        if self.arguments.trim().is_empty() {
            format!("\"{}\"", self.execute)
        } else {
            format!("\"{}\" {}", self.execute, self.arguments)
        }
    }
}

pub fn hidden_wrapper(data_dir: &Path) -> PathBuf {
    data_dir.join("run-hidden.vbs")
}

pub fn script_path(data_dir: &Path, spec: &TaskSpec) -> Option<PathBuf> {
    match spec.kind {
        TaskKind::Manager => None,
        TaskKind::HiddenScript => Some(data_dir.join(spec.target)),
    }
}

/// Bevorzugt den festen System-PowerShell-Pfad statt PATH-Auflösung.
fn powershell_exe() -> PathBuf {
    if let Some(root) = std::env::var_os("SystemRoot") {
        let candidate = PathBuf::from(root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from("powershell.exe")
}

fn wscript_exe() -> PathBuf {
    if let Some(root) = std::env::var_os("SystemRoot") {
        let candidate = PathBuf::from(root).join("System32").join("wscript.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from("wscript.exe")
}

/// Soll-Aktion eines Tasks (ohne Seiteneffekte, damit testbar).
pub fn expected_action(spec: &TaskSpec, data_dir: &Path, manager_exe: &Path) -> ExpectedAction {
    match spec.kind {
        TaskKind::Manager => ExpectedAction {
            execute: manager_exe.to_string_lossy().to_string(),
            arguments: spec.target.to_string(),
        },
        TaskKind::HiddenScript => ExpectedAction {
            execute: wscript_exe().to_string_lossy().to_string(),
            arguments: format!(
                "//B \"{}\" \"{}\"",
                hidden_wrapper(data_dir).display(),
                data_dir.join(spec.target).display()
            ),
        },
    }
}

// ── Ist-Zustand (PowerShell-JSON) ───────────────────────────────────────

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct ObservedTask {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub exists: bool,
    #[serde(default)]
    pub execute: String,
    #[serde(default)]
    pub arguments: String,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub state: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskHealth {
    Ok,
    Repaired,
    Missing,
    Mismatch,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskReport {
    pub name: String,
    pub status: TaskHealth,
    pub detail: String,
    pub expected_action: String,
    pub actual_action: Option<String>,
    pub hidden: Option<bool>,
    pub problems: Vec<String>,
    pub repaired: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnsureReport {
    pub supported: bool,
    pub checked_at: String,
    pub repaired: usize,
    pub healthy: usize,
    pub problems: usize,
    pub entries: Vec<TaskReport>,
}

impl EnsureReport {
    fn from_entries(supported: bool, repaired: usize, entries: Vec<TaskReport>) -> Self {
        let healthy = entries
            .iter()
            .filter(|entry| matches!(entry.status, TaskHealth::Ok | TaskHealth::Repaired))
            .count();
        let problems = entries.len() - healthy;
        Self {
            supported,
            checked_at: Utc::now().to_rfc3339(),
            repaired,
            healthy,
            problems,
            entries,
        }
    }

    pub fn all_ok(&self) -> bool {
        self.supported && self.problems == 0
    }
}

// ── Vergleich (Soll/Ist) ────────────────────────────────────────────────

/// Zerlegt Argumentzeichenketten in Tokens; Anführungszeichen gruppieren.
pub fn tokenize_arguments(value: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for ch in value.chars() {
        match ch {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !current.is_empty() {
                    tokens.push(current.clone());
                    current.clear();
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

/// Vergleichsform für Pfade: Slash-Richtung und Groß/Klein sind egal.
pub fn normalize_path(value: &str) -> String {
    value
        .trim()
        .trim_matches('"')
        .replace('/', "\\")
        .to_lowercase()
}

fn has_separator(value: &str) -> bool {
    value.contains('\\') || value.contains('/')
}

/// Vergleicht zwei Programm-Pfade. Ein blanker Dateiname (`wscript.exe`) ist
/// dann akzeptabel, wenn der Dateiname übereinstimmt.
pub fn same_executable(expected: &str, actual: &str) -> bool {
    let expected_normalized = normalize_path(expected);
    let actual_normalized = normalize_path(actual);
    if expected_normalized == actual_normalized {
        return true;
    }
    if !has_separator(expected) || !has_separator(actual) {
        let expected_name = expected_normalized.rsplit('\\').next().unwrap_or("");
        let actual_name = actual_normalized.rsplit('\\').next().unwrap_or("");
        return !expected_name.is_empty() && expected_name == actual_name;
    }
    false
}

fn same_argument_token(expected: &str, actual: &str) -> bool {
    if expected.eq_ignore_ascii_case(actual) {
        return true;
    }
    normalize_path(expected) == normalize_path(actual)
}

/// Vergleicht Argumente tokenweise (Reihenfolge relevant, Quoting/Slash egal).
pub fn same_arguments(expected: &str, actual: &str) -> bool {
    let expected = tokenize_arguments(expected);
    let actual = tokenize_arguments(actual);
    expected.len() == actual.len()
        && expected
            .iter()
            .zip(actual.iter())
            .all(|(left, right)| same_argument_token(left, right))
}

fn exists_on_disk(value: &str) -> Option<bool> {
    let value = value.trim().trim_matches('"');
    if value.is_empty() || !has_separator(value) {
        return None;
    }
    Some(Path::new(value).is_file())
}

/// Ergebnis des reinen Soll/Ist-Vergleichs (ohne Prozesszugriff).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskComparison {
    /// Abweichungen, die durch Neusetzen der Aktion behebbar sind.
    pub task_problems: Vec<String>,
    /// Voraussetzungen außerhalb des Tasks (fehlende EXE/Skripte).
    pub path_problems: Vec<String>,
    pub hidden: Option<bool>,
}

impl TaskComparison {
    pub fn all(&self) -> Vec<String> {
        let mut all = self.path_problems.clone();
        all.extend(self.task_problems.iter().cloned());
        all
    }

    pub fn repairable(&self) -> bool {
        !self.task_problems.is_empty()
    }
}

/// Vergleicht Task und Soll, getrennt nach reparierbaren Task-Abweichungen und
/// äußeren Voraussetzungen (fehlende Dateien).
pub fn compare_task(
    expected: &ExpectedAction,
    observed: &ObservedTask,
    path_problems: Vec<String>,
) -> TaskComparison {
    let mut task_problems = Vec::new();
    let mut path_problems = path_problems;
    let same_exe = same_executable(&expected.execute, &observed.execute);
    if !same_exe {
        task_problems.push(format!(
            "Aktion zeigt auf \"{}\" statt \"{}\".",
            observed.execute.trim(),
            expected.execute.trim()
        ));
    } else if let Some(false) = exists_on_disk(&observed.execute) {
        // Datei am Soll-Pfad fehlt: das behebt kein Neusetzen der Aktion.
        path_problems.push(format!(
            "Programmdatei der Task-Aktion fehlt: {}",
            observed.execute.trim()
        ));
    }
    if !same_arguments(&expected.arguments, &observed.arguments) {
        task_problems.push(format!(
            "Argumente weichen ab (erwartet {}, gefunden {}).",
            expected.arguments.trim(),
            observed.arguments.trim()
        ));
    }
    if !observed.hidden {
        task_problems.push("Task ist sichtbar (Hidden nicht gesetzt).".into());
    }
    TaskComparison {
        task_problems,
        path_problems,
        hidden: Some(observed.hidden),
    }
}

/// Prüft einen Task gegen das Soll. `path_problems` sind Vorab-Prüfungen
/// (Manager-EXE/Skript vorhanden), die unabhängig vom Task gelten.
pub fn check_task(
    spec: &TaskSpec,
    expected: &ExpectedAction,
    observed: Option<&ObservedTask>,
    path_problems: Vec<String>,
) -> TaskReport {
    let actual_action = observed.map(|task| {
        if task.arguments.trim().is_empty() {
            format!("\"{}\"", task.execute)
        } else {
            format!("\"{}\" {}", task.execute, task.arguments)
        }
    });

    let Some(observed) = observed else {
        let mut problems = path_problems;
        problems.insert(0, "Task fehlt in der Aufgabenplanung.".into());
        return TaskReport {
            name: spec.name.into(),
            status: TaskHealth::Missing,
            detail: "Task fehlt in der Aufgabenplanung — bitte Installer/Aufgabenplanung pruefen."
                .into(),
            expected_action: expected.display(),
            actual_action: None,
            hidden: None,
            problems,
            repaired: false,
        };
    };

    if !observed.exists {
        let mut problems = path_problems;
        problems.insert(0, "Task fehlt in der Aufgabenplanung.".into());
        return TaskReport {
            name: spec.name.into(),
            status: TaskHealth::Missing,
            detail: "Task fehlt in der Aufgabenplanung — bitte Installer/Aufgabenplanung pruefen."
                .into(),
            expected_action: expected.display(),
            actual_action: None,
            hidden: None,
            problems,
            repaired: false,
        };
    }

    let comparison = compare_task(expected, observed, path_problems);
    let problems = comparison.all();

    if problems.is_empty() {
        return TaskReport {
            name: spec.name.into(),
            status: TaskHealth::Ok,
            detail: "Task vorhanden, Aktion/Argumente korrekt, ausgeblendet.".into(),
            expected_action: expected.display(),
            actual_action,
            hidden: comparison.hidden,
            problems,
            repaired: false,
        };
    }

    // Nur Task-Abweichungen sind reparierbar. Fehlt dagegen die Ziel-Datei,
    // würde ein Neusetzen der Aktion ins Leere laufen -> ehrlicher Fehler.
    let status = if comparison.repairable() {
        TaskHealth::Mismatch
    } else {
        TaskHealth::Error
    };
    let detail = if comparison.repairable() {
        problems.join(" ")
    } else {
        format!(
            "Task-Aktion ist korrekt, aber die Voraussetzungen fehlen: {}",
            comparison.path_problems.join(" ")
        )
    };
    TaskReport {
        name: spec.name.into(),
        status,
        detail,
        expected_action: expected.display(),
        actual_action,
        hidden: comparison.hidden,
        problems,
        repaired: false,
    }
}

// ── Prozesszugriffe ────────────────────────────────────────────────────

fn schtasks(args: &[&str]) -> Result<std::process::Output, String> {
    if !cfg!(windows) {
        return Err("Aufgabenplanung ist nur unter Windows verfügbar.".into());
    }
    let mut command = Command::new("schtasks");
    command.args(args);
    crate::winproc::output_timeout(command, SCHTASKS_TIMEOUT)
        .ok_or_else(|| format!("schtasks {}: Zeitüberschreitung.", args.join(" ")))
}

fn stderr_of(output: &std::process::Output) -> String {
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    text.trim().to_string()
}

fn query_text(name: &str) -> Option<String> {
    let output = schtasks(&["/Query", "/TN", name, "/FO", "LIST", "/V"]).ok()?;
    if !output.status.success() {
        return None;
    }
    Some(stderr_of(&output))
}

fn looks_disabled(text: &str) -> bool {
    for line in text.lines() {
        let lower = line.to_lowercase();
        // Nur Zustandszeilen werten; Einstellungen wie „Leerlaufzeit:
        // Deaktiviert“ dürfen den Task nicht als deaktiviert markieren.
        let is_state = lower.starts_with("status:")
            || lower.contains("status der geplanten aufgabe")
            || lower.contains("scheduled task state");
        if is_state && (lower.contains("disabled") || lower.contains("deaktiviert")) {
            return true;
        }
    }
    false
}

/// Status eines Tasks: vorhanden und nicht deaktiviert.
pub fn status(name: &str) -> TaskStatus {
    let text = query_text(name);
    TaskStatus {
        supported: cfg!(windows),
        enabled: text
            .as_deref()
            .map(|text| !looks_disabled(text))
            .unwrap_or(false),
        task_name: name.to_string(),
    }
}

pub fn exists(name: &str) -> bool {
    query_text(name).is_some()
}

/// Rohausgabe von `schtasks /Query /V` (für Tests/Diagnose).
pub fn details(name: &str) -> Option<String> {
    query_text(name)
}

/// Liest Aktion, Argumente und `Hidden` aller Tasks in **einem** PowerShell-Lauf.
pub fn query_tasks(names: &[&str]) -> Result<BTreeMap<String, ObservedTask>, String> {
    if !cfg!(windows) {
        return Err("Aufgabenplanung ist nur unter Windows verfügbar.".into());
    }
    if names.is_empty() {
        return Ok(BTreeMap::new());
    }
    let list = names
        .iter()
        .map(|name| crate::elevation::ps_quote(name))
        .collect::<Vec<_>>()
        .join(", ");
    let script = format!(
        "$ErrorActionPreference = 'SilentlyContinue'\n\
$names = @({list})\n\
$result = foreach ($name in $names) {{\n\
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue\n\
  if (-not $task) {{ [pscustomobject]@{{ name = $name; exists = $false; execute = ''; arguments = ''; hidden = $false; state = '' }}; continue }}\n\
  $action = $task.Actions | Select-Object -First 1\n\
  [pscustomobject]@{{\n\
    name = $name\n\
    exists = $true\n\
    execute = [string]$action.Execute\n\
    arguments = [string]$action.Arguments\n\
    hidden = [bool]$task.Settings.Hidden\n\
    state = [string]$task.State\n\
  }}\n\
}}\n\
ConvertTo-Json -InputObject @($result) -Compress -Depth 3\n"
    );
    let output = run_powershell_script("nexus-task-query", &script, SCHTASKS_TIMEOUT)?;
    if !output.success {
        return Err(format!("Task-Abfrage fehlgeschlagen: {}", output.error));
    }
    parse_query_json(&output.stdout)
}

/// Parst die PowerShell-Ausgabe (`[ {...}, {...} ]` oder ein Objekt).
pub fn parse_query_json(text: &str) -> Result<BTreeMap<String, ObservedTask>, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(BTreeMap::new());
    }
    let value: serde_json::Value = serde_json::from_str(trimmed)
        .map_err(|error| format!("Task-Abfrage ist kein JSON: {error}"))?;
    let items: Vec<ObservedTask> = match value {
        serde_json::Value::Array(items) => items
            .into_iter()
            .filter_map(|item| serde_json::from_value(item).ok())
            .collect(),
        serde_json::Value::Object(_) => serde_json::from_value(value)
            .map(|item| vec![item])
            .map_err(|error| format!("Task-Abfrage: {error}"))?,
        _ => return Err("Task-Abfrage hat ein unerwartetes Format.".into()),
    };
    let mut map = BTreeMap::new();
    for item in items {
        if item.name.trim().is_empty() {
            continue;
        }
        map.insert(item.name.clone(), item);
    }
    Ok(map)
}

struct ScriptOutput {
    success: bool,
    stdout: String,
    error: String,
}

/// Führt ein PowerShell-Skript aus einer temporären Datei aus (kein Shell-String
/// aus der UI, nur fest verdrahtete Skripte).
fn run_powershell_script(
    prefix: &str,
    script: &str,
    timeout: Duration,
) -> Result<ScriptOutput, String> {
    if !cfg!(windows) {
        return Err("Aufgabenplanung ist nur unter Windows verfügbar.".into());
    }
    let path = std::env::temp_dir().join(format!("{}-{}.ps1", prefix, std::process::id()));
    std::fs::write(&path, script).map_err(|error| format!("Task-Skript: {error}"))?;
    let mut command = Command::new(powershell_exe());
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &path.to_string_lossy().to_string(),
    ]);
    let output = crate::winproc::output_timeout(command, timeout);
    let _ = std::fs::remove_file(&path);
    let output = output.ok_or("PowerShell-Task: Zeitüberschreitung.")?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Ok(ScriptOutput {
        success: output.status.success(),
        stdout,
        error: if stderr.is_empty() {
            format!("Exit {:?}", output.status.code())
        } else {
            stderr
        },
    })
}

/// Setzt die Aktion eines vorhandenen Tasks neu und blendet ihn aus. Trigger
/// und übrige Settings bleiben erhalten (`Set-ScheduledTask` ohne `-Trigger`).
fn repair_task(spec: &TaskSpec, expected: &ExpectedAction) -> Result<(), String> {
    let script = format!(
        "$ErrorActionPreference = 'Stop'\n\
$task = Get-ScheduledTask -TaskName {name} -ErrorAction Stop\n\
$action = New-ScheduledTaskAction -Execute {execute} -Argument {arguments}\n\
$settings = $task.Settings\n\
$settings.Hidden = $true\n\
Set-ScheduledTask -TaskName {name} -Action $action -Settings $settings | Out-Null\n",
        name = crate::elevation::ps_quote(spec.name),
        execute = crate::elevation::ps_quote(&expected.execute),
        arguments = crate::elevation::ps_quote(&expected.arguments),
    );
    let output = run_powershell_script("nexus-task-repair", &script, TASK_REPAIR_TIMEOUT)?;
    if output.success {
        Ok(())
    } else {
        Err(output.error)
    }
}

// ── Soll/Ist-Lauf ──────────────────────────────────────────────────────

fn expected_path_problems(spec: &TaskSpec, data_dir: &Path, manager_exe: &Path) -> Vec<String> {
    let mut problems = Vec::new();
    match spec.kind {
        TaskKind::Manager => {
            if !manager_exe.is_file() {
                problems.push(format!("Manager-EXE fehlt: {}", manager_exe.display()));
            }
        }
        TaskKind::HiddenScript => {
            if !hidden_wrapper(data_dir).is_file() {
                problems.push(format!(
                    "Wrapper fehlt: {}",
                    hidden_wrapper(data_dir).display()
                ));
            }
            if let Some(script) = script_path(data_dir, spec) {
                if !script.is_file() {
                    problems.push(format!("Skript fehlt: {}", script.display()));
                }
            }
        }
    }
    problems
}

fn run_evaluate(data_dir: &Path, manager_exe: &Path, repair: bool) -> EnsureReport {
    let supported = cfg!(windows);
    if !supported {
        let entries = TASK_SPECS
            .iter()
            .map(|spec| TaskReport {
                name: spec.name.into(),
                status: TaskHealth::Error,
                detail: "Aufgabenplanung ist nur unter Windows verfügbar.".into(),
                expected_action: String::new(),
                actual_action: None,
                hidden: None,
                problems: vec!["Aufgabenplanung ist nur unter Windows verfügbar.".into()],
                repaired: false,
            })
            .collect();
        return EnsureReport::from_entries(false, 0, entries);
    }

    let names: Vec<&str> = TASK_SPECS.iter().map(|spec| spec.name).collect();
    let query_error = match query_tasks(&names) {
        Ok(map) => {
            let mut entries = Vec::new();
            let mut repaired = 0;
            for spec in TASK_SPECS.iter() {
                let expected = expected_action(spec, data_dir, manager_exe);
                let observed = map.get(spec.name);
                let mut report = check_task(
                    spec,
                    &expected,
                    observed,
                    expected_path_problems(spec, data_dir, manager_exe),
                );
                if repair && report.status == TaskHealth::Mismatch {
                    match repair_task(spec, &expected) {
                        Ok(()) => {
                            // Nachkontrolle: nur „repariert“, wenn es jetzt stimmt.
                            let mut after = check_task(
                                spec,
                                &expected,
                                query_tasks(&[spec.name])
                                    .ok()
                                    .and_then(|map| map.get(spec.name).cloned())
                                    .as_ref(),
                                expected_path_problems(spec, data_dir, manager_exe),
                            );
                            if after.status == TaskHealth::Ok {
                                repaired += 1;
                                after.status = TaskHealth::Repaired;
                                after.repaired = true;
                                after.detail =
                                    "Task wurde auf die erwartete Aktion gesetzt (Trigger erhalten)."
                                        .into();
                                after.problems.clear();
                                report = after;
                            } else {
                                report.status = TaskHealth::Error;
                                report.detail = format!(
                                    "Reparatur ohne Erfolg; Task weicht weiter ab: {}",
                                    after.detail
                                );
                                report.problems.extend(after.problems);
                            }
                        }
                        Err(error) => {
                            report.status = TaskHealth::Error;
                            report.detail = format!(
                                "Task konnte nicht repariert werden (Admin-Rechte?): {error}"
                            );
                            report.problems.push(error);
                        }
                    }
                }
                entries.push(report);
            }
            return EnsureReport::from_entries(true, repaired, entries);
        }
        Err(error) => error,
    };

    let entries = TASK_SPECS
        .iter()
        .map(|spec| TaskReport {
            name: spec.name.into(),
            status: TaskHealth::Error,
            detail: format!("Task-Status nicht lesbar: {query_error}"),
            expected_action: String::new(),
            actual_action: None,
            hidden: None,
            problems: vec![query_error.clone()],
            repaired: false,
        })
        .collect();
    EnsureReport::from_entries(true, 0, entries)
}

/// Prüft alle Nexus-Tasks gegen das Soll (ohne etwas zu ändern).
pub fn task_status(data_dir: &Path, manager_exe: &Path) -> EnsureReport {
    run_evaluate(data_dir, manager_exe, false)
}

/// Prüft alle Nexus-Tasks und repariert Abweichungen (Aktion + Hidden,
/// Trigger erhalten). Fehlende Tasks werden nur gemeldet, nicht angelegt.
pub fn ensure_tasks(data_dir: &Path, manager_exe: &Path) -> EnsureReport {
    run_evaluate(data_dir, manager_exe, true)
}

/// Manager-EXE des laufenden Prozesses (Fallback für Tests/CLI).
pub fn manager_exe() -> PathBuf {
    std::env::current_exe().unwrap_or_else(|_| PathBuf::from("nexus-manager.exe"))
}

/// Installierter Manager (Autostart-/Backup-Task zeigt darauf). Nur für
/// Diagnose/Tests; der Reparaturpfad nutzt immer [`manager_exe`].
pub fn installed_manager_exe() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
    [
        local.join("Aetos Control Center").join("nexus-manager.exe"),
        local.join("Aetos").join("nexus-manager.exe"),
        local
            .join("FreakItOut Control Center")
            .join("nexus-manager.exe"),
    ]
    .into_iter()
    .find(|path| path.is_file())
}

// ── Bestehende Task-Verwaltung (Autostart/Backup) ─────────────────────

fn task_action(exe: &Path, args: &[&str]) -> String {
    let mut action = format!("\"{}\"", exe.display());
    for arg in args {
        action.push(' ');
        action.push_str(arg);
    }
    action
}

fn create_task(
    name: &str,
    exe: &Path,
    args: &[&str],
    schedule_args: &[&str],
    logon_fallback: bool,
) -> Result<(), String> {
    let action = task_action(exe, args);
    let mut full = vec!["/Create", "/F", "/TN", name, "/TR", &action];
    full.extend_from_slice(schedule_args);
    let output = schtasks(&full)?;
    if output.status.success() {
        return Ok(());
    }
    let error = stderr_of(&output);
    // `schtasks /SC ONLOGON` verlangt je nach Richtlinie Admin-Rechte. Die
    // Task-Scheduler-API legt denselben per-user Logon-Task ohne UAC an.
    if logon_fallback {
        return match create_logon_task_api(name, exe, args) {
            Ok(()) => Ok(()),
            Err(fallback_error) => Err(format!(
                "Task {name} konnte nicht angelegt werden: {error} (Fallback: {fallback_error})"
            )),
        };
    }
    Err(format!("Task {name} konnte nicht angelegt werden: {error}"))
}

/// Per-user Logon-Task über die Task-Scheduler-API (kein Admin nötig).
#[cfg(windows)]
fn create_logon_task_api(name: &str, exe: &Path, args: &[&str]) -> Result<(), String> {
    let principal = crate::secrets::current_principal()?;
    let argument = args.join(" ");
    let script = format!(
        "$ErrorActionPreference = 'Stop'\n\
$action = New-ScheduledTaskAction -Execute {} -Argument {}\n\
$trigger = New-ScheduledTaskTrigger -AtLogOn -User {}\n\
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -Hidden\n\
Register-ScheduledTask -TaskName {} -Action $action -Trigger $trigger -Settings $settings -Description {} -Force | Out-Null\n",
        crate::elevation::ps_quote(&exe.to_string_lossy()),
        crate::elevation::ps_quote(&argument),
        crate::elevation::ps_quote(&principal),
        crate::elevation::ps_quote(name),
        crate::elevation::ps_quote("Nexus Native-Stack beim Anmelden starten (ohne Fenster)."),
    );
    let path = std::env::temp_dir().join(format!(
        "nexus-task-{}-{}.ps1",
        std::process::id(),
        name.replace(' ', "-")
    ));
    std::fs::write(&path, script).map_err(|error| format!("Task-Skript: {error}"))?;
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &path.to_string_lossy().to_string(),
    ]);
    let output = crate::winproc::output_timeout(command, SCHTASKS_TIMEOUT);
    let _ = std::fs::remove_file(&path);
    let output = output.ok_or("PowerShell-Task: Zeitüberschreitung.")?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "PowerShell-Task fehlgeschlagen: {}",
            stderr_of(&output)
        ))
    }
}

#[cfg(not(windows))]
fn create_logon_task_api(_name: &str, _exe: &Path, _args: &[&str]) -> Result<(), String> {
    Err("Aufgabenplanung ist nur unter Windows verfügbar.".into())
}

/// Legt den Autostart-Task an (bei jeder Anmeldung, aktueller Benutzer).
pub fn create_autostart(exe: &Path) -> Result<(), String> {
    create_task(
        AUTOSTART_TASK,
        exe,
        &[AUTOSTART_FLAG],
        &["/SC", "ONLOGON"],
        true,
    )
}

/// Legt einen Ops-Task (verstecktes PowerShell-Skript) mit Soll-Zeitplan an.
/// Fehlende Tasks werden nur auf ausdrückliche Anfrage erzeugt (nicht durch
/// `ensure_tasks`), damit der Manager keine Tasks erfindet.
pub fn create_ops_task(data_dir: &Path, spec: &TaskSpec) -> Result<(), String> {
    let schedule = spec
        .schedule
        .ok_or_else(|| format!("Task {} hat keinen Zeitplan.", spec.name))?;
    if spec.kind != TaskKind::HiddenScript {
        return Err(format!("Task {} ist kein Skript-Task.", spec.name));
    }
    // Ehrlich bleiben: ohne Wrapper/Skript keine Task anlegen (sie würde nur
    // scheitern). Die Datei-Prüfung ist reines Lesen.
    let problems = expected_path_problems(spec, data_dir, &manager_exe());
    if let Some(problem) = problems.first() {
        return Err(format!(
            "Task {} nicht angelegt: {} (Skripte nach C:\\ProgramData\\Nexus kopieren)",
            spec.name, problem
        ));
    }
    let expected = expected_action(spec, data_dir, &manager_exe());
    let action_display = expected.display();
    let schedule_args = schedule.schtasks_args();
    let mut full: Vec<&str> = vec!["/Create", "/F", "/TN", spec.name, "/TR", &action_display];
    let mut owned_refs: Vec<&str> = schedule_args.iter().map(String::as_str).collect();
    full.append(&mut owned_refs);
    let output = schtasks(&full)?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Task {} konnte nicht angelegt werden: {}",
            spec.name,
            stderr_of(&output)
        ))
    }
}

/// Zeitplan eines Tasks als Anzeigetext (`None` = kein fester Zeitplan).
pub fn schedule_label(name: &str) -> Option<String> {
    TASK_SPECS
        .iter()
        .find(|spec| spec.name == name)
        .and_then(|spec| spec.schedule)
        .map(|schedule| schedule.label())
}

/// Ergebnis des Anlegens fehlender Wartungs-Tasks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpsTaskCreateReport {
    pub created: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<(String, String)>,
}

/// Legt **nur die Wartungs-Tasks** (Retention, DB-Wartung, Speicher-Bericht)
/// an, wenn sie fehlen. Vorhandene Tasks werden nie verändert (kein Löschen,
/// kein Umbiegen). Damit lassen sich die Langzeit-Aufgaben nach einem Update
/// nachziehen, ohne dass der Manager Tasks „erfindet“.
pub fn ensure_ops_tasks(data_dir: &Path) -> OpsTaskCreateReport {
    let mut report = OpsTaskCreateReport {
        created: Vec::new(),
        skipped: Vec::new(),
        failed: Vec::new(),
    };
    for spec in TASK_SPECS.iter().filter(|spec| {
        matches!(
            spec.name,
            RETENTION_TASK | DB_MAINTENANCE_TASK | STORAGE_REPORT_TASK
        )
    }) {
        if exists(spec.name) {
            report.skipped.push(spec.name.to_string());
            continue;
        }
        match create_ops_task(data_dir, spec) {
            Ok(()) => report.created.push(spec.name.to_string()),
            Err(error) => report.failed.push((spec.name.to_string(), error)),
        }
    }
    report
}


/// Legt den täglichen Backup-Task an (`HH:MM`, lokale Zeit).
pub fn create_daily_backup(exe: &Path, time: &str) -> Result<(), String> {
    create_task(
        BACKUP_TASK,
        exe,
        &[BACKUP_FLAG],
        &["/SC", "DAILY", "/ST", time],
        false,
    )
}

/// Löscht einen Task idempotent.
pub fn delete(name: &str) -> Result<(), String> {
    if !exists(name) {
        return Ok(());
    }
    let output = schtasks(&["/Delete", "/TN", name, "/F"])?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Task {name} konnte nicht gelöscht werden: {}",
            stderr_of(&output)
        ))
    }
}

/// Startet einen Task sofort (für Tests/Diagnose).
pub fn run(name: &str) -> Result<(), String> {
    let output = schtasks(&["/Run", "/TN", name])?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "Task {name} konnte nicht gestartet werden: {}",
            stderr_of(&output)
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(name: &str) -> &'static TaskSpec {
        TASK_SPECS
            .iter()
            .find(|spec| spec.name == name)
            .expect("Task-Spezifikation")
    }

    fn observed(execute: &str, arguments: &str, hidden: bool) -> ObservedTask {
        ObservedTask {
            name: "x".into(),
            exists: true,
            execute: execute.into(),
            arguments: arguments.into(),
            hidden,
            state: "Ready".into(),
        }
    }

    #[test]
    fn task_action_quotes_exe_and_appends_flags() {
        let exe = Path::new(r"C:\Program Files\Nexus Server Control Center\nexus-manager.exe");
        assert_eq!(
            task_action(exe, &[AUTOSTART_FLAG]),
            r#""C:\Program Files\Nexus Server Control Center\nexus-manager.exe" --native-autostart"#
        );
        assert_eq!(
            task_action(exe, &[BACKUP_FLAG]),
            r#""C:\Program Files\Nexus Server Control Center\nexus-manager.exe" --native-backup"#
        );
    }

    #[test]
    fn detects_disabled_tasks_in_german_and_english() {
        assert!(looks_disabled(
            "Status:                            Disabled"
        ));
        assert!(looks_disabled(
            "Status:                            Deaktiviert"
        ));
        assert!(looks_disabled(
            "Status der geplanten Aufgabe:                Deaktiviert"
        ));
        assert!(looks_disabled(
            "Scheduled Task State:                         Disabled"
        ));
        assert!(!looks_disabled("Status:                            Ready"));
        assert!(!looks_disabled("Status:                            Bereit"));
        assert!(!looks_disabled(
            "Status:                            Running"
        ));
        assert!(!looks_disabled(
            "Status der geplanten Aufgabe:                Aktiviert"
        ));
        // Einstellungen sind kein Task-Status.
        assert!(!looks_disabled(
            "Leerlaufzeit:                        Deaktiviert"
        ));
        assert!(!looks_disabled(
            "Aufgabe löschen, falls nicht verlegt: Deaktiviert"
        ));
        assert!(!looks_disabled(
            "Scheduled Task State:                         Enabled"
        ));
    }

    #[test]
    fn task_names_are_stable() {
        assert_eq!(AUTOSTART_TASK, "Nexus Native Autostart");
        assert_eq!(BACKUP_TASK, "Nexus Native Backup");
        assert_eq!(TASK_NAMES.len(), 9);
        assert!(TASK_NAMES.contains(&WATCHDOG_TASK));
        assert!(TASK_NAMES.contains(&RETENTION_TASK));
        assert!(TASK_NAMES.contains(&DB_MAINTENANCE_TASK));
        assert!(TASK_NAMES.contains(&STORAGE_REPORT_TASK));
    }

    #[test]
    fn ops_task_schedules_match_the_runbook() {
        let retention = spec(RETENTION_TASK).schedule.expect("Retention-Zeitplan");
        assert_eq!(
            retention.schtasks_args(),
            vec!["/SC", "DAILY", "/ST", "04:15"]
        );
        assert_eq!(retention.label(), "täglich 04:15");

        let db = spec(DB_MAINTENANCE_TASK).schedule.expect("DB-Zeitplan");
        assert_eq!(
            db.schtasks_args(),
            vec!["/SC", "MONTHLY", "/D", "1", "/ST", "04:30"]
        );
        assert_eq!(db.label(), "monatlich am 1. 04:30");

        let storage = spec(STORAGE_REPORT_TASK)
            .schedule
            .expect("Storage-Zeitplan");
        assert_eq!(
            storage.schtasks_args(),
            vec!["/SC", "WEEKLY", "/D", "MON", "/ST", "06:00"]
        );
        assert_eq!(storage.label(), "wöchentlich (Montag) 06:00");

        let watchdog = spec(WATCHDOG_TASK).schedule.expect("Watchdog-Zeitplan");
        assert_eq!(watchdog.schtasks_args(), vec!["/SC", "MINUTE", "/MO", "5"]);
    }

    #[test]
    fn new_ops_tasks_point_at_their_scripts() {
        for (name, script) in [
            (RETENTION_TASK, "retention.ps1"),
            (DB_MAINTENANCE_TASK, "db-maintenance.ps1"),
            (STORAGE_REPORT_TASK, "storage-report.ps1"),
        ] {
            assert_eq!(spec(name).kind, TaskKind::HiddenScript);
            assert_eq!(spec(name).target, script);
        }
    }

    #[test]
    fn ops_task_creation_refuses_specs_without_schedule() {
        let data = std::env::temp_dir().join(format!("nexus-ops-spec-{}", std::process::id()));
        // Autostart hat keinen festen Zeitplan -> klare Fehlermeldung, kein
        // `schtasks`-Aufruf.
        let error = create_ops_task(&data, spec(AUTOSTART_TASK)).unwrap_err();
        assert!(error.contains("keinen Zeitplan"), "{error}");
        // Backup ist ein Manager-Task, kein Skript -> ebenfalls abgelehnt.
        let error = create_ops_task(&data, spec(BACKUP_TASK)).unwrap_err();
        assert!(error.contains("keinen Zeitplan"), "{error}");
    }

    #[test]
    fn ops_task_creation_requires_scripts_on_disk() {
        let data = std::env::temp_dir().join(format!("nexus-ops-missing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        // Kein Wrapper, kein Skript: klare Meldung statt `schtasks`-Fehlschlag.
        let error = create_ops_task(&data, spec(RETENTION_TASK)).unwrap_err();
        assert!(error.contains("nicht angelegt"), "{error}");
        assert!(error.contains("Retention"), "{error}");
        assert!(
            error.contains("Wrapper fehlt") || error.contains("Skript fehlt"),
            "{error}"
        );
    }

    #[test]
    fn schedule_labels_are_stable() {
        assert_eq!(
            schedule_label(RETENTION_TASK).as_deref(),
            Some("täglich 04:15")
        );
        assert_eq!(
            schedule_label(DB_MAINTENANCE_TASK).as_deref(),
            Some("monatlich am 1. 04:30")
        );
        assert_eq!(
            schedule_label(STORAGE_REPORT_TASK).as_deref(),
            Some("wöchentlich (Montag) 06:00")
        );
        assert_eq!(schedule_label(AUTOSTART_TASK), None);
    }

    #[test]
    fn expected_actions_use_manager_flag_or_hidden_wrapper() {
        let data = Path::new(r"C:\ProgramData\Nexus");
        let exe = Path::new(r"C:\Users\Aetos\AppData\Local\Aetos Control Center\nexus-manager.exe");

        let backup = expected_action(spec(BACKUP_TASK), data, exe);
        assert_eq!(backup.execute, exe.to_string_lossy());
        assert_eq!(backup.arguments, "--native-backup");
        assert_eq!(
            backup.display(),
            format!("\"{}\" --native-backup", exe.display())
        );

        let watchdog = expected_action(spec(WATCHDOG_TASK), data, exe);
        assert_eq!(
            watchdog.arguments,
            r#"//B "C:\ProgramData\Nexus\run-hidden.vbs" "C:\ProgramData\Nexus\watchdog.ps1""#
        );
        assert!(watchdog.execute.to_lowercase().ends_with("wscript.exe"));
    }

    #[test]
    fn accepts_equivalent_action_spellings() {
        let data = Path::new(r"C:\ProgramData\Nexus");
        let exe = Path::new(r"C:\Users\Aetos\AppData\Local\Aetos Control Center\nexus-manager.exe");
        let expected = expected_action(spec(WATCHDOG_TASK), data, exe);
        // Andere Schreibweise (Groß/Klein, Slashes, bloßer Dateiname).
        let task = observed(
            "wscript.exe",
            r#"//b "c:/programdata/nexus/run-hidden.vbs" "C:/ProgramData/Nexus/watchdog.ps1""#,
            true,
        );
        let report = check_task(spec(WATCHDOG_TASK), &expected, Some(&task), Vec::new());
        assert_eq!(report.status, TaskHealth::Ok, "{:?}", report.problems);
    }

    #[test]
    fn detects_renamed_manager_path_after_product_move() {
        let data = Path::new(r"C:\ProgramData\Nexus");
        let exe = Path::new(r"C:\Users\Aetos\AppData\Local\Aetos Control Center\nexus-manager.exe");
        let expected = expected_action(spec(BACKUP_TASK), data, exe);
        // Realer Vorfall: Task zeigt noch auf den alten FreakItOut-Pfad.
        let task = observed(
            r"C:\Users\user\AppData\Local\FreakItOut Control Center\nexus-manager.exe",
            "--native-backup",
            true,
        );
        let report = check_task(spec(BACKUP_TASK), &expected, Some(&task), Vec::new());
        assert_eq!(report.status, TaskHealth::Mismatch);
        assert!(report
            .problems
            .iter()
            .any(|problem| problem.contains("Aktion zeigt auf")));
        assert!(report
            .problems
            .iter()
            .any(|problem| problem.contains("FreakItOut")));
    }

    #[test]
    fn reports_missing_task_without_inventing_it() {
        let data = Path::new(r"C:\ProgramData\Nexus");
        let exe = Path::new(r"C:\nexus-manager.exe");
        let expected = expected_action(spec(BACKUP_TASK), data, exe);
        let report = check_task(spec(BACKUP_TASK), &expected, None, Vec::new());
        assert_eq!(report.status, TaskHealth::Missing);
        assert_eq!(report.actual_action, None);
        assert!(report.detail.contains("fehlt"));
    }

    #[test]
    fn flags_visible_task_and_wrong_arguments() {
        let data = Path::new(r"C:\ProgramData\Nexus");
        let exe = Path::new(r"C:\nexus-manager.exe");
        let expected = expected_action(spec(BACKUP_TASK), data, exe);
        let task = observed(r"C:\nexus-manager.exe", "--native-backup-OLD", false);
        let report = check_task(spec(BACKUP_TASK), &expected, Some(&task), Vec::new());
        assert_eq!(report.status, TaskHealth::Mismatch);
        assert_eq!(report.hidden, Some(false));
        assert!(report
            .problems
            .iter()
            .any(|problem| problem.contains("sichtbar")));
        assert!(report
            .problems
            .iter()
            .any(|problem| problem.contains("Argumente weichen ab")));
    }

    #[test]
    fn reports_missing_scripts_as_path_problem() {
        let data = std::env::temp_dir().join(format!("nexus-task-spec-{}", std::process::id()));
        let exe = data.join("nexus-manager.exe");
        let problems = expected_path_problems(spec(WATCHDOG_TASK), &data, &exe);
        assert!(problems
            .iter()
            .any(|problem| problem.contains("Wrapper fehlt")));
        assert!(problems
            .iter()
            .any(|problem| problem.contains("Skript fehlt")));
    }

    #[test]
    fn correct_action_with_missing_script_is_not_attempted_as_repair() {
        let data = std::env::temp_dir().join(format!("nexus-task-path-{}", std::process::id()));
        let exe = data.join("nexus-manager.exe");
        let expected = expected_action(spec(WATCHDOG_TASK), &data, &exe);
        // Aktion stimmt exakt, nur die Skripte fehlen.
        let task = observed(&expected.execute, &expected.arguments, true);
        let report = check_task(
            spec(WATCHDOG_TASK),
            &expected,
            Some(&task),
            expected_path_problems(spec(WATCHDOG_TASK), &data, &exe),
        );
        assert_eq!(report.status, TaskHealth::Error);
        assert!(report.detail.contains("Voraussetzungen fehlen"));
        assert!(report
            .problems
            .iter()
            .any(|problem| problem.contains("Skript fehlt")));
    }

    #[test]
    fn compare_task_separates_repairable_and_external_problems() {
        let data = Path::new(r"C:\ProgramData\Nexus");
        let exe = Path::new(r"C:\Aetos Control Center\nexus-manager.exe");
        let expected = expected_action(spec(BACKUP_TASK), data, exe);

        let renamed = observed(
            r"C:\Users\Me\AppData\Local\FreakItOut Control Center\nexus-manager.exe",
            "--native-backup",
            true,
        );
        let comparison = compare_task(&expected, &renamed, vec!["Manager-EXE fehlt".into()]);
        assert!(comparison.repairable());
        assert_eq!(comparison.path_problems.len(), 1);
        assert!(!comparison.task_problems.is_empty());

        let correct = observed(&expected.execute, &expected.arguments, true);
        let comparison = compare_task(&expected, &correct, vec!["Skript fehlt".into()]);
        assert!(!comparison.repairable());
        assert!(comparison.task_problems.is_empty());
    }

    #[test]
    fn tokenizes_quoted_arguments_without_splitting_paths() {
        assert_eq!(
            tokenize_arguments(r#"//B "C:\ProgramData\Nexus\run-hidden.vbs" "C:\x\watchdog.ps1""#),
            vec![
                "//B".to_string(),
                r"C:\ProgramData\Nexus\run-hidden.vbs".to_string(),
                r"C:\x\watchdog.ps1".to_string(),
            ]
        );
        assert!(same_arguments(r#"--dir "C:\a b""#, r#"--dir "c:/A B""#));
        assert!(!same_arguments(
            "--native-backup",
            "--native-backup --force"
        ));
    }

    #[test]
    fn parses_powershell_query_json() {
        let json = r#"[
          {"name":"Nexus Native Backup","exists":true,"execute":"C:\\Aetos\\nexus-manager.exe","arguments":"--native-backup","hidden":true,"state":"Ready"},
          {"name":"Nexus Native Watchdog","exists":false,"execute":"","arguments":"","hidden":false,"state":""}
        ]"#;
        let map = parse_query_json(json).unwrap();
        assert_eq!(map.len(), 2);
        assert!(map["Nexus Native Backup"].exists);
        assert!(map["Nexus Native Backup"].hidden);
        assert!(!map["Nexus Native Watchdog"].exists);

        // Einzelnes Objekt (ConvertTo-Json bei genau einem Element).
        let single = r#"{"name":"Nexus Native Backup","exists":true,"execute":"x","arguments":"","hidden":false}"#;
        assert_eq!(parse_query_json(single).unwrap().len(), 1);
        assert!(parse_query_json("   ").unwrap().is_empty());
        assert!(parse_query_json("kein json").is_err());
    }

    #[test]
    fn report_counts_healthy_and_problems() {
        let report = EnsureReport::from_entries(
            true,
            1,
            vec![
                check_task(
                    spec(BACKUP_TASK),
                    &ExpectedAction {
                        execute: "x".into(),
                        arguments: "y".into(),
                    },
                    None,
                    Vec::new(),
                ),
                check_task(
                    spec(WATCHDOG_TASK),
                    &ExpectedAction {
                        execute: "x".into(),
                        arguments: "y".into(),
                    },
                    Some(&observed("x", "y", true)),
                    Vec::new(),
                ),
            ],
        );
        assert!(!report.all_ok());
        assert_eq!(report.problems, 1);
        assert_eq!(report.healthy, 1);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real: liest die echten Nexus-Tasks (nur Status, keine Änderung)"]
    fn live_task_status_matches_expected_spec() {
        let data = Path::new(r"C:\ProgramData\Nexus");
        // Die Tasks zeigen auf den installierten Manager, nicht auf den
        // Test-Binary-Pfad (`current_exe` im Testlauf).
        let exe = installed_manager_exe().unwrap_or_else(manager_exe);
        let report = task_status(data, &exe);
        assert!(report.supported);
        assert_eq!(report.entries.len(), TASK_SPECS.len());
        for entry in &report.entries {
            // Fehlende Tasks sind auf einem frischen Rechner erlaubt; vorhandene
            // müssen aber exakt der Soll-Aktion entsprechen.
            if entry.status == TaskHealth::Missing {
                continue;
            }
            assert!(
                matches!(entry.status, TaskHealth::Ok | TaskHealth::Repaired),
                "{}: {:?} ({:?})",
                entry.name,
                entry.status,
                entry.problems
            );
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real: braucht C:\\ProgramData\\Nexus (Native) und target/debug/nexus-manager.exe"]
    fn live_autostart_task_starts_native_stack() {
        use std::time::Instant;

        struct Cleanup;
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = delete(AUTOSTART_TASK);
            }
        }
        let _cleanup = Cleanup;

        let exe = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target/debug/nexus-manager.exe");
        assert!(exe.is_file(), "Manager-Exe fehlt: {}", exe.display());
        let _ = delete(AUTOSTART_TASK);
        create_autostart(&exe).unwrap();
        assert!(status(AUTOSTART_TASK).enabled, "Task nicht aktiv");
        let details = details(AUTOSTART_TASK).unwrap();
        assert!(
            details.contains("--native-autostart"),
            "Task-Aktion ohne Flag: {details}"
        );

        let started = Instant::now();
        run(AUTOSTART_TASK).unwrap();
        let deadline = Instant::now() + Duration::from_secs(240);
        loop {
            if crate::http::get_ok("http://127.0.0.1:18080/readyz", false).is_ok() {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "readyz nach {:?} nicht erreicht",
                started.elapsed()
            );
            std::thread::sleep(Duration::from_millis(500));
        }

        delete(AUTOSTART_TASK).unwrap();
        assert!(!exists(AUTOSTART_TASK), "Task blieb nach Delete bestehen");
    }
}
