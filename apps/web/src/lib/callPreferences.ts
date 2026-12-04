/** Kompatibilitäts-Wrapper: Klingelton liegt in den zentralen Preferences. */
import { currentPreferences, updatePreferences } from './preferences';

export const CALL_MUTE_RINGTONE_KEY = 'nexus.preferences#calls.ringtoneMuted';

export function readMuteRingtone(): boolean {
  return currentPreferences().calls.ringtoneMuted;
}

export function writeMuteRingtone(muted: boolean): void {
  const current = currentPreferences();
  updatePreferences({ calls: { ...current.calls, ringtoneMuted: muted } });
}
