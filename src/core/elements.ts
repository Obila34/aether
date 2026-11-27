/**
 * Periodic table symbols (Z = 1…118) and IUPAC standard atomic weights (abridged, Da)
 * for the elements that appear in biochemistry, geochemistry and ecosystem budgets.
 * Elements without a tabulated weight are still valid for exact atom balancing;
 * only the mass residual (Σ νᵢ·Mᵢ) is reported as `null` for them.
 */

export const ELEMENT_SYMBOLS: ReadonlySet<string> = new Set(
  (
    'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn ' +
    'Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba ' +
    'La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi ' +
    'Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds ' +
    'Rg Cn Nh Fl Mc Lv Ts Og'
  ).split(' '),
);

export const ATOMIC_WEIGHTS: Readonly<Record<string, number>> = Object.freeze({
  H: 1.008,
  He: 4.0026,
  Li: 6.94,
  B: 10.81,
  C: 12.011,
  N: 14.007,
  O: 15.999,
  F: 18.998,
  Na: 22.99,
  Mg: 24.305,
  Al: 26.982,
  Si: 28.085,
  P: 30.974,
  S: 32.06,
  Cl: 35.45,
  K: 39.098,
  Ca: 40.078,
  Mn: 54.938,
  Fe: 55.845,
  Co: 58.933,
  Ni: 58.693,
  Cu: 63.546,
  Zn: 65.38,
  Se: 78.971,
  Br: 79.904,
  Mo: 95.95,
  I: 126.9,
});

/** Canonical ordering for composition-matrix rows: Hill order (C, H, then alphabetical). */
export function hillOrder(elements: Iterable<string>): string[] {
  const set = new Set(elements);
  const rest = [...set].filter((e) => e !== 'C' && e !== 'H').sort();
  const head: string[] = [];
  if (set.has('C')) head.push('C');
  if (set.has('H')) head.push('H');
  return [...head, ...rest];
}
