import type { CallSession, CallSessionConnectInput } from '@nexus/media';
import type * as LiveKit from 'livekit-client';

/**
 * Schwere Call-Abhängigkeiten (`@nexus/media`, `livekit-client`) erst im
 * Call-Pfad laden. In einer eigenen Funktion, damit ein Chunk-Ladefehler im
 * Aufrufer sauber gefangen und als Status `error` gemeldet werden kann.
 */
export interface CallMediaModules {
  CallSession: { connect(input: CallSessionConnectInput): Promise<CallSession> };
  livekit: typeof LiveKit;
}

export async function loadCallModules(): Promise<CallMediaModules> {
  const [media, livekit] = await Promise.all([import('@nexus/media'), import('livekit-client')]);
  return { CallSession: media.CallSession, livekit };
}
