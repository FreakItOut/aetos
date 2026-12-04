import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Input } from '../components/ui';
import { CloseIcon } from '../components/icons';
import { useT } from '../i18n/I18nProvider';

/** Erstellen-Modal: Handles komma-separiert; DM oder Gruppe mit Titel. */
export function CreateConversationDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: { kind: 'dm' | 'group'; memberHandles: string[]; title?: string | undefined }) => Promise<void>;
}): ReactNode {
  const t = useT();
  const [kind, setKind] = useState<'dm' | 'group'>('dm');
  const [handles, setHandles] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function parseHandles(raw: string): string[] {
    return raw
      .split(',')
      .map((part) => part.trim().replace(/^@/, ''))
      .filter((part) => part !== '');
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const memberHandles = parseHandles(handles);
    if (memberHandles.length === 0) {
      setError(t('conversation.create.error.noHandle'));
      return;
    }
    if (kind === 'dm' && memberHandles.length !== 1) {
      setError(t('conversation.create.error.dmMembers'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate({
        kind,
        memberHandles,
        ...(kind === 'group' && title.trim() !== '' ? { title: title.trim() } : {}),
      });
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : t('conversation.create.error.failed'),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-nx-overlay p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="nx-card w-full max-w-md p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-nx-text">
            {t('conversation.create.title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="focus-ring grid size-10 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
          >
            <CloseIcon size={17} />
          </button>
        </header>

        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="nx-segmented">
            {(['dm', 'group'] as const).map((value) => (
              <button
                key={value}
                type="button"
                data-testid={value === 'dm' ? 'conversation-dm' : undefined}
                onClick={() => setKind(value)}
                aria-pressed={kind === value}
                className={`nx-segment focus-ring ${kind === value ? 'is-active' : ''}`}
              >
                {value === 'dm' ? t('conversation.create.dm') : t('conversation.create.group')}
              </button>
            ))}
          </div>

          <Input
            data-testid="conversation-handles"
            label={
              kind === 'dm'
                ? t('conversation.create.handle')
                : t('conversation.create.handles')
            }
            placeholder={
              kind === 'dm'
                ? t('conversation.create.placeholderDm')
                : t('conversation.create.placeholderGroup')
            }
            value={handles}
            onChange={(event) => setHandles(event.target.value)}
            required
            disabled={busy}
          />

          {kind === 'group' ? (
            <Input
              label={t('conversation.create.titleLabel')}
              placeholder={t('conversation.create.titlePlaceholder')}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={80}
              disabled={busy}
            />
          ) : null}

          {error ? <Alert>{error}</Alert> : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button data-testid="conversation-submit" type="submit" pending={busy}>
              {t('conversation.create.submit')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
