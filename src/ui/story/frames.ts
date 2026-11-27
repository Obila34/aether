/**
 * L0 · frame-cached 24 fps canvas scrubbing.
 *
 * The story timeline is FRAME_COUNT frames at 24 fps (5 s). Scroll picks a target frame; the
 * displayed frame chases it and repaints at most 24 times per second, the cadence of an image
 * sequence. Frames come from a `FrameSource`:
 *   • ImageSequenceSource: `frames/manifest.json` + numbered images, if present (drop-in for
 *     rendered/filmed footage);
 *   • ProceduralSource: a deterministic dawn-highland scene rendered on demand.
 * Both feed an LRU cache of ImageBitmaps so scrubbing back and forth never re-decodes or re-renders.
 */

export const FPS = 24;
export const FRAME_COUNT = 120;

export interface FrameSource {
  readonly count: number;
  readonly width: number;
  readonly height: number;
  /** Decoded-frame LRU size appropriate for this source (big frames → small cache). */
  readonly capacity?: number;
  /** `hint` = destination pixel size, so large sources can decode straight to screen resolution. */
  load(index: number, hint?: { width: number; height: number }): Promise<CanvasImageSource>;
  /** Mean luminance of a frame in [0,1], if known (drives the adaptive scrim). */
  luma?(index: number): number | undefined;
  /** Background-fetch everything cheap to keep (e.g. compressed frames). */
  warm?(): void;
}

// ───────────────────────────── Deterministic noise ─────────────────────────────

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}
function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i + seed * 101.3) * (1 - u) + hash(i + 1 + seed * 101.3) * u;
}
function fbm(x: number, seed: number, oct = 5): number {
  let a = 0.5;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    sum += a * noise1(x, seed + o * 17);
    norm += a;
    x *= 2.03;
    a *= 0.5;
  }
  return sum / norm;
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
function mixHex(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(mix(v, pb[i]!, t))).join(',')})`;
}

// ───────────────────────────── Procedural scene ─────────────────────────────

export class ProceduralSource implements FrameSource {
  readonly count = FRAME_COUNT;
  constructor(
    readonly width = 1280,
    readonly height = 720,
  ) {}

  async load(index: number): Promise<CanvasImageSource> {
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(this.width, this.height) : Object.assign(document.createElement('canvas'), { width: this.width, height: this.height });
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    this.paint(ctx, index / (this.count - 1));
    return typeof createImageBitmap === 'function' ? createImageBitmap(canvas) : (canvas as HTMLCanvasElement);
  }

  /** s ∈ [0,1]: pre-dawn → sunrise while the camera dollies forward over the ridges. */
  paint(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, s: number): void {
    const W = this.width;
    const H = this.height;
    const dawn = Math.min(1, s * 1.25);

    // Sky
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.75);
    sky.addColorStop(0, mixHex('#06140c', '#10291a', dawn));
    sky.addColorStop(0.55, mixHex('#10291a', '#3f5a47', dawn));
    sky.addColorStop(1, mixHex('#2c4434', '#c9d3cb', dawn));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Stars fade with dawn
    if (dawn < 0.8) {
      ctx.fillStyle = `rgba(244,247,243,${(0.8 - dawn) * 0.9})`;
      for (let i = 0; i < 140; i++) {
        const x = hash(i * 3.1) * W;
        const y = hash(i * 7.7) * H * 0.45;
        const r = hash(i * 1.9) * 1.2 + 0.2;
        ctx.fillRect(x, y, r, r);
      }
    }

    // Sun glow rising behind the far ridge
    const sunX = W * (0.66 - s * 0.06);
    const sunY = H * (0.64 - dawn * 0.16);
    const glow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, W * 0.55);
    glow.addColorStop(0, `rgba(232,247,190,${0.18 + dawn * 0.55})`);
    glow.addColorStop(0.18, `rgba(198,243,92,${0.06 + dawn * 0.16})`);
    glow.addColorStop(1, 'rgba(198,243,92,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    ctx.beginPath();
    ctx.arc(sunX, sunY, W * 0.022, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(246,247,244,${0.25 + dawn * 0.7})`;
    ctx.fill();

    // Light shafts
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let k = 0; k < 5; k++) {
      const a = -0.9 + k * 0.28 + s * 0.08;
      ctx.beginPath();
      ctx.moveTo(sunX, sunY);
      ctx.lineTo(sunX + Math.cos(a) * W * 1.4 - 60, sunY + Math.sin(a + Math.PI / 2) * H * 1.2);
      ctx.lineTo(sunX + Math.cos(a) * W * 1.4 + 60, sunY + Math.sin(a + Math.PI / 2) * H * 1.2);
      ctx.closePath();
      ctx.fillStyle = `rgba(198,243,92,${0.012 + dawn * 0.018})`;
      ctx.fill();
    }
    ctx.restore();

    // Ridges: far (pale, slow) → near (dark, fast). Camera dolly = per-layer horizontal travel + vertical drop.
    const layers = 7;
    for (let l = 0; l < layers; l++) {
      const depth = l / (layers - 1); // 0 far … 1 near
      const travel = s * (0.6 + depth * 3.4);
      const base = H * (0.5 + depth * 0.42) + s * depth * H * 0.12;
      const amp = H * (0.09 + depth * 0.13);
      const freq = 2.2 + depth * 1.6;
      const atm = (1 - depth) * (0.55 + dawn * 0.35);
      const color = mixHex(depth > 0.7 ? '#081a10' : '#10291a', '#d7dfd8', atm);
      ctx.beginPath();
      ctx.moveTo(0, H);
      const step = 6;
      let prevY = 0;
      for (let x = 0; x <= W + step; x += step) {
        const u = x / W;
        const n = fbm(u * freq + travel + l * 9.7, l + 3);
        const ridge = 1 - Math.abs(n * 2 - 1); // sharpened crests
        const y = base - amp * (0.35 + 0.65 * ridge * ridge);
        ctx.lineTo(x, y);
        prevY = y;
      }
      void prevY;
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();

      // Lime rim light on the nearer ridges facing the sun
      if (depth > 0.3) {
        ctx.save();
        ctx.clip();
        const rim = ctx.createLinearGradient(sunX, 0, sunX + (depth > 0.6 ? -W : W) * 0.9, 0);
        rim.addColorStop(0, `rgba(198,243,92,${0.05 + dawn * 0.1 * depth})`);
        rim.addColorStop(1, 'rgba(198,243,92,0)');
        ctx.fillStyle = rim;
        ctx.fillRect(0, base - amp * 1.2, W, amp * 0.5);
        ctx.restore();
      }

      // Valley mist between layers
      const mist = ctx.createLinearGradient(0, base - amp * 0.2, 0, base + H * 0.06);
      mist.addColorStop(0, 'rgba(231,235,232,0)');
      mist.addColorStop(1, `rgba(231,235,232,${0.05 + (1 - depth) * 0.12 * (0.4 + dawn)})`);
      ctx.fillStyle = mist;
      ctx.fillRect(0, base - amp * 0.2, W, H * 0.08 + amp * 0.2);
    }

    // Vignette
    const vig = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, W * 0.75);
    vig.addColorStop(0, 'rgba(6,20,12,0)');
    vig.addColorStop(1, 'rgba(6,20,12,0.55)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);
  }
}

// ───────────────────────────── Image sequence (drop-in) ─────────────────────────────

interface SequenceManifest {
  count: number;
  width: number;
  height: number;
  /** e.g. "frames/f_{i}.webp" with {i} zero-padded to `pad` digits. */
  pattern: string;
  pad?: number;
  /** Per-frame mean luminance in [0,1]. */
  luma?: number[];
}

export class ImageSequenceSource implements FrameSource {
  /** Compressed frames are tiny (≈90 KB each at 4K); keep them all, decode only a small window. */
  private readonly blobs = new Map<number, Promise<Blob>>();
  readonly capacity = 12;
  constructor(private readonly m: SequenceManifest) {}
  get count(): number {
    return this.m.count;
  }
  get width(): number {
    return this.m.width;
  }
  get height(): number {
    return this.m.height;
  }
  luma(index: number): number | undefined {
    return this.m.luma?.[index];
  }

  private url(index: number): string {
    return this.m.pattern.replace('{i}', String(index).padStart(this.m.pad ?? 4, '0'));
  }

  private blob(index: number): Promise<Blob> {
    let p = this.blobs.get(index);
    if (!p) {
      p = fetch(this.url(index)).then((r) => {
        if (!r.ok) throw new Error(`frame ${index}: HTTP ${r.status}`);
        return r.blob();
      });
      p.catch(() => this.blobs.delete(index));
      this.blobs.set(index, p);
    }
    return p;
  }

  async load(index: number, hint?: { width: number; height: number }): Promise<CanvasImageSource> {
    const b = await this.blob(index);
    // Decode directly at (cover-fit) screen resolution: a 4K ImageBitmap is ~33 MB, a 1440p one ~15 MB.
    const scale = hint ? Math.min(1, Math.max(hint.width / this.width, hint.height / this.height)) : 1;
    if (scale < 1) {
      return createImageBitmap(b, { resizeWidth: Math.round(this.width * scale), resizeHeight: Math.round(this.height * scale), resizeQuality: 'high' });
    }
    return createImageBitmap(b);
  }

  warm(): void {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < this.m.count) {
        const i = next++;
        await this.blob(i).catch(() => undefined);
      }
    };
    const start = () => void Promise.all([worker(), worker(), worker()]);
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
    if (ric) ric(start);
    else setTimeout(start, 300);
  }

  static async tryLoad(manifestUrl = './frames/manifest.json'): Promise<ImageSequenceSource | null> {
    try {
      // Normal HTTP caching: 'force-cache' would pin a stale SPA-fallback response forever.
      const res = await fetch(manifestUrl);
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
      const m = (await res.json()) as SequenceManifest;
      return m.count > 1 && m.pattern ? new ImageSequenceSource(m) : null;
    } catch {
      return null;
    }
  }
}

// ───────────────────────────── Player ─────────────────────────────

export class FramePlayer {
  private readonly cache = new Map<number, CanvasImageSource>();
  private readonly pending = new Map<number, Promise<CanvasImageSource>>();
  private displayed = -1;
  private current = 0;
  private target = 0;
  private lastPaint = 0;
  private ctx: CanvasRenderingContext2D;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private source: FrameSource,
    private capacity = source.capacity ?? 36,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.resize();
  }

  get frameIndex(): number {
    return Math.round(this.current);
  }
  get count(): number {
    return this.source.count;
  }

  /** Mean luminance of the frame currently on screen, if the source knows it. */
  get luma(): number | undefined {
    return this.source.luma?.(Math.max(0, this.displayed));
  }

  setSource(src: FrameSource): void {
    this.source = src;
    this.capacity = src.capacity ?? 36;
    src.warm?.();
    this.cache.clear();
    this.pending.clear();
    this.displayed = -1;
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.canvas.getBoundingClientRect();
    const h = Math.max(1, Math.round(r.height * dpr));
    const w = Math.max(1, Math.round(r.width * dpr));
    // Decoded frames are sized for the canvas; drop them when the canvas grows noticeably.
    if (w > this.canvas.width * 1.25 || h > this.canvas.height * 1.25) {
      this.cache.clear();
      this.pending.clear();
    }
    this.canvas.width = w;
    this.canvas.height = h;
    this.displayed = -1;
  }

  /** progress ∈ [0,1] → target frame. */
  seek(progress: number): void {
    this.target = Math.max(0, Math.min(this.source.count - 1, progress * (this.source.count - 1)));
  }

  /** Call every animation frame; repaints at ≤ 24 fps. */
  tick(now: number): void {
    // Chase the target; snap when close so a still scroll settles exactly on a frame.
    const diff = this.target - this.current;
    this.current = Math.abs(diff) < 0.5 ? this.target : this.current + diff * 0.22;
    if (now - this.lastPaint < 1000 / FPS - 1) return;
    const idx = Math.round(this.current);
    if (idx === this.displayed) {
      this.prefetch(idx);
      return;
    }
    const frame = this.cache.get(idx);
    if (frame) {
      this.lastPaint = now;
      this.draw(frame);
      this.displayed = idx;
      this.touch(idx, frame);
      this.prefetch(idx);
    } else {
      void this.fetch(idx);
      // Paint the nearest cached neighbour so scrubbing never shows a blank canvas.
      const near = this.nearestCached(idx);
      if (near !== null && near !== this.displayed) {
        this.lastPaint = now;
        this.draw(this.cache.get(near)!);
        this.displayed = near;
      }
    }
  }

  private nearestCached(idx: number): number | null {
    for (let d = 1; d < this.source.count; d++) {
      if (this.cache.has(idx - d)) return idx - d;
      if (this.cache.has(idx + d)) return idx + d;
    }
    return null;
  }

  private prefetch(idx: number): void {
    const dir = this.target >= this.current ? 1 : -1;
    for (let k = 1; k <= 4; k++) {
      const j = idx + dir * k;
      if (j >= 0 && j < this.source.count && !this.cache.has(j)) {
        void this.fetch(j);
        break;
      }
    }
  }

  fetch(idx: number): Promise<CanvasImageSource> {
    const hit = this.cache.get(idx);
    if (hit) return Promise.resolve(hit);
    let p = this.pending.get(idx);
    if (!p) {
      p = this.source.load(idx, { width: this.canvas.width, height: this.canvas.height }).then((f) => {
        this.pending.delete(idx);
        this.touch(idx, f);
        return f;
      });
      this.pending.set(idx, p);
    }
    return p;
  }

  private touch(idx: number, f: CanvasImageSource): void {
    this.cache.delete(idx);
    this.cache.set(idx, f);
    while (this.cache.size > this.capacity) {
      const oldest = this.cache.keys().next().value as number;
      const ev = this.cache.get(oldest);
      this.cache.delete(oldest);
      if (ev && 'close' in ev && typeof (ev as ImageBitmap).close === 'function' && oldest !== this.displayed) (ev as ImageBitmap).close();
    }
  }

  private draw(frame: CanvasImageSource): void {
    const { width: cw, height: ch } = this.canvas;
    const sw = (frame as ImageBitmap).width || this.source.width;
    const sh = (frame as ImageBitmap).height || this.source.height;
    const scale = Math.max(cw / sw, ch / sh); // object-fit: cover
    const dw = sw * scale;
    const dh = sh * scale;
    this.ctx.drawImage(frame, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
  }
}
