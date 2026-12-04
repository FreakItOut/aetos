//! Admin-Audit-Log: liest paginierte Einträge über die bestehende
//! Admin-Route (`/api/v1/admin/audit`) mit Manager-Token.
//!
//! Die URL wird ausschließlich aus festen Pfadteilen und sauber kodierten
//! Query-Werten gebaut; die Oberfläche kann keine freien URLs übergeben.

use serde::{Deserialize, Serialize};

use crate::admin::{percent_encode, request};
use crate::model::ServerConfig;

const AUDIT_PATH: &str = "/api/v1/admin/audit";
const DEFAULT_LIMIT: u32 = 50;
const MAX_LIMIT: u32 = 200;

/// Filter für eine Audit-Log-Seite. Alle Felder sind optional; leere Werte
/// werden nicht an die API gesendet.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditQuery {
    #[serde(default)]
    pub limit: Option<u32>,
    /// Cursor der vorherigen Seite (`nextBefore`).
    #[serde(default)]
    pub before: Option<String>,
    /// Exakter Aktionsname oder Präfix mit `*` (z. B. `admin.*`).
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub actor_user_id: Option<String>,
    /// Teilstring-Suche im Ziel.
    #[serde(default)]
    pub target: Option<String>,
    /// ISO-Zeitpunkt (untere Grenze).
    #[serde(default)]
    pub from: Option<String>,
    /// ISO-Zeitpunkt (obere Grenze).
    #[serde(default)]
    pub to: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: String,
    pub action: String,
    #[serde(default)]
    pub actor_user_id: Option<String>,
    #[serde(default)]
    pub actor_handle: Option<String>,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub ip: Option<String>,
    /// Wird unverändert durchgereicht (keine Secrets ergänzen/anzeigen).
    #[serde(default)]
    pub meta: Option<serde_json::Value>,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditPage {
    #[serde(default)]
    pub entries: Vec<AuditEntry>,
    #[serde(default)]
    pub next_before: Option<String>,
}

/// Baut den festen API-Pfad inklusive kodierter Query-Parameter.
fn audit_path(query: &AuditQuery) -> String {
    let mut params: Vec<String> = Vec::new();
    params.push(format!(
        "limit={}",
        query.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT)
    ));

    let filters = [
        ("before", query.before.as_deref()),
        ("action", query.action.as_deref()),
        ("actorUserId", query.actor_user_id.as_deref()),
        ("target", query.target.as_deref()),
        ("from", query.from.as_deref()),
        ("to", query.to.as_deref()),
    ];

    for (key, value) in filters {
        if let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) {
            params.push(format!("{key}={}", percent_encode(value)));
        }
    }

    format!("{AUDIT_PATH}?{}", params.join("&"))
}

pub fn list(config: &ServerConfig, query: &AuditQuery) -> Result<AuditPage, String> {
    let value = request(config, "GET", &audit_path(query), None)?;
    let entries = value
        .get("entries")
        .cloned()
        .unwrap_or_else(|| serde_json::Value::Array(Vec::new()));
    let entries = serde_json::from_value(entries)
        .map_err(|error| format!("Audit-Log Einträge ungültig: {error}"))?;
    let next_before = value
        .get("nextBefore")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok(AuditPage {
        entries,
        next_before,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_uses_default_limit_only() {
        assert_eq!(audit_path(&AuditQuery::default()), "/api/v1/admin/audit?limit=50");
    }

    #[test]
    fn path_includes_all_filters_encoded() {
        let query = AuditQuery {
            limit: Some(100),
            before: Some("42".into()),
            action: Some("admin.user.*".into()),
            actor_user_id: Some("u 1".into()),
            target: Some("alice & bob".into()),
            from: Some("2026-12-01T00:00:00Z".into()),
            to: Some("2026-12-02T00:00:00Z".into()),
        };
        let path = audit_path(&query);

        assert!(path.starts_with("/api/v1/admin/audit?limit=100&"), "{path}");
        assert!(path.contains("before=42"), "{path}");
        assert!(path.contains("action=admin%2Euser%2E%2A"), "{path}");
        assert!(path.contains("actorUserId=u%201"), "{path}");
        assert!(path.contains("target=alice%20%26%20bob"), "{path}");
        assert!(path.contains("from=2026%2D12%2D01T00%3A00%3A00Z"), "{path}");
        assert!(path.contains("to=2026%2D12%2D02T00%3A00%3A00Z"), "{path}");
    }

    #[test]
    fn path_omits_blank_filters_and_clamps_limit() {
        let query = AuditQuery {
            limit: Some(9_999),
            before: Some("   ".into()),
            action: Some(String::new()),
            actor_user_id: None,
            target: Some("  ".into()),
            from: None,
            to: Some(" 2026-12-02T00:00:00Z ".into()),
        };
        let path = audit_path(&query);

        assert!(path.starts_with("/api/v1/admin/audit?limit=200"), "{path}");
        assert!(!path.contains("before="), "{path}");
        assert!(!path.contains("action="), "{path}");
        assert!(!path.contains("target="), "{path}");
        assert!(path.contains("to=2026"), "{path}");
    }

    #[test]
    fn parses_api_response() {
        let value = serde_json::json!({
            "entries": [
                {
                    "id": "e1",
                    "action": "admin.user.update",
                    "actorUserId": "u1",
                    "actorHandle": "alice",
                    "target": "bob",
                    "ip": "192.0.2.0",
                    "meta": { "changed": true },
                    "createdAt": "2026-12-01T10:00:00.000Z"
                },
                {
                    "id": "e2",
                    "action": "session.revoked",
                    "actorUserId": null,
                    "actorHandle": null,
                    "target": null,
                    "ip": null,
                    "meta": null,
                    "createdAt": "2026-12-01T09:00:00.000Z"
                }
            ],
            "nextBefore": "e2"
        });
        let page: AuditPage = serde_json::from_value(value).expect("Audit-Seite");
        assert_eq!(page.entries.len(), 2);
        assert_eq!(page.entries[0].actor_handle.as_deref(), Some("alice"));
        assert_eq!(page.next_before.as_deref(), Some("e2"));
        assert!(page.entries[1].meta.is_none());
    }
}
