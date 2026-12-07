# Deployment — Nexus (Single-Host, Docker Compose)

> Ziel: **ein** Linux-Host mit Docker Compose, TLS über Caddy/ACME, LiveKit mit
> eingebautem TURN. Keine App-Änderungen nötig; alle Artefakte liegen unter
> `infra/`, `services/livekit/` und `scripts/`.

## 1. Architektur & Ports

```
Internet ──80/443──> caddy ──/api,/ws,/healthz──> api:8080
                        │──SPA (apps/web/dist)
                        └──rtc.<domain>─────────> livekit:7880
livekit: 7881/tcp, 50000-50100/udp (RTC), 3478/udp (TURN), 50101-50200/udp (TURN-Relay)
api ──> postgres:5432, redis:6379, seaweedfs:8333   (nur intern)
migrate (one-shot) ──> postgres
```

| Host-Port             | Dienst  | Zweck                             |
| --------------------- | ------- | --------------------------------- |
| `80/tcp`, `443/tcp`   | Caddy   | HTTP→HTTPS, SPA, API, WS, RTC-WSS |
| `7881/tcp`            | LiveKit | RTC-TCP-Fallback                  |
| `50000–50100/udp`     | LiveKit | WebRTC-Medien                     |
| `3478/udp`            | LiveKit | TURN/UDP                          |
| `50101–50200/udp`     | LiveKit | TURN-Relay-Allocations            |
| `5349/tcp` (optional) | LiveKit | TURN/TLS (siehe §9)               |

Postgres, Redis und SeaweedFS haben **keine** Host-Ports.

Compose-Projekt: `nexus-prod` (`infra/docker-compose.prod.yml`). Das Dev-File
`infra/docker-compose.yml` bleibt unverändert.

## 2. Voraussetzungen

- Linux-Host (2 vCPU/4 GB RAM Minimum), Docker Engine + Compose v2.
- DNS: `A`/`AAAA` für `app.<domain>`, `rtc.<domain>`, `turn.<domain>` → Host-IP.
- Firewall: nur 22/tcp (Admin), 80/tcp, 443/tcp, 7881/tcp, 50000-50100/udp,
  3478/udp, 50101-50200/udp (optional 5349/tcp) eingehend.
- Repo auf dem Host: `git clone … && cd "Chat Programm"` (o. ä.).
- `corepack enable` (pnpm aus `packageManager`).

## 3. Secrets erzeugen

```bash
cp .env.production.example .env.production
chmod 600 .env.production

# JWT-Schlüsselpaar (druckt beide JWKs)
corepack pnpm keys:generate

# 32-Byte-Schlüssel für ruhende Server-Secrets (TOTP)
openssl rand -base64 32

# LiveKit-Key/Secret (Secret ≥ 32 Zeichen, LiveKit-Anforderung)
docker run --rm livekit/livekit-server:v1.13.11 generate-keys

# DB-Passwort und Redis-Passwort (URL-sicher, ≥16 Zeichen)
openssl rand -hex 24
```

Werte in `.env.production` eintragen (JWKs **einzeilig**). Danach:

```bash
corepack pnpm deploy:check          # Exit 0 = produktionsreif
corepack pnpm deploy:check -- --env-file .env.production
```

`deploy:check` prüft u. a.: Domain/ACME-Mail, DB-/Redis-Passwort ≠ Dev-Default
und ≥ 16 Zeichen (nur URL-sichere Zeichen), JWT-Keys vorhanden/JSON,
`SECRETS_ENCRYPTION_KEY` = 32 Byte base64, LiveKit- und S3-Credentials ≠ Dev,
`PUBLIC_API_URL` = `https://app…` (Origin ohne Pfad), `LIVEKIT_URL` =
`wss://rtc…` (Origin ohne Pfad), optional `VITE_API_URL` = `…/api/v1`,
keine localhost-URLs. Zusätzlich wird `SESSION_COOKIE_DOMAIN` in Kombination
mit einem `__Host-`-Cookie abgelehnt.

**Datei-Transfer:** `S3_PUBLIC_ENDPOINT` auf die öffentliche App-Origin setzen
(`https://app…`, ohne Pfad). Caddy proxyt `/nexus-files/*` same-origin auf
SeaweedFS; die API signiert presigned PUT/GET gegen diese Origin (intern bleibt
`S3_ENDPOINT` für `HeadObject`). Fehlt der Wert, protokolliert die API beim Start
eine Warnung und presigned URLs zeigen auf den internen Endpoint — im Browser
über HTTPS blockiert (Mixed Content).

## 4. Web-Build & API-Image

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @nexus/web build          # -> apps/web/dist (read-only gemountet)

docker compose --env-file .env.production \
  -f infra/docker-compose.prod.yml build api     # Image: nexus-api:prod
```

Das API-Image (`apps/api/Dockerfile`, Kontext = Repo-Root) baut die API und die
Migration (`dist/migrate.js`) und deployt nur Prod-Dependencies (`pnpm deploy`).
Non-root (`uid 1001`), `HEALTHCHECK` auf `/healthz`.

Für den **Desktop-Release** gilt: Der Build ist **serverneutral** und enthält
keine API-Basis. Der Client fragt die Server-Adresse beim ersten Start ab
(`ServerSetupGate`) und speichert sie lokal. Optional lässt sich für eine eigene,
feste Auslieferung `VITE_API_URL` auf `…/api/v1` setzen (z. B.
`https://app.<domain>/api/v1`); `apps/desktop/scripts/build.mjs` prüft das
Format (Trailing Slash erlaubt, lokal `http://localhost:8080/api/v1`).

## 5. Start & Migrationen

```bash
docker compose --env-file .env.production -f infra/docker-compose.prod.yml up -d
```

Reihenfolge im Stack: `postgres`/`redis`/`seaweedfs` healthy → `storage-init`
(one-shot: legt den S3-Bucket idempotent an) und `migrate` (one-shot,
`restart: "no"`) → `api` healthy → `caddy`. `migrate` führt
`node dist/migrate.js` aus (`MIGRATIONS_DIR=/app/drizzle`); bei Fehler startet
die API **nicht** (`service_completed_successfully`).

Status/Logs:

```bash
docker compose --env-file .env.production -f infra/docker-compose.prod.yml ps
docker compose --env-file .env.production -f infra/docker-compose.prod.yml logs -f api migrate
```

## 6. Healthchecks & Smoke-Test

```bash
curl -fsS https://app.<domain>/healthz            # 200, {"status":"ok",...}
curl -fsS https://app.<domain>/readyz             # 200; prüft Postgres+Redis
curl -fsS https://rtc.<domain>/                   # LiveKit (HTTP, 200/404 je nach Route)
```

- `/healthz` = Liveness (Prozess läuft).
- `/readyz` = Readiness (Postgres + Redis erreichbar); 503 bei Degradation.

`PUBLIC_API_URL` ist die **Origin** ohne `/api/v1` (z. B.
`https://app.<domain>`); die API leitet daraus `wss://…/ws` ab. REST-Endpunkte
liegen unter `/api/v1/*`, WebSockets unter `/ws`.

Caddy-/API-Logs dürfen keine `error`-Einträge zeigen. CORS: Die API erlaubt
`https://app.<domain>` sowie `tauri://localhost`/`http://tauri.localhost` (Desktop).

### Cookies (wichtig)

Compose setzt `SESSION_COOKIE_NAME=__Host-nexus_refresh`. Die API erkennt den
`__Host-`-Präfix und setzt dann automatisch **`Path=/`**, `Secure`, `HttpOnly`,
`SameSite` und **kein `Domain`** (normale Cookie-Namen behalten den begrenzten
Pfad `/api/v1/auth`). Dadurch bleibt die stärkere `__Host-`-Härtung aktiv.
**`SESSION_COOKIE_DOMAIN` ist mit `__Host-` unzulässig** (deploy-check lehnt die
Kombination ab). Nach Login prüfen: `Set-Cookie` in DevTools, danach
`POST /auth/refresh`.

## 7. LiveKit / TURN prüfen

- Logs: `... livekit` zeigt `starting LiveKit server`, `turn server started`
  (UDP 3478) und die RTC-Ports 50000–50100/7881.
- TURN-Domain kommt aus `LIVEKIT_TURN_DOMAIN=turn.<domain>` (Env-Override der
  Config). UDP 3478 muss von außen erreichbar sein.
- Optionaler TURN-Test (auf einem Client mit `turnutils_uclient`):

```bash
turnutils_uclient -u <user> -w <pass> -p 3478 -y turn.<domain>
```

TURN-Relay: LiveKit nutzt für TURN-Relay-Allocations standardmäßig
**UDP 30000–40000**. Per `livekit-server help-verbose` (v1.13.11) belegt sind
`turn.relay_range_start` / `turn.relay_range_end` (bzw.
`LIVEKIT_TURN_RELAY_RANGE_START/END`) konfigurierbar. Die Prod-Config legt den
Relay-Bereich deshalb auf den schmalen, veröffentlichten Bereich
**50101–50200/udp** (`relay_range_start/end` in
`services/livekit/livekit.prod.yaml`); Compose mappt den Bereich 1:1 und die
Firewall muss ihn öffnen. Vorteil: nur 100 statt 10.001 Ports, keine
Kollision mit RTC (50000–50100). Im LiveKit-Log erscheint
`Starting TURN server {"turn.relay_range_start": 50101, "turn.relay_range_end": 50200}`.
Bei sehr vielen gleichzeitigen TURN-Relays ggf. Bereich vergrößern
(Compose + Firewall mitziehen).

### 7.1 TURN-TLS (optional, Port 5349)

1. Zertifikat für `turn.<domain>` besorgen (z. B. certbot mit Caddy-Webroot).
2. In `services/livekit/livekit.prod.yaml`:
   ```yaml
   turn:
     tls_port: 5349
     cert_file: /etc/livekit-certs/fullchain.pem
     key_file: /etc/livekit-certs/privkey.pem
   ```
3. Zertifikate read-only nach `/etc/livekit-certs` mounten und
   `- '5349:5349/tcp'` in den Compose-Ports ergänzen.
4. `docker compose … up -d livekit`; Logs auf `TLS listener` prüfen.
   Erneuerung: certbot-Hook + `docker compose restart livekit`.

## 8. Backups

| Was                 | Befehl / Ort                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| Postgres            | `docker compose exec -T postgres pg_dump -U nexus nexus \| gzip > backups/nexus-$(date +%F).sql.gz` |
| SeaweedFS (Dateien) | Volume `nexus-prod_seaweeddata` (`docker run --rm -v … -v $PWD/backups:/backup alpine tar czf …`)   |
| Caddy (TLS/ACME)    | Volume `nexus-prod_caddydata` + `caddyconfig`                                                       |
| Env/Secrets         | `.env.production` **offline** (Passwortmanager), nie ins Repo                                       |

- Backups verschlüsseln (z. B. `age`/GPG) und offsite lagern.
- Restore: Postgres-Dump in frische DB, SeaweedFS-Volume zurückspielen, Caddy-
  Volumes nur bei Zertifikatsproblemen.
- **Key-Backups der Nutzer** (Chat-Verlauf, `nexus-keybackup-*.json`) liegen nur
  beim Nutzer; Passphrase-Verlust = kein Backup. Der Server hat keine Kopie.

## 9. Upgrade & Rollback

```bash
# Vorher: DB-Backup (siehe §8) und aktuelle Images taggen
docker tag nexus-api:prod nexus-api:prev

git pull
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @nexus/web build
docker compose --env-file .env.production -f infra/docker-compose.prod.yml build api
docker compose --env-file .env.production -f infra/docker-compose.prod.yml up -d
```

- `migrate` läuft automatisch vor der API. Migrationen sind **vorwärts**;
  Rollback = altes Image (`nexus-api:prev`) + DB-Restore.
- Bei nur-Web-Änderungen genügt `corepack pnpm --filter @nexus/web build`;
  Caddy liefert das Verzeichnis sofort aus (kein Restart).
- Caddy-TLS erneuert ACME-Zertifikate automatisch; Caddy-Volume nicht löschen.

## 10. Logs & Monitoring

- `docker compose … logs -f --tail=200 api caddy livekit`
- `/readyz` in ein externes Monitoring (Uptime-Check alle 60 s) aufnehmen.
- Docker `HEALTHCHECK` markiert `api` unhealthy; Compose startet den Container
  bei `restart: unless-stopped` neu (kein Auto-Rollback).
- Keine Secrets in Logs; die API loggt keine Payloads/Klartexte.

## 11. Härtungs-Checkliste

- [ ] Nur Ports 80/443, 7881/tcp, 50000–50100/udp, 3478/udp, 50101–50200/udp
      (+ opt. 5349) offen.
- [ ] Postgres/Redis/SeaweedFS **nicht** von außen erreichbar (keine Host-Ports).
- [ ] Redis-Auth aktiv (`REDIS_PASSWORD`, URL-sicher, ≥16); Healthcheck nutzt `redis-cli -a`.
- [ ] Container: `no-new-privileges` überall; `cap_drop: ALL` für api/livekit/caddy
      (Caddy nur `NET_BIND_SERVICE`); SeaweedFS unverändert.
- [ ] CSP: `connect-src` nur `'self'` + App-Origin + RTC-WSS (kein `wss:`/`https:`-Wildcard).
- [ ] Keine Zertifikats-/Key-Dateien im Repo/Image (`*.pem/*.key/*.pfx/*.p12`, `infra/data/`).
- [ ] `.env.production` mode `600`, nicht im Git; Secrets ≠ Dev-Defaults.
- [ ] P3-Härtung: mittelfristig **Docker-Secrets** (Compose `secrets:`) oder externen
      Secret-Store statt `.env`-Datei verwenden; aktuell dokumentierter Restpunkt.
- [ ] `deploy:check` grün; `NODE_ENV=production`, `TRUST_PROXY=true`.
- [ ] `WEB_ORIGINS` nur App-Domain + Tauri-Origins; CORS-Preflight getestet.
- [ ] Refresh-Cookie: `Secure`, `SameSite`, `__Host-`-Pfadregel beachten (§6).
- [ ] `/readyz` extern überwacht; Backups getestet (Restore-Probe).
- [ ] Key-Backup-Hinweis an Nutzer: Passphrase + Datei sicher aufbewahren.
- [ ] Desktop-Release signiert (Authenticode): siehe `docs/RELEASE.md`
      (bzw. README, Abschnitt „Desktop-App installieren“).

## 12. LiveKit/TURN-Konfiguration (validiert)

Gegen `livekit/livekit-server:v1.13.11` geprüft (`help-verbose`): gültige Felder
sind `turn.enabled`, `turn.domain`, `turn.udp_port`, `turn.tls_port`,
`turn.cert_file`, `turn.key_file`, `turn.external_tls`; Keys kommen über
`--keys`/`LIVEKIT_KEYS`. Die Prod-Config setzt `use_external_ip: true`; bei
NAT/Cloud kann `NODE_IP` die öffentliche IP erzwingen.
