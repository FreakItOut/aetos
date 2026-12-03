import type { AuditLogAction } from '../lib/audit-actions';
import type { Db } from '../db/client';
import { auditLog } from '../db/schema';
import { maskIp } from '../lib/request-meta';

export interface AuditEntry {
  action: AuditLogAction;
  actorUserId?: string | null;
  target?: string | null;
  ip?: string | null;
  meta?: Record<string, unknown>;
}

/**
 * Audit-Log für sicherheitsrelevante Ereignisse (Login, Revoke, 2FA …).
 * Fehler beim Schreiben werden geloggt, aber nie an den Request weitergereicht.
 */
export class AuditService {
  constructor(
    private readonly db: Db,
    private readonly log: { error: (obj: unknown, msg?: string) => void },
  ) {}

  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.db.insert(auditLog).values({
        action: entry.action,
        actorUserId: entry.actorUserId ?? null,
        target: entry.target ?? null,
        ip: maskIp(entry.ip ?? null),
        meta: entry.meta ?? null,
      });
    } catch (error) {
      this.log.error({ err: error, action: entry.action }, 'Audit-Log konnte nicht schreiben');
    }
  }
}
