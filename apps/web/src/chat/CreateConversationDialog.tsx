import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Input } from '../components/ui';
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="card w-full max-w-md p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-zinc-100">
            {t('conversation.create.title')}
          </h2>
          <button type="button" onClick={onClose} className="focus-ring rounded px-2 py-1 text-zinc-400 hover:text-zinc-200">
            ✕
          </button>
        </header>

        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="flex gap-1 rounded-lg bg-white/5 p-1">
            {(['dm', 'group'] as const).map((value) => (
              <button
                key={value}
                type="button"
                data-testid={value === 'dm' ? 'conversation-dm' : undefined}
                onClick={() => setKind(value)}
                className={`focus-ring flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  kind === value ? 'bg-indigo-500 text-white' : 'text-zinc-300 hover:bg-white/5'
                }`}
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
