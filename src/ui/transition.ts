/**
 * Shared-element FLIP transition between the story and the workbench.
 * A full-viewport overlay is clipped to the source element's rect (First), then the clip
 * animates to the full viewport (Last/Invert/Play) using the Web Animations API on
 * `clip-path` (compositor-friendly, no layout per frame). The surfaces swap under the cover.
 */

import { reducedMotion } from './util/dom';

const DURATION = 680;
const EASE = 'cubic-bezier(.7,0,.2,1)';

function insetFor(rect: DOMRect): string {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const r = Math.min(rect.width, rect.height) < 40 ? Math.max(rect.width, rect.height) / 2 : 22;
  return `inset(${rect.top}px ${vw - rect.right}px ${vh - rect.bottom}px ${rect.left}px round ${r}px)`;
}

function overlay(color: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'morph';
  Object.assign(el.style, { inset: '0', borderRadius: '0', background: color });
  document.body.append(el);
  return el;
}

/** Await an animation, but never longer than its duration + slack (hidden tabs pause timelines). */
function settle(a: Animation, ms: number): Promise<void> {
  return Promise.race([a.finished.then(() => undefined), new Promise<void>((r) => setTimeout(r, ms + 150))]).then(() => {
    try {
      a.finish();
    } catch {
      /* already finished or cancelled */
    }
  });
}
const nextFrame = (): Promise<void> => Promise.race([new Promise<void>((r) => requestAnimationFrame(() => r())), new Promise<void>((r) => setTimeout(r, 50))]);

const supported = (): boolean => !reducedMotion() && typeof Element.prototype.animate === 'function';

/** Expand from `from` to full screen, run `swap` under cover, then reveal. */
export async function morphOpen(from: Element | null, swap: () => void): Promise<void> {
  if (!from || !supported()) {
    swap();
    return;
  }
  const rect = from.getBoundingClientRect();
  const el = overlay('var(--mist)');
  await settle(el.animate([{ clipPath: insetFor(rect), opacity: 0.6 }, { clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 }], { duration: DURATION, easing: EASE, fill: 'forwards' }), DURATION);
  swap();
  await nextFrame();
  await settle(el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: 'ease-out', fill: 'forwards' }), 280);
  el.remove();
}

/** Cover the screen, run `swap`, then shrink the cover into `to` (e.g. the hotspot or CTA). */
export async function morphClose(to: () => Element | null, swap: () => void): Promise<void> {
  if (!supported()) {
    swap();
    return;
  }
  const el = overlay('var(--mist)');
  await settle(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-in', fill: 'forwards' }), 200);
  swap();
  await nextFrame();
  const target = to();
  const end = target ? insetFor(target.getBoundingClientRect()) : 'inset(50% 50% 50% 50% round 22px)';
  await settle(el.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)', opacity: 1 }, { clipPath: end, opacity: 0.2 }], { duration: DURATION - 120, easing: EASE, fill: 'forwards' }), DURATION - 120);
  el.remove();
}
