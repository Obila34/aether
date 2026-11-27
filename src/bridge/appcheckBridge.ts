/**
 * Hosted side of the extension App Check bridge (served at https://<project>.web.app/appcheck-bridge.html).
 *
 * MV3 extension pages can't load reCAPTCHA (remote code is forbidden), and a debug token
 * shipped inside an extension can be extracted. Instead, the extension embeds this page in a hidden
 * iframe: reCAPTCHA Enterprise runs here, on a domain the site key allows, and the resulting App Check
 * token is posted back — to the pinned extension origin only, never to `*`.
 */

import { initializeApp } from 'firebase/app';
import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { EXTENSION_ORIGIN } from '../config/extension';
import { isBridgeRequest, type BridgeReady, type BridgeResponse } from './protocol';

const siteKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
const embedded = window.parent !== window;

if (embedded && siteKey) {
  const app = initializeApp({
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID,
  });
  const appCheck = initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(siteKey), isTokenAutoRefreshEnabled: false });

  window.addEventListener('message', (e: MessageEvent) => {
    if (e.origin !== EXTENSION_ORIGIN || e.source !== window.parent || !isBridgeRequest(e.data)) return;
    const { id, forceRefresh } = e.data;
    getToken(appCheck, forceRefresh)
      .then((r): BridgeResponse => ({ type: 'aether:appcheck:token', id, token: r.token }))
      .catch((err: unknown): BridgeResponse => ({ type: 'aether:appcheck:error', id, message: (err as Error).message }))
      .then((msg) => window.parent.postMessage(msg, EXTENSION_ORIGIN));
  });

  // The ready ping carries no secret; it is still addressed to the extension origin only.
  const ready: BridgeReady = { type: 'aether:appcheck:ready' };
  window.parent.postMessage(ready, EXTENSION_ORIGIN);
}
