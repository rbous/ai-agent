/**
 * Cell-level guard for spreadsheet-style sinks. A leading =, +, -, @, |, or %
 * makes the cell a formula in Google Sheets / Excel — user-supplied content
 * starting with any of those characters is a formula-injection vector. We
 * prefix a single quote so the cell renders as literal text.
 *
 * Lives in sinks/ rather than at the package root because it's a sink
 * concern, not a runner concern. CSV sinks would import it too.
 */
const FORMULA_LEAD = /^[=+\-@|%]/;
const CELL_CHAR_CAP = 50_000;

export function sanitizeCell(value: unknown): string {
  let s: string;
  if (value == null) s = "";
  else if (typeof value === "string") s = value;
  else if (typeof value === "object") {
    try { s = JSON.stringify(value); } catch { s = String(value); }
  } else s = String(value);

  if (s.length > CELL_CHAR_CAP) s = s.slice(0, CELL_CHAR_CAP);
  if (FORMULA_LEAD.test(s)) return "'" + s;
  return s;
}
