/**
 * Anonymous-first auth: every visitor (and every judge) gets a uid immediately, so verified
 * runs can be saved offline. Google sign-in *links* to the anonymous account, keeping the uid
 * and its saved runs.
 */

import {
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  type Auth,
  type User,
} from 'firebase/auth';
import { isChromeExtension } from './config';

export function waitForUser(auth: Auth): Promise<User | null> {
  return new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      resolve(u);
    });
  });
}

export async function ensureSignedIn(auth: Auth): Promise<User> {
  const existing = auth.currentUser ?? (await waitForUser(auth));
  if (existing) return existing;
  return (await signInAnonymously(auth)).user;
}

export async function signInWithGoogle(auth: Auth): Promise<User> {
  if (isChromeExtension()) {
    // MV3 extensions cannot open the Firebase popup flow; use chrome.identity + signInWithCredential instead.
    throw new Error('Google popup sign-in is unavailable in the extension build; use chrome.identity.launchWebAuthFlow + signInWithCredential.');
  }
  const provider = new GoogleAuthProvider();
  const current = auth.currentUser;
  if (current?.isAnonymous) {
    try {
      return (await linkWithPopup(current, provider)).user;
    } catch (e) {
      // Google account already linked to another uid: sign in to it instead (anonymous runs stay on the old uid).
      if ((e as { code?: string }).code !== 'auth/credential-already-in-use') throw e;
    }
  }
  return (await signInWithPopup(auth, provider)).user;
}
