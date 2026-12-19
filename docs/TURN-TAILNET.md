# TURN im Tailnet (optional, Opt-in)

**Stand:** 19.12.2026 · **Status:** optionale Betriebs-Doku, keine Standardänderung
**Bezug:** Ergänzt `docs/RUNBOOK.md` §16 (öffentliches TURN ist bewusst nicht
freigeschaltet). Diese Variante öffnet **nichts** ins Internet: TURN läuft
ausschließlich innerhalb des Tailnets und ist nur für Geräte mit Tailscale-App
erreichbar. Die Doku ist mit `docs/RUNBOOK.md` §16 verlinkt.

> **Sicherheitshinweis:** Änderungen an der laufenden Konfiguration nur mit
> Backup. Echte Secrets, Hostnamen, Tailnet-IPs oder Zertifikate niemals ins
> Repository schreiben. Das vollständige Beispiel liegt unter
> [`services/livekit/livekit.native-turn.example.yaml`](../services/livekit/livekit.native-turn.example.yaml).

---

## 1. Wann braucht man das?

Ohne TURN funktionieren Anrufe nur, wenn sich die Geräte direkt erreichen:
Handy im selben WLAN wie der Server, oder Windows-Client im Tailnet (direkter
Tailscale-Pfad zum Server). Für Geräte, die **per Tailscale im Tailnet sind,
aber nicht im LAN** (z. B. Android/iOS mit Tailscale-App unterwegs im
Mobilfunknetz), kann WebRTC keinen direkten Medienpfad zum Server aufbauen –
insbesondere Android-WebRTC bietet häufig keinen Tailnet-ICE-Kandidaten an.

Eingebettetes LiveKit-TURN im Tailnet schließt genau diese Lücke:

- **Typischer Fall:** Handy mit Tailscale-App ist nicht im Heim-WLAN, ruft über
  den Tailnet-Hostnamen auf; die Medien laufen über den TURN-Relay des Servers
  (UDP 3478 bzw. optional TURN/TLS 443).
- **Windows-Client im Tailnet:** braucht in der Regel kein TURN (direkter
  Tailscale-Pfad), profitiert aber nicht negativ davon.
- **Nicht nötig:** reiner LAN-/WLAN-Betrieb, lokaler Betrieb oder wenn alle
  Gegenstellen das Tailnet direkt erreichen.

## 2. Voraussetzungen

- Tailscale ist auf dem **Server** und auf dem **Mobilgerät** installiert und
  im selben Tailnet angemeldet (geteilte Geräte/ACL müssen die Ports erlauben).
- Tailnet-Hostname des Servers (MagicDNS, z. B. `<server>.<tailnet>.ts.net`)
  und Tailnet-IPv4 (`100.64.0.0/10`). Der Hostname muss auf die Tailnet-IP
  auflösen; für TURN/TLS muss er zum Zertifikat passen.
- Native LiveKit-Version 1.13.11 (Windows x64, unter
  `C:\ProgramData\Nexus\native\bin\livekit\1.13.11\livekit-server.exe`).
- Native LiveKit-Konfiguration mit `rtc.use_external_ip: false` (keine
  öffentliche IP-Erkennung) und den nativen Ports: HTTP/WS 17880, RTC-TCP 17881,
  RTC-UDP 51000–51100.
- Optional für TURN/TLS: gültiges Tailscale-Zertifikat für den Hostnamen
  (z. B. via `tailscale cert` oder Manager, Ablage unter
  `C:\ProgramData\Nexus\certs\`). Ohne Zertifikat bleibt es bei TURN/UDP.
- Administratorenrechte für Firewall-Regeln; vorher Backup der Konfiguration.
- **Kein** Port-Forwarding im Router, **keine** öffentliche Firewall-Freigabe.

## 3. Empfohlene Variante: eingebettetes LiveKit-TURN

**Empfehlung:** das in LiveKit eingebaute TURN verwenden (kein separates
`coturn`). Gründe:

- keine zusätzliche Komponente, kein zusätzlicher Dienst/Installer auf Windows;
- LiveKit liefert TURN-URL und kurzlebige Zugangsdaten automatisch in der
  Join-Antwort an die Clients (keine TURN-Konfiguration im Client nötig);
- die native Firewall-Anbindung ist bereits vorgesehen (Regelnamen
  `Nexus Native TURN`, `Nexus Native TURN Relay`, optional `Nexus Native TURN TLS`);
- nur Tailnet-Quellen (`100.64.0.0/10`), kein öffentliches Exposé.

**Alternative (nur kurz):** separates `coturn` im Tailnet. Das ist nur sinnvoll,
wenn man TURN außerhalb von LiveKit terminieren/überwachen oder z. B. viele
gleichzeitige Relay-Allocations unabhängig skalieren will. Es bringt einen
zusätzlichen Dienst, eigene Konfiguration, Zertifikats- und Firewall-Pflege und
muss mit LiveKit als externer TURN-Server verdrahtet werden. Für diesen Stack
wird es **nicht** empfohlen; Details siehe bestehende Referenz
`services/turn/turnserver.conf` und `docs/ARCHITECTURE.md` §5.2.

## 4. Konfiguration des nativen Stacks

Datei: `%ProgramData%\Nexus\native\config\livekit.yaml`

### 4.1 Zu ergänzender TURN-Block (Opt-in)

Die bestehenden Felder (`port: 17880`, `bind_addresses: [127.0.0.1]`, `rtc:`
mit `tcp_port: 17881`, `port_range_start: 51000`, `port_range_end: 51100`,
`use_external_ip: false`, `ips.includes`, `keys:`) bleiben erhalten. Ergänzt
wird:

```yaml
turn:
  enabled: true
  domain: "<TAILNET_HOST>"      # Tailnet-Hostname des Servers (MagicDNS)
  udp_port: 3478
  relay_range_start: 50101      # nicht überschneidend mit RTC 51000-51100
  relay_range_end: 50200
  ttl_seconds: 300
  # Optional TURN/TLS (nur mit Tailscale-Zertifikat):
  # tls_port: 443
  # cert_file: "C:/ProgramData/Nexus/certs/cert.pem"
  # key_file: "C:/ProgramData/Nexus/certs/key.pem"
```

| Feld | Wert / Hinweis | Quelle / Validierung |
| --- | --- | --- |
| `turn.enabled` | `true` = Opt-in; `false` oder Block entfernen = aus | `livekit-server 1.13.11 help-verbose`, `livekit.prod.yaml` |
| `turn.domain` | Tailnet-Hostname des Servers (MagicDNS); muss für TURN/TLS zum Zertifikat passen | `help-verbose`, Manager `native.rs` (`render_turn`) |
| `turn.udp_port` | `3478` | `help-verbose`, `livekit.prod.yaml`, `native.rs` |
| `turn.relay_range_start` / `turn.relay_range_end` | `50101`–`50200` (100 UDP-Ports; kollidiert nicht mit RTC 51000–51100); LiveKit-Default wäre 30000–40000 | `help-verbose`, `livekit.prod.yaml`-Kommentar, `native.rs` |
| `turn.ttl_seconds` | `300` | `help-verbose`, `livekit.prod.yaml`, `native.rs` |
| `turn.tls_port` | optional `443`. **Nicht 5349:** LiveKit 1.13.11 bewirbt im Join-Response `turns:<domain>:443?transport=tcp`; ein anderer Listen-Port läuft ins Leere | `native.rs` (`LIVEKIT_TURN_TLS_PORT = 443` + Kommentar), `firewall.rs`-Testkommentar |
| `turn.cert_file` / `turn.key_file` | nur bei TLS; Pfade z. B. `C:/ProgramData/Nexus/certs/cert.pem` und `key.pem` | `help-verbose`, `livekit.prod.yaml`, `native.rs` |
| `rtc.use_external_ip` | bleibt `false` | `NATIVE-LITE.md` §6.3, native Konfiguration |
| `rtc.node_ip` | optional; ohne `node_ip` wählt LiveKit eine IP aus `rtc.ips.includes`. Bei reinem Tailnet-Betrieb kann `node_ip: "<TAILNET_IP>"` helfen, damit der UDP-TURN-URL die Tailnet-IP nutzt. Bei Tailnet + LAN bleiben beide Kandidaten | `native.rs` (`render_livekit_with_lan`) |
| `keys` | muss zu `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` der API in `native.env` passen; Secret ≥ 32 Zeichen | `NATIVE-LITE.md`, `livekit.prod.yaml` |

> **Wichtig – Manager-Verwaltung:** Der aktuelle Manager-Quellstand erzeugt im
> nativen Modus `network: tailscale` den TURN-Block (inkl. TLS, wenn das
> Tailscale-Zertifikat bereitliegt) und die zugehörigen Firewall-Regeln selbst.
> `native/config/livekit.yaml` wird dabei bei jedem Stack-Start über
> `write_configs` neu geschrieben (`apps/manager/src-tauri/src/native.rs`).
> Manuelle Änderungen an dieser Datei sind daher **nicht dauerhaft**, wenn der
> Stack über das Aetos Control Center bzw. `nexus-setup` gestartet wird.
> - Läuft bereits eine Manager-Version mit TURN-Erzeugung: ist TURN im
>   Tailscale-Modus bereits aktiv; zum Deaktivieren/Freigeben die
>   Manager-Konfiguration bzw. das Netzprofil prüfen (nicht nur die YAML
>   editieren).
> - Enthält die erzeugte `livekit.yaml` keinen `turn:`-Block (ältere Version
>   oder manueller LiveKit-Start): Beispiel übernehmen, Backup anlegen und
>   LiveKit ohne Manager-Regeneration starten (oder Manager aktualisieren).
>
> Die vollständige Vorlage mit allen nativen Feldern steht in
> `services/livekit/livekit.native-turn.example.yaml`.

### 4.2 Firewall (nur Tailnet)

Regeln gelten **nur** für eingehenden Verkehr aus dem Tailnet
(`100.64.0.0/10`, optional zusätzlich auf das Tailscale-Interface begrenzt).
Kein Port-Forwarding, keine Freigabe für öffentliche Profile oder `Any`.

| Zweck | Protokoll | Port | Quelle |
| --- | --- | --- | --- |
| TURN/UDP | UDP | `3478` | `100.64.0.0/10` |
| TURN-Relay-Allocations | UDP | `50101-50200` | `100.64.0.0/10` |
| TURN/TLS (nur falls `tls_port: 443` aktiv) | TCP | `443` | `100.64.0.0/10` |
| Bestehende RTC-Medien (native) | TCP/UDP | `17881`, `51000-51100` | Tailnet bzw. LAN, je nach Netzprofil |

Windows-Firewall-Beispiel (PowerShell als Administrator; Platzhalter anpassen;
`-InterfaceAlias` nur setzen, wenn der Tailscale-Adapter so heißt – Namen mit
`Get-NetAdapter` prüfen):

```powershell
$tailnet = '100.64.0.0/10'          # ggf. engeres Tailnet-CIDR verwenden
$iface   = 'Tailscale'              # ggf. tatsächlichen Interface-Alias eintragen

New-NetFirewallRule -DisplayName 'Nexus Native TURN' `
  -Direction Inbound -Action Allow -Protocol UDP -LocalPort 3478 `
  -RemoteAddress $tailnet -InterfaceAlias $iface -Profile Any

New-NetFirewallRule -DisplayName 'Nexus Native TURN Relay' `
  -Direction Inbound -Action Allow -Protocol UDP -LocalPort 50101-50200 `
  -RemoteAddress $tailnet -InterfaceAlias $iface -Profile Any

# Nur bei aktivem TURN/TLS (tls_port: 443):
# New-NetFirewallRule -DisplayName 'Nexus Native TURN TLS' `
#   -Direction Inbound -Action Allow -Protocol TCP -LocalPort 443 `
#   -RemoteAddress $tailnet -InterfaceAlias $iface -Profile Any

Get-NetFirewallRule -DisplayName 'Nexus Native TURN*' | Format-Table DisplayName, Enabled, Direction, Action
```

Die Manager-Firewall (`firewall apply`, UAC) legt im native-Modus `tailscale`
diese Regeln bereits mit den gleichen Namen und `remoteip=100.64.0.0/10` an.
Keine breiten Programmregeln (`RemoteAddress=Any`) für `livekit-server.exe`
anlegen.

### 4.3 Tailnet-ACLs

Zusätzlich zur Windows-Firewall empfiehlt es sich, im Tailscale-Admin die
ACL so zu halten, dass nur berechtigte Geräte den Server auf den genannten
Ports erreichen. TURN-Zugangsdaten werden von LiveKit pro Teilnehmer kurzlebig
ausgestellt; die Erreichbarkeit der Ports bleibt dennoch auf das Tailnet
begrenzt.

## 5. Was müssen Clients einstellen?

**Nichts.** Die LiveKit-Clients (Web, Windows-Desktop, Android/iOS-Webview)
erhalten die ICE-Server inklusive TURN-URLs und kurzlebigen Credentials in der
`JoinResponse` des LiveKit-Servers. Es gibt keine TURN-Felder in der App und
keine manuell zu hinterlegenden Zugangsdaten.

Erforderlich ist lediglich:

- auf dem Mobilgerät ist die **Tailscale-App aktiv** und verbunden (gleiches
  Tailnet); bei Mobilfunk-Nutzung ggf. Always-on/Background-Nutzung erlauben;
- die App öffnet weiterhin den konfigurierten Tailnet-Hostnamen des Servers
  (nicht eine LAN-/öffentliche Adresse);
- Tailscale-DERP/ACL darf den Signal-/API-Verkehr nicht blockieren.

## 6. Grenzen und Risiken

- **Nur Tailnet:** Geräte ohne Tailscale-App erreichen den TURN-Server nicht.
  Öffentliche Netze ohne Tailscale bleiben ausgeschlossen (bewusste Entscheidung,
  siehe `docs/RUNBOOK.md` §16).
- **Kein Wundermittel:** Ist Tailscale selbst im restriktiven Mobilfunk-/WLAN
  blockiert (kein UDP, kein DERP erreichbar), hilft auch TURN im Tailnet nicht.
- **Tailscale-IP-Wechsel:** `turn.domain` ist der Hostname und bleibt stabil;
  MagicDNS löst auf die aktuelle Tailnet-IP auf. Statische Einträge in
  `rtc.ips.includes` / `rtc.node_ip` sowie das Tailscale-Zertifikat müssen bei
  IP- bzw. Hostname-Wechsel aktualisiert und LiveKit neu gestartet werden. Der
  Manager erzeugt die Werte beim Stack-Start neu.
- **DERP ≠ TURN:** DERP ist Tailscales Relay für den WireGuard-Tunnel zwischen
  Tailnet-Knoten (auch wenn NAT-Traversal scheitert). TURN ist ein
  Anwendungs-Relay für WebRTC-Mediensessions des Browsers/Clients mit
  LiveKit. DERP ersetzt kein TURN für Android-WebRTC-Medienpfade.
- **Server-Uplink:** Beim Relay laufen die Medienströme über den Server
  (eingehend und ausgehend). Das begrenzt gleichzeitige Anrufe durch den
  Upload des Heimanschlusses, nicht nur durch die 100 Relay-Ports
  (`50101-50200`). LiveKit begrenzt standardmäßig auf 12 Relay-Allocations pro
  Nutzer (`turn.per_user_relay_allocation_limit`); bei Bedarf anpassen.
- **TLS-Zertifikat:** Das Tailscale-Zertifikat ist kurzlebig und muss (wie in
  `docs/RUNBOOK.md` §4 beschrieben) erneuert und LiveKit danach neu gestartet
  werden. Zertifikat und Key sind geheim zu behandeln.
- **Windows/LiveKit:** Die Meldung „Windows detected, capacity management is
  unavailable“ ist bekannt und für TURN unkritisch (`docs/NATIVE-LITE.md`
  §6.3). TURN wurde dort im Spike nicht getestet; ein realer Mobilfunk-Test
  bleibt nötig.
- **Logs/Secrets:** `livekit.yaml` enthält den LiveKit-Secret und liegt
  ACL-geschützt unter `C:\ProgramData\Nexus`; nicht in Repo oder Tickets
  kopieren.

## 7. Testplan (opt-in, schrittweise)

1. **Backup:** `native\config\livekit.yaml` nach
   `livekit.yaml.bak-<YYYYMMDD-HHMM>` kopieren; optional aktuelle
   Firewall-Regeln exportieren. Nur wenn der Stack nicht vom Manager mit
   TURN-Erzeugung verwaltet wird, die YAML anpassen; sonst Manager-Stand
   prüfen.
2. **Konfiguration anwenden:** TURN-Block (und ggf. TLS) setzen, Firewall-Regeln
   anwenden. LiveKit bzw. den Stack neu starten (Manager → Einzelne Dienste →
   LiveKit `restart`, oder Stack-Stop/Start nach `docs/RUNBOOK.md` §2).
3. **Logs prüfen:** `native\logs\livekit.log` auf den TURN-Start untersuchen:
   - `Starting TURN server` mit `turn.relay_range_start`/`relay_range_end`,
     `turn.portUDP` 3478 (und `turn.portTLS` 443 bei TLS);
   - `starting LiveKit server` mit `nodeIP` = Tailnet-IP des Servers;
   - keine Fehler zu `cert_file`/`key_file`/Bind.
4. **Listener/Regeln prüfen:**
   ```powershell
   Get-NetUDPEndpoint -LocalPort 3478 -ErrorAction SilentlyContinue
   Get-NetUDPEndpoint | Where-Object { $_.LocalPort -ge 50101 -and $_.LocalPort -le 50200 }  # belegte Relay-Ports
   Get-NetFirewallRule -DisplayName 'Nexus Native TURN*' | Format-Table DisplayName, Enabled, Action
   ```
5. **Anruf vom Mobilgerät (Gegenprobe Fernnetz):** Smartphone mit aktiver
   Tailscale-App, **WLAN aus**, Mobilfunk an; im Client mit dem Tailnet-Host
   anmelden und einen Anruf mit einem zweiten Teilnehmer (z. B. Windows-Client
   im Tailnet) starten. Erwartung: Verbindung steht, Audio in beide Richtungen.
6. **ICE-/Relay-Kandidaten prüfen:** Auf dem Desktop/Web-Client
   `chrome://webrtc-internals` (bzw. WebView2-Remote-Debugging) öffnen und in
   der `RTCPeerConnection` prüfen:
   - in der lokalen SDP/ICE-Kandidatenliste erscheint ein `relay`-Kandidat mit
     dem LiveKit-TURN-Host (`<TAILNET_HOST>`) bzw. der Tailnet-IP;
   - das ausgewählte Candidate-Pair (`selectedCandidatePair`) nutzt `relay`
     (bzw. auf Android über `chrome://inspect` vergleichbar prüfen);
   - parallel auf dem Server: während des Anrufs ist ein UDP-Listener/Port im
     Bereich `50101-50200` belegt (`Get-NetUDPEndpoint`), und im Log ist eine
     TURN-Allocation sichtbar.
   Hinweis: Bei direktem Pfad kann WebRTC den `relay`-Kandidaten sammeln, aber
   nicht auswählen; der Mobilfunk-Test mit deaktiviertem WLAN ist der
   entscheidende Nachweis.
7. **Gegenprobe ohne TURN:** TURN testweise deaktivieren (`enabled: false` bzw.
   Block entfernen, LiveKit neu starten) oder Smartphone-Tailscale trennen –
   Anruf im Mobilfunknetz schlägt erwartungsgemäß fehl; im WLAN bzw. mit
   Windows-Client im Tailnet funktioniert er weiter. Danach TURN wieder
   aktivieren und Schritt 3–6 wiederholen.
8. **TLS-Test (nur falls aktiviert):** Prüfen, ob der Client zusätzlich den
   `turns:`-Kandidaten auf Port 443 erhält und ein Anruf in einem Netz mit
   blockiertem UDP 3478 (z. B. restriktives WLAN) über TURN/TLS zustande
   kommt.

## 8. Rollback

1. Backup zurückspielen bzw. den `turn:`-Block entfernen oder
   `turn.enabled: false` setzen.
2. Falls eigene Firewall-Regeln angelegt wurden, diese entfernen:
   ```powershell
   Remove-NetFirewallRule -DisplayName 'Nexus Native TURN'
   Remove-NetFirewallRule -DisplayName 'Nexus Native TURN Relay'
   Remove-NetFirewallRule -DisplayName 'Nexus Native TURN TLS' -ErrorAction SilentlyContinue
   ```
3. Stack neu starten (`docs/RUNBOOK.md` §2). Danach prüfen:
   - `readyz` = 200;
   - `livekit.log` zeigt keinen `Starting TURN server`-Eintrag mehr;
   - kein UDP-Listener auf 3478;
   - Anruf im WLAN und über den Windows-Client funktioniert weiter.
4. **Manager-Hinweis:** Wird `livekit.yaml` vom Manager im Modus `tailscale`
   automatisch mit TURN erzeugt, bleibt eine manuelle Entfernung nicht
   bestehen – dann ist die Freigabe über die Manager-Konfiguration/Version
   bzw. einen Netzmodus-Wechsel zu steuern. Vor einem Modus-/Netzwechsel die
   Übersicht der Nexus-Firewall-Regeln in `docs/RUNBOOK.md` §8 beachten.

## 9. Gültigkeit / geprüfte Quellen

- `livekit-server.exe --version` → `1.13.11`;
- `livekit-server.exe help-verbose` (read-only) → Felder
  `turn.enabled`, `turn.domain`, `turn.udp_port`, `turn.tls_port`,
  `turn.cert_file`, `turn.key_file`, `turn.external_tls`,
  `turn.relay_range_start`, `turn.relay_range_end`, `turn.ttl_seconds`,
  `turn.per_user_relay_allocation_limit`, `turn.proxy_protocol` sind gültig;
- `services/livekit/livekit.prod.yaml` (kommentierte Feldvalidierung und
  Relay-Bereich) sowie `docs/DEPLOYMENT.md` §7/§12;
- Native-Ports und Schema: `docs/NATIVE-LITE.md` §2/§6.3 und
  `apps/manager/src-tauri/src/native.rs` (`LIVEKIT_*`-Konstanten,
  `render_livekit_with_lan`, `render_turn`);
- Firewall-Regeln im Tailnet: `apps/manager/src-tauri/src/firewall.rs`
  (`NATIVE_TURN_RULE`, `NATIVE_TURN_RELAY_RULE`, `NATIVE_TURN_TLS_RULE`);
- Docker/TURN-Umfang: `infra/docker-compose.prod.yml`,
  `infra/manager/docker-compose.manager.yml` (`LIVEKIT_TURN_ENABLED` nur im
  Public-Modus relevant; native nutzt eigene Konfiguration).

Alle Beispielwerte in diesem Dokument und in der YAML-Vorlage sind Platzhalter
oder generische Standardbereiche; es wurden keine Hostnamen, IP-Adressen,
Schlüssel oder Zertifikate des Betreibers übernommen.
