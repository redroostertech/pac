import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, getApiBaseUrl, ApiError } from '../lib/api';

export type ChatRole = 'user' | 'assistant' | 'system';

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  /** True while the assistant message is still being streamed in. */
  pending?: boolean;
  /** Sentinel for an error variant in the message list. */
  error?: boolean;
}

/**
 * Hook input. Most fields are read from `useRecording` / `useRecordingThreads`
 * by the parent ChatTab so this hook stays focused on stream wiring.
 */
export interface UseChatStreamInput {
  /** Stable id for the recording the conversation is anchored to. */
  recordingId: string | null;
  /**
   * Active conversation id (`conversation_thread.thread_id`). May be null
   * when the active thread is `page_general` with no first message yet — the
   * server allocates `conversation_id` in the SSE `connected` event and we
   * rebind via `onConversationAllocated`.
   */
  conversationId: string | null;
  /** Recording's owning matter (may be null for org/private visibility). */
  matterId: string | null;
  /** Document id for the transcript-as-document (Task #37). May be null. */
  transcriptDocumentId: string | null;
  /**
   * Fired when the SSE `connected` (or fallback `ready`) event arrives with a
   * server-allocated conversation_id and the local `conversationId` was null.
   * The parent uses this to PUT /api/v1/conversation-threads/:id to bind.
   */
  onConversationAllocated?: (conversationId: string) => void;
  /**
   * Fired when an auto-title SSE event arrives so the parent can patch the
   * thread row label in the threads list optimistically.
   */
  onTitleGenerated?: (title: string, conversationId: string) => void;
}

export interface UseChatStreamApi {
  messages: ChatMessage[];
  /** True while a stream is in flight. */
  sending: boolean;
  /** True while initial message history is loading. */
  loading: boolean;
  error: string | null;
  /** Send a user message; surfaces failures via `error`. */
  sendMessage: (content: string) => Promise<void>;
  /** Cancel the in-flight stream, if any. */
  cancel: () => void;
  /** Wipe the local message list (e.g. on thread switch). */
  clear: () => void;
}

interface ListMessagesResponse {
  messages?: Array<{
    id?: string;
    role?: string;
    content?: string;
  }>;
  // Some surfaces wrap under `data`.
  data?: {
    messages?: Array<{
      id?: string;
      role?: string;
      content?: string;
    }>;
  };
}

function newMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function normaliseRole(role: string | undefined): ChatRole {
  if (role === 'user' || role === 'assistant' || role === 'system') return role;
  return 'assistant';
}

function describeApiError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.body && typeof err.body === 'object') {
      const body = err.body as { error?: string; message?: string };
      if (typeof body.error === 'string' && body.error) return body.error;
      if (typeof body.message === 'string' && body.message) return body.message;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Chat request failed';
}

/**
 * Pulls `event:` and `data:` lines out of an SSE chunk. Robust to multi-event
 * chunks and partial events split across reads.
 *
 * Inherited from the previous useRecordingChat hook so we keep tolerance for
 * the multi-name event surface the LANA-AI chat stream emits in practice.
 */
function parseSseChunk(buffer: string): {
  events: Array<{ event: string; data: string }>;
  rest: string;
} {
  const events: Array<{ event: string; data: string }> = [];
  const lastBoundary = buffer.lastIndexOf('\n\n');
  if (lastBoundary < 0) {
    return { events, rest: buffer };
  }
  const complete = buffer.slice(0, lastBoundary);
  const rest = buffer.slice(lastBoundary + 2);
  for (const block of complete.split('\n\n')) {
    if (!block.trim()) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^\s/, ''));
      }
    }
    events.push({ event, data: dataLines.join('\n') });
  }
  return { events, rest };
}

function tryParseJson(data: string): unknown | null {
  if (!data) return null;
  const trimmed = data.trim();
  if (!trimmed || trimmed === '[DONE]') return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * Tolerantly extract a streamed content delta from an SSE `data:` payload.
 * Same shape-tolerance as the prior useRecordingChat — the canonical platform
 * stream emits `content` events with `{ delta }` or `{ content }`, but some
 * routes still emit raw strings or bare JSON objects.
 */
function extractDelta(data: string): string | null {
  if (!data) return null;
  const parsed = tryParseJson(data);
  if (parsed === null) {
    const trimmed = data.trim();
    if (!trimmed || trimmed === '[DONE]') return null;
    return trimmed;
  }
  if (typeof parsed === 'string') return parsed;
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as {
      delta?: unknown;
      content?: unknown;
      text?: unknown;
      message?: unknown;
    };
    if (typeof obj.delta === 'string') return obj.delta;
    if (typeof obj.content === 'string') return obj.content;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.message === 'string') return obj.message;
  }
  return null;
}

function extractErrorMessage(data: string): string {
  if (!data) return 'Chat stream error';
  const parsed = tryParseJson(data);
  if (typeof parsed === 'string') return parsed;
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as { message?: unknown; error?: unknown };
    if (typeof obj.message === 'string') return obj.message;
    if (typeof obj.error === 'string') return obj.error;
  }
  return data.trim() || 'Chat stream error';
}

function extractConversationId(data: string): string | null {
  const parsed = tryParseJson(data);
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as {
    conversation_id?: unknown;
    thread_id?: unknown;
    threadId?: unknown;
    conversationId?: unknown;
  };
  for (const v of [obj.conversation_id, obj.thread_id, obj.threadId, obj.conversationId]) {
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}

function extractGeneratedTitle(data: string): string | null {
  const parsed = tryParseJson(data);
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as { generated_title?: unknown; title?: unknown };
  if (typeof obj.generated_title === 'string' && obj.generated_title.length > 0) {
    return obj.generated_title;
  }
  if (typeof obj.title === 'string' && obj.title.length > 0) {
    return obj.title;
  }
  return null;
}

/**
 * Streamed chat against the canonical `/api/v1/streaming/chat/stream` endpoint.
 *
 * Responsibilities:
 *  - Load message history for `conversationId` (GET /chat/sessions/:id/messages).
 *  - Send a user message + consume the SSE stream into a streaming assistant bubble.
 *  - Surface the server-allocated conversation id on first message (for lazy
 *    page_general rebind via `onConversationAllocated`).
 *  - Surface the auto-generated title (`title` SSE event) via `onTitleGenerated`.
 *
 * We re-implement the stream loop instead of using EventSource so the Bearer
 * token can ride in the request headers (Electron `safeStorage` retrieval, not
 * cookies).
 */
export function useChatStream(input: UseChatStreamInput): UseChatStreamApi {
  const {
    recordingId,
    conversationId,
    matterId,
    transcriptDocumentId,
    onConversationAllocated,
    onTitleGenerated,
  } = input;

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Keep callback refs so the in-flight stream loop reads the latest values
  // without re-creating sendMessage on every parent render.
  const onConvAllocRef = useRef<((id: string) => void) | undefined>(onConversationAllocated);
  const onTitleRef = useRef<((title: string, id: string) => void) | undefined>(onTitleGenerated);
  useEffect(() => {
    onConvAllocRef.current = onConversationAllocated;
    onTitleRef.current = onTitleGenerated;
  }, [onConversationAllocated, onTitleGenerated]);

  // The current conversation id can change between sendMessage start and
  // SSE `connected` (e.g. lazy first-message). Track in a ref.
  const conversationIdRef = useRef<string | null>(conversationId);
  conversationIdRef.current = conversationId;
  const recordingIdRef = useRef<string | null>(recordingId);
  recordingIdRef.current = recordingId;
  const matterIdRef = useRef<string | null>(matterId);
  matterIdRef.current = matterId;
  const transcriptDocIdRef = useRef<string | null>(transcriptDocumentId);
  transcriptDocIdRef.current = transcriptDocumentId;

  const clear = useCallback(() => {
    setMessages([]);
    setError(null);
  }, []);

  // Load history whenever the conversation we point at changes.
  useEffect(() => {
    if (!conversationId) {
      setMessages([]);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const res = await apiFetch<ListMessagesResponse>(
          `/api/v1/chat/sessions/${encodeURIComponent(conversationId)}/messages?limit=50&order=asc`,
        );
        if (cancelled) return;
        const root = res?.data ?? res ?? null;
        const raw = root?.messages ?? [];
        const hydrated: ChatMessage[] = raw
          .filter((m): m is { id?: string; role?: string; content?: string } => !!m)
          .map((m) => ({
            id: typeof m.id === 'string' && m.id ? m.id : newMessageId(),
            role: normaliseRole(m.role),
            content: typeof m.content === 'string' ? m.content : '',
          }));
        setMessages(hydrated);
      } catch (err) {
        if (cancelled) return;
        // 404 just means "no conversation yet" → empty thread.
        if (err instanceof ApiError && err.status === 404) {
          setMessages([]);
        } else {
          setError(describeApiError(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  const cancel = useCallback(() => {
    const a = abortRef.current;
    if (a) {
      try {
        a.abort();
      } catch {
        // swallow
      }
    }
    abortRef.current = null;
    setSending(false);
  }, []);

  // Abort any in-flight stream on unmount.
  useEffect(() => {
    return () => {
      const a = abortRef.current;
      if (a) {
        try {
          a.abort();
        } catch {
          // swallow
        }
      }
      abortRef.current = null;
    };
  }, []);

  const sendMessage = useCallback(
    async (content: string): Promise<void> => {
      const recId = recordingIdRef.current;
      const trimmed = content.trim();
      if (!recId || trimmed.length === 0) return;
      if (sending) return;

      setError(null);
      const userMsg: ChatMessage = {
        id: newMessageId(),
        role: 'user',
        content: trimmed,
      };
      const assistantId = newMessageId();
      const assistantMsg: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        pending: true,
      };
      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setSending(true);

      const controller = new AbortController();
      abortRef.current = controller;

      // Track whether we've already notified the parent about the conversation
      // id this stream produced (we only call onConversationAllocated once per
      // send and only when we started without one).
      const startedWithoutConversation = conversationIdRef.current === null;
      let allocatedNotified = false;
      // The id we will use for the title-generated callback. Updated when we
      // see `connected` / `ready` if we started without one.
      let liveConversationId: string | null = conversationIdRef.current;

      try {
        const base = await getApiBaseUrl();
        const token =
          typeof window !== 'undefined' && window.lana?.auth
            ? await window.lana.auth.getToken()
            : null;
        const url = `${base}/api/v1/streaming/chat/stream`;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        // Build the canonical payload. `attachments.documents` is only included
        // when Task #37's transcript_document_id is available — otherwise we
        // omit the field entirely so we don't ship `[null]` to the planner.
        const payload: Record<string, unknown> = {
          message: trimmed,
          conversation_id: conversationIdRef.current,
          context_type: 'media_chat',
          matter_id: matterIdRef.current,
          client_time: new Date().toISOString(),
          client_timezone:
            typeof Intl !== 'undefined' && Intl.DateTimeFormat
              ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
              : 'UTC',
          context: {
            source: 'lana_meet_recording',
            recording_id: recId,
          },
        };
        if (transcriptDocIdRef.current) {
          payload.attachments = {
            documents: [{ id: transcriptDocIdRef.current }],
          };
        }

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw new Error(errBody || `Chat request failed (${res.status})`);
        }
        if (!res.body) {
          throw new Error('Chat response had no body');
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let pending = '';
        let streamErrored = false;
        let streamErrorMsg: string | null = null;

        const handleEvent = (eventName: string, data: string): void => {
          switch (eventName) {
            // Server emits `connected`; spec also references `ready` — accept both.
            case 'connected':
            case 'ready': {
              const cid = extractConversationId(data);
              if (cid) {
                liveConversationId = cid;
                if (startedWithoutConversation && !allocatedNotified) {
                  allocatedNotified = true;
                  try {
                    onConvAllocRef.current?.(cid);
                  } catch {
                    // shielded — UI errors must not break the stream
                  }
                }
              }
              return;
            }
            case 'title':
            case 'lex-chat-title-generated': {
              const title = extractGeneratedTitle(data);
              if (title && liveConversationId) {
                try {
                  onTitleRef.current?.(title, liveConversationId);
                } catch {
                  // swallow
                }
              }
              return;
            }
            case 'content':
            case 'message':
            case 'delta': {
              const delta = extractDelta(data);
              if (delta) {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantId ? { ...m, content: m.content + delta } : m,
                  ),
                );
              }
              return;
            }
            case 'done':
            case 'end':
            case 'complete':
              // Marker — finalisation happens after the loop exits.
              return;
            case 'aborted':
              streamErrored = true;
              streamErrorMsg = 'Stream aborted by server';
              return;
            case 'error': {
              streamErrored = true;
              streamErrorMsg = extractErrorMessage(data);
              return;
            }
            // Quiet platform events we explicitly ignore.
            case 'progress':
            case 'status':
            case 'tool_progress':
            case 'tool_call':
            case 'tool_result':
            case 'block_hints':
            case 'rag_complete':
            case 'citations':
              return;
            default:
              // Tolerate unknown event names that still carry a delta payload —
              // matches the previous useRecordingChat behaviour.
              {
                const delta = extractDelta(data);
                if (delta) {
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId ? { ...m, content: m.content + delta } : m,
                    ),
                  );
                }
              }
              return;
          }
        };

        // eslint-disable-next-line no-constant-condition
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          const { events, rest } = parseSseChunk(pending);
          pending = rest;
          for (const ev of events) handleEvent(ev.event, ev.data);
        }

        // Drain any final partial event left in the buffer.
        if (pending.trim().length > 0) {
          const wrapped = pending.endsWith('\n\n') ? pending : `${pending}\n\n`;
          const { events } = parseSseChunk(wrapped);
          for (const ev of events) handleEvent(ev.event, ev.data);
        }

        if (streamErrored) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    pending: false,
                    error: true,
                    content: m.content || streamErrorMsg || 'Chat stream error',
                  }
                : m,
            ),
          );
          if (streamErrorMsg) setError(streamErrorMsg);
        } else {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, pending: false } : m)),
          );
        }
      } catch (err) {
        const aborted =
          (err as { name?: string })?.name === 'AbortError' || controller.signal.aborted;
        if (aborted) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, pending: false, error: true, content: m.content || 'Cancelled' }
                : m,
            ),
          );
        } else {
          const message = err instanceof Error ? err.message : 'Chat request failed';
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, pending: false, error: true, content: message }
                : m,
            ),
          );
          setError(message);
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setSending(false);
      }
    },
    [sending],
  );

  return { messages, sending, loading, error, sendMessage, cancel, clear };
}
