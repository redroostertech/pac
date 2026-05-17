import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';

/**
 * Template ID for the v1 Roadmap Architect agent. Hardcoded here because
 * the companion only ever invokes this one template in Phase 2a; the
 * dispatcher and templating policy lives entirely in `@agents` (Task #40).
 */
export const ROADMAP_ARCHITECT_TEMPLATE_ID = 'roadmap-architect';

/**
 * Status vocabulary mirrors the backend's `agentic_invocations.status` column
 * (CHECK constraint in `20260521_agentic_invocations.sql`). Kept as a
 * string-literal union so a server-side addition surfaces as a TS error in
 * the renderer rather than silently rendering as "unknown".
 *
 * `cancelled` is a benign terminal status produced by the cooperative-cancel
 * surface (`POST /api/v1/agents/invocations/:id/cancel`). Status-pill
 * mappers render it with a muted treatment, NOT danger.
 */
export type AgentInvocationStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface AgentInvocation {
  id: string;
  template_id: string;
  status: AgentInvocationStatus;
  queued_at: string;
  started_at: string | null;
  completed_at: string | null;
  artifact_ids: string[];
  error: string | null;
}

export type ArtifactKind =
  | 'meeting_summary'
  | 'prd_draft'
  | 'action_item'
  | 'open_question';

/**
 * Mirrors the backend `agent_artifacts.status` CHECK constraint:
 *   proposed | awaiting_approval | approved | rejected | applied
 *   | failed | failed_to_apply
 *
 * Lifecycle (per snapshot-and-park):
 *   - proposed          — agent wrote the row, not yet flagged for approval
 *   - awaiting_approval — needs a human (Approve / Reject)
 *   - approved          — user accepted; awaiting apply pipeline
 *   - rejected          — user declined; terminal
 *   - applied           — downstream system accepted (e.g. Confluence push)
 *   - failed            — agent failed to produce a valid artifact
 *   - failed_to_apply   — approved but the apply pipeline rejected it
 */
export type ArtifactReviewStatus =
  | 'proposed'
  | 'awaiting_approval'
  | 'approved'
  | 'rejected'
  | 'applied'
  | 'failed'
  | 'failed_to_apply';

/** Statuses where the user can still Approve / Reject from the inbox. */
export const REVIEWABLE_ARTIFACT_STATUSES: ReadonlySet<ArtifactReviewStatus> =
  new Set<ArtifactReviewStatus>(['proposed', 'awaiting_approval']);

/**
 * Citation as emitted by the agent. Either a transcript segment id (string)
 * OR a `[start_ms, end_ms]` range we can hand directly to `playerRef.seekToMs`.
 * The renderer accepts both shapes; downstream resolution is the consumer's
 * problem.
 */
export type ArtifactCitation = string | readonly [number, number];

export interface MeetingSummaryContent {
  title: string;
  tldr: string[];
  topics: Array<{
    topic: string;
    summary: string;
    citations: ArtifactCitation[];
  }>;
  attendees_mentioned: string[];
  decisions_made_count: number;
  action_items_count: number;
  open_questions_count: number;
}

export interface PrdRequirement {
  id: string;
  requirement: string;
  source_citations: ArtifactCitation[];
}

export interface PrdMilestone {
  name: string;
  description: string;
}

export interface PrdDraftContent {
  title: string;
  problem: string;
  users: string;
  goals: string[];
  non_goals: string[];
  requirements: PrdRequirement[];
  milestones: PrdMilestone[];
  open_questions: string[];
  source_recording_id: string;
  confidence: number;
}

export interface ActionItemContent {
  text: string;
  owner_suggestion: string | null;
  priority_hint: 'low' | 'medium' | 'high' | null;
  due_hint: string | null;
  source_citations: ArtifactCitation[];
  origin_quote: string | null;
}

export interface OpenQuestionContent {
  question: string;
  context: string;
  blocking: boolean;
  source_citations: ArtifactCitation[];
  asked_by: string | null;
}

export type ArtifactContent =
  | MeetingSummaryContent
  | PrdDraftContent
  | ActionItemContent
  | OpenQuestionContent;

export interface AgentArtifact {
  id: string;
  kind: ArtifactKind;
  status: ArtifactReviewStatus;
  content: ArtifactContent;
  created_at: string;
}

interface ListInvocationsResponse {
  data: AgentInvocation[];
  total: number;
  hasMore: boolean;
}

interface ListArtifactsResponse {
  data: AgentArtifact[];
}

interface GetInvocationResponse {
  data: AgentInvocation;
}

interface GetArtifactResponse {
  data: AgentArtifact;
}

interface CreateInvocationResponse {
  invocation_id: string;
  status: 'queued';
  queued_at: string;
}

// ---------------------------------------------------------------------------
// Task #46: step-ledger types. Mirrors the @agents
// `agent_run_steps_status_check` CHECK and the columns returned by
// `@agents/src/repositories/agent-run-steps.repository.findByRunId`.
// ---------------------------------------------------------------------------
export type AgentRunStepStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'errored';

export interface AgentRunStep {
  id: string;
  run_id: string | null;
  chat_session_id: string | null;
  organization_id: string;
  /** Stable slug — e.g. `compile_context`, `llm_call_1`, `tool_search_documents_1`. */
  step_id: string;
  /** Optional free-form sub-state set by the writer (e.g. `tool_call`, `llm_done`). */
  state: string | null;
  /** JSON input payload. Sanitised + truncated server-side. */
  input: Record<string, unknown> | null;
  /** JSON output payload. Sanitised + truncated server-side. */
  output: Record<string, unknown> | null;
  status: AgentRunStepStatus;
  started_at: string | null;
  completed_at: string | null;
}

interface ListStepsResponse {
  data: AgentRunStep[];
}

const POLL_INTERVAL_MS = 3000;
const IN_FLIGHT_STATUSES: ReadonlySet<AgentInvocationStatus> = new Set([
  'queued',
  'running',
]);

function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.body && typeof err.body === 'object') {
      const body = err.body as { error?: string; message?: string };
      if (typeof body.error === 'string' && body.error) return body.error;
      if (typeof body.message === 'string' && body.message) return body.message;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Failed to load agent invocations';
}

export interface UseAgentInvocationsApi {
  /** All invocations for this recording (descending by queued_at). */
  invocations: AgentInvocation[];
  /** True until the first list response resolves. */
  loading: boolean;
  /** Last error from list / run / artifact action. */
  error: string | null;
  /** True while the 3s poll loop is active (a run is queued or running). */
  polling: boolean;
  /** True between user click and `startRun` resolution. */
  starting: boolean;
  /** Template id of the in-flight `startRun` call, when one is active. */
  startingTemplateId: string | null;
  /** Force a one-shot refresh outside the polling cadence. */
  refresh: () => Promise<void>;
  /**
   * POST a new agent run for this recording against the given template.
   * The template id is the backend slug (e.g. `'roadmap-architect'`); see
   * `src/recordings/agentTemplates.ts` for the companion-side registry that
   * mirrors the system templates.
   */
  startRun: (templateId: string) => Promise<boolean>;
  /**
   * Fetch a single invocation by id. Cache-aware: returns the already-known
   * row immediately if present and not stale, otherwise issues a one-off GET.
   * Useful for the run-detail view, which may be opened from a deep link or
   * a stale cache where the list-level row is missing a recently-completed
   * field.
   */
  getInvocation: (invocationId: string) => Promise<AgentInvocation | null>;
  /** Fetch the artifact list for a single invocation. */
  fetchArtifacts: (invocationId: string) => Promise<AgentArtifact[]>;
  /** Fetch a single artifact by id (used when the list response omits one). */
  getArtifact: (artifactId: string) => Promise<AgentArtifact | null>;
  /** Approve an artifact; updates local artifact cache on success. */
  approveArtifact: (artifactId: string) => Promise<boolean>;
  /** Reject an artifact; updates local artifact cache on success. */
  rejectArtifact: (artifactId: string, reason?: string) => Promise<boolean>;
  /**
   * Cooperatively cancel an in-flight invocation. Returns true when the
   * backend reports cancellation (200), false on any error. The local
   * invocations cache is patched optimistically so the status pill flips
   * to "Cancelled" without waiting for the next poll tick.
   */
  cancelRun: (invocationId: string, reason?: string) => Promise<boolean>;
  /** Cached artifacts keyed by invocation id. */
  artifactsByInvocation: Record<string, AgentArtifact[]>;
  /** Per-invocation artifact load state. */
  artifactsLoadingByInvocation: Record<string, boolean>;
  /**
   * Task #46: fetch the step ledger for a single invocation. The backend
   * resolves invocation_id -> agent_run_id and returns
   * `agent_run_steps` rows ordered by started_at ASC. Returns an empty
   * array when the invocation has no agent_run_id yet (worker hasn't
   * dispatched).
   */
  getSteps: (invocationId: string) => Promise<AgentRunStep[]>;
  /** Clear the last error (used by dismiss affordances). */
  clearError: () => void;
}

/**
 * State + actions for the Roadmap Architect agent loop on RecordingDetail.
 *
 * Polling policy mirrors useRecording: schedule the next tick 3s AFTER the
 * previous response resolves (not 3s after dispatch) so a slow network can't
 * pile up overlapping requests. The loop self-terminates once every
 * invocation is in a terminal state.
 *
 * The hook owns three slices of state:
 *   - The invocations list (authoritative on the server; we never write to it
 *     locally except as an optimistic insert when the user clicks Run).
 *   - The artifact cache, keyed by invocation id. Lazily populated when a
 *     row is expanded — we don't pre-fetch every artifact set because a
 *     successful Architect run produces ~10–20 artifacts and most users only
 *     look at the latest run.
 *   - Per-artifact mutation results (approve/reject) are folded back into the
 *     cache so the status pill flips immediately on success.
 */
export function useAgentInvocations(
  recordingId: string | null | undefined,
): UseAgentInvocationsApi {
  const [invocations, setInvocations] = useState<AgentInvocation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);
  const [startingTemplateId, setStartingTemplateId] = useState<string | null>(null);
  const [artifactsByInvocation, setArtifactsByInvocation] = useState<
    Record<string, AgentArtifact[]>
  >({});
  const [artifactsLoadingByInvocation, setArtifactsLoadingByInvocation] = useState<
    Record<string, boolean>
  >({});

  const cancelledRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const fetchList = useCallback(async (): Promise<AgentInvocation[] | null> => {
    if (!recordingId) return null;
    if (inFlightRef.current) return null;
    inFlightRef.current = true;
    try {
      const res = await apiFetch<ListInvocationsResponse>(
        `/api/v1/agents/invocations?recording_id=${encodeURIComponent(recordingId)}`,
      );
      if (cancelledRef.current) return null;
      const rows = Array.isArray(res?.data) ? res.data : [];
      // Descending by queued_at — backend already sorts, but a paranoia
      // re-sort keeps the panel stable if a future API change drops it.
      const sorted = [...rows].sort((a, b) =>
        b.queued_at.localeCompare(a.queued_at),
      );
      setInvocations(sorted);
      setError(null);
      return sorted;
    } catch (err) {
      if (cancelledRef.current) return null;
      setError(describeError(err));
      return null;
    } finally {
      inFlightRef.current = false;
    }
  }, [recordingId]);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      await fetchList();
    } finally {
      if (!cancelledRef.current) setLoading(false);
    }
  }, [fetchList]);

  // ------------------------------------------------------------------
  // Polling loop. Runs whenever the list contains a queued/running row;
  // stops itself otherwise. Restarted whenever recordingId changes OR a
  // fresh run is dispatched.
  // ------------------------------------------------------------------
  useEffect(() => {
    if (!recordingId) {
      setInvocations([]);
      setError(null);
      setLoading(false);
      setPolling(false);
      return;
    }

    cancelledRef.current = false;
    setLoading(true);
    setPolling(false);

    const tick = async () => {
      if (cancelledRef.current) return;
      const data = await fetchList();
      if (cancelledRef.current) return;
      setLoading(false);

      const hasInFlight =
        Array.isArray(data) && data.some((inv) => IN_FLIGHT_STATUSES.has(inv.status));
      if (hasInFlight) {
        setPolling(true);
        timerRef.current = window.setTimeout(() => {
          void tick();
        }, POLL_INTERVAL_MS);
      } else {
        setPolling(false);
      }
    };

    void tick();

    return () => {
      cancelledRef.current = true;
      clearTimer();
    };
  }, [recordingId, fetchList, clearTimer]);

  // ------------------------------------------------------------------
  // Whenever an in-flight invocation transitions to a terminal status, the
  // most recent poll already updated `invocations`. We invalidate the cached
  // artifact list for any newly-terminal invocation so a user re-expanding
  // sees freshly produced artifacts rather than a stale empty list. (The
  // expand action only triggers a fetch on a cache miss, so without this
  // step the "0 artifacts" the user saw mid-run would persist.)
  // ------------------------------------------------------------------
  const prevStatusRef = useRef<Record<string, AgentInvocationStatus>>({});
  useEffect(() => {
    const prev = prevStatusRef.current;
    const next: Record<string, AgentInvocationStatus> = {};
    const invalidated: string[] = [];
    for (const inv of invocations) {
      next[inv.id] = inv.status;
      const was = prev[inv.id];
      if (
        was !== undefined &&
        IN_FLIGHT_STATUSES.has(was) &&
        !IN_FLIGHT_STATUSES.has(inv.status)
      ) {
        invalidated.push(inv.id);
      }
    }
    prevStatusRef.current = next;
    if (invalidated.length > 0) {
      setArtifactsByInvocation((map) => {
        const out = { ...map };
        for (const id of invalidated) delete out[id];
        return out;
      });
    }
  }, [invocations]);

  // ------------------------------------------------------------------
  // Actions.
  // ------------------------------------------------------------------
  /**
   * Start a new agent run for this recording against the given template.
   * Templates are dispatched server-side via the slug; see
   * `agentTemplates.ts` for the companion-side mirror.
   */
  const startRun = useCallback(
    async (templateId: string): Promise<boolean> => {
      if (!recordingId) {
        setError('recording id is required');
        return false;
      }
      if (!templateId) {
        setError('template id is required');
        return false;
      }
      setStartingTemplateId(templateId);
      setError(null);
      try {
        const res = await apiFetch<CreateInvocationResponse>(
          '/api/v1/agents/invocations',
          {
            method: 'POST',
            body: JSON.stringify({
              template_id: templateId,
              inputs: { recording_id: recordingId },
            }),
          },
        );
        // Optimistic insert so the panel shows "queued" before the next poll.
        // We synthesise the matching invocation row from the 201 payload; the
        // poll loop overwrites it within 3s with the authoritative version.
        const optimistic: AgentInvocation = {
          id: res.invocation_id,
          template_id: templateId,
          status: res.status,
          queued_at: res.queued_at,
          started_at: null,
          completed_at: null,
          artifact_ids: [],
          error: null,
        };
        setInvocations((rows) => [optimistic, ...rows]);
        setPolling(true);
        // Kick off a fresh poll immediately so the "queued → running" handoff
        // doesn't wait 3s past the optimistic insert.
        void fetchList();
        return true;
      } catch (err) {
        setError(describeError(err));
        return false;
      } finally {
        setStartingTemplateId(null);
      }
    },
    [recordingId, fetchList],
  );

  /**
   * Fetch a single invocation by id. The list endpoint is authoritative for
   * the navigator's run list, but the run-detail view sometimes wants the
   * server-canonical row independently (e.g. on direct mount). We update the
   * cached `invocations` array in place so the rest of the panel sees the
   * fresh row too.
   */
  const getInvocation = useCallback(
    async (invocationId: string): Promise<AgentInvocation | null> => {
      try {
        const res = await apiFetch<GetInvocationResponse>(
          `/api/v1/agents/invocations/${encodeURIComponent(invocationId)}`,
        );
        const row = res?.data ?? null;
        if (!row) return null;
        // Merge into the list so other views see the fresh row, sorted by
        // queued_at desc to stay consistent with `fetchList`.
        setInvocations((rows) => {
          const existing = rows.findIndex((r) => r.id === row.id);
          let next: AgentInvocation[];
          if (existing === -1) {
            next = [...rows, row];
          } else {
            next = rows.slice();
            next[existing] = row;
          }
          next.sort((a, b) => b.queued_at.localeCompare(a.queued_at));
          return next;
        });
        return row;
      } catch (err) {
        setError(describeError(err));
        return null;
      }
    },
    [],
  );

  const fetchArtifacts = useCallback(
    async (invocationId: string): Promise<AgentArtifact[]> => {
      setArtifactsLoadingByInvocation((m) => ({ ...m, [invocationId]: true }));
      try {
        const res = await apiFetch<ListArtifactsResponse>(
          `/api/v1/agents/invocations/${encodeURIComponent(invocationId)}/artifacts`,
        );
        const rows = Array.isArray(res?.data) ? res.data : [];
        setArtifactsByInvocation((m) => ({ ...m, [invocationId]: rows }));
        return rows;
      } catch (err) {
        setError(describeError(err));
        return [];
      } finally {
        setArtifactsLoadingByInvocation((m) => {
          const out = { ...m };
          delete out[invocationId];
          return out;
        });
      }
    },
    [],
  );

  /**
   * Fetch a single artifact by id. Patches it into whichever invocation's
   * cached list it belongs to (if any), so a subsequent render of that
   * invocation's artifacts reflects the freshest copy. Used by the
   * run-detail view when the list response shape doesn't carry full
   * content for every artifact (e.g. a future paginated artifacts API).
   */
  const getArtifact = useCallback(
    async (artifactId: string): Promise<AgentArtifact | null> => {
      try {
        const res = await apiFetch<GetArtifactResponse>(
          `/api/v1/agents/artifacts/${encodeURIComponent(artifactId)}`,
        );
        const row = res?.data ?? null;
        if (!row) return null;
        setArtifactsByInvocation((map) => {
          let mutated = false;
          const out: Record<string, AgentArtifact[]> = {};
          for (const [invId, arts] of Object.entries(map)) {
            let listMutated = false;
            const updated = arts.map((a) => {
              if (a.id === row.id) {
                listMutated = true;
                return row;
              }
              return a;
            });
            if (listMutated) mutated = true;
            out[invId] = listMutated ? updated : arts;
          }
          return mutated ? out : map;
        });
        return row;
      } catch (err) {
        setError(describeError(err));
        return null;
      }
    },
    [],
  );

  /**
   * Patch a single artifact's status in the cache after a successful
   * approve/reject. Keeps the UX feeling instant — the next poll's response
   * will overwrite anyway but the user shouldn't watch a stale "Pending"
   * pill linger for up to 3 seconds.
   */
  const patchArtifactStatus = useCallback(
    (artifactId: string, status: ArtifactReviewStatus) => {
      setArtifactsByInvocation((map) => {
        let mutated = false;
        const out: Record<string, AgentArtifact[]> = {};
        for (const [invId, arts] of Object.entries(map)) {
          let listMutated = false;
          const updated = arts.map((a) => {
            if (a.id === artifactId) {
              listMutated = true;
              return { ...a, status };
            }
            return a;
          });
          if (listMutated) mutated = true;
          out[invId] = listMutated ? updated : arts;
        }
        return mutated ? out : map;
      });
    },
    [],
  );

  const approveArtifact = useCallback(
    async (artifactId: string): Promise<boolean> => {
      try {
        await apiFetch<{ data?: unknown }>(
          `/api/v1/agents/artifacts/${encodeURIComponent(artifactId)}/approve`,
          { method: 'POST', body: JSON.stringify({}) },
        );
        patchArtifactStatus(artifactId, 'approved');
        return true;
      } catch (err) {
        setError(describeError(err));
        return false;
      }
    },
    [patchArtifactStatus],
  );

  const rejectArtifact = useCallback(
    async (artifactId: string, reason?: string): Promise<boolean> => {
      try {
        await apiFetch<{ data?: unknown }>(
          `/api/v1/agents/artifacts/${encodeURIComponent(artifactId)}/reject`,
          {
            method: 'POST',
            body: JSON.stringify(reason ? { reason } : {}),
          },
        );
        patchArtifactStatus(artifactId, 'rejected');
        return true;
      } catch (err) {
        setError(describeError(err));
        return false;
      }
    },
    [patchArtifactStatus],
  );

  /**
   * Cooperatively cancel an in-flight invocation. Optimistically patches the
   * local invocations cache to `cancelled` so the run-detail status pill
   * flips immediately (without waiting for the next 3s poll tick). Surfaces
   * errors through `error` like every other action.
   *
   * Server contract:
   *   POST /api/v1/agents/invocations/:invocation_id/cancel
   *     body: { reason?: string }
   *     200: updated invocation row
   *     404: not found / cross-org
   *     409: already in a terminal status
   */
  const cancelRun = useCallback(
    async (invocationId: string, reason?: string): Promise<boolean> => {
      try {
        const updated = await apiFetch<AgentInvocation>(
          `/api/v1/agents/invocations/${encodeURIComponent(invocationId)}/cancel`,
          {
            method: 'POST',
            body: JSON.stringify(reason ? { reason } : {}),
          },
        );
        // Patch the cache so the status pill flips without waiting for the
        // next poll. The server's authoritative row is what the poll will
        // overwrite with shortly after.
        setInvocations((rows) => {
          const idx = rows.findIndex((r) => r.id === invocationId);
          if (idx === -1) {
            // Row missing from cache — append the returned row so the
            // detail view doesn't break, then re-sort by queued_at desc.
            if (updated && typeof updated === 'object' && 'id' in updated) {
              const next = [...rows, updated];
              next.sort((a, b) => b.queued_at.localeCompare(a.queued_at));
              return next;
            }
            return rows;
          }
          const next = rows.slice();
          if (updated && typeof updated === 'object' && 'id' in updated) {
            next[idx] = { ...next[idx], ...updated };
          } else {
            next[idx] = { ...next[idx], status: 'cancelled' };
          }
          return next;
        });
        return true;
      } catch (err) {
        setError(describeError(err));
        return false;
      }
    },
    [],
  );

  // ------------------------------------------------------------------
  // Task #46: step-ledger fetch. One-shot GET (no client-side caching) —
  // the run-detail view calls this once per mount and again whenever
  // the underlying invocation flips into a terminal status, which the
  // section component owns via its own effect. The hook stays stateless
  // for steps so we don't have to coordinate cache invalidation with
  // the existing artifacts cache.
  // ------------------------------------------------------------------
  const getSteps = useCallback(
    async (invocationId: string): Promise<AgentRunStep[]> => {
      if (!invocationId) return [];
      try {
        const res = await apiFetch<ListStepsResponse>(
          `/api/v1/agents/invocations/${encodeURIComponent(invocationId)}/steps`,
        );
        return Array.isArray(res?.data) ? res.data : [];
      } catch (err) {
        setError(describeError(err));
        return [];
      }
    },
    [],
  );

  const clearError = useCallback(() => setError(null), []);

  // Whether any invocation is currently in-flight — surfaced so the Run
  // button can disable itself without re-computing the predicate at the
  // callsite.
  const hasInFlight = useMemo(
    () => invocations.some((inv) => IN_FLIGHT_STATUSES.has(inv.status)),
    [invocations],
  );

  return {
    invocations,
    loading,
    error,
    polling: polling || hasInFlight,
    starting: startingTemplateId !== null,
    startingTemplateId,
    refresh,
    startRun,
    getInvocation,
    fetchArtifacts,
    getArtifact,
    approveArtifact,
    rejectArtifact,
    cancelRun,
    artifactsByInvocation,
    artifactsLoadingByInvocation,
    getSteps,
    clearError,
  };
}
