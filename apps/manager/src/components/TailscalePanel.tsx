import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { installTailscale, tailscaleCert, tailscaleStatus, type TailscaleStatus } from '../lib/ipc';
import { Alert, Button, Field, StatusRow, Toggle, type Lamp } from './ui';
import { isTailnetIpv4 } from '../lib/wizard';

export interface TailscaleValues {
  host: string;
  ip: string;
  useCert: boolean;
}

export interface TailscalePanelProps {
  value: TailscaleValues;
  onChange: (patch: Partial<TailscaleValues>) => void;
  hostError?: string | undefined;
  allowNonTailscaleIp?: boolean | undefined;
}

function lampFor(ok: boolean | null, warn = false): Lamp {
  if (ok === null) return 'idle';
  return ok ? 'ok' : warn ? 'warn' : 'bad';
}

export function TailscalePanel({ value, onChange, hostError, allowNonTailscaleIp = false }: TailscalePanelProps): ReactNode {
  const [status, setStatus] = useState<TailscaleStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [certBusy, setCertBusy] = useState(false);
  const [certResult, setCertResult] = useState<{ ok: boolean; message: string; paths: string[] } | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setStatus(await tailscaleStatus());
      setStatusError(null);
    } catch (cause) {
      setStatusError(
        `${cause instanceof Error ? cause.message : 'Tailscale-Status nicht lesbar.'} Was tun? Tailscale-Installation prüfen und erneut versuchen.`,
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (status === null) return;
    if (value.host === '' && status.hostname !== null) onChange({ host: status.hostname });
    if (value.ip === '' && status.ipv4 !== null) onChange({ ip: status.ipv4 });
    // Nur beim ersten Statuswechsel vorbelegen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  async function runInstall(): Promise<void> {
    setInstalling(true);
    setStatusError(null);
    try {
      await installTailscale();
      await refresh();
    } catch (cause) {
      setStatusError(
        `${cause instanceof Error ? cause.message : 'Installation fehlgeschlagen.'} Was tun? Bestätige die UAC-Abfrage und starte die Installation erneut.`,
      );
    } finally {
      setInstalling(false);
    }
  }

  async function runCert(): Promise<void> {
    setCertBusy(true);
    setCertResult(null);
    try {
      const result = await tailscaleCert();
      setCertResult({
        ok: result.ok,
        message: result.message,
        paths: [result.certPath, result.keyPath].filter((path): path is string => typeof path === 'string'),
      });
    } catch (cause) {
      setCertResult({
        ok: false,
        message: `${cause instanceof Error ? cause.message : 'Zertifikat konnte nicht geholt werden.'} Was tun? HTTPS in der Tailscale-Admin-Konsole aktivieren.`,
        paths: [],
      });
    } finally {
      setCertBusy(false);
    }
  }

  return (
    <div className="stack" data-testid="tailscale-panel">
      {statusError !== null ? <Alert>{statusError}</Alert> : null}
      <div className="grid" data-testid="tailscale-status" data-installed={status?.installed ?? false}>
        <StatusRow
          label="Tailscale"
          lamp={lampFor(status?.installed ?? null)}
          detail={status === null ? 'wird geprüft …' : status.installed ? 'installiert' : 'nicht installiert'}
        />
        <StatusRow
          label="Dienst"
          lamp={lampFor(status?.running ?? null, status?.installed === true)}
          detail={status?.running ? 'läuft' : 'gestoppt'}
        />
        <StatusRow label="MagicDNS" lamp={lampFor(status?.hostname ? true : null)} detail={status?.hostname ?? '—'} />
        <StatusRow label="IPv4" lamp={lampFor(status?.ipv4 ? true : null)} detail={status?.ipv4 ?? '—'} />
        <StatusRow
          label="HTTPS"
          lamp={lampFor(status?.httpsEnabled ?? null, status?.httpsEnabled === false)}
          detail={status?.httpsEnabled === null ? 'unbekannt' : status?.httpsEnabled ? 'aktiviert' : 'deaktiviert'}
        />
      </div>

      {status !== null && !status.installed ? (
        <div className="stack">
          <Button data-testid="install-tailscale" pending={installing} onClick={() => void runInstall()}>
            Tailscale installieren
          </Button>
          <Alert tone="info">
            Windows fragt nach Administrator-Rechten (UAC). Nach der Installation ggf. mit dem
            Tailscale-Konto anmelden.
          </Alert>
        </div>
      ) : null}

      <div className="grid grid-2">
        <Field
          label="MagicDNS oder IP"
          data-testid="tailscale-host"
          value={value.host}
          error={hostError}
          placeholder="server.tailnet.ts.net"
          onChange={(event) => onChange({ host: event.target.value })}
        />
        <Field
          label="Tailscale-IPv4 (optional, auto)"
          data-testid="tailscale-ip"
          value={value.ip}
          placeholder="100.x.y.z"
          onChange={(event) => onChange({ ip: event.target.value })}
        />
      </div>

      {value.ip.trim() !== '' && !isTailnetIpv4(value.ip) ? (
        allowNonTailscaleIp ? (
          <Alert tone="info">
            Testmodus: Nicht-Tailnet-Adressen sind erlaubt; der Server ist damit nicht privat
            erreichbar.
          </Alert>
        ) : (
          <Alert tone="warning">
            Keine Tailnet-Adresse (100.64.0.0/10) — der Server wäre nicht privat erreichbar.
          </Alert>
        )
      ) : null}

      <Toggle
        testId="tailscale-use-cert"
        label="Tailscale-Zertifikat verwenden"
        checked={value.useCert}
        onChange={(checked) => onChange({ useCert: checked })}
      />
      <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
        <Button
          data-testid="tailscale-cert"
          variant="secondary"
          pending={certBusy}
          disabled={!value.useCert}
          onClick={() => void runCert()}
        >
          Zertifikat holen
        </Button>
      </div>
      {certResult !== null ? (
        <Alert tone={certResult.ok ? 'success' : 'error'}>
          <div className="stack">
            <p data-testid="tailscale-cert-result">{certResult.message}</p>
            {certResult.paths.map((path) => (
              <span className="mono" key={path}>
                {path}
              </span>
            ))}
          </div>
        </Alert>
      ) : null}
      <Alert tone="info">
        HTTPS in der Tailscale-Admin-Konsole aktivieren; sonst eigenes CA-Zertifikat (wie LAN).
      </Alert>
      {!value.useCert ? (
        <Alert tone="warning">
          Eigene CA — Zertifikat auf den Geräten vertrauen (wie LAN).
        </Alert>
      ) : null}
    </div>
  );
}
