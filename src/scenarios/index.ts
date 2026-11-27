/**
 * Curated scenarios behind the story hotspots, solution cards and workbench presets.
 * `replay` is what the deterministic replay engine returns when no on-device model exists;
 * with a real model, only `prompt` is used.
 */

import type { SynthesisFocus } from '../core/prompts';
import type { NetworkDomain, TelemetryPayload } from '../core/types';
import { HEXOKINASE_BROKEN, HEXOKINASE_COMPILE, SOIL_CARBON_COMPILE } from './data';

export * from './data';

export interface Scenario {
  id: 'glycolysis' | 'carbon' | 'atp-crash' | 'cycle';
  label: string;
  kicker: string;
  /** What the deterministic gate is expected to demonstrate. */
  expectation: string;
  domain: NetworkDomain;
  kind: TelemetryPayload['kind'];
  prompt: string;
  synthesis: SynthesisFocus;
  replay: { compile: unknown; repairs: unknown[] };
}

const ATP_CRASH = structuredClone(HEXOKINASE_COMPILE);
ATP_CRASH.title = 'Severe hypoxia: ATP regeneration below hexokinase demand';
ATP_CRASH.reactions.find((r) => r.id === 'ATPsyn')!.vmax = 0.3;

const blank = { kf: 0, kr: 0, vmax: 0, km: 0, substrate: '', inhibitor: '', ki: 0, inhibitionMode: 'none', v: 0 };
const iso = (id: string, name: string, a: string, b: string, kf: number, kr: number) => ({
  id,
  name,
  reactants: [{ species: a, coefficient: 1 }],
  products: [{ species: b, coefficient: 1 }],
  exchange: false,
  rateLaw: 'mass_action',
  ...blank,
  kf,
  kr,
});
const CYCLE_BAD = {
  title: 'Hexose isomerase cycle (glucose ⇌ fructose ⇌ mannose ⇌ glucose)',
  species: [
    { id: 'glc', name: 'glucose', formula: 'C6H12O6', charge: 0, initialConcentration: 4, fixed: false },
    { id: 'fru', name: 'fructose', formula: 'C6H12O6', charge: 0, initialConcentration: 0.5, fixed: false },
    { id: 'man', name: 'mannose', formula: 'C6H12O6', charge: 0, initialConcentration: 0.5, fixed: false },
  ],
  reactions: [iso('GI', 'glucose isomerase', 'glc', 'fru', 1, 1), iso('MI', 'mannose isomerase', 'fru', 'man', 2, 1), iso('EP', '2-epimerase', 'man', 'glc', 3, 1)],
  tEnd: 30,
  assumptions: ['Isomerases at fixed activity'],
};
const CYCLE_FIXED = structuredClone(CYCLE_BAD);
CYCLE_FIXED.reactions[2] = iso('EP', '2-epimerase', 'man', 'glc', 0.5, 1);

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'glycolysis',
    label: 'Hypoxic glycolysis',
    kicker: 'HK · 2-DG INHIBITION',
    expectation: 'Nano drops a proton; the gate flags H −1 / charge −1; one local repair fixes it.',
    domain: 'reaction',
    kind: 'hypothesis',
    prompt: 'Simulate a glycolysis bottleneck under hypoxic conditions with competitive hexokinase inhibition by 2-deoxyglucose (1 mM, Ki 0.5 mM). Track glucose, ATP/ADP, G6P and F6P over 60 minutes.',
    synthesis: 'protocol_generation',
    replay: { compile: HEXOKINASE_BROKEN, repairs: [HEXOKINASE_COMPILE] },
  },
  {
    id: 'carbon',
    label: 'Forest carbon budget',
    kicker: 'EDDY COVARIANCE · 3 POOLS',
    expectation: 'Pools close to Δ = 0; total carbon is conserved through the external reservoir.',
    domain: 'flux',
    kind: 'sensor_log',
    prompt:
      'TOWER-07 2026-11-26T06:00Z GPP=10.0 gC/m2/min Ra=0.03*veg litterfall=0.05*veg decomp=0.2*litter Rh=0.004*soil | stocks veg=100 litter=20 soil=500 gC/m2 | dS/dt veg=+2 litter=+1 soil=+2',
    synthesis: 'literature_synthesis',
    replay: { compile: SOIL_CARBON_COMPILE, repairs: [] },
  },
  {
    id: 'atp-crash',
    label: 'Severe-hypoxia ATP crash',
    kicker: 'KINETIC AUDIT',
    expectation: 'Every atom balances, yet ATP is driven below zero at t ≈ 9.6 min — blocked before the cloud.',
    domain: 'reaction',
    kind: 'hypothesis',
    prompt: 'Model upper glycolysis under severe hypoxia where oxidative ATP regeneration falls to 0.3 mM/min while hexokinase runs at Vmax 0.6 mM/min.',
    synthesis: 'off_target_interactions',
    replay: { compile: ATP_CRASH, repairs: [ATP_CRASH, ATP_CRASH] },
  },
  {
    id: 'cycle',
    label: 'Isomerase cycle audit',
    kicker: 'WEGSCHEIDER · ΠK = 1',
    expectation: 'Equilibrium constants multiply to 6 around the loop — a perpetual-motion cycle, repaired locally.',
    domain: 'reaction',
    kind: 'hypothesis',
    prompt: 'Glucose, fructose and mannose interconvert through three reversible isomerases forming a closed cycle. Simulate 30 minutes from 4 mM glucose.',
    synthesis: 'pathway_cross_reference',
    replay: { compile: CYCLE_BAD, repairs: [CYCLE_FIXED] },
  },
];

export const scenarioById = (id: string): Scenario | undefined => SCENARIOS.find((s) => s.id === id);
