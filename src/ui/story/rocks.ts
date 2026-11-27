/**
 * L2 · spring-parallax floating rocks. Each rock is a seeded low-poly polygon; its position
 * follows a scroll- and pointer-driven target through a damped spring (semi-implicit Euler),
 * so fast scrolling overshoots slightly and settles.
 */

import { s } from '../util/dom';

interface Rock {
  el: HTMLDivElement;
  depth: number;
  baseX: number; // vw
  baseY: number; // vh
  size: number; // px
  rot: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const ROCK_TEXTURE = './textures/rock_lit_2k.jpg';

function rockSvg(seed: number): SVGSVGElement {
  const r = rng(seed);
  const n = 7 + Math.floor(r() * 4);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r() * 0.35;
    const rad = 38 + r() * 12;
    pts.push([50 + Math.cos(a) * rad, 50 + Math.sin(a) * rad * (0.72 + r() * 0.2)]);
  }
  const svg = s('svg', { viewBox: '0 0 100 100' });
  const c: [number, number] = [46 + r() * 8, 40 + r() * 8];
  // Photoscanned rock (Poly Haven "Dark Rock", CC0) with normal-map lighting baked in, tinted to the
  // ink palette. Each rock samples a different random window of the 2K texture.
  const patId = `rockTex${seed}`;
  const texScale = 1.6 + r() * 1.4;
  svg.append(
    s(
      'defs',
      {},
      s(
        'pattern',
        { id: patId, patternUnits: 'userSpaceOnUse', width: 100 * texScale, height: 100 * texScale, patternTransform: `translate(${-r() * 80} ${-r() * 80}) rotate(${Math.round(r() * 360)})` },
        s('image', { href: ROCK_TEXTURE, width: 100 * texScale, height: 100 * texScale, preserveAspectRatio: 'none' }),
      ),
    ),
  );
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % n]!;
    const lit = Math.cos(Math.atan2((p[1] + q[1]) / 2 - c[1], (p[0] + q[0]) / 2 - c[0]) + 2.3); // light from upper right
    const d = `M${c[0]},${c[1]}L${p[0]},${p[1]}L${q[0]},${q[1]}Z`;
    // Textured facet, then a flat shade pass so the low-poly faceting still reads.
    svg.append(s('path', { d, fill: `url(#${patId})`, stroke: '#10291a', 'stroke-width': 0.5, 'stroke-linejoin': 'round' }));
    const shade = lit > 0.55 ? { fill: '#e7ebe8', 'fill-opacity': 0.16 + r() * 0.08 } : { fill: '#06140c', 'fill-opacity': 0.18 + Math.max(0, -lit) * 0.42 + r() * 0.08 };
    svg.append(s('path', { d, ...shade }));
  });
  // Lime rim on the lit edge
  const litEdge = pts.map((p, i) => ({ p, q: pts[(i + 1) % n]!, i })).sort((a, b) => a.p[1] + a.q[1] - (b.p[1] + b.q[1]))[0]!;
  svg.append(s('path', { d: `M${litEdge.p[0]},${litEdge.p[1]}L${litEdge.q[0]},${litEdge.q[1]}`, stroke: '#c6f35c', 'stroke-width': 1.4, 'stroke-linecap': 'round', opacity: 0.85 }));
  return svg;
}

const LAYOUT: Array<[number, number, number, number]> = [
  // baseX vw, baseY vh, size px, depth
  [8, 30, 120, 0.55],
  [82, 22, 180, 0.85],
  [64, 68, 90, 0.4],
  [58, 88, 220, 1],
  [92, 58, 70, 0.3],
  [44, 14, 60, 0.25],
  [12, 104, 150, 0.7],
];

export class RockField {
  private readonly rocks: Rock[] = [];
  private pointerX = 0;
  private pointerY = 0;

  constructor(root: HTMLElement, seed = 2026) {
    LAYOUT.forEach(([bx, by, size, depth], i) => {
      const el = document.createElement('div');
      el.className = 'rock';
      el.style.width = `${size}px`;
      el.style.height = `${size}px`;
      el.append(rockSvg(seed + i * 31));
      root.append(el);
      this.rocks.push({ el, depth, baseX: bx, baseY: by, size, rot: (i % 2 ? 1 : -1) * (8 + i * 3), x: 0, y: 0, vx: 0, vy: 0 });
    });
    window.addEventListener(
      'pointermove',
      (e) => {
        this.pointerX = e.clientX / window.innerWidth - 0.5;
        this.pointerY = e.clientY / window.innerHeight - 0.5;
      },
      { passive: true },
    );
  }

  /** progress ∈ [0,1]; dt in seconds. */
  update(progress: number, dt: number, still: boolean): void {
    const vw = window.innerWidth / 100;
    const vh = window.innerHeight / 100;
    const k = 120; // stiffness
    const c = 16; // damping
    const h = Math.min(dt, 1 / 30);
    for (const r of this.rocks) {
      const tx = r.baseX * vw - r.size / 2 + this.pointerX * 40 * r.depth;
      const ty = r.baseY * vh - r.size / 2 - progress * window.innerHeight * 1.6 * r.depth + this.pointerY * 28 * r.depth;
      if (still) {
        r.x = tx;
        r.y = ty;
      } else {
        r.vx += (k * (tx - r.x) - c * r.vx) * h;
        r.vy += (k * (ty - r.y) - c * r.vy) * h;
        r.x += r.vx * h;
        r.y += r.vy * h;
      }
      const rot = r.rot * progress + r.vy * 0.004 * r.depth;
      r.el.style.transform = `translate3d(${r.x.toFixed(1)}px, ${r.y.toFixed(1)}px, 0) rotate(${rot.toFixed(2)}deg)`;
      r.el.style.opacity = String(Math.min(1, 0.45 + r.depth * 0.6));
    }
  }
}
