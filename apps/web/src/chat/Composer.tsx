import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Alert, Button, Spinner } from '../components/ui';
import { clearDraft, readDraft, writeDraft } from './drafts';
import type { ChatMessageView } from './messageModel';
import type { SendFileStage } from '../hooks/useConversation';

const STAGE_LABELS: Record<SendFileStage, string> = {
  reading: 'Datei wird gelesen …',
  encrypting: 'Datei wird verschlüsselt …',
  uploading: 'Verschlüsselter Anhang wird hochgeladen …',
  sending: 'Nachricht wird gesendet …',
  done: 'Fertig',
};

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
  const [text, setText] = useState('');
  const [fileStage, setFileStage] = useState<SendFileStage | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const loadedConversationRef = useRef<string | null>(null);
  const wasEditingRef = useRef(false);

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

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    } else if (event.key === 'Escape') {
      if (editing !== null) onCancelEdit();
      else onCancelReply();
    }
  }

  async function upload(file: File): Promise<void> {
    setFileError(null);
    setFileStage('reading');
    try {
      await onSendFile(file, null, (stage) => setFileStage(stage));
      setRetryFile(null);
    } catch (cause) {
      setRetryFile(file);
      setFileError(
        cause instanceof Error && cause.message ? cause.message : 'Anhang-Upload fehlgeschlagen.',
      );
    } finally {
      setFileStage(null);
    }
  }

  async function onPickFile(files: FileList | null): Promise<void> {
    const file = files?.[0];
    if (!file || disabled) return;
    await upload(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  return (
    <div className="border-t border-white/5 bg-zinc-950/70 px-3 pt-3 pb-[calc(0.75rem_+_env(safe-area-inset-bottom))] backdrop-blur">
      {editing !== null ? (
        <div className="mb-2 flex items-center justify-between rounded-lg border-l-2 border-amber-400/60 bg-white/5 px-3 py-1.5 text-xs text-zinc-400">
          <span>Nachricht bearbeiten</span>
          <button
            type="button"
            onClick={onCancelEdit}
            aria-label="Bearbeiten abbrechen"
            className="focus-ring rounded px-1 text-zinc-400 hover:text-zinc-200"
          >
            ✕
          </button>
        </div>
      ) : replyTo !== null ? (
        <div className="mb-2 flex items-center justify-between rounded-lg border-l-2 border-indigo-400/60 bg-white/5 px-3 py-1.5 text-xs text-zinc-400">
          <span className="truncate">Antwort: {replyTo.body ?? '📎 Anhang'}</span>
          <button
            type="button"
            onClick={onCancelReply}
            aria-label="Antwort abbrechen"
            className="focus-ring rounded px-1 text-zinc-400 hover:text-zinc-200"
          >
            ✕
          </button>
        </div>
      ) : null}

      {fileStage !== null ? (
        <div className="mb-2 flex items-center gap-2 text-xs text-zinc-400">
          <Spinner /> {STAGE_LABELS[fileStage]}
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
              Erneut versuchen
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-end gap-2">
        <input
          ref={fileInputRef}
          data-testid="message-attach-input"
          type="file"
          className="hidden"
          onChange={(event) => void onPickFile(event.target.files)}
        />
        <Button
          variant="ghost"
          type="button"
          title="Anhang hinzufügen"
          aria-label="Anhang hinzufügen"
          disabled={disabled === true || fileStage !== null || sending || editing !== null}
          onClick={() => fileInputRef.current?.click()}
          className="px-2.5"
        >
          📎
        </Button>

        <textarea
          ref={textareaRef}
          data-testid="message-input"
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
          onBlur={onStopTyping}
          onKeyDown={onKeyDown}
          placeholder="Nachricht schreiben … (Enter sendet, Shift+Enter = Zeilenumbruch)"
          rows={1}
          className="focus-ring max-h-40 min-h-10 flex-1 resize-none rounded-xl border border-white/10 bg-zinc-900/80 px-3 py-2 text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-500"
        />

        <Button
          data-testid="message-send"
          type="button"
          onClick={() => void submit()}
          disabled={disabled === true || text.trim() === ''}
          pending={sending}
        >
          {editing !== null ? 'Speichern' : 'Senden'}
        </Button>
      </div>
    </div>
  );
}
