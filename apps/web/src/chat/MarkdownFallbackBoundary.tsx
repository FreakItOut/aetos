import { Component, type ReactNode } from 'react';

interface MarkdownFallbackBoundaryProps {
  /** Klartext-Fallback, wenn Chart/Lazy-Chunk nicht verfügbar ist. */
  fallback: ReactNode;
  children: ReactNode;
}

interface MarkdownFallbackBoundaryState {
  failed: boolean;
}

/**
 * Fehler-Boundary um das lazy geladene Markdown (`MessageMarkdown`).
 *
 * Offline schlägt `import('./MessageMarkdown')` mit
 * „Failed to fetch dynamically imported module" fehl (der Chunk ist nicht im
 * Cache). Ohne Boundary würde das den ganzen Chat crashen. Stattdessen zeigen
 * wir den Nachrichtentext als Klartext — lesbar, ohne Markdown-Rendering.
 *
 * Der Zustand wird bei neuem `resetKey` (z. B. andere Nachricht) zurückgesetzt,
 * damit ein einmaliger Chunk-Fehler nicht dauerhaft das Rendering blockiert.
 */
export class MarkdownFallbackBoundary extends Component<
  MarkdownFallbackBoundaryProps & { resetKey?: string | undefined },
  MarkdownFallbackBoundaryState
> {
  constructor(props: MarkdownFallbackBoundaryProps & { resetKey?: string | undefined }) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): MarkdownFallbackBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: Error): void {
    // Chunk-Load-Fehler sind erwartbar (offline); nur debuggen, kein Crash.
    console.warn('[nexus] Markdown-Ansicht nicht verfügbar, Klartext-Fallback:', error.message);
  }

  override componentDidUpdate(prev: MarkdownFallbackBoundaryProps & { resetKey?: string }): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  override render(): ReactNode {
    if (this.state.failed) return this.props.fallback;
    return this.props.children;
  }
}
