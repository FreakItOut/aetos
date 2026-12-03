//! Headless-Setup/Diagnose für das Nexus Server Control Center.
//!
//! Nutzt dieselben Funktionen wie die Tauri-Commands (`ops`, `config`, `compose`).
//! Kein UI, kein Netzwerk-Listener — nur CLI/Compose/HTTP.

use std::path::PathBuf;

use nexus_manager_lib::model::{LivekitConfig, Mode, PortConfig, ServerConfig};
use nexus_manager_lib::{backup, config as app_config, firewall, ops, update};

const HELP: &str = r#"nexus-setup — Headless-Setup für das Nexus Server Control Center

Aufruf:
  nexus-setup [--dir <dataDir>] probe
  nexus-setup [--dir <dataDir>] configure --mode <local|lan|public|tailscale|native> [Optionen]
  nexus-setup [--dir <dataDir>] start
  nexus-setup [--dir <dataDir>] status
  nexus-setup [--dir <dataDir>] admin --handle <handle> --password <passwort>
  nexus-setup [--dir <dataDir>] pairing
  nexus-setup [--dir <dataDir>] stop
  nexus-setup [--dir <dataDir>] backup-create
  nexus-setup [--dir <dataDir>] backup-list
  nexus-setup [--dir <dataDir>] backup-restore --id <YYYYMMDDTHHMMSSZ>
  nexus-setup [--dir <dataDir>] backup-prune [--keep <n>]
  nexus-setup [--dir <dataDir>] update-check
  nexus-setup [--dir <dataDir>] update-apply
  nexus-setup [--dir <dataDir>] update-rollback
  nexus-setup [--dir <dataDir>] firewall status|apply|remove
  nexus-setup [--dir <dataDir>] export-ca
  nexus-setup [--dir <dataDir>] tailscale-status
  nexus-setup [--dir <dataDir>] tailscale-cert
  nexus-setup [--dir <dataDir>] native-prepare
  nexus-setup [--dir <dataDir>] native-start [--allow-without-firewall]
  nexus-setup [--dir <dataDir>] native-status
  nexus-setup [--dir <dataDir>] native-probe
  nexus-setup [--dir <dataDir>] native-stop
  nexus-setup [--dir <dataDir>] --backup
  nexus-setup --help

Configure-Optionen:
  --mode local|lan|public|tailscale|native  Pflicht
  --native-network local|lan|tailscale|public  native: Netz (Default local)
  --http-port <n>           Host-Port HTTP (Default 80; native local: 18080)
  --https-port <n>          Host-Port HTTPS (Default 443)
  --domain <domain>         public: Domain für ACME
  --acme-email <email>      public: ACME-Kontakt
  --lan-host <host>         lan: Hostname/IP
  --tailscale-host <host>   tailscale: MagicDNS-Name oder IP
  --tailscale-ip <ip>       tailscale: Tailnet-IPv4 (Bind-IP, optional)
  --allow-non-tailscale-ip  tailscale: Test-Override für Nicht-CGNAT-IPs (nur Dev)
  --closed                  Registrierung geschlossen (Default offen)
  --no-livekit              LiveKit/Calls deaktivieren
  --allow-without-firewall  native-start ohne aktive Firewall-Regeln (Warnung)

Umgebung:
  NEXUS_BUNDLE_DIR          Server-Bundle (Default: ../server neben src-tauri)

Exit-Codes: 0 = ok, 1 = Laufzeitfehler, 2 = Aufruf-/Argumentfehler.
"#;

#[derive(Default)]
struct Args {
    data_dir: Option<PathBuf>,
    command: Option<String>,
    subcommand: Option<String>,
    mode: Option<String>,
    native_network: Option<String>,
    http_port: Option<u16>,
    https_port: Option<u16>,
    domain: Option<String>,
    acme_email: Option<String>,
    lan_host: Option<String>,
    tailscale_host: Option<String>,
    tailscale_ip: Option<String>,
    allow_non_tailscale_ip: bool,
    handle: Option<String>,
    password: Option<String>,
    id: Option<String>,
    keep: Option<u32>,
    closed: bool,
    no_livekit: bool,
    allow_without_firewall: bool,
    help: bool,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args::default();
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        let mut value = |name: &str| -> Result<String, String> {
            iter.next()
                .ok_or_else(|| format!("{name} braucht einen Wert."))
        };
        match arg.as_str() {
            "--help" | "-h" => args.help = true,
            "--dir" | "--data-dir" => args.data_dir = Some(PathBuf::from(value("--dir")?)),
            "--mode" => args.mode = Some(value("--mode")?),
            "--native-network" | "--network" => {
                args.native_network = Some(value("--native-network")?)
            }
            "--http-port" => {
                args.http_port = Some(
                    value("--http-port")?
                        .parse()
                        .map_err(|_| "--http-port ist keine Zahl.".to_string())?,
                )
            }
            "--https-port" => {
                args.https_port = Some(
                    value("--https-port")?
                        .parse()
                        .map_err(|_| "--https-port ist keine Zahl.".to_string())?,
                )
            }
            "--domain" => args.domain = Some(value("--domain")?),
            "--acme-email" => args.acme_email = Some(value("--acme-email")?),
            "--lan-host" => args.lan_host = Some(value("--lan-host")?),
            "--tailscale-host" => args.tailscale_host = Some(value("--tailscale-host")?),
            "--tailscale-ip" => args.tailscale_ip = Some(value("--tailscale-ip")?),
            "--allow-non-tailscale-ip" => args.allow_non_tailscale_ip = true,
            "--handle" => args.handle = Some(value("--handle")?),
            "--password" => args.password = Some(value("--password")?),
            "--id" => args.id = Some(value("--id")?),
            "--keep" => {
                args.keep = Some(
                    value("--keep")?
                        .parse()
                        .map_err(|_| "--keep ist keine Zahl.".to_string())?,
                )
            }
            "--closed" => args.closed = true,
            "--no-livekit" => args.no_livekit = true,
            "--allow-without-firewall" => args.allow_without_firewall = true,
            other if other.starts_with('-') => return Err(format!("Unbekannte Option: {other}")),
            other => {
                if args.command.is_none() {
                    args.command = Some(other.to_string());
                } else if args.subcommand.is_none() {
                    args.subcommand = Some(other.to_string());
                } else {
                    return Err(format!("Unerwartetes Argument: {other}"));
                }
            }
        }
    }
    Ok(args)
}

fn mode_from(value: &str) -> Result<Mode, String> {
    match value {
        "local" => Ok(Mode::Local),
        "lan" => Ok(Mode::Lan),
        "public" => Ok(Mode::Public),
        "tailscale" => Ok(Mode::Tailscale),
        "native" => Ok(Mode::Native),
        other => Err(format!(
            "Unbekannter Modus: {other} (local|lan|public|tailscale|native)"
        )),
    }
}

fn native_network_from(value: &str) -> Result<nexus_manager_lib::model::NativeNetwork, String> {
    use nexus_manager_lib::model::NativeNetwork;
    match value {
        "local" => Ok(NativeNetwork::Local),
        "lan" => Ok(NativeNetwork::Lan),
        "tailscale" => Ok(NativeNetwork::Tailscale),
        "public" => Ok(NativeNetwork::Public),
        other => Err(format!(
            "Unbekanntes Native-Netz: {other} (local|lan|tailscale|public)"
        )),
    }
}

fn bundle_dir() -> PathBuf {
    std::env::var("NEXUS_BUNDLE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../server"))
}

fn data_dir(args: &Args) -> PathBuf {
    args.data_dir
        .clone()
        .unwrap_or_else(app_config::default_data_dir)
}

fn configure(args: &Args, dir: &PathBuf) -> Result<ServerConfig, String> {
    let mode = mode_from(
        args.mode
            .as_deref()
            .ok_or("configure braucht --mode <local|lan|public>.")?,
    )?;
    let native_network = if mode == Mode::Native {
        native_network_from(args.native_network.as_deref().unwrap_or("local"))?
    } else {
        nexus_manager_lib::model::NativeNetwork::Local
    };
    let native_tailscale = if mode == Mode::Native
        && native_network == nexus_manager_lib::model::NativeNetwork::Tailscale
    {
        Some(nexus_manager_lib::model::TailscaleConfig {
            host: args.tailscale_host.clone(),
            ip: args.tailscale_ip.clone(),
            use_cert: None,
            allow_non_tailscale_ip: args.allow_non_tailscale_ip,
        })
    } else {
        None
    };
    let ports = PortConfig {
        http: args.http_port.unwrap_or(80),
        https: args.https_port.unwrap_or(443),
    };
    let native = nexus_manager_lib::model::NativeConfig {
        network: native_network,
        lan_host: args.lan_host.clone(),
        domain: args.domain.clone(),
        acme_email: args.acme_email.clone(),
        tailscale: native_tailscale,
        ports: if mode == Mode::Native
            && native_network != nexus_manager_lib::model::NativeNetwork::Local
        {
            Some(ports.clone())
        } else {
            None
        },
    };
    let config = ServerConfig {
        mode,
        domain: args.domain.clone(),
        acme_email: args.acme_email.clone(),
        lan_host: args.lan_host.clone(),
        tailscale: if mode == Mode::Tailscale {
            Some(nexus_manager_lib::model::TailscaleConfig {
                host: args.tailscale_host.clone(),
                ip: args.tailscale_ip.clone(),
                use_cert: None,
                allow_non_tailscale_ip: args.allow_non_tailscale_ip,
            })
        } else {
            None
        },
        native,
        ports,
        registration_open: !args.closed,
        livekit: LivekitConfig {
            enabled: !args.no_livekit,
        },
        data_dir: dir.to_string_lossy().to_string(),
    };
    Ok(config)
}

fn run_backup(raw: &[String]) -> Result<i32, String> {
    let mut dir = app_config::default_data_dir();
    let mut index = 0;
    while index < raw.len() {
        if raw[index] == "--dir" || raw[index] == "--data-dir" {
            let value = raw.get(index + 1).ok_or("--dir braucht einen Wert.")?;
            dir = PathBuf::from(value);
            index += 1;
        }
        index += 1;
    }
    let config = ops::load_config(&dir)?;
    let info = backup::run_scheduled(&config)?;
    println!(
        "{}",
        serde_json::to_string_pretty(&info).map_err(|error| error.to_string())?
    );
    Ok(0)
}

fn run() -> Result<i32, String> {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    if raw.iter().any(|arg| arg == "--backup") {
        return run_backup(&raw);
    }
    let args = parse_args()?;
    if args.help {
        print!("{HELP}");
        return Ok(0);
    }
    let dir = data_dir(&args);
    match args.command.as_deref() {
        Some("probe") => {
            println!(
                "{}",
                serde_json::to_string_pretty(&ops::probe(&dir)).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("configure") => {
            let config = configure(&args, &dir)?;
            // Headless-Ablauf: Bundle mitkopieren, damit `start` sofort läuft.
            ops::prepare(&dir, &bundle_dir())?;
            let result = ops::configure(&config, &bundle_dir())?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "ok": true,
                    "dir": dir.to_string_lossy(),
                    "envPath": result.env_path,
                    "mode": match config.mode { Mode::Local => "local", Mode::Lan => "lan", Mode::Public => "public", Mode::Tailscale => "tailscale", Mode::Native => "native" },
                    "baseUrl": app_config::base_url(&config),
                    "warnings": result.warnings,
                }))
                .map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("start") => {
            let config = ops::load_config(&dir)?;
            match ops::start(&config, args.allow_without_firewall) {
                Ok(warnings) => {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "ok": true,
                            "baseUrl": app_config::base_url(&config),
                            "warnings": warnings,
                        }))
                        .map_err(|e| e.to_string())?
                    );
                    Ok(0)
                }
                Err(error) => {
                    let services = ops::status(&dir);
                    eprintln!(
                        "{}",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "ok": false,
                            "error": error,
                            "services": services,
                        }))
                        .unwrap_or_default()
                    );
                    Ok(1)
                }
            }
        }
        Some("status") => {
            let services = ops::status(&dir);
            let one_shot = ["migrate", "storage-init"];
            let long_running: Vec<_> = services
                .iter()
                .filter(|service| !one_shot.contains(&service.name.as_str()))
                .collect();
            let healthy = !long_running.is_empty()
                && long_running.iter().all(|service| {
                    service.state == nexus_manager_lib::model::ServiceState::Running
                        && service.health != nexus_manager_lib::model::ServiceHealth::Unhealthy
                });
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "healthy": healthy,
                    "services": services,
                }))
                .map_err(|e| e.to_string())?
            );
            Ok(if healthy { 0 } else { 1 })
        }
        Some("admin") => {
            let config = ops::load_config(&dir)?;
            let handle = args
                .handle
                .as_deref()
                .ok_or("admin braucht --handle <handle>.")?;
            let password = args
                .password
                .as_deref()
                .ok_or("admin braucht --password <passwort>.")?;
            let result = ops::create_admin(&config, handle, password)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?
            );
            Ok(if result.ok { 0 } else { 1 })
        }
        Some("pairing") => {
            let config = ops::load_config(&dir)?;
            let qr_path = dir.join("pairing.png");
            let result = ops::pairing_with_file(&config, &qr_path)?;
            let metadata = std::fs::metadata(&qr_path).map_err(|e| e.to_string())?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "url": result.url,
                    "deepLink": result.deep_link,
                    "qrPath": qr_path.to_string_lossy(),
                    "qrBytes": metadata.len(),
                }))
                .map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("backup-create") => {
            let config = ops::load_config(&dir)?;
            let info = backup::create(&config)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&info).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("backup-list") => {
            let config = ops::load_config(&dir)?;
            let infos = backup::list(&config);
            println!(
                "{}",
                serde_json::to_string_pretty(&infos).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("backup-restore") => {
            let config = ops::load_config(&dir)?;
            let id = args
                .id
                .as_deref()
                .ok_or("backup-restore braucht --id <id>.")?;
            let warnings = backup::restore(&config, id)?;
            println!(
                "{}",
                serde_json::json!({ "ok": true, "id": id, "warnings": warnings })
            );
            Ok(0)
        }
        Some("backup-prune") => {
            let config = ops::load_config(&dir)?;
            let deleted = backup::prune(&config, args.keep.unwrap_or(7))?;
            println!("{}", serde_json::json!({ "ok": true, "deleted": deleted }));
            Ok(0)
        }
        Some("update-check") => {
            let config = ops::load_config(&dir)?;
            let check = update::check(&config)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&check).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("update-apply") => {
            let config = ops::load_config(&dir)?;
            let result = update::apply(&config, |_step, _message, _percent| {})?;
            println!(
                "{}",
                serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("update-rollback") => {
            let config = ops::load_config(&dir)?;
            let result = update::rollback(&config)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("firewall") => {
            let config = ops::load_config(&dir)?;
            match args.subcommand.as_deref() {
                Some("status") => {
                    let status = firewall::status(&config);
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&status).map_err(|e| e.to_string())?
                    );
                    Ok(0)
                }
                Some("apply") => {
                    let result = firewall::apply(&config)?;
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?
                    );
                    Ok(0)
                }
                Some("remove") => {
                    firewall::remove(&config)?;
                    println!("{}", serde_json::json!({ "ok": true }));
                    Ok(0)
                }
                Some(other) => Err(format!("Unbekannte Firewall-Aktion: {other}")),
                None => Err("firewall braucht status|apply|remove.".into()),
            }
        }
        Some("export-ca") => {
            let config = ops::load_config(&dir)?;
            let path = ops::export_ca(&config)?;
            println!("{}", serde_json::json!({ "ok": true, "path": path }));
            Ok(0)
        }
        Some("tailscale-status") => {
            let status = nexus_manager_lib::tailscale::status();
            println!(
                "{}",
                serde_json::to_string_pretty(&status).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("tailscale-cert") => {
            let config = ops::load_config(&dir)?;
            let result = nexus_manager_lib::tailscale::cert(&config);
            if result.ok {
                // Caddyfile mit `/certs/...` neu rendern (bundle liegt im dataDir).
                let _ = ops::refresh_caddy(&config, &dir);
            }
            println!(
                "{}",
                serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?
            );
            Ok(if result.ok { 0 } else { 1 })
        }
        Some("native-prepare") => {
            let config = ops::load_config(&dir)?;
            if nexus_manager_lib::native::is_running(&config) {
                return Err("Native-Stack läuft; erst native-stop ausführen.".into());
            }
            ops::prepare(&dir, &bundle_dir())?;
            let result = nexus_manager_lib::native::prepare(
                &config,
                &bundle_dir(),
                &|step, message, percent| {
                    eprintln!("[native {step} {percent}%] {message}");
                },
            )?;
            println!(
                "{}",
                serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("native-start") => {
            let config = ops::load_config(&dir)?;
            let result = nexus_manager_lib::native::start_with(
                &config,
                &bundle_dir(),
                &|step, message, percent| {
                    eprintln!("[native {step} {percent}%] {message}");
                },
                args.allow_without_firewall,
            )?;
            for warning in &result.warnings {
                eprintln!("[warnung] {warning}");
            }
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "ok": true,
                    "baseUrl": app_config::base_url(&config),
                    "warnings": result.warnings,
                }))
                .map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("native-status") => {
            let config = ops::load_config(&dir)?;
            let status = nexus_manager_lib::native::status(&config, &bundle_dir());
            println!(
                "{}",
                serde_json::to_string_pretty(&status).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("native-probe") => {
            let config = ops::load_config(&dir)?;
            let probe = nexus_manager_lib::native::probe(&config, &bundle_dir());
            println!(
                "{}",
                serde_json::to_string_pretty(&probe).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some("native-stop") => {
            let config = ops::load_config(&dir)?;
            nexus_manager_lib::native::stop(&config, &bundle_dir())?;
            println!("{}", serde_json::json!({ "ok": true }));
            Ok(0)
        }
        Some("stop") => {
            let config = ops::load_config(&dir)?;
            ops::stop(&config)?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({ "ok": true }))
                    .map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        Some(other) => Err(format!("Unbekannter Befehl: {other}\n\n{HELP}")),
        None => Err(format!("Kein Befehl angegeben.\n\n{HELP}")),
    }
}

fn main() {
    match run() {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(2);
        }
    }
}
