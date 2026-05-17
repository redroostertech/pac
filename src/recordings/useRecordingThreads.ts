import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';

/**
 * Wire format for a single row coming back from the platform
 * `/api/v1/conversation-threads` registry. We model only the fields the
 * companion UI actually reads — extra columns from the server are tolerated.
 */
export interface ConversationThread {
  /** Row primary key. Used for PUT / DELETE / rename. */
  id: string;
  /**
   * `thread_id` is the conversation UUID consumed by the chat streamer.
   * For a `page_general` row created lazily on first message, this is
   * populated *after* the SSE `connected` event fires; we rebind via
   * `PUT /api/v1/conversation-threads/:id { thread_id }`.
   */
  thread_id: string | null;
  title: string | null;
  thread_type: 'page_general' | 'ad_hoc' | 'report_run';
  context_type: string;
  page_scope: string;
  matter_id: string | null;
  is_pinned: boolean;
  is_archived: boolean;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  last_activity: string | null;
}

interface ListThreadsResponse {
  data?: ConversationThread[];
  total?: number;
  hasMore?: boolean;
}

interface SingleThreadResponse {
  data?: ConversationThread;
}

const PAGE_SCOPE = 'meeting_recording';
const CONTEXT_TYPE = 'media_chat';

function storageKey(recordingId: string): string {
  return `pac.recording-threads.${recordingId}.active`;
}

function readActiveThreadId(recordingId: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(storageKey(recordingId));
  } catch {
    return null;
  }
}

function writeActiveThreadId(recordingId: string, threadRowId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (threadRowId === null) {
      window.localStorage.removeItem(storageKey(recordingId));
    } else {
      window.localStorage.setItem(storageKey(recordingId), threadRowId);
    }
  } catch {
    // best-effort — sandboxed Electron contexts may throw
  }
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
  return 'Conversation thread request failed';
}

export interface CreateThreadInput {
  /** `ad_hoc` for + New click, `page_general` for the implicit per-recording thread. */
  thread_type: 'ad_hoc' | 'page_general';
  title?: string | null;
  /** Pre-bind to a server-allocated conversation id (used during lazy first-message). */
  thread_id?: string | null;
}

export interface UseRecordingThreadsApi {
  threads: ConversationThread[];
  /** Row PK of the currently selected thread, or null if no selection yet. */
  activeThreadId: string | null;
  setActiveThreadId: (id: string | null) => void;
  /** Find the active thread row (convenience). */
  activeThread: ConversationThread | null;
  loading: boolean;
  error: string | null;
  /** Reload the list from the server. */
  refresh: () => Promise<void>;
  /** Eagerly POST a new thread; resolves to the created row. */
  createThread: (input: CreateThreadInput) => Promise<ConversationThread>;
  /** Soft-archive a thread. If it was active, clears the active selection. */
  archiveThread: (rowId: string) => Promise<void>;
  /** Rename a thread. Used both by the user and the auto-title SSE event. */
  renameThread: (rowId: string, title: string) => Promise<void>;
  /**
   * Bind a freshly-allocated conversation_id to a thread row (used by the
   * lazy first-message flow when the SSE `connected` event arrives before
   * any explicit POST). Returns the updated row.
   */
  bindThreadConversation: (rowId: string, threadId: string) => Promise<ConversationThread>;
  /**
   * Local-only title patch — used by the SSE title event so the row label
   * flips without a round-trip. The backend has already persisted by the
   * time the SSE arrives.
   */
  patchThreadTitleLocal: (rowId: string, title: string) => void;
  /**
   * Local-only thread_id patch — same idea, used by bindThreadConversation's
   * optimistic path.
   */
  patchThreadIdLocal: (rowId: string, threadId: string) => void;
}

/**
 * Lifecycle of per-recording conversation threads on top of the canonical
 * `/api/v1/conversation-threads` registry.
 *
 * State machine:
 *   - `recordingId === null`           → empty list, no active id
 *   - list loaded, threads.length===0  → no active id; ChatTab shows empty state
 *   - list loaded, threads.length===1  → auto-select that thread as active
 *   - list loaded, threads.length > 1  → restore localStorage active id if it
 *                                        still exists, else fall back to the
 *                                        most-recent-activity thread.
 *
 * The active selection persists per-recording under
 * `pac.recording-threads.<recordingId>.active`.
 */
export function useRecordingThreads(recordingId: string | null, matterId: string | null): UseRecordingThreadsApi {
  const [threads, setThreads] = useState<ConversationThread[]>([]);
  const [activeThreadId, setActiveThreadIdState] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Hold the latest recordingId in a ref so callbacks (createThread, archive, etc.)
  // don't capture a stale value across the effect cycle.
  const recordingIdRef = useRef<string | null>(null);
  recordingIdRef.current = recordingId;

  const setActiveThreadId = useCallback((id: string | null) => {
    setActiveThreadIdState(id);
    const recId = recordingIdRef.current;
    if (recId) writeActiveThreadId(recId, id);
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const recId = recordingIdRef.current;
    if (!recId) {
      setThreads([]);
      setActiveThreadIdState(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page_scope: PAGE_SCOPE,
        sort_by: 'last_activity',
        sort_order: 'desc',
        limit: '50',
      });
      const res = await apiFetch<ListThreadsResponse>(
        `/api/v1/conversation-threads?${qs.toString()}`,
      );
      // Filter to this recording. The list endpoint scopes by user + org +
      // page_scope server-side, so we additionally filter on the metadata
      // sentinel we wrote at create-time.
      const all = Array.isArray(res?.data) ? res.data : [];
      const filtered = all.filter((t) => {
        const meta = t.metadata as { recording_id?: unknown } | null | undefined;
        return meta && typeof meta === 'object' && meta.recording_id === recId;
      });
      setThreads(filtered);

      // Decide active selection.
      const persisted = readActiveThreadId(recId);
      if (persisted && filtered.some((t) => t.id === persisted)) {
        setActiveThreadIdState(persisted);
      } else if (filtered.length === 1) {
        setActiveThreadIdState(filtered[0]!.id);
        writeActiveThreadId(recId, filtered[0]!.id);
      } else if (filtered.length > 1) {
        // Most-recent-activity wins (already sorted desc by server).
        setActiveThreadIdState(filtered[0]!.id);
        writeActiveThreadId(recId, filtered[0]!.id);
      } else {
        setActiveThreadIdState(null);
        writeActiveThreadId(recId, null);
      }
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // Bootstrap on recordingId change.
  useEffect(() => {
    if (!recordingId) {
      setThreads([]);
      setActiveThreadIdState(null);
      setError(null);
      setLoading(false);
      return;
    }
    void refresh();
  }, [recordingId, refresh]);

  const createThread = useCallback(
    async (input: CreateThreadInput): Promise<ConversationThread> => {
      const recId = recordingIdRef.current;
      if (!recId) {
        throw new Error('Cannot create a thread without a recording id');
      }
      const body: Record<string, unknown> = {
        thread_type: input.thread_type,
        page_scope: PAGE_SCOPE,
        context_type: CONTEXT_TYPE,
        matter_id: matterId,
        metadata: { recording_id: recId },
      };
      if (typeof input.title === 'string' && input.title.length > 0) {
        body.title = input.title;
      }
      if (typeof input.thread_id === 'string' && input.thread_id.length > 0) {
        body.thread_id = input.thread_id;
      }
      const res = await apiFetch<SingleThreadResponse | ConversationThread>(
        '/api/v1/conversation-threads',
        { method: 'POST', body: JSON.stringify(body) },
      );
      // Server may wrap under `data` or return the row directly.
      const created: ConversationThread =
        res && typeof res === 'object' && 'data' in (res as object) && (res as SingleThreadResponse).data
          ? (res as SingleThreadResponse).data!
          : (res as ConversationThread);
      setThreads((prev) => [created, ...prev]);
      setActiveThreadIdState(created.id);
      writeActiveThreadId(recId, created.id);
      return created;
    },
    [matterId],
  );

  const archiveThread = useCallback(
    async (rowId: string): Promise<void> => {
      const recId = recordingIdRef.current;
      try {
        await apiFetch<void>(`/api/v1/conversation-threads/${encodeURIComponent(rowId)}`, {
          method: 'DELETE',
        });
      } catch (err) {
        // 404 → already gone, treat as success
        if (!(err instanceof ApiError && err.status === 404)) {
          setError(describeApiError(err));
          throw err;
        }
      }
      setThreads((prev) => prev.filter((t) => t.id !== rowId));
      if (activeThreadId === rowId) {
        setActiveThreadIdState(null);
        if (recId) writeActiveThreadId(recId, null);
      }
    },
    [activeThreadId],
  );

  const renameThread = useCallback(
    async (rowId: string, title: string): Promise<void> => {
      try {
        const res = await apiFetch<SingleThreadResponse | ConversationThread>(
          `/api/v1/conversation-threads/${encodeURIComponent(rowId)}`,
          { method: 'PUT', body: JSON.stringify({ title }) },
        );
        const updated: ConversationThread | null =
          res && typeof res === 'object' && 'data' in (res as object) && (res as SingleThreadResponse).data
            ? (res as SingleThreadResponse).data!
            : (res as ConversationThread);
        if (updated) {
          setThreads((prev) => prev.map((t) => (t.id === rowId ? { ...t, ...updated } : t)));
        } else {
          setThreads((prev) => prev.map((t) => (t.id === rowId ? { ...t, title } : t)));
        }
      } catch (err) {
        setError(describeApiError(err));
        throw err;
      }
    },
    [],
  );

  const bindThreadConversation = useCallback(
    async (rowId: string, threadId: string): Promise<ConversationThread> => {
      const res = await apiFetch<SingleThreadResponse | ConversationThread>(
        `/api/v1/conversation-threads/${encodeURIComponent(rowId)}`,
        { method: 'PUT', body: JSON.stringify({ thread_id: threadId }) },
      );
      const updated: ConversationThread =
        res && typeof res === 'object' && 'data' in (res as object) && (res as SingleThreadResponse).data
          ? (res as SingleThreadResponse).data!
          : (res as ConversationThread);
      setThreads((prev) => prev.map((t) => (t.id === rowId ? { ...t, ...updated, thread_id: threadId } : t)));
      return updated;
    },
    [],
  );

  const patchThreadTitleLocal = useCallback((rowId: string, title: string) => {
    setThreads((prev) => prev.map((t) => (t.id === rowId ? { ...t, title } : t)));
  }, []);

  const patchThreadIdLocal = useCallback((rowId: string, threadId: string) => {
    setThreads((prev) => prev.map((t) => (t.id === rowId ? { ...t, thread_id: threadId } : t)));
  }, []);

  const activeThread = activeThreadId
    ? threads.find((t) => t.id === activeThreadId) ?? null
    : null;

  return {
    threads,
    activeThreadId,
    setActiveThreadId,
    activeThread,
    loading,
    error,
    refresh,
    createThread,
    archiveThread,
    renameThread,
    bindThreadConversation,
    patchThreadTitleLocal,
    patchThreadIdLocal,
  };
}
