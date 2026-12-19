import type { ReactNode } from 'react';
import { Button } from './ui';
import { Icon } from './icons';
import { useAppUpdate } from '../lib/appUpdate';

/**
 * Dezenter globaler Hinweis bei verfügbarem App-Update. Erscheint nur, wenn
 * der stille Start-Check (oder eine manuelle Suche) eine neuere Version
 * gefunden hat; Installation bleibt bewusst der Bestätigung in der Karte
 * vorbehalten, „Details“ springt zur bestehenden Update-Karte.
 */
export function AppUpdateBanner({ onOpenDetails }: { onOpenDetails: () => void }): ReactNode {
  const { phase, update, bannerDismissed, dismissBanner } = useAppUpdate();
  if (bannerDismissed || phase !== 'available' || update === null) return null;

  return (
    <section
      className="app-update-banner"
      role="region"
      aria-label="App-Update"
      aria-live="polite"
      data-testid="app-update-banner"
    >
      <span className="app-update-banner-icon" aria-hidden="true">
        <Icon name="updates" />
      </span>
      <p className="app-update-banner-text">
        Update verfügbar: <strong>{update.version}</strong>
      </p>
      <div className="app-update-banner-actions">
        <Button
          variant="secondary"
          data-testid="app-update-details"
          onClick={onOpenDetails}
        >
          Details
        </Button>
        <Button variant="ghost" data-testid="app-update-later" onClick={dismissBanner}>
          Später
        </Button>
      </div>
    </section>
  );
}
