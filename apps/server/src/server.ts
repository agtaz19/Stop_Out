import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import {
  parseMarketCsv,
  resolvePlan,
  SESSION_LIMITS,
  type SessionPlan,
  validatePlan,
} from "@stop-out/engine";
import Fastify, { type FastifyInstance } from "fastify";
import { Server as IOServer, type Socket } from "socket.io";
import { type Clock, realClock } from "./clock.ts";
import { dataAccess } from "./data.ts";
import { runPreflight } from "./preflightPool.ts";
import { type Change, type Result, Room, sameHash, sha256 } from "./room.ts";
import type { EventStore } from "./store.ts";
import { auctionsCsv, resultsCsv } from "./exports.ts";
import { computeStandings, facilitatorView, hostView, playerView, type Standing } from "./views.ts";

export interface ServerOptions {
  store: EventStore;
  clock?: Clock;
  /** The repository's data directory (episode files and the reserved practice windows). */
  dataDir?: string;
  /** Allow a room to run its timers faster than real time (tests and headless runs only). */
  allowTimeScale?: boolean;
  /** Milliseconds between view pushes to players. */
  flushMs?: number;
  /** Milliseconds between view pushes to the host and facilitator screens, which carry more. */
  wideFlushMs?: number;
  logger?: boolean;
  /** Called when a room's phase change fails (the room pauses and shows the fault to the facilitator). */
  onRoomError?: (err: unknown, room: Room) => void;
  /** The built web client (apps/web/dist); served at / when present. */
  webDir?: string;
  /**
   * The organizer key. When set, creating a room and running a preflight need
   * it (header x-stopout-admin), so a public server cannot be used by anyone
   * who finds it. Unset, anyone who reaches the server may create rooms.
   */
  adminKey?: string;
  /** Rooms the server holds open (not yet at the final screen) before it refuses new ones. */
  maxOpenRooms?: number;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

type Audience = { role: "player"; playerId: string } | { role: "host" } | { role: "facilitator" };

interface Client {
  socket: Socket;
  audience: Audience;
  /** The last view sent, without the server time, so unchanged views are not resent. */
  last: string;
  tokens: number;
  refill: number;
}

const COMMANDS_PER_SECOND = 10;

/** A view ready to send, and its text without the server time, to skip resending an unchanged view. */
interface Wire {
  key: string;
  view: { room: { serverNow: number } };
}

function wire(view: { room: { serverNow: number } } | null, now: number): Wire | null {
  if (!view) return null;
  view.room.serverNow = 0;
  const key = JSON.stringify(view);
  view.room.serverNow = now;
  return { key, view };
}

/** Every connected client of one room, and the batching of view pushes. */
class Hub {
  readonly clients = new Set<Client>();
  private dirtyAll = true;
  private readonly dirtyPlayers = new Set<string>();
  private wideDirty = true;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastWide = 0;
  private standings: { seq: number; value: Standing[] | null } = { seq: -1, value: null };

  readonly room: Room;
  private readonly opts: { clock: Clock; flushMs: number; wideFlushMs: number };

  constructor(room: Room, opts: { clock: Clock; flushMs: number; wideFlushMs: number }) {
    this.room = room;
    this.opts = opts;
    room.onChange((c) => this.mark(c));
  }

  mark(c: Change): void {
    if (c.all) this.dirtyAll = true;
    for (const id of c.players) this.dirtyPlayers.add(id);
    this.wideDirty = true;
    this.schedule(this.opts.flushMs);
  }

  private schedule(ms: number): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, ms);
  }

  private standingsNow(): Standing[] | null {
    const resolved = this.room.state.engine.history.length;
    const key = resolved * 1e6 + this.room.state.engine.forfeits.length * 1e3 + this.room.state.engine.disqualified.length;
    if (this.standings.seq !== key) this.standings = { seq: key, value: computeStandings(this.room) };
    return this.standings.value;
  }

  /** Push fresh views to clients whose view may have changed. */
  flush(force = false): void {
    const now = this.opts.clock.now();
    const wideDue = force || (this.wideDirty && now - this.lastWide >= this.opts.wideFlushMs);
    const standings = this.standingsNow();
    // The monitor and console views are the same for every screen of a kind, so each is built once per push.
    const shared: { host?: Wire | null; facilitator?: Wire | null } = {};
    const wide = (role: "host" | "facilitator"): Wire | null =>
      (shared[role] ??= wire(role === "host" ? hostView(this.room, standings, now) : facilitatorView(this.room, standings, now), now));
    for (const c of this.clients) {
      const a = c.audience;
      if (a.role === "player") {
        if (!force && !this.dirtyAll && !this.dirtyPlayers.has(a.playerId)) continue;
        this.emit(c, wire(playerView(this.room, a.playerId, standings, now), now));
      } else if (wideDue) {
        this.emit(c, wide(a.role));
      }
    }
    this.dirtyAll = false;
    this.dirtyPlayers.clear();
    if (wideDue) {
      this.wideDirty = false;
      this.lastWide = now;
    } else if (this.wideDirty) this.schedule(this.opts.wideFlushMs);
  }

  sendTo(c: Client): void {
    const now = this.opts.clock.now();
    const standings = this.standingsNow();
    const a = c.audience;
    c.last = "";
    this.emit(c, wire(a.role === "player" ? playerView(this.room, a.playerId, standings, now) : a.role === "host" ? hostView(this.room, standings, now) : facilitatorView(this.room, standings, now), now));
  }

  /** Send a view unless the client already has the same one. */
  private emit(c: Client, w: Wire | null): void {
    if (!w || w.key === c.last) return;
    c.last = w.key;
    c.socket.emit("view", w.view);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}


const isPlan = (x: unknown): x is SessionPlan =>
  typeof x === "object" && x !== null && typeof (x as SessionPlan).name === "string" && Array.isArray((x as SessionPlan).rounds) && typeof (x as SessionPlan).preset === "string";

export interface StopOutServer {
  app: FastifyInstance;
  io: IOServer;
  rooms: Map<string, Room>;
  close(): Promise<void>;
}

/** Build the HTTP and socket server over a store; rooms in the store are recovered first. */
export async function buildServer(opts: ServerOptions): Promise<StopOutServer> {
  const clock = opts.clock ?? realClock;
  const data = dataAccess(opts.dataDir);
  const deps = {
    store: opts.store,
    clock,
    loadEpisode: data.loadEpisode,
    onError: opts.onRoomError ?? ((err: unknown, room: Room) => console.error(`room ${room.state.roomCode}: phase change failed`, err)),
  };
  const rooms = new Map<string, Room>();
  const hubs = new Map<string, Hub>();
  const hubOpts = { clock, flushMs: opts.flushMs ?? 50, wideFlushMs: opts.wideFlushMs ?? 250 };
  const add = (room: Room) => {
    rooms.set(room.state.roomCode, room);
    hubs.set(room.state.roomCode, new Hub(room, hubOpts));
  };
  for (const r of opts.store.rooms()) add(Room.restore(deps, r.roomId, opts.store.load(r.roomId)));

  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 2 * 1024 * 1024 });
  app.addContentTypeParser("text/csv", { parseAs: "string" }, (_req, body, done) => done(null, body));

  const roomFor = (code: unknown): Room | null => (typeof code === "string" ? (rooms.get(code.toUpperCase()) ?? null) : null);
  const reply = <T extends object>(r: Result<T>, res: { code(n: number): unknown }) => {
    if (!r.ok) res.code(400);
    return r;
  };

  // Every response: no sniffing, no framing, no referrer, and the web client limited to this origin.
  app.addHook("onSend", async (_req, res, payload) => {
    res.header("x-content-type-options", "nosniff");
    res.header("referrer-policy", "no-referrer");
    res.header("x-frame-options", "DENY");
    res.header(
      "content-security-policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    return payload;
  });

  const adminHash = opts.adminKey ? sha256(opts.adminKey) : null;
  const organizer = (req: { headers: Record<string, unknown> }) => {
    if (!adminHash) return true;
    const k = req.headers["x-stopout-admin"];
    return typeof k === "string" && k.length <= 256 && sameHash(sha256(k), adminHash);
  };
  const denied = (res: { code(n: number): unknown }) => {
    res.code(401);
    return { ok: false, error: "organizer key required", needsOrganizerKey: true };
  };
  const maxOpenRooms = opts.maxOpenRooms ?? 100;
  // A preflight plays whole bot sessions, so only one runs at a time.
  let preflightRunning = false;

  app.get("/healthz", async () => ({ ok: true, rooms: rooms.size }));

  // Whether this server asks for the organizer key, so the plan editor can show its field.
  app.get("/api/organizer", async () => ({ ok: true, keyRequired: adminHash !== null }));

  app.post("/api/plans/check", async (req, res) => {
    const body = req.body as { plan?: unknown; players?: unknown; preflight?: unknown };
    if (!isPlan(body?.plan)) return reply({ ok: false, error: "a plan needs a name, a preset, and rounds" }, res);
    const check = validatePlan(body.plan, data.planContext());
    const players = typeof body.players === "number" && Number.isFinite(body.players) ? Math.min(SESSION_LIMITS.maxPlayers, Math.max(SESSION_LIMITS.minPlayers, Math.round(body.players))) : 30;
    if (body.preflight !== true || check.errors.length > 0) return { ok: true, ...check, preflight: null };
    if (!organizer(req)) return denied(res);
    if (preflightRunning) {
      res.code(429);
      return { ok: false, error: "a preflight is already running; try again in a minute" };
    }
    preflightRunning = true;
    try {
      return { ok: true, ...check, preflight: await runPreflight(body.plan, players, opts.dataDir) };
    } catch (err) {
      res.code(500);
      return { ok: false, error: `preflight failed: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      preflightRunning = false;
    }
  });

  // What a plan editor may reference: the curated episodes built so far and the reserved practice windows.
  app.get("/api/plans/context", async () => ({ ok: true, ...data.planContext() }));

  app.post("/api/plans/csv", async (req) => {
    const text = typeof req.body === "string" ? req.body : String((req.body as { csv?: unknown })?.csv ?? "");
    return { ok: true, ...parseMarketCsv(text) };
  });

  app.post("/api/rooms", async (req, res) => {
    if (!organizer(req)) return denied(res);
    if ([...rooms.values()].filter((r) => r.state.phase !== "final").length >= maxOpenRooms) {
      res.code(503);
      return { ok: false, error: "this server has too many open rooms; finish or remove one first" };
    }
    const body = req.body as { plan?: unknown; seed?: unknown; autoApprove?: unknown; timeScale?: unknown };
    if (!isPlan(body?.plan)) return reply({ ok: false, error: "a plan needs a name, a preset, and rounds" }, res);
    const check = validatePlan(body.plan, data.planContext());
    if (check.errors.length) return reply({ ok: false, error: check.errors.join("; ") }, res);
    const timeScale = opts.allowTimeScale && typeof body.timeScale === "number" && body.timeScale > 0 && body.timeScale <= 1 ? body.timeScale : 1;
    const { room, facilitatorKey, hostKey } = Room.create(deps, {
      plan: resolvePlan(body.plan),
      ...(typeof body.seed === "string" ? { seed: body.seed } : {}),
      autoApprove: body.autoApprove === true,
      timeScale,
    });
    add(room);
    return { ok: true, roomCode: room.state.roomCode, facilitatorKey, hostKey, warnings: check.warnings };
  });

  app.get("/api/rooms/:code", async (req, res) => {
    const room = roomFor((req.params as { code: string }).code);
    if (!room) return reply({ ok: false, error: "no such room" }, res);
    const s = room.state;
    return { ok: true, code: s.roomCode, name: s.engine.plan?.name ?? "", format: s.engine.format, phase: s.phase, registrationOpen: !s.registrationClosed };
  });

  app.post("/api/rooms/:code/join", async (req, res) => {
    const room = roomFor((req.params as { code: string }).code);
    if (!room) return reply({ ok: false, error: "no such room" }, res);
    const body = (req.body ?? {}) as { name?: unknown; deviceId?: unknown; team?: unknown; cid?: unknown };
    return reply(room.once("join", body.cid, () => room.join({ name: body.name, deviceId: body.deviceId, team: body.team })), res);
  });

  const facilitatorOnly = (req: { headers: Record<string, unknown>; params: unknown }) => {
    const room = roomFor((req.params as { code: string }).code);
    return room && room.checkKey("facilitator", req.headers["x-stopout-key"]) ? room : null;
  };

  app.get("/api/rooms/:code/log", async (req, res) => {
    const room = facilitatorOnly(req);
    if (!room) return reply({ ok: false, error: "facilitator key required" }, res);
    return { ok: true, events: opts.store.load(room.state.roomId) };
  });

  app.get("/api/rooms/:code/replay", async (req, res) => {
    const room = facilitatorOnly(req);
    if (!room) return reply({ ok: false, error: "facilitator key required" }, res);
    return { ok: true, mismatches: room.replayCheck() };
  });

  app.get("/api/rooms/:code/export/:file", async (req, res) => {
    const room = facilitatorOnly(req);
    if (!room) return reply({ ok: false, error: "facilitator key required" }, res);
    const file = (req.params as { file: string }).file;
    const csv = file === "results.csv" ? resultsCsv(room, computeStandings(room)) : file === "auctions.csv" ? auctionsCsv(room) : null;
    if (csv === null) return reply({ ok: false, error: "unknown export" }, res);
    res.header("content-type", "text/csv; charset=utf-8");
    res.header("content-disposition", `attachment; filename="${room.state.roomCode}-${file}"`);
    return csv;
  });

  // The web client: files from its build, and index.html for every other page path.
  const web = opts.webDir && existsSync(join(opts.webDir, "index.html")) ? opts.webDir : null;
  if (web) {
    const root = normalize(web + sep);
    const index = readFileSync(join(web, "index.html"));
    app.setNotFoundHandler((req, res) => {
      if (req.method !== "GET" || req.url.startsWith("/api/")) return res.code(404).send({ ok: false, error: "not found" });
      let decoded: string;
      try {
        decoded = decodeURIComponent(req.url.split("?")[0]!);
      } catch {
        return res.code(400).send({ ok: false, error: "bad path" });
      }
      const path = normalize(join(root, decoded));
      if (path.startsWith(root) && existsSync(path) && statSync(path).isFile()) {
        res.header("content-type", MIME[extname(path)] ?? "application/octet-stream");
        // Built assets carry a content hash in their names, so they never change.
        if (path.includes(`${sep}assets${sep}`)) res.header("cache-control", "public, max-age=31536000, immutable");
        return res.send(readFileSync(path));
      }
      res.header("content-type", MIME[".html"]!);
      res.header("cache-control", "no-cache");
      return res.send(index);
    });
  }

  await app.ready();
  const io = new IOServer(app.server, {
    cors: { origin: true },
    pingInterval: 10_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 64 * 1024,
    transports: ["websocket", "polling"],
  });

  io.use((socket, next) => {
    const a = (socket.handshake.auth ?? {}) as { room?: unknown; role?: unknown; token?: unknown; key?: unknown; deviceId?: unknown };
    const room = roomFor(a.room);
    if (!room) return next(new Error("no such room"));
    let audience: Audience;
    if (a.role === "player") {
      const r = room.authenticate(a.token, a.deviceId);
      if (!r.ok) return next(new Error(r.error));
      audience = { role: "player", playerId: r.playerId };
    } else if (a.role === "host" || a.role === "spectator") {
      if (!room.checkKey("host", a.key)) return next(new Error("host key required"));
      audience = { role: "host" };
    } else if (a.role === "facilitator") {
      if (!room.checkKey("facilitator", a.key)) return next(new Error("facilitator key required"));
      audience = { role: "facilitator" };
    } else return next(new Error("unknown role"));
    socket.data = { code: room.state.roomCode, audience };
    next();
  });

  io.on("connection", (socket) => {
    const { code, audience } = socket.data as { code: string; audience: Audience };
    const room = rooms.get(code)!;
    const hub = hubs.get(code)!;
    const client: Client = { socket, audience, last: "", tokens: COMMANDS_PER_SECOND, refill: clock.now() };
    hub.clients.add(client);
    if (audience.role === "player") room.connected(audience.playerId, 1);
    hub.sendTo(client);

    socket.on("cmd", (msg: unknown, ack: unknown) => {
      const done = typeof ack === "function" ? (ack as (r: unknown) => void) : () => undefined;
      const now = clock.now();
      client.tokens = Math.min(COMMANDS_PER_SECOND, client.tokens + ((now - client.refill) / 1000) * COMMANDS_PER_SECOND);
      client.refill = now;
      if (client.tokens < 1) return done({ ok: false, error: "too many commands; slow down" });
      client.tokens -= 1;
      if (typeof msg !== "object" || msg === null) return done({ ok: false, error: "malformed command" });
      const m = msg as Record<string, unknown> & { type?: unknown; cid?: unknown };
      const who = audience.role === "player" ? audience.playerId : audience.role;
      try {
        done(room.once(who, m.cid, () => dispatch(room, audience, m)));
      } catch (err) {
        app.log.error(err);
        done({ ok: false, error: "the server could not process that command" });
      }
    });

    socket.on("disconnect", () => {
      hub.clients.delete(client);
      if (audience.role === "player") room.connected(audience.playerId, -1);
    });
  });

  return {
    app,
    io,
    rooms,
    async close() {
      for (const h of hubs.values()) h.dispose();
      for (const r of rooms.values()) r.dispose();
      io.close();
      await app.close();
    },
  };
}

function dispatch(room: Room, a: Audience, m: Record<string, unknown>): Result<object> {
  if (a.role === "player") {
    const id = a.playerId;
    switch (m.type) {
      case "allocation":
        return room.submitAllocation(id, m.weights);
      case "attest":
        return room.attest(id);
      case "memberForecast":
        return room.submitMemberForecast(id, m.lower, m.upper);
      case "fundForecast":
        return room.submitFundForecast(id, m.lower, m.upper);
      case "moveCapital":
        return room.moveCapital(id, m.moves);
      case "tagBank":
        return room.tagBank(id, m.tag);
      case "bid":
        return room.submitBid(id, m.bid);
      case "assign":
        return room.assignAward(id, m.byMember);
    }
    return { ok: false, error: `unknown command ${String(m.type)}` };
  }
  if (a.role === "facilitator") {
    switch (m.type) {
      case "approve":
        return room.setStatus(m.ids, "approved");
      case "reject":
        return room.setStatus(m.ids, "rejected");
      case "closeRegistration":
        return room.closeRegistration(m.overrides ?? {});
      case "start":
        return room.start();
      case "next":
        return room.next();
      case "pause":
        return room.pause();
      case "resume":
        return room.resume();
      case "extend":
        return room.extend(m.seconds);
      case "sanction":
        return room.sanction(m);
      case "reviewFlag":
        return room.reviewFlag(m);
      case "confirmAwards":
        return room.confirmAwards();
      case "announce":
        return room.announce(m.text);
      case "reviewDevice":
        return room.reviewDevice(m.playerId, m.deviceId, m.approved);
    }
    return { ok: false, error: `unknown command ${String(m.type)}` };
  }
  return { ok: false, error: "this screen is read-only" };
}
