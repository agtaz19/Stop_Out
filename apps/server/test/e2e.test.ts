import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runHeadless } from "../scripts/headless.ts";

describe("a full session over sockets", () => {
  it("plays 30 bots through every phase, survives a server restart, and replays exactly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stopout-e2e-"));
    try {
      const r = await runHeadless({ players: 30, rounds: 5, timeScale: 0.003, seed: "e2e-1", db: join(dir, "log.sqlite"), restartAfterRound: 2 });
      expect(r.restarted).toBe(true);
      expect(r.botErrors).toEqual([]);
      expect(r.replayMismatches).toBe(0);
      expect(r.top.length).toBeGreaterThan(0);
      expect(r.funds).toBeGreaterThanOrEqual(8);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
