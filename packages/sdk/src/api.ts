import { z } from 'zod';
import {
  DEVICE_INSTALL_HEADER,
  DEVICE_NAME_HEADER,
  DEVICE_PLATFORM_HEADER,
  ErrorCodes,
  attachmentSchema,
  attachmentUrlsResponseSchema,
  claimPrekeysResponseSchema,
  conversationDevicesResponseSchema,
  conversationSummarySchema,
  conversationsResponseSchema,
  deviceSchema,
  initAttachmentResponseSchema,
  keyUploadResponseSchema,
  loginResponseSchema,
  messageSchema,
  messagesResponseSchema,
  myProfileSchema,
  okResponseSchema,
  passkeySummarySchema,
  rtcTokenResponseSchema,
  sessionBundleSchema,
  sessionInfoSchema,
  totpEnableResponseSchema,
  totpSetupResponseSchema,
  userDevicesResponseSchema,
  usersResponseSchema,
  wsTicketResponseSchema,
  type Attachment,
  type AttachmentUrlsResponse,
  type ChatMessage,
  type ClaimPrekeysRequest,
  type ConversationDevice,
  type ConversationSummary,
  type CreateConversationRequest,
  type Device,
  type DeviceKeyUpload,
  type DevicePlatform,
  type InitAttachmentRequest,
  type InitAttachmentResponse,
  type KeyUploadResponse,
  type LoginRequest,
  type LoginResponse,
  type MessagesResponse,
  type MyProfile,
  type PasskeySummary,
  type PrekeyBundle,
  type RegisterRequest,
  type RtcTokenResponse,
  type SendMessageRequest,
  type SessionBundle,
  type SessionInfo,
  type TotpEnableResponse,
  type TotpSetupResponse,
  type TotpVerifyRequest,
  type UserDevicesResponse,
  type UsersResponse,
  type WsTicketResponse,
} from '@nexus/protocol';

/** Fehlerantwort der API, zusätzlich mit Netzwerkfehlern als `network_error`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});

const sessionsEnvelopeSchema = z.object({ sessions: z.array(sessionInfoSchema) });
const devicesEnvelopeSchema = z.object({ devices: z.array(deviceSchema) });
const passkeysEnvelopeSchema = z.object({ passkeys: z.array(passkeySummarySchema) });
const okEnvelopeSchema = z.object({ ok: z.literal(true) });
const passkeyOptionsEnvelopeSchema = z.object({
  challengeId: z.string().optional(),
  options: z.unknown(),
});

type RequestInitLite = {
  method?: string;
  body?: unknown;
  auth?: 'required' | 'optional' | 'none';
  retryOn401?: boolean;
};

export interface ApiClientOptions {
  /** Basis-URL, z. B. "/api/v1" (Default) oder "http://localhost:8080/api/v1". */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Für die Geräteverwaltung: lesbare Gerätenamen/Plattform. */
  deviceName?: string;
  devicePlatform?: DevicePlatform;
  /**
   * Stabile Installations-ID dieses Browser-Profils/dieser App-Installation
   * (clientseitig persistiert). Verhindert, dass zwei Installationen mit
   * gleichem Name+Plattform dieselbe Server-Device-ID bekommen.
   */
  deviceInstallId?: string;
  /** Wird gerufen, wenn die Session endgültig ungültig ist (Refresh fehlgeschlagen). */
  onSessionExpired?: () => void;
}

/** Anmeldedaten im Speicher halten; Refresh läuft über das HttpOnly-Cookie. */
const REFRESH_MARGIN_MS = 30_000;

/** Entfernt alle abschließenden `/` — ohne Regex, daher kein ReDoS-Risiko. */
function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47 /* '/' */) end -= 1;
  return value.slice(0, end);
}

export class ApiClient {
  readonly baseUrl: string;
  #fetch: typeof fetch;
  #accessToken: string | null = null;
  #accessTokenExpiresAt = 0;
  #refreshPromise: Promise<SessionBundle> | null = null;
  #deviceName: string | null;
  #devicePlatform: DevicePlatform;
  #deviceInstallId: string | null;
  #onSessionExpired: (() => void) | null;
  /** Aktuelles Gerät (aus dem Login-/Refresh-Bundle; für E2EE/NexusE2EE). */
  #currentDevice: Device | null = null;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = stripTrailingSlashes(options.baseUrl ?? '/api/v1');
    this.#fetch = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.#deviceName = options.deviceName ?? null;
    this.#devicePlatform = options.devicePlatform ?? 'unknown';
    this.#deviceInstallId = options.deviceInstallId ?? null;
    this.#onSessionExpired = options.onSessionExpired ?? null;
  }

  get hasSession(): boolean {
    return this.#accessToken !== null;
  }

  get hasFreshAccessToken(): boolean {
    return (
      this.#accessToken !== null && Date.now() < this.#accessTokenExpiresAt - REFRESH_MARGIN_MS
    );
  }

  /** Nach Login/Refresh/Registrierung aufrufen, um den Access-Token zu übernehmen. */
  applySession(bundle: SessionBundle): void {
    this.#accessToken = bundle.accessToken.token;
    this.#accessTokenExpiresAt = Date.parse(bundle.accessToken.expiresAt);
    // Setter: Gerät aus dem Bundle merken (login/register/refresh/…).
    this.#currentDevice = bundle.device;
  }

  clearSession(): void {
    this.#accessToken = null;
    this.#accessTokenExpiresAt = 0;
    this.#currentDevice = null;
  }

  /** ID des aktuellen Geräts (aus dem Login-/Refresh-Bundle); null, solange keine Session. */
  get currentDeviceId(): string | null {
    return this.#currentDevice?.id ?? null;
  }

  /** Aktuelles Gerät (aus dem Login-/Refresh-Bundle). */
  get currentDevice(): Device | null {
    return this.#currentDevice;
  }

  // ── Auth ──────────────────────────────────────────────────────────────

  async register(input: RegisterRequest): Promise<SessionBundle> {
    const bundle = await this.#request(sessionBundleSchema, '/auth/register', {
      method: 'POST',
      body: input,
      auth: 'none',
    });
    this.applySession(bundle);
    return bundle;
  }

  async login(input: LoginRequest): Promise<LoginResponse> {
    const response = await this.#request(loginResponseSchema, '/auth/login', {
      method: 'POST',
      body: input,
      auth: 'none',
    });
    if (response.status === 'ok') this.applySession(response);
    return response;
  }

  async completeMfa(input: TotpVerifyRequest): Promise<SessionBundle> {
    const bundle = await this.#request(sessionBundleSchema, '/auth/totp/verify', {
      method: 'POST',
      body: input,
      auth: 'none',
    });
    this.applySession(bundle);
    return bundle;
  }

  async refresh(): Promise<SessionBundle> {
    if (!this.#refreshPromise) {
      this.#refreshPromise = this.#request(sessionBundleSchema, '/auth/refresh', {
        method: 'POST',
        auth: 'none',
      })
        .then((bundle) => {
          this.applySession(bundle);
          return bundle;
        })
        .catch((error: unknown) => {
          this.clearSession();
          this.#onSessionExpired?.();
          throw error;
        })
        .finally(() => {
          this.#refreshPromise = null;
        });
    }
    return this.#refreshPromise;
  }

  async logout(allDevices = false): Promise<void> {
    try {
      await this.#request(okEnvelopeSchema, '/auth/logout', {
        method: 'POST',
        body: { allDevices },
      });
    } finally {
      this.clearSession();
    }
  }

  // ── Profil & Sessions ─────────────────────────────────────────────────

  async me(): Promise<MyProfile> {
    return this.#request(myProfileSchema, '/me');
  }

  async sessions(): Promise<SessionInfo[]> {
    const res = await this.#request(sessionsEnvelopeSchema, '/auth/sessions');
    return res.sessions;
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.#request(okEnvelopeSchema, `/auth/sessions/${sessionId}`, {
      method: 'DELETE',
    });
  }

  // ── Geräte ────────────────────────────────────────────────────────────

  async devices(): Promise<Device[]> {
    const res = await this.#request(devicesEnvelopeSchema, '/devices');
    return res.devices;
  }

  async renameDevice(deviceId: string, name: string): Promise<Device> {
    return this.#request(deviceSchema, `/devices/${deviceId}`, {
      method: 'PATCH',
      body: { name },
    });
  }

  async revokeDevice(deviceId: string): Promise<void> {
    await this.#request(okEnvelopeSchema, `/devices/${deviceId}/revoke`, { method: 'POST' });
  }

  // ── Nutzer & Echtzeit ─────────────────────────────────────────────────

  async users(query?: string): Promise<UsersResponse> {
    const suffix = query ? `?query=${encodeURIComponent(query)}` : '';
    return this.#request(usersResponseSchema, `/users${suffix}`);
  }

  async wsTicket(): Promise<WsTicketResponse> {
    return this.#request(wsTicketResponseSchema, '/ws/ticket', { method: 'POST' });
  }

  // ── E2EE-Schlüssel (Phase 2) ──────────────────────────────────────────

  /** Lädt den öffentlichen Schlüsselbund dieses Geräts hoch. */
  async uploadDeviceKeys(upload: DeviceKeyUpload): Promise<KeyUploadResponse> {
    return this.#request(keyUploadResponseSchema, '/keys/device', {
      method: 'PUT',
      body: upload,
    });
  }

  /** Fordert für die Zielgeräte je einen Prekey-Bundle an (verbraucht OPKs). */
  async claimPrekeys(input: ClaimPrekeysRequest): Promise<PrekeyBundle[]> {
    const response = await this.#request(claimPrekeysResponseSchema, '/keys/claim', {
      method: 'POST',
      body: input,
    });
    return response.bundles;
  }

  /** Geräte eines Nutzers (mit `hasKeys` für die Verschlüsselungsplanung). */
  async userDevices(userId: string): Promise<UserDevicesResponse['devices']> {
    const response = await this.#request(
      userDevicesResponseSchema,
      `/users/${encodeURIComponent(userId)}/devices`,
    );
    return response.devices;
  }

  // ── TOTP ──────────────────────────────────────────────────────────────

  async totpSetup(): Promise<TotpSetupResponse> {
    return this.#request(totpSetupResponseSchema, '/auth/totp/setup', { method: 'POST' });
  }

  async totpEnable(code: string): Promise<TotpEnableResponse> {
    return this.#request(totpEnableResponseSchema, '/auth/totp/enable', {
      method: 'POST',
      body: { code },
    });
  }

  async totpDisable(code: string): Promise<void> {
    await this.#request(okEnvelopeSchema, '/auth/totp/disable', {
      method: 'POST',
      body: { code },
    });
  }

  // ── Passkeys ──────────────────────────────────────────────────────────

  /** Options sind WebAuthn-JSON; die App reicht sie an @simplewebauthn/browser weiter. */
  async passkeyRegisterOptions(): Promise<unknown> {
    const res = await this.#request(
      passkeyOptionsEnvelopeSchema,
      '/auth/webauthn/register/options',
      {
        method: 'POST',
      },
    );
    return res.options;
  }

  async passkeyRegisterVerify(response: unknown, name?: string): Promise<PasskeySummary> {
    const res = await this.#request(
      z.object({ passkey: passkeySummarySchema }),
      '/auth/webauthn/register/verify',
      { method: 'POST', body: { response, ...(name ? { name } : {}) } },
    );
    return res.passkey;
  }

  async passkeyLoginOptions(handle?: string): Promise<{ challengeId: string; options: unknown }> {
    const res = await this.#request(passkeyOptionsEnvelopeSchema, '/auth/webauthn/login/options', {
      method: 'POST',
      body: { ...(handle ? { handle } : {}) },
      auth: 'none',
    });
    if (!res.challengeId) {
      throw new ApiError(500, ErrorCodes.INTERNAL, 'Server hat keine challengeId geliefert.');
    }
    return { challengeId: res.challengeId, options: res.options };
  }

  async passkeyLoginVerify(challengeId: string, response: unknown): Promise<SessionBundle> {
    const bundle = await this.#request(sessionBundleSchema, '/auth/webauthn/login/verify', {
      method: 'POST',
      body: { challengeId, response },
      auth: 'none',
    });
    this.applySession(bundle);
    return bundle;
  }

  async passkeys(): Promise<PasskeySummary[]> {
    const res = await this.#request(passkeysEnvelopeSchema, '/auth/webauthn/credentials');
    return res.passkeys;
  }

  async deletePasskey(credentialId: string): Promise<void> {
    await this.#request(okEnvelopeSchema, `/auth/webauthn/credentials/${credentialId}`, {
      method: 'DELETE',
    });
  }

  // ── Konversationen & Nachrichten (Phase 3) ────────────────────────────

  /** Neue DM oder Gruppe anlegen. */
  async createConversation(input: CreateConversationRequest): Promise<ConversationSummary> {
    return this.#request(conversationSummarySchema, '/conversations', {
      method: 'POST',
      body: input,
    });
  }

  /** Alle Konversationen des Nutzers. */
  async listConversations(): Promise<ConversationSummary[]> {
    const response = await this.#request(conversationsResponseSchema, '/conversations');
    return response.conversations;
  }

  /** Eine Konversation per ID. */
  async getConversation(conversationId: string): Promise<ConversationSummary> {
    return this.#request(
      conversationSummarySchema,
      `/conversations/${encodeURIComponent(conversationId)}`,
    );
  }

  /** Titel einer Konversation ändern. */
  async updateConversationTitle(
    conversationId: string,
    title: string,
  ): Promise<ConversationSummary> {
    return this.#request(
      conversationSummarySchema,
      `/conversations/${encodeURIComponent(conversationId)}`,
      {
        method: 'PATCH',
        body: { title },
      },
    );
  }

  /** Mitglied per Handle hinzufügen. */
  async addConversationMember(
    conversationId: string,
    handle: string,
  ): Promise<ConversationSummary> {
    return this.#request(
      conversationSummarySchema,
      `/conversations/${encodeURIComponent(conversationId)}/members`,
      { method: 'POST', body: { handle } },
    );
  }

  /** Mitglied entfernen. */
  async removeConversationMember(
    conversationId: string,
    userId: string,
  ): Promise<ConversationSummary> {
    return this.#request(
      conversationSummarySchema,
      `/conversations/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    );
  }

  /** Zielgeräte einer Konversation (für die Verschlüsselungsplanung). */
  async conversationDevices(conversationId: string): Promise<ConversationDevice[]> {
    const response = await this.#request(
      conversationDevicesResponseSchema,
      `/conversations/${encodeURIComponent(conversationId)}/devices`,
    );
    return response.devices;
  }

  /** Nachrichten mit Cursor-Pagination (`after`/`before` = Sequenznummern). */
  async listMessages(input: {
    conversationId: string;
    after?: number;
    before?: number;
    limit?: number;
  }): Promise<MessagesResponse> {
    const params = new URLSearchParams();
    if (input.after !== undefined) params.set('after', String(input.after));
    if (input.before !== undefined) params.set('before', String(input.before));
    if (input.limit !== undefined) params.set('limit', String(input.limit));
    const query = params.toString();
    return this.#request(
      messagesResponseSchema,
      `/conversations/${encodeURIComponent(input.conversationId)}/messages${query ? `?${query}` : ''}`,
    );
  }

  /** Geräteweise Envelopes senden (Idempotenz über `clientId`). */
  async sendMessage(conversationId: string, request: SendMessageRequest): Promise<ChatMessage> {
    return this.#request(
      messageSchema,
      `/conversations/${encodeURIComponent(conversationId)}/messages`,
      { method: 'POST', body: request },
    );
  }

  /** Lesestand setzen. */
  async markRead(conversationId: string, messageSeq: number): Promise<void> {
    await this.#request(
      okResponseSchema,
      `/conversations/${encodeURIComponent(conversationId)}/read`,
      {
        method: 'POST',
        body: { messageSeq },
      },
    );
  }

  // ── Sprachchat/Screen-Sharing (LiveKit) ───────────────────────────────

  /** Kurzlebiges LiveKit-JWT für eine Konversation, in der man Mitglied ist. */
  async rtcToken(conversationId: string): Promise<RtcTokenResponse> {
    return this.#request(rtcTokenResponseSchema, '/rtc/token', {
      method: 'POST',
      body: { conversationId },
    });
  }

  // ── Anhänge (verschlüsselt) ───────────────────────────────────────────

  /** Anhang anlegen und presigned Upload-URLs erhalten. */
  async initAttachment(input: InitAttachmentRequest): Promise<InitAttachmentResponse> {
    return this.#request(initAttachmentResponseSchema, '/attachments/init', {
      method: 'POST',
      body: input,
    });
  }

  /** Upload abschließen (Chunk-Prüfung). */
  async completeAttachment(attachmentId: string): Promise<Attachment> {
    return this.#request(
      attachmentSchema,
      `/attachments/${encodeURIComponent(attachmentId)}/complete`,
      { method: 'POST' },
    );
  }

  /** Presigned Download-URLs (autorisiert über Konversationsmitgliedschaft). */
  async attachmentUrls(attachmentId: string): Promise<AttachmentUrlsResponse> {
    return this.#request(
      attachmentUrlsResponseSchema,
      `/attachments/${encodeURIComponent(attachmentId)}/urls`,
    );
  }

  // ── Intern ────────────────────────────────────────────────────────────

  async #request<T>(schema: z.ZodType<T>, path: string, init: RequestInitLite = {}): Promise<T> {
    const { method = 'GET', body, auth = 'required', retryOn401 = true } = init;

    if (auth === 'required' && !this.hasFreshAccessToken) {
      try {
        await this.refresh();
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(401, ErrorCodes.UNAUTHORIZED, 'Keine gültige Session.');
      }
    }

    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.#deviceName) headers[DEVICE_NAME_HEADER] = this.#deviceName;
    headers[DEVICE_PLATFORM_HEADER] = this.#devicePlatform;
    if (this.#deviceInstallId) headers[DEVICE_INSTALL_HEADER] = this.#deviceInstallId;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth !== 'none' && this.#accessToken) {
      headers.authorization = `Bearer ${this.#accessToken}`;
    }

    let response: Response;
    try {
      response = await this.#fetch(`${this.baseUrl}${path}`, {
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

    if (response.status === 401 && auth === 'required' && retryOn401) {
      // Access-Token abgelaufen oder Session widerrufen → genau ein Refresh-Versuch.
      try {
        await this.refresh();
      } catch {
        throw await toApiError(response);
      }
      return this.#request(schema, path, { ...init, retryOn401: false });
    }

    if (!response.ok) {
      throw await toApiError(response);
    }

    if (response.status === 204) {
      const parsed = schema.safeParse(undefined);
      if (parsed.success) return parsed.data;
      throw new ApiError(204, ErrorCodes.INTERNAL, 'Antwort ohne Inhalt erwartet.');
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (cause) {
      throw new ApiError(500, ErrorCodes.INTERNAL, 'Antwort ist kein gültiges JSON.', {
        cause: cause instanceof Error ? cause.message : String(cause),
      });
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError(500, ErrorCodes.INTERNAL, 'Unerwartete Antwortstruktur.', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // kein JSON-Body
  }
  const parsed = errorEnvelopeSchema.safeParse(body);
  if (parsed.success) {
    const { code, message, details, requestId } = parsed.data.error;
    return new ApiError(response.status, code, message, details, requestId);
  }
  return new ApiError(
    response.status,
    ErrorCodes.INTERNAL,
    `Unerwarteter HTTP-Status ${response.status}.`,
  );
}
