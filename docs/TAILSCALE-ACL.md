# Tailscale-ACL für Nexus (Least Privilege)

Ziel: Im Tailnet nur noch die Ports erreichbar machen, die Nexus wirklich braucht.
Ohne diese Einschränkung darf jedes Gerät im Tailnet jeden Port des Servers erreichen.

## 1. Vorbereitung

1. Tailscale-Admin öffnen: <https://login.tailscale.com/admin/acls>
2. Aktuelle Policy mit **Copy** sichern (Rollback!).
3. Prüfen, ob andere Dienste (RDP, SMB, Drucker) über das Tailnet laufen. Wenn ja,
   deren Ports in der Liste unten ergänzen – sonst sind sie danach gesperrt.

## 2. Empfohlene Policy

```json
{
  "acls": [
    {
      "action": "accept",
      "src": ["autogroup:member"],
      "dst": [
        "*:8443",
        "*:17881",
        "*:3478",
        "*:5349",
        "*:51000-51100",
        "*:50101-50200"
      ]
    },
    {
      "action": "accept",
      "src": ["autogroup:member"],
      "dst": ["*:53"]
    }
  ],
  "ssh": []
}
```

Bedeutung:

| Port | Protokoll | Zweck |
|---|---|---|
| 8443 | TCP + UDP | Nexus-Web/API (Caddy, HTTPS/HTTP3) |
| 17881 | TCP | LiveKit RTC/TCP-Fallback |
| 3478 | UDP | TURN |
| 5349 | TCP | TURN/TLS (Reserve) |
| 51000–51100 | UDP | LiveKit RTC-Medien |
| 50101–50200 | UDP | TURN-Relay |
| 53 | UDP/TCP | DNS (Tailscale MagicDNS) |

`ssh` bleibt leer: SSH ist für Nexus nicht nötig. Wer SSH braucht, ergänzt
`{"action":"accept","src":["autogroup:member"],"dst":["*:22"]}`.

## 3. Anwenden und prüfen

1. Policy speichern, dann auf **jedem** Gerät prüfen:
   - Handy im WLAN: Chat/Dateien, Anruf starten.
   - PC: Chat, Anruf, Screen-Share.
2. Auf dem Server die Firewall-Sicht prüfen:

```powershell
Get-NetFirewallRule -DisplayName 'Nexus Native*' |
  ForEach-Object { $p = $_ | Get-NetFirewallPortFilter; "$($_.DisplayName): $($p.Protocol) $($p.LocalPort)" }
```

## 4. Rollback

Bei Problemen die gesicherte Original-Policy wieder einfügen und speichern.
Tailscale-ACLs greifen sofort, ohne Neustart der Geräte.

## 5. Schlüssel und State offline sichern

Diese Dateien sind der „Generalschlüssel“ und gehören **nicht** in ein Cloud-Backup
ohne Verschlüsselung:

- `C:\ProgramData\Tailscale\` (Node-Key/State) – Verlust = Gerät neu autorisieren.
- `%USERPROFILE%\.nexus\updater\` (Tauri-Update-Signing-Key + Passwort).
- `C:\ProgramData\Nexus\certs\key.pem` (TLS-Key).
- `C:\ProgramData\Nexus\offsite-passphrase.txt` (Passwort für Off-site-Backups).

Empfehlung: auf einen verschlüsselten USB-Stick kopieren, getrennt vom Server
aufbewahren, Zugriff protokollieren. Der Update-Key darf niemals in ein Repository.
