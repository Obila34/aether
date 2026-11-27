import { describe, expect, it } from 'vitest';
import { FormulaError, molarMass, parseFormula, parseReactionEquation } from '../formula';
import { ATOMIC_WEIGHTS } from '../elements';

describe('parseFormula', () => {
  it.each([
    ['C6H12O6', { C: 6, H: 12, O: 6 }, null],
    ['H2O', { H: 2, O: 1 }, null],
    ['Ca(OH)2', { Ca: 1, O: 2, H: 2 }, null],
    ['[Fe(CN)6]^3-', { Fe: 1, C: 6, N: 6 }, -3],
    ['K4[Fe(CN)6]', { K: 4, Fe: 1, C: 6, N: 6 }, null],
    ['CuSO4·5H2O', { Cu: 1, S: 1, O: 9, H: 10 }, null],
    ['CuSO4*5H2O', { Cu: 1, S: 1, O: 9, H: 10 }, null],
    ['H+', { H: 1 }, 1],
    ['OH-', { O: 1, H: 1 }, -1],
    ['HPO4^2-', { H: 1, P: 1, O: 4 }, -2],
    ['Fe^+3', { Fe: 1 }, 3],
    ['SO4--', { S: 1, O: 4 }, -2],
    ['C10H12N5O13P3^4-', { C: 10, H: 12, N: 5, O: 13, P: 3 }, -4],
    ['CH1.8O0.5N0.2', { C: 1, H: 1.8, O: 0.5, N: 0.2 }, null],
    ['Co', { Co: 1 }, null],
    ['CO', { C: 1, O: 1 }, null],
  ])('%s', (formula, elements, charge) => {
    expect(parseFormula(formula)).toEqual({ elements, charge });
  });

  it.each(['', 'Xx2', 'C6H12O6)', '(CH2', 'h2o', 'C0H2', '+', 'C6 H12', 'NaCl+-'])('rejects %j', (bad) => {
    expect(() => parseFormula(bad)).toThrow(FormulaError);
  });

  it('computes molar mass of glucose', () => {
    expect(molarMass(parseFormula('C6H12O6').elements, ATOMIC_WEIGHTS)).toBeCloseTo(180.156, 3);
  });

  it('returns null molar mass for untabulated elements', () => {
    expect(molarMass(parseFormula('UO2').elements, ATOMIC_WEIGHTS)).toBeNull();
  });
});

describe('parseReactionEquation', () => {
  it('parses spaced and attached coefficients', () => {
    expect(parseReactionEquation('C6H12O6 + 6 O2 -> 6CO2 + 6 H2O')).toEqual({
      reactants: [
        { coefficient: 1, species: 'C6H12O6' },
        { coefficient: 6, species: 'O2' },
      ],
      products: [
        { coefficient: 6, species: 'CO2' },
        { coefficient: 6, species: 'H2O' },
      ],
      reversible: false,
    });
  });

  it('keeps ionic charges and detects reversibility', () => {
    const eq = parseReactionEquation('NADH + H+ <=> NAD+ + 2 H');
    expect(eq.reversible).toBe(true);
    expect(eq.reactants.map((t) => t.species)).toEqual(['NADH', 'H+']);
    expect(eq.products.map((t) => t.species)).toEqual(['NAD+', 'H']);
  });

  it('supports fractional coefficients, unicode arrows and empty sides', () => {
    expect(parseReactionEquation('H2 + 1/2 O2 → H2O').reactants[1]).toEqual({ coefficient: 0.5, species: 'O2' });
    expect(parseReactionEquation('glc ⇌ ').products).toEqual([]);
    expect(parseReactionEquation('∅ -> glc').reactants).toEqual([]);
  });

  it('rejects malformed equations', () => {
    expect(() => parseReactionEquation('A + B')).toThrow(FormulaError);
    expect(() => parseReactionEquation('A -> B -> C')).toThrow(FormulaError);
    expect(() => parseReactionEquation('0 A -> B')).toThrow(FormulaError);
  });
});
