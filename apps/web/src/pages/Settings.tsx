import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Device, PasskeySummary, SessionInfo } from '@nexus/protocol';
import { useAuth } from '../auth/AuthProvider';
import { useE2EE } from '../e2ee/E2EEProvider';
import { KeyBackupActions } from '../e2ee/KeyBackupActions';
import { ResetE2EEAction } from '../e2ee/ResetE2EEAction';
import { apiClient } from '../lib/client';
import { Alert, Badge, Button, Card, Input } from '../components/ui';
import { ServerSettings } from '../components/ServerSettings';
import { NotificationSettings } from '../components/NotificationSettings';
import { PushSettings } from '../notifications/PushSettings';

export function SettingsPage(): ReactNode {
  const { profile, reloadProfile } = useAuth();

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [totpSetup, setTotpSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const [nextSessions, nextDevices, nextPasskeys] = await Promise.all([
        apiClient.sessions(),
        apiClient.devices(),
        apiClient.passkeys(),
      ]);
      setSessions(nextSessions);
      setDevices(nextDevices);
      setPasskeys(nextPasskeys);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Daten konnten nicht geladen werden.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function withBusy(key: string, action: () => Promise<void>): Promise<void> {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Aktion fehlgeschlagen.');
    } finally {
      setBusy(null);
    }
  }

  const otherSessionCount = sessions.filter((session) => !session.current).length;

  return (
    <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-6 px-4 py-8">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">Einstellungen</h1>
          <p className="text-sm text-zinc-400">Sitzungen, Geräte und Sicherheit verwalten</p>
        </div>
        <Link to="/">
          <Button variant="ghost">Zurück</Button>
        </Link>
      </header>

      {error ? <Alert>{error}</Alert> : null}
      {notice ? (
        <Alert tone="success">
          <span data-testid="settings-notice">{notice}</span>
        </Alert>
      ) : null}

      <ChatKeysCard />

      <NotificationSettings />

      <PushSettings />

      <ServerSettings variant="settings" />

      <Card
        title="Aktive Sitzungen"
        description="Jede Anmeldung ist eine eigene Sitzung. Beenden wirkt sofort — auch auf verbundene WebSockets."
      >
        <ul className="divide-y divide-white/5">
          {sessions.length === 0 ? (
            <li className="py-3 text-sm text-zinc-500">Keine aktiven Sitzungen geladen.</li>
          ) : null}
          {sessions.map((session) => (
            <li key={session.id} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-zinc-100">
                    {session.deviceName ?? 'Unbekanntes Gerät'}
                  </span>
                  {session.current ? <Badge tone="brand">Diese Sitzung</Badge> : null}
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {session.platform ?? 'unknown'} · gestartet{' '}
                  {new Date(session.createdAt).toLocaleString('de-DE')}
                  {session.lastUsedAt
                    ? ` · zuletzt ${new Date(session.lastUsedAt).toLocaleString('de-DE')}`
                    : ''}
                </p>
              </div>
              {session.current ? null : (
                <Button
                  variant="danger"
                  pending={busy === `session:${session.id}`}
                  onClick={() =>
                    void withBusy(`session:${session.id}`, async () => {
                      await apiClient.revokeSession(session.id);
                      await load();
                    })
                  }
                >
                  Beenden
                </Button>
              )}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-4">
          <p className="text-xs text-zinc-500">
            {otherSessionCount === 0
              ? 'Keine weiteren Sitzungen aktiv.'
              : `${otherSessionCount} weitere ${otherSessionCount === 1 ? 'Sitzung' : 'Sitzungen'} würden abgemeldet.`}
          </p>
          <Button
            variant="danger"
            data-testid="sessions-revoke-others"
            pending={busy === 'sessions:revoke-others'}
            disabled={otherSessionCount === 0}
            onClick={() =>
              void withBusy('sessions:revoke-others', async () => {
                const confirmed = window.confirm(
                  `Alle anderen Sitzungen (${otherSessionCount}) abmelden? Die aktuelle Sitzung bleibt angemeldet.`,
                );
                if (!confirmed) return;
                const { revoked } = await apiClient.revokeOtherSessions();
                await load();
                setNotice(
                  revoked === 1
                    ? '1 weitere Sitzung wurde abgemeldet. Diese Sitzung bleibt aktiv.'
                    : `${revoked} weitere Sitzungen wurden abgemeldet. Diese Sitzung bleibt aktiv.`,
                );
              })
            }
          >
            Alle anderen Sitzungen abmelden
          </Button>
        </div>
      </Card>

      <Card
        title="Geräte"
        description="Geräte bündeln Sitzungen. Ein widerrufenes Gerät muss sich neu anmelden; die lokale E2EE-Identität auf diesem Gerät bleibt davon unberührt."
      >
        <ul className="divide-y divide-white/5">
          {devices.map((device) => (
            <li key={device.id} className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-zinc-100">{device.name}</span>
                  {device.revokedAt ? <Badge tone="neutral">Widerrufen</Badge> : null}
                </div>
                <p className="text-xs text-zinc-500">
                  {device.platform}
                  {device.lastSeenAt
                    ? ` · zuletzt aktiv ${new Date(device.lastSeenAt).toLocaleString('de-DE')}`
                    : ''}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  pending={busy === `rename:${device.id}`}
                  onClick={() =>
                    void withBusy(`rename:${device.id}`, async () => {
                      const name = window.prompt('Neuer Gerätename', device.name);
                      if (!name) return;
                      await apiClient.renameDevice(device.id, name.trim());
                      await load();
                    })
                  }
                >
                  Umbenennen
                </Button>
                {device.revokedAt ? null : (
                  <Button
                    variant="danger"
                    pending={busy === `device:${device.id}`}
                    onClick={() =>
                      void withBusy(`device:${device.id}`, async () => {
                        await apiClient.revokeDevice(device.id);
                        await load();
                      })
                    }
                  >
                    Widerrufen
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <Card
        title="Zwei-Faktor-Authentifizierung (TOTP)"
        description="Sechsstellige Codes aus einer Authenticator-App plus Einmal-Recovery-Codes."
        actions={profile?.totpEnabled ? <Badge tone="success">Aktiv</Badge> : <Badge>Aus</Badge>}
      >
        {recoveryCodes ? (
          <div className="space-y-3">
            <Alert tone="success">
              TOTP aktiviert. Bewahre diese Recovery-Codes sicher auf — sie werden nur jetzt
              angezeigt.
            </Alert>
            <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-zinc-200">
              {recoveryCodes.map((code) => (
                <li key={code} className="rounded-md bg-white/5 px-2 py-1 text-center">
                  {code}
                </li>
              ))}
            </ul>
            <Button variant="ghost" onClick={() => setRecoveryCodes(null)}>
              Verstanden
            </Button>
          </div>
        ) : totpSetup ? (
          <div className="space-y-4">
            <p className="text-sm text-zinc-300">
              Scanne den QR-Code (oder gib das Secret manuell ein) und bestätige mit dem aktuellen
              Code.
            </p>
            <div className="flex flex-wrap items-start gap-4">
              <img
                src={totpSetup.qrDataUrl}
                alt="TOTP-QR-Code"
                className="size-40 rounded-lg border border-white/10"
              />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs tracking-wide text-zinc-500 uppercase">Secret</p>
                <code className="block truncate rounded-md bg-white/5 px-2 py-1 font-mono text-xs text-zinc-200">
                  {totpSetup.secret}
                </code>
                <Input
                  label="Code"
                  value={totpCode}
                  onChange={(event) => setTotpCode(event.target.value)}
                  placeholder="123456"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                />
                <Button
                  pending={busy === 'totp-enable'}
                  onClick={() =>
                    void withBusy('totp-enable', async () => {
                      const result = await apiClient.totpEnable(totpCode.trim());
                      setRecoveryCodes(result.recoveryCodes);
                      setTotpSetup(null);
                      setTotpCode('');
                      await reloadProfile();
                    })
                  }
                >
                  Aktivieren
                </Button>
              </div>
            </div>
          </div>
        ) : profile?.totpEnabled ? (
          <TOTPDisable
            busy={busy === 'totp-disable'}
            onDisable={(code) =>
              void withBusy('totp-disable', async () => {
                await apiClient.totpDisable(code);
                await reloadProfile();
              })
            }
          />
        ) : (
          <Button
            pending={busy === 'totp-setup'}
            onClick={() =>
              void withBusy('totp-setup', async () => {
                const setup = await apiClient.totpSetup();
                setTotpSetup({ secret: setup.secret, qrDataUrl: setup.qrDataUrl });
              })
            }
          >
            TOTP einrichten
          </Button>
        )}
      </Card>

      <Card
        title="Passkeys"
        description="Anmeldung per Fingerabdruck, Gesicht oder Sicherheitsschlüssel (WebAuthn) — auch ohne Passwort."
      >
        <ul className="mb-4 divide-y divide-white/5">
          {passkeys.length === 0 ? (
            <li className="py-3 text-sm text-zinc-500">Noch keine Passkeys registriert.</li>
          ) : null}
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-4 py-3">
              <div>
                <p className="text-sm font-medium text-zinc-100">{passkey.name ?? 'Passkey'}</p>
                <p className="text-xs text-zinc-500">
                  angelegt {new Date(passkey.createdAt).toLocaleString('de-DE')}
                </p>
              </div>
              <Button
                variant="danger"
                pending={busy === `passkey:${passkey.id}`}
                onClick={() =>
                  void withBusy(`passkey:${passkey.id}`, async () => {
                    await apiClient.deletePasskey(passkey.id);
                    await load();
                  })
                }
              >
                Entfernen
              </Button>
            </li>
          ))}
        </ul>
        <Button
          variant="ghost"
          pending={busy === 'passkey-add'}
          onClick={() =>
            void withBusy('passkey-add', async () => {
              const options = await apiClient.passkeyRegisterOptions();
              const { startRegistration } = await import('@simplewebauthn/browser');
              const response = await startRegistration({ optionsJSON: options as never });
              await apiClient.passkeyRegisterVerify(
                response,
                `Passkey ${new Date().toLocaleDateString('de-DE')}`,
              );
              await load();
              await reloadProfile();
            })
          }
        >
          Passkey hinzufügen
        </Button>
      </Card>
    </div>
  );
}

/** Eintrag „Chat-Schlüssel": Fingerprint + „Sperren". */
function ChatKeysCard(): ReactNode {
  const { status, fingerprint, lock, resetLocalData } = useE2EE();
  return (
    <Card
      title="Chat-Schlüssel"
      description="Ende-zu-Ende-Verschlüsselung. Schlüssel liegen verschlüsselt auf diesem Gerät."
      actions={
        status === 'ready' ? <Badge tone="success">Entsperrt</Badge> : <Badge>Gesperrt</Badge>
      }
    >
      <div className="space-y-3">
        <div>
          <p className="text-xs tracking-wide text-zinc-500 uppercase">Fingerprint</p>
          <code className="mt-1 block break-all rounded-md bg-white/5 px-2 py-1 font-mono text-xs text-zinc-200">
            {fingerprint ?? '—'}
          </code>
        </div>
        <div className="flex justify-end">
          <Button variant="ghost" disabled={status !== 'ready'} onClick={lock}>
            Sperren
          </Button>
        </div>
        <p className="text-xs text-zinc-500">
          „Sperren" verwirft die entsperrte Instanz im Speicher; IndexedDB bleibt verschlüsselt. Zum
          Entsperren die Passphrase erneut eingeben.
        </p>

        <KeyBackupActions />

        <div className="space-y-2 border-t border-rose-400/20 pt-3">
          <p className="text-xs font-semibold tracking-wide text-rose-300 uppercase">
            Gefahrenzone
          </p>
          <p className="text-xs text-zinc-500">
            Löscht den lokalen verschlüsselten Schlüsselspeicher und den Salt auf diesem Gerät. Der
            bisherige Verlauf ist danach hier nicht mehr lesbar; Server-Ciphertext bleibt bestehen.
          </p>
          <ResetE2EEAction
            onReset={async () => {
              await resetLocalData();
              window.location.reload();
            }}
          />
        </div>
      </div>
    </Card>
  );
}

function TOTPDisable({
  busy,
  onDisable,
}: {
  busy: boolean;
  onDisable: (code: string) => void;
}): ReactNode {
  const [code, setCode] = useState('');
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="w-40">
        <Input
          label="Code zum Deaktivieren"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="123456"
          inputMode="numeric"
        />
      </div>
      <Button variant="danger" pending={busy} onClick={() => onDisable(code.trim())}>
        TOTP deaktivieren
      </Button>
    </div>
  );
}
