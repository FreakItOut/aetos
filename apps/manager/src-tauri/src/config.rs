use std::fs;
use std::path::{Path, PathBuf};

use crate::model::{Mode, NativeNetwork, PortConfig, ServerConfig, TailscaleConfig};

pub const MANAGER_CONFIG_FILE: &str = "manager.json";

impl ServerConfig {
    pub fn native_network(&self) -> NativeNetwork {
        if self.mode == Mode::Native {
            self.native.network
        } else {
            NativeNetwork::Local
        }
    }

    pub fn native_is_local(&self) -> bool {
        self.mode == Mode::Native && self.native.network == NativeNetwork::Local
    }

    pub fn effective_lan_host(&self) -> Option<&str> {
        if self.mode == Mode::Native {
            self.native.lan_host.as_deref().or(self.lan_host.as_deref())
        } else {
            self.lan_host.as_deref()
        }
    }

    pub fn effective_domain(&self) -> Option<&str> {
        if self.mode == Mode::Native {
            self.native.domain.as_deref().or(self.domain.as_deref())
        } else {
            self.domain.as_deref()
        }
    }

    pub fn effective_acme_email(&self) -> Option<&str> {
        if self.mode == Mode::Native {
            self.native
                .acme_email
                .as_deref()
                .or(self.acme_email.as_deref())
        } else {
            self.acme_email.as_deref()
        }
    }

    pub fn effective_tailscale(&self) -> Option<&TailscaleConfig> {
        if self.mode == Mode::Native {
            self.native.tailscale.as_ref().or(self.tailscale.as_ref())
        } else {
            self.tailscale.as_ref()
        }
    }

    /// Ports für den aktiven Native-Netzwerkmodus (Local ignoriert sie).
    pub fn effective_ports(&self) -> PortConfig {
        if self.mode == Mode::Native && self.native.network != NativeNetwork::Local {
            self.native.ports.clone().unwrap_or(PortConfig {
                http: 80,
                https: 443,
            })
        } else {
            self.ports.clone()
        }
    }

    /// Hostname/IP des Native-Netzes (Local: 127.0.0.1).
    pub fn native_host(&self) -> Option<String> {
        match self.native_network() {
            NativeNetwork::Local => Some("127.0.0.1".into()),
            NativeNetwork::Lan => self.effective_lan_host().map(str::to_string),
            NativeNetwork::Public => self.effective_domain().map(str::to_string),
            NativeNetwork::Tailscale => crate::tailscale::host(self),
        }
    }
}

pub fn default_data_dir() -> PathBuf {
    if let Ok(program_data) = std::env::var("ProgramData") {
        if !program_data.trim().is_empty() {
            return PathBuf::from(program_data).join("Nexus");
        }
    }
    PathBuf::from(r"C:\ProgramData\Nexus")
}

pub fn validate(config: &ServerConfig) -> Result<(), String> {
    if config.data_dir.trim().is_empty() {
        return Err("dataDir fehlt.".into());
    }
    if config.data_dir.chars().any(char::is_control) {
        return Err("dataDir enthält Steuerzeichen (CR/LF o. ä.).".into());
    }
    if config.data_dir.contains('$') || config.data_dir.contains('#') {
        return Err("dataDir darf '$' oder '#' nicht enthalten (Env-Sicherheit).".into());
    }
    let data_dir = Path::new(config.data_dir.trim());
    if !data_dir.is_absolute() {
        return Err("dataDir muss ein absoluter Pfad sein.".into());
    }
    if config.ports.http == 0 || config.ports.https == 0 {
        return Err("Ports müssen zwischen 1 und 65535 liegen.".into());
    }
    if config.ports.http == config.ports.https {
        return Err("HTTP- und HTTPS-Port müssen unterschiedlich sein.".into());
    }

    match config.mode {
        Mode::Local => {}
        Mode::Lan => {
            let host = config.lan_host.as_deref().unwrap_or("").trim();
            if host.is_empty() {
                return Err("lanHost fehlt (Hostname oder IP).".into());
            }
            validate_host(host).map_err(|error| format!("lanHost ungültig: {error}"))?;
        }
        Mode::Public => {
            let domain = config.domain.as_deref().unwrap_or("").trim();
            if domain.is_empty() {
                return Err("domain fehlt für den Public-Modus.".into());
            }
            validate_domain(domain).map_err(|error| format!("domain ungültig: {error}"))?;
            let email = config.acme_email.as_deref().unwrap_or("").trim();
            if email.is_empty() {
                return Err("acmeEmail fehlt für den Public-Modus.".into());
            }
            validate_email(email)?;
        }
        Mode::Tailscale => {
            let tailscale = config
                .tailscale
                .as_ref()
                .ok_or("tailscale fehlt für den Tailscale-Modus (host angeben).")?;
            let host = tailscale.host.as_deref().unwrap_or("").trim();
            if host.is_empty() {
                return Err("tailscale.host fehlt (MagicDNS-Name oder IP).".into());
            }
            validate_host(host).map_err(|error| format!("tailscale.host ungültig: {error}"))?;
            let allow_non_tailscale = tailscale.allow_non_tailscale_ip;
            if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
                crate::tailscale::validate_bind_ip(&ip.to_string(), allow_non_tailscale)
                    .map_err(|error| format!("tailscale.host ungültig: {error}"))?;
            }
            if let Some(ip) = tailscale
                .ip
                .as_deref()
                .map(str::trim)
                .filter(|ip| !ip.is_empty())
            {
                crate::tailscale::validate_bind_ip(ip, allow_non_tailscale)
                    .map_err(|error| format!("tailscale.ip ungültig: {error}"))?;
            }
        }
        Mode::Native => match config.native.network {
            NativeNetwork::Local => {}
            NativeNetwork::Lan => {
                let host = config.effective_lan_host().unwrap_or("").trim();
                if host.is_empty() {
                    return Err("Native-LAN braucht lanHost (Hostname oder IPv4).".into());
                }
                validate_host(host).map_err(|error| format!("native.lanHost ungültig: {error}"))?;
            }
            NativeNetwork::Public => {
                let domain = config.effective_domain().unwrap_or("").trim();
                if domain.is_empty() {
                    return Err("Native-Public braucht domain.".into());
                }
                validate_domain(domain)
                    .map_err(|error| format!("native.domain ungültig: {error}"))?;
                let email = config.effective_acme_email().unwrap_or("").trim();
                if email.is_empty() {
                    return Err("Native-Public braucht acmeEmail.".into());
                }
                validate_email(email)?;
            }
            NativeNetwork::Tailscale => {
                let tailscale = config
                    .effective_tailscale()
                    .ok_or("Native-Tailscale braucht native.tailscale (host angeben).")?;
                let host = tailscale.host.as_deref().unwrap_or("").trim();
                if host.is_empty() {
                    return Err("native.tailscale.host fehlt (MagicDNS-Name oder IP).".into());
                }
                validate_host(host)
                    .map_err(|error| format!("native.tailscale.host ungültig: {error}"))?;
                let allow_non_tailscale = tailscale.allow_non_tailscale_ip;
                if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
                    crate::tailscale::validate_bind_ip(&ip.to_string(), allow_non_tailscale)
                        .map_err(|error| format!("native.tailscale.host ungültig: {error}"))?;
                }
                if let Some(ip) = tailscale
                    .ip
                    .as_deref()
                    .map(str::trim)
                    .filter(|ip| !ip.is_empty())
                {
                    crate::tailscale::validate_bind_ip(ip, allow_non_tailscale)
                        .map_err(|error| format!("native.tailscale.ip ungültig: {error}"))?;
                }
            }
        },
    }
    if config.mode == Mode::Native && config.native.network != NativeNetwork::Local {
        let ports = config.effective_ports();
        if ports.http == 0 || ports.https == 0 {
            return Err("Native-Netzwerkports müssen zwischen 1 und 65535 liegen.".into());
        }
        if ports.http == ports.https {
            return Err("Native HTTP- und HTTPS-Port müssen unterschiedlich sein.".into());
        }
    }
    Ok(())
}

fn validate_host(value: &str) -> Result<(), String> {
    if value.contains("://") || value.contains('/') || value.contains('\\') {
        return Err("kein Schema/Pfad erlaubt".into());
    }
    if value.contains(':') {
        return Err("lanHost ohne Port angeben (Ports siehe ports.http/https)".into());
    }
    if !value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err("nur A-Z a-z 0-9 . - erlaubt".into());
    }
    Ok(())
}

fn validate_domain(value: &str) -> Result<(), String> {
    validate_host(value)?;
    if !value.contains('.') || value.starts_with('.') || value.ends_with('.') {
        return Err("keine gültige Domain".into());
    }
    Ok(())
}

fn validate_email(value: &str) -> Result<(), String> {
    let (local, domain) = value
        .split_once('@')
        .ok_or("acmeEmail ist keine gültige E-Mail-Adresse.")?;
    if local.is_empty() || domain.contains('@') {
        return Err("acmeEmail ist keine gültige E-Mail-Adresse.".into());
    }
    if !local
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._%+-".contains(c))
    {
        return Err("acmeEmail enthält unerlaubte Zeichen im lokalen Teil.".into());
    }
    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2 {
        return Err("acmeEmail-Domain braucht mindestens eine Punkt-Trennung.".into());
    }
    for label in labels {
        if label.is_empty() || label.len() > 63 {
            return Err("acmeEmail-Domain enthält ein leeres/zu langes Label.".into());
        }
        if label.starts_with('-') || label.ends_with('-') {
            return Err("acmeEmail-Domain-Label darf nicht mit '-' beginnen/enden.".into());
        }
        if !label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err("acmeEmail-Domain enthält unerlaubte Zeichen.".into());
        }
    }
    Ok(())
}

/// Nicht-fatale Hinweise für die UI (z. B. Passkeys bei LAN-IP).
pub fn warnings(config: &ServerConfig) -> Vec<String> {
    let mut warnings = Vec::new();
    if config.mode == Mode::Lan {
        let host = config.lan_host.as_deref().unwrap_or("");
        if host.parse::<std::net::IpAddr>().is_ok() {
            warnings.push(
                "LAN-Host ist eine IP-Adresse: WebAuthn/Passkeys benötigen einen Hostnamen \
                 (RP-ID). Login per Passwort/Passkey auf localhost weiterhin möglich."
                    .into(),
            );
        }
    }
    if config.mode == Mode::Tailscale {
        let tailscale = config.tailscale.as_ref();
        let allow_non_tailscale = crate::tailscale::allow_non_tailscale(config);
        if allow_non_tailscale {
            warnings.push(
                "allowNonTailscaleIp ist aktiv: Bindung an eine Nicht-Tailnet-IP — nur für \
                 Tests/Dev, nicht für Release/Produktion."
                    .into(),
            );
        }
        let host = tailscale
            .and_then(|tailscale| tailscale.host.as_deref())
            .unwrap_or("");
        if host.parse::<std::net::IpAddr>().is_ok() {
            warnings.push(
                "Tailscale-Host ist eine IP-Adresse: WebAuthn/Passkeys benötigen einen \
                 MagicDNS-Hostnamen (RP-ID)."
                    .into(),
            );
        }
        if !crate::tailscale::cert_ready(config) {
            warnings.push(
                "Kein Tailscale-Zertifikat gefunden: HTTPS nutzt die interne CA \
                 (exportCa) — oder tailscaleCert ausführen."
                    .into(),
            );
        }
    }
    if config.mode == Mode::Native {
        warnings.push("Native-Modus ist experimentell. Docker-Modi bleiben der Standard.".into());
        let host = config.native_host().unwrap_or_default();
        match config.native.network {
            NativeNetwork::Local => {}
            NativeNetwork::Lan => {
                if host.parse::<std::net::IpAddr>().is_ok() {
                    warnings.push(
                        "LAN-Host ist eine IP-Adresse: WebAuthn/Passkeys benötigen einen \
                         Hostnamen (RP-ID)."
                            .into(),
                    );
                }
                warnings.push(
                    "Native-LAN nutzt Caddy `tls internal`: Root-CA mit exportCa auf den \
                     Clients installieren."
                        .into(),
                );
            }
            NativeNetwork::Tailscale => {
                if crate::tailscale::allow_non_tailscale(config) {
                    warnings.push(
                        "allowNonTailscaleIp ist aktiv: Bindung an eine Nicht-Tailnet-IP — \
                         nur für Tests/Dev."
                            .into(),
                    );
                }
                if host.parse::<std::net::IpAddr>().is_ok() {
                    warnings.push(
                        "Tailscale-Host ist eine IP-Adresse: WebAuthn/Passkeys benötigen einen \
                         MagicDNS-Hostnamen (RP-ID)."
                            .into(),
                    );
                }
                if !crate::tailscale::cert_ready(config) {
                    warnings.push(
                        "Kein Tailscale-Zertifikat gefunden: HTTPS nutzt die interne CA \
                         (exportCa) — oder tailscaleCert ausführen."
                            .into(),
                    );
                }
            }
            NativeNetwork::Public => {
                let ports = config.effective_ports();
                if ports.http != 80 || ports.https != 443 {
                    warnings.push(
                        "Native-Public nutzt nicht 80/443: ACME (HTTP-01/TLS-ALPN) benötigt \
                         extern Port 80/443."
                            .into(),
                    );
                }
                warnings.push(
                    "Native-Public: TURN ist deaktiviert (nur RTC 17881/TCP + \
                     51000–51100/UDP); TURN bei Bedarf separat betreiben."
                        .into(),
                );
            }
        }
    }
    warnings
}

pub fn manager_config_path(data_dir: &Path) -> PathBuf {
    data_dir.join(MANAGER_CONFIG_FILE)
}

pub fn save_manager_config(config: &ServerConfig) -> Result<(), String> {
    let data_dir = Path::new(config.data_dir.trim());
    fs::create_dir_all(data_dir).map_err(|error| format!("dataDir anlegen: {error}"))?;
    let path = manager_config_path(data_dir);
    let json = serde_json::to_string_pretty(config)
        .map_err(|error| format!("manager.json serialisieren: {error}"))?;
    crate::secrets::write_private_text(&path, &json)
}

pub fn load_manager_config(data_dir: &Path) -> Result<ServerConfig, String> {
    let path = manager_config_path(data_dir);
    let raw = fs::read_to_string(&path)
        .map_err(|error| format!("manager.json fehlt ({}): {error}", path.display()))?;
    serde_json::from_str(&raw).map_err(|error| format!("manager.json ungültig: {error}"))
}

/// Ports aus manager.json, sonst Default 80/443 (für `probe`).
pub fn ports_for(data_dir: &Path) -> crate::model::PortConfig {
    load_manager_config(data_dir)
        .map(|config| config.ports)
        .unwrap_or(crate::model::PortConfig {
            http: 80,
            https: 443,
        })
}

pub fn base_url(config: &ServerConfig) -> String {
    match config.mode {
        Mode::Local => with_port("http", "localhost", config.ports.http, 80),
        Mode::Lan => {
            let host = config.lan_host.as_deref().unwrap_or("localhost");
            with_port("https", host, config.ports.https, 443)
        }
        Mode::Public => {
            let domain = config.domain.as_deref().unwrap_or("localhost");
            with_port("https", domain, config.ports.https, 443)
        }
        Mode::Tailscale => {
            let host = config
                .tailscale
                .as_ref()
                .and_then(|tailscale| tailscale.host.as_deref())
                .unwrap_or("localhost");
            with_port("https", host, config.ports.https, 443)
        }
        Mode::Native => match config.native.network {
            NativeNetwork::Local => format!("http://127.0.0.1:{}", crate::native::HTTP_PORT),
            NativeNetwork::Lan => with_port(
                "https",
                config.effective_lan_host().unwrap_or("localhost"),
                config.effective_ports().https,
                443,
            ),
            NativeNetwork::Public => with_port(
                "https",
                config.effective_domain().unwrap_or("localhost"),
                config.effective_ports().https,
                443,
            ),
            NativeNetwork::Tailscale => with_port(
                "https",
                &crate::tailscale::host(config).unwrap_or_else(|| "localhost".into()),
                config.effective_ports().https,
                443,
            ),
        },
    }
}

fn with_port(scheme: &str, host: &str, port: u16, default_port: u16) -> String {
    if port == default_port {
        format!("{scheme}://{host}")
    } else {
        format!("{scheme}://{host}:{port}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, PortConfig};

    fn config(mode: Mode) -> ServerConfig {
        ServerConfig {
            mode,
            domain: None,
            acme_email: None,
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: PortConfig {
                http: 8080,
                https: 8443,
            },
            registration_open: false,
            livekit: LivekitConfig { enabled: false },
            data_dir: if cfg!(windows) {
                r"C:\ProgramData\Nexus".into()
            } else {
                "/tmp/nexus".into()
            },
        }
    }

    fn ts_config(host: &str, ip: Option<&str>, allow: bool) -> ServerConfig {
        let mut tailscale = config(Mode::Tailscale);
        tailscale.tailscale = Some(crate::model::TailscaleConfig {
            host: Some(host.into()),
            ip: ip.map(str::to_string),
            use_cert: Some(true),
            allow_non_tailscale_ip: allow,
        });
        tailscale
    }

    #[test]
    fn tailscale_requires_host_and_cgnat_ip() {
        assert!(validate(&config(Mode::Tailscale)).is_err());
        assert!(validate(&ts_config("https://bad", None, false)).is_err());
        assert!(validate(&ts_config("server.tailnet.ts.net", None, false)).is_ok());
        // Nur Tailnet-CGNAT, keine LAN-/öffentlichen/Null-Adressen.
        for ip in [
            "192.168.1.10",
            "8.8.8.8",
            "0.0.0.0",
            "127.0.0.1",
            "100.128.0.1",
        ] {
            assert!(
                validate(&ts_config("server.tailnet.ts.net", Some(ip), false)).is_err(),
                "akzeptiert: {ip}"
            );
            assert!(
                validate(&ts_config(ip, None, false)).is_err(),
                "Host akzeptiert: {ip}"
            );
        }
        assert!(validate(&ts_config(
            "server.tailnet.ts.net",
            Some("100.64.0.1"),
            false
        ))
        .is_ok());
        assert!(validate(&ts_config("100.127.255.254", None, false)).is_ok());
    }

    #[test]
    fn tailscale_override_allows_non_tailnet_ip_with_warning() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-config-no-cert-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let mut cfg = ts_config("192.168.1.10", Some("192.168.1.10"), true);
        cfg.data_dir = dir.to_string_lossy().to_string();
        assert!(validate(&cfg).is_ok());
        let warnings = warnings(&cfg);
        assert!(warnings.iter().any(|w| w.contains("allowNonTailscaleIp")));
        assert!(warnings.iter().any(|w| w.contains("Passkeys")));
        assert!(warnings.iter().any(|w| w.contains("Zertifikat")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tailscale_base_url_is_https() {
        let mut tailscale = ts_config("server.tailnet.ts.net", Some("100.101.102.103"), false);
        assert_eq!(base_url(&tailscale), "https://server.tailnet.ts.net:8443");
        tailscale.ports.https = 443;
        assert_eq!(base_url(&tailscale), "https://server.tailnet.ts.net");
    }

    #[test]
    fn native_local_keeps_http_18080() {
        let cfg = config(Mode::Native);
        assert_eq!(cfg.native_network(), NativeNetwork::Local);
        assert_eq!(base_url(&cfg), "http://127.0.0.1:18080");
        assert!(cfg.effective_ports().https != 0);
    }

    #[test]
    fn native_lan_requires_host_and_uses_https() {
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Lan;
        assert!(validate(&cfg).is_err());
        cfg.native.lan_host = Some("192.168.1.10".into());
        assert!(validate(&cfg).is_ok());
        assert_eq!(base_url(&cfg), "https://192.168.1.10");
        cfg.native.ports = Some(PortConfig {
            http: 8080,
            https: 8443,
        });
        assert_eq!(base_url(&cfg), "https://192.168.1.10:8443");
    }

    #[test]
    fn native_tailscale_requires_host_and_cgnat() {
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Tailscale;
        assert!(validate(&cfg).is_err());
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        assert!(validate(&cfg).is_ok());
        assert_eq!(base_url(&cfg), "https://server.tailnet.ts.net");
        cfg.native.ports = Some(PortConfig {
            http: 8080,
            https: 8443,
        });
        assert_eq!(base_url(&cfg), "https://server.tailnet.ts.net:8443");
        cfg.native.tailscale.as_mut().unwrap().ip = Some("192.168.1.10".into());
        assert!(validate(&cfg).is_err());
        cfg.native
            .tailscale
            .as_mut()
            .unwrap()
            .allow_non_tailscale_ip = true;
        assert!(validate(&cfg).is_ok());
    }

    #[test]
    fn native_public_requires_domain_and_email() {
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Public;
        assert!(validate(&cfg).is_err());
        cfg.native.domain = Some("chat.example.com".into());
        assert!(validate(&cfg).is_err());
        cfg.native.acme_email = Some("admin@example.com".into());
        assert!(validate(&cfg).is_ok());
        assert_eq!(base_url(&cfg), "https://chat.example.com");
        cfg.native.ports = Some(PortConfig {
            http: 8080,
            https: 8443,
        });
        assert_eq!(base_url(&cfg), "https://chat.example.com:8443");
    }

    #[test]
    fn native_network_ports_reject_equal_values() {
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Lan;
        cfg.native.lan_host = Some("nexus.local".into());
        cfg.native.ports = Some(PortConfig {
            http: 8443,
            https: 8443,
        });
        assert!(validate(&cfg).is_err());
    }

    #[test]
    fn native_tailscale_effective_settings_are_used() {
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Tailscale;
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        assert_eq!(
            crate::tailscale::tailnet_ip(&cfg).as_deref(),
            Some("100.64.0.5")
        );
        assert!(!crate::tailscale::cert_ready(&cfg));
        assert_eq!(cfg.native_host().as_deref(), Some("server.tailnet.ts.net"));
    }

    #[test]
    fn native_lan_has_passkey_and_ca_warnings() {
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Lan;
        cfg.native.lan_host = Some("192.168.1.10".into());
        let warnings = warnings(&cfg);
        assert!(warnings.iter().any(|w| w.contains("Passkeys")));
        assert!(warnings.iter().any(|w| w.contains("exportCa")));
    }

    #[test]
    fn local_is_valid_without_extra_fields() {
        assert!(validate(&config(Mode::Local)).is_ok());
    }

    #[test]
    fn lan_requires_host_and_rejects_scheme() {
        let mut lan = config(Mode::Lan);
        assert!(validate(&lan).is_err());
        lan.lan_host = Some("https://192.168.1.10".into());
        assert!(validate(&lan).is_err());
        lan.lan_host = Some("192.168.1.10".into());
        assert!(validate(&lan).is_ok());
    }

    #[test]
    fn public_requires_domain_and_email() {
        let mut public = config(Mode::Public);
        assert!(validate(&public).is_err());
        public.domain = Some("chat.example.com".into());
        public.acme_email = Some("admin@example.com".into());
        assert!(validate(&public).is_ok());
        public.acme_email = Some("ungültig".into());
        assert!(validate(&public).is_err());
    }

    #[test]
    fn rejects_relative_data_dir_and_equal_ports() {
        let mut local = config(Mode::Local);
        local.data_dir = "relativ".into();
        assert!(validate(&local).is_err());
        local.data_dir = if cfg!(windows) {
            r"C:\Nexus".into()
        } else {
            "/tmp/nexus".into()
        };
        local.ports = PortConfig {
            http: 443,
            https: 443,
        };
        assert!(validate(&local).is_err());
    }

    #[test]
    fn ports_for_uses_manager_json_and_defaults() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-ports-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(
            ports_for(&dir),
            PortConfig {
                http: 80,
                https: 443
            }
        );

        let mut cfg = config(Mode::Local);
        cfg.ports = PortConfig {
            http: 8088,
            https: 8443,
        };
        cfg.data_dir = dir.to_string_lossy().to_string();
        std::fs::write(
            manager_config_path(&dir),
            serde_json::to_string(&cfg).unwrap(),
        )
        .unwrap();
        assert_eq!(
            ports_for(&dir),
            PortConfig {
                http: 8088,
                https: 8443
            }
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_control_chars_in_data_dir() {
        let mut local = config(Mode::Local);
        local.data_dir = "C:\\Nexus\r\nBOOM".into();
        assert!(validate(&local).is_err());
        local.data_dir = "C:\\Nexus$HOME".into();
        assert!(validate(&local).is_err());
        local.data_dir = "C:\\Nexus#1".into();
        assert!(validate(&local).is_err());
    }

    #[test]
    fn warns_for_lan_ip_host() {
        let mut lan = config(Mode::Lan);
        lan.lan_host = Some("192.168.1.10".into());
        assert!(warnings(&lan).iter().any(|w| w.contains("Passkeys")));
        lan.lan_host = Some("nexus.local".into());
        assert!(warnings(&lan).is_empty());
    }

    #[test]
    fn rejects_malformed_acme_email() {
        let mut public = config(Mode::Public);
        public.domain = Some("chat.example.com".into());
        for email in [
            "admin",
            "admin@",
            "admin@example",
            "ad min@example.com",
            "a@-bad.com",
        ] {
            public.acme_email = Some(email.into());
            assert!(validate(&public).is_err(), "akzeptiert: {email}");
        }
        public.acme_email = Some("admin+nexus@example.com".into());
        assert!(validate(&public).is_ok());
    }

    #[test]
    fn base_url_respects_mode_and_non_default_ports() {
        let mut local = config(Mode::Local);
        assert_eq!(base_url(&local), "http://localhost:8080");
        local.ports = PortConfig {
            http: 80,
            https: 443,
        };
        assert_eq!(base_url(&local), "http://localhost");

        let mut public = config(Mode::Public);
        public.domain = Some("chat.example.com".into());
        assert_eq!(base_url(&public), "https://chat.example.com:8443");
        public.ports.https = 443;
        assert_eq!(base_url(&public), "https://chat.example.com");
    }
}
