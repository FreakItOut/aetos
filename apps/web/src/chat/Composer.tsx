import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Alert, Button, Spinner } from '../components/ui';
import { CloseIcon, MicIcon, PaperclipIcon, SendIcon, SquareIcon } from '../components/icons';
import { clearDraft, readDraft, writeDraft } from './drafts';
import { readEnterToSend } from '../lib/chatPreferences';
import { formatFileSize } from './timeFormat';
import type { ChatMessageView } from './messageModel';
import type { SendFileStage } from '../hooks/useConversation';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

const STAGE_KEYS: Record<SendFileStage, TranslationKey> = {
  reading: 'composer.stage.reading',
  encrypting: 'composer.stage.encrypting',
  uploading: 'composer.stage.uploading',
  sending: 'composer.stage.sending',
  done: 'composer.stage.done',
};

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** Obergrenze pro Anhang (wie im bisherigen Upload-Pfad, hier nur sichtbar geprüft). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Sprachnachrichten: hartes Limit, danach wird automatisch gesendet. */
export const MAX_VOICE_MS = 5 * 60 * 1000;

export function preferredVoiceMime(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: 'audio/webm;codecs=opus', extension: 'webm' },
    { mimeType: 'audio/ogg', extension: 'ogg' },
    { mimeType: 'audio/webm', extension: 'webm' },
  ];
  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    for (const candidate of candidates) {
      try {
        if (MediaRecorder.isTypeSupported(candidate.mimeType)) return candidate;
      } catch {
        // nächster Kandidat
      }
    }
  }
  return candidates[0]!;
}

function voiceClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${String(safe % 60).padStart(2, '0')}`;
}

/** Offensichtliche ausführbare Dateien nicht per Chat verteilen. */
const BLOCKED_EXTENSIONS = new Set([
  'exe',
  'msi',
  'bat',
  'cmd',
  'com',
  'scr',
  'ps1',
  'vbs',
  'jar',
  'app',
  'dll',
]);

/** Liefert eine sichtbare Fehlermeldung oder `null`, wenn die Datei ok ist. */
export function attachmentValidationError(file: File, t?: Translate): string | null {
  if (file.size <= 0) return t ? t('composer.error.empty') : 'Datei ist leer.';
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return t
      ? t('composer.error.tooLarge', { size: formatFileSize(MAX_ATTACHMENT_BYTES) })
      : `Datei ist zu groß (max. ${formatFileSize(MAX_ATTACHMENT_BYTES)}).`;
  }
  const dot = file.name.lastIndexOf('.');
  const extension = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  if (BLOCKED_EXTENSIONS.has(extension)) {
    return t
      ? t('composer.error.blockedType')
      : 'Dieser Dateityp ist aus Sicherheitsgründen nicht erlaubt.';
  }
  return null;
}

export function Composer({
  conversationId,
  disabled,
  sending,
  replyTo,
  editing,
  onCancelReply,
  onCancelEdit,
  onSendText,
  onSubmitEdit,
  onSendFile,
  onTyping,
  onStopTyping,
}: {
  /** Für Entwürfe pro Konversation (`nexus.draft.<id>`). */
  conversationId?: string | null | undefined;
  disabled?: boolean | undefined;
  sending: boolean;
  replyTo: ChatMessageView | null;
  editing: ChatMessageView | null;
  onCancelReply: () => void;
  onCancelEdit: () => void;
  onSendText: (body: string, replyToMessageId?: string | null) => Promise<void>;
  onSubmitEdit: (targetMessageId: string, body: string) => Promise<void>;
  onSendFile: (
    file: File,
    caption?: string | null,
    onProgress?: (stage: SendFileStage, progress: number) => void,
  ) => Promise<void>;
  onTyping: () => void;
  onStopTyping: () => void;
}): ReactNode {
  const t = useT();
  const [text, setText] = useState('');
  const [fileStage, setFileStage] = useState<SendFileStage | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragDepthRef = useRef(0);

  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingLevel, setRecordingLevel] = useState(0);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const cancelledRef = useRef(false);
  const stoppingRef = useRef(false);
  const recordingStartedRef = useRef(0);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const meterFrameRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);

  const loadedConversationRef = useRef<string | null>(null);
  const wasEditingRef = useRef(false);

  const canAttach = disabled !== true && editing === null;

  // Konversationswechsel: Entwurf wiederherstellen. Während Edit hat der
  // Edit-Text Vorrang (kein Überschreiben des Entwurfs).
  useEffect(() => {
    if (conversationId === null || conversationId === undefined) return;
    if (loadedConversationRef.current === conversationId) return;
    loadedConversationRef.current = conversationId;
    if (editing === null) setText(readDraft(conversationId));
  }, [conversationId, editing]);

  // Bearbeiten: aktuellen Body in den Composer laden; nach dem Ende wieder
  // den (unveränderten) Entwurf anzeigen.
  useEffect(() => {
    if (editing !== null) {
      wasEditingRef.current = true;
      setText(editing.body ?? '');
      return;
    }
    if (wasEditingRef.current) {
      wasEditingRef.current = false;
      if (conversationId !== null && conversationId !== undefined) {
        setText(readDraft(conversationId));
      }
    }
  }, [editing, conversationId]);

  // Textarea mit dem Inhalt wachsen lassen (bis zur max-h-Grenze).
  useEffect(() => {
    const element = textareaRef.current;
    if (element === null || element.scrollHeight <= 0) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [text]);

  // Escape bricht Reply/Edit auch ohne Fokus im Textfeld ab. Dialoge (z. B.
  // die Bildvorschau) behalten ihr eigenes Escape-Verhalten.
  useEffect(() => {
    if (replyTo === null && editing === null) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"]') !== null) return;
      if (editing !== null) onCancelEdit();
      else onCancelReply();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [replyTo, editing, onCancelReply, onCancelEdit]);

  // Aufnahme beim Unmount hart beenden; es darf kein Upload mehr starten.
  // StrictMode führt den Effekt im Dev-Modus cleanup → setup aus. Wie bei der
  // Outbox muss der Lifecycle-Ref beim (Re-)Mount wieder auf „aktiv" stehen.
  useEffect(() => {
    unmountedRef.current = false;
    cancelledRef.current = false;
    stoppingRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancelledRef.current = true;
      const recorder = recorderRef.current;
      if (recorder !== null) {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // egal
          }
        }
      }
      cleanupRecording();
    };
  }, []);

  function cleanupRecording(): void {
    if (recordingTimerRef.current !== null) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (meterFrameRef.current !== null) {
      cancelAnimationFrame(meterFrameRef.current);
      meterFrameRef.current = null;
    }
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream !== null) {
      for (const track of stream.getTracks()) track.stop();
    }
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context !== null) void context.close().catch(() => undefined);
    recorderRef.current = null;
    chunksRef.current = [];
    stoppingRef.current = false;
    if (!unmountedRef.current) {
      setRecordingLevel(0);
      setRecording(false);
      setRecordingSeconds(0);
    }
  }

  function startLevelMeter(stream: MediaStream): void {
    const Ctor =
      typeof window !== 'undefined'
        ? (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (Ctor === undefined) return;
    try {
      const context = new Ctor();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      audioContextRef.current = context;
      const data = new Uint8Array(analyser.fftSize);
      const tick = (): void => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const value of data) {
          peak = Math.max(peak, Math.abs(value - 128) / 128);
        }
        setRecordingLevel(Math.min(1, peak * 1.6));
        meterFrameRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // Pegel ist optional; Aufnahme bleibt möglich.
    }
  }

  async function startVoiceRecording(): Promise<void> {
    if (!canAttach || recording || recorderRef.current !== null) return;
    setRecordingError(null);
    setFileError(null);
    if (
      typeof navigator === 'undefined' ||
      navigator.mediaDevices?.getUserMedia === undefined ||
      typeof MediaRecorder === 'undefined'
    ) {
      setRecordingError(t('composer.voice.unsupported'));
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      const name = cause instanceof DOMException ? cause.name : '';
      setRecordingError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? t('composer.voice.permissionDenied')
          : name === 'NotFoundError' || name === 'DevicesNotFoundError'
            ? t('composer.voice.noMicrophone')
            : cause instanceof Error && cause.message !== ''
              ? cause.message
              : t('composer.voice.error'),
      );
      return;
    }
    if (unmountedRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    const preferred = preferredVoiceMime();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(
        stream,
        preferred.mimeType !== '' ? { mimeType: preferred.mimeType } : undefined,
      );
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch (cause) {
        for (const track of stream.getTracks()) track.stop();
        setRecordingError(
          cause instanceof Error && cause.message !== ''
            ? cause.message
            : t('composer.voice.error'),
        );
        return;
      }
    }

    chunksRef.current = [];
    cancelledRef.current = false;
    recordingStartedRef.current = Date.now();
    recorderRef.current = recorder;
    streamRef.current = stream;
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => finishVoiceRecording();
    try {
      recorder.start(250);
    } catch (cause) {
      cleanupRecording();
      setRecordingError(
        cause instanceof Error && cause.message !== ''
          ? cause.message
          : t('composer.voice.error'),
      );
      return;
    }
    setRecording(true);
    setRecordingSeconds(0);
    startLevelMeter(stream);
    recordingTimerRef.current = setInterval(() => {
      const elapsed = Date.now() - recordingStartedRef.current;
      setRecordingSeconds(Math.floor(elapsed / 1000));
      if (elapsed >= MAX_VOICE_MS) stopVoiceRecording(true);
    }, 250);
  }

  function stopVoiceRecording(send: boolean): void {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    cancelledRef.current = !send;
    const recorder = recorderRef.current;
    if (recorder !== null && recorder.state !== 'inactive') {
      try {
        recorder.stop();
        return;
      } catch {
        // fällt unten auf manuelles Finalisieren zurück
      }
    }
    finishVoiceRecording();
  }

  function finishVoiceRecording(): void {
    const recorder = recorderRef.current;
    const chunks = chunksRef.current;
    const duration = Math.max(
      1,
      Math.round((Date.now() - recordingStartedRef.current) / 1000),
    );
    const cancelled = cancelledRef.current;
    const mimeType = recorder?.mimeType !== undefined && recorder.mimeType !== ''
      ? recorder.mimeType
      : preferredVoiceMime().mimeType;
    cleanupRecording();
    setRecording(false);
    setRecordingSeconds(0);
    if (cancelled || unmountedRef.current || chunks.length === 0) return;

    const type = mimeType !== '' ? mimeType : 'audio/webm';
    const extension = type.includes('ogg') ? 'ogg' : 'webm';
    const blob = new Blob(chunks, { type });
    if (blob.size === 0) return;
    const file = new File([blob], `voice-${duration}s.${extension}`, { type });
    void upload(file);
  }

  async function submit(): Promise<void> {
    const body = text;
    if (body.trim() === '' || disabled) return;
    onStopTyping();
    if (editing !== null) {
      setText('');
      onCancelEdit();
      try {
        await onSubmitEdit(editing.id, body);
      } catch {
        // Fehler oben als Alert; Body wiederherstellen.
        setText(body);
      }
      return;
    }
    setText('');
    try {
      await onSendText(body, replyTo?.id ?? null);
      if (conversationId !== null && conversationId !== undefined) clearDraft(conversationId);
      onCancelReply();
    } catch {
      // Sendefehler: Nachricht als „nicht gesendet" + Retry in der Liste.
      // Der Entwurf bleibt im Speicher erhalten (Löschen nur nach Erfolg).
    }
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter') {
      const sendsWithEnter = readEnterToSend();
      const explicitSend = event.ctrlKey || event.metaKey;
      if (!event.shiftKey && (sendsWithEnter || explicitSend)) {
        event.preventDefault();
        void submit();
      } else if (!event.shiftKey && !sendsWithEnter) {
        // Einstellung „Enter sendet" aus: Enter bleibt ein Zeilenumbruch,
        // Strg/Cmd+Enter sendet weiterhin.
        return;
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      if (editing !== null) onCancelEdit();
      else onCancelReply();
    }
  }

  async function upload(file: File): Promise<boolean> {
    setFileError(null);
    setFileStage('reading');
    try {
      await onSendFile(file, null, (stage) => setFileStage(stage));
      setRetryFile(null);
      return true;
    } catch (cause) {
      setRetryFile(file);
      setFileError(
        cause instanceof Error && cause.message ? cause.message : t('composer.error.upload'),
      );
      return false;
    } finally {
      setFileStage(null);
    }
  }

  async function uploadFiles(files: File[]): Promise<void> {
    if (!canAttach || files.length === 0) return;
    const problems = files
      .map((file) => {
        const problem = attachmentValidationError(file, t);
        return problem === null ? null : `${file.name}: ${problem}`;
      })
      .filter((problem): problem is string => problem !== null);
    if (problems.length > 0) {
      setRetryFile(null);
      setFileError(problems.join(' '));
      return;
    }
    for (const file of files) {
      const ok = await upload(file);
      if (!ok) return;
    }
  }

  async function onPickFile(files: FileList | null): Promise<void> {
    const list = files === null ? [] : Array.from(files);
    if (list.length === 0 || !canAttach) return;
    await uploadFiles(list);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function hasFilePayload(event: ReactDragEvent<HTMLDivElement>): boolean {
    const types = event.dataTransfer?.types;
    return types !== undefined && Array.from(types).includes('Files');
  }

  function onDragEnter(event: ReactDragEvent<HTMLDivElement>): void {
    if (!canAttach || !hasFilePayload(event)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }

  function onDragOver(event: ReactDragEvent<HTMLDivElement>): void {
    if (!canAttach || !hasFilePayload(event)) return;
    event.preventDefault();
    if (event.dataTransfer !== undefined) event.dataTransfer.dropEffect = 'copy';
  }

  function onDragLeave(event: ReactDragEvent<HTMLDivElement>): void {
    if (!hasFilePayload(event)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  }

  function onDrop(event: ReactDragEvent<HTMLDivElement>): void {
    if (!hasFilePayload(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (!canAttach) {
      setFileError(t('composer.error.attachWhileEditing'));
      return;
    }
    const files = event.dataTransfer?.files;
    if (files === undefined || files.length === 0) return;
    void uploadFiles(Array.from(files));
  }

  function onPaste(event: ReactClipboardEvent<HTMLTextAreaElement>): void {
    let files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) {
      files = Array.from(event.clipboardData?.items ?? [])
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
    }
    if (files.length === 0) return;
    event.preventDefault();
    if (!canAttach) {
      setFileError(t('composer.error.attachWhileEditing'));
      return;
    }
    void uploadFiles(files);
  }

  return (
    <div
      data-testid="composer-dropzone"
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`relative border-t border-nx-border bg-nx-bg/85 px-3 pt-3 pb-[calc(0.75rem_+_env(safe-area-inset-bottom))] backdrop-blur ${
        dragActive ? 'ring-2 ring-[var(--nx-accent)] ring-inset' : ''
      }`}
    >
      {dragActive ? (
        <div
          data-testid="composer-drop-hint"
          className="pointer-events-none absolute inset-1.5 z-10 grid place-items-center rounded-xl border-2 border-dashed border-[var(--nx-accent-border)] bg-nx-bg/90 text-sm font-medium text-nx-accent"
        >
          {t('composer.dropHint')}
        </div>
      ) : null}

      {editing !== null ? (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-[var(--nx-radius-control)] border border-nx-border border-l-2 border-l-amber-400/70 bg-nx-surface-2 px-3 py-1.5 text-xs text-nx-muted">
          <span className="truncate">{t('composer.editing')}</span>
          <button
            type="button"
            onClick={onCancelEdit}
            aria-label={t('composer.cancelEdit')}
            className="focus-ring shrink-0 rounded p-1 text-nx-muted hover:bg-nx-surface-3 hover:text-nx-text"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      ) : replyTo !== null ? (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-[var(--nx-radius-control)] border border-nx-border border-l-2 border-l-[var(--nx-accent)] bg-nx-surface-2 px-3 py-1.5 text-xs text-nx-muted">
          <span className="truncate">
            {t('composer.reply', { body: replyTo.body ?? t('chat.message.attachment') })}
          </span>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label={t('composer.cancelReply')}
            className="focus-ring shrink-0 rounded p-1 text-nx-muted hover:bg-nx-surface-3 hover:text-nx-text"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      ) : null}

      {fileStage !== null ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-2 flex items-center gap-2 text-xs text-nx-muted"
        >
          <Spinner /> {t(STAGE_KEYS[fileStage])}
        </div>
      ) : null}

      {recordingError !== null ? (
        <div className="mb-2" data-testid="voice-error">
          <Alert>{recordingError}</Alert>
        </div>
      ) : null}

      {fileError !== null ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <Alert>{fileError}</Alert>
          </div>
          {retryFile !== null ? (
            <Button
              data-testid="message-attach-retry"
              variant="ghost"
              className="px-2.5 py-1.5 text-xs"
              disabled={fileStage !== null}
              onClick={() => {
                const file = retryFile;
                if (file !== null) void upload(file);
              }}
            >
              {t('common.retry')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {sending ? (
        <span className="sr-only" role="status" aria-live="polite">
          {t('a11y.sending')}
        </span>
      ) : null}

      {recording ? (
        <div
          data-testid="voice-recorder"
          className="flex items-center gap-2 rounded-[var(--nx-radius-control)] border border-rose-400/30 bg-rose-500/5 px-2.5 py-2"
        >
          <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-rose-400" />
          <span
            data-testid="voice-timer"
            className="shrink-0 text-sm font-medium tabular-nums text-nx-text"
          >
            {voiceClock(recordingSeconds)}
          </span>
          <span
            data-testid="voice-level"
            aria-hidden
            className="flex h-6 min-w-0 flex-1 items-center justify-center gap-0.5"
          >
            {Array.from({ length: 14 }).map((_, index) => (
              <span
                key={index}
                className="w-1 rounded-full bg-rose-400/80"
                style={{
                  height: `${Math.max(
                    12,
                    Math.min(100, recordingLevel * 100 * (0.35 + 0.65 * ((index % 4) / 3))),
                  )}%`,
                }}
              />
            ))}
          </span>
          <span className="sr-only" role="status" aria-live="polite">
            {t('composer.voice.recording', { time: voiceClock(recordingSeconds) })}
          </span>
          <Button
            data-testid="voice-cancel"
            variant="subtle"
            type="button"
            className="nx-btn-icon shrink-0"
            aria-label={t('composer.voice.cancel')}
            title={t('composer.voice.cancel')}
            onClick={() => stopVoiceRecording(false)}
          >
            <CloseIcon size={17} />
          </Button>
          <Button
            data-testid="voice-stop"
            type="button"
            className="shrink-0 px-2.5"
            aria-label={t('composer.voice.send')}
            title={t('composer.voice.send')}
            onClick={() => stopVoiceRecording(true)}
          >
            <SquareIcon size={14} />
            <span className="hidden sm:inline">{t('composer.voice.send')}</span>
          </Button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            data-testid="message-attach-input"
            type="file"
            className="hidden"
            onChange={(event) => void onPickFile(event.target.files)}
          />
          <Button
            variant="subtle"
            type="button"
            title={t('composer.attach')}
            aria-label={t('composer.attach')}
            disabled={!canAttach || fileStage !== null || sending}
            onClick={() => fileInputRef.current?.click()}
            className="nx-btn-icon shrink-0"
          >
            <PaperclipIcon size={18} />
          </Button>
          <Button
            data-testid="voice-record"
            variant="subtle"
            type="button"
            title={t('composer.voice.start')}
            aria-label={t('composer.voice.start')}
            disabled={!canAttach || fileStage !== null || sending}
            onClick={() => void startVoiceRecording()}
            className="nx-btn-icon shrink-0"
          >
            <MicIcon size={18} />
          </Button>

          <textarea
            ref={textareaRef}
            data-testid="message-input"
            aria-label={t('composer.inputAria')}
            value={text}
            disabled={disabled === true}
            onChange={(event) => {
              const next = event.target.value;
              setText(next);
              // Während eines Edits keinen Entwurf überschreiben.
              if (editing === null && conversationId !== null && conversationId !== undefined) {
                writeDraft(conversationId, next);
              }
              onTyping();
            }}
            onPaste={onPaste}
            onBlur={onStopTyping}
            onKeyDown={onKeyDown}
            placeholder={t('composer.placeholder')}
            rows={1}
            className="nx-input focus-ring max-h-40 min-h-10 flex-1 resize-none py-2.5 leading-relaxed"
          />

          <Button
            data-testid="message-send"
            type="button"
            onClick={() => void submit()}
            disabled={disabled === true || text.trim() === ''}
            pending={sending}
            aria-label={editing !== null ? t('composer.save') : t('composer.send')}
            className="shrink-0"
          >
            <SendIcon size={16} />
            <span className="hidden sm:inline">
              {editing !== null ? t('composer.save') : t('composer.send')}
            </span>
          </Button>
        </div>
      )}
    </div>
  );
}
