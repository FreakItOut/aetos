import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import * as ipc from '../lib/ipc';
import {
  AUDIT_ACTION_PRESETS,
  AUDIT_LIMITS,
  EMPTY_AUDIT_FILTERS,
  auditActor,
  auditCategoryLabel,
  auditCategoryOf,
  auditCsv,
  auditEntryToCopyText,
  auditExportName,
  auditJson,
  buildAuditQuery,
  formatAuditMeta,
  shortId,
  type AuditEntry,
  type AuditFilters,
} from '../lib/audit';
import { formatDate } from '../lib/format';
import { Alert, Button, Card, EmptyState, Field, PageHeader } from '../components/ui';

const PLACEHOLDER_ACTION = 'z. B. admin.user.update oder admin.*';

function messageOf(cause: unknown, fallback: string): string {
  const base = cause instanceof Error ? cause.message : fallback;
  return `${base} Was tun? Prüfe, ob der Server läuft und der Manager-Token gültig ist.`;
}

function truncateText(value: string, maxLength = 72): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

export function AuditPage(): ReactNode {
  const [draft, setDraft] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [applied, setApplied] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [preset, setPreset] = useState('');

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(
    async (filters: AuditFilters, before: string | null, append: boolean): Promise<void> => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const page = await ipc.auditLog(buildAuditQuery(filters, before ?? undefined));
        setEntries((previous) => (append ? [...previous, ...page.entries] : page.entries));
        setNextBefore(page.nextBefore);
      } catch (cause) {
        setError(messageOf(cause, 'Audit-Log konnte nicht geladen werden.'));
        if (!append) {
          setEntries([]);
          setNextBefore(null);
        }
      } finally {
        if (append) setLoadingMore(false);
        else setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load(EMPTY_AUDIT_FILTERS, null, false);
  }, [load]);

  function applyFilters(): void {
    const next: AuditFilters = {
      ...draft,
      action: draft.action.trim(),
      actor: draft.actor.trim(),
      target: draft.target.trim(),
    };
    if (next.action !== preset) setPreset('');
    setDraft(next);
    setApplied(next);
    void load(next, null, false);
  }

  function resetFilters(): void {
    setPreset('');
    setDraft(EMPTY_AUDIT_FILTERS);
    setApplied(EMPTY_AUDIT_FILTERS);
    void load(EMPTY_AUDIT_FILTERS, null, false);
  }

  function pickPreset(value: string): void {
    setPreset(value);
    setDraft((current) => ({ ...current, action: value }));
  }

  function loadMore(): void {
    if (nextBefore === null || loadingMore) return;
    void load(applied, nextBefore, true);
  }

  function download(kind: 'json' | 'csv'): void {
    if (entries.length === 0) return;
    const content = kind === 'json' ? auditJson(entries) : auditCsv(entries);
    const type = kind === 'json' ? 'application/json' : 'text/csv';
    const blob = new Blob([content], { type: `${type};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = auditExportName(kind);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function copyEntry(entry: AuditEntry): Promise<void> {
    setCopyError(null);
    try {
      const clipboard: Clipboard | undefined = navigator.clipboard;
      if (clipboard === undefined) throw new Error('Zwischenablage ist nicht verfügbar.');
      await clipboard.writeText(auditEntryToCopyText(entry));
      setCopiedId(entry.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === entry.id ? null : current));
      }, 2000);
    } catch (cause) {
      setCopyError(cause instanceof Error ? cause.message : 'Zeile konnte nicht kopiert werden.');
    }
  }

  const hasEntries = entries.length > 0;

  return (
    <div className="content">
      <PageHeader
        title="Audit-Log"
        description="Sicherheitsrelevante Ereignisse einsehen, filtern und als JSON oder CSV exportieren."
        actions={
          <>
            <Button
              data-testid="audit-export-json"
              variant="secondary"
              disabled={!hasEntries}
              onClick={() => download('json')}
            >
              JSON
            </Button>
            <Button
              data-testid="audit-export-csv"
              variant="secondary"
              disabled={!hasEntries}
              onClick={() => download('csv')}
            >
              CSV
            </Button>
          </>
        }
      />

      <Card
        title="Filter"
        description="Aktion exakt oder als Präfix mit *; Zeitraum als lokale Zeit."
      >
        <div className="audit-filters">
          <div className="field">
            <span className="field-label">Aktions-Präfix</span>
            <select
              className="input"
              data-testid="audit-filter-action-preset"
              value={preset}
              onChange={(event) => pickPreset(event.target.value)}
            >
              <option value="">Freitext / alle</option>
              {AUDIT_ACTION_PRESETS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <input
              className="input"
              aria-label="Aktion exakt oder mit Präfix-Sternchen"
              data-testid="audit-filter-action"
              placeholder={PLACEHOLDER_ACTION}
              value={draft.action}
              onChange={(event) => {
                setPreset('');
                setDraft((current) => ({ ...current, action: event.target.value }));
              }}
            />
          </div>

          <Field
            label="Akteur (Handle/UUID)"
            data-testid="audit-filter-actor"
            placeholder="alice oder UUID"
            value={draft.actor}
            onChange={(event) =>
              setDraft((current) => ({ ...current, actor: event.target.value }))
            }
          />

          <Field
            label="Ziel enthält"
            data-testid="audit-filter-target"
            placeholder="z. B. bob oder Gerätename"
            value={draft.target}
            onChange={(event) =>
              setDraft((current) => ({ ...current, target: event.target.value }))
            }
          />

          <Field
            label="Von"
            type="datetime-local"
            data-testid="audit-filter-from"
            value={draft.from}
            onChange={(event) =>
              setDraft((current) => ({ ...current, from: event.target.value }))
            }
          />

          <Field
            label="Bis"
            type="datetime-local"
            data-testid="audit-filter-to"
            value={draft.to}
            onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
          />

          <label className="field">
            <span className="field-label">Limit</span>
            <select
              className="input"
              data-testid="audit-filter-limit"
              value={draft.limit}
              onChange={(event) =>
                setDraft((current) => ({ ...current, limit: Number(event.target.value) }))
              }
            >
              {AUDIT_LIMITS.map((limit) => (
                <option key={limit} value={limit}>
                  {limit}
                </option>
              ))}
            </select>
          </label>

          <div className="audit-filter-actions btn-row">
            <Button variant="ghost" data-testid="audit-reset" onClick={resetFilters}>
              Zurücksetzen
            </Button>
            <Button
              variant="primary"
              data-testid="audit-apply"
              pending={loading}
              onClick={applyFilters}
            >
              Anwenden
            </Button>
          </div>
        </div>
      </Card>

      <Card
        title="Einträge"
        description={
          loading ? 'Lade Audit-Log …' : `${entries.length} Einträge (neueste zuerst).`
        }
      >
        {error !== null ? (
          <div data-testid="audit-error">
            <Alert>{error}</Alert>
          </div>
        ) : null}
        {copyError !== null ? (
          <div data-testid="audit-copy-error">
            <Alert tone="warning">{copyError}</Alert>
          </div>
        ) : null}

        {loading ? (
          <div className="audit-state" data-testid="audit-loading">
            <span className="spinner" aria-hidden="true" />
            <p className="muted">Audit-Log wird geladen …</p>
          </div>
        ) : null}

        {!loading && !hasEntries && error === null ? (
          <div data-testid="audit-empty">
            <EmptyState
              icon="▤"
              title="Keine Einträge gefunden."
              description="Filter anpassen oder zurücksetzen. Neue Ereignisse erscheinen nach dem nächsten Laden."
            />
          </div>
        ) : null}

        {!loading && hasEntries ? (
          <>
            <div className="table-wrap audit-table-wrap">
              <table className="table audit-table">
                <thead>
                  <tr>
                    <th>Zeit</th>
                    <th>Aktion</th>
                    <th>Akteur</th>
                    <th>Ziel</th>
                    <th>IP</th>
                    <th>Details</th>
                    <th aria-label="Aktionen" />
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => {
                    const category = auditCategoryOf(entry.action);
                    const actor = auditActor(entry);
                    const meta = formatAuditMeta(entry.meta, 2000);
                    const expanded = expandedId === entry.id;
                    return (
                      <Fragment key={entry.id}>
                        <tr data-testid={`audit-row-${entry.id}`}>
                          <td className="audit-time">{formatDate(entry.createdAt)}</td>
                          <td>
                            <span
                              className={`badge badge-${category} audit-badge`}
                              data-testid={`audit-badge-${entry.id}`}
                              data-category={category}
                            >
                              {auditCategoryLabel(category)}
                            </span>
                            <span className="mono audit-action" title={entry.action}>
                              {entry.action}
                            </span>
                          </td>
                          <td>
                            <strong>{actor.label}</strong>
                            {actor.detail !== null ? (
                              <span className="mono audit-actor-id" title={actor.detail}>
                                {shortId(actor.detail)}
                              </span>
                            ) : null}
                          </td>
                          <td className="audit-target" title={entry.target ?? undefined}>
                            {entry.target === null || entry.target.trim() === '' ? (
                              <span className="muted">—</span>
                            ) : (
                              truncateText(entry.target)
                            )}
                          </td>
                          <td className="mono audit-ip">{entry.ip ?? '—'}</td>
                          <td>
                            {meta === '—' ? (
                              <span className="muted">—</span>
                            ) : (
                              <Button
                                variant="ghost"
                                data-testid={`audit-details-${entry.id}`}
                                aria-expanded={expanded}
                                onClick={() => setExpandedId(expanded ? null : entry.id)}
                              >
                                {expanded ? 'Zu' : 'JSON'}
                              </Button>
                            )}
                          </td>
                          <td>
                            <Button
                              variant="ghost"
                              data-testid={`audit-copy-${entry.id}`}
                              title="Zeile kopieren"
                              onClick={() => void copyEntry(entry)}
                            >
                              {copiedId === entry.id ? 'Kopiert' : 'Kopieren'}
                            </Button>
                          </td>
                        </tr>
                        {expanded ? (
                          <tr className="audit-detail-row">
                            <td colSpan={7}>
                              <pre className="audit-meta-pre" data-testid={`audit-meta-${entry.id}`}>
                                {meta}
                              </pre>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="audit-footer">
              <span className="muted">{entries.length} Einträge geladen</span>
              {nextBefore !== null ? (
                <Button
                  variant="secondary"
                  data-testid="audit-more"
                  pending={loadingMore}
                  onClick={loadMore}
                >
                  Ältere Einträge
                </Button>
              ) : (
                <span className="muted">Ende erreicht.</span>
              )}
            </div>
          </>
        ) : null}
      </Card>
    </div>
  );
}
