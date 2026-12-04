import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '../components/ui';
import { readStoredLanguage, translate } from '../i18n/I18nProvider';

interface BoundaryProps {
  onEndCall: () => void;
  children: ReactNode;
}

interface BoundaryState {
  failed: boolean;
}

/**
 * Fehler-Boundary für das lazy geladene `CallOverlay`. Schlägt der Chunk-Load
 * (oder das Rendern) fehl, bleibt der Call aktiv — der Nutzer muss ihn hier
 * trotzdem beenden können. Die Meldung ist ein nicht-blockierender Toast,
 * damit der Chat bedienbar bleibt.
 */
export class CallOverlayBoundary extends Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[nexus] Call-Ansicht konnte nicht geladen werden:', error, info);
  }

  override render(): ReactNode {
    if (this.state.failed) {
      const language = readStoredLanguage();
      return (
        <div
          className="fixed right-4 bottom-4 z-50 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-nx-danger-border bg-nx-surface/95 p-3 text-nx-text shadow-[var(--nx-shadow-pop)] backdrop-blur"
          role="alert"
          aria-label={translate(language, 'call.sidebar')}
        >
          <h2 className="text-sm font-semibold text-nx-text">
            {translate(language, 'call.loadFailedTitle')}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-nx-muted">
            {translate(language, 'call.loadFailedBody')}
          </p>
          <div className="mt-2.5 flex justify-end">
            <Button variant="danger" className="px-2.5 py-1.5 text-xs" onClick={() => this.props.onEndCall()}>
              {translate(language, 'call.end')}
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Sichtbarer, nicht-blockierender Suspense-Fallback, solange das Overlay-Chunk lädt. */
export function CallLoadingNotice(): ReactNode {
  const language = readStoredLanguage();
  return (
    <div
      className="fixed right-4 bottom-4 z-50 flex items-center gap-2 rounded-lg border border-nx-border bg-nx-surface/95 px-3 py-2 text-xs text-nx-muted shadow-[var(--nx-shadow-card)] backdrop-blur"
      role="status"
      aria-live="polite"
    >
      <span className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
      {translate(language, 'call.loading')}
    </div>
  );
}
