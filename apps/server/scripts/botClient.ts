import {
  botAuctionBid,
  botForecast,
  type BotView,
  botTarget,
  createRng,
  type Curve,
  type Role,
  type Rng,
  type SleeveWeights,
  type Strategy,
  type Tier,
} from "@stop-out/engine";
import { io, type Socket } from "socket.io-client";

/** The slice of the player view a bot reads. */
interface PlayerViewLike {
  room: { round: number; phase: string; endsAt: number | null };
  me: { playerId: string; fundId: string | null };
  fund: null | {
    fundId: string;
    role: Role;
    tier: Tier;
    iAmDeskHead: boolean;
    members: Array<{ playerId: string; capital: number; weights: SleeveWeights }>;
  };
  market: null | { curve: Curve; stress: number; dtYears: number; auction: null | { offering: number; whenIssued: number; largeFunds: number } };
  lastResult: null | { market: null | { tenYearMoveBp: number } };
  final: unknown;
}

export interface BotOptions {
  url: string;
  code: string;
  name: string;
  team?: { create: string } | { code: string };
  strategy: Strategy;
  seed: string;
  /** Simulated one-way network delay: each command and its answer wait 0 to this many ms. */
  latencyMs?: number;
  /** Socket transports; venue networks that block WebSockets fall back to long polling. */
  transports?: ("websocket" | "polling")[];
  /** Revise the allocation once more just before the trading deadline, as a hurried player does. */
  lateRevision?: boolean;
}

/** One allocation a bot sent, and what the server said. */
export interface SentAllocation {
  round: number;
  weights: SleeveWeights;
  sentAt: number;
  /** The trading deadline the bot saw when it sent (server clock). */
  endsAt: number | null;
  ok: boolean | null;
  error?: string;
}

type Ack = { ok: boolean; error?: string } & Record<string, unknown>;

/**
 * A headless player that joins over HTTP, connects over the socket like a
 * phone, and plays each phase with the calibration bots' decision rules. A
 * bot has no view of the round's outcome, so "informed" bots guess like
 * the rest here.
 */
export class BotPlayer {
  socket: Socket | null = null;
  view: PlayerViewLike | null = null;
  token = "";
  playerId = "";
  teamCode: string | null = null;
  readonly errors: string[] = [];
  readonly allocations: SentAllocation[] = [];
  /** When this bot first saw each phase ("round:phase"), by its own clock. */
  readonly seen = new Map<string, number>();
  actions = 0;
  reconnects = 0;
  private readonly done = new Set<string>();
  private readonly rng: Rng;
  private cidN = 0;
  private readonly deviceId: string;

  readonly opts: BotOptions;

  constructor(opts: BotOptions) {
    this.opts = opts;
    this.rng = createRng(`bot:${opts.seed}`);
    this.deviceId = `device-${opts.seed}`;
  }

  async join(): Promise<void> {
    const res = await fetch(`${this.opts.url}/api/rooms/${this.opts.code}/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: this.opts.name, deviceId: this.deviceId, team: this.opts.team, cid: `join-${this.opts.seed}` }),
    });
    const body = (await res.json()) as Ack & { playerId?: string; token?: string; teamCode?: string | null };
    if (!body.ok || !body.token || !body.playerId) throw new Error(`join failed: ${body.error}`);
    this.token = body.token;
    this.playerId = body.playerId;
    this.teamCode = body.teamCode ?? null;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = io(this.opts.url, {
        auth: { room: this.opts.code, role: "player", token: this.token, deviceId: this.deviceId },
        transports: this.opts.transports ?? ["websocket"],
        reconnectionDelay: 100,
        reconnectionDelayMax: 1000,
      });
      this.socket = s;
      s.io.on("reconnect", () => {
        this.reconnects += 1;
      });
      // Bots accept the rules sheet as soon as they connect, as players do in the lobby.
      s.once("connect", () => void this.cmd("attest", {}).then(() => resolve()));
      s.once("connect_error", (e) => reject(e));
      s.on("view", (v: PlayerViewLike) => {
        const k = `${v.room.round}:${v.room.phase}`;
        if (!this.seen.has(k)) this.seen.set(k, Date.now());
        this.view = v;
        void this.act(v);
      });
    });
  }

  close(): void {
    this.socket?.close();
  }

  /** Drop the connection, as a phone does when it loses Wi-Fi, and come back after a while. */
  dropFor(ms: number): void {
    const s = this.socket;
    if (!s) return;
    s.disconnect();
    setTimeout(() => {
      this.reconnects += 1;
      s.connect();
    }, ms);
  }

  private delay(): Promise<void> {
    const l = this.opts.latencyMs ?? 0;
    return l > 0 ? new Promise((r) => setTimeout(r, Math.random() * l)) : Promise.resolve();
  }

  private async cmd(type: string, payload: Record<string, unknown>): Promise<Ack> {
    const s = this.socket;
    if (!s) return { ok: false, error: "not connected" };
    const cid = `${this.playerId}-${++this.cidN}`;
    await this.delay();
    const r = await new Promise<Ack>((resolve) => s.timeout(5000).emit("cmd", { type, cid, ...payload }, (err: unknown, a: Ack) => resolve(err ? { ok: false, error: "timeout" } : a)));
    await this.delay();
    return r;
  }

  private async allocate(weights: SleeveWeights): Promise<Ack> {
    const v = this.view;
    const rec: SentAllocation = { round: v?.room.round ?? 0, weights, sentAt: Date.now(), endsAt: v?.room.endsAt ?? null, ok: null };
    this.allocations.push(rec);
    const r = await this.cmd("allocation", { weights });
    rec.ok = r.error === "timeout" ? null : r.ok;
    if (!r.ok && r.error) rec.error = r.error;
    return r;
  }

  private async act(v: PlayerViewLike): Promise<void> {
    const f = v.fund;
    const m = v.market;
    if (!f || !m) return;
    const key = `${v.room.round}:${v.room.phase}`;
    if (this.done.has(key)) return;
    this.done.add(key);
    const s = this.opts.strategy;
    const view: BotView = {
      role: f.role,
      curve: m.curve,
      lastTenYearChangeBp: v.lastResult?.market?.tenYearMoveBp ?? 0,
      dtYears: m.dtYears,
      signal: this.rng.next() < 0.5 ? 1 : -1,
      rng: this.rng,
      stress: m.stress,
    };
    const me = f.members.find((x) => x.playerId === this.playerId);
    let r: Ack | null = null;
    switch (v.room.phase) {
      case "privateForecast":
        r = await this.cmd("memberForecast", botForecast(s, view));
        break;
      case "huddle":
        if (f.iAmDeskHead && f.role === "bank") r = await this.cmd("tagBank", { tag: this.rng.next() < 0.3 ? "htm" : "afs" });
        break;
      case "auctionBidding": {
        if (!f.iAmDeskHead || !m.auction) break;
        const capital = f.members.reduce((x, y) => x + y.capital, 0);
        const holdings = { w2: 0, w10: 0, w30: 0, equityFutures: 0, steepener: 0 };
        for (const x of f.members) for (const k of Object.keys(holdings) as (keyof SleeveWeights)[]) holdings[k] += (x.weights[k] * x.capital) / capital;
        const bid = botAuctionBid(f.fundId, f.tier, { role: f.role, tier: f.tier, capital, holdings, curve: m.curve, ...m.auction }, this.rng);
        if (bid) r = await this.cmd("bid", { bid });
        break;
      }
      case "trading":
        if (me) {
          r = await this.allocate(botTarget(s, view, me.capital, 0.1 * this.rng.normal()));
          const endsAt = v.room.endsAt;
          if (this.opts.lateRevision && typeof endsAt === "number") {
            // A second thought sent 0 to 250 ms before the bell: the case a lock must not drop.
            const wait = endsAt - Date.now() - Math.random() * 250;
            if (wait > 0) await new Promise((res) => setTimeout(res, wait));
            const late = await this.allocate(botTarget(s, view, me.capital, 0.1 * this.rng.normal()));
            this.actions += 1;
            if (!late.ok) this.errors.push(`${key} late revision: ${late.error}`);
          }
        }
        break;
      case "forecast":
        if (f.iAmDeskHead) r = await this.cmd("fundForecast", botForecast(s, view));
        break;
    }
    if (r) {
      this.actions += 1;
      if (!r.ok) this.errors.push(`${key} ${v.room.phase}: ${r.error}`);
    }
  }
}

/** The facilitator's console, driven by a script. */
export class FacilitatorClient {
  socket: Socket | null = null;
  view: Record<string, unknown> & { room?: { phase: string; round: number } } = {};
  private cidN = 0;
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
      const s = io(this.url, { auth: { room: this.code, role: "facilitator", key: this.key }, transports: ["websocket"] });
      this.socket = s;
      s.once("connect", () => resolve());
      s.once("connect_error", (e) => reject(e));
      s.on("view", (v) => {
        this.view = v;
      });
    });
  }

  cmd(type: string, payload: Record<string, unknown> = {}): Promise<Ack> {
    const s = this.socket!;
    return new Promise((resolve) => s.timeout(10_000).emit("cmd", { type, cid: `fac-${++this.cidN}`, ...payload }, (err: unknown, r: Ack) => resolve(err ? { ok: false, error: "timeout" } : r)));
  }

  /** Resolve once the facilitator's view reaches a phase. */
  waitFor(phase: string, timeoutMs = 120_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        if (this.view.room?.phase === phase) return resolve();
        if (Date.now() - t0 > timeoutMs) return reject(new Error(`timed out waiting for ${phase} (at ${this.view.room?.phase})`));
        setTimeout(tick, 25);
      };
      tick();
    });
  }

  close(): void {
    this.socket?.close();
  }
}
