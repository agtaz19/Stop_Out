/** Number formats shared by the page and the command line. Minus signs are typographic. */
const minus = (s: string) => s.replace(/^-/, "\u2212");

export const pct = (x: number, dp = 2): string => minus(`${(x * 100).toFixed(dp)}%`);
export const signedPct = (x: number, dp = 2): string => (x > 0 ? "+" : "") + pct(x, dp);
export const yieldPct = (x: number, dp = 3): string => `${(x * 100).toFixed(dp)}%`;
export const bp = (x: number, dp = 0): string => minus(`${x > 0 ? "+" : ""}${x.toFixed(dp)}bp`);
export const num = (x: number, dp = 2): string => minus(x.toFixed(dp));

/** Dollars in millions: $12.3M; thousands below $1M: $45k. */
export function usd(x: number, dp = 1): string {
  const a = Math.abs(x);
  const s = a >= 1e9 ? `$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(a / 1e6).toFixed(dp)}M` : a >= 1e3 ? `$${(a / 1e3).toFixed(0)}k` : `$${a.toFixed(0)}`;
  return x < 0 ? `\u2212${s}` : s;
}
export const signedUsd = (x: number, dp = 1): string => (x > 0 ? "+" : "") + usd(x, dp);
