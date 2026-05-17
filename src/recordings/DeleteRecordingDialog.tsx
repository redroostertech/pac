import { useEffect, useRef } from 'react';

export interface DeleteRecordingDialogProps {
  /** Whether the modal is rendered. */
  open: boolean;
  /** Cancel / outside-click / Escape handler. Caller usually closes the dialog. */
  onCancel: () => void;
  /** Called when the user confirms. The caller dispatches the actual delete. */
  onConfirm: () => void;
  /** True while a delete is in flight; disables both buttons + closing. */
  deleting?: boolean;
  /** Inline error from the most recent failed delete. Rendered above the buttons. */
  error?: string | null;
  /**
   * Optional human label for the recording being deleted (e.g. "Recording
   * 9c8a4…", a custom title from metadata, etc.). Surfaced in the modal so
   * the user can confirm they're targeting the right row when triggered
   * from a list with many similar items.
   */
  recordingLabel?: string | null;
}

/**
 * Confirmation modal for the hard-delete recording action.
 *
 * Visual style matches the Recordings/AppShell Tailwind palette (`ink-*` +
 * `accent-*` + `red-*` tokens defined in tailwind.config.js). No animation
 * library; we rely on plain Tailwind classes so the whole flow is one
 * file with no new deps (per Task #24 hard constraint).
 *
 * Accessibility:
 *   - role="dialog" + aria-modal=true
 *   - aria-labelledby / aria-describedby pointing at the heading + body
 *   - Escape closes (when not deleting)
 *   - Initial focus moves to the Cancel button so a stray Enter doesn't
 *     fire the destructive action.
 */
export default function DeleteRecordingDialog({
  open,
  onCancel,
  onConfirm,
  deleting = false,
  error = null,
  recordingLabel = null,
}: DeleteRecordingDialogProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  // Move focus to Cancel on open (defensive against accidental Enter).
  useEffect(() => {
    if (open && cancelRef.current) {
      // Defer to next tick so the element is in the DOM and focusable.
      const id = window.setTimeout(() => {
        cancelRef.current?.focus();
      }, 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [open]);

  // Escape closes the dialog when no delete is in flight.
  useEffect(() => {
    if (!open) return undefined;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleting) {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, deleting, onCancel]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-recording-title"
      aria-describedby="delete-recording-desc"
      className="fixed inset-0 z-50 flex items-center justify-center px-4"
    >
      {/* Backdrop — click-outside cancels (when not in flight). */}
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-black/60"
        onClick={() => {
          if (!deleting) onCancel();
        }}
        tabIndex={-1}
      />

      <div className="relative w-full max-w-md rounded-lg border border-border bg-surface-elevated shadow-xl">
        <div className="px-6 pt-5 pb-4 border-b border-border">
          <h2 id="delete-recording-title" className="text-lg font-semibold text-fg">
            Delete this recording?
          </h2>
          {recordingLabel && (
            <div className="mt-1 font-mono text-xs text-fg-muted truncate" title={recordingLabel}>
              {recordingLabel}
            </div>
          )}
        </div>

        <div className="px-6 py-5">
          <p id="delete-recording-desc" className="text-sm text-fg leading-relaxed">
            Transcript, chat history, and stored audio will be permanently removed. This can&apos;t
            be undone.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-4 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {error}
            </div>
          )}
        </div>

        <div className="px-6 pb-5 pt-1 flex items-center justify-end gap-3">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={deleting}
            className="rounded-md border border-border-strong bg-surface-hover px-4 py-2 text-sm font-medium text-fg hover:bg-surface-hover/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="rounded-md bg-danger hover:bg-danger/90 disabled:bg-danger/50 disabled:cursor-not-allowed px-4 py-2 text-sm font-medium text-white transition-colors"
          >
            {deleting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}
