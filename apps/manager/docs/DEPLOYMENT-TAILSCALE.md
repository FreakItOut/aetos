# Nexus im Tailscale-Modus

Der Tailscale-Modus macht den Server **nur im eigenen Tailnet** erreichbar:
keine Portfreigabe im Router, keine öffentlichen Firewall-Regeln. Caddy und
LiveKit binden ausschließlich an die Tailnet-IPv4.

## Voraussetzungen

1. Tailscale auf dem Server installieren (Manager: „Tailscale installieren“
   oder `winget install -e --id Tailscale.Tailscale`).
2. Mit dem Tailscale-Konto anmelden (`tailscale up`) und MagicDNS aktivieren.
3. In der Tailscale-Admin-Konsole unter **DNS → HTTPS** die Zertifikate für das
   Tailnet aktivieren (Voraussetzung für `tailscale cert`).
4. Alle Client-Geräte müssen im selben Tailnet sein.

Ohne Tailscale-Installation lässt sich der Modus zum Testen mit einer
manuellen IP konfigurieren (`tailscale.host` + `tailscale.ip`); Caddy nutzt
dann die interne CA.

## Konfiguration

```
nexus-setup --dir <dataDir> configure \
  --mode tailscale \
  --tailscale-host server.tailnet.ts.net \
  --tailscale-ip 100.x.y.z \
  --http-port 80 --https-port 443
```

`tailscale.host` ist der MagicDNS-Name (oder eine IP) für URLs/Pairing;
`tailscale.ip` ist die Bind-IPv4. Fehlt `ip`, wird sie aus
`tailscale status --json` gelesen; ist auch das nicht möglich, gilt die
Host-IP — nur wenn `host` eine IPv4 ist.

**CGNAT-Regel:** Die Bind-IP **muss** im Tailscale-Bereich
`100.64.0.0/10` liegen. `0.0.0.0`, Loopback, LAN-IPs (z. B. `192.168.x.x`)
und öffentliche IPs werden abgelehnt (in `validate`/`configure`, klare
Fehlermeldung). Ohne ermittelbare Tailnet-IPv4 startet der Modus nicht.

Nur für lokale Tests/Dev (nie Release/Produktion):

```
nexus-setup --dir <dataDir> configure --mode tailscale \
  --tailscale-host 192.168.1.10 --tailscale-ip 192.168.1.10 \
  --allow-non-tailscale-ip
```

Das setzt `tailscale.allowNonTailscaleIp` in `manager.json` und erzeugt eine
deutliche Warnung. Die UI bietet diesen Override bewusst nicht an.

## TLS

- `tailscaleCert()` / `nexus-setup tailscale-cert` ruft
  `tailscale cert <host>` auf und schreibt
  `<dataDir>/certs/cert.pem` + `<dataDir>/certs/key.pem`.
- **Nur MagicDNS-Hostnamen**: Bei einer IP-Adresse als Host liefert
  `tailscaleCert` sofort eine Warnung (kein Zertifikat für IPs) und Caddy
  bleibt bei `tls internal`.
- Caddy nutzt bei vorhandenem Zertifikat
  `tls /certs/cert.pem /certs/key.pem` (Mount ist read-only).
- Schlägt das fehl (HTTPS nicht aktiviert, Tailscale nicht installiert),
  fällt Caddy auf `tls internal` zurück. Clients müssen dann die Manager-CA
  importieren (`exportCa()` → `<dataDir>/caddy-root.crt`).
- `useCert=false` erzwingt den Fallback.
- **Erneuerung ist manuell:** Tailscale-Zertifikate laufen nach ca. 90 Tagen
  ab. Rechtzeitig `tailscale-cert`/den „Zertifikat holen“-Button erneut
  ausführen (danach Caddy neu starten bzw. Stack restart), sonst greift wieder
  `tls internal`.

## Ports und Bindings

Nur die Tailnet-IP wird veröffentlicht:

| Zweck | Port | Binding |
| --- | --- | --- |
| HTTP (Redirect) | `ports.http` (Default 80) | `<tailnet-ip>` |
| HTTPS / API / Web / `/rtc` | `ports.https` (Default 443) | `<tailnet-ip>` |
| LiveKit RTC TCP | 7881/TCP | `<tailnet-ip>` |
| LiveKit Medien | 50000–50100/UDP | `<tailnet-ip>` |

- LiveKit-Signaling wird **nicht** direkt veröffentlicht (nur über Caddy
  `/rtc`); TURN ist deaktiviert (`turn.enabled=false`,
  `use_external_ip=false`, `node_ip=<tailnet-ip>`).
- Der Manager legt **keine** Windows-Firewall-Regeln an. Erreichbarkeit regelt
  Tailscale (WireGuard) bzw. die Tailnet-ACLs.

## Tailnet-ACLs (Beispiel)

```jsonc
{
  "acls": [
    // Nur Mitglieder der Gruppe "nexus" dürfen Port 443 erreichen.
    { "action": "accept", "src": ["group:nexus"], "dst": ["tag:nexus-server:443"] }
  ],
  "tagOwners": { "tag:nexus-server": ["autogroup:admin"] }
}
```

## Client-URL

`https://<tailscale.host>[:<https-port>]` (z. B.
`https://server.tailnet.ts.net`). Pairing/QR nutzt dieselbe URL.
LiveKit läuft über `wss://<host>[:<port>]`.

## Grenzen

- Die Bind-IP muss aus `100.64.0.0/10` stammen; andere Adressen nur mit dem
  ausdrücklichen Test-Override (`allowNonTailscaleIp`, nur CLI/Dev).
- WebAuthn/Passkeys brauchen einen MagicDNS-Hostnamen als RP-ID. Ein IP-Host
  funktioniert für Passwörter, aber nicht für Passkeys — und liefert kein
  Tailscale-Zertifikat.
- Kein Zugriff von Geräten außerhalb des Tailnets.
- IPv6-Tailnet-Adressen werden für das Host-Binding nicht unterstützt
  (IPv4 `100.64.0.0/10`).
- Tailscale-CLI muss für Status/Zertifikat lokal verfügbar sein
  (`C:\Program Files\Tailscale\tailscale.exe` oder im PATH).
- Zertifikatserneuerung (~90 Tage) ist manuell.
- Der Modus ersetzt keine Backups; Update-/Restore-Verhalten ist identisch.
