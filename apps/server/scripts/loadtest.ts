import { type ChildProcess, fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRng, DEFAULT_STRATEGY_MIX, type SleeveWeights, type Strategy } from "@stop-out/engine";
import { io, type Socket } from "socket.io-client";
import { BotPlayer, FacilitatorClient, type SentAllocation } from "./botClient.ts";
import { fictionalPlan } from "./headless.ts";

/**
 * The phase 7 load and fault test. The server runs in its own process with
 * its SQLite log on disk. Bots join and play through real sockets with
 * simulated network delay, a share on long polling, random dropouts and
 * reconnects at every phase change, and hurried edits sent just before the
 * trading bell; spectators watch the monitor feed. Optionally the server
 * is killed outright in the middle of a trading window and restarted from
 * its log on the same port.
 *
 * The exit check: every allocation the server acknowledged is the one the
 * lock used (no dropped locks), no edit sent before the deadline is refused,
 * the log replays to the same state, and every client reaches the final screen.
 */
export interface LoadOptions {
  players: number;
  spectators: number;
  rounds: number;
  timeScale: number;
  seed: string;
  /** Maximum one-way delay a bot's commands see, in ms. */
  latencyMs: number;
  /** Share of bots that connect by long polling instead of WebSockets. */
  pollingShare: number;
  /** Share of bots dropped for 0.2 to 2 s at each phase change (one bot in ten is never dropped). */
  dropShare: number;
  /** Share of bots that revise their allocation 0 to 250 ms before the trading deadline. */
  lateShare: number;
  /** Kill the server halfway through this round's trading window and restart it; 0 for none. */
  crashRound: number;
}

export interface Stats {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface LoadReport {
  options: LoadOptions;
  seconds: number;
  funds: number;
  events: number;
  allocations: { sent: number; acked: number; unanswered: number; refusedBeforeDeadline: number; refusedAfterDeadline: number; refusedInCrash: number };
  droppedLocks: Array<{ playerId: string; round: number; acked: SleeveWeights; locked: SleeveWeights | null }>;
  replayMismatches: number;
  reachedFinal: { bots: number; spectators: number };
  reconnects: number;
  /** Time from a phase starting on the server to a client seeing it, in ms (spectators and the never-dropped bots). */
  fanOutMs: Stats;
  /** From the lock to the resolved round in the log, per round, in ms. */
  resolveMs: number[];
  server: { peakRssMb: number; peakHeapMb: number; cpuSeconds: number; loopDelayMs: { p50: number; p99: number; max: number } } | null;
  botErrors: Record<string, number>;
  crashed: boolean;
  pass: boolean;
  failures: string[];
}

const SERVER_SCRIPT = new URL("./loadServer.ts", import.meta.url).pathname;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WEIGHT_KEYS = ["w2", "w10", "w30", "equityFutures", "steepener"] as const;
const sameWeights = (a: SleeveWeights, b: SleeveWeights) => WEIGHT_KEYS.every((k) => a[k] === b[k]);

function stats(xs: number[]): Stats {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))]! : 0);
  return { n: s.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: s.length ? s[s.length - 1]! : 0 };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      srv.close(() => (typeof a === "object" && a ? resolve(a.port) : reject(new Error("no port"))));
    });
  });
}

function startServer(port: number, db: string): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = fork(SERVER_SCRIPT, [String(port), db], { execArgv: ["--disable-warning=ExperimentalWarning"], stdio: ["ignore", "inherit", "inherit", "ipc"] });
    child.once("message", (m: { type?: string }) => (m?.type === "ready" ? resolve(child) : reject(new Error("server did not start"))));
    child.once("exit", (c) => reject(new Error(`server exited with ${c}`)));
  });
}

function serverMetrics(child: ChildProcess): Promise<LoadReport["server"]> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 5000);
    child.once("message", (m: { type?: string } & NonNullable<LoadReport["server"]>) => {
      clearTimeout(t);
      resolve(m.type === "metrics" ? { peakRssMb: m.peakRssMb, peakHeapMb: m.peakHeapMb, cpuSeconds: m.cpuSeconds, loopDelayMs: m.loopDelayMs } : null);
    });
    child.send({ type: "metrics" });
  });
}

function pick<T extends string>(weights: Readonly<Partial<Record<T, number>>>, u: number): T {
  const entries = Object.entries(weights) as [T, number][];
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let x = u * total;
  for (const [k, w] of entries) if ((x -= w) < 0) return k;
  return entries[entries.length - 1]![0];
}

class Spectator {
  readonly seen = new Map<string, number>();
  phase = "";
  socket: Socket | null = null;
  readonly url: string;
  readonly code: string;
  readonly key: string;
  constructor(url: string, code: string, key: string) {
    this.url = url;
    this.code = code;
    this.key = key;
  }
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = io(this.url, { auth: { room: this.code, role: "spectator", key: this.key }, transports: ["websocket"], reconnectionDelayMax: 1000 });
      this.socket = s;
      s.once("connect", () => resolve());
      s.once("connect_error", reject);
      s.on("view", (v: { room: { round: number; phase: string } }) => {
        const k = `${v.room.round}:${v.room.phase}`;
        if (!this.seen.has(k)) this.seen.set(k, Date.now());
        this.phase = v.room.phase;
      });
    });
  }
  close(): void {
    this.socket?.close();
  }
}

async function inBatches<T>(items: T[], size: number, fn: (x: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

type LogEvent = { seq: number; at: number; type: string; round?: number; phase?: string; memberId?: string | null; weights?: SleeveWeights };

export async function runLoad(o: LoadOptions): Promise<LoadReport> {
  const t0 = Date.now();
  const dir = mkdtempSync(join(tmpdir(), "stopout-load-"));
  const db = join(dir, "events.sqlite");
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let child = await startServer(port, db);

  const created = (await (
    await fetch(`${url}/api/rooms`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: fictionalPlan(o.players, o.rounds, o.seed), seed: o.seed, autoApprove: true, timeScale: o.timeScale }),
    })
  ).json()) as { ok: boolean; error?: string; roomCode: string; facilitatorKey: string; hostKey: string };
  if (!created.ok) throw new Error(`room creation failed: ${created.error}`);
  const code = created.roomCode;

  // The roster: teams of 2 to 4 and solo players, as in the headless run.
  const rng = createRng(`load:${o.seed}`);
  const bots: BotPlayer[] = [];
  const leads: BotPlayer[] = [];
  const members: Array<{ bot: BotPlayer; lead: number }> = [];
  let left = o.players;
  let teamN = 0;
  const mk = (name: string, team: BotPlayer["opts"]["team"], strategy: Strategy) => {
    const i = bots.length;
    const b = new BotPlayer({
      url,
      code,
      name,
      ...(team ? { team } : {}),
      strategy,
      seed: `${o.seed}-${i}`,
      latencyMs: o.latencyMs,
      transports: rng.next() < o.pollingShare ? ["polling"] : ["websocket"],
      lateRevision: rng.next() < o.lateShare,
    });
    bots.push(b);
    return b;
  };
  while (left > 0) {
    const size = left >= 2 && rng.next() < 0.6 ? Math.min(left, 2 + Math.floor(rng.next() * 3)) : 1;
    left -= size;
    const strategy: Strategy = pick(DEFAULT_STRATEGY_MIX, rng.next());
    if (size === 1) {
      leads.push(mk(`Solo ${bots.length + 1}`, undefined, strategy));
      continue;
    }
    const teamName = `Desk ${++teamN}`;
    const lead = mk(`${teamName} A`, { create: teamName }, strategy);
    leads.push(lead);
    for (let i = 1; i < size; i += 1) members.push({ bot: mk(`${teamName} ${String.fromCharCode(65 + i)}`, undefined, strategy), lead: leads.length - 1 });
  }
  await inBatches(leads, 50, (b) => b.join());
  for (const m of members) (m.bot.opts as { team?: unknown }).team = { code: leads[m.lead]!.teamCode! };
  await inBatches(
    members.map((m) => m.bot),
    50,
    (b) => b.join(),
  );
  await inBatches(bots, 100, (b) => b.connect());

  const spectators = Array.from({ length: o.spectators }, () => new Spectator(url, code, created.hostKey));
  await Promise.all(spectators.map((s) => s.connect()));

  const fac = new FacilitatorClient(url, code, created.facilitatorKey);
  await fac.connect();
  for (const c of ["closeRegistration", "start"]) {
    const r = await fac.cmd(c);
    if (!r.ok) throw new Error(`${c} failed: ${r.error}`);
  }

  // Faults: dropouts at every phase change, and the crash.
  const steady = new Set(bots.filter((_, i) => i % 10 === 0));
  const faultRng = createRng(`faults:${o.seed}`);
  let lastKey = "";
  let crashed = false;
  let crashWindow: [number, number] | null = null;
  let crashing = false;
  for (;;) {
    const r = fac.view.room as { phase: string; round: number; endsAt: number | null } | undefined;
    if (r?.phase === "final") break;
    const key = r ? `${r.round}:${r.phase}` : "";
    if (key && key !== lastKey) {
      lastKey = key;
      for (const b of bots) if (!steady.has(b) && faultRng.next() < o.dropShare) b.dropFor(200 + faultRng.next() * 1800);
    }
    if (!crashed && !crashing && o.crashRound > 0 && r?.round === o.crashRound && r.phase === "trading" && r.endsAt !== null) {
      crashing = true;
      const mid = r.endsAt - ((r.endsAt - Date.now()) * 1) / 2;
      await sleep(Math.max(0, mid - Date.now()));
      const down = Date.now();
      child.kill("SIGKILL");
      await new Promise((res) => child.once("exit", res));
      await sleep(1000);
      child = await startServer(port, db);
      crashed = true;
      crashWindow = [down, Date.now() + 2000];
    }
    if (Date.now() - t0 > 30 * 60_000) throw new Error("load test timed out");
    await sleep(10);
  }
  // Let the last views arrive.
  const finalBy = Date.now() + 15_000;
  while (Date.now() < finalBy && (bots.some((b) => b.view?.room.phase !== "final") || spectators.some((s) => s.phase !== "final"))) await sleep(100);

  const headers = { "x-stopout-key": created.facilitatorKey };
  const replay = (await (await fetch(`${url}/api/rooms/${code}/replay`, { headers })).json()) as { mismatches: unknown[] };
  const log = ((await (await fetch(`${url}/api/rooms/${code}/log`, { headers })).json()) as { events: LogEvent[] }).events;
  const server = await serverMetrics(child);
  const funds = ((fac.view as { funds?: Array<{ visible: boolean }> }).funds ?? []).filter((f) => f.visible).length;

  for (const b of bots) b.close();
  for (const s of spectators) s.close();
  fac.close();
  child.kill("SIGTERM");
  await new Promise((res) => child.once("exit", res));
  rmSync(dir, { recursive: true, force: true });

  // Dropped locks: the weights in force at each lock against each bot's last acknowledged allocation.
  const lockedBy = new Map<string, SleeveWeights>();
  const lockedRounds = new Set<number>();
  for (const e of log) {
    if (e.type === "allocation.submitted" && e.memberId && e.weights && !lockedRounds.has(e.round!)) lockedBy.set(`${e.round}:${e.memberId}`, e.weights);
    if (e.type === "round.locked") lockedRounds.add(e.round!);
  }
  const droppedLocks: LoadReport["droppedLocks"] = [];
  const inCrash = (a: SentAllocation) => crashWindow !== null && a.sentAt + o.latencyMs * 2 >= crashWindow[0] && a.sentAt <= crashWindow[1];
  let refusedBefore = 0;
  let refusedAfter = 0;
  let refusedCrash = 0;
  for (const b of bots) {
    const byRound = new Map<number, SentAllocation[]>();
    for (const a of b.allocations) byRound.set(a.round, [...(byRound.get(a.round) ?? []), a]);
    for (const [round, sent] of byRound) {
      for (const a of sent) {
        if (a.ok !== false || !/not open now/.test(a.error ?? "")) continue;
        if (inCrash(a)) refusedCrash += 1;
        else if (a.endsAt !== null && a.sentAt < a.endsAt) refusedBefore += 1;
        else refusedAfter += 1;
      }
      const lastAcked = sent.map((a, i) => ({ a, i })).filter((x) => x.a.ok === true).pop();
      if (!lastAcked) continue;
      const locked = lockedBy.get(`${round}:${b.playerId}`) ?? null;
      // An unanswered allocation sent after the acknowledged one may have landed; either is a correct lock.
      const candidates = sent.slice(lastAcked.i).filter((a) => a === lastAcked.a || a.ok === null);
      if (!locked || !candidates.some((a) => sameWeights(a.weights, locked))) droppedLocks.push({ playerId: b.playerId, round, acked: lastAcked.a.weights, locked });
    }
  }

  // Fan-out: each phase start in the log against when the steady clients first saw it.
  const startedAt = new Map<string, number>();
  for (const e of log) if (e.type === "phase.started") startedAt.set(`${e.round}:${e.phase}`, e.at);
  const delays: number[] = [];
  for (const c of [...spectators, ...steady]) {
    for (const [k, at] of startedAt) {
      const seen = c.seen.get(k);
      if (seen === undefined || (crashWindow && at >= crashWindow[0] - 5000 && at <= crashWindow[1])) continue;
      delays.push(Math.max(0, seen - at));
    }
  }

  const resolveMs: number[] = [];
  const lockAt = new Map<number, number>();
  for (const e of log) {
    if (e.type === "round.locked") lockAt.set(e.round!, e.at);
    if (e.type === "round.resolved" && lockAt.has(e.round!)) resolveMs.push(e.at - lockAt.get(e.round!)!);
  }

  const botErrors: Record<string, number> = {};
  for (const b of bots) for (const err of b.errors) {
    const k = err.replace(/^\S+ /, "").replace(/\d+(\.\d+)?/g, "#");
    botErrors[k] = (botErrors[k] ?? 0) + 1;
  }
  const allocs = bots.flatMap((b) => b.allocations);
  const report: LoadReport = {
    options: o,
    seconds: (Date.now() - t0) / 1000,
    funds,
    events: log.length,
    allocations: {
      sent: allocs.length,
      acked: allocs.filter((a) => a.ok === true).length,
      unanswered: allocs.filter((a) => a.ok === null).length,
      refusedBeforeDeadline: refusedBefore,
      refusedAfterDeadline: refusedAfter,
      refusedInCrash: refusedCrash,
    },
    droppedLocks,
    replayMismatches: replay.mismatches.length,
    reachedFinal: { bots: bots.filter((b) => b.view?.room.phase === "final").length, spectators: spectators.filter((s) => s.phase === "final").length },
    reconnects: bots.reduce((s, b) => s + b.reconnects, 0),
    fanOutMs: stats(delays),
    resolveMs,
    server,
    botErrors,
    crashed,
    pass: false,
    failures: [],
  };
  const f = report.failures;
  if (droppedLocks.length) f.push(`${droppedLocks.length} acknowledged allocations were not the ones locked`);
  if (refusedBefore) f.push(`${refusedBefore} allocations sent before the deadline were refused`);
  if (report.replayMismatches) f.push(`${report.replayMismatches} replay mismatches`);
  if (report.reachedFinal.bots < bots.length) f.push(`${bots.length - report.reachedFinal.bots} bots never saw the final screen`);
  if (report.reachedFinal.spectators < spectators.length) f.push(`${spectators.length - report.reachedFinal.spectators} spectators never saw the final screen`);
  if (o.crashRound > 0 && !crashed) f.push("the crash never happened");
  report.pass = f.length === 0;
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
  const report = await runLoad({
    players: Number(arg("players", "1000")),
    spectators: Number(arg("spectators", "50")),
    rounds: Number(arg("rounds", "3")),
    timeScale: Number(arg("time-scale", "0.05")),
    seed: arg("seed", "load-1"),
    latencyMs: Number(arg("latency", "150")),
    pollingShare: Number(arg("polling", "0.1")),
    dropShare: Number(arg("drop", "0.05")),
    lateShare: Number(arg("late", "0.2")),
    crashRound: Number(arg("crash-round", "2")),
  });
  const { droppedLocks, ...rest } = report;
  console.log(JSON.stringify({ ...rest, droppedLocks: droppedLocks.length, droppedSample: droppedLocks.slice(0, 3) }, null, 2));
  process.exit(report.pass ? 0 : 1);
}
