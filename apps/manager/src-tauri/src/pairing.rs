use std::io::Cursor;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use qrcode::QrCode;

use crate::config::base_url;
use crate::model::{Pairing, ServerConfig};

pub fn pairing(config: &ServerConfig) -> Result<Pairing, String> {
    let url = base_url(config);
    let deep_link = format!(
        "nexus://server?url={}",
        utf8_percent_encode(&url, NON_ALPHANUMERIC)
    );
    let qr_png_data_url = qr_data_url(&deep_link)?;
    Ok(Pairing {
        url,
        deep_link,
        qr_png_data_url,
    })
}

fn qr_data_url(payload: &str) -> Result<String, String> {
    let code = QrCode::new(payload.as_bytes()).map_err(|error| format!("QR erzeugen: {error}"))?;
    let image = code
        .render::<image::Luma<u8>>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .build();
    let mut buffer = Cursor::new(Vec::new());
    image::DynamicImage::ImageLuma8(image)
        .write_to(&mut buffer, image::ImageFormat::Png)
        .map_err(|error| format!("QR-PNG schreiben: {error}"))?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(buffer.into_inner())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{LivekitConfig, Mode, PortConfig};

    fn config() -> ServerConfig {
        ServerConfig {
            mode: Mode::Public,
            domain: Some("chat.example.com".into()),
            acme_email: Some("admin@example.com".into()),
            lan_host: None,
            tailscale: None,
            native: Default::default(),
            ports: PortConfig {
                http: 80,
                https: 443,
            },
            registration_open: true,
            livekit: LivekitConfig { enabled: true },
            data_dir: if cfg!(windows) {
                r"C:\ProgramData\Nexus".into()
            } else {
                "/tmp/nexus".into()
            },
        }
    }

    #[test]
    fn pairing_has_url_deeplink_and_png_qr() {
        let result = pairing(&config()).unwrap();
        assert_eq!(result.url, "https://chat.example.com");
        assert_eq!(
            result.deep_link,
            "nexus://server?url=https%3A%2F%2Fchat%2Eexample%2Ecom"
        );
        assert!(result.qr_png_data_url.starts_with("data:image/png;base64,"));
        let encoded = result
            .qr_png_data_url
            .trim_start_matches("data:image/png;base64,");
        let bytes = STANDARD.decode(encoded).unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    }
}
