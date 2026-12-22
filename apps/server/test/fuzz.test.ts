import { createRng, type Rng, resolvePlan } from "@stop-out/engine";
import { io } from "socket.io-client";
import { describe, expect, it } from "vitest";
import { fictionalPlan } from "../scripts/headless.ts";
import { ManualClock } from "../src/clock.ts";
import { type Result, Room } from "../src/room.ts";
import { buildServer } from "../src/server.ts";
import { EventStore } from "../src/store.ts";
import { facilitatorView, hostView, playerView } from "../src/views.ts";

/**
 * Hostile input: every command a phone or console can send, with payloads
 * drawn from values a broken or malicious client might send. The room must
 * answer each with ok or an error, never throw, and its log must still
 * replay to the same state.
 */
function hostile(rng: Rng, depth = 0): unknown {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng.next() * xs.length)]!;
  const atoms: unknown[] = [
    undefined,
    null,
    true,
    0,
    -0,
    1,
    -1,
    0.5,
    1e308,
    -1e308,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MIN_VALUE,
    2 ** 53 + 1,
    "",
    " ",
    "P1",
    "F1",
    "<script>alert(1)</script>",
    "=HYPERLINK(\"x\")",
    "x".repeat(10_000),
    "\u0000\u202e",
    "__proto__",
    "constructor",
    "competitive",
    "noncompetitive",
    "afs",
    "htm",
    "warning",
    "disqualify",
    "dismissed",
    "upheld",
  ];
  const r = rng.next();
  if (depth > 2 || r < 0.55) return pick(atoms);
  if (r < 0.75) return Array.from({ length: Math.floor(rng.next() * 4) }, () => hostile(rng, depth + 1));
  const keys = ["w2", "w10", "w30", "equityFutures", "steepener", "from", "to", "amount", "mode", "size", "bids", "yield", "fundId", "__proto__", "constructor", "prototype"];
  const o: Record<string, unknown> = {};
  for (let i = Math.floor(rng.next() * 5); i > 0; i -= 1) o[pick(keys)] = hostile(rng, depth + 1);
  return o;
}

type Step = (room: Room, rng: Rng, players: string[]) => Result<object>;

const PLAYER: Step[] = [
  (room, rng, ps) => room.submitAllocation(ps[Math.floor(rng.next() * ps.length)]!, hostile(rng)),
  (room, rng, ps) => room.submitMemberForecast(ps[Math.floor(rng.next() * ps.length)]!, hostile(rng), hostile(rng)),
  (room, rng, ps) => room.submitFundForecast(ps[Math.floor(rng.next() * ps.length)]!, hostile(rng), hostile(rng)),
  (room, rng, ps) => room.moveCapital(ps[Math.floor(rng.next() * ps.length)]!, hostile(rng)),
  (room, rng, ps) => room.tagBank(ps[Math.floor(rng.next() * ps.length)]!, hostile(rng)),
  (room, rng, ps) => room.submitBid(ps[Math.floor(rng.next() * ps.length)]!, hostile(rng)),
  (room, rng, ps) => room.assignAward(ps[Math.floor(rng.next() * ps.length)]!, hostile(rng)),
  (room, rng, ps) => room.attest(ps[Math.floor(rng.next() * ps.length)]!),
  (room, rng) => room.join({ name: hostile(rng), deviceId: hostile(rng), team: hostile(rng) }),
  (room, rng) => room.authenticate(hostile(rng), hostile(rng)),
];

const FACILITATOR: Step[] = [
  (room, rng) => room.setStatus(hostile(rng), rng.next() < 0.5 ? "approved" : "rejected"),
  (room, rng) => room.extend(hostile(rng)),
  (room, rng) => room.announce(hostile(rng)),
  (room, rng) => room.reviewDevice(hostile(rng), hostile(rng), hostile(rng)),
  (room, rng) => room.sanction(hostile(rng) as never),
  (room, rng) => room.reviewFlag(hostile(rng) as never),
  (room) => room.pause(),
  (room) => room.resume(),
];

function snapshot(room: Room) {
  const s = room.state;
  return JSON.stringify({ phase: s.phase, round: s.round, engine: s.engine, players: s.players, funds: s.funds, missed: s.missed, inactive: s.inactiveFunds, rounds: s.rounds });
}

describe("hostile commands", () => {
  for (const seed of ["fuzz-1", "fuzz-2", "fuzz-3"]) {
    it(`never throws, and the log still replays (${seed})`, () => {
      const store = new EventStore(":memory:");
      const clock = new ManualClock();
      const deps = { store, clock };
      const { room } = Room.create(deps, { plan: resolvePlan(fictionalPlan(10, 3, seed)), seed, autoApprove: true });
      const rng = createRng(seed);
      for (let i = 0; i < 10; i += 1) {
        const r = room.join({ name: `Player ${i}`, deviceId: `d${i}`, ...(i % 3 === 1 ? { team: { create: `Desk ${i}` } } : {}) });
        expect(r.ok).toBe(true);
      }
      const ids = [...Object.keys(room.state.players), "P999", "__proto__", ""];
      for (const bad of [{ "solo:P1": null }, { "solo:P1": 5 }, { "solo:P1": { role: "king" } }, JSON.parse('{"__proto__":{"role":"bank"}}'), { constructor: {} }]) {
        expect(room.closeRegistration(bad as never).ok).toBe(false);
      }
      expect(room.closeRegistration(hostile(rng) as never).ok === true || room.closeRegistration().ok).toBe(true);
      expect(room.start().ok).toBe(true);
      let calls = 0;
      while (room.state.phase !== "final" && calls < 20_000) {
        for (let k = 0; k < 25; k += 1) {
          const steps = rng.next() < 0.85 ? PLAYER : FACILITATOR;
          const r = steps[Math.floor(rng.next() * steps.length)]!(room, rng, ids);
          expect(typeof r.ok).toBe("boolean");
          if (!r.ok) expect(typeof r.error).toBe("string");
          calls += 1;
        }
        // Views for every audience must build at any point.
        expect(() => hostView(room, null, clock.now())).not.toThrow();
        expect(() => facilitatorView(room, null, clock.now())).not.toThrow();
        expect(() => playerView(room, "P1", null, clock.now())).not.toThrow();
        if (room.state.pausedRemainingMs !== null) room.resume();
        clock.fireNext();
      }
      expect(room.state.phase).toBe("final");
      expect(room.fault).toBeNull();
      expect(room.replayCheck()).toEqual([]);
      expect(snapshot(Room.restore(deps, room.state.roomId, store.load(room.state.roomId)))).toBe(snapshot(room));
      // Nothing a client sent reached the shared prototype.
      expect(({} as Record<string, unknown>).w10).toBeUndefined();
      expect(Object.keys(Object.prototype)).toEqual([]);
    }, 60_000);
  }
});

describe("hostile sockets and requests", () => {
  it("answers malformed handshakes, commands, and requests without falling over", async () => {
    const store = new EventStore(":memory:");
    const server = await buildServer({ store });
    const url = await server.app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const post = (path: string, body: string, type = "application/json") => fetch(`${url}${path}`, { method: "POST", headers: { "content-type": type }, body });
      for (const body of ["", "{", "null", "[]", '{"plan":1}', '{"plan":{"name":"x","preset":"standard","rounds":"no"}}', `{"x":"${"y".repeat(3 * 1024 * 1024)}"}`]) {
        const r = await post("/api/rooms", body);
        expect(r.status).toBeGreaterThanOrEqual(400);
        expect(r.status).toBeLessThan(500);
      }
      const created = (await (await post("/api/rooms", JSON.stringify({ plan: fictionalPlan(6, 3, "sock") }))).json()) as { roomCode: string; facilitatorKey: string };
      for (const body of ["{", '{"name":{"a":1}}', '{"name":"ok","deviceId":["x"]}', '{"name":"ok","deviceId":"d","team":{"code":{"$ne":1}}}']) {
        const r = await post(`/api/rooms/${created.roomCode}/join`, body);
        expect(r.status).toBe(400);
      }
      for (const path of ["/api/rooms/%E0%A4%A", "/api/rooms/ABCDEF", `/api/rooms/${created.roomCode}/log`, `/api/rooms/${created.roomCode}/export/..%2F..%2Fetc%2Fpasswd`]) {
        const r = await fetch(`${url}${path}`);
        expect(r.status).toBeLessThan(500);
      }

      // Handshakes with no room, a wrong key, or a forged token are refused.
      for (const auth of [{}, { room: created.roomCode }, { room: created.roomCode, role: "facilitator", key: "nope" }, { room: created.roomCode, role: "player", token: "forged", deviceId: "d" }, { room: { $gt: "" }, role: "host" }]) {
        const s = io(url, { auth, transports: ["websocket"], reconnection: false });
        const err = await new Promise<string>((res) => {
          s.once("connect", () => res("connected"));
          s.once("connect_error", (e) => res(e.message));
        });
        s.close();
        expect(err).not.toBe("connected");
      }

      // A real player sends junk commands; each gets an answer, and a flood is slowed.
      const joined = (await (await post(`/api/rooms/${created.roomCode}/join`, JSON.stringify({ name: "Fuzz", deviceId: "dev-1" }))).json()) as { token: string };
      const s = io(url, { auth: { room: created.roomCode, role: "player", token: joined.token, deviceId: "dev-1" }, transports: ["websocket"], reconnection: false });
      await new Promise<void>((res) => s.once("connect", () => res()));
      const ask = (msg: unknown) => new Promise<{ ok: boolean; error?: string }>((res) => s.timeout(2000).emit("cmd", msg, (err: unknown, r: { ok: boolean; error?: string }) => res(err ? { ok: false, error: "timeout" } : r)));
      const answers = [];
      for (const msg of [null, 1, "allocation", [], { type: "approve", ids: ["P1"] }, { type: "allocation", weights: { w10: "1" } }, { type: { toString: 1 } }, { type: "bid", bid: hostile(createRng("b")) }]) answers.push(await ask(msg));
      for (const a of answers) expect(a.ok).toBe(false);
      expect(answers.every((a) => a.error !== "timeout")).toBe(true);
      const flood = await Promise.all(Array.from({ length: 40 }, () => ask({ type: "attest" })));
      expect(flood.some((a) => /slow down/.test(a.error ?? ""))).toBe(true);
      s.close();

      const health = await fetch(`${url}/healthz`);
      expect((await health.json()) as { ok: boolean }).toMatchObject({ ok: true });
      expect(health.headers.get("x-content-type-options")).toBe("nosniff");
      expect(health.headers.get("content-security-policy")).toMatch(/frame-ancestors 'none'/);
      expect(health.headers.get("referrer-policy")).toBe("no-referrer");
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("organizer limits", () => {
  it("asks for the organizer key, caps open rooms, and runs one preflight at a time", async () => {
    const store = new EventStore(":memory:");
    const server = await buildServer({ store, adminKey: "organizer-secret", maxOpenRooms: 2 });
    const url = await server.app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const post = (path: string, body: unknown, key?: string) =>
        fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-stopout-admin": key } : {}) }, body: JSON.stringify(body) });
      expect(await (await fetch(`${url}/api/organizer`)).json()).toMatchObject({ keyRequired: true });
      const plan = fictionalPlan(6, 3, "org");
      for (const key of [undefined, "wrong", "organizer-secre", "x".repeat(10_000)]) {
        const r = await post("/api/rooms", { plan }, key);
        expect(r.status).toBe(401);
      }
      expect((await post("/api/rooms", { plan }, "organizer-secret")).status).toBe(200);
      expect((await post("/api/rooms", { plan }, "organizer-secret")).status).toBe(200);
      const third = await post("/api/rooms", { plan }, "organizer-secret");
      expect(third.status).toBe(503);

      // A plain check needs no key; a preflight does, and a second one waits its turn.
      expect((await post("/api/plans/check", { plan })).status).toBe(200);
      expect((await post("/api/plans/check", { plan, preflight: true })).status).toBe(401);
      const both = await Promise.all([1, 2].map(() => post("/api/plans/check", { plan, players: 6, preflight: true }, "organizer-secret")));
      expect(both.map((r) => r.status).sort()).toEqual([200, 429]);
    } finally {
      await server.close();
    }
  }, 120_000);

  it("refuses a join once the room holds the session maximum", () => {
    const { room } = Room.create({ store: new EventStore(":memory:"), clock: new ManualClock() }, { plan: resolvePlan(fictionalPlan(6, 3, "full")), seed: "full" });
    for (let i = 0; i < 1000; i += 1) expect(room.join({ name: `P ${i}`, deviceId: `d${i}` }).ok).toBe(true);
    const over = room.join({ name: "One more", deviceId: "d-over" });
    expect(over.ok).toBe(false);
    expect(over.ok ? "" : over.error).toMatch(/full/);
  });
});
