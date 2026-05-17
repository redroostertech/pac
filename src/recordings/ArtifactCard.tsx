import { useCallback, useMemo, useState } from 'react';
import type {
  ActionItemContent,
  AgentArtifact,
  ArtifactCitation,
  ArtifactKind,
  ArtifactReviewStatus,
  MeetingSummaryContent,
  OpenQuestionContent,
  PrdDraftContent,
  PrdRequirement,
} from './useAgentInvocations';
import { REVIEWABLE_ARTIFACT_STATUSES } from './useAgentInvocations';
import type { RecordingPlayerHandle } from './RecordingPlayer';

/**
 * Props shared by all type-specific renderers. The dispatcher (`ArtifactCard`)
 * builds these props once and hands them through — we deliberately avoid
 * exposing a React context here because the cards are leaf nodes inside a
 * panel that already owns the relevant refs, and a context would add an
 * unnecessary provider boundary for a four-component family.
 */
export interface ArtifactCardCallbacks {
  /**
   * Seek the player to a given timestamp in ms. The panel-level effect is
   * to drive `playerRef.seekToMs(ms)`; the consumer routes scroll-into-view
   * behaviour for the matching transcript segment from the same call.
   */
  onCitationSeek: (ms: number) => void;
  /** Approve action — resolves to true on success. */
  onApprove: (artifactId: string) => Promise<boolean>;
  /** Reject action with optional reason. */
  onReject: (artifactId: string, reason?: string) => Promise<boolean>;
}

export interface ArtifactCardProps extends ArtifactCardCallbacks {
  artifact: AgentArtifact;
}

/**
 * Top-level dispatcher: routes to the right per-kind renderer and wraps
 * each in the shared card chrome (status pill row, footer with
 * Approve / Reject / Edit). The wrapping keeps the per-kind components
 * focused on body content; the approval surface is uniform across kinds.
 */
export default function ArtifactCard(props: ArtifactCardProps): JSX.Element {
  const { artifact } = props;
  return (
    <article
      aria-label={`${kindLabel(artifact.kind)} artifact`}
      className="rounded-lg border border-border bg-surface/40 p-4 space-y-3"
    >
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <ArtifactKindIcon kind={artifact.kind} />
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-muted">
            {kindLabel(artifact.kind)}
          </span>
        </div>
        <ReviewStatusPill status={artifact.status} />
      </header>

      <ArtifactBody {...props} />

      <ArtifactFooter
        artifactId={artifact.id}
        status={artifact.status}
        onApprove={props.onApprove}
        onReject={props.onReject}
      />
    </article>
  );
}

// ---------------------------------------------------------------------------
// Dispatcher → per-kind body renderer.
// ---------------------------------------------------------------------------
function ArtifactBody({
  artifact,
  onCitationSeek,
}: ArtifactCardProps): JSX.Element {
  // The list endpoint sometimes hands back artifact rows with no `content`
  // (just the id + kind + status). Guard so the per-kind bodies can keep
  // assuming a non-null payload — otherwise destructuring `content.title`
  // crashes the whole panel and the user gets a white screen.
  if (!artifact.content || typeof artifact.content !== 'object') {
    return (
      <div className="text-xs text-fg-muted italic">
        Artifact content not loaded yet.
      </div>
    );
  }
  switch (artifact.kind) {
    case 'meeting_summary':
      return (
        <MeetingSummaryBody
          content={artifact.content as MeetingSummaryContent}
          onCitationSeek={onCitationSeek}
        />
      );
    case 'prd_draft':
      return (
        <PrdDraftBody
          content={artifact.content as PrdDraftContent}
          onCitationSeek={onCitationSeek}
        />
      );
    case 'action_item':
      return (
        <ActionItemBody
          content={artifact.content as ActionItemContent}
          onCitationSeek={onCitationSeek}
        />
      );
    case 'open_question':
      return (
        <OpenQuestionBody
          content={artifact.content as OpenQuestionContent}
          onCitationSeek={onCitationSeek}
        />
      );
    default:
      return (
        <div className="text-sm text-fg-muted">
          Unrecognised artifact type.
        </div>
      );
  }
}

// ---------------------------------------------------------------------------
// Meeting summary.
// ---------------------------------------------------------------------------
function MeetingSummaryBody({
  content,
  onCitationSeek,
}: {
  content: MeetingSummaryContent;
  onCitationSeek: (ms: number) => void;
}) {
  return (
    <div className="space-y-3">
      <h3 className="text-base font-semibold text-fg">{content.title}</h3>

      {Array.isArray(content.tldr) && content.tldr.length > 0 && (
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle mb-1.5">
            TL;DR
          </div>
          <ul className="space-y-1.5 text-sm text-fg">
            {content.tldr.map((line, i) => (
              <li key={i} className="flex gap-2">
                <span aria-hidden="true" className="text-accent mt-1.5">·</span>
                <span className="leading-snug">{line}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {Array.isArray(content.topics) && content.topics.length > 0 && (
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle mb-1.5">
            Topics
          </div>
          <ul className="space-y-2.5">
            {content.topics.map((t, i) => (
              <li key={i} className="rounded-md border border-border/60 bg-surface-elevated/40 px-3 py-2">
                <div className="text-sm font-medium text-fg">{t.topic}</div>
                {t.summary && (
                  <div className="mt-0.5 text-sm text-fg leading-snug">
                    {t.summary}
                  </div>
                )}
                <CitationChipsRow
                  citations={t.citations}
                  onCitationSeek={onCitationSeek}
                />
              </li>
            ))}
          </ul>
        </div>
      )}

      <StatsRow
        items={[
          { label: 'decisions', value: content.decisions_made_count },
          { label: 'action items', value: content.action_items_count },
          { label: 'open questions', value: content.open_questions_count },
        ]}
      />

      {Array.isArray(content.attendees_mentioned) &&
        content.attendees_mentioned.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle mr-1">
              Mentioned
            </span>
            {content.attendees_mentioned.map((a, i) => (
              <span
                key={i}
                className="inline-flex items-center rounded-md border border-border bg-surface-elevated/60 px-2 py-0.5 text-xs text-fg"
              >
                {a}
              </span>
            ))}
          </div>
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PRD draft.
// ---------------------------------------------------------------------------
function PrdDraftBody({
  content,
  onCitationSeek,
}: {
  content: PrdDraftContent;
  onCitationSeek: (ms: number) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-base font-semibold text-fg">{content.title}</h3>
        {typeof content.confidence === 'number' && (
          <ConfidencePill value={content.confidence} />
        )}
      </div>

      <CollapsibleSection title="Problem" defaultOpen>
        <p className="text-sm text-fg whitespace-pre-wrap leading-snug">
          {content.problem || '—'}
        </p>
      </CollapsibleSection>

      <CollapsibleSection title="Users">
        <p className="text-sm text-fg whitespace-pre-wrap leading-snug">
          {content.users || '—'}
        </p>
      </CollapsibleSection>

      {Array.isArray(content.goals) && content.goals.length > 0 && (
        <CollapsibleSection title="Goals">
          <BulletList items={content.goals} />
        </CollapsibleSection>
      )}

      {Array.isArray(content.non_goals) && content.non_goals.length > 0 && (
        <CollapsibleSection title="Non-goals">
          <BulletList items={content.non_goals} />
        </CollapsibleSection>
      )}

      {Array.isArray(content.requirements) && content.requirements.length > 0 && (
        <CollapsibleSection title={`Requirements (${content.requirements.length})`} defaultOpen>
          <ul className="space-y-2">
            {content.requirements.map((r: PrdRequirement) => (
              <li
                key={r.id}
                className="rounded-md border border-border/60 bg-surface-elevated/40 px-3 py-2"
              >
                <div className="flex items-baseline gap-2">
                  <span className="font-mono text-[10px] tabular-nums uppercase tracking-[0.18em] text-accent">
                    {r.id}
                  </span>
                  <span className="text-sm text-fg leading-snug">
                    {r.requirement}
                  </span>
                </div>
                <CitationChipsRow
                  citations={r.source_citations}
                  onCitationSeek={onCitationSeek}
                />
              </li>
            ))}
          </ul>
        </CollapsibleSection>
      )}

      {Array.isArray(content.milestones) && content.milestones.length > 0 && (
        <CollapsibleSection title="Milestones">
          <ul className="space-y-1.5">
            {content.milestones.map((m, i) => (
              <li key={i} className="text-sm text-fg">
                <span className="font-medium">{m.name}</span>
                {m.description && (
                  <span className="text-fg-muted"> — {m.description}</span>
                )}
              </li>
            ))}
          </ul>
        </CollapsibleSection>
      )}

      {Array.isArray(content.open_questions) && content.open_questions.length > 0 && (
        <CollapsibleSection title="Open questions">
          <BulletList items={content.open_questions} />
        </CollapsibleSection>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Action item.
// ---------------------------------------------------------------------------
function ActionItemBody({
  content,
  onCitationSeek,
}: {
  content: ActionItemContent;
  onCitationSeek: (ms: number) => void;
}) {
  return (
    <div className="space-y-2.5">
      <p className="text-sm text-fg leading-snug">{content.text}</p>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {content.owner_suggestion && (
          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-elevated/60 px-2 py-0.5 text-fg">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle">
              Owner
            </span>
            <span>{content.owner_suggestion}</span>
          </span>
        )}
        {content.priority_hint && <PriorityPill priority={content.priority_hint} />}
        {content.due_hint && (
          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-elevated/60 px-2 py-0.5 text-fg">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle">
              Due
            </span>
            <span className="font-mono tabular-nums">{content.due_hint}</span>
          </span>
        )}
      </div>

      {content.origin_quote && (
        <blockquote className="border-l-2 border-accent/60 bg-surface-elevated/40 px-3 py-2 text-sm italic text-fg">
          &ldquo;{content.origin_quote}&rdquo;
        </blockquote>
      )}

      <CitationChipsRow
        citations={content.source_citations}
        onCitationSeek={onCitationSeek}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Open question.
// ---------------------------------------------------------------------------
function OpenQuestionBody({
  content,
  onCitationSeek,
}: {
  content: OpenQuestionContent;
  onCitationSeek: (ms: number) => void;
}) {
  return (
    <div className="space-y-2.5">
      <h3 className="text-base font-semibold text-fg leading-snug">
        {content.question}
      </h3>
      {content.context && (
        <p className="text-sm text-fg leading-snug">{content.context}</p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {content.blocking && (
          <span className="inline-flex items-center rounded-md border border-danger/40 bg-danger/10 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.18em] text-danger">
            Blocking
          </span>
        )}
        {content.asked_by && (
          <span className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-elevated/60 px-2 py-0.5 text-fg">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle">
              Asked by
            </span>
            <span>{content.asked_by}</span>
          </span>
        )}
      </div>
      <CitationChipsRow
        citations={content.source_citations}
        onCitationSeek={onCitationSeek}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared sub-components.
// ---------------------------------------------------------------------------

function ArtifactFooter({
  artifactId,
  status,
  onApprove,
  onReject,
}: {
  artifactId: string;
  status: ArtifactReviewStatus;
  onApprove: (id: string) => Promise<boolean>;
  onReject: (id: string, reason?: string) => Promise<boolean>;
}) {
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);

  const handleApprove = useCallback(async () => {
    setBusy('approve');
    try {
      await onApprove(artifactId);
    } finally {
      setBusy(null);
    }
  }, [artifactId, onApprove]);

  const handleRejectSubmit = useCallback(async () => {
    setBusy('reject');
    try {
      const trimmed = reason.trim();
      const ok = await onReject(artifactId, trimmed.length > 0 ? trimmed : undefined);
      if (ok) {
        setRejectOpen(false);
        setReason('');
      }
    } finally {
      setBusy(null);
    }
  }, [artifactId, onReject, reason]);

  // Once an artifact is resolved we leave the buttons in place but
  // visually demoted; users can see *who* (well, *whether*) acted on it
  // without losing the row's mental anchor. "Resolved" here means the
  // artifact has moved past the reviewable states (proposed /
  // awaiting_approval) into any terminal-ish state.
  const resolved = !REVIEWABLE_ARTIFACT_STATUSES.has(status);

  return (
    <div className="pt-2 border-t border-border/60 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleApprove}
            disabled={resolved || busy !== null}
            className="inline-flex items-center gap-1.5 rounded-md border border-success/40 bg-success/10 px-3 py-1.5 text-xs font-medium text-success hover:bg-success/20 hover:border-success/60 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <CheckIcon />
            <span>{busy === 'approve' ? 'Approving…' : 'Approve'}</span>
          </button>
          <button
            type="button"
            onClick={() => setRejectOpen((v) => !v)}
            disabled={resolved || busy !== null}
            className="inline-flex items-center gap-1.5 rounded-md border border-danger/40 bg-danger/10 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/20 hover:border-danger/60 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <RejectIcon />
            <span>Reject</span>
          </button>
        </div>
        {/* Edit — visible but inert per task spec (Phase 2a-3 owns the
            actual editor). Tooltip carries the rationale so the disabled
            state isn't mistaken for a bug. */}
        <button
          type="button"
          disabled
          title="Coming soon"
          aria-label="Edit (coming soon)"
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-elevated/40 px-3 py-1.5 text-xs font-medium text-fg-subtle cursor-not-allowed"
        >
          <EditIcon />
          <span>Edit</span>
        </button>
      </div>

      {rejectOpen && !resolved && (
        <div className="rounded-md border border-danger/30 bg-danger/5 p-2.5 space-y-2">
          <label
            htmlFor={`reject-reason-${artifactId}`}
            className="block font-mono text-[10px] uppercase tracking-[0.18em] text-fg-muted"
          >
            Reason (optional)
          </label>
          <textarea
            id={`reject-reason-${artifactId}`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            className="w-full rounded-md border border-border bg-surface/60 px-2 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:border-accent/60"
            placeholder="Why is this artifact wrong?"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setRejectOpen(false);
                setReason('');
              }}
              disabled={busy !== null}
              className="text-xs text-fg-muted hover:text-fg disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleRejectSubmit}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-danger/50 bg-danger/15 px-3 py-1 text-xs font-medium text-danger hover:bg-danger/25 disabled:opacity-50"
            >
              {busy === 'reject' ? 'Rejecting…' : 'Confirm reject'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function CitationChipsRow({
  citations,
  onCitationSeek,
}: {
  citations: ArtifactCitation[] | undefined;
  onCitationSeek: (ms: number) => void;
}) {
  if (!Array.isArray(citations) || citations.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {citations.map((c, i) => (
        <CitationChip key={i} citation={c} onCitationSeek={onCitationSeek} />
      ))}
    </div>
  );
}

function CitationChip({
  citation,
  onCitationSeek,
}: {
  citation: ArtifactCitation;
  onCitationSeek: (ms: number) => void;
}) {
  // A citation is either a transcript-segment id (string) — in which case
  // we don't have a millisecond offset to seek to (the panel could resolve
  // the segment by id, but the v1 contract treats string ids as opaque
  // for now) — OR a [start_ms, end_ms] tuple we can seek directly.
  const seekMs = useMemo<number | null>(() => {
    if (Array.isArray(citation) && typeof citation[0] === 'number') {
      return citation[0];
    }
    return null;
  }, [citation]);

  const label = useMemo<string>(() => {
    if (Array.isArray(citation) && typeof citation[0] === 'number') {
      return formatClockShort(citation[0]);
    }
    if (typeof citation === 'string') {
      // Render segment ids in a tight font-mono badge so they're visually
      // distinct from timestamp citations without competing with them.
      return citation.length > 12 ? `${citation.slice(0, 12)}…` : citation;
    }
    return '?';
  }, [citation]);

  const disabled = seekMs === null;
  const title = disabled
    ? 'Segment-id citation (no direct timestamp)'
    : `Jump to ${label}`;

  return (
    <button
      type="button"
      onClick={() => {
        if (seekMs !== null) onCitationSeek(seekMs);
      }}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={[
        'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] tabular-nums transition-colors',
        disabled
          ? 'border-border bg-surface-elevated/40 text-fg-subtle cursor-not-allowed'
          : 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 hover:border-accent/60',
      ].join(' ')}
    >
      <CitationIcon />
      <span>{label}</span>
    </button>
  );
}

function CollapsibleSection({
  title,
  defaultOpen,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  return (
    <div className="rounded-md border border-border/60">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-surface-elevated/40 transition-colors"
      >
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-muted">
          {title}
        </span>
        <ChevronIcon open={open} />
      </button>
      {open && <div className="px-3 pb-3 pt-1">{children}</div>}
    </div>
  );
}

function BulletList({ items }: { items: string[] }) {
  return (
    <ul className="space-y-1 text-sm text-fg">
      {items.map((it, i) => (
        <li key={i} className="flex gap-2">
          <span aria-hidden="true" className="text-accent mt-1.5">·</span>
          <span className="leading-snug">{it}</span>
        </li>
      ))}
    </ul>
  );
}

function StatsRow({
  items,
}: {
  items: Array<{ label: string; value: number }>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
      {items.map((it, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          <span className="font-mono tabular-nums text-fg">{it.value}</span>
          <span className="text-fg-muted">{it.label}</span>
          {i < items.length - 1 && (
            <span aria-hidden="true" className="ml-2 text-fg-subtle">
              ·
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

function ReviewStatusPill({ status }: { status: ArtifactReviewStatus }) {
  const map: Record<
    ArtifactReviewStatus,
    { label: string; cls: string }
  > = {
    proposed: {
      label: 'Proposed',
      cls: 'border-border-strong bg-surface-hover/50 text-fg-muted',
    },
    awaiting_approval: {
      label: 'Awaiting approval',
      cls: 'border-accent/40 bg-accent/10 text-accent',
    },
    approved: {
      label: 'Approved',
      cls: 'border-success/40 bg-success/10 text-success',
    },
    rejected: {
      label: 'Rejected',
      cls: 'border-danger/40 bg-danger/10 text-danger',
    },
    applied: {
      label: 'Applied',
      cls: 'border-success/40 bg-success/10 text-success',
    },
    failed: {
      label: 'Failed',
      cls: 'border-danger/40 bg-danger/10 text-danger',
    },
    failed_to_apply: {
      label: 'Apply failed',
      cls: 'border-warning/40 bg-warning/10 text-warning',
    },
  };
  // Defensive fallback: the backend can return statuses outside the union
  // (e.g. snapshot-and-park stages like 'proposed', 'applied', or a stale
  // value from an older run). Render the raw status with the neutral muted
  // pill so the artifact card still mounts.
  const { label, cls } = map[status] ?? {
    label: typeof status === 'string' && status.length > 0 ? status : 'Unknown',
    cls: 'border-border-strong bg-surface-hover/50 text-fg-muted',
  };
  return (
    <span
      className={[
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase tracking-[0.18em]',
        cls,
      ].join(' ')}
    >
      {label}
    </span>
  );
}

function PriorityPill({ priority }: { priority: 'low' | 'medium' | 'high' }) {
  const cls =
    priority === 'high'
      ? 'border-danger/40 bg-danger/10 text-danger'
      : priority === 'medium'
        ? 'border-accent/40 bg-accent/10 text-accent'
        : 'border-border-strong bg-surface-hover/40 text-fg-muted';
  return (
    <span
      className={[
        'inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.18em]',
        cls,
      ].join(' ')}
    >
      {priority}
    </span>
  );
}

function ConfidencePill({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(1, value));
  const pct = Math.round(clamped * 100);
  const tone =
    clamped >= 0.75
      ? 'border-success/40 bg-success/10 text-success'
      : clamped >= 0.5
        ? 'border-accent/40 bg-accent/10 text-accent'
        : 'border-border-strong bg-surface-hover/40 text-fg-muted';
  return (
    <span
      className={[
        'shrink-0 inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.18em]',
        tone,
      ].join(' ')}
      title={`Model confidence: ${pct}%`}
    >
      <span>Confidence</span>
      <span className="tabular-nums">{pct}%</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Helpers + glyphs.
// ---------------------------------------------------------------------------

function kindLabel(kind: ArtifactKind): string {
  switch (kind) {
    case 'meeting_summary':
      return 'Meeting summary';
    case 'prd_draft':
      return 'PRD draft';
    case 'action_item':
      return 'Action item';
    case 'open_question':
      return 'Open question';
  }
}

function formatClockShort(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

// Type-specific outline icons — keep the deck looking studio-rack-ish
// rather than a mix of vendor glyphs.
function ArtifactKindIcon({ kind }: { kind: ArtifactKind }) {
  switch (kind) {
    case 'meeting_summary':
      return <SummaryIcon />;
    case 'prd_draft':
      return <PrdIcon />;
    case 'action_item':
      return <ActionItemIcon />;
    case 'open_question':
      return <QuestionIcon />;
  }
}

function SummaryIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="text-fg-muted"
    >
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h10" />
    </svg>
  );
}

function PrdIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="text-fg-muted"
    >
      <path d="M6 3h9l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function ActionItemIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="text-fg-muted"
    >
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  );
}

function QuestionIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="text-fg-muted"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7" />
      <path d="M12 17h.01" />
    </svg>
  );
}

function CitationIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="9"
      height="9"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l3 2" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={[
        'text-fg-muted transition-transform duration-150',
        open ? 'rotate-180' : '',
      ].join(' ')}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="11"
      height="11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5 10 17.5 19.5 7" />
    </svg>
  );
}

function RejectIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="11"
      height="11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="11"
      height="11"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14.5 5.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 10.5-10.5Z" />
    </svg>
  );
}

// Re-export the player handle type so panels that own a ref can plug it in
// without importing from a deeper module. Kept here intentionally so the
// public surface of this file describes the full citation-seek contract.
export type { RecordingPlayerHandle };
