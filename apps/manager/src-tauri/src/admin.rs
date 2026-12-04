use serde::{Deserialize, Serialize};

use crate::http;
use crate::model::ServerConfig;
use crate::{config, secrets};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AdminStats {
    #[serde(default)]
    pub users: u64,
    #[serde(default)]
    pub disabled_users: u64,
    #[serde(default)]
    pub conversations: u64,
    #[serde(default)]
    pub messages: u64,
    #[serde(default, rename = "activeSessions")]
    pub active_sessions: u64,
    #[serde(default, rename = "storageBytes")]
    pub storage_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AdminUser {
    pub id: String,
    pub handle: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub is_admin: bool,
    #[serde(default)]
    pub is_disabled: bool,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub last_seen_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListUsers {
    pub users: Vec<AdminUser>,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdminSettings {
    #[serde(default)]
    pub registration_open: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Revoked {
    #[serde(default)]
    pub revoked: u64,
}

#[derive(Debug, Clone, Default)]
pub struct CreateUserInput {
    pub handle: String,
    pub password: String,
    pub display_name: Option<String>,
    pub is_admin: Option<bool>,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateUserInput {
    pub display_name: Option<String>,
    pub is_admin: Option<bool>,
    pub is_disabled: Option<bool>,
}

fn manager_token(data_dir: &std::path::Path) -> Result<String, String> {
    let env_path = data_dir.join(".env");
    let values = std::fs::read_to_string(&env_path)
        .map(|text| secrets::parse_env(&text))
        .map_err(|error| format!("Env-Datei lesen: {error}"))?;
    let token = values
        .get(secrets::MANAGER_TOKEN)
        .map(|value| value.trim().to_string())
        .unwrap_or_default();
    if token.is_empty() {
        return Err(
            "NEXUS_MANAGER_TOKEN fehlt â€” Server neu einrichten (writeConfig) erforderlich."
                .into(),
        );
    }
    Ok(token)
}

pub(crate) fn request(
    config: &ServerConfig,
    method: &str,
    path: &str,
    body: Option<String>,
) -> Result<serde_json::Value, String> {
    let data_dir = crate::ops::data_dir(config);
    let token = manager_token(&data_dir)?;
    let url = format!("{}{}", config::base_url(config), path);
    let authorization = format!("Bearer {token}");
    let insecure = crate::ops::insecure(config);
    let (status, text) = http::request_json(
        method,
        &url,
        insecure,
        &[("authorization", &authorization)],
        body.as_deref(),
    )?;
    if !(200..300).contains(&status) {
        let message = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|value| {
                value
                    .get("error")
                    .and_then(|error| error.get("message"))
                    .and_then(|message| message.as_str())
                    .map(|message| message.to_string())
            })
            .unwrap_or(text);
        return Err(format!("Admin-API HTTP {status}: {message}"));
    }
    if text.trim().is_empty() {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_str(&text).map_err(|error| format!("Admin-API Antwort ungÃ¼ltig: {error}"))
}

pub fn stats(config: &ServerConfig) -> Result<AdminStats, String> {
    let value = request(config, "GET", "/api/v1/admin/stats", None)?;
    serde_json::from_value(value).map_err(|error| format!("Stats-Antwort: {error}"))
}

pub fn list_users(
    config: &ServerConfig,
    query: Option<&str>,
    cursor: Option<&str>,
    limit: Option<u32>,
) -> Result<ListUsers, String> {
    let mut params: Vec<String> = Vec::new();
    if let Some(query) = query.filter(|value| !value.trim().is_empty()) {
        params.push(format!("query={}", percent_encode(query)));
    }
    if let Some(cursor) = cursor.filter(|value| !value.trim().is_empty()) {
        params.push(format!("cursor={}", percent_encode(cursor)));
    }
    if let Some(limit) = limit {
        params.push(format!("limit={}", limit.clamp(1, 200)));
    }
    let suffix = if params.is_empty() {
        String::new()
    } else {
        format!("?{}", params.join("&"))
    };
    let value = request(config, "GET", &format!("/api/v1/admin/users{suffix}"), None)?;
    let users = value.get("users").cloned().unwrap_or_default();
    let next_cursor = value
        .get("nextCursor")
        .and_then(|value| value.as_str())
        .map(|value| value.to_string());
    Ok(ListUsers {
        users: serde_json::from_value(users).map_err(|error| format!("User-Liste: {error}"))?,
        next_cursor,
    })
}

pub fn create_user(config: &ServerConfig, input: &CreateUserInput) -> Result<AdminUser, String> {
    let mut body = serde_json::json!({
        "handle": input.handle,
        "password": input.password,
    });
    if let Some(display_name) = input.display_name.as_deref() {
        body["displayName"] = serde_json::Value::String(display_name.to_string());
    }
    if let Some(is_admin) = input.is_admin {
        body["isAdmin"] = serde_json::Value::Bool(is_admin);
    }
    let value = request(
        config,
        "POST",
        "/api/v1/admin/users",
        Some(body.to_string()),
    )?;
    let user = value
        .get("user")
        .cloned()
        .ok_or("Admin-API lieferte keinen user.")?;
    serde_json::from_value(user).map_err(|error| format!("User-Antwort: {error}"))
}

pub fn update_user(
    config: &ServerConfig,
    id: &str,
    input: &UpdateUserInput,
) -> Result<AdminUser, String> {
    let mut body = serde_json::Map::new();
    if let Some(display_name) = input.display_name.as_ref() {
        body.insert(
            "displayName".into(),
            serde_json::Value::String(display_name.clone()),
        );
    }
    if let Some(is_admin) = input.is_admin {
        body.insert("isAdmin".into(), serde_json::Value::Bool(is_admin));
    }
    if let Some(is_disabled) = input.is_disabled {
        body.insert("isDisabled".into(), serde_json::Value::Bool(is_disabled));
    }
    let value = request(
        config,
        "PATCH",
        &format!("/api/v1/admin/users/{}", percent_encode(id)),
        Some(serde_json::Value::Object(body).to_string()),
    )?;
    let user = value
        .get("user")
        .cloned()
        .ok_or("Admin-API lieferte keinen user.")?;
    serde_json::from_value(user).map_err(|error| format!("User-Antwort: {error}"))
}

pub fn reset_password(config: &ServerConfig, id: &str, password: &str) -> Result<(), String> {
    request(
        config,
        "POST",
        &format!("/api/v1/admin/users/{}/password", percent_encode(id)),
        Some(serde_json::json!({ "password": password }).to_string()),
    )
    .map(|_| ())
}

pub fn revoke_sessions(config: &ServerConfig, id: &str) -> Result<Revoked, String> {
    let value = request(
        config,
        "POST",
        &format!("/api/v1/admin/users/{}/revoke-sessions", percent_encode(id)),
        Some("{}".into()),
    )?;
    serde_json::from_value(value).map_err(|error| format!("Revoke-Antwort: {error}"))
}

pub fn get_settings(config: &ServerConfig) -> Result<AdminSettings, String> {
    let value = request(config, "GET", "/api/v1/admin/settings", None)?;
    serde_json::from_value(value).map_err(|error| format!("Settings-Antwort: {error}"))
}

pub fn set_registration(config: &ServerConfig, open: bool) -> Result<AdminSettings, String> {
    let value = request(
        config,
        "PATCH",
        "/api/v1/admin/settings",
        Some(serde_json::json!({ "registrationOpen": open }).to_string()),
    )?;
    serde_json::from_value(value).map_err(|error| format!("Settings-Antwort: {error}"))
}

pub(crate) fn percent_encode(value: &str) -> String {
    percent_encoding::utf8_percent_encode(value, percent_encoding::NON_ALPHANUMERIC).to_string()
}
