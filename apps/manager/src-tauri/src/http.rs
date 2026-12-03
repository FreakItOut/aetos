use std::time::Duration;

use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};

fn client(insecure: bool) -> Result<Client, String> {
    client_with_timeout(insecure, Duration::from_secs(10))
}

fn client_with_timeout(insecure: bool, timeout: Duration) -> Result<Client, String> {
    Client::builder()
        .danger_accept_invalid_certs(insecure)
        .timeout(timeout)
        .build()
        .map_err(|error| format!("HTTP-Client: {error}"))
}

/// GET <url>, Erfolg nur bei 2xx.
pub fn get_ok(url: &str, insecure: bool) -> Result<(), String> {
    get_ok_timeout(url, insecure, Duration::from_secs(10))
}

/// Wie `get_ok`, aber mit kurzem Timeout (Health-Probes).
/// `no_proxy`: lokale 127.0.0.1-Probes dürfen nie über einen Systemproxy laufen.
pub fn get_ok_timeout(url: &str, insecure: bool, timeout: Duration) -> Result<(), String> {
    let response = Client::builder()
        .danger_accept_invalid_certs(insecure)
        .no_proxy()
        .timeout(timeout)
        .build()
        .map_err(|error| format!("HTTP-Client: {error}"))?
        .get(url)
        .send()
        .map_err(|error| format!("GET {url}: {error:?}"))?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(format!("GET {url}: HTTP {}", response.status()))
    }
}

/// Beliebige HTTP-Methode mit optionalem JSON-Body.
pub fn request_json(
    method: &str,
    url: &str,
    insecure: bool,
    headers: &[(&str, &str)],
    body: Option<&str>,
) -> Result<(u16, String), String> {
    let mut map = HeaderMap::new();
    if body.is_some() {
        map.insert(
            reqwest::header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
    }
    for (name, value) in headers {
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|error| format!("Header-Name: {error}"))?;
        let value =
            HeaderValue::from_str(value).map_err(|error| format!("Header-Wert: {error}"))?;
        map.insert(name, value);
    }
    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|error| format!("HTTP-Methode: {error}"))?;
    let mut request = client(insecure)?.request(method.clone(), url).headers(map);
    if let Some(body) = body {
        request = request.body(body.to_string());
    }
    let response = request
        .send()
        .map_err(|error| format!("{method} {url}: {error:?}"))?;
    let status = response.status().as_u16();
    let text = response.text().unwrap_or_default();
    Ok((status, text))
}

/// GET als Bytes (Download) mit harter Obergrenze (Streaming-Abbruch).
pub fn request_bytes_limited(
    url: &str,
    insecure: bool,
    max_bytes: usize,
) -> Result<(u16, Vec<u8>), String> {
    use std::io::Read;

    let response = client(insecure)?
        .get(url)
        .send()
        .map_err(|error| format!("GET {url}: {error:?}"))?;
    let status = response.status().as_u16();
    if let Some(length) = response.content_length() {
        if length as usize > max_bytes {
            return Err(format!(
                "Download zu groß ({length} Byte, max. {max_bytes})."
            ));
        }
    }
    let mut buffer = Vec::new();
    response
        .take(max_bytes as u64 + 1)
        .read_to_end(&mut buffer)
        .map_err(|error| format!("Download {url}: {error}"))?;
    if buffer.len() > max_bytes {
        return Err(format!(
            "Download überschreitet das Limit von {max_bytes} Byte."
        ));
    }
    Ok((status, buffer))
}
