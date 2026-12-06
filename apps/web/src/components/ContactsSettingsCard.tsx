import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import {
  CONTACT_NAME_MAX,
  CONTACT_NOTE_MAX,
  deleteContact,
  saveContact,
  toggleContactFavorite,
  useContacts,
  type Contact,
} from '../lib/contacts';
import { Alert, Button, Input } from '../components/ui';
import { CloseIcon, PencilIcon, PlusIcon, StarIcon, UsersIcon } from '../components/icons';
import { useT } from '../i18n/I18nProvider';

/**
 * Adressbuch-Verwaltung (lokal): Spitzname, Notiz, Favorit.
 *
 * Kein Server-Aufruf — Kontakte sind eine Sicht dieses Geräts. Genau deshalb
 * steht hier auch der Hinweis, dass sie nicht synchronisiert werden.
 */
export function ContactsSettingsCard(): ReactNode {
  const t = useT();
  const contacts = useContacts();
  const [editing, setEditing] = useState<Contact | 'new' | null>(null);
  const [handle, setHandle] = useState('');
  const [alias, setAlias] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const sorted = useMemo(
    () =>
      [...contacts].sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
        return (a.alias || a.handle).localeCompare(b.alias || b.handle);
      }),
    [contacts],
  );

  function openNew(): void {
    setEditing('new');
    setHandle('');
    setAlias('');
    setNote('');
    setError(null);
  }

  function openEdit(contact: Contact): void {
    setEditing(contact);
    setHandle(contact.handle);
    setAlias(contact.alias);
    setNote(contact.note);
    setError(null);
  }

  function close(): void {
    setEditing(null);
    setError(null);
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    const normalized = handle.trim().replace(/^@+/, '');
    if (normalized === '') {
      setError(t('contacts.error.handleRequired'));
      return;
    }
    if (!/^[a-z0-9._-]{3,32}$/i.test(normalized)) {
      setError(t('contacts.error.handleInvalid'));
      return;
    }
    if (alias.trim() === '' && note.trim() === '') {
      setError(t('contacts.error.empty'));
      return;
    }
    saveContact({ handle: normalized, alias, note });
    close();
  }

  return (
    <div className="space-y-3" data-testid="contacts-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold tracking-wide text-nx-muted uppercase">
          <UsersIcon size={15} />
          {t('contacts.title', { count: contacts.length })}
        </h3>
        <Button
          variant="ghost"
          data-testid="contacts-add"
          className="px-2.5 py-1 text-xs"
          onClick={openNew}
        >
          <PlusIcon size={14} />
          {t('contacts.add')}
        </Button>
      </div>
      <p className="text-xs leading-relaxed text-nx-muted">{t('contacts.hint')}</p>

      {editing !== null ? (
        <form
          onSubmit={submit}
          className="space-y-2 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3"
        >
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-nx-text">
              {editing === 'new' ? t('contacts.form.new') : t('contacts.form.edit')}
            </p>
            <button
              type="button"
              onClick={close}
              aria-label={t('common.close')}
              className="focus-ring grid size-8 place-items-center rounded-lg text-nx-muted hover:bg-nx-surface-3 hover:text-nx-text"
            >
              <CloseIcon size={14} />
            </button>
          </div>
          <Input
            label={t('contacts.form.handle')}
            placeholder="@alice"
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            disabled={editing !== 'new'}
            maxLength={33}
          />
          <Input
            label={t('contacts.form.alias')}
            placeholder={t('contacts.form.aliasPlaceholder')}
            value={alias}
            onChange={(event) => setAlias(event.target.value)}
            maxLength={CONTACT_NAME_MAX}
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
          {error !== null ? <Alert>{error}</Alert> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" data-testid="contacts-save">
              {t('common.save')}
            </Button>
          </div>
        </form>
      ) : null}

      {sorted.length === 0 ? (
        <p
          data-testid="contacts-empty"
          className="rounded-[var(--nx-radius-control)] border border-dashed border-nx-border px-3 py-6 text-center text-xs text-nx-muted"
        >
          {t('contacts.empty')}
        </p>
      ) : (
        <ul className="divide-y divide-nx-border" data-testid="contacts-list">
          {sorted.map((contact) => (
            <li
              key={contact.handle}
              data-testid="contact-row"
              data-handle={contact.handle}
              className="flex items-center justify-between gap-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-nx-text">
                  {contact.alias !== '' ? contact.alias : `@${contact.handle}`}
                  {contact.alias !== '' ? (
                    <span className="ml-1.5 text-xs text-nx-faint">@{contact.handle}</span>
                  ) : null}
                </p>
                {contact.note !== '' ? (
                  <p className="truncate text-xs text-nx-muted">{contact.note}</p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  data-testid="contact-favorite"
                  aria-pressed={contact.favorite}
                  aria-label={
                    contact.favorite ? t('contacts.unfavorite') : t('contacts.favorite')
                  }
                  title={contact.favorite ? t('contacts.unfavorite') : t('contacts.favorite')}
                  onClick={() => toggleContactFavorite(contact.handle)}
                  className={`focus-ring grid size-8 place-items-center rounded-lg transition ${
                    contact.favorite
                      ? 'text-amber-300'
                      : 'text-nx-faint hover:bg-nx-surface-3 hover:text-nx-text'
                  }`}
                >
                  <StarIcon size={15} filled={contact.favorite} />
                </button>
                <button
                  type="button"
                  data-testid="contact-edit"
                  aria-label={t('contacts.editAria', { name: contact.alias || contact.handle })}
                  title={t('contacts.edit')}
                  onClick={() => openEdit(contact)}
                  className="focus-ring grid size-8 place-items-center rounded-lg text-nx-faint transition hover:bg-nx-surface-3 hover:text-nx-text"
                >
                  <PencilIcon size={14} />
                </button>
                <button
                  type="button"
                  data-testid="contact-delete"
                  aria-label={t('contacts.deleteAria', { name: contact.alias || contact.handle })}
                  title={t('contacts.delete')}
                  onClick={() => deleteContact(contact.handle)}
                  className="focus-ring grid size-8 place-items-center rounded-lg text-nx-faint transition hover:bg-nx-surface-3 hover:text-nx-danger"
                >
                  <CloseIcon size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
