/**
 * Key-Rotation über den **vorhandenen** Server-Mechanismus.
 *
 * Es gibt (Stand dieses Clients) keinen eigenen `POST /keys/rotate`-Endpunkt.
 * Rotation passiert serverseitig als Folge eines Geräte-/Sitzungswiderrufs:
 *
 *   `POST /auth/sessions/revoke-others`
 *     → SessionService.revokeOtherSessions()
 *     → ConversationService.removeDeviceFromCalls() je betroffenem Gerät
 *     → `UPDATE conversations SET key_epoch = key_epoch + 1`
 *
 * Damit erzeugen Sender wieder neue Sender-Keys für die aktuelle Gerätemenge,
 * und Call-Keys der alten Epoche gelten nicht weiter. Genau diesen Pfad nutzt
 * die Rotation — es wird nichts vorgetäuscht.
 *
 * Wichtig: Ohne weitere Sitzungen gibt es **nichts zu widerrufen** und der
 * Server erhöht keine Epoche. Das meldet das Ergebnis ehrlich (`rotated:false`),
 * statt eine Rotation zu behaupten.
 */

import { apiClient } from './client';
import { recordKeyRotation } from './securityDashboard';

export interface KeyRotationResult {
  /** Anzahl der tatsächlich abgemeldeten Sitzungen. */
  revoked: number;
  /** true, wenn dadurch eine neue Key-Epoche entstanden ist. */
  rotated: boolean;
  /** Zeitstempel der erfolgreichen Rotation (nur bei `rotated`). */
  rotatedAt: string | null;
}

/** Führt die Rotation aus (andere Sitzungen abmelden → neue Key-Epoche). */
export async function rotateKeysByRevokingOtherSessions(): Promise<KeyRotationResult> {
  const { revoked } = await apiClient.revokeOtherSessions();
  if (revoked <= 0) {
    return { revoked, rotated: false, rotatedAt: null };
  }
  const rotatedAt = recordKeyRotation();
  return { revoked, rotated: true, rotatedAt };
}
