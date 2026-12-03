use std::fs;
use std::net::{Ipv4Addr, ToSocketAddrs};
use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::model::{Mode, ServerConfig};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirewallRule {
    pub name: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirewallStatus {
    pub supported: bool,
    pub rules: Vec<FirewallRule>,
    pub active: bool,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FirewallApplyResult {
    pub removed_program_rules: Vec<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleSpec {
    pub name: &'static str,
    pub protocol: &'static str,
    pub ports: String,
    /// `allow` oder `block` (Windows-Firewall: Block hat Vorrang).
    pub action: &'static str,
    pub remote_ip: Option<String>,
}

/// Alle Regelnamen über alle Modi (für sauberen Moduswechsel).
///
/// `Nexus Native RTC TCP` ist die alte Allow-Regel früherer Versionen; sie wird
/// beim Anwenden/Entfernen weiterhin gelöscht, aber nie mehr angelegt.
pub const ALL_RULE_NAMES: &[&str] = &[
    "Nexus HTTP",
    "Nexus HTTPS",
    "Nexus RTC TCP",
    "Nexus RTC Media",
    "Nexus TURN",
    "Nexus TURN Relay",
    "Nexus Native HTTP",
    "Nexus Native HTTPS",
    "Nexus Native HTTPS UDP",
    "Nexus Native RTC TCP",
    "Nexus Native RTC TCP Block",
    "Nexus Native RTC UDP",
    "Nexus Native RTC TCP LAN",
    "Nexus Native RTC UDP LAN",
    "Nexus Native TURN",
    "Nexus Native TURN Relay",
    "Nexus Native TURN TLS",
];

/// Native-Regelnamen je Netz (Local blockt 17881, die anderen erlauben es scoped).
pub const NATIVE_BLOCK_RULE: &str = "Nexus Native RTC TCP Block";
pub const NATIVE_HTTP_RULE: &str = "Nexus Native HTTP";
pub const NATIVE_HTTPS_RULE: &str = "Nexus Native HTTPS";
/// Caddy lauscht im Native-Modus zusätzlich auf UDP/8443 (HTTP/3 via QUIC).
/// Ohne diese Regel laufen Browser-QUIC-Versuche in Timeouts.
pub const NATIVE_HTTPS_UDP_RULE: &str = "Nexus Native HTTPS UDP";
pub const NATIVE_RTC_TCP_RULE: &str = "Nexus Native RTC TCP";
pub const NATIVE_UDP_RULE: &str = "Nexus Native RTC UDP";
/// Zusätzliche LAN-Medienfreigabe im Tailscale-Modus: das Handy im WLAN bietet
/// eine private LAN-IPv4 als Kandidat an, die LiveKit (ohne `node_ip`) auch
/// bedient. Web/API bleiben weiter tailnet-only (Caddy unverändert).
pub const NATIVE_RTC_TCP_LAN_RULE: &str = "Nexus Native RTC TCP LAN";
pub const NATIVE_UDP_LAN_RULE: &str = "Nexus Native RTC UDP LAN";
/// Eingebettetes LiveKit-TURN (nur Native-Tailscale; nicht die Docker-Regeln
/// `Nexus TURN`/`Nexus TURN Relay`).
pub const NATIVE_TURN_RULE: &str = "Nexus Native TURN";
pub const NATIVE_TURN_RELAY_RULE: &str = "Nexus Native TURN Relay";
pub const NATIVE_TURN_TLS_RULE: &str = "Nexus Native TURN TLS";

/// Native-Regeln gelten nur für Loopback (Local) — andere Netze setzen den
/// Scope pro Regel.
pub fn remote_ip_for(name: &str) -> Option<&'static str> {
    match name {
        NATIVE_UDP_RULE => Some("127.0.0.1"),
        _ => None,
    }
}

pub fn action_for(name: &str) -> &'static str {
    if name == NATIVE_BLOCK_RULE {
        "block"
    } else {
        "allow"
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv4Network {
    pub ip: Ipv4Addr,
    pub prefix: u8,
}

/// Prefixlänge aus einer (zusammenhängenden) IPv4-Netzmaske.
pub fn prefix_len(netmask: Ipv4Addr) -> Option<u8> {
    let bits = u32::from(netmask);
    let ones = bits.leading_ones() as u8;
    if bits.wrapping_shl(u32::from(ones)) == 0 {
        Some(ones)
    } else {
        None
    }
}

pub fn network_cidr(ip: Ipv4Addr, prefix: u8) -> Option<String> {
    if prefix > 32 {
        return None;
    }
    let mask = if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - u32::from(prefix))
    };
    let network = Ipv4Addr::from(u32::from(ip) & mask);
    Some(format!("{network}/{prefix}"))
}

/// CIDR des Interfaces, dessen Subnetz `target` enthält; exakte Interface-IP
/// gewinnt, sonst das spezifischste (längste Prefix).
pub fn cidr_for_target(target: Ipv4Addr, interfaces: &[Ipv4Network]) -> Option<String> {
    let mut candidates: Vec<&Ipv4Network> = interfaces
        .iter()
        .filter(|interface| {
            interface.prefix <= 32
                && network_cidr(interface.ip, interface.prefix)
                    == network_cidr(target, interface.prefix)
        })
        .collect();
    candidates.sort_by_key(|interface| std::cmp::Reverse(interface.prefix));
    if let Some(exact) = candidates.iter().find(|interface| interface.ip == target) {
        return network_cidr(exact.ip, exact.prefix);
    }
    candidates
        .first()
        .and_then(|interface| network_cidr(interface.ip, interface.prefix))
}

/// Lokale IPv4-Interfaces mit Prefix (Windows: Netzmaske aus if-addrs).
pub fn host_interfaces() -> Vec<Ipv4Network> {
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    interfaces
        .into_iter()
        .filter_map(|interface| match interface.addr {
            if_addrs::IfAddr::V4(address) => {
                prefix_len(address.netmask).map(|prefix| Ipv4Network {
                    ip: address.ip,
                    prefix,
                })
            }
            if_addrs::IfAddr::V6(_) => None,
        })
        .collect()
}

pub fn resolve_ipv4(host: &str) -> Option<Ipv4Addr> {
    if let Ok(ip) = host.trim().parse::<Ipv4Addr>() {
        return Some(ip);
    }
    (host.trim(), 0)
        .to_socket_addrs()
        .ok()?
        .find_map(|address| match address {
            std::net::SocketAddr::V4(v4) => Some(*v4.ip()),
            std::net::SocketAddr::V6(_) => None,
        })
}

/// Echtes LAN-CIDR aus `lanHost`/aufgelöster IPv4 und Host-Interface-Prefix.
/// `LocalSubnet` ist interface-relativ (WSL2/Hyper-V) und wird bewusst nicht
/// verwendet.
pub fn lan_cidr(config: &ServerConfig) -> Result<String, String> {
    let host = config
        .effective_lan_host()
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .ok_or("LAN-CIDR: lanHost fehlt.")?;
    let ip = resolve_ipv4(host)
        .ok_or_else(|| format!("LAN-CIDR: {host} konnte nicht zu IPv4 aufgelöst werden."))?;
    let interfaces = host_interfaces();
    cidr_for_target(ip, &interfaces).ok_or_else(|| {
        format!(
            "LAN-CIDR: keine lokale Schnittstelle enthält {ip}. lanHost auf die lokale \
             LAN-IPv4 setzen (WSL/Hyper-V-Subnetze sind kein LAN)."
        )
    })
}

/// LAN-CIDR für die zusätzliche Medienfreigabe im Tailscale-Modus.
///
/// Bevorzugt `effective_lan_host()` (falls gesetzt und auflösbar), sonst die
/// erkannte private LAN-IPv4 (`detect_lan_ipv4`) mit dem Prefix ihrer
/// Host-Schnittstelle. Virtuelle Adapter (WSL/Hyper-V/VirtualBox/VMware) werden
/// über den Namen aussortiert; echte private LAN-Schnittstellen gewinnen nach
/// Priorität (192.168/16 vor 10/8 vor 172.16/12). Ohne LAN-CIDR werden keine
/// LAN-Regeln angelegt.
fn tailscale_lan_cidr(config: &ServerConfig) -> Option<String> {
    let all = host_interfaces();
    let real = real_lan_interfaces();
    if let Some(host) = config
        .effective_lan_host()
        .map(str::trim)
        .filter(|host| !host.is_empty())
    {
        if let Some(ip) = resolve_ipv4(host) {
            if let Some(cidr) = cidr_for_target(ip, &real).or_else(|| cidr_for_target(ip, &all)) {
                return Some(cidr);
            }
        }
    }
    let ip = crate::livekit_config::detect_lan_ipv4()?;
    let ip: Ipv4Addr = ip.parse().ok()?;
    if !ip.is_private() {
        return None;
    }
    private_lan_cidr(&real)
        .or_else(|| private_lan_cidr(&all))
        .or_else(|| cidr_for_target(ip, &all))
}

/// Echte (nicht virtuelle) IPv4-Interfaces; WSL/Hyper-V/VirtualBox/VMware
/// werden über den Adapternamen aussortiert.
fn real_lan_interfaces() -> Vec<Ipv4Network> {
    let Ok(interfaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    interfaces
        .into_iter()
        .filter(|interface| !is_virtual_interface(&interface.name))
        .filter_map(|interface| match interface.addr {
            if_addrs::IfAddr::V4(address) => {
                prefix_len(address.netmask).map(|prefix| Ipv4Network {
                    ip: address.ip,
                    prefix,
                })
            }
            if_addrs::IfAddr::V6(_) => None,
        })
        .collect()
}

fn is_virtual_interface(name: &str) -> bool {
    let name = name.to_lowercase();
    [
        "vethernet",
        "wsl",
        "hyper-v",
        "virtualbox",
        "vmware",
        "virtual",
        "loopback",
        "bluetooth",
    ]
    .iter()
    .any(|marker| name.contains(marker))
}

/// Echte LAN-IPv4 des Hosts (ohne virtuelle Adapter), ausgewählt wie
/// `private_lan_cidr`: 192.168/16 vor 10/8 vor 172.16/12. Liefert die Adresse
/// als String; `None`, wenn keine private IPv4 gefunden wird.
///
/// Anders als [`crate::livekit_config::detect_lan_ipv4`] ignoriert diese
/// Funktion virtuelle Adapter (WSL/Hyper-V), die etwa auf diesem Host als
/// Default-Switch-Adresse auftauchen.
pub fn real_lan_ipv4() -> Option<String> {
    preferred_private_lan(&real_lan_interfaces()).map(|interface| interface.ip.to_string())
}

/// Privates LAN-Interface mit Priorität: 192.168/16, dann 10/8, dann 172.16/12.
fn private_lan_cidr(interfaces: &[Ipv4Network]) -> Option<String> {
    let interface = preferred_private_lan(interfaces)?;
    network_cidr(interface.ip, interface.prefix)
}

/// Gemeinsame Auswahl für IPv4 und CIDR: private, nicht-loopback/nicht-link-local
/// Adresse, 192.168/16 vor 10/8 vor 172.16/12. Gibt es nur 172.16/12-Kandidaten,
/// wird die erste davon gewählt (kein Ausschluss, nur niedrigste Priorität).
fn preferred_private_lan(interfaces: &[Ipv4Network]) -> Option<&Ipv4Network> {
    let mut best: Option<(u8, &Ipv4Network)> = None;
    for interface in interfaces {
        let ip = interface.ip;
        if ip.is_loopback() || ip.is_link_local() || !ip.is_private() {
            continue;
        }
        let octets = ip.octets();
        let rank = if octets[0] == 192 && octets[1] == 168 {
            0
        } else if octets[0] == 10 {
            1
        } else {
            // 172.16/12: oft WSL/Hyper-V, daher zuletzt.
            2
        };
        if best.map(|(current, _)| rank < current).unwrap_or(true) {
            best = Some((rank, interface));
        }
    }
    best.map(|(_, interface)| interface)
}

fn native_rules(config: &ServerConfig, lan_cidr: Option<String>) -> Result<Vec<RuleSpec>, String> {
    use crate::model::NativeNetwork;
    let ports = config.effective_ports();
    Ok(match config.native.network {
        NativeNetwork::Local => vec![
            RuleSpec {
                name: NATIVE_BLOCK_RULE,
                protocol: "TCP",
                ports: "17881".into(),
                action: "block",
                remote_ip: None,
            },
            RuleSpec {
                name: NATIVE_UDP_RULE,
                protocol: "UDP",
                ports: "51000-51100".into(),
                action: "allow",
                remote_ip: Some("127.0.0.1".into()),
            },
        ],
        NativeNetwork::Lan | NativeNetwork::Tailscale | NativeNetwork::Public => {
            let remote = match config.native.network {
                // Echtes LAN-CIDR statt LocalSubnet (WSL2/Hyper-V zählen sonst mit).
                NativeNetwork::Lan => lan_cidr
                    .clone()
                    .ok_or("LAN-CIDR konnte nicht ermittelt werden.")?
                    .to_string(),
                NativeNetwork::Tailscale => "100.64.0.0/10".to_string(),
                _ => "Any".to_string(),
            };
            let mut rules = vec![
                RuleSpec {
                    name: NATIVE_HTTP_RULE,
                    protocol: "TCP",
                    ports: ports.http.to_string(),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                },
                RuleSpec {
                    name: NATIVE_HTTPS_RULE,
                    protocol: "TCP",
                    ports: ports.https.to_string(),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                },
                // HTTP/3: Caddy lauscht auf UDP/8443; gleicher Remote-Scope
                // wie die TCP-HTTPS-Regel.
                RuleSpec {
                    name: NATIVE_HTTPS_UDP_RULE,
                    protocol: "UDP",
                    ports: ports.https.to_string(),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                },
                RuleSpec {
                    name: NATIVE_RTC_TCP_RULE,
                    protocol: "TCP",
                    ports: "17881".into(),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                },
                RuleSpec {
                    name: NATIVE_UDP_RULE,
                    protocol: "UDP",
                    ports: "51000-51100".into(),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                },
            ];
            // Eingebettetes LiveKit-TURN nur im Tailnet: Android-Chrome liefert
            // keinen Tailnet-ICE-Kandidaten und relayt dann über TURN/UDP bzw.
            // TURN/TLS. Die Namen sind bewusst eigene (nicht `Nexus TURN`).
            if config.native.network == NativeNetwork::Tailscale {
                rules.push(RuleSpec {
                    name: NATIVE_TURN_RULE,
                    protocol: "UDP",
                    ports: crate::native::LIVEKIT_TURN_UDP_PORT.to_string(),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                });
                rules.push(RuleSpec {
                    name: NATIVE_TURN_RELAY_RULE,
                    protocol: "UDP",
                    ports: format!(
                        "{}-{}",
                        crate::native::LIVEKIT_TURN_RELAY_START,
                        crate::native::LIVEKIT_TURN_RELAY_END
                    ),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                });
                rules.push(RuleSpec {
                    name: NATIVE_TURN_TLS_RULE,
                    protocol: "TCP",
                    ports: crate::native::LIVEKIT_TURN_TLS_PORT.to_string(),
                    action: "allow",
                    remote_ip: Some(remote.clone()),
                });
                // Zusätzlich Medien aus dem LAN (Handy im WLAN), scoped auf das
                // echte LAN-CIDR. Ohne LAN-CIDR bleibt es beim Tailnet-Scope.
                if let Some(cidr) = lan_cidr {
                    rules.push(RuleSpec {
                        name: NATIVE_RTC_TCP_LAN_RULE,
                        protocol: "TCP",
                        ports: "17881".into(),
                        action: "allow",
                        remote_ip: Some(cidr.clone()),
                    });
                    rules.push(RuleSpec {
                        name: NATIVE_UDP_LAN_RULE,
                        protocol: "UDP",
                        ports: "51000-51100".into(),
                        action: "allow",
                        remote_ip: Some(cidr),
                    });
                }
            }
            rules
        }
    })
}

pub fn rules(config: &ServerConfig) -> Result<Vec<RuleSpec>, String> {
    let http = config.ports.http.to_string();
    let https = config.ports.https.to_string();
    match config.mode {
        // Tailscale übernimmt die Erreichbarkeit über das Tailnet (ACLs).
        Mode::Local | Mode::Tailscale => Ok(Vec::new()),
        // Native: Local blockt 17881/TCP und erlaubt UDP nur Loopback; LAN/
        // Tailscale/Public erlauben die Ports nur im jeweiligen Remote-Scope.
        Mode::Native => {
            let cidr = match config.native.network {
                crate::model::NativeNetwork::Lan => Some(lan_cidr(config)?),
                // Tailscale: optionales LAN-CIDR für die zusätzliche
                // Medienfreigabe (Handy im WLAN); ohne LAN keine Regeln.
                crate::model::NativeNetwork::Tailscale => tailscale_lan_cidr(config),
                _ => None,
            };
            native_rules(config, cidr)
        }
        Mode::Lan => Ok(vec![
            RuleSpec {
                name: "Nexus HTTP",
                protocol: "TCP",
                ports: http,
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus HTTPS",
                protocol: "TCP",
                ports: https,
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus RTC TCP",
                protocol: "TCP",
                ports: "7881".into(),
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus RTC Media",
                protocol: "UDP",
                ports: "50000-50100".into(),
                action: "allow",
                remote_ip: None,
            },
        ]),
        Mode::Public => Ok(vec![
            RuleSpec {
                name: "Nexus HTTP",
                protocol: "TCP",
                ports: http,
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus HTTPS",
                protocol: "TCP",
                ports: https,
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus RTC TCP",
                protocol: "TCP",
                ports: "7881".into(),
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus RTC Media",
                protocol: "UDP",
                ports: "50000-50100".into(),
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus TURN",
                protocol: "UDP",
                ports: "3478".into(),
                action: "allow",
                remote_ip: None,
            },
            RuleSpec {
                name: "Nexus TURN Relay",
                protocol: "UDP",
                ports: "50101-50200".into(),
                action: "allow",
                remote_ip: None,
            },
        ]),
    }
}

fn parse_rule_enabled(text: &str) -> bool {
    for line in text.to_lowercase().lines() {
        if line.contains("enabled") || line.contains("aktiviert") {
            if line.contains("no") || line.contains("nein") {
                return false;
            }
            if line.contains("yes") || line.contains("ja") {
                return true;
            }
        }
    }
    // Vorhanden, aber kein eindeutiges Flag → als aktiv behandeln.
    true
}

fn netsh_rule_enabled(name: &str) -> bool {
    let mut command = Command::new("netsh");
    command.args([
        "advfirewall",
        "firewall",
        "show",
        "rule",
        &format!("name={name}"),
    ]);
    let Some(output) = crate::winproc::output_timeout(command, std::time::Duration::from_secs(1))
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    parse_rule_enabled(&text)
}

/// Struktur der netsh-Ausgabe einer Regel (deutsch/englisch tolerant).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NativeBlockRuleView {
    pub name: Option<String>,
    pub program: Option<String>,
    pub enabled: bool,
    pub inbound: bool,
    pub block: bool,
    pub allow: bool,
    pub protocol: String,
    pub local_ports: Vec<String>,
    pub local_port_any: bool,
    pub remote: Vec<String>,
    pub remote_any: bool,
}

fn normalize_key(key: &str) -> String {
    key.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Liest `netsh advfirewall firewall show rule … verbose` in Regel-Blöcke.
pub fn parse_rule_views(text: &str) -> Vec<NativeBlockRuleView> {
    let mut views = Vec::new();
    let mut current = NativeBlockRuleView::default();
    let mut has_rule = false;
    for line in text.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = normalize_key(key);
        let value = value.trim();
        let lower = value.to_lowercase();
        if matches!(key.as_str(), "rulename" | "regelname") {
            if has_rule {
                views.push(std::mem::take(&mut current));
            }
            current.name = Some(value.to_string());
            has_rule = true;
            continue;
        }
        match key.as_str() {
            "program" | "programm" => current.program = Some(value.to_string()),
            "enabled" | "aktiviert" => {
                current.enabled = matches!(lower.as_str(), "yes" | "ja" | "true")
            }
            "direction" | "richtung" => {
                current.inbound = matches!(lower.as_str(), "in" | "inbound" | "eingehend")
            }
            "action" | "aktion" => {
                current.block = matches!(lower.as_str(), "block" | "blockieren");
                current.allow = matches!(lower.as_str(), "allow" | "zulassen");
            }
            "protocol" | "protokoll" => current.protocol = value.to_string(),
            "localport" | "lokalerport" => {
                if matches!(lower.as_str(), "any" | "beliebig" | "*") {
                    current.local_port_any = true;
                } else {
                    current.local_ports = value
                        .split(',')
                        .map(|port| port.trim().to_string())
                        .filter(|port| !port.is_empty())
                        .collect();
                }
            }
            "remoteip" => {
                current.remote_any = matches!(lower.as_str(), "any" | "beliebig" | "*");
                current.remote = value
                    .split(',')
                    .map(|address| address.trim().to_lowercase())
                    .filter(|address| !address.is_empty())
                    .collect();
            }
            _ => {}
        }
    }
    if has_rule {
        views.push(current);
    }
    views
}

/// Erste Regel aus `text` (Kompatibilität für Block-Checks/Tests).
pub fn parse_rule_view(text: &str) -> NativeBlockRuleView {
    parse_rule_views(text)
        .into_iter()
        .next()
        .unwrap_or_default()
}

fn protocol_matches(expected: &str, actual: &str) -> bool {
    actual.eq_ignore_ascii_case(expected)
        || (expected.eq_ignore_ascii_case("TCP") && actual == "6")
        || (expected.eq_ignore_ascii_case("UDP") && actual == "17")
}

fn remote_matches(expected: Option<&str>, view: &NativeBlockRuleView) -> bool {
    let Some(expected) = expected else {
        // Block-Regel: alle Remotes.
        return view
            .remote
            .iter()
            .any(|address| matches!(address.as_str(), "any" | "beliebig" | "*"));
    };
    if expected.eq_ignore_ascii_case("Any") {
        return view
            .remote
            .iter()
            .any(|address| matches!(address.as_str(), "any" | "beliebig" | "*"));
    }
    let expected = expected.to_lowercase();
    view.remote.iter().any(|address| {
        *address == expected
            || address
                .strip_suffix("/32")
                .map(|address| address == expected)
                .unwrap_or(false)
            || (expected == "localsubnet" && address == "localsubnet")
    })
}

/// Prüft eine erwartete Regel vollständig (Name, Enabled, Richtung, Aktion,
/// Protokoll, Port, RemoteIP-Scope).
pub fn rule_matches(spec: &RuleSpec, view: &NativeBlockRuleView) -> bool {
    view.name
        .as_deref()
        .map(|name| name.eq_ignore_ascii_case(spec.name))
        .unwrap_or(false)
        && view.enabled
        && view.inbound
        && ((spec.action == "block" && view.block) || (spec.action == "allow" && view.allow))
        && protocol_matches(spec.protocol, &view.protocol)
        && view.local_ports.iter().any(|port| port == &spec.ports)
        && remote_matches(spec.remote_ip.as_deref(), view)
}

/// Prüft die Block-Regel auf Name/Enabled/Richtung/Aktion/Protokoll/Port/
/// RemoteIP – nicht nur auf Existenz.
pub fn block_rule_matches(view: &NativeBlockRuleView) -> bool {
    let spec = RuleSpec {
        name: NATIVE_BLOCK_RULE,
        protocol: "TCP",
        ports: "17881".into(),
        action: "block",
        remote_ip: None,
    };
    rule_matches(&spec, view)
}

pub fn parse_block_rule(text: &str) -> bool {
    block_rule_matches(&parse_rule_view(text))
}

fn query_all_rule_views() -> Vec<NativeBlockRuleView> {
    let mut command = Command::new("netsh");
    command.args([
        "advfirewall",
        "firewall",
        "show",
        "rule",
        "name=all",
        "dir=in",
        "verbose",
    ]);
    let path =
        std::env::temp_dir().join(format!("nexus-firewall-rules-{}.txt", std::process::id()));
    let status =
        crate::winproc::status_to_file_timeout(command, &path, std::time::Duration::from_secs(3));
    let text = fs::read_to_string(&path).unwrap_or_default();
    let _ = fs::remove_file(&path);
    if !status.map(|status| status.success()).unwrap_or(false) {
        return Vec::new();
    }
    parse_rule_views(&text)
}

fn rule_active_in(spec: &RuleSpec, views: &[NativeBlockRuleView]) -> bool {
    views.iter().any(|view| rule_matches(spec, view))
}

fn normalize_program_path(path: &str) -> String {
    path.trim()
        .trim_matches('"')
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// Programm-Allow-Regel mit `RemoteAddress=Any` und `LocalPort=Any` für
/// caddy.exe/livekit-server.exe unter `<dataDir>/native/bin`.
pub fn is_broad_program_rule(view: &NativeBlockRuleView, data_dir: &Path) -> bool {
    // Protokoll=Any-Programmregeln haben oft gar keine LocalPort-Zeile (= Any).
    let local_port_any = view.local_port_any || view.local_ports.is_empty();
    if !(view.enabled && view.inbound && view.allow && view.remote_any && local_port_any) {
        return false;
    }
    let Some(program) = view.program.as_deref() else {
        return false;
    };
    let normalized = normalize_program_path(program);
    let root = normalize_program_path(&data_dir.join("native").join("bin").to_string_lossy());
    if !(normalized == root || normalized.starts_with(&format!("{root}\\"))) {
        return false;
    }
    let file = normalized.rsplit('\\').next().unwrap_or_default();
    matches!(file, "caddy.exe" | "livekit-server.exe")
}

pub fn broad_program_rules_in(
    views: &[NativeBlockRuleView],
    data_dir: &Path,
) -> Vec<NativeBlockRuleView> {
    views
        .iter()
        .filter(|view| is_broad_program_rule(view, data_dir))
        .cloned()
        .collect()
}

pub fn broad_program_rules(data_dir: &Path) -> Vec<NativeBlockRuleView> {
    broad_program_rules_in(&query_all_rule_views(), data_dir)
}

fn program_rule_names(rules: &[NativeBlockRuleView]) -> Vec<String> {
    let mut names: Vec<String> = rules
        .iter()
        .filter_map(|rule| {
            rule.name
                .clone()
                .or_else(|| rule.program.clone())
                .filter(|name| !name.trim().is_empty())
        })
        .collect();
    names.sort();
    names.dedup();
    names
}

#[cfg(test)]
fn block_rule_active() -> bool {
    let spec = RuleSpec {
        name: NATIVE_BLOCK_RULE,
        protocol: "TCP",
        ports: "17881".into(),
        action: "block",
        remote_ip: None,
    };
    rule_active_in(&spec, &query_all_rule_views())
}

fn rules_active_with(specs: &[RuleSpec], views: &[NativeBlockRuleView], data_dir: &Path) -> bool {
    !specs.is_empty()
        && specs.iter().all(|spec| rule_active_in(spec, views))
        && broad_program_rules_in(views, data_dir).is_empty()
}

/// `firewallActive` für das aktive Native-Netz: alle erwarteten Regeln müssen
/// mit Name/Scope/Port/Aktion vorhanden sein **und** keine breite
/// Programm-Allow-Regel für caddy/livekit existieren.
pub fn native_active(config: &ServerConfig) -> bool {
    if config.mode != Mode::Native {
        return false;
    }
    let Ok(specs) = rules(config) else {
        return false;
    };
    let data_dir = crate::ops::data_dir(config);
    rules_active_with(&specs, &query_all_rule_views(), &data_dir)
}

pub fn status(config: &ServerConfig) -> FirewallStatus {
    let native = config.mode == Mode::Native;
    let data_dir = crate::ops::data_dir(config);
    let mut warnings = Vec::new();
    let specs = match rules(config) {
        Ok(specs) => specs,
        Err(error) => {
            warnings.push(error);
            Vec::new()
        }
    };
    let views = if native {
        query_all_rule_views()
    } else {
        Vec::new()
    };
    let broad = if native {
        broad_program_rules_in(&views, &data_dir)
    } else {
        Vec::new()
    };
    if !broad.is_empty() {
        warnings.push(format!(
            "Breite Programm-Allow-Regeln aktiv (RemoteIP/LocalPort = Any): {} — mit \
             „Firewall anwenden“ entfernen.",
            program_rule_names(&broad).join(", ")
        ));
    }
    let rules = specs
        .iter()
        .map(|spec| FirewallRule {
            name: spec.name.to_string(),
            enabled: if native {
                rule_active_in(spec, &views)
            } else {
                netsh_rule_enabled(spec.name)
            },
        })
        .collect::<Vec<_>>();
    let active = if native {
        rules_active_with(&specs, &views, &data_dir)
    } else {
        !rules.is_empty() && rules.iter().all(|rule| rule.enabled)
    };
    FirewallStatus {
        supported: cfg!(windows),
        rules,
        active,
        warnings,
    }
}

fn build_apply_script(specs: &[RuleSpec], removed_program_rules: &[String]) -> String {
    let mut script = "$ErrorActionPreference = \"SilentlyContinue\"\n".to_string();
    for name in ALL_RULE_NAMES {
        script.push_str(&format!(
            "netsh advfirewall firewall delete rule name=\"{name}\" *> $null\n"
        ));
    }
    for name in removed_program_rules {
        if ALL_RULE_NAMES.contains(&name.as_str()) {
            continue;
        }
        let safe = name.replace('"', "'");
        script.push_str(&format!(
            "netsh advfirewall firewall delete rule name=\"{safe}\" *> $null\n"
        ));
    }
    script.push_str("$ErrorActionPreference = \"Stop\"\ntry {\n");
    for spec in specs {
        let remote = match (spec.action, spec.remote_ip.as_deref()) {
            ("block", _) => " remoteip=any".to_string(),
            (_, Some(ip)) if ip.eq_ignore_ascii_case("any") => " remoteip=any".to_string(),
            (_, Some(ip)) => format!(" remoteip={ip}"),
            _ => String::new(),
        };
        script.push_str(&format!(
            "  netsh advfirewall firewall add rule name=\"{}\" dir=in action={} protocol={} localport={} profile=any{}\n",
            spec.name, spec.action, spec.protocol, spec.ports, remote
        ));
    }
    script.push_str(
        "  exit 0\n} catch {\n  $_ | Out-String | Add-Content -Path \"__LOG__\"\n  exit 1\n}\n",
    );
    script
}

pub fn apply(config: &ServerConfig) -> Result<FirewallApplyResult, String> {
    let specs = rules(config)?;
    let data_dir = crate::ops::data_dir(config);
    let broad = broad_program_rules(&data_dir);
    let removed = program_rule_names(&broad);
    let script = build_apply_script(&specs, &removed);
    crate::elevation::run_elevated_script("nexus-manager-firewall-add", &script)?;
    Ok(FirewallApplyResult {
        removed_program_rules: removed.clone(),
        warnings: if removed.is_empty() {
            Vec::new()
        } else {
            vec![format!(
                "Breite Programm-Allow-Regeln entfernt: {}",
                removed.join(", ")
            )]
        },
    })
}

pub fn apply_script(config: &ServerConfig) -> Result<String, String> {
    let specs = rules(config)?;
    let data_dir = crate::ops::data_dir(config);
    let removed = program_rule_names(&broad_program_rules(&data_dir));
    Ok(build_apply_script(&specs, &removed))
}

pub fn remove(_config: &ServerConfig) -> Result<(), String> {
    let mut script = "$ErrorActionPreference = \"SilentlyContinue\"\n".to_string();
    for name in ALL_RULE_NAMES {
        script.push_str(&format!(
            "netsh advfirewall firewall delete rule name=\"{name}\" *> $null\n"
        ));
    }
    script.push_str("exit 0\n");
    crate::elevation::run_elevated_script("nexus-manager-firewall-remove", &script)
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
    fn local_has_no_rules() {
        assert!(rules(&config(Mode::Local)).unwrap().is_empty());
    }

    #[test]
    fn tailscale_has_no_public_rules() {
        let rules = rules(&config(Mode::Tailscale)).unwrap();
        assert!(
            rules.is_empty(),
            "Tailscale darf keine offenen Regeln setzen"
        );
    }

    #[test]
    fn native_rules_block_lan_tcp_and_allow_loopback_udp() {
        let rules = rules(&config(Mode::Native)).unwrap();
        assert_eq!(rules.len(), 2);
        for rule in &rules {
            assert!(ALL_RULE_NAMES.contains(&rule.name));
        }
        let tcp = rules
            .iter()
            .find(|rule| rule.name == NATIVE_BLOCK_RULE)
            .expect("Block-Regel fehlt");
        assert_eq!(tcp.action, "block");
        assert_eq!(tcp.protocol, "TCP");
        assert_eq!(tcp.ports, "17881");
        assert_eq!(tcp.remote_ip, None);
        // Keine Allow-Regel für 17881/TCP mehr.
        assert!(!rules
            .iter()
            .any(|rule| rule.protocol == "TCP" && rule.action == "allow"));

        let udp = rules
            .iter()
            .find(|rule| rule.name == NATIVE_UDP_RULE)
            .expect("UDP-Regel fehlt");
        assert_eq!(udp.action, "allow");
        assert_eq!(udp.protocol, "UDP");
        assert_eq!(udp.ports, "51000-51100");
        assert_eq!(udp.remote_ip.as_deref(), Some("127.0.0.1"));

        // Local nutzt HTTP 18080, kein HTTPS → keine UDP-HTTPS-Regel.
        assert!(
            !rules.iter().any(|rule| rule.name == NATIVE_HTTPS_UDP_RULE),
            "Local darf keine HTTPS/UDP-Regel haben"
        );
    }

    #[test]
    fn native_apply_script_blocks_17881_for_all_remotes() {
        let specs = rules(&config(Mode::Native)).unwrap();
        let script = build_apply_script(&specs, &[]);
        assert!(
            script.contains(
                "name=\"Nexus Native RTC TCP Block\" dir=in action=block protocol=TCP localport=17881 profile=any remoteip=any"
            ),
            "Block-Regel fehlt: {script}"
        );
        assert!(script.contains(
            "name=\"Nexus Native RTC UDP\" dir=in action=allow protocol=UDP localport=51000-51100 profile=any remoteip=127.0.0.1"
        ));
        // Alte Allow-Regel darf nie wieder angelegt werden.
        assert!(!script.contains("name=\"Nexus Native RTC TCP\" dir=in action=allow"));
        // Keine Program-Allow-Regeln (livekit.exe) – Allow nur Loopback.
        assert!(!script.contains("program="));
        // Löscht die Altregel vor dem Anlegen.
        assert!(script.contains("delete rule name=\"Nexus Native RTC TCP\" *> $null"));
    }

    const BLOCK_RULE_EN: &str =
        "Rule Name:                            Nexus Native RTC TCP Block\n\
----------------------------------------------------------------------\n\
Enabled:                              Yes\n\
Direction:                            In\n\
Profiles:                             Any\n\
LocalIP:                              Any\n\
RemoteIP:                             Any\n\
Protocol:                             TCP\n\
LocalPort:                            17881\n\
RemotePort:                           Any\n\
Action:                               Block\n";

    const BLOCK_RULE_DE: &str =
        "Regelname:                            Nexus Native RTC TCP Block\n\
----------------------------------------------------------------------\n\
Aktiviert:                            Ja\n\
Richtung:                             Eingehend\n\
Profile:                              Beliebig\n\
Lokales IP:                           Beliebig\n\
Remote-IP:                            Beliebig\n\
Protokoll:                            TCP\n\
Lokaler Port:                         17881\n\
Remoteport:                           Beliebig\n\
Aktion:                               Blockieren\n";

    #[test]
    fn block_rule_check_requires_all_properties() {
        assert!(parse_block_rule(BLOCK_RULE_EN));
        assert!(parse_block_rule(BLOCK_RULE_DE));
        assert!(parse_block_rule(&BLOCK_RULE_EN.replace(
            "RemoteIP:                             Any",
            "RemoteIP:                             Any,LocalSubnet"
        )));
        // Keine Regel / fremder Name.
        assert!(!parse_block_rule("No rules match the specified criteria."));
        assert!(!parse_block_rule(""));
        assert!(!parse_block_rule(
            &BLOCK_RULE_EN.replace("Nexus Native RTC TCP Block", "Other Rule")
        ));
        // Deaktiviert.
        assert!(!parse_block_rule(&BLOCK_RULE_EN.replace(
            "Enabled:                              Yes",
            "Enabled:                              No"
        )));
        // Falsche Richtung / Aktion.
        assert!(!parse_block_rule(&BLOCK_RULE_EN.replace(
            "Direction:                            In",
            "Direction:                            Out"
        )));
        assert!(!parse_block_rule(&BLOCK_RULE_EN.replace(
            "Action:                               Block",
            "Action:                               Allow"
        )));
        // Falsches Protokoll / Port / RemoteIP.
        assert!(!parse_block_rule(&BLOCK_RULE_EN.replace(
            "Protocol:                             TCP",
            "Protocol:                             UDP"
        )));
        assert!(!parse_block_rule(&BLOCK_RULE_EN.replace(
            "LocalPort:                            17881",
            "LocalPort:                            17880"
        )));
        assert!(!parse_block_rule(&BLOCK_RULE_EN.replace(
            "RemoteIP:                             Any",
            "RemoteIP:                             127.0.0.1"
        )));
    }

    #[test]
    fn local_apply_script_opens_no_rule() {
        let specs = rules(&config(Mode::Local)).unwrap();
        let script = build_apply_script(&specs, &[]);
        assert!(!script.contains("firewall add rule"));
    }

    #[test]
    fn parses_english_and_german_rule_state() {
        assert!(parse_rule_enabled("Enabled: Yes\nDirection: In"));
        assert!(!parse_rule_enabled("Enabled: No\nDirection: In"));
        assert!(parse_rule_enabled("Aktiviert: Ja\nRichtung: Eingehend"));
        assert!(!parse_rule_enabled("Aktiviert: Nein\nRichtung: Eingehend"));
        // Vorhanden ohne klares Flag: als aktiv werten (bisheriges Verhalten).
        assert!(parse_rule_enabled("Rule Name: Nexus Native RTC TCP"));
    }

    #[test]
    fn native_rule_names_are_covered_by_all_names() {
        for name in [
            NATIVE_BLOCK_RULE,
            NATIVE_HTTP_RULE,
            NATIVE_HTTPS_RULE,
            NATIVE_HTTPS_UDP_RULE,
            NATIVE_RTC_TCP_RULE,
            NATIVE_UDP_RULE,
            NATIVE_RTC_TCP_LAN_RULE,
            NATIVE_UDP_LAN_RULE,
            NATIVE_TURN_RULE,
            NATIVE_TURN_RELAY_RULE,
            NATIVE_TURN_TLS_RULE,
        ] {
            assert!(ALL_RULE_NAMES.contains(&name));
        }
        assert_eq!(remote_ip_for(NATIVE_UDP_RULE), Some("127.0.0.1"));
        assert_eq!(remote_ip_for(NATIVE_HTTPS_UDP_RULE), None);
        assert_eq!(remote_ip_for(NATIVE_BLOCK_RULE), None);
        assert_eq!(remote_ip_for(NATIVE_TURN_RULE), None);
        assert_eq!(remote_ip_for(NATIVE_RTC_TCP_LAN_RULE), None);
        assert_eq!(remote_ip_for(NATIVE_UDP_LAN_RULE), None);
        assert_eq!(action_for(NATIVE_BLOCK_RULE), "block");
        assert_eq!(action_for(NATIVE_UDP_RULE), "allow");
        assert_eq!(action_for(NATIVE_TURN_RULE), "allow");
        assert_eq!(action_for(NATIVE_RTC_TCP_LAN_RULE), "allow");
        assert_eq!(action_for(NATIVE_UDP_LAN_RULE), "allow");
        assert_eq!(action_for(NATIVE_HTTPS_UDP_RULE), "allow");
    }

    fn lan_specs(cfg: &ServerConfig) -> Vec<RuleSpec> {
        native_rules(cfg, Some("192.168.1.0/24".into())).unwrap()
    }

    #[test]
    fn native_lan_rules_are_exact_cidr_only() {
        use crate::model::NativeNetwork;
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Lan;
        cfg.native.lan_host = Some("192.168.1.10".into());
        cfg.native.ports = Some(PortConfig {
            http: 8080,
            https: 8443,
        });
        let rules = lan_specs(&cfg);
        let names: Vec<_> = rules.iter().map(|rule| rule.name).collect();
        assert_eq!(names.len(), 5);
        for name in [
            NATIVE_HTTP_RULE,
            NATIVE_HTTPS_RULE,
            NATIVE_HTTPS_UDP_RULE,
            NATIVE_RTC_TCP_RULE,
            NATIVE_UDP_RULE,
        ] {
            assert!(names.contains(&name));
        }
        assert!(!names.contains(&NATIVE_BLOCK_RULE));
        // TURN bleibt Tailscale vorbehalten.
        assert!(!names.iter().any(|name| name.contains("TURN")));
        for rule in &rules {
            assert_eq!(rule.action, "allow");
            assert_eq!(rule.remote_ip.as_deref(), Some("192.168.1.0/24"));
        }
        let script = build_apply_script(&rules, &[]);
        assert!(script.contains(
            "name=\"Nexus Native HTTPS\" dir=in action=allow protocol=TCP localport=8443 profile=any remoteip=192.168.1.0/24"
        ));
        // HTTP/3 über UDP 8443 mit demselben LAN-Scope.
        let https_udp = rules
            .iter()
            .find(|rule| rule.name == NATIVE_HTTPS_UDP_RULE)
            .expect("UDP-HTTPS-Regel fehlt");
        assert_eq!(https_udp.action, "allow");
        assert_eq!(https_udp.protocol, "UDP");
        assert_eq!(https_udp.ports, "8443");
        assert_eq!(https_udp.remote_ip.as_deref(), Some("192.168.1.0/24"));
        assert!(script.contains(
            "name=\"Nexus Native HTTPS UDP\" dir=in action=allow protocol=UDP localport=8443 profile=any remoteip=192.168.1.0/24"
        ));
        assert!(script.contains(
            "name=\"Nexus Native RTC TCP\" dir=in action=allow protocol=TCP localport=17881 profile=any remoteip=192.168.1.0/24"
        ));
        assert!(script.contains(
            "name=\"Nexus Native RTC UDP\" dir=in action=allow protocol=UDP localport=51000-51100 profile=any remoteip=192.168.1.0/24"
        ));
        assert!(!script.contains("remoteip=LocalSubnet"));
        assert!(!script.contains("action=block"));
    }

    #[test]
    fn cidr_derivation_uses_interface_prefix() {
        let interfaces = vec![
            Ipv4Network {
                ip: "192.168.1.10".parse().unwrap(),
                prefix: 24,
            },
            Ipv4Network {
                ip: "172.27.192.1".parse().unwrap(),
                prefix: 20,
            },
        ];
        assert_eq!(
            cidr_for_target("192.168.1.10".parse().unwrap(), &interfaces).as_deref(),
            Some("192.168.1.0/24")
        );
        assert_eq!(
            cidr_for_target("192.168.1.77".parse().unwrap(), &interfaces).as_deref(),
            Some("192.168.1.0/24")
        );
        // WSL/Hyper-V-Subnetz ist kein LAN.
        assert_eq!(
            cidr_for_target("10.0.0.5".parse().unwrap(), &interfaces),
            None
        );
        assert_eq!(prefix_len("255.255.255.0".parse().unwrap()), Some(24));
        assert_eq!(prefix_len("255.255.0.0".parse().unwrap()), Some(16));
        assert_eq!(prefix_len("255.255.255.128".parse().unwrap()), Some(25));
        assert_eq!(prefix_len("255.0.255.0".parse().unwrap()), None);
        assert_eq!(
            network_cidr("192.168.1.10".parse().unwrap(), 24).as_deref(),
            Some("192.168.1.0/24")
        );
        // Hostname-Pfad: Auflösung auf IPv4.
        let localhost = resolve_ipv4("localhost").expect("localhost -> IPv4");
        assert!(localhost.is_loopback());
    }

    #[test]
    fn native_tailscale_rules_are_cgnat_only() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Tailscale;
        cfg.native.ports = Some(PortConfig {
            http: 80,
            https: 8443,
        });
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        // Ohne erkennbares LAN: acht Tailnet-Regeln (inkl. HTTP/3-UDP).
        let rules = native_rules(&cfg, None).unwrap();
        assert_eq!(rules.len(), 8);
        for rule in &rules {
            assert_eq!(rule.remote_ip.as_deref(), Some("100.64.0.0/10"));
        }
        assert!(!rules.iter().any(|rule| rule.action == "block"));
        // HTTP/3: UDP/8443 im Tailnet-Scope.
        let https_udp = rules
            .iter()
            .find(|rule| rule.name == NATIVE_HTTPS_UDP_RULE)
            .expect("UDP-HTTPS-Regel fehlt");
        assert_eq!(https_udp.action, "allow");
        assert_eq!(https_udp.protocol, "UDP");
        assert_eq!(https_udp.ports, "8443");
        assert_eq!(https_udp.remote_ip.as_deref(), Some("100.64.0.0/10"));
        // Die TCP-HTTPS-Regel bleibt unverändert bestehen.
        let https = rules
            .iter()
            .find(|rule| rule.name == NATIVE_HTTPS_RULE)
            .expect("HTTPS-Regel fehlt");
        assert_eq!(https.protocol, "TCP");
        assert_eq!(https.ports, "8443");
        // Eingebettetes TURN für Android-Clients im Tailnet.
        let turn = rules
            .iter()
            .find(|rule| rule.name == NATIVE_TURN_RULE)
            .expect("TURN-Regel fehlt");
        assert_eq!(turn.protocol, "UDP");
        assert_eq!(turn.ports, "3478");
        assert_eq!(turn.action, "allow");
        let relay = rules
            .iter()
            .find(|rule| rule.name == NATIVE_TURN_RELAY_RULE)
            .expect("TURN-Relay-Regel fehlt");
        assert_eq!(relay.protocol, "UDP");
        assert_eq!(relay.ports, "50101-50200");
        let tls = rules
            .iter()
            .find(|rule| rule.name == NATIVE_TURN_TLS_RULE)
            .expect("TURN-TLS-Regel fehlt");
        assert_eq!(tls.protocol, "TCP");
        // LiveKit v1.13.11 hardcodet `turns:<domain>:443` im Join-Response.
        assert_eq!(tls.ports, "443");
        let script = build_apply_script(&rules, &[]);
        assert!(script.contains("remoteip=100.64.0.0/10"));
        assert!(script.contains(
            "name=\"Nexus Native TURN\" dir=in action=allow protocol=UDP localport=3478 profile=any remoteip=100.64.0.0/10"
        ));
        assert!(script.contains(
            "name=\"Nexus Native TURN Relay\" dir=in action=allow protocol=UDP localport=50101-50200 profile=any remoteip=100.64.0.0/10"
        ));
        assert!(script.contains(
            "name=\"Nexus Native TURN TLS\" dir=in action=allow protocol=TCP localport=443 profile=any remoteip=100.64.0.0/10"
        ));
        assert!(script.contains(
            "name=\"Nexus Native HTTPS UDP\" dir=in action=allow protocol=UDP localport=8443 profile=any remoteip=100.64.0.0/10"
        ));
        // Apply löscht die neuen Namen vorher (kein Duplikat).
        assert!(script.contains("delete rule name=\"Nexus Native TURN\" *> $null"));
        assert!(!script.contains("remoteip=any"));
    }

    #[test]
    fn native_tailscale_rules_add_scoped_lan_media() {
        use crate::model::{NativeNetwork, TailscaleConfig};
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Tailscale;
        cfg.native.tailscale = Some(TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.64.0.5".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        let rules = native_rules(&cfg, Some("192.168.1.0/24".into())).unwrap();
        assert_eq!(rules.len(), 10);
        // Die acht Tailnet-Regeln bleiben unverändert.
        let tailnet: Vec<_> = rules
            .iter()
            .filter(|rule| rule.remote_ip.as_deref() == Some("100.64.0.0/10"))
            .collect();
        assert_eq!(tailnet.len(), 8);
        // Zwei zusätzliche LAN-Medienregeln mit echtem LAN-Scope.
        let lan_tcp = rules
            .iter()
            .find(|rule| rule.name == NATIVE_RTC_TCP_LAN_RULE)
            .expect("LAN-TCP-Regel fehlt");
        assert_eq!(lan_tcp.action, "allow");
        assert_eq!(lan_tcp.protocol, "TCP");
        assert_eq!(lan_tcp.ports, "17881");
        assert_eq!(lan_tcp.remote_ip.as_deref(), Some("192.168.1.0/24"));
        let lan_udp = rules
            .iter()
            .find(|rule| rule.name == NATIVE_UDP_LAN_RULE)
            .expect("LAN-UDP-Regel fehlt");
        assert_eq!(lan_udp.action, "allow");
        assert_eq!(lan_udp.protocol, "UDP");
        assert_eq!(lan_udp.ports, "51000-51100");
        assert_eq!(lan_udp.remote_ip.as_deref(), Some("192.168.1.0/24"));
        // Web/API bleiben im Tailnet-Scope (keine LAN-Regel dafür).
        for rule in rules.iter().filter(|rule| {
            rule.name == NATIVE_HTTP_RULE
                || rule.name == NATIVE_HTTPS_RULE
                || rule.name == NATIVE_HTTPS_UDP_RULE
        }) {
            assert_eq!(rule.remote_ip.as_deref(), Some("100.64.0.0/10"));
        }
        let script = build_apply_script(&rules, &[]);
        assert!(script.contains(
            "name=\"Nexus Native RTC TCP LAN\" dir=in action=allow protocol=TCP localport=17881 profile=any remoteip=192.168.1.0/24"
        ));
        assert!(script.contains(
            "name=\"Nexus Native RTC UDP LAN\" dir=in action=allow protocol=UDP localport=51000-51100 profile=any remoteip=192.168.1.0/24"
        ));
        assert!(script.contains("delete rule name=\"Nexus Native RTC TCP LAN\" *> $null"));
        assert!(script.contains("delete rule name=\"Nexus Native RTC UDP LAN\" *> $null"));
    }

    #[test]
    fn private_lan_cidr_prefers_real_lan_over_wsl() {
        let interfaces = vec![
            Ipv4Network {
                ip: "172.27.192.1".parse().unwrap(),
                prefix: 20,
            },
            Ipv4Network {
                ip: "10.1.2.3".parse().unwrap(),
                prefix: 8,
            },
            Ipv4Network {
                ip: "192.168.1.163".parse().unwrap(),
                prefix: 24,
            },
            Ipv4Network {
                ip: "127.0.0.1".parse().unwrap(),
                prefix: 8,
            },
        ];
        assert_eq!(
            private_lan_cidr(&interfaces).as_deref(),
            Some("192.168.1.0/24")
        );
        let only_wsl = vec![
            Ipv4Network {
                ip: "172.27.192.1".parse().unwrap(),
                prefix: 20,
            },
            Ipv4Network {
                ip: "10.0.0.5".parse().unwrap(),
                prefix: 8,
            },
        ];
        assert_eq!(private_lan_cidr(&only_wsl).as_deref(), Some("10.0.0.0/8"));
        assert_eq!(private_lan_cidr(&[]), None);
    }

    #[test]
    fn preferred_private_lan_ipv4_matches_cidr_priority() {
        let interfaces = vec![
            Ipv4Network {
                ip: "172.27.192.1".parse().unwrap(),
                prefix: 20,
            },
            Ipv4Network {
                ip: "192.168.1.10".parse().unwrap(),
                prefix: 24,
            },
            Ipv4Network {
                ip: "10.1.2.3".parse().unwrap(),
                prefix: 8,
            },
            Ipv4Network {
                ip: "127.0.0.1".parse().unwrap(),
                prefix: 8,
            },
            Ipv4Network {
                ip: "169.254.10.10".parse().unwrap(),
                prefix: 16,
            },
        ];
        assert_eq!(
            preferred_private_lan(&interfaces).map(|interface| interface.ip.to_string()),
            Some("192.168.1.10".to_string())
        );
        // Dieselbe Auswahl wie das CIDR, nur ohne Netzanteil.
        assert_eq!(
            private_lan_cidr(&interfaces).as_deref(),
            Some("192.168.1.0/24")
        );

        // Nur 172.16/12-Kandidaten: niedrigste Priorität, aber nicht ausgeschlossen.
        let only_172 = vec![Ipv4Network {
            ip: "172.27.192.1".parse().unwrap(),
            prefix: 20,
        }];
        assert_eq!(
            preferred_private_lan(&only_172).map(|interface| interface.ip.to_string()),
            Some("172.27.192.1".to_string())
        );
        assert_eq!(
            private_lan_cidr(&only_172).as_deref(),
            Some("172.27.192.0/20")
        );

        // Loopback/Link-Local/Non-Private werden nie gewählt.
        let none = vec![
            Ipv4Network {
                ip: "127.0.0.1".parse().unwrap(),
                prefix: 8,
            },
            Ipv4Network {
                ip: "169.254.1.1".parse().unwrap(),
                prefix: 16,
            },
            Ipv4Network {
                ip: "8.8.8.8".parse().unwrap(),
                prefix: 24,
            },
        ];
        assert!(preferred_private_lan(&none).is_none());
        assert_eq!(private_lan_cidr(&none), None);
    }

    #[test]
    fn virtual_adapters_are_not_lan_candidates() {
        assert!(is_virtual_interface("vEthernet (Default Switch)"));
        assert!(is_virtual_interface("vEthernet (WSL (Hyper-V firewall))"));
        assert!(is_virtual_interface("VMware Network Adapter VMnet8"));
        assert!(is_virtual_interface("VirtualBox Host-Only Network"));
        assert!(is_virtual_interface("Loopback Pseudo-Interface 1"));
        assert!(!is_virtual_interface("Ethernet"));
        assert!(!is_virtual_interface("WLAN"));
    }

    #[test]
    fn native_public_rules_are_public_scope() {
        use crate::model::NativeNetwork;
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Public;
        cfg.native.ports = Some(PortConfig {
            http: 80,
            https: 8443,
        });
        cfg.native.domain = Some("chat.example.com".into());
        cfg.native.acme_email = Some("admin@example.com".into());
        let rules = rules(&cfg).unwrap();
        assert_eq!(rules.len(), 5);
        for rule in &rules {
            assert_eq!(rule.remote_ip.as_deref(), Some("Any"));
        }
        let https_udp = rules
            .iter()
            .find(|rule| rule.name == NATIVE_HTTPS_UDP_RULE)
            .expect("UDP-HTTPS-Regel fehlt");
        assert_eq!(https_udp.action, "allow");
        assert_eq!(https_udp.protocol, "UDP");
        assert_eq!(https_udp.ports, "8443");
        assert_eq!(https_udp.remote_ip.as_deref(), Some("Any"));
        let script = build_apply_script(&rules, &[]);
        assert!(script.contains("remoteip=any"));
        assert!(!script.contains("action=block"));
    }

    #[test]
    fn allow_rule_property_check_includes_scope() {
        use crate::model::NativeNetwork;
        let mut cfg = config(Mode::Native);
        cfg.native.network = NativeNetwork::Lan;
        cfg.native.ports = Some(PortConfig {
            http: 8080,
            https: 8443,
        });
        let specs = lan_specs(&cfg);
        let https = specs
            .iter()
            .find(|spec| spec.name == NATIVE_HTTPS_RULE)
            .unwrap();
        let allow_en = "Rule Name:                            Nexus Native HTTPS\n\
            Enabled:                              Yes\n\
            Direction:                            In\n\
            RemoteIP:                             192.168.1.0/24\n\
            Protocol:                             TCP\n\
            LocalPort:                            8443\n\
            Action:                               Allow\n";
        assert!(rule_matches(https, &parse_rule_view(allow_en)));
        let wrong_scope = allow_en.replace("192.168.1.0/24", "Any");
        assert!(!rule_matches(https, &parse_rule_view(&wrong_scope)));
        let wrong_port = allow_en.replace("8443", "443");
        assert!(!rule_matches(https, &parse_rule_view(&wrong_port)));
        let disabled = allow_en.replace("Yes", "No");
        assert!(!rule_matches(https, &parse_rule_view(&disabled)));
    }

    #[test]
    #[ignore = "braucht aktive Native-Firewall-Regeln (UAC) auf dem Host"]
    fn live_native_firewall_rules_are_detected() {
        let cfg = config(Mode::Native);
        assert!(
            crate::firewall::block_rule_active(),
            "17881-Block-Regel fehlt oder ist falsch konfiguriert"
        );
        assert!(
            crate::firewall::native_active(&cfg),
            "native_active() erkennt die aktiven Native-Regeln nicht"
        );
    }

    #[test]
    fn lan_has_app_ports_but_no_turn() {
        let rules = rules(&config(Mode::Lan)).unwrap();
        let names: Vec<_> = rules.iter().map(|rule| rule.name).collect();
        assert!(names.contains(&"Nexus HTTP"));
        assert!(names.contains(&"Nexus HTTPS"));
        assert!(names.contains(&"Nexus RTC Media"));
        assert!(!names.iter().any(|name| name.contains("TURN")));
        assert!(rules.iter().any(|rule| rule.ports == "8088"));
        assert!(rules.iter().any(|rule| rule.ports == "8443"));
    }

    #[test]
    fn public_has_turn_rules() {
        let names: Vec<_> = rules(&config(Mode::Public))
            .unwrap()
            .into_iter()
            .map(|rule| rule.name)
            .collect();
        assert!(names.contains(&"Nexus TURN"));
        assert!(names.contains(&"Nexus TURN Relay"));
    }

    #[test]
    fn mode_switch_removes_all_known_rules() {
        for rule in rules(&config(Mode::Public)).unwrap() {
            assert!(ALL_RULE_NAMES.contains(&rule.name));
        }
        assert!(ALL_RULE_NAMES.contains(&"Nexus TURN"));
        assert!(ALL_RULE_NAMES.contains(&"Nexus TURN Relay"));
        // LAN-Regeln sind eine Teilmenge; Apply löscht zuerst ALL_RULE_NAMES.
        for rule in rules(&config(Mode::Lan)).unwrap() {
            assert!(ALL_RULE_NAMES.contains(&rule.name));
        }
    }

    #[test]
    fn program_rule_parser_flags_broad_allow_rules() {
        let text = "Rule Name:                            caddy.exe\n\
            Enabled:                              Yes\n\
            Direction:                            In\n\
            Program:                              C:\\Nexus\\native\\bin\\caddy\\2.11.9\\caddy.exe\n\
            RemoteIP:                             Any\n\
            Protocol:                             TCP\n\
            LocalPort:                            Any\n\
            Action:                               Allow\n\
            \n\
            Rule Name:                            livekit-server.exe\n\
            Enabled:                              Yes\n\
            Direction:                            In\n\
            Program:                              C:\\Nexus\\native\\bin\\livekit\\1.13.11\\livekit-server.exe\n\
            RemoteIP:                             192.168.1.0/24\n\
            Protocol:                             TCP\n\
            LocalPort:                            17881\n\
            Action:                               Allow\n\
            \n\
            Rule Name:                            Other App\n\
            Enabled:                              Yes\n\
            Direction:                            In\n\
            Program:                              C:\\Other\\caddy.exe\n\
            RemoteIP:                             Any\n\
            Protocol:                             TCP\n\
            LocalPort:                            Any\n\
            Action:                               Allow\n";
        let views = parse_rule_views(text);
        assert_eq!(views.len(), 3);
        let data_dir = Path::new(r"C:\Nexus");
        let broad = broad_program_rules_in(&views, data_dir);
        assert_eq!(broad.len(), 1);
        assert_eq!(broad[0].name.as_deref(), Some("caddy.exe"));
        assert!(is_broad_program_rule(&views[0], data_dir));
        // Scoped Port/Remote ist keine breite Regel.
        assert!(!is_broad_program_rule(&views[1], data_dir));
        // Fremder Programmpfad bleibt unangetastet.
        assert!(!is_broad_program_rule(&views[2], data_dir));
        // Protokoll=Any ohne LocalPort-Zeile bedeutet ebenfalls Any.
        let any_protocol = "Rule Name:                            caddy.exe\n\
            Enabled:                              Yes\n\
            Direction:                            In\n\
            Program:                              C:\\Nexus\\native\\bin\\caddy\\2.11.9\\caddy.exe\n\
            RemoteIP:                             Any\n\
            Protocol:                             Any\n\
            Action:                               Allow\n";
        assert!(is_broad_program_rule(
            &parse_rule_view(any_protocol),
            data_dir
        ));
        assert!(program_rule_names(&broad).contains(&"caddy.exe".to_string()));
    }

    #[test]
    fn program_rule_removal_only_deletes_matching_names() {
        let names = vec!["caddy.exe".to_string(), "livekit-server.exe".to_string()];
        let script = build_apply_script(&[], &names);
        assert!(script.contains("delete rule name=\"caddy.exe\" *> $null"));
        assert!(script.contains("delete rule name=\"livekit-server.exe\" *> $null"));
        assert!(!script.contains("Other App"));
        assert!(!script.contains("firewall add rule"));
    }

    #[test]
    fn active_is_false_with_broad_program_rule() {
        let text = "Rule Name:                            Nexus Native RTC TCP Block\n\
            Enabled:                              Yes\n\
            Direction:                            In\n\
            RemoteIP:                             Any\n\
            Protocol:                             TCP\n\
            LocalPort:                            17881\n\
            Action:                               Block\n\
            \n\
            Rule Name:                            Nexus Native RTC UDP\n\
            Enabled:                              Yes\n\
            Direction:                            In\n\
            RemoteIP:                             127.0.0.1\n\
            Protocol:                             UDP\n\
            LocalPort:                            51000-51100\n\
            Action:                               Allow\n";
        let specs = rules(&config(Mode::Native)).unwrap();
        let data_dir = Path::new(r"C:\Nexus");
        let views = parse_rule_views(text);
        assert!(rules_active_with(&specs, &views, data_dir));
        let broad = format!(
            "{text}\nRule Name:                            caddy.exe\n\
             Enabled:                              Yes\n\
             Direction:                            In\n\
             Program:                              C:\\Nexus\\native\\bin\\caddy\\2.11.9\\caddy.exe\n\
             RemoteIP:                             Any\n\
             Protocol:                             TCP\n\
             LocalPort:                            Any\n\
             Action:                               Allow\n"
        );
        assert!(!rules_active_with(
            &specs,
            &parse_rule_views(&broad),
            data_dir
        ));
    }
}
