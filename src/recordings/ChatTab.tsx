import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { RecordingDetailData } from './useRecording';
import {
  useRecordingThreads,
  type ConversationThread,
} from './useRecordingThreads';
import { useChatStream, type ChatMessage } from './useChatStream';
import ThreadsList from './ThreadsList';
import MessageMarkdown from './MessageMarkdown';

export interface ChatTabProps {
  /** Recording the chat is anchored to. May be null while it loads. */
  recording: RecordingDetailData | null;
  /** Friendly placeholder hint based on context (live vs past). */
  placeholder?: string;
}

function MessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  const containerCls = isUser ? 'justify-end' : 'justify-start';
  const bubbleCls = isUser
    ? 'bg-accent/15 border border-accent/30 text-fg'
    : message.error
      ? 'bg-danger/10 border border-danger/30 text-danger'
      : 'bg-surface-elevated/60 border border-border text-fg';
  // User messages are what they typed — render as plain text with preserved
  // whitespace. Assistant messages get the small markdown renderer so the
  // LLM's `**bold**`, lists, code, and links read as intended instead of as
  // literal punctuation. Error bubbles also fall back to plain text.
  const useMarkdown = isAssistant && !message.error;
  const layoutCls = useMarkdown
    ? 'max-w-[85%] rounded-lg px-3 py-2 text-sm break-words'
    : 'max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap leading-relaxed break-words';
  return (
    <div className={['flex w-full', containerCls].join(' ')}>
      <div className={[layoutCls, bubbleCls].join(' ')}>
        {useMarkdown ? (
          message.content ? (
            <MessageMarkdown text={message.content} />
          ) : message.pending ? null : (
            <span className="text-fg-muted">…</span>
          )
        ) : (
          message.content || (message.pending ? '' : isAssistant ? '…' : '')
        )}
        {message.pending && (
          <span className="ml-1 inline-block h-3 w-px align-middle bg-fg-muted animate-pulse" />
        )}
      </div>
    </div>
  );
}

/**
 * Per-recording chat surface. Composes:
 *   - <ThreadsList> across the top (THREADS header + "+ New" + collapsible rows)
 *   - active thread's message log in the middle
 *   - composer at the bottom
 *
 * State machine (driven by useRecordingThreads):
 *   - no recording yet                  → composer disabled, empty state
 *   - threads.length === 0              → composer enabled; first send creates
 *                                         a page_general thread lazily and
 *                                         rebinds it to the SSE-allocated
 *                                         conversation_id (see onConvAllocated)
 *   - threads.length === 1, page_general → that thread is auto-active
 *   - threads.length  >  1              → activeThread = last-selected (from
 *                                         localStorage) or most-recent; user
 *                                         can switch from the list
 *
 * Lazy first-message flow:
 *   1. User types into the composer with no active thread.
 *   2. We optimistically create a `page_general` row WITHOUT a thread_id
 *      (POST /api/v1/conversation-threads). This is set active immediately.
 *   3. sendMessage hits /api/v1/streaming/chat/stream with conversation_id=null.
 *   4. SSE `connected` event delivers the server-allocated conversation_id.
 *   5. onConversationAllocated fires → we PUT the row to bind thread_id.
 *   6. Future sends on this thread carry conversation_id, so the conversation
 *      survives reloads.
 */
export default function ChatTab({ recording, placeholder }: ChatTabProps) {
  const recordingId = recording?.id ?? null;
  const matterId = recording?.matter_id ?? null;
  const transcriptDocumentId = recording?.transcript_document_id ?? null;

  const threadsApi = useRecordingThreads(recordingId, matterId);

  // The active thread's `thread_id` is what the streaming endpoint uses. It
  // may be null for a freshly created page_general that hasn't received its
  // first message yet (server allocates it inside the SSE).
  const activeConversationId = threadsApi.activeThread?.thread_id ?? null;

  // Track the row id we're streaming into so the title-generated SSE event
  // can apply to the right row even if the user has since clicked away.
  const streamingRowIdRef = useRef<string | null>(null);

  const handleConvAllocated = useCallback(
    async (newConversationId: string) => {
      const rowId = streamingRowIdRef.current;
      if (!rowId) return;
      // Optimistic local patch so subsequent sends use the new id even if the
      // server PUT is slow.
      threadsApi.patchThreadIdLocal(rowId, newConversationId);
      try {
        await threadsApi.bindThreadConversation(rowId, newConversationId);
      } catch {
        // The local patch is enough to keep the next send valid; the server
        // PUT can retry on rename/refresh. Surface via thread error state on
        // the next refresh tick.
      }
    },
    [threadsApi],
  );

  const handleTitleGenerated = useCallback(
    (title: string, conversationId: string) => {
      // Find the row whose thread_id matches and patch its title.
      const match = threadsApi.threads.find((t) => t.thread_id === conversationId);
      if (match) threadsApi.patchThreadTitleLocal(match.id, title);
    },
    [threadsApi],
  );

  const chat = useChatStream({
    recordingId,
    conversationId: activeConversationId,
    matterId,
    transcriptDocumentId,
    onConversationAllocated: handleConvAllocated,
    onTitleGenerated: handleTitleGenerated,
  });

  // Clear the message log when switching threads so we don't briefly show
  // stale bubbles while history reloads.
  const lastConvRef = useRef<string | null>(activeConversationId);
  useEffect(() => {
    if (lastConvRef.current !== activeConversationId) {
      chat.clear();
      lastConvRef.current = activeConversationId;
    }
  }, [activeConversationId, chat]);

  // --- + New thread (eager) ---
  const onNewThread = useCallback(async () => {
    if (!recordingId) return;
    try {
      await threadsApi.createThread({
        thread_type: 'ad_hoc',
        title: 'New thread',
      });
    } catch {
      // error surfaced via threadsApi.error in the list panel
    }
  }, [recordingId, threadsApi]);

  // --- Send message ---
  const composerDisabled = !recordingId;
  const [draft, setDraft] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  // Sticky-scroll: auto-pin to bottom while user is at the bottom; release
  // when they scroll up to read older messages.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const distance = el.scrollHeight - (el.scrollTop + el.clientHeight);
      stickToBottomRef.current = distance < 80;
    };
    el.addEventListener('scroll', onScroll);
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  });

  // Auto-grow the textarea up to a sensible cap.
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    const next = Math.min(ta.scrollHeight, 160);
    ta.style.height = `${next}px`;
  }, [draft]);

  const submit = useCallback(async () => {
    if (composerDisabled || chat.sending) return;
    const text = draft.trim();
    if (!text || !recordingId) return;

    setDraft('');

    // If there's no active thread, eagerly create a page_general row first so
    // the user sees the thread row appear immediately. The SSE `connected`
    // event will deliver the conversation_id; onConvAllocated rebinds it.
    let targetRow: ConversationThread | null = threadsApi.activeThread;
    if (!targetRow) {
      try {
        targetRow = await threadsApi.createThread({
          thread_type: 'page_general',
          title: 'Recording chat',
        });
      } catch {
        // The createThread call already surfaced the error via threadsApi.error.
        // Re-fill the composer so the user doesn't lose their draft.
        setDraft(text);
        return;
      }
    }

    streamingRowIdRef.current = targetRow.id;
    await chat.sendMessage(text);
    streamingRowIdRef.current = null;
  }, [composerDisabled, chat, draft, recordingId, threadsApi]);

  const onKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    // Cmd+Enter (mac) / Ctrl+Enter submits. Enter inserts a newline.
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      void submit();
    }
  };

  // Empty-state copy depends on whether we have any threads.
  const hasMessages = chat.messages.length > 0;
  const hasActiveThread = threadsApi.activeThread !== null;
  const emptyStateText = !recordingId
    ? 'Waiting for the recording…'
    : !hasActiveThread
      ? 'Start a conversation about this recording.'
      : chat.loading
        ? 'Loading conversation…'
        : 'Ask Lana about this recording. Try "Summarise the call so far" or "What action items came out of this?".';

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Top: tab label + streaming indicator */}
      <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-border/60 shrink-0">
        <h3 className="text-xs font-semibold text-fg uppercase tracking-wider">Chat</h3>
        {chat.sending && (
          <span className="text-[10px] uppercase tracking-wider text-accent font-mono">
            Streaming
          </span>
        )}
      </div>

      {/* THREADS drawer */}
      <ThreadsList
        threads={threadsApi.threads}
        activeThreadId={threadsApi.activeThreadId}
        loading={threadsApi.loading}
        error={threadsApi.error}
        onSelect={threadsApi.setActiveThreadId}
        onNewThread={() => {
          void onNewThread();
        }}
        onArchive={(rowId) => {
          void threadsApi.archiveThread(rowId);
        }}
        disabled={!recordingId}
      />

      {/* Active conversation messages */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
        {!hasMessages ? (
          <p className="text-sm text-fg-muted italic">{emptyStateText}</p>
        ) : (
          chat.messages.map((m) => <MessageBubble key={m.id} message={m} />)
        )}
        {chat.error && !chat.sending && (
          <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
            {chat.error}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-border/60 px-3 py-2 bg-surface/40">
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(ev) => setDraft(ev.target.value)}
            onKeyDown={onKeyDown}
            disabled={composerDisabled || chat.sending}
            rows={1}
            placeholder={placeholder ?? 'Ask Lana about this recording…'}
            className="flex-1 resize-none rounded-md border border-border bg-surface/80 px-3 py-2 text-sm text-fg placeholder-fg-subtle focus:outline-none focus:border-accent/60 disabled:opacity-50"
            style={{ minHeight: '36px' }}
          />
          <button
            type="button"
            onClick={() => {
              void submit();
            }}
            disabled={composerDisabled || chat.sending || draft.trim().length === 0}
            className="shrink-0 rounded-md bg-accent hover:bg-accent-hover disabled:bg-surface-hover disabled:cursor-not-allowed px-3 py-2 text-sm font-medium text-accent-fg transition-colors"
          >
            {chat.sending ? '…' : 'Send'}
          </button>
        </div>
        <div className="mt-1 font-mono text-[10px] text-fg-subtle">
          Cmd/Ctrl + Enter to send · Enter for newline
        </div>
      </div>
    </div>
  );
}
