//! Tailscale-Integration (Status, Zertifikat, Bind-IP).
//!
//! Die CLI wird nie über die Shell aufgerufen; nur `tailscale.exe` mit festen
//! Argumenten. Es werden keine Secrets geloggt.

use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::model::{ServerConfig, TailscaleCertResult, TailscaleStatus};
use crate::secrets;

const DEFAULT_EXE: &str = r"C:\Program Files\Tailscale\tailscale.exe";
const STATUS_TIMEOUT: Duration = Duration::from_secs(2);

/// Findet `tailscale.exe` über PATH (`where`) oder den Standardpfad.
pub fn executable() -> Option<PathBuf> {
    executable_within(Instant::now() + STATUS_TIMEOUT)
}

fn executable_within(deadline: Instant) -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("NEXUS_TAILSCALE_EXE") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    if let Some(output) = crate::winproc::output_within("where", &["tailscale"], deadline) {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
                let path = PathBuf::from(line);
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    let fallback = PathBuf::from(DEFAULT_EXE);
    if fallback.is_file() {
        return Some(fallback);
    }
    None
}

pub fn status() -> TailscaleStatus {
    status_within(Instant::now() + STATUS_TIMEOUT)
}

pub fn status_within(deadline: Instant) -> TailscaleStatus {
    let Some(exe) = executable_within(deadline) else {
        return TailscaleStatus::default();
    };
    let output = crate::winproc::output_path_within(&exe, &["status", "--json"], deadline);
    match output {
        Some(output) if output.status.success() => {
            parse_status_json(&String::from_utf8_lossy(&output.stdout))
        }
        _ => TailscaleStatus {
            installed: true,
            running: false,
            hostname: None,
            ipv4: None,
            https_enabled: None,
        },
    }
}

/// Parst `tailscale status --json` (robust gegen fehlende Felder).
pub fn parse_status_json(text: &str) -> TailscaleStatus {
    let value: Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(_) => {
            return TailscaleStatus {
                installed: true,
                running: false,
                hostname: None,
                ipv4: None,
                https_enabled: None,
            }
        }
    };
    let running = value
        .get("BackendState")
        .and_then(Value::as_str)
        .map(|state| state == "Running")
        .unwrap_or(false);

    let me = value.get("Self");
    let hostname = me
        .and_then(|me| me.get("DNSName"))
        .and_then(Value::as_str)
        .map(|name| name.trim().trim_end_matches('.').to_string())
        .filter(|name| !name.is_empty());

    let ipv4 = me
        .and_then(|me| me.get("TailscaleIPs"))
        .and_then(Value::as_array)
        .and_then(|ips| {
            ips.iter()
                .filter_map(Value::as_str)
                .find(|ip| !ip.contains(':'))
                .map(|ip| ip.trim().to_string())
        })
        .filter(|ip| ip.parse::<Ipv4Addr>().is_ok());

    // `CertDomains` ist gesetzt, sobald HTTPS in der Tailnet-Admin-Konsole
    // aktiviert ist; null bedeutet unbekannt.
    let https_enabled = value
        .get("CertDomains")
        .and_then(Value::as_array)
        .map(|domains| {
            domains.iter().filter_map(Value::as_str).any(|domain| {
                hostname
                    .as_deref()
                    .is_some_and(|host| host.eq_ignore_ascii_case(domain.trim_end_matches('.')))
            })
        });

    TailscaleStatus {
        installed: true,
        running,
        hostname,
        ipv4,
        https_enabled,
    }
}

pub fn host(config: &ServerConfig) -> Option<String> {
    let configured = config
        .effective_tailscale()
        .and_then(|tailscale| tailscale.host.as_deref())
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .map(str::to_string);
    configured.or_else(|| status().hostname)
}

pub fn use_cert(config: &ServerConfig) -> bool {
    config
        .effective_tailscale()
        .and_then(|tailscale| tailscale.use_cert)
        .unwrap_or(true)
}

pub fn cert_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("certs")
}

pub fn cert_paths(data_dir: &Path) -> (PathBuf, PathBuf) {
    (
        cert_dir(data_dir).join("cert.pem"),
        cert_dir(data_dir).join("key.pem"),
    )
}

/// Liegt ein nutzbares Tailscale-Zertifikat vor?
pub fn cert_ready(config: &ServerConfig) -> bool {
    if !use_cert(config) {
        return false;
    }
    let data_dir = crate::ops::data_dir(config);
    let (cert, key) = cert_paths(&data_dir);
    cert.is_file() && key.is_file()
}

/// Tailscale-CGNAT-Bereich 100.64.0.0/10.
pub fn is_tailnet_ip(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 100 && (octets[1] & 0b1100_0000) == 64
}

pub fn allow_non_tailscale(config: &ServerConfig) -> bool {
    config
        .effective_tailscale()
        .is_some_and(|tailscale| tailscale.allow_non_tailscale_ip)
}

/// Validiert eine Tailscale-Bind-IPv4: standardmäßig nur 100.64.0.0/10.
/// Der Override ist ausschließlich für Tests/Dev gedacht.
pub fn validate_bind_ip(value: &str, allow_non_tailscale: bool) -> Result<Ipv4Addr, String> {
    let ip: Ipv4Addr = value
        .trim()
        .parse()
        .map_err(|_| format!("{value} ist keine gültige IPv4-Adresse."))?;
    if is_tailnet_ip(ip) {
        return Ok(ip);
    }
    if allow_non_tailscale {
        return Ok(ip);
    }
    Err(format!(
        "{ip} ist keine Tailnet-IPv4 (100.64.0.0/10). Für lokale Tests/Dev \
         ausdrücklich allowNonTailscaleIp/--allow-non-tailscale-ip setzen."
    ))
}

/// Ermittelt die Bind-IPv4 ohne Fallback auf beliebige Host-IPv4.
/// `detected` ist die IPv4 aus `tailscale status`.
pub fn resolve_tailnet_ip(config: &ServerConfig, detected: Option<&str>) -> Option<String> {
    let allow = allow_non_tailscale(config);
    let configured = config
        .effective_tailscale()
        .and_then(|tailscale| tailscale.ip.as_deref())
        .map(str::trim)
        .filter(|ip| !ip.is_empty());
    if let Some(ip) = configured {
        return validate_bind_ip(ip, allow).ok().map(|ip| ip.to_string());
    }
    if let Some(ip) = detected.map(str::trim).filter(|ip| !ip.is_empty()) {
        if let Ok(ip) = ip.parse::<Ipv4Addr>() {
            if is_tailnet_ip(ip) {
                return Some(ip.to_string());
            }
        }
    }
    let host = config
        .tailscale
        .as_ref()
        .and_then(|tailscale| tailscale.host.as_deref())
        .map(str::trim)
        .filter(|host| !host.is_empty())?;
    if host.parse::<Ipv4Addr>().is_ok() {
        return validate_bind_ip(host, allow).ok().map(|ip| ip.to_string());
    }
    None
}

/// Bind-IPv4: explizit konfiguriert, sonst Tailnet-IPv4, sonst die Host-IP.
pub fn tailnet_ip(config: &ServerConfig) -> Option<String> {
    resolve_tailnet_ip(config, status().ipv4.as_deref())
}

/// Holt `<dataDir>/certs/{cert,key}.pem` via `tailscale cert <host>`.
pub fn cert(config: &ServerConfig) -> TailscaleCertResult {
    let data_dir = crate::ops::data_dir(config);
    let Some(host) = host(config) else {
        return TailscaleCertResult {
            ok: false,
            cert_path: None,
            key_path: None,
            message: "Tailscale-Host fehlt (MagicDNS-Name oder IP konfigurieren).".into(),
        };
    };
    if host.parse::<std::net::IpAddr>().is_ok() {
        return TailscaleCertResult {
            ok: false,
            cert_path: None,
            key_path: None,
            message: "Tailscale-Zertifikate gibt es nur für MagicDNS-Hostnamen, nicht für \
                      IP-Adressen. MagicDNS-Namen konfigurieren oder die interne CA nutzen \
                      (exportCa)."
                .into(),
        };
    }
    let Some(exe) = executable() else {
        return TailscaleCertResult {
            ok: false,
            cert_path: None,
            key_path: None,
            message: "Tailscale ist nicht installiert.".into(),
        };
    };
    let (cert_path, key_path) = cert_paths(&data_dir);
    if let Err(error) = std::fs::create_dir_all(cert_dir(&data_dir)) {
        return TailscaleCertResult {
            ok: false,
            cert_path: None,
            key_path: None,
            message: format!("Zertifikatsordner anlegen: {error}"),
        };
    }
    let output = Command::new(exe)
        .args([
            "cert",
            "--cert-file",
            &cert_path.to_string_lossy(),
            "--key-file",
            &key_path.to_string_lossy(),
            &host,
        ])
        .output();
    let output = match output {
        Ok(output) => output,
        Err(error) => {
            return TailscaleCertResult {
                ok: false,
                cert_path: None,
                key_path: None,
                message: format!("tailscale cert starten: {error}"),
            }
        }
    };
    if output.status.success() && cert_path.is_file() && key_path.is_file() {
        for path in [cert_dir(&data_dir), cert_path.clone(), key_path.clone()] {
            let _ = secrets::restrict_acl_best_effort(&path);
        }
        return TailscaleCertResult {
            ok: true,
            cert_path: Some(cert_path.to_string_lossy().to_string()),
            key_path: Some(key_path.to_string_lossy().to_string()),
            message: "Zertifikat gespeichert.".into(),
        };
    }
    let detail = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let detail = detail
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("unbekannter Fehler");
    TailscaleCertResult {
        ok: false,
        cert_path: None,
        key_path: None,
        message: format!(
            "tailscale cert fehlgeschlagen (HTTPS in der Admin-Konsole aktiviert?): {detail}"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, Mode, PortConfig, TailscaleConfig};

    fn config() -> ServerConfig {
        ServerConfig {
            mode: Mode::Tailscale,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: Some(TailscaleConfig {
                host: Some("server.tailnet.ts.net".into()),
                ip: None,
                use_cert: None,
                allow_non_tailscale_ip: false,
            }),
            native: Default::default(),
            ports: PortConfig {
                http: 8088,
                https: 8443,
            },
            registration_open: true,
            livekit: LivekitConfig { enabled: true },
            data_dir: std::env::temp_dir()
                .join("nexus-tailscale-test")
                .to_string_lossy()
                .to_string(),
        }
    }

    #[test]
    fn parses_running_status() {
        let json = r#"{
            "BackendState": "Running",
            "Self": {
                "HostName": "nexus",
                "DNSName": "nexus.tail1234.ts.net.",
                "TailscaleIPs": ["100.101.102.103", "fd7a:115c:a1e0::1"]
            },
            "CertDomains": ["nexus.tail1234.ts.net"]
        }"#;
        let status = parse_status_json(json);
        assert!(status.installed);
        assert!(status.running);
        assert_eq!(status.hostname.as_deref(), Some("nexus.tail1234.ts.net"));
        assert_eq!(status.ipv4.as_deref(), Some("100.101.102.103"));
        assert_eq!(status.https_enabled, Some(true));
    }

    #[test]
    fn parses_stopped_or_empty_status() {
        let json = r#"{
            "BackendState": "NoState",
            "Self": { "HostName": "DESKTOP", "DNSName": "", "TailscaleIPs": null },
            "CertDomains": null
        }"#;
        let status = parse_status_json(json);
        assert!(status.installed);
        assert!(!status.running);
        assert_eq!(status.hostname, None);
        assert_eq!(status.ipv4, None);
        assert_eq!(status.https_enabled, None);
        let broken = parse_status_json("kein json");
        assert!(!broken.running);
        assert_eq!(broken.hostname, None);
    }

    #[test]
    fn cert_domains_without_https_is_false() {
        let json = r#"{
            "BackendState": "Running",
            "Self": { "DNSName": "nexus.ts.net.", "TailscaleIPs": ["100.64.0.1"] },
            "CertDomains": []
        }"#;
        assert_eq!(parse_status_json(json).https_enabled, Some(false));
    }

    fn cfg(host: Option<&str>, ip: Option<&str>, allow: bool) -> ServerConfig {
        let mut cfg = config();
        cfg.tailscale = Some(TailscaleConfig {
            host: host.map(str::to_string),
            ip: ip.map(str::to_string),
            use_cert: None,
            allow_non_tailscale_ip: allow,
        });
        cfg
    }

    #[test]
    fn cgnat_is_the_only_default_bind_range() {
        assert!(is_tailnet_ip("100.64.0.1".parse().unwrap()));
        assert!(is_tailnet_ip("100.127.255.254".parse().unwrap()));
        assert!(!is_tailnet_ip("100.63.255.255".parse().unwrap()));
        assert!(!is_tailnet_ip("100.128.0.0".parse().unwrap()));

        assert!(validate_bind_ip("100.64.0.1", false).is_ok());
        for ip in [
            "0.0.0.0",
            "127.0.0.1",
            "192.168.1.10",
            "8.8.8.8",
            "172.16.0.1",
        ] {
            assert!(
                validate_bind_ip(ip, false).is_err(),
                "akzeptiert ohne Override: {ip}"
            );
        }
        assert!(validate_bind_ip("192.168.1.10", true).is_ok());
    }

    #[test]
    fn resolve_tailnet_ip_never_falls_back_to_lan_ip() {
        // Konfigurierte CGNAT-IP gewinnt.
        assert_eq!(
            resolve_tailnet_ip(
                &cfg(Some("server.tailnet.ts.net"), Some("100.100.1.2"), false),
                None
            )
            .as_deref(),
            Some("100.100.1.2")
        );
        // IP-Host außerhalb CGNAT wird ohne Override nicht gebunden.
        assert_eq!(
            resolve_tailnet_ip(&cfg(Some("192.168.1.10"), None, false), None),
            None
        );
        // Mit Test-Override (CLI) erlaubt.
        assert_eq!(
            resolve_tailnet_ip(&cfg(Some("192.168.1.10"), None, true), None).as_deref(),
            Some("192.168.1.10")
        );
        // MagicDNS-Host ohne Tailnet-IPv4: kein LAN-Fallback.
        assert_eq!(
            resolve_tailnet_ip(&cfg(Some("server.tailnet.ts.net"), None, false), None),
            None
        );
        // Erkannte Tailscale-IPv4 nur im CGNAT-Bereich.
        assert_eq!(
            resolve_tailnet_ip(
                &cfg(Some("server.tailnet.ts.net"), None, false),
                Some("100.64.0.9")
            )
            .as_deref(),
            Some("100.64.0.9")
        );
        assert_eq!(
            resolve_tailnet_ip(
                &cfg(Some("server.tailnet.ts.net"), None, false),
                Some("192.168.1.10")
            ),
            None
        );
    }

    #[test]
    fn use_cert_defaults_to_true() {
        let cfg = config();
        assert!(use_cert(&cfg));
        let mut disabled = config();
        disabled.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: None,
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        assert!(!use_cert(&disabled));
        assert!(!cert_ready(&disabled));
    }

    #[test]
    fn cert_for_ip_host_warns_without_trying() {
        let result = cert(&cfg(Some("192.168.1.10"), Some("192.168.1.10"), true));
        assert!(!result.ok);
        assert!(!result.message.is_empty());
        assert!(!result.message.to_lowercase().contains("no netmap"));
    }
}
