import { useEffect, useState } from 'react';
import type { ConsentFlags } from './useRecorder';
import ScopePicker, {
  DEFAULT_SCOPE,
  isScopeReady,
  type RecordingScope,
} from './ScopePicker';

export interface ConsentModalConfirm {
  consent: ConsentFlags;
  scope: RecordingScope;
}

export interface ConsentModalProps {
  open: boolean;
  /**
   * Initial scope to seed the picker with. Lets the parent persist the
   * previously chosen scope across cancel/re-open cycles. Defaults to
   * `DEFAULT_SCOPE` ('private', no matter) when omitted.
   */
  initialScope?: RecordingScope;
  onCancel: () => void;
  onConfirm: (result: ConsentModalConfirm) => void;
}

const CAPTURE_ITEMS: { key: 'screen' | 'mic' | 'system_audio'; label: string; description: string }[] = [
  {
    key: 'screen',
    label: 'Screen',
    description: 'A window or your full display, including anything visible on it.',
  },
  {
    key: 'mic',
    label: 'Microphone',
    description: 'Your voice and ambient sound from the selected input device.',
  },
  {
    key: 'system_audio',
    label: 'System audio (other side of calls / meetings)',
    description: 'Audio coming out of your speakers — including remote participants on Zoom, Meet, Teams, etc.',
  },
];

/**
 * Tailwind-styled consent modal. Now hosts the recording-scope picker (Task #12)
 * above the existing consent checkboxes. Confirm is gated on:
 *   - a valid scope (private | organization, or matter + UUID)
 *   - both consent acknowledgements
 */
export default function ConsentModal({
  open,
  initialScope,
  onCancel,
  onConfirm,
}: ConsentModalProps) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [attendeesNotified, setAttendeesNotified] = useState(false);
  const [scope, setScope] = useState<RecordingScope>(initialScope ?? DEFAULT_SCOPE);

  // When the modal is (re-)opened, sync the scope to the parent's latest
  // initialScope so the previous selection is the default.
  useEffect(() => {
    if (open) {
      setScope(initialScope ?? DEFAULT_SCOPE);
    }
  }, [open, initialScope]);

  if (!open) return null;

  const scopeReady = isScopeReady(scope);
  const canConfirm = acknowledged && attendeesNotified && scopeReady;

  const handleConfirm = () => {
    if (!canConfirm) return;
    onConfirm({
      consent: {
        screen: true,
        mic: true,
        system_audio: true,
        attendees_notified: true,
      },
      scope,
    });
  };

  const handleCancel = () => {
    setAcknowledged(false);
    setAttendeesNotified(false);
    onCancel();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-surface/80 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-border-strong bg-surface-elevated shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="px-6 pt-6">
          <h2 id="consent-modal-title" className="text-lg font-semibold text-fg">
            Before we start recording
          </h2>
          <p className="mt-2 text-sm text-fg-muted">
            PAC will capture the following from this device. Review and confirm before continuing.
          </p>
        </div>

        <div className="mt-5 px-6">
          <ScopePicker scope={scope} onChange={setScope} />
        </div>

        <ul className="mt-5 px-6 space-y-3">
          {CAPTURE_ITEMS.map((item) => (
            <li
              key={item.key}
              className="rounded-lg border border-border bg-surface/40 px-4 py-3"
            >
              <div className="text-sm font-medium text-fg">{item.label}</div>
              <div className="text-xs text-fg-muted mt-1 leading-relaxed">{item.description}</div>
            </li>
          ))}
        </ul>

        <div className="mt-5 px-6 space-y-3">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border-strong bg-surface text-accent focus:ring-accent"
            />
            <span className="text-sm text-fg">
              I understand my screen, microphone, and system audio will be recorded.
            </span>
          </label>
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={attendeesNotified}
              onChange={(e) => setAttendeesNotified(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border-strong bg-surface text-accent focus:ring-accent"
            />
            <span className="text-sm text-fg">
              All meeting attendees have been notified that this session will be recorded.
            </span>
          </label>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2 border-t border-border px-6 py-4">
          <button
            type="button"
            onClick={handleCancel}
            className="rounded-md px-4 py-2 text-sm font-medium text-fg hover:bg-surface-hover transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!canConfirm}
            className="rounded-md bg-accent text-accent-fg hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed px-4 py-2 text-sm font-medium transition-colors"
          >
            Start recording
          </button>
        </div>
      </div>
    </div>
  );
}
