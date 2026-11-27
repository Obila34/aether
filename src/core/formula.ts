/**
 * Chemical formula & reaction-equation parsing.
 *
 * Formula grammar (whitespace-free):
 *   formula   := part ( ('·' | '*') count? part )*  charge?      ('.' is reserved for decimal counts)
 *   part      := group+
 *   group     := Element count? | '(' part ')' count? | '[' part ']' count?
 *   count     := digits ('.' digits)?
 *   charge    := '^' digits? ('+'|'-')  |  '^' ('+'|'-') digits?  |  ('+'|'-')+
 *
 * Numeric charges require '^' ("HPO4^2-", "Fe^3+") because "Fe3+" is ambiguous.
 */

import { ELEMENT_SYMBOLS } from './elements';

export class FormulaError extends Error {
  constructor(
    message: string,
    readonly formula: string,
    readonly position: number,
  ) {
    super(`${message} in "${formula}" at position ${position}`);
    this.name = 'FormulaError';
  }
}

export interface ParsedFormula {
  /** Element symbol → atom count (may be fractional for averaged/polymer formulas). */
  elements: Record<string, number>;
  /** Charge from the suffix, or null when the formula carries no charge notation. */
  charge: number | null;
}

const CHARGE_SUFFIX = /(\^(\d*)([+-])|\^([+-])(\d*)|([+-]+))$/;

function parseCharge(formula: string): { body: string; charge: number | null } {
  const m = CHARGE_SUFFIX.exec(formula);
  if (!m) return { body: formula, charge: null };
  const body = formula.slice(0, m.index);
  if (m[3] !== undefined) {
    const mag = m[2] === '' ? 1 : Number(m[2]);
    return { body, charge: m[3] === '+' ? mag : -mag };
  }
  if (m[4] !== undefined) {
    const mag = m[5] === '' ? 1 : Number(m[5]);
    return { body, charge: m[4] === '+' ? mag : -mag };
  }
  const signs = m[6] ?? '';
  const sign = signs[0];
  if (![...signs].every((c) => c === sign)) {
    throw new FormulaError('Mixed charge signs', formula, m.index);
  }
  return { body, charge: sign === '+' ? signs.length : -signs.length };
}

class Cursor {
  i = 0;
  constructor(readonly s: string) {}
  peek(): string | undefined {
    return this.s[this.i];
  }
  done(): boolean {
    return this.i >= this.s.length;
  }
}

function readCount(c: Cursor): number | null {
  const m = /^\d+(\.\d+)?/.exec(c.s.slice(c.i));
  if (!m) return null;
  c.i += m[0].length;
  return Number(m[0]);
}

function addInto(target: Record<string, number>, src: Record<string, number>, mult: number): void {
  for (const [el, n] of Object.entries(src)) target[el] = (target[el] ?? 0) + n * mult;
}

function parsePart(c: Cursor, closer: string | null, full: string): Record<string, number> {
  const out: Record<string, number> = {};
  let sawGroup = false;
  while (!c.done()) {
    const ch = c.peek()!;
    if (ch === ')' || ch === ']') {
      if (closer === ch) break;
      throw new FormulaError(`Unexpected "${ch}"`, full, c.i);
    }
    if (ch === '·' || ch === '*') {
      if (closer !== null) throw new FormulaError('Hydrate separator inside a group', full, c.i);
      break;
    }
    if (ch === '(' || ch === '[') {
      const close = ch === '(' ? ')' : ']';
      const open = c.i;
      c.i++;
      const inner = parsePart(c, close, full);
      if (c.peek() !== close) throw new FormulaError(`Unclosed "${ch}"`, full, open);
      c.i++;
      const n = readCount(c) ?? 1;
      if (n <= 0) throw new FormulaError('Zero multiplier', full, c.i);
      addInto(out, inner, n);
      sawGroup = true;
      continue;
    }
    if (ch >= 'A' && ch <= 'Z') {
      const start = c.i;
      let sym = ch;
      c.i++;
      while (!c.done() && c.peek()! >= 'a' && c.peek()! <= 'z') {
        sym += c.peek();
        c.i++;
      }
      if (!ELEMENT_SYMBOLS.has(sym)) throw new FormulaError(`Unknown element "${sym}"`, full, start);
      const n = readCount(c) ?? 1;
      if (n <= 0) throw new FormulaError('Zero atom count', full, c.i);
      out[sym] = (out[sym] ?? 0) + n;
      sawGroup = true;
      continue;
    }
    throw new FormulaError(`Unexpected character "${ch}"`, full, c.i);
  }
  if (!sawGroup) throw new FormulaError('Empty group', full, c.i);
  return out;
}

/** Parse a condensed formula into element counts and optional charge. Throws {@link FormulaError}. */
export function parseFormula(formula: string): ParsedFormula {
  const trimmed = formula.trim();
  if (trimmed.length === 0) throw new FormulaError('Empty formula', formula, 0);
  const { body, charge } = parseCharge(trimmed);
  if (body.length === 0) throw new FormulaError('Formula has only a charge', formula, 0);
  const c = new Cursor(body);
  const elements: Record<string, number> = {};
  let mult = 1;
  for (;;) {
    addInto(elements, parsePart(c, null, trimmed), mult);
    if (c.done()) break;
    const sep = c.peek();
    if (sep === '·' || sep === '*') {
      c.i++;
      mult = readCount(c) ?? 1;
      continue;
    }
    throw new FormulaError(`Unexpected "${sep}"`, trimmed, c.i);
  }
  return { elements, charge };
}

/** Molar mass (Da) or null if any element lacks a tabulated weight. */
export function molarMass(elements: Record<string, number>, weights: Readonly<Record<string, number>>): number | null {
  let m = 0;
  for (const [el, n] of Object.entries(elements)) {
    const w = weights[el];
    if (w === undefined) return null;
    m += w * n;
  }
  return m;
}

// ───────────────────────────── Reaction equations ─────────────────────────────

export interface ParsedEquationTerm {
  coefficient: number;
  /** Species token as written (a formula, or an id). */
  species: string;
}

export interface ParsedEquation {
  reactants: ParsedEquationTerm[];
  products: ParsedEquationTerm[];
  reversible: boolean;
}

const ARROW = /\s*(<=>|<->|⇌|↔|->|=>|→|=)\s*/;
const REVERSIBLE_ARROWS = new Set(['<=>', '<->', '⇌', '↔']);
const TERM = /^(\d+(?:\.\d+)?(?:\/\d+)?)?\s*(\S.*)$/;

function parseSide(side: string, equation: string): ParsedEquationTerm[] {
  const s = side.trim();
  if (s === '' || s === '∅' || s === 'Ø') return [];
  // Split on "+" surrounded by whitespace so that ionic charges ("H+", "NAD+") survive.
  return s.split(/\s+\+\s+/).map((raw) => {
    const term = raw.trim();
    const m = TERM.exec(term);
    if (!m) throw new FormulaError('Malformed term', equation, equation.indexOf(term));
    let coefficient = 1;
    if (m[1] !== undefined) {
      const [num, den] = m[1].split('/');
      coefficient = den === undefined ? Number(num) : Number(num) / Number(den);
    }
    if (!(coefficient > 0) || !Number.isFinite(coefficient)) {
      throw new FormulaError('Non-positive coefficient', equation, equation.indexOf(term));
    }
    return { coefficient, species: m[2]!.trim() };
  });
}

/** Parse "C6H12O6 + 6 O2 -> 6 CO2 + 6 H2O". Leading coefficients may be attached ("2H2O") or fractional ("1/2 O2"). */
export function parseReactionEquation(equation: string): ParsedEquation {
  const m = ARROW.exec(equation);
  if (!m) throw new FormulaError('Missing reaction arrow', equation, 0);
  const lhs = equation.slice(0, m.index);
  const rhs = equation.slice(m.index + m[0].length);
  if (ARROW.test(rhs)) throw new FormulaError('Multiple reaction arrows', equation, m.index);
  return {
    reactants: parseSide(lhs, equation),
    products: parseSide(rhs, equation),
    reversible: REVERSIBLE_ARROWS.has(m[1]!),
  };
}
