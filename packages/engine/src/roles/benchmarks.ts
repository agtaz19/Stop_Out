import { type MarketWindow, windowEnd, windowStart } from "../market/window.ts";
import { bondRoundReturn, cashReturn, equityFuturesReturn } from "../pricing/instruments.ts";
import { pensionLiabilityReturn } from "./events.ts";
import type { Role } from "./mandates.ts";

/**
 * Benchmark return for a role over one window (spec: Desk roles). Benchmarks
 * use the same pricing as funds, with no trading costs.
 */
export function benchmarkReturn(role: Role, w: MarketWindow): number {
  const s = windowStart(w);
  const e = windowEnd(w);
  const dt = w.dtYears;
  const bill = s.curve["3m"];
  switch (role) {
    case "macro":
      return cashReturn(bill, dt);
    case "bank":
      return 0.7 * bondRoundReturn("2y", s.curve, e.curve, dt) + 0.3 * bondRoundReturn("10y", s.curve, e.curve, dt);
    case "pension":
      return pensionLiabilityReturn(s.curve["30y"], e.curve["30y"] - s.curve["30y"], dt);
    case "balanced": {
      if (s.equity === null || e.equity === null) throw new Error(`${w.id}: the balanced benchmark needs equity data`);
      // Futures plus the cash that collateralizes them earn the index total return.
      const equityTotal = equityFuturesReturn(s.equity, e.equity, w.equityDividends, bill, dt) + cashReturn(bill, dt);
      return 0.6 * equityTotal + 0.4 * bondRoundReturn("10y", s.curve, e.curve, dt);
    }
  }
}
