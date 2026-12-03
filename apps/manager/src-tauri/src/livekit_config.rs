use crate::model::{Mode, NativeNetwork, ServerConfig};

/// Ermittelt die zu bewerbende IPv4 für LAN:
/// - lanHost ist eine IPv4 → diese
/// - sonst private LAN-IPv4 des Hosts (10/8, 172.16/12, 192.168/16), sonst erste
///   nicht-loopback/nicht-link-local IPv4.
pub fn node_ip(config: &ServerConfig) -> Option<String> {
    match config.mode {
        Mode::Lan => lan_node_ip(config.effective_lan_host()),
        Mode::Tailscale => crate::tailscale::tailnet_ip(config),
        Mode::Native => match config.native_network() {
            NativeNetwork::Lan => lan_node_ip(config.effective_lan_host()),
            NativeNetwork::Tailscale => crate::tailscale::tailnet_ip(config),
            NativeNetwork::Local | NativeNetwork::Public => None,
        },
        Mode::Local | Mode::Public => None,
    }
}

fn lan_node_ip(host: Option<&str>) -> Option<String> {
    let host = host?.trim();
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return Some(ip.to_string());
    }
    detect_lan_ipv4()
}

pub fn detect_lan_ipv4() -> Option<String> {
    let interfaces = if_addrs::get_if_addrs().ok()?;
    let mut fallback = None;
    for interface in interfaces {
        if interface.is_loopback() {
            continue;
        }
        if let if_addrs::IfAddr::V4(address) = interface.addr {
            let ip = address.ip;
            if ip.is_link_local() {
                continue;
            }
            if ip.is_private() {
                return Some(ip.to_string());
            }
            fallback.get_or_insert(ip.to_string());
        }
    }
    fallback
}

/// Rendert die Runtime-`livekit.yaml` aus der Prod-Config.
pub fn render(template: &str, config: &ServerConfig) -> Result<String, String> {
    if !template.contains("use_external_ip:") || !template.contains("turn:") {
        return Err("livekit.prod.yaml hat ein unerwartetes Format.".into());
    }

    let mut rendered = template.to_string();
    if config.mode != Mode::Public {
        rendered = rendered.replace("use_external_ip: true", "use_external_ip: false");
        rendered = rendered.replace("turn:\n  enabled: true", "turn:\n  enabled: false");
    }

    if config.mode == Mode::Lan || config.mode == Mode::Tailscale {
        let node_ip = node_ip(config).ok_or_else(|| {
            "LAN-/Tailscale-IPv4 konnte nicht ermittelt werden (NODE_IP setzen).".to_string()
        })?;
        rendered = rendered.replace(
            "  use_external_ip: false\n",
            &format!("  use_external_ip: false\n  node_ip: {node_ip}\n"),
        );
    }
    Ok(rendered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, PortConfig};

    fn config(mode: Mode, lan_host: Option<&str>) -> ServerConfig {
        ServerConfig {
            mode,
            domain: Some("chat.example.com".into()),
            acme_email: Some("admin@example.com".into()),
            lan_host: lan_host.map(|host| host.to_string()),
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

    fn template() -> String {
        include_str!("../../../../services/livekit/livekit.prod.yaml").to_string()
    }

    #[test]
    fn local_disables_external_ip_and_turn() {
        let rendered = render(&template(), &config(Mode::Local, None)).unwrap();
        assert!(rendered.contains("use_external_ip: false"));
        assert!(rendered.contains("enabled: false"));
        assert!(!rendered.contains("node_ip:"));
    }

    #[test]
    fn lan_sets_node_ip_and_disables_turn() {
        let rendered = render(&template(), &config(Mode::Lan, Some("192.168.1.10"))).unwrap();
        assert!(rendered.contains("use_external_ip: false"));
        assert!(rendered.contains("node_ip: 192.168.1.10"));
        assert!(rendered.contains("turn:\n  enabled: false"));
        assert!(!rendered.contains("turn:\n  enabled: true"));
    }

    #[test]
    fn public_keeps_external_ip_and_turn() {
        let rendered = render(&template(), &config(Mode::Public, None)).unwrap();
        assert!(rendered.contains("use_external_ip: true"));
        assert!(rendered.contains("turn:\n  enabled: true"));
        assert!(!rendered.contains("node_ip:"));
    }

    #[test]
    fn tailscale_sets_node_ip_and_disables_turn() {
        let mut cfg = config(Mode::Tailscale, None);
        cfg.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.101.102.103".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        let rendered = render(&template(), &cfg).unwrap();
        assert!(rendered.contains("use_external_ip: false"));
        assert!(rendered.contains("node_ip: 100.101.102.103"));
        assert!(rendered.contains("turn:\n  enabled: false"));
        assert!(!rendered.contains("turn:\n  enabled: true"));
    }
}
