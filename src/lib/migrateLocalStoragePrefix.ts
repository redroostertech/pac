/**
 * One-shot localStorage prefix migration shim.
 *
 * The app was renamed from `lana-companion` to PAC (Task #49). The old release
 * persisted user preferences (theme, right-panel tab, per-recording active
 * thread, player rate/captions) under two related prefixes:
 *
 *   - `lana-companion:`   (colon-separated keys)
 *   - `lana-companion.`   (dot-separated keys)
 *
 * On first PAC launch we copy every key matching either old prefix into the
 * corresponding `pac:` / `pac.` key, then delete the old key. A sentinel key
 * (`pac:_prefix_migrated_v1`) guards re-runs — once written, the migration
 * is a no-op.
 *
 * Hard requirements:
 *   - Must run BEFORE any provider mounts (Theme/Auth/Recorder read storage
 *     on init).
 *   - Must be idempotent — multiple invocations within a session must not
 *     lose or duplicate data.
 *   - Must NOT throw — storage access can fail (sandboxed Electron windows,
 *     quota errors). On failure we log to console and continue so the app
 *     still boots; the user just sees default preferences.
 *   - Must NOT overwrite a value that already exists at the new key (the
 *     new write wins; the old key is removed).
 */

const SENTINEL_KEY = 'pac:_prefix_migrated_v1';

const PREFIX_MAPPINGS: ReadonlyArray<readonly [string, string]> = [
  ['lana-companion:', 'pac:'],
  ['lana-companion.', 'pac.'],
];

function safeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Migrate every key in localStorage matching one of the old prefixes to the
 * corresponding new prefix. Guarded by a sentinel so it only runs once per
 * device. Safe to call multiple times — subsequent calls return immediately.
 */
export function migrateLocalStoragePrefixes(): void {
  const storage = safeStorage();
  if (!storage) return;

  // Sentinel check first — cheap exit on every subsequent boot.
  try {
    if (storage.getItem(SENTINEL_KEY) !== null) return;
  } catch {
    // If we can't even read the sentinel, we can't safely migrate.
    return;
  }

  for (const [oldPrefix, newPrefix] of PREFIX_MAPPINGS) {
    migrateOnePrefix(storage, oldPrefix, newPrefix);
  }

  // Mark done. If this throws (quota, sandboxed write), the next boot will
  // re-run the migration — that's still safe because individual key copies
  // are idempotent (we skip when the new key is already populated).
  try {
    storage.setItem(SENTINEL_KEY, new Date().toISOString());
  } catch {
    // best-effort
  }
}

function migrateOnePrefix(storage: Storage, oldPrefix: string, newPrefix: string): void {
  // Snapshot the matching keys first so deletes inside the loop don't shift
  // the iteration order in some browsers.
  const matching: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && key.startsWith(oldPrefix)) {
      matching.push(key);
    }
  }

  for (const oldKey of matching) {
    const newKey = newPrefix + oldKey.slice(oldPrefix.length);
    let value: string | null = null;
    try {
      value = storage.getItem(oldKey);
    } catch {
      continue;
    }
    if (value === null) continue;

    // Don't clobber a newer write at the destination — preserve the new value.
    let existing: string | null = null;
    try {
      existing = storage.getItem(newKey);
    } catch {
      existing = null;
    }
    if (existing === null) {
      try {
        storage.setItem(newKey, value);
      } catch {
        // If we can't write, leave the old key in place so a future run can retry.
        continue;
      }
    }

    try {
      storage.removeItem(oldKey);
    } catch {
      // best-effort
    }
  }
}

export const __PAC_PREFIX_MIGRATION_SENTINEL_KEY = SENTINEL_KEY;
