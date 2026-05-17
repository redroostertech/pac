/**
 * Tiny localStorage helpers for persisted player preferences. Kept in a
 * dedicated module so the round-trips (parse + range-check) live in one
 * place rather than being inlined into RecordingPlayer's render path.
 *
 * All access is wrapped in try/catch — Electron windows can be opened with
 * storage access disabled in some sandboxed contexts (Task #6 capture
 * sub-windows, future MCP renderers), and we'd rather silently fall back
 * to defaults than crash the deck.
 */

export const PLAYER_RATE_KEY = 'pac.player.rate';
export const PLAYER_CAPTIONS_KEY = 'pac.player.captions';

/**
 * The fixed list of playback speeds the UI offers. Centralised so the
 * keyboard step (`<` / `>`) and the dropdown render from the same source.
 * Order matters — index 2 is "1.0×" and is the natural default.
 */
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

export const DEFAULT_RATE: PlaybackRate = 1;
export const DEFAULT_CAPTIONS_ON = true;

function safeGet(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore — storage may be unavailable (sandbox, quota, etc.).
  }
}

export function loadPlaybackRate(): PlaybackRate {
  const raw = safeGet(PLAYER_RATE_KEY);
  if (!raw) return DEFAULT_RATE;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_RATE;
  // Snap to a known rate — guards against stale values from a future build
  // that offered a different ladder.
  const match = PLAYBACK_RATES.find((r) => r === parsed);
  return match ?? DEFAULT_RATE;
}

export function savePlaybackRate(rate: PlaybackRate): void {
  safeSet(PLAYER_RATE_KEY, String(rate));
}

export function loadCaptionsEnabled(): boolean {
  const raw = safeGet(PLAYER_CAPTIONS_KEY);
  if (raw === null) return DEFAULT_CAPTIONS_ON;
  return raw === '1' || raw === 'true';
}

export function saveCaptionsEnabled(enabled: boolean): void {
  safeSet(PLAYER_CAPTIONS_KEY, enabled ? '1' : '0');
}
