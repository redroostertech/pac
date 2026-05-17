import { useCallback, useEffect, useMemo, useState } from 'react';
import ArtifactCard from './ArtifactCard';
import type { RecordingPlayerHandle } from './RecordingPlayer';
import ErrorBoundary from '../shared/ErrorBoundary';
// Task #46: separate file so the cancel-button branch (Task #47) and this
// telemetry branch can land without touching the same scope.
import StepOutcomesSection from './StepOutcomesSection';
import {
  AGENT_TEMPLATES,
  artifactKindLabel,
  templateById,
  type AgentTemplate,
} from './agentTemplates';
import type {
  AgentArtifact,
  AgentInvocation,
  AgentInvocationStatus,
  UseAgentInvocationsApi,
} from './useAgentInvocations';

/**
 * Three-level drilldown that lives inside the right rail's AGENTS tab:
 *
 *   Level 1 — Templates: the catalogue of agents available against this
 *             recording, with a run-count badge per template.
 *   Level 2 — Runs:      every invocation against the selected template,
 *             newest first, with a "+ Start new run" affordance.
 *   Level 3 — Run detail: a single invocation's status + artifacts. The
 *             ArtifactCard children are unchanged — citation seek, approve
 *             and reject flow through the parent-supplied callbacks.
 *
 * Polling, the invocations list, and the starting state all live in the
 * hook (`useAgentInvocations`) which is owned by RecordingDetail. The view
 * here is pure presentation + local navigation state, so back-navigation
 * doesn't reset the poll timer (and switching out of the AGENTS tab
 * doesn't either — the hook stays mounted across the right-rail switches).
 */

export interface AgentRunsPanelProps {
  api: UseAgentInvocationsApi;
  /** Kept for parity with future direct-player calls (e.g. play-snippet). */
  playerRef: React.RefObject<RecordingPlayerHandle>;
  /** Bridge from citation chip click → seek the player to a ms offset. */
  onCitationSeek: (ms: number) => void;
  /**
   * The recording id — used to reset the navigator back to the templates
   * level whenever the user navigates to a different recording. The hook is
   * already keyed on recording id and clears its state, but the local view
   * state below lives in this component and needs an explicit reset.
   */
  recordingId: string | null;
  /**
   * True when the underlying recording is `ready`. Used to gate the
   * "+ Start new run" affordance — there's nothing for the agent to chew
   * on until the transcript has landed.
   */
  recordingReady: boolean;
}

/**
 * Discriminated union for the navigator's current level. The whole panel is
 * driven by `useState<AgentsView>` — back buttons set the previous variant
 * directly so the back stack is implicit rather than literal (we only have
 * three levels and never need to back-out farther than the templates root).
 */
type AgentsView =
  | { kind: 'templates' }
  | { kind: 'runs'; templateId: string }
  | { kind: 'detail'; invocationId: string; templateId: string };

export default function AgentRunsPanel({
  api,
  onCitationSeek,
  recordingId,
  recordingReady,
}: AgentRunsPanelProps): JSX.Element {
  const [view, setView] = useState<AgentsView>({ kind: 'templates' });

  // Whenever the recording id changes, snap back to the templates level. The
  // hook clears `invocations` on the same input change, so showing a deeper
  // level would briefly render rows from the previous recording.
  useEffect(() => {
    setView({ kind: 'templates' });
  }, [recordingId]);

  // Group invocations by template id once, share across levels.
  const runsByTemplate = useMemo<Record<string, AgentInvocation[]>>(() => {
    const out: Record<string, AgentInvocation[]> = {};
    for (const inv of api.invocations) {
      const bucket = out[inv.template_id] ?? [];
      bucket.push(inv);
      out[inv.template_id] = bucket;
    }
    return out;
  }, [api.invocations]);

  return (
    <div className="flex flex-col h-full min-h-0">
      {view.kind === 'templates' && (
        <TemplatesView
          runsByTemplate={runsByTemplate}
          polling={api.polling}
          error={api.error}
          onDismissError={api.clearError}
          onSelect={(templateId) => setView({ kind: 'runs', templateId })}
        />
      )}
      {view.kind === 'runs' && (
        <RunsView
          templateId={view.templateId}
          runs={runsByTemplate[view.templateId] ?? []}
          polling={api.polling}
          loading={api.loading}
          error={api.error}
          starting={api.startingTemplateId === view.templateId}
          recordingReady={recordingReady}
          onBack={() => setView({ kind: 'templates' })}
          onStart={() => {
            void api.startRun(view.templateId);
          }}
          onSelectRun={(invocationId) =>
            setView({ kind: 'detail', invocationId, templateId: view.templateId })
          }
          onDismissError={api.clearError}
        />
      )}
      {view.kind === 'detail' && (
        <ErrorBoundary
          label="Run detail"
          fallback={({ error, reset }) => (
            <div className="flex flex-col h-full min-h-0 p-4">
              <button
                type="button"
                onClick={() => setView({ kind: 'runs', templateId: view.templateId })}
                className="self-start text-xs text-fg-muted hover:text-fg underline-offset-2 hover:underline mb-3"
              >
                &larr; Back to runs
              </button>
              <div className="rounded-md border border-danger/40 bg-danger/5 p-4 text-sm">
                <div className="font-medium text-danger">Run detail crashed</div>
                <div className="mt-1 font-mono text-[11px] text-fg-muted break-all">
                  {error.message}
                </div>
                <div className="mt-2 text-xs text-fg-muted">
                  This is usually a transient render error from an unexpected artifact
                  payload. Try again, or go back and reopen the run.
                </div>
                <button
                  type="button"
                  onClick={reset}
                  className="mt-3 inline-flex items-center rounded-md border border-border bg-surface-elevated px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-hover"
                >
                  Try again
                </button>
              </div>
            </div>
          )}
        >
          <RunDetailView
            invocationId={view.invocationId}
            templateId={view.templateId}
            api={api}
            onCitationSeek={onCitationSeek}
            onBack={() => setView({ kind: 'runs', templateId: view.templateId })}
          />
        </ErrorBoundary>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Level 1: Templates.
// ---------------------------------------------------------------------------

interface TemplatesViewProps {
  runsByTemplate: Record<string, AgentInvocation[]>;
  polling: boolean;
  error: string | null;
  onDismissError: () => void;
  onSelect: (templateId: string) => void;
}

function TemplatesView({
  runsByTemplate,
  polling,
  error,
  onDismissError,
  onSelect,
}: TemplatesViewProps) {
  return (
    <>
      <SectionHeader title="Agents" polling={polling} />
      {error && <InlineError message={error} onDismiss={onDismissError} />}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-2">
        {AGENT_TEMPLATES.map((tpl) => (
          <TemplateCard
            key={tpl.id}
            template={tpl}
            runCount={(runsByTemplate[tpl.id] ?? []).length}
            onClick={() => onSelect(tpl.id)}
          />
        ))}
      </div>
    </>
  );
}

interface TemplateCardProps {
  template: AgentTemplate;
  runCount: number;
  onClick: () => void;
}

function TemplateCard({ template, runCount, onClick }: TemplateCardProps) {
  const producesLine = template.artifactKinds
    .map((k) => artifactKindLabel(k))
    .join(', ');
  const countLabel =
    runCount === 0 ? 'No runs yet' : `${runCount} run${runCount === 1 ? '' : 's'}`;
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left rounded-md border border-border bg-surface/40 hover:bg-surface-elevated/60 hover:border-accent/40 transition-colors p-3 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/40"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-fg">{template.label}</div>
          <p className="mt-0.5 text-xs text-fg-muted leading-snug line-clamp-2">
            {template.description}
          </p>
          <p className="mt-1 text-[11px] text-fg-subtle leading-snug">
            <span className="font-mono uppercase tracking-[0.18em] text-fg-muted mr-1">
              Produces:
            </span>
            {producesLine}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span
            className={[
              'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase tracking-[0.18em]',
              runCount > 0
                ? 'border-accent/40 bg-accent/10 text-accent'
                : 'border-border-strong bg-surface-hover/40 text-fg-muted',
            ].join(' ')}
          >
            {countLabel}
          </span>
          <ChevronRightIcon />
        </div>
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Level 2: Runs (filtered to one template).
// ---------------------------------------------------------------------------

interface RunsViewProps {
  templateId: string;
  runs: AgentInvocation[];
  polling: boolean;
  loading: boolean;
  error: string | null;
  starting: boolean;
  recordingReady: boolean;
  onBack: () => void;
  onStart: () => void;
  onSelectRun: (invocationId: string) => void;
  onDismissError: () => void;
}

function RunsView({
  templateId,
  runs,
  polling,
  loading,
  error,
  starting,
  recordingReady,
  onBack,
  onStart,
  onSelectRun,
  onDismissError,
}: RunsViewProps) {
  const template = templateById(templateId);
  const label = template?.label ?? templateId;

  // Sorted-desc copy so the freshly-started optimistic insert stays on top
  // regardless of any future server-side ordering tweak.
  const sortedRuns = useMemo(() => {
    return [...runs].sort((a, b) => b.queued_at.localeCompare(a.queued_at));
  }, [runs]);

  const hasInFlightForTemplate = sortedRuns.some((r) =>
    IN_FLIGHT_STATUSES.has(r.status),
  );

  const startDisabled = !recordingReady || hasInFlightForTemplate || starting;
  const startTitle = !recordingReady
    ? 'Start a run — available once the recording finishes transcribing'
    : hasInFlightForTemplate
      ? 'A run for this template is already in progress'
      : starting
        ? 'Starting…'
        : `Start a new ${label} run against this recording`;
  const startLabel = starting ? 'Starting…' : '+ Start new run';

  return (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border/60 shrink-0">
        <BackButton onClick={onBack} label={label} />
        <button
          type="button"
          onClick={onStart}
          disabled={startDisabled}
          title={startTitle}
          aria-busy={starting || undefined}
          className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1 text-[11px] font-medium text-accent hover:bg-accent/20 hover:border-accent/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {startLabel}
        </button>
      </div>

      {polling && (
        <div className="px-4 pt-2 shrink-0">
          <PollingPill />
        </div>
      )}

      {error && (
        <div className="px-4 pt-2 shrink-0">
          <InlineError message={error} onDismiss={onDismissError} />
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        {loading && sortedRuns.length === 0 && (
          <p className="text-sm text-fg-muted">Loading runs…</p>
        )}

        {!loading && sortedRuns.length === 0 && (
          <p className="text-sm text-fg-muted leading-snug">
            No runs yet. Click{' '}
            <span className="font-medium text-fg">+ Start new run</span> above to
            extract a summary, PRD draft, action items, and open questions from
            this recording.
          </p>
        )}

        {sortedRuns.length > 0 && (
          <ul className="space-y-2">
            {sortedRuns.map((run) => (
              <RunRow
                key={run.id}
                invocation={run}
                onClick={() => onSelectRun(run.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

interface RunRowProps {
  invocation: AgentInvocation;
  onClick: () => void;
}

function RunRow({ invocation, onClick }: RunRowProps) {
  const artifactCount = Array.isArray(invocation.artifact_ids)
    ? invocation.artifact_ids.length
    : 0;
  const startedAt = invocation.started_at ?? invocation.queued_at;
  const relative = relativeTime(startedAt);
  const idShort = invocation.id.replace(/-/g, '').slice(0, 8);

  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="w-full text-left rounded-md border border-border bg-surface/40 hover:bg-surface-elevated/60 hover:border-accent/40 transition-colors px-3 py-2.5 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/40"
      >
        <div className="flex items-center gap-3">
          <StatusPill status={invocation.status} />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-xs text-fg">Run {idShort}</span>
              <span className="text-[11px] text-fg-muted" title={startedAt ?? undefined}>
                {relative}
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-fg-muted font-mono tabular-nums">
              {artifactCount} artifact{artifactCount === 1 ? '' : 's'}
            </div>
          </div>
          <ChevronRightIcon />
        </div>
      </button>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Level 3: Run detail.
// ---------------------------------------------------------------------------

interface RunDetailViewProps {
  invocationId: string;
  templateId: string;
  api: UseAgentInvocationsApi;
  onCitationSeek: (ms: number) => void;
  onBack: () => void;
}

function RunDetailView({
  invocationId,
  templateId,
  api,
  onCitationSeek,
  onBack,
}: RunDetailViewProps) {
  // Read the row from the hook's invocations list (the hook is the source of
  // truth and polls until terminal). If a deep-link landed us here before the
  // list resolved we fall back to a one-shot `getInvocation`.
  const invocation = useMemo<AgentInvocation | null>(() => {
    return api.invocations.find((i) => i.id === invocationId) ?? null;
  }, [api.invocations, invocationId]);

  useEffect(() => {
    if (invocation) return;
    void api.getInvocation(invocationId);
    // Intentionally not depending on api — the hook returns stable callbacks
    // and we only want this fetch on initial mount / id change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invocationId, invocation]);

  const template = templateById(templateId);
  const templateLabel = template?.label ?? templateId;
  const idShort = invocationId.replace(/-/g, '').slice(0, 8);

  const status = invocation?.status ?? null;
  const isInFlight = status !== null && IN_FLIGHT_STATUSES.has(status);
  const isTerminal = status !== null && !IN_FLIGHT_STATUSES.has(status);

  // Fetch artifacts when the run is terminal. The hook caches per-invocation
  // so this is a no-op after the first call; the cache is invalidated by the
  // hook's terminal-status transition effect so a run that finishes while
  // we're on this view will refetch automatically.
  const artifacts = api.artifactsByInvocation[invocationId] ?? null;
  const artifactsLoading = Boolean(api.artifactsLoadingByInvocation[invocationId]);

  useEffect(() => {
    if (!isTerminal) return;
    if (artifacts !== null) return;
    if (artifactsLoading) return;
    void api.fetchArtifacts(invocationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTerminal, invocationId, artifacts, artifactsLoading]);

  return (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border/60 shrink-0">
        <BackButton onClick={onBack} label="Runs" />
        <span className="font-mono text-[11px] text-fg-muted">Run {idShort}</span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-4">
        <RunStatusCard
          invocation={invocation}
          templateLabel={templateLabel}
          onCancel={api.cancelRun}
        />

        {/* TODO(task-46/task-47 coordination): the Step Outcomes section
            below is the ONLY Task #46 touch inside RunDetailView. Task #47
            owns the cancel-button row inside <RunStatusCard /> above and
            the rest of this view's scaffolding. If you're rebasing the
            cancel branch onto this diff, the conflict surface should be
            limited to (1) the import for StepOutcomesSection at the top of
            this file and (2) these four lines mounting the section. */}
        <StepOutcomesSection
          invocationId={invocationId}
          invocationStatus={status}
          api={api}
        />

        <section aria-label="Artifacts">
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-fg-muted mb-2">
            Artifacts{Array.isArray(artifacts) ? ` (${artifacts.length})` : ''}
          </h3>

          {isInFlight && (
            <p className="text-xs text-fg-muted leading-snug">
              Artifacts will appear here when the run finishes.
            </p>
          )}

          {isTerminal && artifactsLoading && artifacts === null && (
            <p className="text-xs text-fg-muted">Loading artifacts…</p>
          )}

          {isTerminal && Array.isArray(artifacts) && artifacts.length === 0 && (
            <p className="text-xs text-fg-muted leading-snug">
              No artifacts were produced.
            </p>
          )}

          {Array.isArray(artifacts) && artifacts.length > 0 && (
            <div className="space-y-2.5">
              {artifacts.map((a: AgentArtifact) => (
                <ArtifactCard
                  key={a.id}
                  artifact={a}
                  onCitationSeek={onCitationSeek}
                  onApprove={api.approveArtifact}
                  onReject={api.rejectArtifact}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

interface RunStatusCardProps {
  invocation: AgentInvocation | null;
  templateLabel: string;
  onCancel: (invocationId: string, reason?: string) => Promise<boolean>;
}

function RunStatusCard({
  invocation,
  templateLabel,
  onCancel,
}: RunStatusCardProps) {
  // Inline confirm state for the Stop button — matches the approve/reject
  // inline-confirm pattern in ArtifactCard. NOT a modal: the confirm
  // expansion lives inside the same card.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const invocationId = invocation?.id ?? null;
  const status = invocation?.status ?? null;
  const canCancel = status === 'queued' || status === 'running';

  // If the run leaves the in-flight set while the confirm is open, snap
  // back to the closed state — we don't want a stale "are you sure?" UI
  // hanging around on a run that already terminated.
  useEffect(() => {
    if (!canCancel && confirmOpen) {
      setConfirmOpen(false);
    }
  }, [canCancel, confirmOpen]);

  const handleConfirm = useCallback(async () => {
    if (!invocationId) return;
    setCancelling(true);
    try {
      const ok = await onCancel(invocationId);
      if (ok) {
        // The cache patch in the hook flips status to 'cancelled'
        // immediately — collapse the confirm so the metadata block
        // re-renders without the button.
        setConfirmOpen(false);
      }
    } finally {
      setCancelling(false);
    }
  }, [invocationId, onCancel]);

  if (!invocation) {
    return (
      <div className="rounded-lg border border-border bg-surface/40 p-3">
        <p className="text-xs text-fg-muted">Loading run…</p>
      </div>
    );
  }

  const startedAt = invocation.started_at ?? invocation.queued_at;
  const completedAt = invocation.completed_at;
  const duration = computeDuration(invocation.started_at, invocation.completed_at);

  return (
    <div className="rounded-lg border border-border bg-surface/40 p-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <StatusPill status={invocation.status} size="lg" />
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-fg-muted">{templateLabel}</span>
          {canCancel && !confirmOpen && (
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={cancelling}
              title="Cancel this run"
              aria-label="Stop run"
              className="inline-flex items-center gap-1.5 rounded-md border border-danger/40 bg-danger/10 px-2 py-0.5 text-[11px] font-medium text-danger hover:bg-danger/20 hover:border-danger/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <StopSquareIcon />
              <span>Stop run</span>
            </button>
          )}
        </div>
      </div>
      <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-[11px]">
        <dt className="text-fg-muted font-mono uppercase tracking-[0.16em]">
          Started
        </dt>
        <dd className="font-mono tabular-nums text-fg">
          {formatStamp(startedAt)}
        </dd>
        <dt className="text-fg-muted font-mono uppercase tracking-[0.16em]">
          Completed
        </dt>
        <dd className="font-mono tabular-nums text-fg">
          {formatStamp(completedAt)}
        </dd>
        <dt className="text-fg-muted font-mono uppercase tracking-[0.16em]">
          Duration
        </dt>
        <dd className="font-mono tabular-nums text-fg">{duration}</dd>
      </dl>
      {invocation.status === 'failed' && invocation.error && (
        <div className="mt-2 rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger">
          <span className="font-mono">{invocation.error}</span>
        </div>
      )}
      {canCancel && confirmOpen && (
        <div className="mt-2 rounded-md border border-danger/30 bg-danger/5 p-2.5 space-y-2">
          <p className="text-[11px] text-fg leading-snug">
            Stop this run? In-progress work will halt; any artifacts already
            produced will remain available for review.
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              disabled={cancelling}
              className="text-xs text-fg-muted hover:text-fg disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={cancelling}
              className="inline-flex items-center gap-1.5 rounded-md border border-danger/50 bg-danger/15 px-3 py-1 text-xs font-medium text-danger hover:bg-danger/25 disabled:opacity-50"
            >
              {cancelling ? 'Stopping…' : 'Confirm stop'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function StopSquareIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="11"
      height="11"
      fill="currentColor"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Shared bits.
// ---------------------------------------------------------------------------

const IN_FLIGHT_STATUSES: ReadonlySet<AgentInvocationStatus> = new Set([
  'queued',
  'running',
]);

interface SectionHeaderProps {
  title: string;
  polling: boolean;
}

function SectionHeader({ title, polling }: SectionHeaderProps) {
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-border/60 shrink-0">
      <h3 className="text-xs font-semibold text-fg uppercase tracking-wider">
        {title}
      </h3>
      {polling && <PollingPill />}
    </div>
  );
}

function PollingPill() {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.18em] text-accent"
      aria-live="polite"
    >
      <span className="inline-block h-1.5 w-1.5 rounded-full bg-accent-hover animate-pulse" />
      <span>Polling</span>
    </span>
  );
}

interface BackButtonProps {
  onClick: () => void;
  label: string;
}

function BackButton({ onClick, label }: BackButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg transition-colors focus:outline-none focus-visible:text-fg"
    >
      <ChevronLeftIcon />
      <span className="font-semibold uppercase tracking-wider">{label}</span>
    </button>
  );
}

interface InlineErrorProps {
  message: string;
  onDismiss: () => void;
}

function InlineError({ message, onDismiss }: InlineErrorProps) {
  return (
    <div className="mx-4 mt-2 flex items-start justify-between gap-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
      <span className="font-mono">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss error"
        className="text-danger hover:text-danger/80"
      >
        Dismiss
      </button>
    </div>
  );
}

interface StatusPillProps {
  status: AgentInvocationStatus;
  /** `lg` is used in the run-detail status card; default `sm` everywhere else. */
  size?: 'sm' | 'lg';
}

function StatusPill({ status, size = 'sm' }: StatusPillProps) {
  const map: Record<
    AgentInvocationStatus,
    { label: string; cls: string; pulse: boolean }
  > = {
    queued: {
      label: 'Queued',
      cls: 'border-border-strong bg-surface-hover/50 text-fg',
      pulse: true,
    },
    running: {
      label: 'Running',
      cls: 'border-accent/40 bg-accent/10 text-accent',
      pulse: true,
    },
    succeeded: {
      label: 'Succeeded',
      cls: 'border-success/40 bg-success/10 text-success',
      pulse: false,
    },
    failed: {
      label: 'Failed',
      cls: 'border-danger/40 bg-danger/10 text-danger',
      pulse: false,
    },
    // Cancellation is benign — render with the same muted treatment as
    // `queued` (border-border-strong + bg-surface-hover), NOT danger.
    cancelled: {
      label: 'Cancelled',
      cls: 'border-border-strong bg-surface-hover/40 text-fg-muted',
      pulse: false,
    },
  };
  const { label, cls, pulse } = map[status];
  const sizeCls =
    size === 'lg'
      ? 'px-3 py-1 text-[11px]'
      : 'px-2.5 py-0.5 text-[10px]';
  return (
    <span
      className={[
        'shrink-0 inline-flex items-center gap-1.5 rounded-full border font-mono uppercase tracking-[0.18em]',
        sizeCls,
        cls,
      ].join(' ')}
    >
      {pulse && (
        <span
          aria-hidden="true"
          className="inline-block h-1.5 w-1.5 rounded-full bg-current animate-pulse"
        />
      )}
      {label}
    </span>
  );
}

function ChevronRightIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0 text-fg-muted"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function ChevronLeftIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="m15 6-6 6 6 6" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Time helpers.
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
  if (d === 1) return 'yesterday';
  return `${d}d ago`;
}

/**
 * Format an ISO timestamp as the same `mm/dd/yyyy h:mm AM/PM` shape used in
 * the LanaAutomate reference. Returns an em-dash placeholder for nulls.
 */
function formatStamp(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const mm = d.getMonth() + 1;
  const dd = d.getDate();
  const yyyy = d.getFullYear();
  let hours = d.getHours();
  const minutes = d.getMinutes();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  const minsStr = String(minutes).padStart(2, '0');
  return `${mm}/${dd}/${yyyy} ${hours}:${minsStr} ${ampm}`;
}

/**
 * `completed_at - started_at` → "1.2 min" / "23s" / "—". The duration card
 * lives in the run-detail view so the user can spot a stuck or unusually
 * slow run at a glance.
 */
function computeDuration(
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
  if (ms < 60_000) return `${Math.round(ms / 100) / 10}s`;
  const mins = ms / 60_000;
  return `${(Math.round(mins * 10) / 10).toFixed(1)} min`;
}
