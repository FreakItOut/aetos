use std::ffi::OsStr;
use std::path::Path;
use std::process::{Command, ExitStatus, Output, Stdio};
use std::time::{Duration, Instant};

/// Pro externem Aufruf im Probe-/Status-Pfad.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(2);

/// Startet `program` ohne Fenster und begrenzt auf `min(2 s, Restbudget)`.
pub fn output_within<S: AsRef<OsStr>>(
    program: S,
    args: &[&str],
    deadline: Instant,
) -> Option<Output> {
    let remaining = remaining(deadline)?;
    let mut command = Command::new(program);
    command.args(args);
    output_timeout(command, remaining)
}

pub fn status_within<S: AsRef<OsStr>>(
    program: S,
    args: &[&str],
    deadline: Instant,
) -> Option<ExitStatus> {
    let remaining = remaining(deadline)?;
    let mut command = Command::new(program);
    command.args(args);
    status_timeout(command, remaining)
}

pub fn output_path_within(program: &Path, args: &[&str], deadline: Instant) -> Option<Output> {
    let remaining = remaining(deadline)?;
    let mut command = Command::new(program);
    command.args(args);
    output_timeout(command, remaining)
}

fn remaining(deadline: Instant) -> Option<Duration> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        None
    } else {
        Some(left.min(CALL_TIMEOUT))
    }
}

/// Startet einen Prozess ohne Fenster und wartet höchstens `timeout`.
/// Bei Zeitüberschreitung wird der Prozess beendet; `None` signalisiert das.
pub fn status_timeout(mut command: Command, timeout: Duration) -> Option<ExitStatus> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_console(&mut command);
    let mut child = command.spawn().ok()?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Wie `status_timeout`, schreibt stdout/stderr in eine Datei (für große
/// Ausgaben wie `netsh show rule name=all`, die sonst die Pipe blockieren).
pub fn status_to_file_timeout(
    mut command: Command,
    path: &Path,
    timeout: Duration,
) -> Option<ExitStatus> {
    let file = std::fs::File::create(path).ok()?;
    let err = file.try_clone().ok()?;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(file))
        .stderr(Stdio::from(err));
    hide_console(&mut command);
    let mut child = command.spawn().ok()?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Wie `status_timeout`, sammelt aber stdout/stderr (nur für kleine Ausgaben).
pub fn output_timeout(mut command: Command, timeout: Duration) -> Option<Output> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut command);
    let mut child = command.spawn().ok()?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    child.wait_with_output().ok()
}

fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
}

/// Vollständiger Image-Pfad eines laufenden Prozesses (Windows, ohne Elevation
/// für eigene Prozesse). `None` bei fehlendem Prozess oder fehlendem Zugriff.
#[cfg(windows)]
pub fn process_image_path(pid: u32) -> Option<std::path::PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if pid == 0 {
        return None;
    }
    // SAFETY: Handle wird direkt geschlossen; Puffer/Zeiger sind gültig.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buffer = vec![0u16; 32_768];
        let mut size = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size);
        let _ = CloseHandle(handle);
        if ok == 0 || size == 0 {
            return None;
        }
        Some(std::path::PathBuf::from(OsString::from_wide(
            &buffer[..size as usize],
        )))
    }
}

#[cfg(not(windows))]
pub fn process_image_path(_pid: u32) -> Option<std::path::PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_timeout_returns_none_and_kills_on_timeout() {
        #[cfg(windows)]
        let mut command = {
            let mut command = Command::new("ping");
            command.args(["-n", "30", "127.0.0.1"]);
            command
        };
        #[cfg(not(windows))]
        let mut command = {
            let mut command = Command::new("sleep");
            command.arg("30");
            command
        };
        let started = Instant::now();
        assert!(status_timeout(command, Duration::from_millis(150)).is_none());
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
