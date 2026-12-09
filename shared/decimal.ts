/**
 * Reading a number out of a text box.
 *
 * The numeric boxes keep the text the person typed until they leave the field, so what arrives
 * here is often a number mid-word: "0.", ".5", "0,5", or "". `Number()` is the wrong tool for
 * that. It answers 0 for "0." (losing the point just typed), NaN for "0,5" (dropping the
 * keystroke entirely), and NaN for "-", which is not a number yet but is also not a mistake.
 *
 * One rule for every numeric field, so the review screen and the settings form cannot disagree
 * about what "0,5" means. A comma is the decimal separator on a phone keypad; it is never read
 * as a thousands separator, so "1,250" is one and a quarter.
 */
export type DecimalParse =
  /** A number, or null for an empty box. */
  | { ok: true; value: number | null }
  /** Not a number yet: "-", "1.2.3", "5x". The caller keeps the value it already had. */
  | { ok: false };

/** Digits with an optional fraction, or a bare fraction. One separator, either "," or ".". */
const DECIMAL = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;

/** Spaces a keyboard or a paste can smuggle into a number, including the thin ones. */
const SPACES = /[\u00a0\u2007\u2009\u202f]/g;

export function parseDecimal(raw: string): DecimalParse {
  const trimmed = raw.replace(SPACES, "").trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!DECIMAL.test(trimmed)) return { ok: false };
  const value = Number(trimmed.replace(",", "."));
  if (!Number.isFinite(value)) return { ok: false };
  return { ok: true, value };
}

/** The text a box shows when nobody is typing in it. */
export function formatDecimal(value: number | null): string {
  return value === null ? "" : String(value);
}
