export function fmtNum(x: number | null | undefined, digits = 3): string {
  if (x === null || x === undefined || Number.isNaN(x)) return '—';
  if (!Number.isFinite(x)) return x > 0 ? '∞' : '−∞';
  if (x === 0) return '0';
  const a = Math.abs(x);
  if (a < 1e-3 || a >= 1e5) return x.toExponential(2).replace('-', '−');
  const s = Number(x.toPrecision(digits + 1)).toString();
  return s.replace('-', '−');
}
export const fmtMs = (ms: number | null | undefined): string => (ms === null || ms === undefined ? '—' : ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`);
export const fmtSigned = (x: number): string => (x > 0 ? `+${fmtNum(x)}` : fmtNum(x));
export const sourceLabel = (s: string | null | undefined): string => (s === 'on_device' ? 'ON_DEVICE' : s === 'in_cloud' ? 'IN_CLOUD' : '—');
