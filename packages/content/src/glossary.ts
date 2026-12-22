/**
 * The desk prep kit's glossary (spec: Engine spec, Desk prep kit). Each term
 * is defined in a line and tied to where it appears in the game. The first
 * twenty are the spec's; the rest name things the built screens show.
 */
export interface GlossaryEntry {
  term: string;
  meaning: string;
  where: string;
}

export const GLOSSARY: readonly GlossaryEntry[] = [
  { term: "DV01", meaning: "Dollar change in value for a 1bp move in yield", where: "Limit bars on the trading screen" },
  { term: "Modified duration", meaning: "Percent price change for a 1-point (100bp) yield move", where: "Bond returns; the debrief approximation" },
  { term: "Convexity", meaning: "How duration itself changes as yields move; it helps a long bond position when yields move a lot", where: "Bond returns" },
  { term: "Carry", meaning: "What a position earns if nothing moves: coupon or yield minus financing", where: "Every bond and the steepener" },
  { term: "Roll-down", meaning: "Gain as a bond ages into a lower point on an upward-sloping curve", where: "Captured by exact repricing" },
  { term: "2s10s steepener", meaning: "Long 2y and short 10y with equal DV01; profits when the curve steepens", where: "Trading screen" },
  { term: "Repo", meaning: "Borrowing cash against bonds", where: "Negative cash; pension and macro leverage" },
  { term: "Initial margin", meaning: "Cash posted up front to hold futures or the steepener", where: "Blocks an allocation with too little cash" },
  { term: "Variation margin / margin call", meaning: "Cash demanded when a margined or repo-financed position loses", where: "Checked at each window's worst point" },
  {
    term: "Drawdown stop",
    meaning: "The risk limit on a position's return against its benchmark: 4τ below its peak. Called \"drawdown stop\" so it is not confused with the auction stop-out",
    where: "Halves capital the next round",
  },
  { term: "AFS / HTM", meaning: "Bank bonds marked to market, or held at cost with losses hidden", where: "Bank role only" },
  { term: "When-issued (WI) yield", meaning: "The market's yield for a new note before the auction", where: "Auction screen" },
  { term: "Stop-out yield", meaning: "The highest yield accepted in an auction; every winner pays it", where: "Auction results" },
  { term: "Tail", meaning: "Stop-out minus WI; positive means weak demand", where: "Auction results; moves the 10y" },
  { term: "Bid-to-cover", meaning: "Total bids divided by the amount sold", where: "Auction results" },
  { term: "Competitive / non-competitive", meaning: "Bid a yield and size, or a size only (up to $10M) filled at the stop-out", where: "Auction bid screen" },
  { term: "Funded status", meaning: "Pension assets divided by liabilities", where: "Pension score" },
  { term: "Excess return", meaning: "Return minus the role's benchmark, scaled by its risk budget", where: "Round points" },
  { term: "Interval score", meaning: "Penalty for a forecast range: its width, plus ten times any miss", where: "Forecast points" },
  { term: "Risk budget (τ)", meaning: "How much a role's return is expected to wander from its benchmark in a 3-month round", where: "Scales excess return; sets the drawdown stop" },
  { term: "Repo haircut", meaning: "The share of a borrowed bond's value you post yourself; larger for longer bonds and when VIX is high", where: "The margin bar on the trading screen" },
  { term: "Collateral pool", meaning: "Your fund's cash and 2y notes not already borrowed against; it pays haircuts, initial margin, and margin calls", where: "The margin bar and the round results" },
  { term: "Stress multiplier", meaning: "VIX divided by 20, from 1 to 4; trading costs and haircuts scale with it", where: "The stress line on the trading screen" },
  { term: "Desk head", meaning: "The team member who enters the fund's auction bids, capital moves, and forecast in a round; the role rotates", where: "Fund card; huddle, auction, and forecast screens" },
  { term: "Shrunk information ratio (IR*)", meaning: "Average excess return across rounds divided by its spread, with a floor so a fund in cash cannot post a huge ratio", where: "Risk-adjusted points on the leaderboard" },
  { term: "Blow-up", meaning: "A fund 35% below its peak, or unable to meet a margin call by selling everything; it is relaunched at a quarter of its starting size", where: "Round results; −100 points" },
];
