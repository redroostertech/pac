import { useCallback, useEffect, useRef, useState } from 'react';
import { getApiBaseUrl } from '../lib/api';

/**
 * Public API of {@link useRecordingMedia}.
 *
 * `src` is a Blob URL minted from the authenticated media response, or
 * `null` while loading / errored. Consumers feed it directly into a
 * `<video src=...>` (or `<audio>`).
 *
 * The hook owns the URL lifetime: it revokes the previous URL whenever
 * a new one is created, and revokes on unmount. Components MUST NOT
 * call `URL.revokeObjectURL` themselves on `src`.
 */
export interface UseRecordingMediaApi {
  src: string | null;
  loading: boolean;
  error: string | null;
  /** Re-fetch the media bytes (e.g., after a transient network failure). */
  retry: () => void;
}

/**
 * Resolve a bearer token through the Electron IPC bridge. Mirrors the
 * resolver in `src/lib/api.ts` — duplicated here because we bypass
 * `apiFetch` (which assumes a JSON response) for a binary download.
 */
async function resolveToken(): Promise<string | null> {
  if (typeof window === 'undefined' || !window.lana?.auth) return null;
  try {
    return await window.lana.auth.getToken();
  } catch {
    return null;
  }
}

/**
 * Fetch the binary media for a recording and expose it as a Blob URL the
 * `<video>` element can decode locally. Auth-aware: pulls the bearer from
 * Electron `safeStorage` per-request.
 *
 * Lifecycle:
 *   - When `id` becomes a string AND `enabled` is true → fetch and mint URL.
 *   - When `id` changes → revoke previous URL, fetch new one.
 *   - On unmount → revoke whatever URL is held.
 *   - When `enabled` flips back to false → revoke and clear `src`.
 *
 * Errors land in `error` as a human-readable string; the consumer can call
 * `retry()` to try again.
 *
 * Backend contract (Task #26): `GET /api/v1/recordings/:id/media` returns
 * `Content-Type: video/webm` (or audio/*) when the recording status is
 * `ready`. Other statuses yield 4xx — surface as `error`. Cross-org access
 * yields 404.
 */
export function useRecordingMedia(
  id: string | null | undefined,
  enabled: boolean,
): UseRecordingMediaApi {
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // Hold the most recently minted URL so we can revoke it precisely. We
  // mirror it in a ref so the unmount cleanup doesn't need to re-bind to
  // the latest state.
  const heldUrlRef = useRef<string | null>(null);

  const releaseHeldUrl = useCallback(() => {
    if (heldUrlRef.current) {
      try {
        URL.revokeObjectURL(heldUrlRef.current);
      } catch {
        // revokeObjectURL is fire-and-forget; ignore failures (already revoked, etc.)
      }
      heldUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    // No id or feature gated off → make sure we hold no URL and bail.
    if (!id || !enabled) {
      releaseHeldUrl();
      setSrc(null);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const base = await getApiBaseUrl();
        const token = await resolveToken();
        const headers = new Headers();
        if (token) headers.set('Authorization', `Bearer ${token}`);
        const res = await fetch(
          `${base}/api/v1/recordings/${encodeURIComponent(id)}/media`,
          { headers, signal: controller.signal },
        );
        if (!res.ok) {
          // Try to extract a structured error body, but the endpoint may
          // legitimately respond with plain text or empty body for 404.
          let detail: string | null = null;
          try {
            const text = await res.text();
            if (text) {
              try {
                const parsed = JSON.parse(text) as { error?: string; message?: string };
                detail = parsed.error ?? parsed.message ?? text;
              } catch {
                detail = text;
              }
            }
          } catch {
            // ignore
          }
          throw new Error(
            detail
              ? `Media unavailable (${res.status}): ${detail}`
              : `Media unavailable (${res.status})`,
          );
        }
        const blob = await res.blob();
        if (cancelled) return;
        const objectUrl = URL.createObjectURL(blob);
        // Replace any previous URL atomically so we never hold two.
        releaseHeldUrl();
        heldUrlRef.current = objectUrl;
        setSrc(objectUrl);
        setError(null);
      } catch (err) {
        if (cancelled || (err as { name?: string }).name === 'AbortError') return;
        releaseHeldUrl();
        setSrc(null);
        const message =
          err instanceof Error ? err.message : 'Failed to load recording media';
        setError(message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [id, enabled, nonce, releaseHeldUrl]);

  // Final unmount safety net — revokes whatever URL is still held even if
  // the effect above didn't get a chance to (e.g., parent unmounted mid-load).
  useEffect(() => {
    return () => {
      releaseHeldUrl();
    };
  }, [releaseHeldUrl]);

  const retry = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  return { src, loading, error, retry };
}
