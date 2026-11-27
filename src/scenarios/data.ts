/**
 * Scenario data in the exact compile-schema shapes the on-device model returns.
 * Shared by the UI presets, the simulated replay engine and the test-suite.
 */

import type { FluxNetwork } from '../core/types';

const blankLaw = { kf: 0, kr: 0, vmax: 0, km: 0, substrate: '', inhibitor: '', ki: 0, inhibitionMode: 'none', v: 0 };

/** "Simulate a glycolysis bottleneck under hypoxic conditions with hexokinase inhibition." */
export const HEXOKINASE_COMPILE = {
  title: 'Upper glycolysis under hypoxia with competitive hexokinase inhibition',
  species: [
    { id: 'glc', name: 'glucose', formula: 'C6H12O6', charge: 0, initialConcentration: 5, fixed: false },
    { id: 'atp', name: 'ATP', formula: 'C10H12N5O13P3^4-', charge: -4, initialConcentration: 3, fixed: false },
    { id: 'adp', name: 'ADP', formula: 'C10H12N5O10P2^3-', charge: -3, initialConcentration: 0.5, fixed: false },
    { id: 'g6p', name: 'glucose-6-phosphate', formula: 'C6H11O9P^2-', charge: -2, initialConcentration: 0.05, fixed: false },
    { id: 'f6p', name: 'fructose-6-phosphate', formula: 'C6H11O9P^2-', charge: -2, initialConcentration: 0.02, fixed: false },
    { id: 'pi', name: 'phosphate', formula: 'HPO4^2-', charge: -2, initialConcentration: 5, fixed: true },
    { id: 'h', name: 'proton', formula: 'H+', charge: 1, initialConcentration: 1e-4, fixed: true },
    { id: 'h2o', name: 'water', formula: 'H2O', charge: 0, initialConcentration: 55, fixed: true },
    { id: 'dg2', name: '2-deoxyglucose', formula: 'C6H12O5', charge: 0, initialConcentration: 1, fixed: false },
  ],
  reactions: [
    {
      id: 'GLCt',
      name: 'glucose uptake',
      reactants: [],
      products: [{ species: 'glc', coefficient: 1 }],
      exchange: true,
      rateLaw: 'constant',
      ...blankLaw,
      v: 0.2,
    },
    {
      id: 'HK',
      name: 'hexokinase',
      reactants: [
        { species: 'glc', coefficient: 1 },
        { species: 'atp', coefficient: 1 },
      ],
      products: [
        { species: 'g6p', coefficient: 1 },
        { species: 'adp', coefficient: 1 },
        { species: 'h', coefficient: 1 },
      ],
      exchange: false,
      rateLaw: 'michaelis_menten',
      ...blankLaw,
      vmax: 0.6,
      km: 0.1,
      substrate: 'glc',
      inhibitor: 'dg2',
      ki: 0.5,
      inhibitionMode: 'competitive',
    },
    {
      id: 'PGI',
      name: 'phosphoglucose isomerase',
      reactants: [{ species: 'g6p', coefficient: 1 }],
      products: [{ species: 'f6p', coefficient: 1 }],
      exchange: false,
      rateLaw: 'mass_action',
      ...blankLaw,
      kf: 5,
      kr: 2.5,
    },
    {
      id: 'ATPsyn',
      name: 'lumped ATP regeneration (hypoxia-limited)',
      reactants: [
        { species: 'adp', coefficient: 1 },
        { species: 'pi', coefficient: 1 },
        { species: 'h', coefficient: 1 },
      ],
      products: [
        { species: 'atp', coefficient: 1 },
        { species: 'h2o', coefficient: 1 },
      ],
      exchange: false,
      rateLaw: 'michaelis_menten',
      ...blankLaw,
      vmax: 1.2,
      km: 0.5,
      substrate: 'adp',
    },
    {
      id: 'F6Pex',
      name: 'downstream glycolytic drain',
      reactants: [{ species: 'f6p', coefficient: 1 }],
      products: [],
      exchange: true,
      rateLaw: 'mass_action',
      ...blankLaw,
      kf: 0.5,
    },
  ],
  tEnd: 60,
  assumptions: ['Hypoxia modelled as a low ATP-regeneration Vmax', 'Cytosolic pH buffered'],
};

/** Hallucinated variant: hexokinase drops the proton — H and charge no longer balance. */
export const HEXOKINASE_BROKEN = structuredClone(HEXOKINASE_COMPILE);
HEXOKINASE_BROKEN.reactions[1]!.products = HEXOKINASE_BROKEN.reactions[1]!.products.filter((p) => p.species !== 'h');

/** Doubly broken: also mis-states ATP regeneration water stoichiometry. */
export const HEXOKINASE_BROKEN_TWICE = structuredClone(HEXOKINASE_BROKEN);
HEXOKINASE_BROKEN_TWICE.reactions[3]!.products = [
  { species: 'atp', coefficient: 1 },
  { species: 'h2o', coefficient: 2 },
];

export const RAW_HYPOTHESIS = 'Simulate glycolysis bottleneck under hypoxic conditions with hexokinase inhibition (SECRET-LAB-NOTE-7731)';

export const SOIL_CARBON: FluxNetwork = {
  kind: 'flux',
  id: 'soil',
  title: 'Temperate forest carbon budget',
  currency: 'C',
  unit: 'gC/m2',
  pools: [
    { id: 'veg', stock: 100 },
    { id: 'litter', stock: 20 },
    { id: 'soil', stock: 500 },
  ],
  fluxes: [
    { id: 'gpp', from: null, to: 'veg', law: { type: 'constant', rate: 10 } },
    { id: 'ra', from: 'veg', to: null, law: { type: 'linear', k: 0.03 } },
    { id: 'litterfall', from: 'veg', to: 'litter', law: { type: 'linear', k: 0.05 } },
    { id: 'decomp', from: 'litter', to: 'soil', law: { type: 'linear', k: 0.2 } },
    { id: 'rh', from: 'soil', to: null, law: { type: 'linear', k: 0.004 } },
  ],
  // veg: 10 − 3 − 5 = 2; litter: 5 − 4 = 1; soil: 4 − 2 = 2
  observedAccumulation: { veg: 2, litter: 1, soil: 2 },
  simulation: { tEnd: 50 },
};

export const SOIL_CARBON_COMPILE = {
  title: SOIL_CARBON.title,
  currency: 'C',
  unit: 'gC/m2',
  pools: SOIL_CARBON.pools.map((p) => ({ id: p.id, name: p.id, stock: p.stock })),
  fluxes: SOIL_CARBON.fluxes.map((f) => ({
    id: f.id,
    from: f.from ?? 'EXTERNAL',
    to: f.to ?? 'EXTERNAL',
    law: f.law.type,
    rate: f.law.type === 'constant' ? f.law.rate : 0,
    k: f.law.type === 'linear' ? f.law.k : 0,
  })),
  observedAccumulation: [
    { pool: 'veg', rate: 2 },
    { pool: 'litter', rate: 1 },
    { pool: 'soil', rate: 2 },
  ],
  tEnd: 50,
  assumptions: [],
};

