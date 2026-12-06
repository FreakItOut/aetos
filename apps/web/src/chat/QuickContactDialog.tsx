import { useState, type FormEvent, type ReactNode } from 'react';
import { Button, Input } from '../components/ui';
import { CloseIcon } from '../components/icons';
import { CONTACT_NAME_MAX, CONTACT_NOTE_MAX, saveContact } from '../lib/contacts';
import { useT } from '../i18n/I18nProvider';

/**
 * „Aus Chat hinzufügen": legt den Gesprächspartner als lokalen Kontakt an
 * (Handle vorbelegt). Rein lokal, kein Server-Aufruf.
 */
export function QuickContactDialog({
  handle,
  displayName,
  onClose,
  onSaved,
}: {
  handle: string;
  displayName: string;
  onClose: () => void;
  onSaved?: ((name: string) => void) | undefined;
}): ReactNode {
  const t = useT();
  const [alias, setAlias] = useState(displayName);
  const [note, setNote] = useState('');

  function submit(event: FormEvent): void {
    event.preventDefault();
    const name = alias.trim();
    saveContact({ handle, alias: name, note });
    onSaved?.(name !== '' ? name : `@${handle}`);
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-nx-overlay p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('contacts.addFromChat')}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="nx-card w-full max-w-sm p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-nx-text">{t('contacts.addFromChat')}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="focus-ring grid size-10 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
          >
            <CloseIcon size={17} />
          </button>
        </header>
        <form onSubmit={submit} className="space-y-3">
          <p className="text-xs text-nx-muted">@{handle}</p>
          <Input
            label={t('contacts.form.alias')}
            value={alias}
            onChange={(event) => setAlias(event.target.value)}
            maxLength={CONTACT_NAME_MAX}
            data-testid="quick-contact-alias"
          />
          <label className="block space-y-1.5">
            <span className="nx-label">{t('contacts.form.note')}</span>
            <textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={CONTACT_NOTE_MAX}
              rows={2}
              placeholder={t('contacts.form.notePlaceholder')}
              className="nx-input focus-ring resize-none"
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" data-testid="quick-contact-save">
              {t('common.save')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
