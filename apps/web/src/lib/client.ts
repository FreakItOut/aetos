import { ApiClient, ApiError } from '@nexus/sdk';
import type {
  CallSummary,
  ConversationInvite,
  ConversationInvitePreview,
  ConversationPin,
  ConversationSummary,
  CreateKeyTransferResponse,
  CreatedConversationInvite,
  DevicePlatform,
  KeyTransferPayload,
  PublicUser,
  RevokeOtherSessionsResponse,
} from '@nexus/protocol';
import {
  acceptConversationInviteResponseSchema,
  archiveConversationResponseSchema,
  callResponseSchema,
  callsResponseSchema,
  conversationInvitePreviewSchema,
  conversationInvitesResponseSchema,
  conversationPinsResponseSchema,
  conversationSummarySchema,
  conversationsResponseSchema,
  createConversationInviteResponseSchema,
  createKeyTransferResponseSchema,
  favoriteConversationResponseSchema,
  keyTransferPayloadSchema,
  okResponseSchema,
  pinMessageResponseSchema,
  publicUserSchema,
  pushPublicKeyResponseSchema,
  pushSubscribeResponseSchema,
  revokeOtherSessionsResponseSchema,
} from '@nexus/protocol';
import { getOrCreateInstallId } from './install';
import { getServerUrl, SERVER_CHANGED_EVENT } from './server-url';

/** Tauri injiziert `__TAURI_INTERNALS__` in die WebView. */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * API-Basis-URL (pure, testbar):
 *  - Dev: relativer Pfad → Vite-Proxy übernimmt (`/api/v1`).
 *  - Tauri-Release (`tauri://localhost`): absolute URL nötig, aus
 *    `VITE_API_URL` (Build-Zeit), sonst lokaler Default.
 *  - Normales Web (Prod): relativ (gleiche Origin).
 */
export function resolveApiBaseUrl(input: {
  isTauri: boolean;
  isDev: boolean;
  envUrl?: string | undefined;
}): string {
  if (input.isDev) return '/api/v1';
  if (input.isTauri) {
    const configured = input.envUrl !== undefined && input.envUrl.trim() !== '' ? input.envUrl.trim() : undefined;
    return configured ?? 'http://localhost:8080/api/v1';
  }
  return '/api/v1';
}

/**
 * Detect the runtime platform so the API can group sessions per device.
 * Tauri injects `__TAURI_INTERNALS__` into the webview.
 */
function detectPlatform(): DevicePlatform {
  if (isTauriRuntime()) {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('windows')) return 'windows';
    if (ua.includes('mac os')) return 'macos';
    if (ua.includes('linux')) return 'linux';
    return 'unknown';
  }
  return 'web';
}

function guessDeviceName(): string {
  const ua = navigator.userAgent;
  const platform = detectPlatform();
  if (platform === 'web') {
    if (ua.includes('Firefox/')) return 'Firefox (Web)';
    if (ua.includes('Edg/')) return 'Edge (Web)';
    if (ua.includes('Chrome/')) return 'Chrome (Web)';
    if (ua.includes('Safari/')) return 'Safari (Web)';
    return 'Web-Browser';
  }
  if (platform === 'windows') return 'Windows-App';
  if (platform === 'macos') return 'macOS-App';
  if (platform === 'linux') return 'Linux-App';
  return 'Nexus-Client';
}

type ApiClientOptionsArg = ConstructorParameters<typeof ApiClient>[0];

/**
 * Optionen des gemeinsamen Clients. `deviceInstallId` unterscheidet gleiche
 * Gerätenamen/Plattformen (mehrere Browser-Instanzen) serverseitig.
 *
 * Die Basis-URL kommt aus der Laufzeit-Auswahl (`server-url.ts`): gespeicherte
 * Server-URL → Build-Default `VITE_API_URL` → same-origin `/api/v1`.
 */
export function apiClientOptions(): ApiClientOptionsArg & { deviceInstallId: string } {
  return {
    baseUrl: getServerUrl(),
    deviceName: guessDeviceName(),
    devicePlatform: detectPlatform(),
    deviceInstallId: getOrCreateInstallId(),
    onSessionExpired: () => {
      window.dispatchEvent(new Event('nexus:session-expired'));
    },
  };
}

// ── Anrufe + Web Push (REST) ─────────────────────────────────────────────
//
// Die Methoden leben bewusst hier (nicht im SDK): Der SDK-Client gibt seinen
// In-Memory-Access-Token nicht heraus. Für die neuen, typisierten Endpunkte
// holen wir den Token einmalig über den bestehenden Refresh-Cookie-Flow
// (`apiClient.refresh()`) und cachen ihn bis kurz vor Ablauf. 401 → genau ein
// Refresh + Retry, wie im SDK. Fehler werden als `ApiError` weitergereicht.

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string | undefined;
}

/**
 * Kurzlebiger Geräte-Umzug: Der Client legt nur den bereits E2EE-verschlüsselten
 * Backup-Blob ab. Das Transfer-Geheimnis (QR-Code) ist nie Teil der Requests.
 */
export interface KeyTransferApi {
  /** Legt einen Transfer an (TTL 10 Minuten, max. 2 MiB, max. 3 offen). */
  createKeyTransfer(payload: string): Promise<CreateKeyTransferResponse>;  /** Holt den Blob einmalig ab; danach antwortet der Server mit 404. */
  getKeyTransfer(id: string): Promise<KeyTransferPayload>;
  /** Bricht einen noch offenen Transfer ab (idempotent genug für die UI). */
  deleteKeyTransfer(id: string): Promise<void>;
  /** Meldet alle Sitzungen außer der aktuellen ab. Liefert die Anzahl. */
  revokeOtherSessions(): Promise<RevokeOtherSessionsResponse>;
}

/** Typisierte Zusatz-API für Klingel-Signalisierung und Web Push. */
export interface CallsApi {
  inviteCall(conversationId: string): Promise<CallSummary>;
  answerCall(callId: string): Promise<CallSummary>;
  /** Die API akzeptiert (noch) keinen Grund; „Besetzt" nutzt denselben Aufruf. */
  declineCall(callId: string): Promise<CallSummary>;
  endCall(callId: string, reason?: string): Promise<CallSummary>;
  callHistory(options?: { limit?: number; before?: string }): Promise<CallSummary[]>;
  pushPublicKey(): Promise<string>;
  subscribePush(subscription: PushSubscriptionInput): Promise<void>;
  unsubscribePush(endpoint: string): Promise<void>;
}

interface ResponseParser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error?: unknown };
}

let callTokenCache: { token: string; expiresAt: number } | null = null;

/** Nur für Tests/Serverwechsel: Token-Cache der Zusatz-API verwerfen. */
export function resetCallApiTokenCache(): void {
  callTokenCache = null;
}

async function refreshCallToken(client: ApiClient): Promise<string> {
  const bundle = await client.refresh();
  callTokenCache = {
    token: bundle.accessToken.token,
    expiresAt: Date.parse(bundle.accessToken.expiresAt),
  };
  // Erfolgreicher Token-Refresh: wartende Outbox-Nachrichten dürfen raus.
  notifyAuthRefreshed();
  return bundle.accessToken.token;
}

async function callAccessToken(client: ApiClient): Promise<string> {
  if (callTokenCache !== null && Date.now() < callTokenCache.expiresAt - 30_000) {
    return callTokenCache.token;
  }
  return refreshCallToken(client);
}

async function toCallApiError(response: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // kein JSON-Body
  }
  if (typeof body === 'object' && body !== null) {
    const error = (body as { error?: unknown }).error;
    if (typeof error === 'object' && error !== null) {
      const { code, message, details, requestId } = error as {
        code?: unknown;
        message?: unknown;
        details?: unknown;
        requestId?: unknown;
      };
      if (typeof code === 'string' && typeof message === 'string') {
        return new ApiError(
          response.status,
          code,
          message,
          details,
          typeof requestId === 'string' ? requestId : undefined,
        );
      }
    }
  }
  return new ApiError(
    response.status,
    'internal_error',
    `Unerwarteter HTTP-Status ${response.status}.`,
  );
}

async function requestCallApi<T>(
  client: ApiClient,
  schema: ResponseParser<T>,
  path: string,
  init: { method?: string; body?: unknown } = {},
  retried = false,
): Promise<T> {
  let token: string;
  try {
    token = await callAccessToken(client);
  } catch (cause) {
    if (cause instanceof ApiError) throw cause;
    throw new ApiError(401, 'unauthorized', 'Keine gültige Session.');
  }

  const { method = 'GET', body } = init;
  const headers: Record<string, string> = {
    accept: 'application/json',
    authorization: `Bearer ${token}`,
  };
  if (body !== undefined) headers['content-type'] = 'application/json';

  let response: Response;
  try {
    response = await globalThis.fetch(`${client.baseUrl}${path}`, {
      method,
      headers,
      credentials: 'include',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (cause) {
    throw new ApiError(0, 'network_error', 'Server nicht erreichbar.', {
      cause: cause instanceof Error ? cause.message : String(cause),
    });
  }

  if (response.status === 401 && !retried) {
    callTokenCache = null;
    try {
      await refreshCallToken(client);
    } catch {
      throw await toCallApiError(response);
    }
    return requestCallApi(client, schema, path, init, true);
  }

  if (!response.ok) throw await toCallApiError(response);

  let json: unknown = undefined;
  if (response.status !== 204) {
    try {
      json = await response.json();
    } catch (cause) {
      throw new ApiError(500, 'internal_error', 'Antwort ist kein gültiges JSON.', {
        cause: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiError(500, 'internal_error', 'Unerwartete Antwortstruktur.');
  }
  return parsed.data;
}

function callsApiFor(client: ApiClient): CallsApi {
  const conversationPath = (conversationId: string): string =>
    `/conversations/${encodeURIComponent(conversationId)}/calls/invite`;
  const callPath = (callId: string, action: string): string =>
    `/calls/${encodeURIComponent(callId)}/${action}`;

  return {
    async inviteCall(conversationId) {
      const response = await requestCallApi(client, callResponseSchema, conversationPath(conversationId), {
        method: 'POST',
      });
      return response.call;
    },
    async answerCall(callId) {
      const response = await requestCallApi(client, callResponseSchema, callPath(callId, 'answer'), {
        method: 'POST',
      });
      return response.call;
    },
    async declineCall(callId) {
      const response = await requestCallApi(client, callResponseSchema, callPath(callId, 'decline'), {
        method: 'POST',
      });
      return response.call;
    },
    async endCall(callId, reason) {
      const response = await requestCallApi(client, callResponseSchema, callPath(callId, 'end'), {
        method: 'POST',
        body: reason !== undefined && reason.trim() !== '' ? { reason: reason.trim() } : {},
      });
      return response.call;
    },
    async callHistory(options = {}) {
      const params = new URLSearchParams();
      if (options.limit !== undefined) params.set('limit', String(options.limit));
      if (options.before !== undefined) params.set('before', options.before);
      const query = params.toString();
      const response = await requestCallApi(
        client,
        callsResponseSchema,
        `/calls${query !== '' ? `?${query}` : ''}`,
      );
      return response.calls;
    },
    async pushPublicKey() {
      const response = await requestCallApi(client, pushPublicKeyResponseSchema, '/push/public-key');
      return response.publicKey;
    },
    async subscribePush(subscription) {
      await requestCallApi(client, pushSubscribeResponseSchema, '/push/subscribe', {
        method: 'POST',
        body: {
          endpoint: subscription.endpoint,
          keys: subscription.keys,
          ...(subscription.userAgent !== undefined ? { userAgent: subscription.userAgent } : {}),
        },
      });
    },
    async unsubscribePush(endpoint) {
      await requestCallApi(client, pushSubscribeResponseSchema, '/push/subscribe', {
        method: 'DELETE',
        body: { endpoint },
      });
    },
  };
}

function keyTransferApiFor(client: ApiClient): KeyTransferApi {
  const transferPath = (id: string): string => `/me/key-transfer/${encodeURIComponent(id)}`;

  return {
    async createKeyTransfer(payload) {
      return requestCallApi(client, createKeyTransferResponseSchema, '/me/key-transfer', {
        method: 'POST',
        body: { payload },
      });
    },
    async getKeyTransfer(id) {
      return requestCallApi(client, keyTransferPayloadSchema, transferPath(id));
    },
    async deleteKeyTransfer(id) {
      await requestCallApi(client, okResponseSchema, transferPath(id), { method: 'DELETE' });
    },
    async revokeOtherSessions() {
      return requestCallApi(
        client,
        revokeOtherSessionsResponseSchema,
        '/auth/sessions/revoke-others',
        { method: 'POST' },
      );
    },
  };
}

export interface ChatOrgApi {
  /** Inklusive archivierter Chats (Archiv-Filter im Client). */
  listConversationsIncludingArchived(): Promise<ConversationSummary[]>;
  getConversationPins(conversationId: string): Promise<ConversationPin[]>;
  pinMessage(conversationId: string, messageId: string): Promise<{ pinned: boolean }>;
  unpinMessage(conversationId: string, messageId: string): Promise<{ pinned: boolean }>;
  setConversationFavorite(
    conversationId: string,
    favorite: boolean,
  ): Promise<{ favorite: boolean }>;
  setConversationArchived(
    conversationId: string,
    archived: boolean,
  ): Promise<{ archived: boolean }>;
}

/**
 * Gruppenverwaltung: Rollen und Einladungslinks.
 *
 * Bewusst im Web-Client (nicht im SDK), weil die Endpunkte neu sind und der
 * SDK-Client seinen Access-Token nicht herausgibt; `requestCallApi` nutzt den
 * bestehenden Refresh-Flow.
 */
export interface GroupAdminApi {
  setConversationMemberRole(
    conversationId: string,
    userId: string,
    role: 'admin' | 'member',
  ): Promise<ConversationSummary>;
  createConversationInvite(conversationId: string): Promise<CreatedConversationInvite>;
  listConversationInvites(conversationId: string): Promise<ConversationInvite[]>;
  revokeConversationInvite(conversationId: string, code: string): Promise<void>;
  previewConversationInvite(code: string): Promise<ConversationInvitePreview>;
  acceptConversationInvite(
    code: string,
  ): Promise<{ conversation: ConversationSummary; joined: boolean }>;
}

function groupAdminApiFor(client: ApiClient): GroupAdminApi {
  const conversationPath = (id: string): string => `/conversations/${encodeURIComponent(id)}`;
  const inviteCodePath = (code: string): string =>
    `/conversations/invites/${encodeURIComponent(code)}`;

  return {
    async setConversationMemberRole(conversationId, userId, role) {
      return requestCallApi(
        client,
        conversationSummarySchema,
        `${conversationPath(conversationId)}/members/${encodeURIComponent(userId)}/role`,
        { method: 'PUT', body: { role } },
      );
    },
    async createConversationInvite(conversationId) {
      const response = await requestCallApi(
        client,
        createConversationInviteResponseSchema,
        `${conversationPath(conversationId)}/invites`,
        { method: 'POST' },
      );
      return response.invite;
    },
    async listConversationInvites(conversationId) {
      const response = await requestCallApi(
        client,
        conversationInvitesResponseSchema,
        `${conversationPath(conversationId)}/invites`,
      );
      return response.invites;
    },
    async revokeConversationInvite(conversationId, code) {
      await requestCallApi(
        client,
        okResponseSchema,
        `${conversationPath(conversationId)}/invites/${encodeURIComponent(code)}`,
        { method: 'DELETE' },
      );
    },
    async previewConversationInvite(code) {
      return requestCallApi(client, conversationInvitePreviewSchema, inviteCodePath(code));
    },
    async acceptConversationInvite(code) {
      return requestCallApi(
        client,
        acceptConversationInviteResponseSchema,
        `${inviteCodePath(code)}/accept`,
        { method: 'POST' },
      );
    },
  };
}

function chatOrgApiFor(client: ApiClient): ChatOrgApi {
  const conversationPath = (id: string): string => `/conversations/${encodeURIComponent(id)}`;
  return {
    async listConversationsIncludingArchived() {
      const response = await requestCallApi(
        client,
        conversationsResponseSchema,
        '/conversations?includeArchived=true',
      );
      return response.conversations;
    },
    async getConversationPins(conversationId) {
      const response = await requestCallApi(
        client,
        conversationPinsResponseSchema,
        `${conversationPath(conversationId)}/pins`,
      );
      return response.pins;
    },
    async pinMessage(conversationId, messageId) {
      return requestCallApi(
        client,
        pinMessageResponseSchema,
        `${conversationPath(conversationId)}/pins/${encodeURIComponent(messageId)}`,
        { method: 'PUT' },
      );
    },
    async unpinMessage(conversationId, messageId) {
      return requestCallApi(
        client,
        pinMessageResponseSchema,
        `${conversationPath(conversationId)}/pins/${encodeURIComponent(messageId)}`,
        { method: 'DELETE' },
      );
    },
    async setConversationFavorite(conversationId, favorite) {
      return requestCallApi(
        client,
        favoriteConversationResponseSchema,
        `${conversationPath(conversationId)}/favorite`,
        { method: favorite ? 'PUT' : 'DELETE' },
      );
    },
    async setConversationArchived(conversationId, archived) {
      return requestCallApi(
        client,
        archiveConversationResponseSchema,
        `${conversationPath(conversationId)}/archive`,
        { method: archived ? 'PUT' : 'DELETE' },
      );
    },
  };
}

export interface ProfileApi {
  /** PATCH /me mit Anzeigename; Handle bleibt serverseitig unveränderlich. */
  updateDisplayName(displayName: string): Promise<PublicUser>;
}

function profileApiFor(client: ApiClient): ProfileApi {
  return {
    async updateDisplayName(displayName) {
      return requestCallApi(client, publicUserSchema, '/me', {
        method: 'PATCH',
        body: { displayName },
      });
    },
  };
}

/** Gemeinsamer Client inklusive Anruf-/Push-, Profil-, Chat-Organisation-, Gruppen- und Geräte-Umzug-Methoden. */
export type NexusApiClient = ApiClient &
  CallsApi &
  KeyTransferApi &
  ProfileApi &
  ChatOrgApi &
  GroupAdminApi;

/**
 * Erzeugt den gemeinsamen Client. Injizierbarer Konstruktor für Tests.
 */
export function createApiClient(
  ApiClientCtor: typeof ApiClient = ApiClient,
): NexusApiClient {
  const client = new ApiClientCtor(apiClientOptions());
  // Jeder erfolgreiche Token-Refresh (auch aus dem SDK bei 401) weckt die
  // Offline-Outbox: gescheiterte Sends dürfen danach erneut versucht werden.
  const refreshable = client as unknown as { refresh?: unknown };
  if (typeof refreshable.refresh === 'function') {
    // Gebunden, damit `this`/private Felder des ApiClient erhalten bleiben.
    const originalRefresh = (refreshable.refresh as () => Promise<unknown>).bind(client);
    refreshable.refresh = async () => {
      const bundle = await originalRefresh();
      notifyAuthRefreshed();
      return bundle;
    };
  }
  return Object.assign(client, callsApiFor(client), keyTransferApiFor(client), profileApiFor(client), chatOrgApiFor(client), groupAdminApiFor(client));
}

/**
 * Ein gemeinsamer ApiClient pro Tab/App-Instanz.
 * Der Access-Token lebt nur im Speicher; Refresh läuft über das
 * HttpOnly-Cookie. Bei endgültigem Ablauf informieren wir die UI.
 *
 * `let`: Beim Serverwechsel wird der Client neu erzeugt (Live-Binding, alle
 * Importeure sehen die neue Instanz). Der In-Memory-Token gehört zum alten
 * Server, daher lädt die UI nach dem Wechsel bewusst neu.
 */
export let apiClient: NexusApiClient = createApiClient();

/** Erzeugt den gemeinsamen Client neu (z. B. nach Serverwechsel). */
export function reinitializeApiClient(): NexusApiClient {
  resetCallApiTokenCache();
  apiClient = createApiClient();
  return apiClient;
}

if (typeof window !== 'undefined') {
  window.addEventListener(SERVER_CHANGED_EVENT, () => {
    reinitializeApiClient();
  });
}

export const SESSION_EXPIRED_EVENT = 'nexus:session-expired';

/** Erfolgreicher Token-Refresh (Event für die Offline-Outbox). */
export const AUTH_REFRESHED_EVENT = 'nexus:auth-refreshed';

function notifyAuthRefreshed(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(AUTH_REFRESHED_EVENT));
}
