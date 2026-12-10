/* Shared CSV cell/formatting helpers for admin exports.
 *
 * Extracted verbatim from the creator-list export (adminCreators.ts) so the
 * creator-list CSV and the campaign/barter applicant CSVs quote, guard and
 * format prices identically. */

/** Spreadsheets read a leading =, +, - or @ as the start of a formula, and the
 *  exported values are user-supplied — a display name of `=cmd|' /C calc'!A0`
 *  would run on open. A leading apostrophe forces the cell to text; Excel and
 *  Sheets consume it rather than showing it. */
export const FORMULA_TRIGGER = /^[=+\-@]/;

/** RFC 4180 field. Quoting unconditionally (and doubling any internal quote)
 *  means a comma, newline or quote inside a name or handle can't break the row
 *  shape. A null/undefined field becomes an empty cell rather than "null". */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return `""`;
  const raw = String(value);
  // Neutralise before escaping, so the apostrophe lands inside the quotes.
  const safe = FORMULA_TRIGGER.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, `""`)}"`;
}

/** pg returns `numeric` as a string carrying the column's scale ("2000.00"),
 *  so normalise through a number to drop trailing zeros. */
export function priceBound(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : String(value);
}

/** One cell per medium: "2000 – 4000", or whichever single bound exists, or
 *  empty. */
export function priceRange(min: unknown, max: unknown): string | null {
  const lo = priceBound(min);
  const hi = priceBound(max);
  if (lo !== null && hi !== null) return `${lo} – ${hi}`;
  return lo ?? hi;
}
