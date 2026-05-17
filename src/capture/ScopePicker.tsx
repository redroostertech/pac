import MatterPicker, { type SelectedMatter } from './MatterPicker';

/**
 * Visibility scope for a recording. Matches the @meet recordings API contract
 * (see @meet/migrations/20260516_meet_recordings_matter_scope.sql).
 */
export type RecordingVisibility = 'private' | 'organization' | 'matter';

export interface RecordingScope {
  visibility: RecordingVisibility;
  /**
   * UUID `client_matters.id`. REQUIRED when `visibility === 'matter'`,
   * MUST be null otherwise (the backend enforces this with a 400).
   */
  matter_id: string | null;
  /** Friendly id (e.g. MATT-12345) — UI display only, not sent to the API. */
  matter_friendly_id?: string | null;
  /** Display name for the chosen matter — UI display only. */
  matter_name?: string | null;
}

export const DEFAULT_SCOPE: RecordingScope = {
  visibility: 'private',
  matter_id: null,
  matter_friendly_id: null,
  matter_name: null,
};

/**
 * `true` when the scope is a valid payload to send to POST /api/v1/recordings.
 * Matter visibility requires a matter UUID; the other two require it to be null.
 */
export function isScopeReady(scope: RecordingScope): boolean {
  if (scope.visibility === 'matter') return Boolean(scope.matter_id);
  return scope.matter_id === null;
}

const OPTIONS: { value: RecordingVisibility; label: string; description: string }[] = [
  {
    value: 'private',
    label: 'Private',
    description: 'Only you can see this recording and its transcript.',
  },
  {
    value: 'organization',
    label: 'Organization',
    description: 'All members of your organization can see this recording.',
  },
  {
    value: 'matter',
    label: 'Matter',
    description: 'Scoped to a specific matter; everyone with access to the matter can see it.',
  },
];

export interface ScopePickerProps {
  scope: RecordingScope;
  onChange: (scope: RecordingScope) => void;
}

/**
 * Radio-style scope chooser. When `'matter'` is selected, renders the
 * `<MatterPicker>` below for picking or creating the target matter.
 *
 * Default visibility is `'private'`; we never auto-select `'matter'` even if a
 * matter has been chosen previously.
 */
export default function ScopePicker({ scope, onChange }: ScopePickerProps) {
  const handleVisibilityChange = (visibility: RecordingVisibility) => {
    if (visibility === 'matter') {
      // Keep any previously selected matter so re-opening the modal doesn't
      // wipe the user's choice.
      onChange({ ...scope, visibility });
    } else {
      // Clearing matter_id is required for the backend to accept the payload.
      onChange({
        visibility,
        matter_id: null,
        matter_friendly_id: null,
        matter_name: null,
      });
    }
  };

  const handleMatterChange = (matter: SelectedMatter | null) => {
    if (!matter) {
      onChange({
        ...scope,
        matter_id: null,
        matter_friendly_id: null,
        matter_name: null,
      });
      return;
    }
    onChange({
      visibility: 'matter',
      matter_id: matter.id,
      matter_friendly_id: matter.matter_id,
      matter_name: matter.name,
    });
  };

  const selectedMatter: SelectedMatter | null =
    scope.matter_id && scope.matter_friendly_id && scope.matter_name
      ? {
          id: scope.matter_id,
          matter_id: scope.matter_friendly_id,
          name: scope.matter_name,
        }
      : null;

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-fg">Who should see this recording?</h3>
        <p className="mt-1 text-xs text-fg-muted">
          Choose a scope before recording starts. You cannot change this later.
        </p>
      </div>
      <div role="radiogroup" aria-label="Recording visibility" className="space-y-2">
        {OPTIONS.map((opt) => {
          const checked = scope.visibility === opt.value;
          return (
            <label
              key={opt.value}
              className={[
                'flex items-start gap-3 rounded-lg border px-3 py-2 cursor-pointer transition-colors',
                checked
                  ? 'border-accent bg-accent/10'
                  : 'border-border-strong bg-surface/40 hover:border-border-strong',
              ].join(' ')}
            >
              <input
                type="radio"
                name="recording-visibility"
                value={opt.value}
                checked={checked}
                onChange={() => handleVisibilityChange(opt.value)}
                className="mt-0.5 h-4 w-4 border-border-strong bg-surface text-accent focus:ring-accent"
              />
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg">{opt.label}</div>
                <div className="text-xs text-fg-muted leading-relaxed">{opt.description}</div>
              </div>
            </label>
          );
        })}
      </div>

      {scope.visibility === 'matter' && (
        <MatterPicker selected={selectedMatter} onChange={handleMatterChange} />
      )}
    </div>
  );
}
