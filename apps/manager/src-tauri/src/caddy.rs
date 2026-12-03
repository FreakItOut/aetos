use crate::model::{Mode, ServerConfig};

const TEMPLATE: &str = include_str!("../../../../infra/manager/Caddyfile.template");

/// Rendert die Manager-Caddyfile für den gewählten Modus.
pub fn render(config: &ServerConfig) -> String {
    render_with_template(config, TEMPLATE)
}

pub fn render_with_template(config: &ServerConfig, template: &str) -> String {
    let host = match config.mode {
        Mode::Local => "localhost".to_string(),
        Mode::Lan => config
            .lan_host
            .clone()
            .unwrap_or_else(|| "localhost".into()),
        Mode::Public => config.domain.clone().unwrap_or_else(|| "localhost".into()),
        Mode::Tailscale => crate::tailscale::host(config).unwrap_or_else(|| "localhost".into()),
        Mode::Native => "127.0.0.1".into(),
    };

    let hsts = "\t\tStrict-Transport-Security \"max-age=63072000; includeSubDomains\"\n";
    let (site, global, tls, hsts, rtc) = match config.mode {
        Mode::Local => ("http://localhost".to_string(), String::new(), "", "", String::new()),
        Mode::Native => (
            "http://127.0.0.1".to_string(),
            String::new(),
            "",
            "",
            String::new(),
        ),
        Mode::Lan => (
            format!("https://{host}"),
            format!("{{\n\tdefault_sni {host}\n}}\n"),
            "\ttls internal\n",
            hsts,
            String::new(),
        ),
        Mode::Tailscale => {
            let tls = if crate::tailscale::cert_ready(config) {
                "\ttls /certs/cert.pem /certs/key.pem\n"
            } else {
                "\ttls internal\n"
            };
            (
                format!("https://{host}"),
                format!("{{\n\tdefault_sni {host}\n}}\n"),
                tls,
                hsts,
                String::new(),
            )
        }
        Mode::Public => (
            host.clone(),
            format!(
                "{{\n\temail {}\n\tdefault_sni {host}\n}}\n",
                config.acme_email.clone().unwrap_or_default()
            ),
            "",
            hsts,
            format!(
                "\nrtc.{host} {{\n\theader {{\n\t\tStrict-Transport-Security \"max-age=63072000; includeSubDomains\"\n\t\tX-Content-Type-Options \"nosniff\"\n\t\t-Server\n\t}}\n\treverse_proxy livekit:7880\n}}\n"
            ),
        ),
    };

    template
        .replace(
            "__MODE__",
            match config.mode {
                Mode::Local => "local",
                Mode::Lan => "lan",
                Mode::Public => "public",
                Mode::Tailscale => "tailscale",
                Mode::Native => "native",
            },
        )
        .replace("__GLOBAL__", &global)
        .replace("__SITE_ADDRESS__", &site)
        .replace("__TLS__", tls)
        .replace("__HSTS__", hsts)
        .replace("__RTC_SITE__", rtc.trim_end())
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
                http: 80,
                https: 443,
            },
            registration_open: false,
            livekit: LivekitConfig { enabled: true },
            data_dir: if cfg!(windows) {
                r"C:\ProgramData\Nexus".into()
            } else {
                "/tmp/nexus".into()
            },
        }
    }

    #[test]
    fn local_uses_http_without_tls_or_hsts() {
        let rendered = render(&config(Mode::Local));
        assert!(rendered.contains("http://localhost {"));
        assert!(!rendered.contains("tls internal"));
        assert!(!rendered.contains("Strict-Transport-Security"));
        assert!(rendered.contains("reverse_proxy api:8080"));
        assert!(rendered.contains("try_files"));
    }

    #[test]
    fn lan_uses_internal_tls_and_hsts() {
        let rendered = render(&config(Mode::Lan));
        assert!(rendered.contains("https://192.168.1.10 {"));
        assert!(!rendered.contains("rtc.192.168.1.10"));
        assert!(rendered.contains("default_sni 192.168.1.10"));
        assert!(rendered.contains("tls internal"));
        assert!(rendered.contains("Strict-Transport-Security"));
        assert!(rendered.contains("handle /rtc*"));
        assert!(rendered.contains("reverse_proxy livekit:7880"));
    }

    #[test]
    fn public_uses_acme_and_rtc_site() {
        let rendered = render(&config(Mode::Public));
        assert!(rendered.contains("chat.example.com {"));
        assert!(rendered.contains("email admin@example.com"));
        assert!(rendered.contains("rtc.chat.example.com"));
        assert!(rendered.contains("reverse_proxy livekit:7880"));
        assert!(!rendered.contains("tls internal"));
    }

    #[test]
    fn tailscale_falls_back_to_internal_tls_without_cert() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-caddy-no-cert-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let mut cfg = config(Mode::Tailscale);
        cfg.data_dir = dir.to_string_lossy().to_string();
        cfg.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.101.102.103".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        let rendered = render(&cfg);
        assert!(rendered.contains("https://server.tailnet.ts.net {"));
        assert!(rendered.contains("# Modus: tailscale"));
        assert!(rendered.contains("default_sni server.tailnet.ts.net"));
        assert!(rendered.contains("tls internal"));
        assert!(!rendered.contains("rtc.server.tailnet.ts.net"));
        assert!(rendered.contains("handle /rtc*"));
        assert!(rendered.contains("reverse_proxy livekit:7880"));
        assert!(rendered.contains("handle /nexus-files/*"));
        assert!(rendered.contains("reverse_proxy seaweedfs:8333"));
        assert!(rendered.contains("Strict-Transport-Security"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn manifest_header_is_rendered_once_in_all_modes() {
        let expected = "header /manifest.webmanifest Content-Type \"application/manifest+json\"";
        for mode in [Mode::Local, Mode::Lan, Mode::Public, Mode::Native] {
            let rendered = render(&config(mode));
            assert_eq!(rendered.matches(expected).count(), 1, "Modus {mode:?}");
        }

        let mut tailscale = config(Mode::Tailscale);
        tailscale.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.101.102.103".into()),
            use_cert: Some(false),
            allow_non_tailscale_ip: false,
        });
        let rendered = render(&tailscale);
        assert_eq!(
            rendered.matches(expected).count(),
            1,
            "Modus {:?}",
            Mode::Tailscale
        );
    }

    #[test]
    fn production_caddyfile_proxies_presigned_s3_paths() {
        let prod = include_str!("../../../../infra/caddy/Caddyfile.prod");
        assert!(prod.contains("handle /nexus-files/*"));
        assert!(prod.contains("reverse_proxy seaweedfs:8333"));
        // Same-origin ist durch 'self' in der CSP gedeckt.
        assert!(prod.contains("connect-src 'self'"));
    }

    #[test]
    fn tailscale_uses_mounted_cert_when_present() {
        let dir = std::env::temp_dir().join(format!(
            "nexus-caddy-ts-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("certs")).unwrap();
        std::fs::write(dir.join("certs/cert.pem"), b"cert").unwrap();
        std::fs::write(dir.join("certs/key.pem"), b"key").unwrap();
        let mut cfg = config(Mode::Tailscale);
        cfg.data_dir = dir.to_string_lossy().to_string();
        cfg.tailscale = Some(crate::model::TailscaleConfig {
            host: Some("server.tailnet.ts.net".into()),
            ip: Some("100.101.102.103".into()),
            use_cert: Some(true),
            allow_non_tailscale_ip: false,
        });
        let rendered = render(&cfg);
        assert!(rendered.contains("tls /certs/cert.pem /certs/key.pem"));
        assert!(!rendered.contains("tls internal"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
