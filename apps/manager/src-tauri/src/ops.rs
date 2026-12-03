use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;

use crate::caddy;
use crate::compose;
use crate::config;
use crate::model::{
    CreateAdminResult, EnvProbe, Pairing, ServerConfig, ServiceStatus, WriteConfigResult,
};
use crate::{pairing as pairing_mod, probe as probe_mod, secrets};

/// Kopiert das Bundle nach dataDir (prepareServer).
pub fn prepare(data_dir: &Path, bundle_dir: &Path) -> Result<String, String> {
    crate::bundle::prepare(bundle_dir, data_dir)?;
    Ok(data_dir.to_string_lossy().to_string())
}

pub fn probe(data_dir: &Path) -> EnvProbe {
    probe_mod::probe(data_dir)
}

/// `--insecure` nur für LAN (self-signed) und Tailscale ohne echtes Zertifikat.
pub fn curl_insecure(mode: crate::model::Mode) -> bool {
    matches!(
        mode,
        crate::model::Mode::Lan | crate::model::Mode::Tailscale
    )
}

/// TLS-Prüfung für HTTP-Aufrufe: Tailscale mit gültigem Zertifikat ist strikt.
pub fn insecure(config: &ServerConfig) -> bool {
    if config.mode == crate::model::Mode::Native {
        return match config.native_network() {
            crate::model::NativeNetwork::Lan => true,
            crate::model::NativeNetwork::Tailscale => !crate::tailscale::cert_ready(config),
            _ => false,
        };
    }
    match config.mode {
        crate::model::Mode::Lan => true,
        crate::model::Mode::Tailscale => !crate::tailscale::cert_ready(config),
        _ => false,
    }
}

/// Schreibt manager.json, .env (Secrets ergÃ¤nzt) und die modusabhÃ¤ngige Caddyfile.
pub fn configure(config: &ServerConfig, bundle_dir: &Path) -> Result<WriteConfigResult, String> {
    config::validate(config)?;
    if config.mode == crate::model::Mode::Native {
        let data_dir = PathBuf::from(config.data_dir.trim());
        config::save_manager_config(config)?;
        let _ = secrets::restrict_acl_own_best_effort(&data_dir);
        crate::native::ensure_layout(config, bundle_dir)?;
        return Ok(WriteConfigResult {
            env_path: data_dir
                .join("native/config/native.env")
                .to_string_lossy()
                .to_string(),
            warnings: config::warnings(config),
        });
    }
    if config.mode == crate::model::Mode::Tailscale
        && crate::tailscale::tailnet_ip(config).is_none()
    {
        return Err(
            "Tailscale-IPv4 (100.64.0.0/10) konnte nicht ermittelt werden: \
             tailscale.ip/--tailscale-ip setzen. Nur für Tests/Dev: \
             --allow-non-tailscale-ip."
                .into(),
        );
    }
    let data_dir = PathBuf::from(config.data_dir.trim());
    config::save_manager_config(config)?;
    // Nur das dataDir selbst härten: der Server-Bundle-Baum muss für den
    // Docker-Backend lesbar bleiben (Compose-Dateien), sensible Dateien
    // (.env, manager.json, Backups) werden separat gehärtet.
    let _ = secrets::restrict_acl_own_best_effort(&data_dir);
    // Bind-Mount für Caddy (`/certs`) muss existieren, damit Docker ihn nicht
    // als root anlegt (dataDir ist benutzergehärtet).
    let certs = crate::tailscale::cert_dir(&data_dir);
    std::fs::create_dir_all(&certs).map_err(|error| format!("certs anlegen: {error}"))?;
    if config.mode == crate::model::Mode::Tailscale {
        let _ = secrets::restrict_acl_best_effort(&certs);
    }

    let env_path = data_dir.join(".env");
    let existing = std::fs::read_to_string(&env_path)
        .map(|text| secrets::parse_env(&text))
        .unwrap_or_default();
    let values = secrets::build_env(config, &existing);
    secrets::write_env(&env_path, &values)?;

    let template_path = bundle_dir.join("infra/manager/Caddyfile.template");
    let rendered = match std::fs::read_to_string(&template_path) {
        Ok(template) => caddy::render_with_template(config, &template),
        Err(_) => caddy::render(config),
    };
    let caddyfile = data_dir.join("Caddyfile");
    secrets::write_private_text(&caddyfile, &rendered)?;

    let runtime_compose = crate::compose_override::render(config);
    secrets::write_private_text(
        &data_dir.join("docker-compose.runtime.yml"),
        &runtime_compose,
    )?;

    let livekit_template_path = bundle_dir.join("services/livekit/livekit.prod.yaml");
    let livekit_template = std::fs::read_to_string(&livekit_template_path).unwrap_or_else(|_| {
        include_str!("../../../../services/livekit/livekit.prod.yaml").to_string()
    });
    let livekit_runtime = crate::livekit_config::render(&livekit_template, config)?;
    secrets::write_private_text(&data_dir.join("livekit.yaml"), &livekit_runtime)?;

    Ok(WriteConfigResult {
        env_path: env_path.to_string_lossy().to_string(),
        warnings: config::warnings(config),
    })
}

/// Rendert nur die Caddyfile neu (z. B. nach `tailscaleCert`).
pub fn refresh_caddy(config: &ServerConfig, bundle_dir: &Path) -> Result<(), String> {
    let data_dir = data_dir(config);
    let template_path = bundle_dir.join("infra/manager/Caddyfile.template");
    let rendered = match std::fs::read_to_string(&template_path) {
        Ok(template) => caddy::render_with_template(config, &template),
        Err(_) => caddy::render(config),
    };
    secrets::write_private_text(&data_dir.join("Caddyfile"), &rendered)
}

/// Startet den Stack. Im Native-Modus wird `allow_without_firewall` an das
/// Firewall-Gate durchgereicht (Default `false`); Rückgabe sind Warnungen.
pub fn start(config: &ServerConfig, allow_without_firewall: bool) -> Result<Vec<String>, String> {
    let data_dir = data_dir(config);
    if config.mode == crate::model::Mode::Native {
        let result =
            crate::native::start_with(config, &data_dir, &|_, _, _| {}, allow_without_firewall)?;
        for warning in &result.warnings {
            eprintln!("[warnung] {warning}");
        }
        return Ok(result.warnings);
    }
    if !compose::installed(&data_dir) {
        return Err("Server ist nicht vorbereitet (prepare zuerst).".into());
    }
    if !compose::configured(&data_dir) {
        return Err("Server ist nicht konfiguriert (configure zuerst).".into());
    }
    compose::up(&data_dir)?;
    compose::wait_healthy(&config::base_url(config), insecure(config))?;
    Ok(Vec::new())
}

pub fn stop(config: &ServerConfig) -> Result<(), String> {
    let data_dir = data_dir(config);
    if config.mode == crate::model::Mode::Native {
        return crate::native::stop(config, &data_dir);
    }
    compose::stop(&data_dir)
}

pub fn restart(config: &ServerConfig, allow_without_firewall: bool) -> Result<(), String> {
    let data_dir = data_dir(config);
    if config.mode == crate::model::Mode::Native {
        return crate::native::restart(config, &data_dir, &|_, _, _| {}, allow_without_firewall);
    }
    compose::restart(&data_dir)?;
    compose::wait_healthy(&config::base_url(config), insecure(config))
}

pub fn status(data_dir: &Path) -> Vec<ServiceStatus> {
    if let Ok(config) = config::load_manager_config(data_dir) {
        if config.mode == crate::model::Mode::Native {
            return crate::native::status_services(&config, data_dir);
        }
    }
    compose::statuses(data_dir)
}

pub fn logs(data_dir: &Path, service: &str, lines: u32) -> Result<Vec<String>, String> {
    if let Ok(config) = config::load_manager_config(data_dir) {
        if config.mode == crate::model::Mode::Native {
            return crate::native::logs(&config, service, lines);
        }
    }
    compose::logs(data_dir, service, lines)
}

/// Kopiert die Caddy-Root-CA (LAN/Tailscale ohne Zertifikat, `tls internal`)
/// nach <dataDir>/caddy-root.crt.
pub fn export_ca(config: &ServerConfig) -> Result<String, String> {
    if config.mode == crate::model::Mode::Native {
        let needs_ca = match config.native_network() {
            crate::model::NativeNetwork::Lan => true,
            crate::model::NativeNetwork::Tailscale => !crate::tailscale::cert_ready(config),
            _ => false,
        };
        if !needs_ca {
            return Err(
                "CA-Export ist im Native-Modus nur für LAN oder Tailscale ohne Zertifikat \
                 nötig (local: HTTP, public: ACME)."
                    .into(),
            );
        }
        let data_dir = data_dir(config);
        let source = data_dir.join("native/data/caddy/pki/authorities/local/root.crt");
        if !source.is_file() {
            return Err(
                "Native-CA fehlt — den Stack einmal starten (Caddy erzeugt die interne CA).".into(),
            );
        }
        let target = data_dir.join("caddy-root.crt");
        let _ = std::fs::remove_file(&target);
        std::fs::copy(&source, &target).map_err(|error| format!("CA kopieren: {error}"))?;
        return Ok(target.to_string_lossy().to_string());
    }
    match config.mode {
        crate::model::Mode::Lan => {}
        crate::model::Mode::Tailscale if !crate::tailscale::cert_ready(config) => {}
        _ => {
            return Err(
                "CA-Export ist nur im LAN-Modus oder bei Tailscale ohne Zertifikat nötig \
                 (local: HTTP, public: ACME, Tailscale mit Zertifikat: echtes TLS)."
                    .into(),
            )
        }
    }
    let data_dir = data_dir(config);
    let target = data_dir.join("caddy-root.crt");
    let _ = std::fs::remove_file(&target);
    compose::copy_from(
        &data_dir,
        "caddy",
        "/data/caddy/pki/authorities/local/root.crt",
        &target,
    )?;
    if !target.is_file() {
        return Err("CA-Zertifikat wurde nicht kopiert (lÃ¤uft der Stack?).".into());
    }
    Ok(target.to_string_lossy().to_string())
}

pub fn load_config(data_dir: &Path) -> Result<ServerConfig, String> {
    config::load_manager_config(data_dir)
}

pub fn create_admin(
    config: &ServerConfig,
    handle: &str,
    password: &str,
) -> Result<CreateAdminResult, String> {
    let input = crate::admin::CreateUserInput {
        handle: handle.to_string(),
        password: password.to_string(),
        display_name: None,
        is_admin: Some(true),
    };
    match crate::admin::create_user(config, &input) {
        Ok(_) => Ok(CreateAdminResult {
            ok: true,
            message: "Administrator angelegt.".into(),
        }),
        Err(error) => Ok(CreateAdminResult {
            ok: false,
            message: error,
        }),
    }
}

/// Paarungsdaten + QR-PNG-Datei (fÃ¼r die Headless-CLI).
pub fn pairing_with_file(config: &ServerConfig, qr_path: &Path) -> Result<Pairing, String> {
    let result = pairing_mod::pairing(config)?;
    let encoded = result
        .qr_png_data_url
        .strip_prefix("data:image/png;base64,")
        .ok_or_else(|| "QR-Data-URL hat ein unerwartetes Format.".to_string())?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|error| format!("QR-PNG dekodieren: {error}"))?;
    if let Some(parent) = qr_path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("QR-Ordner: {error}"))?;
    }
    std::fs::write(qr_path, bytes).map_err(|error| format!("QR-PNG schreiben: {error}"))?;
    Ok(result)
}

pub fn data_dir(config: &ServerConfig) -> PathBuf {
    PathBuf::from(config.data_dir.trim())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Mode;

    #[test]
    fn insecure_only_for_lan_and_tailscale_without_cert() {
        assert!(!curl_insecure(Mode::Local));
        assert!(curl_insecure(Mode::Lan));
        assert!(!curl_insecure(Mode::Public));
        assert!(curl_insecure(Mode::Tailscale));
    }

    #[test]
    fn start_and_restart_require_explicit_firewall_permission() {
        // Compile-Time-Vertrag: beide Pfade nehmen das Flag entgegen, statt es
        // intern (wie zuvor) hart auf `true` zu setzen.
        let start: fn(&ServerConfig, bool) -> Result<Vec<String>, String> = start;
        let restart: fn(&ServerConfig, bool) -> Result<(), String> = restart;
        let _ = (start, restart);
    }
}
