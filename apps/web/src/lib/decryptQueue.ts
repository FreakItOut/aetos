/**
 * Ein globaler Serialisierungs-Queue für E2EE-Entschlüsselung.
 *
 * Der Ratchet-/Sender-Key-State ist zustandsbehaftet und darf nicht parallel
 * benutzt werden. Deshalb teilen sich der sichtbare Chat-Verlauf und
 * optionale Notification-Previews („Nachrichtentext anzeigen") denselben
 * Queue — die SDK cached Klartext, sodass spätere Reads cache-treffer sind.
 */

let chain: Promise<unknown> = Promise.resolve();

export function enqueueDecrypt<T>(task: () => Promise<T>): Promise<T> {
  const result = chain.then(task, task);
  chain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** Nur für Tests: hängende Kette zurücksetzen. */
export function resetDecryptQueueForTests(): void {
  chain = Promise.resolve();
}
