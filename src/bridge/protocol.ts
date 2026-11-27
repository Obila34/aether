/** postMessage protocol between the extension page and the hosted App Check bridge iframe. */

export type BridgeRequest = { type: 'aether:appcheck:get'; id: number; forceRefresh: boolean };
export type BridgeResponse =
  | { type: 'aether:appcheck:token'; id: number; token: string }
  | { type: 'aether:appcheck:error'; id: number; message: string };
export type BridgeReady = { type: 'aether:appcheck:ready' };

export const isBridgeRequest = (d: unknown): d is BridgeRequest =>
  typeof d === 'object' && d !== null && (d as BridgeRequest).type === 'aether:appcheck:get' && typeof (d as BridgeRequest).id === 'number';

/** App Check tokens are JWTs; read `exp` so the SDK knows when to refresh. Falls back to 30 min. */
export function tokenExpiryMillis(token: string, now = Date.now()): number {
  try {
    const payload = token.split('.')[1] ?? '';
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    if (typeof json.exp === 'number' && json.exp * 1000 > now) return json.exp * 1000;
  } catch {
    /* not a JWT we can read */
  }
  return now + 30 * 60 * 1000;
}
