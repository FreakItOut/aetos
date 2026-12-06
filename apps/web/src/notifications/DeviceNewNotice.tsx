import type { ReactNode } from 'react';
import { Button } from '../components/ui';
import { CloseIcon, ShieldCheckIcon } from '../components/icons';
import { useT } from '../i18n/I18nProvider';
import type { NewDeviceAlert } from '../lib/deviceAlerts';

/**
 * Dezenter, schließbarer In-App-Hinweis auf ein neu angemeldetes Gerät.
 * Nur sichtbarer Tab; im Hintergrund übernimmt die System-Notification.
 */
export function DeviceNewNotice({
  device,
  onOpenDevices,
  onDismiss,
}: {
  device: NewDeviceAlert;
  onOpenDevices: () => void;
  onDismiss: () => void;
}): ReactNode {
  const t = useT();

  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-3 z-50 flex justify-center sm:inset-x-auto sm:right-4 sm:bottom-4 sm:justify-end">
      <div
        role="status"
        aria-live="polite"
        data-testid="device-new-notice"
        className="pointer-events-auto w-full max-w-sm rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3 shadow-lg"
      >
        <div className="flex items-start gap-2.5">
          <ShieldCheckIcon size={17} className="mt-0.5 shrink-0 text-nx-accent" />
          <p className="min-w-0 flex-1 text-sm leading-relaxed text-nx-text">
            {t('device.new.alert', { name: device.name, platform: device.platform })}
          </p>
          <button
            type="button"
            data-testid="device-new-dismiss"
            aria-label={t('common.close')}
            onClick={onDismiss}
            className="focus-ring -mt-0.5 shrink-0 rounded p-1 text-nx-muted transition-colors hover:text-nx-text"
          >
            <CloseIcon size={14} />
          </button>
        </div>
        <div className="mt-2 flex justify-end">
          <Button
            variant="ghost"
            data-testid="device-new-review"
            className="px-2.5 py-1.5 text-xs"
            onClick={onOpenDevices}
          >
            {t('device.new.review')}
          </Button>
        </div>
      </div>
    </div>
  );
}
