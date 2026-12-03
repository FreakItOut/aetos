import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatSocket, type SocketStatus } from '@nexus/sdk';
import type { WsServerMessage } from '@nexus/protocol';
import { apiClient } from '../lib/client';

export type PresenceState = 'online' | 'idle' | 'dnd' | 'offline';
export type SettablePresence = Exclude<PresenceState, 'offline'>;

export interface DirectoryUser {
  id: string;
  handle: string;
  displayName: string;
  presence: { status: PresenceState; lastSeenAt: string | null };
}

export interface DirectoryState {
  users: DirectoryUser[];
  socketStatus: SocketStatus;
  myPresence: SettablePresence;
  loading: boolean;
  error: string | null;
  setPresence(status: SettablePresence): void;
  reload(): Promise<void>;
}

/**
 * Lädt das Nutzerverzeichnis und hält die Präsenz über den ChatSocket aktuell.
 * Der Socket abonniert genau die Nutzer, die im Verzeichnis stehen.
 */
export function useDirectory(enabled: boolean): DirectoryState {
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [socketStatus, setSocketStatus] = useState<SocketStatus>('idle');
  const [myPresence, setMyPresence] = useState<SettablePresence>('online');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const socketRef = useRef<ChatSocket | null>(null);
  const myPresenceRef = useRef<SettablePresence>('online');

  const applyPresence = useCallback((userId: string, status: PresenceState, lastSeenAt: string | null): void => {
    setUsers((current) =>
      current.map((user) =>
        user.id === userId ? { ...user, presence: { status, lastSeenAt } } : user,
      ),
    );
  }, []);

  const handleMessage = useCallback(
    (message: WsServerMessage): void => {
      if (message.type === 'presence.updated') {
        applyPresence(message.entry.userId, message.entry.status, message.entry.lastSeenAt);
      } else if (message.type === 'presence.snapshot') {
        for (const entry of message.entries) {
          applyPresence(entry.userId, entry.status, entry.lastSeenAt);
        }
      }
    },
    [applyPresence],
  );

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const directory = await apiClient.users();
      setUsers(directory.users);
      socketRef.current?.subscribe(directory.users.map((user) => user.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Verzeichnis konnte nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      socketRef.current?.close();
      socketRef.current = null;
      setSocketStatus('idle');
      return;
    }

    const socket = new ChatSocket({
      api: apiClient,
      presence: myPresenceRef.current,
      onStatus: setSocketStatus,
      onMessage: handleMessage,
    });
    socketRef.current = socket;

    void (async () => {
      await reload();
      socket.connect();
    })();

    return () => {
      socket.close();
      socketRef.current = null;
    };
  }, [enabled, handleMessage, reload]);

  const setPresence = useCallback((status: SettablePresence): void => {
    myPresenceRef.current = status;
    setMyPresence(status);
    socketRef.current?.setPresence(status);
  }, []);

  return { users, socketStatus, myPresence, loading, error, setPresence, reload };
}
