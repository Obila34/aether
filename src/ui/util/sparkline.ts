import { reducedMotion, s } from './dom';

export interface SparkOptions {
  width?: number;
  height?: number;
  pad?: number;
  stroke?: string;
  area?: boolean;
  /** Draw-in animation via stroke-dashoffset. */
  animate?: boolean;
  duration?: number;
  min?: number;
  max?: number;
}

/** Render a sparkline into an <svg>; returns the path for further styling. */
export function sparkline(svg: SVGSVGElement, values: number[], o: SparkOptions = {}): SVGPathElement | null {
  const W = o.width ?? 300;
  const H = o.height ?? 70;
  const pad = o.pad ?? 4;
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  if (values.length < 2) return null;
  const min = o.min ?? Math.min(...values);
  const max = o.max ?? Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [pad + (i / (values.length - 1)) * (W - 2 * pad), H - pad - ((v - min) / span) * (H - 2 * pad)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  if (o.area) {
    const gid = `sparkFill${Math.random().toString(36).slice(2, 7)}`;
    svg.append(
      s('defs', {}, s('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 }, s('stop', { offset: 0, 'stop-color': o.stroke ?? 'currentColor', 'stop-opacity': 0.28 }), s('stop', { offset: 1, 'stop-color': o.stroke ?? 'currentColor', 'stop-opacity': 0 }))),
      s('path', { d: `${d}L${pts.at(-1)![0]},${H}L${pts[0]![0]},${H}Z`, fill: `url(#${gid})`, class: 'area' }),
    );
  }
  const path = s('path', { d, class: 'line', ...(o.stroke ? { stroke: o.stroke } : {}) });
  svg.append(path);
  const last = pts.at(-1)!;
  svg.append(s('circle', { cx: last[0], cy: last[1], r: 3, fill: o.stroke ?? 'currentColor', class: 'spark__end' }));
  if (o.animate !== false && !reducedMotion()) {
    const len = path.getTotalLength();
    path.style.strokeDasharray = `${len}`;
    path.style.strokeDashoffset = `${len}`;
    path.getBoundingClientRect();
    path.style.transition = `stroke-dashoffset ${o.duration ?? 1400}ms cubic-bezier(.16,1,.3,1)`;
    requestAnimationFrame(() => (path.style.strokeDashoffset = '0'));
  }
  return path;
}
