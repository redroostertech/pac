import { useEffect, useMemo, useRef, useState } from 'react';
import type { TranscriptSegment } from './useRecording';
import type { FinalSegment, RealtimeSttStatus } from './useRealtimeStt';

export type LiveTranscriptionMode = 'live' | 'static';

export interface LiveTranscriptionTabProps {
  mode: LiveTranscriptionMode;
  /** Live mode props */
  status?: RealtimeSttStatus;
  partial?: string;
  liveSegments?: FinalSegment[];
  liveError?: string | null;
  highLatency?: boolean;
  /** Live diagnostics — surfaced under the LISTENING badge (Task #25). */
  framesSent?: number;
  bytesSent?: number;
  lastRmsLevel?: number | null;
  lastPartialAt?: number | null;
  /** Static (past-recording) mode props */
  staticSegments?: TranscriptSegment[] | null;
  staticTranscript?: string | null;
  staticStatus?: string | null;
}

function statusLabel(status: RealtimeSttStatus | undefined): {
  label: string;
  tone: 'idle' | 'connect' | 'live' | 'error' | 'closed';
} {
  switch (status) {
    case 'connecting':
      return { label: 'Connecting…', tone: 'connect' };
    case 'ready':
      return { label: 'Listening…', tone: 'live' };
    case 'error':
      return { label: 'Error', tone: 'error' };
    case 'closed':
      return { label: 'Stopped', tone: 'closed' };
    case 'idle':
    default:
      return { label: 'Idle', tone: 'idle' };
  }
}

function StatusBadge({ status }: { status: RealtimeSttStatus | undefined }) {
  const { label, tone } = statusLabel(status);
  const cls =
    tone === 'live'
      ? 'border-success/40 bg-success/10 text-success'
      : tone === 'connect'
        ? 'border-accent/40 bg-accent/10 text-accent'
        : tone === 'error'
          ? 'border-danger/40 bg-danger/10 text-danger'
          : tone === 'closed'
            ? 'border-border-strong bg-surface-hover/40 text-fg-muted'
            : 'border-border bg-surface-elevated/40 text-fg-muted';
  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider',
        cls,
      ].join(' ')}
    >
      {tone === 'live' && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-success animate-pulse"
          aria-hidden="true"
        />
      )}
      {tone === 'connect' && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-accent-hover animate-pulse"
          aria-hidden="true"
        />
      )}
      {label}
    </span>
  );
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

function formatSecondsTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} kB`;
  const mb = kb / 1024;
  return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
}

function formatRmsShort(rms: number | null | undefined): string {
  if (rms === null || rms === undefined || !Number.isFinite(rms)) return '—';
  // RMS for normalised float audio sits in [0, 1]; show 4 decimals so even
  // quiet rooms (~0.001) read clearly.
  return rms.toFixed(4);
}

function formatAgo(epochMs: number | null | undefined, nowMs: number): string {
  if (!epochMs) return 'never';
  const delta = Math.max(0, nowMs - epochMs);
  if (delta < 1000) return 'just now';
  const seconds = Math.floor(delta / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

export default function LiveTranscriptionTab(props: LiveTranscriptionTabProps) {
  const {
    mode,
    status,
    partial,
    liveSegments,
    liveError,
    highLatency,
    framesSent,
    bytesSent,
    lastRmsLevel,
    lastPartialAt,
    staticSegments,
    staticTranscript,
    staticStatus,
  } = props;

  const scrollRef = useRef<HTMLDivElement>(null);

  // Relative-time ticker for the diagnostic line (drives "Xs ago" and the
  // 5s "no audio" gate). Only ticks while we're rendering the live panel.
  const isLive = mode === 'live';
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!isLive) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isLive]);

  // Track when the LISTENING ('ready') state first appeared so the no-audio
  // warning doesn't flash before the 5s grace window.
  const readyAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (status === 'ready') {
      if (readyAtRef.current === null) readyAtRef.current = Date.now();
    } else {
      readyAtRef.current = null;
    }
  }, [status]);

  // Sticky-scroll-to-bottom: if the user is near the bottom, keep them
  // pinned as new content arrives. If they've scrolled up to inspect, leave
  // them be.
  const stickToBottomRef = useRef(true);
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

  // After every render where new content might have arrived, conditionally
  // pin to bottom.
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  });

  const liveContent = useMemo(() => {
    const segs = liveSegments ?? [];
    if (segs.length === 0 && !partial) {
      if (status === 'ready') {
        return (
          <p className="text-sm text-fg-muted italic">
            Listening for the first words…
          </p>
        );
      }
      if (status === 'connecting') {
        return <p className="text-sm text-fg-muted italic">Connecting to transcription…</p>;
      }
      if (status === 'error') {
        return (
          <p className="text-sm text-danger">
            {liveError ?? 'Realtime transcription unavailable.'}
          </p>
        );
      }
      return <p className="text-sm text-fg-muted italic">Waiting for audio…</p>;
    }
    return (
      <div className="space-y-2">
        {segs.map((seg, idx) => (
          <div
            key={`${seg.startMs}-${idx}`}
            className="flex gap-3 rounded-md border border-border/60 bg-surface/30 px-3 py-2"
          >
            <span className="font-mono text-[10px] text-fg-subtle shrink-0 w-12 tabular-nums pt-0.5">
              {formatMs(seg.startMs)}
            </span>
            <p className="text-sm text-fg whitespace-pre-wrap leading-relaxed">
              {seg.text}
            </p>
          </div>
        ))}
        {partial && (
          <div className="flex gap-3 rounded-md border border-accent/30 bg-accent/5 px-3 py-2">
            <span className="font-mono text-[10px] text-accent shrink-0 w-12 tabular-nums pt-0.5">
              live
            </span>
            <p className="text-sm text-fg italic whitespace-pre-wrap leading-relaxed">
              {partial}
              <span className="ml-1 inline-block h-3 w-px align-middle bg-accent animate-pulse" />
            </p>
          </div>
        )}
      </div>
    );
  }, [liveSegments, partial, status, liveError]);

  const staticContent = useMemo(() => {
    if (staticStatus && staticStatus !== 'ready' && staticStatus !== 'failed') {
      return (
        <p className="text-sm text-fg-muted italic">
          Transcript will appear here once processing finishes.
        </p>
      );
    }
    const hasSegments = Array.isArray(staticSegments) && staticSegments.length > 0;
    if (!hasSegments && !staticTranscript) {
      return <p className="text-sm text-fg-muted">No transcript available.</p>;
    }
    if (hasSegments) {
      return (
        <div className="space-y-2">
          {staticSegments!.map((seg, idx) => (
            <div
              key={`${seg.start}-${idx}`}
              className="flex gap-3 rounded-md border border-border/60 bg-surface/30 px-3 py-2"
            >
              <span className="font-mono text-[10px] text-fg-subtle shrink-0 w-12 tabular-nums pt-0.5">
                {formatSecondsTimestamp(seg.start)}
              </span>
              <div className="min-w-0 flex-1">
                {seg.speaker && (
                  <div className="text-[10px] font-medium text-fg-muted uppercase tracking-wider mb-0.5">
                    {seg.speaker}
                  </div>
                )}
                <p className="text-sm text-fg whitespace-pre-wrap leading-relaxed">
                  {seg.text}
                </p>
              </div>
            </div>
          ))}
        </div>
      );
    }
    return (
      <p className="text-sm text-fg whitespace-pre-wrap leading-relaxed">
        {staticTranscript}
      </p>
    );
  }, [staticSegments, staticTranscript, staticStatus]);

  // Diagnostic line under the LISTENING badge (Task #25). Helps us see
  // whether audio is actually flowing when the panel stalls.
  const framesSentValue = framesSent ?? 0;
  const bytesSentValue = bytesSent ?? 0;
  const showDiagnostics = isLive && status === 'ready';
  // Fire the "no audio reaching server" hint only after a 5s grace window
  // from when the gateway first reported ready. Suppresses a flash during
  // the brief window between hello/ready and the first frame send.
  const noAudioWarning =
    showDiagnostics &&
    framesSentValue === 0 &&
    readyAtRef.current !== null &&
    nowMs - readyAtRef.current >= 5000;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-start justify-between gap-2 px-4 py-2 border-b border-border/60 shrink-0">
        <h3 className="text-xs font-semibold text-fg uppercase tracking-wider pt-0.5">
          Transcription
        </h3>
        {isLive ? (
          <div className="flex flex-col items-end gap-0.5 min-w-0">
            <div className="flex items-center gap-2">
              {highLatency && (
                <span className="text-[10px] uppercase tracking-wider text-warning">
                  High latency
                </span>
              )}
              <StatusBadge status={status} />
            </div>
            {showDiagnostics && (
              <div
                className="font-mono text-[10px] text-fg-subtle mt-1 tabular-nums"
                aria-label="Live transcription diagnostics"
              >
                frames {framesSentValue} · {formatBytesShort(bytesSentValue)} · RMS{' '}
                {formatRmsShort(lastRmsLevel)} · last partial{' '}
                {formatAgo(lastPartialAt ?? null, nowMs)}
              </div>
            )}
            {noAudioWarning && (
              <div className="text-[10px] text-warning mt-0.5 max-w-[260px] text-right">
                No audio reaching server — check mic permissions and source picker selection.
              </div>
            )}
          </div>
        ) : (
          <span className="text-[10px] uppercase tracking-wider text-fg-muted">
            Final
          </span>
        )}
      </div>
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        {isLive ? liveContent : staticContent}
      </div>
      {isLive && liveError && status !== 'error' && (
        <div className="shrink-0 border-t border-border/60 px-4 py-2 text-xs text-warning">
          {liveError}
        </div>
      )}
    </div>
  );
}
