use std::fs;
use std::process::Command;

/// Startet ein PowerShell-Skript erhÃ¶ht (UAC) und liefert Exit-Code/Log.
pub fn run_elevated_script(prefix: &str, body: &str) -> Result<(), String> {
    let temp = std::env::temp_dir();
    let log = temp.join(format!("{prefix}.log"));
    let exit = temp.join(format!("{prefix}.exit"));
    let script_path = temp.join(format!("{prefix}.ps1"));
    let _ = fs::remove_file(&exit);

    let script = body.replace("__LOG__", &ps_quote(&log.to_string_lossy()));
    fs::write(&script_path, script).map_err(|error| format!("Skript schreiben: {error}"))?;

    let wrapper = format!(
        "$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',{}) -Verb RunAs -Wait -PassThru; Set-Content -Path {} -Value $p.ExitCode",
        ps_quote(&script_path.to_string_lossy()),
        ps_quote(&exit.to_string_lossy())
    );
    let status = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &wrapper,
        ])
        .status()
        .map_err(|error| format!("PowerShell (erhÃ¶ht) starten: {error}"))?;
    if !status.success() {
        return Err("ErhÃ¶hter Vorgang wurde abgebrochen (UAC abgelehnt?).".into());
    }

    let code = fs::read_to_string(&exit)
        .ok()
        .and_then(|value| value.trim().parse::<i32>().ok());
    if code != Some(0) {
        let details = fs::read_to_string(&log).unwrap_or_default();
        return Err(format!(
            "ErhÃ¶hter Vorgang fehlgeschlagen (Exit {:?}). Details: {}",
            code,
            if details.trim().is_empty() {
                "keine Ausgabe".to_string()
            } else {
                details.trim().to_string()
            }
        ));
    }
    Ok(())
}

pub fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}
