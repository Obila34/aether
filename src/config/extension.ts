/**
 * Stable Chrome-extension identity. The public key lives in public/manifest.json ("key"), which
 * makes the unpacked extension's ID deterministic. The App Check bridge page answers only this origin.
 */
export const EXTENSION_ID = 'eeicobgdcdnljcfganbgkmnbpejmmanp';
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

/** Hosted page that performs reCAPTCHA Enterprise attestation on the allowed web domain. */
export const appCheckBridgeUrl = (projectId: string): string => `https://${projectId}.web.app/appcheck-bridge.html`;
