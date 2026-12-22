import {
  activeDrawdownLimit,
  BLOW_UP_DRAWDOWN,
  BLOW_UP_PENALTY,
  DRAWDOWN_STOP_PENALTY,
  marginShortfallPenalty,
  MISSED_ROUNDS_LIMIT,
  RELAUNCH_SEED,
} from "@stop-out/engine";

/**
 * The player rules sheet (spec: Engine spec, Player rules sheet). It is
 * shown on every phone in the lobby before the attestation and printed in
 * the desk prep kit. Penalty sizes and thresholds are read from the engine,
 * so the sheet cannot drift from the rules the server applies.
 */
export interface RuleItem {
  label: string;
  text: string;
}

export interface RuleSection {
  title: string;
  /** Paragraphs, steps (numbered), or bullets; a section uses one. */
  text?: string;
  steps?: readonly RuleItem[];
  bullets?: readonly RuleItem[];
}

export interface RulesOptions {
  /** Rounds in this session; unset, the sheet describes the usual lengths. */
  rounds?: number;
  /** Rounds after which the leaderboard is shown; unset, rounds 3 and 6. */
  leaderboardRounds?: readonly number[];
}

const pct = (x: number): string => `${Math.round(x * 100)}%`;

const list = (xs: readonly number[]): string =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

export function rulesSheet(opts: RulesOptions = {}): RuleSection[] {
  const doing =
    opts.rounds === undefined
      ? "You run money through market episodes from the last 30 years: eight rounds, or six in small groups."
      : `You run money through ${opts.rounds} round${opts.rounds === 1 ? "" : "s"}, each a market episode.`;
  const boards = opts.leaderboardRounds ?? [3, 6];
  const boardText = boards.length === 0 ? "The leaderboard appears at the end." : `The leaderboard appears after round${boards.length === 1 ? "" : "s"} ${list(boards)} and at the end.`;
  const stop = `${pct(activeDrawdownLimit("macro"))} macro, ${pct(activeDrawdownLimit("bank"))} bank, ${pct(activeDrawdownLimit("pension"))} pension, ${pct(activeDrawdownLimit("balanced"))} balanced`;
  const marginLow = marginShortfallPenalty(0);
  const marginHigh = marginShortfallPenalty(1000);
  return [
    { title: "What you are doing", text: `${doing} You are not told which episodes they are; the dates are revealed at the end.` },
    { title: "Before the game", text: "Work through the desk prep kit. It has a glossary, worked examples, and an offline sandbox that uses the same math as the game. Nothing in the game should be new to you." },
    {
      title: "Your fund",
      text: "Every fund has a size, a mandate (macro fund, bank, pension, or balanced), a benchmark, and limits, assigned when registration closes. Your fund card explains them, along with any rules specific to your mandate. On a team, the fund is split evenly and each member trades their own share. One member is desk head each round, in an order you see at the start. Playing solo, you do everything yourself.",
    },
    {
      title: "Each round",
      steps: [
        {
          label: "Briefing",
          text: "Read the release and the analyst panel on the shared screen. In the last 15 seconds, enter your own forecast range for the 10-year yield. It locks when the timer ends, and your whole team then sees every member's range at the huddle. Do not say your number aloud before it locks.",
        },
        { label: "Huddle", text: "Talk with your team. The desk head can move up to 20% of the fund's capital between members." },
        {
          label: "Auction (some rounds)",
          text: "The desk head bids for new 10-year notes, either competitively (a yield and a size) or non-competitively (a size only, up to $10M), not both. Everyone who is filled pays the same yield. Results appear before trading opens.",
        },
        { label: "Trade", text: "Set your weights. Your phone shows your risk, your trading cost, and your margin. It will not accept a trade that breaks your limits or leaves too little cash for margin." },
        { label: "Fund forecast", text: "The desk head enters the fund's forecast range for the 10-year yield." },
        { label: "Results", text: "The market moves, your P&L posts, and the facilitator leads a short debrief." },
      ],
    },
    {
      title: "How you are scored",
      bullets: [
        { label: "Return", text: "On your return against your benchmark, adjusted for the risk you took, and ranked against the whole market, including participants you cannot see." },
        { label: "Consistency", text: "On consistency across the session. One lucky round cannot win the game." },
        { label: "Forecasts", text: "On your fund's forecast ranges. A range that misses costs ten times as much per basis point as a range that is wider, so honest ranges score best." },
        { label: "Leaderboard", text: boardText },
      ],
    },
    {
      title: "Risk rules that cost points",
      bullets: [
        {
          label: "Margin",
          text: `If the market moves against your futures or borrowed positions, your fund must post cash, checked at the worst point of each period. If spare cash and 2-year notes cover it, there is no penalty. If not, positions are sold at the worst prices and your fund loses ${marginLow} to ${marginHigh} points, more when markets are rough. Watch the margin bar before you submit, and keep spare cash or 2-year notes you have not borrowed against.`,
        },
        {
          label: "Drawdown stop",
          text: `A share whose return against its benchmark ends a round 4τ below its peak (${stop}) trades with half its capital the next round, and the fund loses ${DRAWDOWN_STOP_PENALTY} points.`,
        },
        {
          label: "Panic pricing",
          text: "Trading costs rise when markets are stressed, as they do in real markets. Penalties also count in ties: when two funds finish level, the one with fewer penalties wins.",
        },
        {
          label: "Blow-up",
          text: `If your whole fund ends a round ${pct(BLOW_UP_DRAWDOWN)} below its peak, or cannot meet a margin call even by selling everything, it is liquidated. You keep playing with a relaunched fund ${RELAUNCH_SEED === 0.25 ? "a quarter of" : `${pct(RELAUNCH_SEED)} of`} your starting size, and your fund loses ${BLOW_UP_PENALTY} points.`,
        },
      ],
    },
    { title: "What you cannot see", text: "Other funds' positions, bids, and forecasts until the end. Some market participants are never shown." },
    {
      title: "If you disconnect",
      text: `Your last saved entries count, and your positions stay in place. Rejoin on the same device. A round with no entry from you (no forecast, trade, or desk head action) counts as missed. On a team, miss ${MISSED_ROUNDS_LIMIT} in a row and your capital goes back to the desk head; a solo fund that misses ${MISSED_ROUNDS_LIMIT} in a row stays ranked but loses award eligibility. Entries sent in the last second before the bell still count.`,
    },
    {
      title: "Your tools",
      text: "Use any calculator, spreadsheet, or model of your own, built before or during the game, on the information shown on screen. Yield levels in the game are shifted by a hidden amount, so outside data will not match them, and looking up market data or news during play is not allowed.",
    },
    {
      title: "Not allowed",
      text: "Coordinating trades, bids, or forecasts with any other fund. Playing on more than one fund, or from someone else's device. Surveillance runs every round. Penalties range from a warning to losing round points to disqualification from prizes, and prizes are confirmed only after every review is complete.",
    },
  ];
}

/** What every player accepts in the lobby before the session starts. */
export const ATTESTATION =
  "I will not coordinate trades, bids, or forecasts with any other fund, I will play from one device under my own name, and I will not look up outside market data or news during play.";
