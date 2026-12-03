use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Local,
    Lan,
    Public,
    Tailscale,
    Native,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowsInfo {
    pub version: String,
    pub arch: String,
    pub elevated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockerInfo {
    pub installed: bool,
    pub running: bool,
    pub version: Option<String>,
    pub compose: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WslInfo {
    pub installed: bool,
    pub version: Option<String>,
    pub virtualization_enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortsFree {
    /// true = Port ist frei.
    pub http: bool,
    pub https: bool,
    pub livekit_tcp: bool,
    pub turn_udp: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub dir: String,
    pub installed: bool,
    pub configured: bool,
    pub running: bool,
    #[serde(default)]
    pub mode: Option<Mode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvProbe {
    pub windows: WindowsInfo,
    pub docker: DockerInfo,
    pub wsl: WslInfo,
    pub ports: PortsFree,
    pub server: ServerInfo,
    #[serde(default)]
    pub tailscale: TailscaleStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PortConfig {
    pub http: u16,
    pub https: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LivekitConfig {
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleConfig {
    /// MagicDNS-Name oder IP, unter der der Server erreichbar ist.
    #[serde(default)]
    pub host: Option<String>,
    /// Tailnet-/Bind-IPv4 (100.x.y.z), optional (sonst aus `tailscale status`).
    #[serde(default)]
    pub ip: Option<String>,
    /// Tailscale-Zertifikat verwenden (Default true, Fallback `tls internal`).
    #[serde(default)]
    pub use_cert: Option<bool>,
    /// Nur Tests/Dev: erlaubt Bind-IPs außerhalb 100.64.0.0/10.
    #[serde(default)]
    pub allow_non_tailscale_ip: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleStatus {
    pub installed: bool,
    pub running: bool,
    pub hostname: Option<String>,
    pub ipv4: Option<String>,
    pub https_enabled: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum NativeNetwork {
    #[default]
    Local,
    Lan,
    Tailscale,
    Public,
}

/// Native-Netzwerkprofil (M5b-2). `network=local` ist der bisherige Modus:
/// 127.0.0.1, HTTP 18080, 17881/TCP blockiert.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NativeConfig {
    #[serde(default)]
    pub network: NativeNetwork,
    #[serde(default)]
    pub lan_host: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub acme_email: Option<String>,
    #[serde(default)]
    pub tailscale: Option<TailscaleConfig>,
    /// Nur für LAN/Tailscale/Public; Default 80/443. Local bleibt 18080/HTTP.
    #[serde(default)]
    pub ports: Option<PortConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleCertResult {
    pub ok: bool,
    #[serde(default)]
    pub cert_path: Option<String>,
    #[serde(default)]
    pub key_path: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    pub mode: Mode,
    pub domain: Option<String>,
    pub acme_email: Option<String>,
    pub lan_host: Option<String>,
    #[serde(default)]
    pub tailscale: Option<TailscaleConfig>,
    #[serde(default)]
    pub native: NativeConfig,
    pub ports: PortConfig,
    pub registration_open: bool,
    pub livekit: LivekitConfig,
    pub data_dir: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServiceState {
    Running,
    Exited,
    Starting,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ServiceHealth {
    Healthy,
    Unhealthy,
    None,
    Starting,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    pub name: String,
    pub state: ServiceState,
    pub health: ServiceHealth,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SetupProgress {
    pub step: String,
    pub message: String,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub url: String,
    pub deep_link: String,
    pub qr_png_data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrepareResult {
    pub dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WriteConfigResult {
    pub env_path: String,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CreateAdminResult {
    pub ok: bool,
    pub message: String,
}
