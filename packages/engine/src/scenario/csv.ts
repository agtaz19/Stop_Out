import { TENORS, type TenorKey } from "../pricing/curve.ts";
import type { MarketRow } from "./synthetic.ts";

const TENOR_KEYS = Object.keys(TENORS) as TenorKey[];

const HEADER_ALIASES: Record<string, string> = {
  date: "date",
  "3m": "3m", dgs3mo: "3m", bill: "3m",
  "2y": "2y", dgs2: "2y",
  "5y": "5y", dgs5: "5y",
  "10y": "10y", dgs10: "10y",
  "30y": "30y", dgs30: "30y",
  vix: "vix", vixcls: "vix",
  equity: "equity", spx: "equity", sp500: "equity", "s&p": "equity",
};

export interface CsvParse {
  rows: MarketRow[];
  /** Problems that block the upload, with line numbers. */
  errors: string[];
}

const cell = (s: string) => s.trim().replace(/^"(.*)"$/, "$1").trim();

/**
 * Parse an uploaded market path (spec: Session plans, uploaded path): one row
 * per trading day with columns date (YYYY-MM-DD), 3m, 2y, 5y, 10y, 30y (yields
 * in percent), vix, and optionally equity (any base). FRED series names are
 * accepted as headers. Every problem is reported, not just the first, so
 * the facilitator can fix the file in one pass.
 */
export function parseMarketCsv(text: string): CsvParse {
  const lines = text.split(/\r?\n/).map((l, i) => ({ n: i + 1, l })).filter((x) => x.l.trim() !== "" && !x.l.trimStart().startsWith("#"));
  const errors: string[] = [];
  if (lines.length < 3) return { rows: [], errors: ["the file needs a header and at least two rows"] };

  const header = lines[0]!.l.split(",").map((h) => HEADER_ALIASES[cell(h).toLowerCase()] ?? cell(h));
  const col = new Map(header.map((h, i) => [h, i]));
  for (const need of ["date", ...TENOR_KEYS, "vix"]) if (!col.has(need)) errors.push(`missing column: ${need}`);
  if (errors.length) return { rows: [], errors };
  const hasEquity = col.has("equity");

  const rows: MarketRow[] = [];
  for (const { n, l } of lines.slice(1)) {
    const parts = l.split(",").map(cell);
    const get = (k: string) => parts[col.get(k)!] ?? "";
    const date = get("date");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      errors.push(`line ${n}: date "${date}" is not YYYY-MM-DD`);
      continue;
    }
    const curvePct = {} as Record<TenorKey, number>;
    let ok = true;
    for (const k of TENOR_KEYS) {
      const v = Number(get(k));
      if (get(k) === "" || !Number.isFinite(v) || v < -5 || v > 30) {
        errors.push(`line ${n}: ${k} "${get(k)}" is not a yield in percent`);
        ok = false;
      }
      curvePct[k] = v;
    }
    const vix = Number(get("vix"));
    if (get("vix") === "" || !Number.isFinite(vix) || vix <= 0 || vix > 150) {
      errors.push(`line ${n}: vix "${get("vix")}" is not a VIX level`);
      ok = false;
    }
    let equity: number | null = null;
    if (hasEquity && get("equity") !== "") {
      equity = Number(get("equity"));
      if (!Number.isFinite(equity) || equity <= 0) {
        errors.push(`line ${n}: equity "${get("equity")}" is not a positive level`);
        ok = false;
      }
    }
    if (ok) rows.push({ date, curvePct, vix, equity });
  }
  for (let i = 1; i < rows.length; i += 1) {
    if (!(rows[i]!.date > rows[i - 1]!.date)) errors.push(`dates must increase: ${rows[i]!.date} follows ${rows[i - 1]!.date}`);
  }
  return { rows: errors.length ? [] : rows, errors };
}
