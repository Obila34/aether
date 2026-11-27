/**
 * Firestore persistence for verified runs: users/{uid}/runs/{runId}.
 *
 * Firestore constraints handled by `serializeRun` (pure, unit-tested):
 *   • no nested arrays  → matrices/trajectories become maps of arrays or arrays of maps;
 *   • no `undefined`    → stripped (and `ignoreUndefinedProperties` is set as a backstop);
 *   • 1 MiB doc limit   → trajectory downsampled to ≤ MAX_POINTS samples.
 * Only gate-passing runs are accepted (mirrored server-side in firestore.rules).
 */

import { doc, serverTimestamp, setDoc, type Firestore } from 'firebase/firestore';
import type { RunResult } from '../core/hybridOrchestrator';

export const MAX_POINTS = 120;
export const SCHEMA_VERSION = 1;

export interface SavedRunDoc {
  schemaVersion: number;
  runId: string;
  ownerUid: string;
  status: RunResult['status'];
  domain: RunResult['domain'];
  isValid: true;
  compileEngine: RunResult['compileEngine'];
  compileAttempts: number;
  totalLatencyMs: number;
  airgapped: boolean;
  network: unknown;
  audit: {
    rank: number;
    elements: string[];
    speciesOrder: string[];
    reactionOrder: string[];
    /** S as an array of row maps: [{ r1: -1, r2: 1 }, …] aligned with speciesOrder. */
    stoichiometricRows: Array<Record<string, number>>;
    conservedMoieties: Array<Record<string, number>>;
    warnings: Array<{ code: string; target: string; message: string }>;
  };
  trajectory: { t: number[]; series: Record<string, number[]>; acceptedSteps: number; rejectedSteps: number } | null;
  steadyState: {
    final: Record<string, number>;
    timeToSteady: number | null;
    stability: string;
    maxRealEigenvalue: number | null;
    eigenvalues: Array<{ re: number; im: number }>;
    moietyDrift: number;
  } | null;
  synthesis: unknown;
  trace: Array<Record<string, string | number | boolean>>;
}

/** Firestore reserves field names matching /^__.*__$/ (e.g. the flux model's `__external__` reservoir). */
export const safeFieldName = (k: string): string => (/^__.*__$/.test(k) ? `_${k.slice(2, -2)}_` : k);

/** Drop `undefined` values and rename reserved map keys, recursively. */
function stripUndefined<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripUndefined) as T;
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[safeFieldName(k)] = stripUndefined(x);
    return out as T;
  }
  return v;
}

/** True if any map key anywhere is reserved by Firestore. */
export function hasReservedKey(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasReservedKey);
  if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => /^__.*__$/.test(k) || hasReservedKey(x));
  return false;
}

function downsampleIndices(n: number, max: number): number[] {
  if (n <= max) return Array.from({ length: n }, (_, i) => i);
  const idx = new Set<number>();
  for (let k = 0; k < max; k++) idx.add(Math.round((k * (n - 1)) / (max - 1)));
  return [...idx].sort((a, b) => a - b);
}

export function serializeRun(result: RunResult, ownerUid: string): SavedRunDoc {
  const v = result.verification;
  if (!v || !v.isValid) throw new Error('serializeRun: only verified runs can be persisted');
  const traj = v.trajectory;
  let trajectory: SavedRunDoc['trajectory'] = null;
  if (traj) {
    const keep = downsampleIndices(traj.t.length, MAX_POINTS);
    const series: Record<string, number[]> = {};
    traj.variables.forEach((name, i) => (series[name] = keep.map((k) => traj.y[k]![i]!)));
    trajectory = { t: keep.map((k) => traj.t[k]!), series, acceptedSteps: traj.acceptedSteps, rejectedSteps: traj.rejectedSteps };
  }
  const ss = traj?.steadyState ?? null;
  return stripUndefined({
    schemaVersion: SCHEMA_VERSION,
    runId: result.runId,
    ownerUid,
    status: result.status,
    domain: result.domain,
    isValid: true as const,
    compileEngine: result.compileEngine,
    compileAttempts: result.compileAttempts,
    totalLatencyMs: Math.round(result.totalLatencyMs),
    airgapped: result.airgap.engaged,
    network: v.network,
    audit: {
      rank: v.audit.rank,
      elements: v.audit.elements,
      speciesOrder: v.audit.speciesOrder,
      reactionOrder: v.audit.reactionOrder,
      stoichiometricRows: v.audit.stoichiometricMatrix.map((row) => {
        const m: Record<string, number> = {};
        row.forEach((x, j) => {
          if (x !== 0) m[v.audit.reactionOrder[j]!] = x;
        });
        return m;
      }),
      conservedMoieties: v.audit.conservedMoieties,
      warnings: v.violations.map((w) => ({ code: w.code, target: w.target, message: w.message })),
    },
    trajectory,
    steadyState: ss && {
      final: ss.final,
      timeToSteady: ss.timeToSteady,
      stability: ss.stability,
      maxRealEigenvalue: ss.maxRealEigenvalue,
      eigenvalues: ss.eigenvalues ?? [],
      moietyDrift: ss.moietyDrift,
    },
    synthesis: result.synthesis ?? null,
    trace: result.trace.map((r) =>
      stripUndefined({
        stage: r.stage,
        attempt: r.attempt,
        latencyMs: Math.round(r.latencyMs * 100) / 100,
        outcome: r.outcome,
        detail: r.detail,
        engineId: r.engineId,
        mode: r.mode,
        inferenceSource: r.inferenceSource,
      }) as Record<string, string | number | boolean>,
    ),
  });
}

/** True if any array (at any depth) directly contains another array — Firestore rejects those. */
export function hasNestedArray(v: unknown, insideArray = false): boolean {
  if (Array.isArray(v)) return insideArray || v.some((x) => hasNestedArray(x, true));
  if (v && typeof v === 'object') return Object.values(v).some((x) => hasNestedArray(x, false));
  return false;
}

export type SaveOutcome = { status: 'committed' | 'queued_offline'; path: string };

/**
 * Persist a verified run. Offline (or airgapped with Firestore network disabled) the write lands in
 * the IndexedDB cache immediately and syncs later; setDoc's promise only resolves on server commit,
 * so we don't await it when offline.
 */
export async function saveVerifiedRun(db: Firestore, uid: string, result: RunResult, online: boolean): Promise<SaveOutcome> {
  const data = serializeRun(result, uid);
  const ref = doc(db, 'users', uid, 'runs', result.runId);
  const write = setDoc(ref, { ...data, createdAt: serverTimestamp() });
  if (!online) {
    write.catch(() => {
      /* surfaced on next sync; pending writes stay in the local cache */
    });
    return { status: 'queued_offline', path: ref.path };
  }
  await write;
  return { status: 'committed', path: ref.path };
}
