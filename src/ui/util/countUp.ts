import { reducedMotion } from './dom';

const running = new WeakMap<Element, number>();

/** Animate an element's text from its current value to `to` (ease-out expo). */
export function countUp(el: HTMLElement, to: number, opts: { decimals?: number; suffix?: string; duration?: number; from?: number } = {}): void {
  const decimals = opts.decimals ?? 0;
  const suffix = opts.suffix ?? '';
  const render = (v: number) => (el.textContent = `${v.toFixed(decimals)}${suffix}`);
  const prev = running.get(el);
  if (prev) cancelAnimationFrame(prev);
  if (reducedMotion()) return void render(to);
  const from = opts.from ?? (Number.parseFloat(el.textContent ?? '0') || 0);
  const duration = opts.duration ?? 1100;
  const t0 = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - t0) / duration);
    const e = t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
    render(from + (to - from) * e);
    if (t < 1) running.set(el, requestAnimationFrame(step));
    else running.delete(el);
  };
  running.set(el, requestAnimationFrame(step));
}
