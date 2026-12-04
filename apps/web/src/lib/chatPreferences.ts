/** Kompatibilitäts-Wrapper: Enter sendet liegt in den zentralen Preferences. */
import { currentPreferences, updatePreferences } from './preferences';

export const CHAT_ENTER_TO_SEND_KEY = 'nexus.preferences#chat.enterToSend';
export const CHAT_PREFERENCES_EVENT = 'nexus:chat-preferences';

export function readEnterToSend(): boolean {
  return currentPreferences().chat.enterToSend;
}

export function writeEnterToSend(enabled: boolean): void {
  const current = currentPreferences();
  updatePreferences({ chat: { ...current.chat, enterToSend: enabled } });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CHAT_PREFERENCES_EVENT));
  }
}
