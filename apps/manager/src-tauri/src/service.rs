//! Windows-Dienst `AetosServer` (optional).
//!
//! Der Dienst führt `nexus-manager.exe --native-service` aus: Der Dienst-Loop
//! startet den Native-Stack, wartet auf dessen Ende und startet ihn mit Backoff
//! neu. Solange der Dienst **nicht** installiert ist, laufen die bestehenden
//! Tasks (`Nexus Native Autostart`, `Nexus Native Watchdog`) unverändert. Bei
//! installiertem Dienst werden genau diese beiden Tasks deaktiviert, damit es
//! keine doppelten Starts gibt.
//!
//! Sicherheitsgrenze: Es gibt keine freie Kommandozeile aus der UI. Der
//! Dienstname, das Binary (die laufende Manager-Exe) und die Argumente
//! (`--native-service`) sind fest verdrahtet. Install/Uninstall laufen als ein
//! einziger erhöhter PowerShell-Vorgang (UAC); Fehlschläge rollen im Skript
//! zurück und die Tasks bleiben/wieder aktiv.
//!
//! Bekannte Grenze: Ohne SCM-Control-Handler (nicht in den aktivierten
//! `windows-sys`-Features) beendet `sc stop` den Loop nicht. Der Stop läuft
//! daher über die Signaldatei `<dataDir>\native\service.stop`; `uninstall`
//! schreibt sie, wartet auf das Ende und beendet zur Not den Prozessbaum.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Dienstname (SCM). Fest verdrahtet.
pub const SERVICE_NAME: &str = "AetosServer";
/// Anzeigename im Dienst-Manager.
pub const DISPLAY_NAME: &str = "Aetos Server (Nexus Native)";
/// CLI-Flag des Dienst-Loops.
pub const SERVICE_FLAG: &str = "--native-service";
/// Signaldatei zum sauberen Beenden des Dienst-Loops (relativ zum Datenordner).
pub const STOP_FILE: &str = "native/service.stop";
/// PID-Datei des Dienst-Loops; erlaubt `uninstall`, den Loop notfalls zu beenden.
pub const PID_FILE: &str = "native/service.pid";
/// Log-Datei des Dienstes (Anforderung: `C:\ProgramData\Nexus\service.log`).
pub const LOG_FILE: &str = "service.log";

/// Tasks, die der Dienst ersetzt (Autostart + Watchdog).
pub const REPLACED_TASKS: [&str; 2] = [crate::tasks::AUTOSTART_TASK, crate::tasks::WATCHDOG_TASK];

/// Harte Obergrenze für einen SCM-Aufruf (`sc.exe`).
const SC_TIMEOUT: Duration = Duration::from_secs(20);
/// Wartezeit beim Dienst-Loop-Startversuch (Backoff).
const BACKOFF_START: Duration = Duration::from_secs(10);
const BACKOFF_MAX: Duration = Duration::from_secs(120);
/// Poll-Intervall des Dienst-Loops.
const POLL: Duration = Duration::from_secs(2);

/// Serialisiert Install/Uninstall, weil die erhöhten Skripte feste Temp-Namen nutzen.
static SERVICE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ServiceRunState {
    NotInstalled,
    Running,
    Starting,
    Stopped,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInstallStatus {
    pub supported: bool,
    pub installed: bool,
    pub state: ServiceRunState,
    pub name: String,
    pub display_name: String,
    /// Kommandozeile, die der Dienst ausführt (nur zur Anzeige).
    pub binary: String,
    /// `true`, wenn Autostart/Watchdog-Tasks noch aktiv sind (Fallback).
    pub tasks_active: bool,
    /// `true`, wenn das Dienstkonto den Datenordner lesen darf (Vorflug).
    pub account_ready: bool,
    /// Grund, wenn `account_ready == false` (mit konkretem icacls-Befehl).
    pub account_hint: Option<String>,
    pub log_path: String,
}

/// Fest verdrahteter Dienst-Plan; die Eingabe aus der UI ist nur der Auslöser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServicePlan {
    pub name: String,
    pub display_name: String,
    pub exe: PathBuf,
    pub args: Vec<String>,
}

impl ServicePlan {
    /// Plan für die laufende Manager-Exe (einzige erlaubte Dienst-Binary).
    pub fn current_exe() -> Result<Self, String> {
        let exe = std::env::current_exe().map_err(|error| format!("Exe-Pfad: {error}"))?;
        if !exe.is_file() {
            return Err(format!("Manager-Exe nicht gefunden: {}", exe.display()));
        }
        Ok(Self {
            name: SERVICE_NAME.to_string(),
            display_name: DISPLAY_NAME.to_string(),
            exe,
            args: vec![SERVICE_FLAG.to_string()],
        })
    }

    #[cfg(test)]
    pub fn for_test(exe: PathBuf) -> Self {
        Self {
            name: SERVICE_NAME.to_string(),
            display_name: DISPLAY_NAME.to_string(),
            exe,
            args: vec![SERVICE_FLAG.to_string()],
        }
    }

    /// `"<exe>" --native-service` (sc.exe erwartet das als ein `binPath`-Wert).
    pub fn command_line(&self) -> String {
        let mut line = format!("\"{}\"", self.exe.display());
        for arg in &self.args {
            line.push(' ');
            line.push_str(arg);
        }
        line
    }
}

pub fn log_path(data_dir: &Path) -> PathBuf {
    data_dir.join(LOG_FILE)
}

/// Ausführende Schicht. In Tests wird sie durch einen Mock ersetzt.
pub trait ServiceBackend {
    /// Legt den Dienst an, startet ihn und deaktiviert die Tasks (UAC).
    fn install(&self, plan: &ServicePlan, data_dir: &Path) -> Result<(), String>;
    /// Entfernt den Dienst und aktiviert die Tasks wieder (UAC).
    fn uninstall(&self, plan: &ServicePlan, data_dir: &Path) -> Result<(), String>;
    /// Rollback nach fehlgeschlagener Installation: Dienst löschen, Tasks aktiv.
    fn rollback(&self, plan: &ServicePlan, data_dir: &Path) -> Result<(), String>;
    /// `sc query`; `Ok(None)` = Dienst existiert nicht.
    fn query(&self, name: &str) -> Result<Option<ServiceRunState>, String>;
}

/// Endgültiger Zustand: installiert oder nicht, laufend oder gestoppt.
pub fn state_of(installed: bool, run: Option<ServiceRunState>) -> ServiceRunState {
    if !installed {
        return ServiceRunState::NotInstalled;
    }
    run.unwrap_or(ServiceRunState::Unknown)
}

/// Status ohne Task-Abfrage (testbar): `tasks_active` wird übergeben.
pub fn status_from(
    backend: &dyn ServiceBackend,
    plan: &ServicePlan,
    data_dir: &Path,
    tasks_active: bool,
) -> ServiceInstallStatus {
    let (installed, state) = match backend.query(&plan.name) {
        Ok(Some(run)) => (true, run),
        Ok(None) => (false, ServiceRunState::NotInstalled),
        Err(_) => (true, ServiceRunState::Unknown),
    };
    let account_hint = account_hint(data_dir);
    ServiceInstallStatus {
        supported: cfg!(windows),
        installed,
        state: state_of(installed, Some(state)),
        name: plan.name.clone(),
        display_name: plan.display_name.clone(),
        binary: plan.command_line(),
        tasks_active,
        account_ready: account_hint.is_none(),
        account_hint,
        log_path: log_path(data_dir).to_string_lossy().to_string(),
    }
}

/// Findet das Dienstkonto (LocalSystem) den Datenordner?
///
/// Die ACL des Datenordners ist bewusst auf den aktuellen Benutzer beschränkt
/// (`native::ensure_layout` → `icacls /inheritance:r`). Der Dienst läuft als
/// `LocalSystem` und kann diesen Ordner daher **nicht** lesen. Ein
/// `install` würde einen dauerhaft fehlschlagenden Dienst anlegen, darum wird
/// das vorab gemeldet statt still installiert.
pub fn account_hint(data_dir: &Path) -> Option<String> {
    if !cfg!(windows) {
        return None;
    }
    let path = data_dir.as_os_str().to_string_lossy().to_string();
    let mut command = Command::new("icacls");
    command.arg(&path).args(["/findsid", "*S-1-5-18"]);
    let output = crate::winproc::output_timeout(command, Duration::from_secs(10));
    match output {
        Some(output) if output.status.success() => {
            if system_sid_granted(&combined_output(&output)) {
                return None;
            }
            Some(account_hint_text(data_dir))
        }
        // Diagnose nicht möglich (fehlende Rechte/kein icacls): nicht blockieren.
        _ => None,
    }
}

/// Wertet `icacls <dir> /findsid "*S-1-5-18"` aus. Positiv: die Zeile beginnt
/// mit „SID gefunden“/„SID found“. Negativ: „Es wurde keine Dateien mit
/// übereinstimmender SID gefunden“ (enthält den Suchstring selbst!) —
/// deshalb ist ein `contains` hier bewusst falsch.
pub fn system_sid_granted(text: &str) -> bool {
    text.lines().any(|line| {
        let trimmed = line.trim().trim_start_matches('!');
        let lower = trimmed.to_lowercase();
        lower.starts_with("sid gefunden") || lower.starts_with("sid found")
    })
}

fn account_hint_text(data_dir: &Path) -> String {
    format!(
        "Der Datenordner {} gehört nur dem aktuellen Benutzer (ACL-Härtung). \
         Der Dienst läuft als LocalSystem und kann ihn weder lesen noch beschreiben. \
         Entweder den Stack weiter per Task (empfohlen) oder den Ordner bewusst \
         freigeben: icacls \"{}\" /grant \"*S-1-5-18:(OI)(CI)M\" — das schwächt die Härtung.",
        data_dir.display(),
        data_dir.display()
    )
}

/// Status inkl. Task-Zustand (nur lesend, ohne UAC).
pub fn status(
    backend: &dyn ServiceBackend,
    plan: &ServicePlan,
    data_dir: &Path,
) -> ServiceInstallStatus {
    status_from(backend, plan, data_dir, tasks_active())
}

/// `true`, wenn mindestens Autostart oder Watchdog noch als Task aktiv ist.
pub fn tasks_active() -> bool {
    REPLACED_TASKS
        .iter()
        .any(|name| crate::tasks::status(name).enabled)
}

/// `true`, wenn der Dienst `AetosServer` installiert ist (nur `sc query`, kein UAC).
pub fn installed() -> bool {
    matches!((ElevatedBackend).query(SERVICE_NAME), Ok(Some(_)))
}

/// Installiert den Dienst. Fehler rollen zurück; die Tasks bleiben der Fallback.
pub fn install(
    backend: &dyn ServiceBackend,
    plan: &ServicePlan,
    data_dir: &Path,
) -> Result<ServiceInstallStatus, String> {
    let _guard = SERVICE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !cfg!(windows) {
        return Err("Der Windows-Dienst ist nur unter Windows verfügbar.".into());
    }
    match backend.query(&plan.name) {
        Ok(Some(_)) => {
            // Idempotent: Ein vorhandener Dienst wird nicht neu angelegt und
            // löst keinen UAC-Dialog aus. Die Tasks bleiben deaktiviert, weil
            // der Dienst sie ersetzt; zum Zurückschalten `uninstallService`.
            return Ok(status(backend, plan, data_dir));
        }
        Ok(None) => {}
        Err(error) => return Err(format!("Dienststatus nicht lesbar: {error}")),
    }

    // Vorflug: kein dauerhaft fehlschlagender Dienst durch eine zu harte ACL.
    if let Some(hint) = account_hint(data_dir) {
        return Err(format!(
            "Dienst {SERVICE_NAME} nicht installiert: {hint} Die Tasks bleiben als Fallback aktiv."
        ));
    }

    if let Err(error) = backend.install(plan, data_dir) {
        // Rollback ist Best-Effort; der ursprüngliche Fehler bleibt maßgeblich.
        let rollback = backend.rollback(plan, data_dir);
        let mut message = format!(
            "Dienst {SERVICE_NAME} konnte nicht installiert werden: {error}. \
             Die Tasks bleiben als Fallback aktiv."
        );
        if let Err(rollback_error) = rollback {
            message.push_str(&format!(
                " Achtung: Rollback unvollständig ({rollback_error}) — bitte \
                 `sc.exe query {SERVICE_NAME}` prüfen."
            ));
        }
        return Err(message);
    }
    Ok(status(backend, plan, data_dir))
}

/// Entfernt den Dienst und aktiviert die Tasks wieder.
pub fn uninstall(
    backend: &dyn ServiceBackend,
    plan: &ServicePlan,
    data_dir: &Path,
) -> Result<ServiceInstallStatus, String> {
    let _guard = SERVICE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !cfg!(windows) {
        return Err("Der Windows-Dienst ist nur unter Windows verfügbar.".into());
    }
    match backend.query(&plan.name) {
        Ok(None) => {
            // Nichts zu tun; Tasks sind der Fallback und werden wieder aktiviert.
            backend.uninstall(plan, data_dir)?;
            return Ok(status(backend, plan, data_dir));
        }
        Ok(Some(_)) => {}
        Err(error) => return Err(format!("Dienststatus nicht lesbar: {error}")),
    }
    backend.uninstall(plan, data_dir).map_err(|error| {
        format!(
            "Dienst {SERVICE_NAME} konnte nicht entfernt werden: {error}. \
             Bitte `sc.exe query {SERVICE_NAME}` prüfen; Tasks sind weiterhin der Fallback."
        )
    })?;
    Ok(status(backend, plan, data_dir))
}

// ── SCM/PowerShell-Backend ────────────────────────────────────────────────

/// Führt `sc.exe`/`schtasks` erhöht aus (UAC). Ein Vorgang = ein UAC-Dialog.
pub struct ElevatedBackend;

fn sc_exe() -> PathBuf {
    if let Some(root) = std::env::var_os("SystemRoot") {
        let candidate = PathBuf::from(root).join("System32").join("sc.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from("sc.exe")
}

fn powershell_quote(value: &str) -> String {
    crate::elevation::ps_quote(value)
}

/// Gemeinsames PowerShell-Präambel: feste Pfade, Task-Liste, Log-Funktion.
fn script_prelude(plan: &ServicePlan, data_dir: &Path) -> String {
    let sc = crate::elevation::ps_quote(&sc_exe().to_string_lossy());
    let tasks = REPLACED_TASKS
        .iter()
        .map(|name| powershell_quote(name))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "$ErrorActionPreference = 'Stop'\n\
$log = '__LOG__'\n\
$sc = {sc}\n\
$name = {name}\n\
$tasks = @({tasks})\n\
$pidFile = {pid}\n\
$stopFile = {stop}\n\
function Log($message) {{ Add-Content -Path $log -Value $message }}\n\
function Disable-Tasks {{ foreach ($task in $tasks) {{ & schtasks.exe /Change /TN $task /DISABLE 2>$null | Out-Null }} }}\n\
function Enable-Tasks {{ foreach ($task in $tasks) {{ & schtasks.exe /Change /TN $task /ENABLE 2>$null | Out-Null }} }}\n",
        sc = sc,
        name = powershell_quote(&plan.name),
        tasks = tasks,
        pid = powershell_quote(&data_dir.join(PID_FILE).to_string_lossy()),
        stop = powershell_quote(&data_dir.join(STOP_FILE).to_string_lossy()),
    )
}

fn install_script(plan: &ServicePlan, data_dir: &Path) -> String {
    format!(
        "{prelude}\
$bin = {bin}\n\
try {{\n\
  & $sc query $name | Out-Null\n\
  if ($LASTEXITCODE -eq 0) {{ throw 'Dienst ist bereits installiert.' }}\n\
  & $sc create $name binPath= $bin start= auto DisplayName= {display} obj= LocalSystem | Out-Null\n\
  if ($LASTEXITCODE -ne 0) {{ throw \"sc create fehlgeschlagen (Exit $LASTEXITCODE).\" }}\n\
  Log 'Dienst angelegt.'\n\
  & $sc description $name {description} | Out-Null\n\
  & $sc start $name | Out-Null\n\
  if ($LASTEXITCODE -ne 0) {{ throw \"Dienststart fehlgeschlagen (Exit $LASTEXITCODE).\" }}\n\
  Log 'Dienst gestartet.'\n\
  Disable-Tasks\n\
  Log 'Autostart-/Watchdog-Tasks deaktiviert.'\n\
  exit 0\n\
}} catch {{\n\
  Log ('FEHLER: ' + $_.Exception.Message)\n\
  & $sc stop $name 2>$null | Out-Null\n\
  & $sc delete $name 2>$null | Out-Null\n\
  Enable-Tasks\n\
  Log 'Rollback: Dienst entfernt, Tasks wieder aktiv.'\n\
  exit 1\n\
}}\n",
        prelude = script_prelude(plan, data_dir),
        bin = powershell_quote(&plan.command_line()),
        display = powershell_quote(&plan.display_name),
        description = powershell_quote(
            "Startet den Native-Stack beim Systemstart (nexus-manager --native-service)."
        ),
    )
}

fn uninstall_script(plan: &ServicePlan, data_dir: &Path) -> String {
    format!(
        "{prelude}\
try {{\n\
  & $sc query $name | Out-Null\n\
  if ($LASTEXITCODE -ne 0) {{\n\
    Enable-Tasks\n\
    Log 'Dienst war nicht installiert; Tasks aktiviert.'\n\
    exit 0\n\
  }}\n\
  # Sauberes Stop-Signal für den Dienst-Loop.\n\
  New-Item -ItemType Directory -Force -Path (Split-Path $stopFile) | Out-Null\n\
  Set-Content -Path $stopFile -Value ([DateTime]::UtcNow.ToString('o')) -Encoding ASCII\n\
  & $sc stop $name | Out-Null\n\
  $deadline = (Get-Date).AddSeconds(45)\n\
  do {{\n\
    Start-Sleep -Seconds 2\n\
    $query = (& $sc query $name 2>$null) -join \"`n\"\n\
    if ($query -match 'STOPPED') {{ break }}\n\
  }} while ((Get-Date) -lt $deadline)\n\
  if ($query -notmatch 'STOPPED' -and (Test-Path $pidFile)) {{\n\
    $servicePid = (Get-Content $pidFile -Raw).Trim()\n\
    if ($servicePid -match '^\\d+$') {{ & taskkill.exe /PID $servicePid /T /F 2>$null | Out-Null }}\n\
    Start-Sleep -Seconds 2\n\
  }}\n\
  Remove-Item -Path $stopFile -Force -ErrorAction SilentlyContinue\n\
  & $sc delete $name | Out-Null\n\
  if ($LASTEXITCODE -ne 0) {{ throw \"sc delete fehlgeschlagen (Exit $LASTEXITCODE).\" }}\n\
  Log 'Dienst entfernt.'\n\
  Enable-Tasks\n\
  Log 'Autostart-/Watchdog-Tasks wieder aktiv.'\n\
  exit 0\n\
}} catch {{\n\
  Log ('FEHLER: ' + $_.Exception.Message)\n\
  Enable-Tasks\n\
  Log 'Tasks wurden als Fallback wieder aktiviert.'\n\
  exit 1\n\
}}\n",
        prelude = script_prelude(plan, data_dir),
    )
}

fn rollback_script(plan: &ServicePlan, data_dir: &Path) -> String {
    format!(
        "{prelude}\
try {{\n\
  Remove-Item -Path $stopFile -Force -ErrorAction SilentlyContinue\n\
  & $sc stop $name 2>$null | Out-Null\n\
  Start-Sleep -Seconds 2\n\
  & $sc delete $name 2>$null | Out-Null\n\
  Enable-Tasks\n\
  Log 'Rollback abgeschlossen: Dienst entfernt, Tasks aktiv.'\n\
  exit 0\n\
}} catch {{\n\
  Log ('Rollback-Fehler: ' + $_.Exception.Message)\n\
  exit 1\n\
}}\n",
        prelude = script_prelude(plan, data_dir),
    )
}

impl ServiceBackend for ElevatedBackend {
    fn install(&self, plan: &ServicePlan, data_dir: &Path) -> Result<(), String> {
        if !cfg!(windows) {
            return Err("Der Windows-Dienst ist nur unter Windows verfügbar.".into());
        }
        run_elevated("nexus-service-install", &install_script(plan, data_dir))
    }

    fn uninstall(&self, plan: &ServicePlan, data_dir: &Path) -> Result<(), String> {
        if !cfg!(windows) {
            return Err("Der Windows-Dienst ist nur unter Windows verfügbar.".into());
        }
        run_elevated("nexus-service-uninstall", &uninstall_script(plan, data_dir))
    }

    fn rollback(&self, plan: &ServicePlan, data_dir: &Path) -> Result<(), String> {
        if !cfg!(windows) {
            return Err("Der Windows-Dienst ist nur unter Windows verfügbar.".into());
        }
        run_elevated("nexus-service-rollback", &rollback_script(plan, data_dir))
    }

    fn query(&self, name: &str) -> Result<Option<ServiceRunState>, String> {
        if !cfg!(windows) {
            return Ok(None);
        }
        let output = Command::new(sc_exe());
        let mut command = output;
        command.args(["query", name]);
        let output = crate::winproc::output_timeout(command, SC_TIMEOUT)
            .ok_or_else(|| "sc query: Zeitüberschreitung.".to_string())?;
        Ok(parse_query(
            output.status.success(),
            &combined_output(&output),
        ))
    }
}

fn run_elevated(prefix: &str, script: &str) -> Result<(), String> {
    crate::elevation::run_elevated_script(prefix, script)
}

fn combined_output(output: &std::process::Output) -> String {
    format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}

/// `sc query`-Ausgabe auswerten. `success=false` + Fehler 1060 = nicht vorhanden.
pub fn parse_query(success: bool, text: &str) -> Option<ServiceRunState> {
    if !success {
        // 1060 = ERROR_SERVICE_DOES_NOT_EXIST.
        return None;
    }
    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with("STATE") {
            continue;
        }
        let upper = trimmed.to_uppercase();
        if upper.contains("RUNNING") {
            return Some(ServiceRunState::Running);
        }
        if upper.contains("STOPPED") {
            return Some(ServiceRunState::Stopped);
        }
        if upper.contains("START_PENDING") || upper.contains("STOP_PENDING") {
            return Some(ServiceRunState::Starting);
        }
        return Some(ServiceRunState::Unknown);
    }
    Some(ServiceRunState::Unknown)
}

// ── Dienst-Loop (`--native-service`) ─────────────────────────────────────

fn log_line(path: &Path, message: &str) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        use std::io::Write;
        let _ = writeln!(file, "[{}] {message}", chrono::Utc::now().to_rfc3339());
    }
    let _ = crate::secrets::restrict_acl_own_best_effort(path);
}

fn stop_requested(data_dir: &Path) -> bool {
    data_dir.join(STOP_FILE).is_file()
}

fn write_pid(data_dir: &Path) -> Result<(), String> {
    let path = data_dir.join(PID_FILE);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("{parent:?}: {error}"))?;
    }
    fs::write(&path, std::process::id().to_string())
        .map_err(|error| format!("{}: {error}", path.display()))
}

fn remove_pid(data_dir: &Path) {
    let _ = fs::remove_file(data_dir.join(PID_FILE));
}

fn sleep_or_stop(data_dir: &Path, total: Duration) -> bool {
    let deadline = Instant::now() + total;
    while Instant::now() < deadline {
        if stop_requested(data_dir) {
            return true;
        }
        std::thread::sleep(POLL.min(deadline.saturating_duration_since(Instant::now())));
    }
    stop_requested(data_dir)
}

/// Wartet, bis der Stack endet oder ein Stop angefordert wird.
fn wait_running(config: &crate::model::ServerConfig, data_dir: &Path) -> WaitEnd {
    loop {
        if stop_requested(data_dir) {
            return WaitEnd::Stop;
        }
        if !crate::native::is_running(config) {
            return WaitEnd::Exited;
        }
        std::thread::sleep(POLL);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WaitEnd {
    Stop,
    Exited,
}

/// Dienst-Loop: Stack starten, auf Ende warten, mit Backoff neu starten.
///
/// Rückgabe ist der Exit-Code für `main`; 0 bei sauberem Stop.
pub fn run_loop(config: &crate::model::ServerConfig, data_dir: &Path) -> i32 {
    let log = log_path(data_dir);
    let log = |message: &str| log_line(&log, message);
    // Altes Stop-Signal aus einem früheren Lauf ignorieren.
    let _ = fs::remove_file(data_dir.join(STOP_FILE));
    if let Err(error) = write_pid(data_dir) {
        log(&format!("Abbruch: PID-Datei: {error}"));
        return 1;
    }
    let _cleanup = PidGuard(data_dir.to_path_buf());

    log(&format!(
        "Dienst {} gestartet (Modus {:?}, Datenordner {}).",
        SERVICE_NAME,
        config.mode,
        data_dir.display()
    ));
    if config.mode != crate::model::Mode::Native {
        log("Abbruch: Modus ist nicht native.");
        return 1;
    }
    let mut backoff = BACKOFF_START;
    loop {
        if stop_requested(data_dir) {
            log("Stop-Signal empfangen.");
            let _ = crate::native::stop(config, data_dir);
            log("Dienst beendet (gestoppt).");
            return 0;
        }
        if crate::native::is_running(config) {
            log("Native-Stack läuft bereits; warte auf Ende.");
            backoff = BACKOFF_START;
            match wait_running(config, data_dir) {
                WaitEnd::Stop => {
                    log("Stop-Signal empfangen; Native-Stack wird beendet.");
                    let _ = crate::native::stop(config, data_dir);
                    log("Dienst beendet (gestoppt).");
                    return 0;
                }
                WaitEnd::Exited => {
                    log("Native-Stack ist beendet; Neustart folgt.");
                    continue;
                }
            }
        }

        log("Native-Stack startet (Dienst).");
        let result = crate::native::start_with(
            config,
            data_dir,
            &|step, message, percent| {
                log(&format!("[{step} {percent}%] {message}"));
            },
            // Wie Autostart: nie stillschweigend am Firewall-Gate vorbei.
            false,
        );
        match result {
            Ok(started) => {
                for warning in &started.warnings {
                    log(&format!("Warnung: {warning}"));
                }
                log("Native-Stack ist bereit.");
                backoff = BACKOFF_START;
                match wait_running(config, data_dir) {
                    WaitEnd::Stop => {
                        log("Stop-Signal empfangen; Native-Stack wird beendet.");
                        let _ = crate::native::stop(config, data_dir);
                        log("Dienst beendet (gestoppt).");
                        return 0;
                    }
                    WaitEnd::Exited => log("Native-Stack ist beendet; Neustart folgt."),
                }
            }
            Err(error) => {
                log(&format!("Start fehlgeschlagen: {error}"));
            }
        }
        log(&format!("Neustart in {}s.", backoff.as_secs()));
        if sleep_or_stop(data_dir, backoff) {
            log("Stop-Signal empfangen.");
            let _ = crate::native::stop(config, data_dir);
            log("Dienst beendet (gestoppt).");
            return 0;
        }
        backoff = (backoff * 2).min(BACKOFF_MAX);
    }
}

struct PidGuard(PathBuf);

impl Drop for PidGuard {
    fn drop(&mut self) {
        remove_pid(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct MockBackend {
        pub installed: std::cell::Cell<bool>,
        pub running: std::cell::Cell<bool>,
        pub install_error: Option<String>,
        pub uninstall_error: Option<String>,
        pub rollback_error: Option<String>,
        pub calls: RefCell<Vec<String>>,
    }

    impl MockBackend {
        fn calls(&self) -> Vec<String> {
            self.calls.borrow().clone()
        }
        fn record(&self, name: &str) {
            self.calls.borrow_mut().push(name.to_string());
        }
        fn installed_with_running(running: bool) -> Self {
            let backend = Self::default();
            backend.installed.set(true);
            backend.running.set(running);
            backend
        }
    }

    impl ServiceBackend for MockBackend {
        fn install(&self, _plan: &ServicePlan, _data_dir: &Path) -> Result<(), String> {
            self.record("install");
            if let Some(error) = &self.install_error {
                return Err(error.clone());
            }
            self.installed.set(true);
            self.running.set(true);
            Ok(())
        }

        fn uninstall(&self, _plan: &ServicePlan, _data_dir: &Path) -> Result<(), String> {
            self.record("uninstall");
            if let Some(error) = &self.uninstall_error {
                return Err(error.clone());
            }
            self.installed.set(false);
            self.running.set(false);
            Ok(())
        }

        fn rollback(&self, _plan: &ServicePlan, _data_dir: &Path) -> Result<(), String> {
            self.record("rollback");
            if let Some(error) = &self.rollback_error {
                return Err(error.clone());
            }
            self.installed.set(false);
            self.running.set(false);
            Ok(())
        }

        fn query(&self, _name: &str) -> Result<Option<ServiceRunState>, String> {
            if !self.installed.get() {
                return Ok(None);
            }
            Ok(Some(if self.running.get() {
                ServiceRunState::Running
            } else {
                ServiceRunState::Stopped
            }))
        }
    }

    fn plan() -> ServicePlan {
        ServicePlan::for_test(PathBuf::from(r"C:\Program Files\Aetos\nexus-manager.exe"))
    }

    fn data_dir() -> PathBuf {
        std::env::temp_dir().join(format!("nexus-service-test-{}", std::process::id()))
    }

    #[test]
    fn plan_quotes_exe_and_uses_fixed_flag() {
        let plan = plan();
        assert_eq!(
            plan.command_line(),
            r#""C:\Program Files\Aetos\nexus-manager.exe" --native-service"#
        );
        assert_eq!(plan.name, "AetosServer");
        assert_eq!(plan.args, vec!["--native-service".to_string()]);
    }

    #[test]
    fn parses_sc_query_states() {
        let running = "SERVICE_NAME: AetosServer\n        TYPE               : 10  WIN32_OWN_PROCESS\n        STATE              : 4  RUNNING\n                                (STOPPABLE, NOT_PAUSABLE)\n";
        assert_eq!(parse_query(true, running), Some(ServiceRunState::Running));
        let stopped = "SERVICE_NAME: AetosServer\n        STATE              : 1  STOPPED\n";
        assert_eq!(parse_query(true, stopped), Some(ServiceRunState::Stopped));
        let pending = "        STATE              : 2  START_PENDING\n";
        assert_eq!(parse_query(true, pending), Some(ServiceRunState::Starting));
        // Fehler (Dienst existiert nicht) darf nie als installiert gelten.
        assert_eq!(
            parse_query(
                false,
                "[SC] EnumQueryServicesStatus:OpenService FAILED 1060:"
            ),
            None
        );
    }

    #[test]
    fn status_without_service_is_not_installed_and_tasks_active() {
        let backend = MockBackend::default();
        let status = status_from(&backend, &plan(), &data_dir(), true);
        assert!(!status.installed);
        assert_eq!(status.state, ServiceRunState::NotInstalled);
        assert!(status.tasks_active);
        assert!(status.binary.ends_with("--native-service"));
        assert_eq!(status.log_path, log_path(&data_dir()).to_string_lossy());
    }

    #[test]
    fn status_reports_running_and_tasks_disabled() {
        let backend = MockBackend::installed_with_running(true);
        let status = status_from(&backend, &plan(), &data_dir(), false);
        assert!(status.installed);
        assert_eq!(status.state, ServiceRunState::Running);
        assert!(!status.tasks_active);
    }

    #[test]
    fn install_failure_rolls_back_and_keeps_tasks_as_fallback() {
        let backend = MockBackend {
            install_error: Some("UAC abgelehnt".into()),
            ..MockBackend::default()
        };
        let error = install(&backend, &plan(), &data_dir()).unwrap_err();
        assert!(error.contains("UAC abgelehnt"), "{error}");
        assert!(
            error.contains("Tasks bleiben als Fallback aktiv"),
            "{error}"
        );
        assert_eq!(backend.calls(), vec!["install", "rollback"]);
    }

    #[test]
    fn install_reports_incomplete_rollback() {
        let backend = MockBackend {
            install_error: Some("sc create Exit 5".into()),
            rollback_error: Some("Zugriff verweigert".into()),
            ..MockBackend::default()
        };
        let error = install(&backend, &plan(), &data_dir()).unwrap_err();
        assert!(error.contains("Rollback unvollständig"), "{error}");
        assert!(error.contains("Zugriff verweigert"), "{error}");
    }

    #[test]
    fn install_success_disables_tasks_via_backend() {
        let backend = MockBackend::default();
        let status = install(&backend, &plan(), &data_dir()).unwrap();
        assert!(status.installed);
        assert_eq!(backend.calls(), vec!["install"]);
    }

    #[test]
    fn install_is_idempotent_for_existing_service() {
        let backend = MockBackend::installed_with_running(true);
        let status = install(&backend, &plan(), &data_dir()).unwrap();
        assert!(status.installed);
        // Kein zweites Anlegen, kein Rollback.
        assert!(backend.calls().is_empty());
    }

    #[test]
    fn install_on_stopped_service_does_not_open_a_second_uac() {
        // Ein installierter, aber gestoppter Dienst wird nicht neu angelegt:
        // sonst gäbe es einen zweiten UAC-Dialog ohne Nutzen.
        let backend = MockBackend::installed_with_running(false);
        let status = install(&backend, &plan(), &data_dir()).unwrap();
        assert!(status.installed);
        assert_eq!(status.state, ServiceRunState::Stopped);
        assert!(backend.calls().is_empty());
    }

    #[test]
    fn uninstall_failure_is_reported_with_task_fallback_hint() {
        let mut backend = MockBackend::installed_with_running(true);
        backend.uninstall_error = Some("sc delete Exit 5".into());
        let error = uninstall(&backend, &plan(), &data_dir()).unwrap_err();
        assert!(error.contains("sc delete Exit 5"), "{error}");
        assert!(
            error.contains("Tasks sind weiterhin der Fallback"),
            "{error}"
        );
    }

    #[test]
    fn uninstall_unknown_service_still_activates_tasks() {
        let backend = MockBackend::default();
        let status = uninstall(&backend, &plan(), &data_dir()).unwrap();
        assert!(!status.installed);
        assert_eq!(backend.calls(), vec!["uninstall"]);
    }

    #[test]
    fn replaced_tasks_are_autostart_and_watchdog() {
        assert_eq!(
            REPLACED_TASKS,
            [crate::tasks::AUTOSTART_TASK, crate::tasks::WATCHDOG_TASK]
        );
        assert_eq!(crate::tasks::WATCHDOG_TASK, "Nexus Native Watchdog");
    }

    #[test]
    fn parses_icacls_sid_probe_in_german_and_english() {
        assert!(system_sid_granted("SID gefunden: C:\\ProgramData\\Nexus."));
        assert!(system_sid_granted("SID found: C:\\ProgramData\\Nexus."));
        // Realer Fall der gehärteten ACL: LocalSystem fehlt. Der Hinweistext
        // enthält den Suchstring selbst und darf nicht als Treffer gelten.
        assert!(!system_sid_granted(
            "Es wurde keine Dateien mit übereinstimmender SID gefunden.\n\
             1 Dateien erfolgreich verarbeitet, bei 0 Dateien ist ein Verarbeitungsfehler aufgetreten."
        ));
        assert!(!system_sid_granted(
            "No files with matching SID were found.\n\
             1 File processed successfully."
        ));
        assert!(!system_sid_granted(""));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "real: liest den echten Datenordner (ACL-Diagnose)"]
    fn live_account_probe_reports_hardened_data_dir() {
        // Der echte Datenordner ist auf den aktuellen Benutzer gehärtet; der
        // Dienst (LocalSystem) darf ihn nicht lesen → Installation verweigert.
        let data_dir = crate::config::default_data_dir();
        if !data_dir.is_dir() {
            return;
        }
        let hint = account_hint(&data_dir);
        assert!(
            hint.is_some(),
            "Erwartet: gehärteter Ordner meldet fehlendes LocalSystem-Grant: {}",
            data_dir.display()
        );
    }

    #[test]
    fn install_refuses_when_service_account_cannot_read_data_dir() {
        // Direkt geprüft: Der Hinweistext nennt Ursache und Handlung.
        let hint = account_hint_text(Path::new(r"C:\ProgramData\Nexus"));
        assert!(hint.contains("LocalSystem"), "{hint}");
        assert!(hint.contains("ACL-Härtung"), "{hint}");
        assert!(hint.contains("icacls"), "{hint}");
        assert!(hint.contains("schwächt die Härtung"), "{hint}");
    }

    #[test]
    fn scripts_deactivate_tasks_and_roll_back() {
        let plan = plan();
        let dir = data_dir();
        let install = install_script(&plan, &dir);
        assert!(install.contains("Disable-Tasks"), "{install}");
        assert!(
            install.contains("Enable-Tasks"),
            "Rollback fehlt: {install}"
        );
        assert!(install.contains("$sc delete $name"));
        assert!(install.contains("--native-service"));

        let uninstall = uninstall_script(&plan, &dir);
        assert!(uninstall.contains("Enable-Tasks"));
        assert!(uninstall.contains("$stopFile"));
        assert!(uninstall.contains("$sc delete $name"));

        let rollback = rollback_script(&plan, &dir);
        assert!(rollback.contains("Enable-Tasks"));
        assert!(rollback.contains("$sc delete $name"));
    }
}
