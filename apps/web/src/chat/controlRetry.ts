import type { ChatMessage } from '@nexus/protocol';
import type { DecryptedEvent } from '@nexus/sdk';

/**
 * Steuer-Nachrichten (z. B. `call_key`) können vor der zugehörigen
 * Sender-Key-Distribution eintreffen und dann `unknown_sender_key` liefern.
 * Sie werden gemerkt und nach einer Distribution erneut entschlüsselt.
 *
 * `decrypt` wird injiziert (testbar); der Aufrufer serialisiert die Aufrufe.
 */
export interface PendingControlRetry {
  pending: Map<string, ChatMessage>;
  decrypt: (message: ChatMessage) => Promise<DecryptedEvent>;
}

export interface ControlRetryResult {
  events: DecryptedEvent[];
  remainingIds: string[];
}

export async function retryPendingControls(input: PendingControlRetry): Promise<ControlRetryResult> {
  const entries = [...input.pending.values()].sort((a, b) => a.seq - b.seq);
  const events: DecryptedEvent[] = [];

  for (const message of entries) {
    let event: DecryptedEvent;
    try {
      event = await input.decrypt(message);
    } catch {
      // weiterhin nicht entschlüsselbar → gemerkt lassen
      continue;
    }
    if (event.type === 'undecryptable') continue;
    input.pending.delete(message.id);
    events.push(event);
  }

  return { events, remainingIds: [...input.pending.keys()] };
}
