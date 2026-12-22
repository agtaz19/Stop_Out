import { pathToFileURL } from "node:url";
import {
  autoAuctionRounds,
  createRng,
  DEFAULT_STRATEGY_MIX,
  type Regime,
  REGIME_WEIGHTS,
  regimeSpec,
  type RoundPlan,
  type SessionPlan,
  type Strategy,
} from "@stop-out/engine";
import { buildServer } from "../src/server.ts";
import { EventStore } from "../src/store.ts";
import { BotPlayer, FacilitatorClient } from "./botClient.ts";

export interface HeadlessOptions {
  players: number;
  rounds: number;
  /** Timer speed-up; 0.005 runs a 7-minute round in about 2 seconds. */
  timeScale: number;
  seed: string;
  /** SQLite path; defaults to an in-memory log. */
  db?: string;
  onRoomError?: (err: unknown, room: import("../src/room.ts").Room) => void;
  /** Stop the server after this many rounds resolve and rebuild it from the log before finishing. */
  restartAfterRound?: number;
}

export interface HeadlessReport {
  players: number;
  funds: number;
  rounds: number;
  events: number;
  seconds: number;
  flags: number;
  botActions: number;
  botErrors: string[];
  replayMismatches: number;
  restarted: boolean;
  top: Array<{ rank: number; name: string; role: string; tier: string; total: number }>;
}

function pick<T extends string>(weights: Readonly<Partial<Record<T, number>>>, u: number): T {
  const entries = Object.entries(weights) as [T, number][];
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let x = u * total;
  for (const [k, w] of entries) if ((x -= w) < 0) return k;
  return entries[entries.length - 1]![0];
}

/** A plan of fictional regime windows with the standard auction rounds. */
export function fictionalPlan(players: number, rounds: number, seed: string): SessionPlan {
  const rng = createRng(`plan:${seed}`);
  const auctions = new Set(autoAuctionRounds(players, rounds));
  const out: RoundPlan[] = [];
  for (let r = 1; r <= rounds; r += 1) {
    const regime: Regime = pick(REGIME_WEIGHTS, rng.next());
    out.push({ source: { kind: "fictional", spec: regimeSpec(regime, rng, `${seed}:r${r}`) }, briefing: `Round ${r}: a ${regime} market.`, ...(auctions.has(r) ? { auction: {} } : {}) });
  }
  return { name: `Headless ${seed}`, preset: "standard", rounds: out };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Play a full session headless through the real server: HTTP joins, socket
 * connections, timers, locks, resolution, and the reveal, with bots on the
 * phones and a scripted facilitator. Optionally kill the server mid-session
 * and recover it from the SQLite log, as after a crash.
 */
export async function runHeadless(o: HeadlessOptions): Promise<HeadlessReport> {
  const t0 = Date.now();
  let store = new EventStore(o.db ?? ":memory:");
  let server = await buildServer({ store, allowTimeScale: true, flushMs: 20, wideFlushMs: 100, ...(o.onRoomError ? { onRoomError: o.onRoomError } : {}) });
  let url = await server.app.listen({ port: 0, host: "127.0.0.1" });

  const created = (await (
    await fetch(`${url}/api/rooms`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: fictionalPlan(o.players, o.rounds, o.seed), seed: o.seed, autoApprove: true, timeScale: o.timeScale }),
    })
  ).json()) as { ok: boolean; error?: string; roomCode: string; facilitatorKey: string };
  if (!created.ok) throw new Error(`room creation failed: ${created.error}`);
  const code = created.roomCode;

  // Teams of 2 to 4 and solo players, with strategies drawn like the calibration's.
  const rng = createRng(`roster:${o.seed}`);
  const bots: BotPlayer[] = [];
  let left = o.players;
  let teamN = 0;
  while (left > 0) {
    const size = left >= 2 && rng.next() < 0.6 ? Math.min(left, 2 + Math.floor(rng.next() * 3)) : 1;
    left -= size;
    const strategy: Strategy = pick(DEFAULT_STRATEGY_MIX, rng.next());
    if (size === 1) {
      bots.push(new BotPlayer({ url, code, name: `Solo ${bots.length + 1}`, strategy, seed: `${o.seed}-${bots.length}` }));
      await bots[bots.length - 1]!.join();
      continue;
    }
    const teamName = `Desk ${++teamN}`;
    const lead = new BotPlayer({ url, code, name: `${teamName} A`, team: { create: teamName }, strategy, seed: `${o.seed}-${bots.length}` });
    await lead.join();
    bots.push(lead);
    for (let i = 1; i < size; i += 1) {
      const b = new BotPlayer({ url, code, name: `${teamName} ${String.fromCharCode(65 + i)}`, team: { code: lead.teamCode! }, strategy, seed: `${o.seed}-${bots.length}` });
      await b.join();
      bots.push(b);
    }
  }
  await Promise.all(bots.map((b) => b.connect()));

  let fac = new FacilitatorClient(url, code, created.facilitatorKey);
  await fac.connect();
  const closed = await fac.cmd("closeRegistration");
  if (!closed.ok) throw new Error(`close failed: ${closed.error}`);
  const started = await fac.cmd("start");
  if (!started.ok) throw new Error(`start failed: ${started.error}`);

  let restarted = false;
  if (o.restartAfterRound !== undefined) {
    // Wait until the chosen round has resolved, then crash and recover.
    for (;;) {
      const r = fac.view.room;
      if (r && r.round === o.restartAfterRound && r.phase === "debrief") break;
      if (r?.phase === "final") break;
      await sleep(10);
    }
    if (fac.view.room?.phase !== "final" && o.db) {
      for (const b of bots) b.close();
      fac.close();
      await server.close();
      store.close();
      store = new EventStore(o.db);
      server = await buildServer({ store, allowTimeScale: true, flushMs: 20, wideFlushMs: 100, ...(o.onRoomError ? { onRoomError: o.onRoomError } : {}) });
      url = await server.app.listen({ port: 0, host: "127.0.0.1" });
      for (const b of bots) (b.opts as { url: string }).url = url;
      await Promise.all(bots.map((b) => b.connect()));
      fac = new FacilitatorClient(url, code, created.facilitatorKey);
      await fac.connect();
      restarted = true;
    }
  }

  await fac.waitFor("final", 600_000);
  await sleep(200);

  const replayRes = (await (await fetch(`${url}/api/rooms/${code}/replay`, { headers: { "x-stopout-key": created.facilitatorKey } })).json()) as { mismatches: unknown[] };
  const log = (await (await fetch(`${url}/api/rooms/${code}/log`, { headers: { "x-stopout-key": created.facilitatorKey } })).json()) as { events: unknown[] };
  const view = fac.view as { funds?: Array<{ visible: boolean }>; flags?: unknown[]; standings?: Array<{ rank: number; name: string; role: string; tier: string; total: number }> };

  for (const b of bots) b.close();
  fac.close();
  await server.close();
  store.close();

  return {
    players: o.players,
    funds: (view.funds ?? []).filter((f) => f.visible).length,
    rounds: o.rounds,
    events: log.events.length,
    seconds: (Date.now() - t0) / 1000,
    flags: (view.flags ?? []).length,
    botActions: bots.reduce((s, b) => s + b.actions, 0),
    botErrors: bots.flatMap((b) => b.errors),
    replayMismatches: replayRes.mismatches.length,
    restarted,
    top: (view.standings ?? []).slice(0, 5).map(({ rank, name, role, tier, total }) => ({ rank, name, role, tier, total: Math.round(total) })),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
  const report = await runHeadless({
    players: Number(arg("players", "30")),
    rounds: Number(arg("rounds", "8")),
    timeScale: Number(arg("time-scale", "0.005")),
    seed: arg("seed", "headless-1"),
  });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.replayMismatches === 0 ? 0 : 1);
}
