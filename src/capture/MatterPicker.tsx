import { useEffect, useMemo, useRef, useState } from 'react';
import { useMatters, type Matter } from './useMatters';

export interface SelectedMatter {
  /** UUID — what the @meet recordings API expects on `matter_id`. */
  id: string;
  /** Friendly id like `MATT-12345`, used for display only. */
  matter_id: string;
  name: string;
}

export interface MatterPickerProps {
  selected: SelectedMatter | null;
  onChange: (matter: SelectedMatter | null) => void;
}

const SEARCH_DEBOUNCE_MS = 250;

/**
 * Existing-matter dropdown with debounced typeahead, plus an inline
 * "+ New matter" form. The component intentionally has no opinion on the
 * outer modal: it just emits the chosen matter (UUID + friendly id + name)
 * via `onChange`. Errors from the underlying `apiFetch` calls render inline
 * rather than crashing the parent.
 */
export default function MatterPicker({ selected, onChange }: MatterPickerProps) {
  const { matters, loading, error: listError, search, create } = useMatters();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Matter[]>([]);
  const [searching, setSearching] = useState(false);

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newClient, setNewClient] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Debounced typeahead. The hook itself decides whether to call /search or
  // filter the cached list; we just throttle the trigger.
  const debounceRef = useRef<number | null>(null);
  useEffect(() => {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    debounceRef.current = window.setTimeout(() => {
      let cancelled = false;
      setSearching(true);
      void search(query)
        .then((rows) => {
          if (!cancelled) setResults(rows);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
      return () => {
        cancelled = true;
      };
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [query, search]);

  // When the cached list resolves and the user hasn't typed yet, seed results.
  useEffect(() => {
    if (!query) setResults(matters);
  }, [matters, query]);

  const visibleResults = useMemo(() => results.slice(0, 50), [results]);

  const handleSelect = (m: Matter) => {
    onChange({ id: m.id, matter_id: m.matter_id, name: m.name });
  };

  const handleClear = () => {
    onChange(null);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await create({
        name: trimmed,
        client_name: newClient.trim() || null,
      });
      onChange({
        id: created.id,
        matter_id: created.matter_id,
        name: created.name,
      });
      setCreatorOpen(false);
      setNewName('');
      setNewClient('');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create matter');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="rounded-lg border border-border-strong bg-surface/40 p-3 space-y-3">
      <div>
        <label
          htmlFor="matter-picker-search"
          className="block text-xs font-medium uppercase tracking-wider text-fg-muted"
        >
          Matter
        </label>
        <input
          id="matter-picker-search"
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search matters by name, client, or MATT-id…"
          className="mt-1 w-full rounded-md border border-border-strong bg-surface-hover px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
        />
      </div>

      {selected && (
        <div className="flex items-start justify-between gap-3 rounded-md border border-accent/40 bg-accent/10 px-3 py-2">
          <div className="min-w-0">
            <div className="text-sm font-medium text-fg truncate">{selected.name}</div>
            <div className="font-mono text-xs text-fg-muted truncate">{selected.matter_id}</div>
          </div>
          <button
            type="button"
            onClick={handleClear}
            className="shrink-0 text-xs text-fg-muted hover:text-fg"
          >
            Change
          </button>
        </div>
      )}

      {!selected && (
        <div className="max-h-48 overflow-y-auto rounded-md border border-border-strong bg-surface-elevated">
          {(loading || searching) && (
            <div className="px-3 py-2 text-xs text-fg-muted">Loading matters…</div>
          )}
          {!loading && !searching && visibleResults.length === 0 && (
            <div className="px-3 py-2 text-xs text-fg-muted">
              No matters found. Try a different query or create a new one below.
            </div>
          )}
          <ul>
            {visibleResults.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => handleSelect(m)}
                  className="w-full text-left px-3 py-2 hover:bg-surface-hover border-b border-border last:border-b-0"
                >
                  <div className="text-sm text-fg truncate">{m.name}</div>
                  <div className="text-xs text-fg-muted truncate">
                    <span className="font-mono">{m.matter_id}</span>
                    {m.client_name ? <span> · {m.client_name}</span> : null}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {listError && (
        <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
          {listError}
        </div>
      )}

      {!creatorOpen ? (
        <button
          type="button"
          onClick={() => setCreatorOpen(true)}
          className="text-xs font-medium text-accent hover:text-accent-hover"
        >
          + New matter
        </button>
      ) : (
        <form onSubmit={handleCreate} className="space-y-2 rounded-md border border-border-strong bg-surface-elevated/60 p-3">
          <div>
            <label htmlFor="new-matter-name" className="block text-xs font-medium text-fg-muted">
              Matter name <span className="text-rec">*</span>
            </label>
            <input
              id="new-matter-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
              autoFocus
              placeholder="e.g. Acme v. Doe"
              className="mt-1 w-full rounded-md border border-border-strong bg-surface-hover px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>
          <div>
            <label htmlFor="new-matter-client" className="block text-xs font-medium text-fg-muted">
              Client (optional)
            </label>
            <input
              id="new-matter-client"
              type="text"
              value={newClient}
              onChange={(e) => setNewClient(e.target.value)}
              placeholder="e.g. Acme Corp"
              className="mt-1 w-full rounded-md border border-border-strong bg-surface-hover px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </div>
          {createError && (
            <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {createError}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setCreatorOpen(false);
                setCreateError(null);
              }}
              className="rounded-md px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-hover"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-hover"
            >
              {creating ? 'Creating…' : 'Create matter'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
