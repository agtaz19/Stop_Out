/** Number formats used on every screen. Negative numbers use a true minus sign, as the mockups do. */
const MINUS = "\u2212";
const sign = (x: number, plus: boolean) => (x < 0 ? MINUS : plus && x > 0 ? "+" : "");

/** $16.8M, $877k, $2,140; with `plus`, +$10k. */
export function usd(x: number, opts: { plus?: boolean; dp?: number } = {}): string {
  const a = Math.abs(x);
  const s = sign(x, opts.plus ?? false);
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(opts.dp ?? 2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(opts.dp ?? 1)}M`;
  if (a >= 1e4) return `${s}$${Math.round(a / 1e3)}k`;
  return `${s}$${Math.round(a).toLocaleString("en-US")}`;
}

/** Auction sizes the way Treasury reports them: $1,000M. */
export const usdM = (x: number): string => `$${Math.round(x / 1e6).toLocaleString("en-US")}M`;

/** A fraction as a percent: 0.0522 → 5.22%. */
export function pct(x: number, dp = 0, plus = false): string {
  return `${sign(x, plus)}${Math.abs(x * 100).toFixed(dp)}%`;
}

/** A decimal yield as a percent level: 0.0425 → 4.25%. */
export const yieldPct = (y: number, dp = 2): string => `${(y * 100).toFixed(dp)}%`;

/** A change in basis points: +38bp. */
export function bp(x: number, dp = 0, unit = "bp"): string {
  const r = Number(x.toFixed(dp));
  return `${sign(r, true)}${Math.abs(r).toFixed(dp)}${unit}`;
}

/** mm:ss for a timer. */
export function clock(ms: number): string {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export const ROLE_LABEL = { macro: "Macro", bank: "Bank", pension: "Pension", balanced: "Balanced" } as const;
export const TIER_LABEL = { small: "Small", mid: "Mid", large: "Large" } as const;
export const CLASS_LABEL = { indirect: "Indirect", direct: "Direct", dealer: "Primary dealer" } as const;

export const PHASE_LABEL: Record<string, string> = {
  lobby: "Lobby",
  briefing: "Briefing",
  privateForecast: "Forecast",
  huddle: "Huddle",
  auctionBidding: "Auction",
  trading: "Trading",
  forecast: "Fund forecast",
  debrief: "Results",
  final: "Final",
};
