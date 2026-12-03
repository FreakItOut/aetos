use crate::model::{Mode, ServerConfig};

/// Rendert die modusabhängige Compose-Override (`docker-compose.runtime.yml`).
///
/// - local: alle Host-Ports nur auf 127.0.0.1, LiveKit direkt auf 7880,
///   **keine** TURN-Ports.
/// - lan: Caddy + RTC-Medien auf 0.0.0.0, LiveKit intern (wss über Caddy),
///   **keine** TURN-Ports.
/// - public: Caddy/RTC/TURN auf 0.0.0.0 inkl. TURN-Relay.
pub fn render(config: &ServerConfig) -> String {
    let tailnet_ip = if config.mode == Mode::Tailscale {
        crate::tailscale::tailnet_ip(config)
    } else {
        None
    };
    let bind = match config.mode {
        Mode::Local => "127.0.0.1".to_string(),
        Mode::Tailscale => tailnet_ip.clone().unwrap_or_else(|| "127.0.0.1".into()),
        Mode::Lan | Mode::Public => "0.0.0.0".to_string(),
        Mode::Native => "127.0.0.1".to_string(),
    };
    let replicas = if config.livekit.enabled { 1 } else { 0 };
    let mut ports = String::new();
    match config.mode {
        Mode::Local => {
            ports.push_str("      - '127.0.0.1:7880:7880'\n");
            ports.push_str("      - '127.0.0.1:7881:7881'\n");
            ports.push_str("      - '127.0.0.1:50000-50100:50000-50100/udp'\n");
        }
        Mode::Tailscale => {
            let ip = tailnet_ip.unwrap_or_else(|| "127.0.0.1".into());
            ports.push_str(&format!("      - '{ip}:7881:7881'\n"));
            ports.push_str(&format!("      - '{ip}:50000-50100:50000-50100/udp'\n"));
        }
        Mode::Lan => {
            ports.push_str("      - '0.0.0.0:7881:7881'\n");
            ports.push_str("      - '0.0.0.0:50000-50100:50000-50100/udp'\n");
        }
        Mode::Public => {
            ports.push_str("      - '0.0.0.0:7881:7881'\n");
            ports.push_str("      - '0.0.0.0:50000-50100:50000-50100/udp'\n");
            ports.push_str("      - '0.0.0.0:3478:3478/udp'\n");
            ports.push_str("      - '0.0.0.0:50101-50200:50101-50200/udp'\n");
        }
        Mode::Native => {}
    }

    format!(
        "# Nexus Manager — modusabhängige Compose-Override (generiert, nicht editieren).\n\
         services:\n\
         \x20 caddy:\n\
         \x20   ports: !override\n\
         \x20     - '{bind}:{}:80'\n\
         \x20     - '{bind}:{}:443'\n\
         \n\
         \x20 livekit:\n\
         \x20   ports: !override\n\
         {ports}\
         \x20   deploy:\n\
         \x20     replicas: {replicas}\n",
        config.ports.http, config.ports.https
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, PortConfig};

    fn config(mode: Mode) -> ServerConfig {
        ServerConfig {
            mode,
            domain: Some("chat.example.com".into()),
            acme_email: Some("admin@example.com".into()),
            lan_host: Some("192.168.1.10".into()),
            tailscale: None,
            native: Default::default(),
            ports: PortConfig {
                http: 8088,
                https: 8443,
            },
            registration_open: true,
            livekit: LivekitConfig { enabled: true },
            data_dir: r"C:\ProgramData\Nexus".into(),
        }
    }

    #[test]
    fn local_binds_only_loopback_and_no_turn() {
        let rendered = render(&config(Mode::Local));
        assert!(rendered.contains("'127.0.0.1:8088:80'"));
        assert!(rendered.contains("'127.0.0.1:8443:443'"));
        assert!(rendered.contains("'127.0.0.1:7880:7880'"));
        assert!(rendered.contains("'127.0.0.1:7881:7881'"));
        assert!(rendered.contains("'127.0.0.1:50000-50100:50000-50100/udp'"));
        assert!(!rendered.contains("0.0.0.0"));
        assert!(!rendered.contains("3478"));
        assert!(!rendered.contains("50101-50200"));
    }

    #[test]
    fn lan_publishes_media_but_no_turn() {
        let rendered = render(&config(Mode::Lan));
        assert!(rendered.contains("'0.0.0.0:8088:80'"));
        assert!(rendered.contains("'0.0.0.0:7881:7881'"));
        assert!(rendered.contains("'0.0.0.0:50000-50100:50000-50100/udp'"));
        assert!(!rendered.contains("127.0.0.1"));
        assert!(!rendered.contains("3478"));
        assert!(!rendered.contains("50101-50200"));
        assert!(!rendered.contains("7880:7880"));
    }

    #[test]
    fn public_publishes_turn_and_relay() {
        let rendered = render(&config(Mode::Public));
        assert!(rendered.contains("'0.0.0.0:3478:3478/udp'"));
        assert!(rendered.contains("'0.0.0.0:50101-50200:50101-50200/udp'"));
        assert!(rendered.contains("replicas: 1"));
    }

    #[test]
    fn disabled_livekit_scales_to_zero() {
        let mut cfg = config(Mode::Local);
        cfg.livekit.enabled = false;
        assert!(render(&cfg).contains("replicas: 0"));
    }

    #[test]
    fn docker_compose_sets_public_s3_endpoint() {
        let prod = include_str!("../../../../infra/docker-compose.prod.yml");
        assert!(prod.contains("S3_PUBLIC_ENDPOINT: https://app.${NEXUS_DOMAIN}"));
        let manager = include_str!("../../../../infra/manager/docker-compose.manager.yml");
        assert!(manager.contains("S3_PUBLIC_ENDPOINT: ${NEXUS_S3_PUBLIC_ENDPOINT"));
    }

    #[test]
    fn tailscale_binds_only_tailnet_ip_and_no_turn() {
        let mut cfg = config(Mode::Tailscale);
        cfg.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("100.101.102.103".into()),
            ip: Some("100.101.102.103".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        let rendered = render(&cfg);
        assert!(rendered.contains("'100.101.102.103:8088:80'"));
        assert!(rendered.contains("'100.101.102.103:8443:443'"));
        assert!(rendered.contains("'100.101.102.103:7881:7881'"));
        assert!(rendered.contains("'100.101.102.103:50000-50100:50000-50100/udp'"));
        assert!(!rendered.contains("0.0.0.0"));
        assert!(!rendered.contains("127.0.0.1"));
        assert!(!rendered.contains("7880:7880"));
        assert!(!rendered.contains("3478"));
        assert!(!rendered.contains("50101-50200"));
    }
}
