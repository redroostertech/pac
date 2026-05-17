import { useEffect, useMemo, useState } from 'react';
import type {
  AgentRunStep,
  AgentRunStepStatus,
  UseAgentInvocationsApi,
} from './useAgentInvocations';

/**
 * Task #46: Step Outcomes section of the run-detail view.
 *
 * Lives in its own file so Task #47 (cancel-button work on
 * `AgentRunsPanel.tsx`'s `RunDetailView`) and Task #46 (this telemetry
 * surface) can land without a merge conflict — both branches edit the
 * `RunDetailView` body to mount their respective children, but neither
 * shares a state or a render path with the other.
 *
 * Behaviour:
 *
 *   - Fetches the step ledger on mount and again whenever the underlying
 *     invocation flips into a terminal status. The hook (`getSteps`) is
 *     one-shot and stateless — we manage the loading + error state locally
 *     so the rest of the panel isn't polluted with a per-step cache.
 *
 *   - Steps render in started_at ASC order (server-side ordering trusted;
 *     a deterministic local sort is a paranoia layer in case the API
 *     ordering ever drifts).
 *
 *   - Each row is click-to-expand. Expanded view dumps `state` + `input`
 *     + `output` JSON in a compact monospaced block (already redacted +
 *     truncated server-side by agent-run-steps.service).
 */

interface StepOutcomesSectionProps {
  /**
   * Invocation id from the parent run-detail view. Step ledger is keyed on
   * the underlying agent_run_id which the backend resolves from the
   * invocation id — the caller doesn't need to know about that mapping.
   */
  invocationId: string;
  /**
   * Cached invocation status, used to gate re-fetches. The component
   * re-pulls steps whenever this flips out of an in-flight state so a
   * finishing run's final `finalize` row appears without a full panel
   * reload.
   */
  invocationStatus: string | null;
  /** Shared agent-invocations API (provides `getSteps`). */
  api: UseAgentInvocationsApi;
}

const IN_FLIGHT_VALUES = new Set(['queued', 'running']);

export default function StepOutcomesSection({
  invocationId,
  invocationStatus,
  api,
}: StepOutcomesSectionProps): JSX.Element {
  const [steps, setSteps] = useState<AgentRunStep[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Fetch on mount, then poll while the invocation is in-flight so new
  // steps stream in live as the orchestrator emits them. Stops polling on
  // the first terminal status (the cleanup effect's `cancelled` guard
  // ensures a stale in-flight tick can't overwrite the terminal snapshot).
  // Re-renders are cheap — a Roadmap Architect run tops out around 20 rows.
  const isInFlight = invocationStatus != null && IN_FLIGHT_VALUES.has(invocationStatus);
  useEffect(() => {
    let cancelled = false;

    const pull = (showSpinner: boolean) => {
      if (showSpinner) setLoading(true);
      setError(null);
      api
        .getSteps(invocationId)
        .then((rows) => {
          if (cancelled) return;
          setSteps(rows);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : 'Failed to load step ledger');
        })
        .finally(() => {
          if (cancelled) return;
          if (showSpinner) setLoading(false);
        });
    };

    pull(true);

    let timer: number | null = null;
    if (isInFlight) {
      timer = window.setInterval(() => {
        if (!cancelled) pull(false);
      }, 3000);
    }

    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invocationId, isInFlight]);

  // Defensive local sort. Server already sorts started_at ASC NULLS LAST;
  // a contract drift would otherwise present the user with an out-of-order
  // sequence.
  const sortedSteps = useMemo<AgentRunStep[] | null>(() => {
    if (steps === null) return null;
    return [...steps].sort((a, b) => {
      const at = a.started_at ?? '';
      const bt = b.started_at ?? '';
      if (at === bt) return a.id.localeCompare(b.id);
      // Empty started_at sorts after non-empty (matches NULLS LAST).
      if (!at) return 1;
      if (!bt) return -1;
      return at.localeCompare(bt);
    });
  }, [steps]);

  return (
    <section aria-label="Step outcomes">
      <h3 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-fg-muted mb-2">
        Step Outcomes{Array.isArray(sortedSteps) ? ` (${sortedSteps.length})` : ''}
      </h3>

      {loading && sortedSteps === null && (
        <p className="text-xs text-fg-muted">Loading step ledger…</p>
      )}

      {error && (
        <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
          <span className="font-mono">{error}</span>
        </div>
      )}

      {!loading && !error && Array.isArray(sortedSteps) && sortedSteps.length === 0 && (
        <p className="text-xs text-fg-muted leading-snug">
          No step rows have landed yet.
          {isInFlight ? ' The orchestrator emits rows as it executes.' : ''}
        </p>
      )}

      {Array.isArray(sortedSteps) && sortedSteps.length > 0 && (
        <ul className="space-y-1.5">
          {sortedSteps.map((step) => (
            <StepRow
              key={step.id}
              step={step}
              expanded={expandedId === step.id}
              onToggle={() =>
                setExpandedId((prev) => (prev === step.id ? null : step.id))
              }
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface StepRowProps {
  step: AgentRunStep;
  expanded: boolean;
  onToggle: () => void;
}

function StepRow({ step, expanded, onToggle }: StepRowProps) {
  const startedRel = relativeTime(step.started_at);
  const duration = computeStepDuration(step.started_at, step.completed_at);

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="w-full text-left rounded-md border border-border bg-surface/40 hover:bg-surface-elevated/60 hover:border-accent/40 transition-colors px-2.5 py-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/40"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <StepStatusPill status={step.status} />
          <span
            className="font-mono text-[11px] text-fg truncate flex-1 min-w-0"
            title={step.step_id}
          >
            {step.step_id}
          </span>
          <span
            className="text-[10px] text-fg-muted font-mono tabular-nums shrink-0"
            title={step.started_at ?? undefined}
          >
            {startedRel}
          </span>
          <span className="text-[10px] text-fg-muted font-mono tabular-nums shrink-0 w-12 text-right">
            {duration}
          </span>
        </div>
      </button>

      {expanded && (
        <div className="mt-1 rounded-md border border-border/60 bg-surface/30 px-2.5 py-2 space-y-1.5">
          {step.state && (
            <KeyVal label="state" value={step.state} mono />
          )}
          <KeyVal label="input" value={previewPayload(step.input)} mono multiline />
          <KeyVal label="output" value={previewPayload(step.output)} mono multiline />
        </div>
      )}
    </li>
  );
}

interface KeyValProps {
  label: string;
  value: string;
  mono?: boolean;
  multiline?: boolean;
}

function KeyVal({ label, value, mono, multiline }: KeyValProps) {
  return (
    <div className="text-[10px]">
      <span className="font-mono uppercase tracking-[0.16em] text-fg-muted mr-2">
        {label}
      </span>
      <span
        className={[
          'text-fg break-words',
          mono ? 'font-mono' : '',
          multiline ? 'block mt-0.5 whitespace-pre-wrap' : '',
        ].join(' ')}
      >
        {value}
      </span>
    </div>
  );
}

interface StepStatusPillProps {
  status: AgentRunStepStatus;
}

function StepStatusPill({ status }: StepStatusPillProps) {
  const map: Record<AgentRunStepStatus, { label: string; cls: string }> = {
    pending: {
      label: 'Pending',
      cls: 'border-border-strong bg-surface-hover/50 text-fg-muted',
    },
    running: {
      label: 'Running',
      cls: 'border-accent/40 bg-accent/10 text-accent',
    },
    completed: {
      label: 'Done',
      cls: 'border-success/40 bg-success/10 text-success',
    },
    skipped: {
      label: 'Skipped',
      cls: 'border-border-strong bg-surface-hover/40 text-fg-muted',
    },
    errored: {
      label: 'Errored',
      cls: 'border-danger/40 bg-danger/10 text-danger',
    },
  };
  const { label, cls } = map[status];
  return (
    <span
      className={[
        'shrink-0 inline-flex items-center rounded-full border px-2 py-0.5 font-mono uppercase tracking-[0.18em] text-[9px]',
        cls,
      ].join(' ')}
    >
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

function relativeTime(iso: string | null): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '—';
  const deltaSec = Math.round((Date.now() - t) / 1000);
  if (deltaSec < 5) return 'just now';
  if (deltaSec < 60) return `${deltaSec}s ago`;
  const m = Math.round(deltaSec / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return `${d}d ago`;
}

function computeStepDuration(
  startedAt: string | null,
  completedAt: string | null,
): string {
  if (!startedAt || !completedAt) return '—';
  const start = new Date(startedAt).getTime();
  const end = new Date(completedAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '—';
  const ms = end - start;
  if (ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toFixed(1)}s`;
  const mins = ms / 60_000;
  return `${(Math.round(mins * 10) / 10).toFixed(1)}m`;
}

/**
 * Truncate a JSON payload to a compact preview so a 2 KB string doesn't
 * push the entire run-detail view off-screen. The backend service has
 * already truncated long strings and redacted known sensitive keys, so
 * this is just a UI presentation cap.
 */
function previewPayload(value: Record<string, unknown> | null): string {
  if (value == null) return '—';
  try {
    const s = JSON.stringify(value, null, 2);
    if (s.length <= 1200) return s;
    return s.slice(0, 1200) + '\n…';
  } catch (_err) {
    return '[unserialisable]';
  }
}
