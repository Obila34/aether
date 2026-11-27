/**
 * Extension side of the App Check bridge: a `CustomProvider.getToken` implementation that asks the
 * hidden hosted iframe (see src/bridge/appcheckBridge.ts) for a reCAPTCHA-attested App Check token.
 */

import type { BridgeResponse } from '../bridge/protocol';
import { tokenExpiryMillis } from '../bridge/protocol';

export interface BridgeTokenOptions {
  timeoutMs?: number;
}

export function bridgeTokenProvider(bridgeUrl: string, opts: BridgeTokenOptions = {}): () => Promise<{ token: string; expireTimeMillis: number }> {
  const origin = new URL(bridgeUrl).origin;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let frame: HTMLIFrameElement | null = null;
  let ready: Promise<void> | null = null;
  let nextId = 1;
  const pending = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();

  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== origin || !frame || e.source !== frame.contentWindow) return;
    const msg = e.data as BridgeResponse | { type?: string };
    if (msg.type === 'aether:appcheck:token' || msg.type === 'aether:appcheck:error') {
      const m = msg as BridgeResponse;
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === 'aether:appcheck:token') p.resolve(m.token);
      else p.reject(new Error(`App Check bridge: ${m.message}`));
    }
  });

  const ensureFrame = (): Promise<void> => {
    if (ready) return ready;
    ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ready = null;
        reject(new Error(`App Check bridge did not load from ${origin} within ${timeoutMs} ms`));
      }, timeoutMs);
      const onReady = (e: MessageEvent): void => {
        if (e.origin !== origin || (e.data as { type?: string })?.type !== 'aether:appcheck:ready') return;
        window.removeEventListener('message', onReady);
        clearTimeout(timer);
        resolve();
      };
      window.addEventListener('message', onReady);
      frame = document.createElement('iframe');
      frame.src = bridgeUrl;
      frame.title = 'App Check bridge';
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      Object.assign(frame.style, { position: 'fixed', width: '1px', height: '1px', border: '0', opacity: '0', pointerEvents: 'none', left: '-10px', top: '-10px' });
      document.body.append(frame);
    });
    return ready;
  };

  return async () => {
    await ensureFrame();
    const id = nextId++;
    const token = await new Promise<string>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      frame!.contentWindow!.postMessage({ type: 'aether:appcheck:get', id, forceRefresh: false }, origin);
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error('App Check bridge timed out'));
      }, timeoutMs);
    });
    return { token, expireTimeMillis: tokenExpiryMillis(token) };
  };
}
