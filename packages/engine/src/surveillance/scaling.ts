/**
 * Scale-aware flagging (spec: Surveillance monitors, Above 100 players).
 *
 * Pairwise monitors compare every pair of funds, so chance matches grow with
 * the square of the fund count: a rule that is quiet at 20 funds floods the
 * queue at 600. Each pairwise monitor therefore keeps its fixed thresholds as
 * a floor and adds a test of how surprising a pair's repeated matches are.
 *
 * Null model (exchangeability): if B acts independently of A, B is no more
 * likely to match A than any other eligible fund is. So the chance that A
 * and B match in a round is estimated from how often A matches the other
 * funds and how often B does, leaving out the A-B match itself:
 *
 *   p = ((c_A + c_B) / 2 + 1/2) / (n - 1),
 *
 * where c_A counts the funds other than B that A matched and n is the
 * number of eligible funds (the 1/2 keeps p above zero). A fund that matches
 * many others by habit, such as a benchmark hugger or a coin-flipper, raises
 * its own chance and so is not flagged for it; a pair that matches only
 * each other, round after round, is.
 *
 * Across rounds a pair's match count is Poisson-binomial. A pair is flagged
 * when its tail probability is below alpha / pairs (Bonferroni), which holds
 * the expected false flags per session at or below alpha.
 */

/** P(X >= k) for X a sum of independent Bernoulli(p_i). */
export function poissonBinomialTail(ps: readonly number[], k: number): number {
  if (k <= 0) return 1;
  if (k > ps.length) return 0;
  let dist = [1];
  for (const p of ps) {
    const next = new Array<number>(dist.length + 1).fill(0);
    for (let j = 0; j < dist.length; j += 1) {
      next[j]! += dist[j]! * (1 - p);
      next[j + 1]! += dist[j]! * p;
    }
    dist = next;
  }
  let tail = 0;
  for (let j = k; j < dist.length; j += 1) tail += dist[j]!;
  return Math.min(1, tail);
}

/** P(X >= k) for X ~ Binomial(n, p). */
export function binomialTail(n: number, p: number, k: number): number {
  return poissonBinomialTail(new Array<number>(Math.max(0, n)).fill(p), k);
}

export interface RoundMatches {
  round: number;
  /** Funds that could match this round (for example, both above the limit-use floor). */
  eligible: readonly string[];
  /** Pairs that matched. */
  matches: ReadonlyArray<readonly [string, string]>;
}

export interface PairSurprise {
  a: string;
  b: string;
  rounds: number[];
  /** Chance of at least this many matches if the two funds were independent. */
  pValue: number;
}

const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Surprise of every pair that matched at least once, under the
 * exchangeability null. `pairsTested` counts the pairs eligible together in at least
 * `roundsMin` rounds: only those could ever be flagged, so only those enter
 * the Bonferroni correction.
 */
export function pairSurprises(roundsData: readonly RoundMatches[], roundsMin = 1): { pairs: PairSurprise[]; pairsTested: number } {
  const coEligible = new Map<string, number>();
  for (const r of roundsData) {
    const e = [...new Set(r.eligible)].sort();
    for (let i = 0; i < e.length; i += 1) for (let j = i + 1; j < e.length; j += 1) coEligible.set(`${e[i]}|${e[j]}`, (coEligible.get(`${e[i]}|${e[j]}`) ?? 0) + 1);
  }
  const perRound = roundsData.map((r) => {
    const degree = new Map<string, number>();
    const n = new Set(r.eligible).size;
    for (const [a, b] of r.matches) {
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    return { round: r.round, eligible: new Set(r.eligible), degree, n, matched: new Set(r.matches.map(([a, b]) => key(a, b))) };
  });

  const candidates = new Set<string>();
  for (const r of perRound) for (const k of r.matched) candidates.add(k);

  const pairs: PairSurprise[] = [];
  for (const k of candidates) {
    const [a, b] = k.split("|") as [string, string];
    const ps: number[] = [];
    const rounds: number[] = [];
    for (const r of perRound) {
      if (!r.eligible.has(a) || !r.eligible.has(b)) continue;
      const own = r.matched.has(k) ? 1 : 0;
      const ca = (r.degree.get(a) ?? 0) - own;
      const cb = (r.degree.get(b) ?? 0) - own;
      ps.push(r.n > 2 ? Math.min(1, ((ca + cb) / 2 + 0.5) / (r.n - 1)) : 0.5);
      if (r.matched.has(k)) rounds.push(r.round);
    }
    pairs.push({ a, b, rounds, pValue: poissonBinomialTail(ps, rounds.length) });
  }
  let pairsTested = 0;
  for (const c of coEligible.values()) if (c >= roundsMin) pairsTested += 1;
  return { pairs, pairsTested };
}

/** Pairs whose matches are too consistent to be chance at false-flag budget alpha. */
export function surprisingPairs(roundsData: readonly RoundMatches[], alpha: number, roundsMin: number): PairSurprise[] {
  const { pairs, pairsTested } = pairSurprises(roundsData, roundsMin);
  const cut = alpha / Math.max(1, pairsTested);
  return pairs.filter((p) => p.rounds.length >= roundsMin && p.pValue <= cut);
}

/** P(X >= k) for X ~ Poisson(lambda). */
export function poissonTail(lambda: number, k: number): number {
  if (k <= 0) return 1;
  let term = Math.exp(-lambda);
  let cdf = term;
  for (let j = 1; j < k; j += 1) {
    term *= lambda / j;
    cdf += term;
  }
  return Math.max(0, 1 - cdf);
}

/**
 * Chance that some window holds at least c funds when windows next to it
 * hold lambda on average: a union bound over the `windows` places a cluster
 * could have formed. Comparing with neighboring windows means a cluster in
 * the crowded part of the book, where large funds meet their dealer
 * obligations, is not surprising, while the same cluster in a quiet part is.
 */
export function clusterPValue(c: number, lambda: number, windows: number): number {
  if (c <= 1) return 1;
  return Math.min(1, Math.max(1, windows) * poissonTail(Math.max(lambda, 1e-9), c));
}
