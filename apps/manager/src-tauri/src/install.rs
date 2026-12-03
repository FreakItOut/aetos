use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::model::SetupProgress;

pub fn install(app: &AppHandle) -> Result<(), String> {
    emit(app, "wsl", "WSL2 wird installiert (erhÃ¶hte Rechte)â€¦", 5)?;
    let wsl_script = r#"$ErrorActionPreference = "Stop"
try {
  wsl --install --no-distribution
  exit 0
} catch {
  $_ | Out-String | Add-Content -Path "__LOG__"
  exit 1
}
"#;
    crate::elevation::run_elevated_script("nexus-manager-wsl", wsl_script)?;
    emit(app, "wsl", "WSL2-Installation abgeschlossen.", 20)?;

    emit(
        app,
        "docker",
        "Docker Desktop wird Ã¼ber winget installiertâ€¦",
        25,
    )?;
    let docker_script = r#"$ErrorActionPreference = "Stop"
try {
  winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
  exit 0
} catch {
  $_ | Out-String | Add-Content -Path "__LOG__"
  exit 1
}
"#;
    crate::elevation::run_elevated_script("nexus-manager-docker", docker_script)?;
    emit(app, "docker", "Docker Desktop installiert.", 55)?;

    emit(app, "docker", "Docker Desktop wird gestartetâ€¦", 60)?;
    let docker_exe = PathBuf::from(r"C:\Program Files\Docker\Docker\Docker Desktop.exe");
    if docker_exe.is_file() {
        let _ = Command::new(&docker_exe).spawn();
    }

    for attempt in 0..60 {
        if docker_running() {
            emit(app, "docker", "Docker Engine ist bereit.", 100)?;
            return Ok(());
        }
        let percent = 60 + ((attempt as u32 * 35) / 60) as u8;
        emit(
            app,
            "wait",
            "Warte auf Docker Engine (bis zu 5 Minuten)â€¦",
            percent,
        )?;
        std::thread::sleep(Duration::from_secs(5));
    }

    Err(
        "Docker Engine wurde nach 5 Minuten nicht erreichbar. HÃ¤ufige Ursachen: Windows-Neustart \
         nach WSL2-Installation erforderlich, Virtualisierung im BIOS deaktiviert, oder Docker \
         Desktop muss manuell gestartet werden."
            .into(),
    )
}

/// Installiert Tailscale über winget (erhöht); Fortschritt über `tailscale:progress`.
pub fn install_tailscale(app: &AppHandle) -> Result<(), String> {
    emit(
        app,
        "tailscale",
        "Tailscale wird über winget installiert…",
        10,
    )?;
    let script = r#"$ErrorActionPreference = "Stop"
try {
  winget install -e --id Tailscale.Tailscale --accept-package-agreements --accept-source-agreements
  exit 0
} catch {
  $_ | Out-String | Add-Content -Path "__LOG__"
  exit 1
}
"#;
    crate::elevation::run_elevated_script("nexus-manager-tailscale", script)?;
    emit(app, "tailscale", "Tailscale installiert.", 100)
}

fn docker_running() -> bool {
    let mut command = Command::new("docker");
    command.args(["info", "--format", "{{.ServerVersion}}"]);
    crate::winproc::status_timeout(command, Duration::from_secs(2))
        .map(|status| status.success())
        .unwrap_or(false)
}

fn emit(app: &AppHandle, step: &str, message: &str, percent: u8) -> Result<(), String> {
    app.emit(
        "setup:progress",
        SetupProgress {
            step: step.to_string(),
            message: message.to_string(),
            percent,
        },
    )
    .map_err(|error| format!("Fortschritt senden: {error}"))
}
