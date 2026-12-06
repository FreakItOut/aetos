/**
 * Lokale Bestätigung von Safety Numbers („Verified"-Status).
 *
 * Gespeichert wird pro **Kontakt + Fingerprint-Paar** ein Eintrag:
 *
 *   nexus.safety.verified.v2 → { "<kontakt>::<paar>": { fingerprint, confirmedAt } }
 *
 * - `kontakt` = Konversations-ID (bzw. Handle, wenn keine Konversation).
 * - `paar`    = sortiertes Paar aus eigenem und Peer-Fingerprint.
 *
 * Ändert sich einer der beiden Fingerprints (neues Gerät, Key-Reset), passt der
 * gespeicherte Eintrag nicht mehr zum aktuellen Paar. Die Bestätigung gilt dann
 * als **zurückgesetzt** und wird nicht stillschweigend übernommen.
 */

export const SAFETY_VERIFIED_STORAGE_NAMESPACE = 'nexus.safety.verified.v2';

const SEPARATOR = '::';

export interface SafetyConfirmation {
  /** Sortiertes Fingerprint-Paar `own:peer` — bindet die Bestätigung an die Keys. */
  fingerprint: string;
  confirmedAt: string;
}

type SafetyConfirmationMap = Record<string, SafetyConfirmation>;

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isConfirmation(value: unknown): value is SafetyConfirmation {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['fingerprint'] === 'string' &&
    record['fingerprint'] !== '' &&
    typeof record['confirmedAt'] === 'string' &&
    Number.isFinite(Date.parse(record['confirmedAt']))
  );
}

function readAll(): SafetyConfirmationMap {
  try {
    const raw = storage()?.getItem(SAFETY_VERIFIED_STORAGE_NAMESPACE);
    if (raw === null || raw === undefined) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: SafetyConfirmationMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isConfirmation(value)) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(map: SafetyConfirmationMap): void {
  try {
    storage()?.setItem(SAFETY_VERIFIED_STORAGE_NAMESPACE, JSON.stringify(map));
  } catch {
    // Blockierter Speicher → Bestätigung gilt nur in dieser Sitzung.
  }
}

/**
 * Stabiler Schlüssel des Fingerprint-Paars. Sortiert, damit die Bestätigung
 * unabhängig davon gilt, wer sie ausstellt.
 */
export function safetyFingerprintKey(own: string, peer: string): string {
  const left = own.trim().toLowerCase();
  const right = peer.trim().toLowerCase();
  return left <= right ? `${left}:${right}` : `${right}:${left}`;
}

function entryKey(contactKey: string, pairKey: string): string {
  return `${contactKey}${SEPARATOR}${pairKey}`;
}

export function readSafetyConfirmation(
  contactKey: string,
  pairKey: string,
): SafetyConfirmation | null {
  return readAll()[entryKey(contactKey, pairKey)] ?? null;
}

/** Speichert die Bestätigung für genau dieses Fingerprint-Paar. */
export function saveSafetyConfirmation(
  contactKey: string,
  pairKey: string,
  now: Date = new Date(),
): SafetyConfirmation {
  const map = readAll();
  const entry: SafetyConfirmation = { fingerprint: pairKey, confirmedAt: now.toISOString() };
  map[entryKey(contactKey, pairKey)] = entry;
  writeAll(map);
  return entry;
}

/** Löscht eine Bestätigung; ohne `pairKey` alle Paare des Kontakts. */
export function clearSafetyConfirmation(contactKey: string, pairKey?: string): void {
  const map = readAll();
  const prefix = `${contactKey}${SEPARATOR}`;
  let changed = false;
  for (const key of Object.keys(map)) {
    if (pairKey === undefined ? key.startsWith(prefix) : key === entryKey(contactKey, pairKey)) {
      delete map[key];
      changed = true;
    }
  }
  if (changed) writeAll(map);
}

export type SafetyConfirmationState =
  | { state: 'confirmed'; confirmedAt: string }
  /** Bestätigung existiert für diesen Kontakt, aber zu einem anderen Paar. */
  | { state: 'reset'; previousConfirmedAt: string }
  | { state: 'unconfirmed' };

function stateForEntries(entries: SafetyConfirmation[]): SafetyConfirmationState {
  if (entries.length === 0) return { state: 'unconfirmed' };
  let newest = entries[0]!.confirmedAt;
  for (const entry of entries) {
    if (entry.confirmedAt > newest) newest = entry.confirmedAt;
  }
  return { state: 'reset', previousConfirmedAt: newest };
}

/** Bestätigung eines einzelnen Paars gegen den aktuellen Stand auswerten. */
export function resolveSafetyConfirmation(
  contactKey: string,
  pairKey: string | null,
): SafetyConfirmationState {
  // Ohne bekanntes Fingerprint-Paar lässt sich keine Aussage treffen – weder
  // „bestätigt" noch „zurückgesetzt".
  if (pairKey === null) return { state: 'unconfirmed' };
  const map = readAll();
  const prefix = `${contactKey}${SEPARATOR}`;
  const contactEntries = Object.entries(map)
    .filter(([key]) => key.startsWith(prefix))
    .map(([, value]) => value);

  const exact = map[entryKey(contactKey, pairKey)];
  if (exact !== undefined) return { state: 'confirmed', confirmedAt: exact.confirmedAt };
  if (contactEntries.length === 0) return { state: 'unconfirmed' };
  // Einträge vorhanden, aber keiner passt (mehr) zum aktuellen Paar.
  return stateForEntries(contactEntries);
}

/**
 * Zustand eines ganzen Kontakts: bestätigt ist er nur, wenn **jedes** aktuell
 * bekannte Peer-Gerät ein passendes Paar hat.
 */
export function resolveContactSafetyConfirmation(
  contactKey: string,
  pairKeys: readonly string[],
): SafetyConfirmationState {
  const map = readAll();
  const prefix = `${contactKey}${SEPARATOR}`;
  const contactEntries = Object.entries(map)
    .filter(([key]) => key.startsWith(prefix))
    .map(([, value]) => value);

  if (contactEntries.length === 0) return { state: 'unconfirmed' };
  // Ohne bekannte aktuelle Geräte lässt sich keine Aussage treffen, ob eine
  // frühere Bestätigung noch gilt → ehrlich „unbestätigt" statt „zurückgesetzt".
  if (pairKeys.length === 0) return { state: 'unconfirmed' };

  let confirmedAt: string | null = null;
  for (const pairKey of pairKeys) {
    const entry = map[entryKey(contactKey, pairKey)];
    if (entry === undefined) return stateForEntries(contactEntries);
    if (confirmedAt === null || entry.confirmedAt > confirmedAt) {
      // Der Kontakt gilt erst als vollständig bestätigt, wenn auch das zuletzt
      // bestätigte Gerät bestätigt ist → spätester Zeitpunkt zählt.
      confirmedAt = entry.confirmedAt;
    }
  }
  return { state: 'confirmed', confirmedAt: confirmedAt ?? contactEntries[0]!.confirmedAt };
}

/** Nur für Tests/Reset: alle Bestätigungen löschen. */
export function clearAllSafetyConfirmations(): void {
  try {
    storage()?.removeItem(SAFETY_VERIFIED_STORAGE_NAMESPACE);
  } catch {
    // egal
  }
  try {
    // Alte v1-Ablage nicht weiterverwenden.
    storage()?.removeItem('nexus.safety.verified.v1');
  } catch {
    // egal
  }
}
