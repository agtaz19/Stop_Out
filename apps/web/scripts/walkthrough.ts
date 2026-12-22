/**
 * A full session through the real server and the built web client: one
 * player on a phone-sized browser, bots on the other seats, the shared
 * monitor at 1600 x 900, and the console at 1440 wide. The facilitator
 * advances each phase, and every screen is captured at every phase.
 *
 *   pnpm --filter @stop-out/web build
 *   node apps/web/scripts/walkthrough.ts [outDir]
 *
 * Needs Chromium for Playwright 1.63 (npx playwright install chromium).
 * Exits non-zero on any failed step, browser error, bot error, or replay mismatch.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SessionPlan } from "@stop-out/engine";
import { chromium } from "playwright";
import { BotPlayer, FacilitatorClient } from "../../server/scripts/botClient.ts";
import { fictionalPlan } from "../../server/scripts/headless.ts";
import { buildServer } from "../../server/src/server.ts";
import { EventStore } from "../../server/src/store.ts";


const out = resolve(process.argv[2] ?? "walkthrough");
mkdirSync(out, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failures: string[] = [];

const BRIEFING = `## CONSUMER PRICE INDEX · RELEASE
# Table A. Percent changes in CPI for All Urban Consumers (CPI-U), U.S. city average
| Seasonally adjusted, from preceding month | Month 1 | Month 2 | **This release** | 12-mo. |
|---|---|---|---|---|
| **All items** | 0.2 | 0.3 | 0.4 | 3.8 |
| Food | 0.2 | 0.1 | 0.2 | 2.9 |
| Energy | -0.8 | 0.9 | 1.2 | 4.6 |
| **All items less food and energy** | 0.3 | 0.3 | 0.4 | 4.1 |
| Shelter | 0.4 | 0.4 | 0.5 | 5.7 |
| Services less energy services | 0.4 | 0.5 | 0.5 | 5.3 |
Consensus going in: all items 0.3, core 0.3. Dates withheld.`;

function plan(): SessionPlan {
  const p = fictionalPlan(30, 4, "walkthrough");
  p.name = "Club session 3";
  p.rounds = p.rounds.map((r, i) => ({
    ...r,
    auction: {},
    ...(i === 0
      ? { briefing: BRIEFING, debrief: "Core 0.4 against 0.3 expected. The market priced more hikes, and the long end added term premium on top." }
      : { briefing: `## ROUND ${i + 1}\n# Market update\nNo scheduled release. Read the curve and the VIX.` }),
  }));
  // Long timers so the facilitator moves each phase by hand; a short debrief so the leaderboard half shows.
  p.overrides = {
    format: "hybrid",
    timersSeconds: { briefing: 600, privateForecast: 600, huddle: 600, auctionBidding: 600, trading: 600, forecast: 600, debrief: 24 },
    leaderboardAfterRounds: [1, 2, 3],
  };
  return p;
}

async function main() {
  const webDir = resolve(new URL("../dist", import.meta.url).pathname);
  const server = await buildServer({ store: new EventStore(":memory:"), webDir, flushMs: 30, wideFlushMs: 120 });
  const url = (await server.app.listen({ port: 0, host: "127.0.0.1" })).replace("127.0.0.1", "localhost");
  const created = (await (await fetch(`${url}/api/rooms`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ plan: plan(), seed: "walkthrough", autoApprove: true }) })).json()) as {
    ok: boolean;
    error?: string;
    roomCode: string;
    facilitatorKey: string;
    hostKey: string;
  };
  if (!created.ok) throw new Error(created.error);
  const code = created.roomCode;

  const browser = await chromium.launch();
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const monCtx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  const conCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const phone = await phoneCtx.newPage();
  const monitor = await monCtx.newPage();
  const consolePage = await conCtx.newPage();
  for (const [name, page] of [["phone", phone], ["monitor", monitor], ["console", consolePage]] as const) {
    page.on("pageerror", (e) => failures.push(`${name} page error: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && failures.push(`${name} console error: ${m.text()}`));
  }
  const shot = async (page: typeof phone, name: string, full = false) => {
    await sleep(350);
    await page.screenshot({ path: join(out, `${name}.png`), fullPage: full });
  };
  const step = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      failures.push(`${label}: ${(e as Error).message.split("\n")[0]}`);
    }
  };

  await monitor.goto(`${url}/host/${code}#key=${encodeURIComponent(created.hostKey)}`);
  await consolePage.goto(`${url}/console/${code}#key=${encodeURIComponent(created.facilitatorKey)}&host=${encodeURIComponent(created.hostKey)}`);

  // The browser player creates a team; two bots join it; 27 more bots fill the room.
  await phone.goto(`${url}/join/${code}`);
  await phone.getByLabel("Display name (shown on the leaderboard)").fill("Jordan K.");
  await phone.getByRole("button", { name: "New team" }).click();
  await phone.getByLabel("Team name").fill("Fund 07");
  await shot(phone, "01-phone-join");
  await phone.getByRole("button", { name: "Join", exact: true }).click();
  await phone.getByText("Teammates join with this code").waitFor();
  const teamCode = (await phone.locator(".callout .num").textContent())?.trim() ?? "";
  const bots: BotPlayer[] = [];
  const add = async (o: ConstructorParameters<typeof BotPlayer>[0]) => {
    const b = new BotPlayer(o);
    await b.join();
    await b.connect();
    bots.push(b);
    return b;
  };
  for (const name of ["Ana R.", "Theo M."]) await add({ url, code, name, team: { code: teamCode }, strategy: "momentum", seed: name });
  const strategies = ["passive", "momentum", "carry", "random", "informed", "gambler"] as const;
  let lead: BotPlayer | null = null;
  for (let i = 0; i < 27; i += 1) {
    const base = { url, code, name: `Player ${i + 1}`, strategy: strategies[i % strategies.length]!, seed: `b${i}` };
    // Five teams of three, then solo players.
    if (i < 15 && i % 3 === 0) lead = await add({ ...base, team: { create: `Desk ${i / 3 + 1}` } });
    else if (i < 15) await add({ ...base, team: { code: lead!.teamCode! } });
    else await add(base);
  }
  await shot(phone, "02-phone-lobby");
  await step("attestation", async () => {
    await phone.getByRole("button", { name: "I accept" }).click();
    await phone.getByText("You accepted the rules.").waitFor({ timeout: 4000 });
  });
  await shot(monitor, "03-monitor-lobby");
  await shot(consolePage, "04-console-lobby", true);

  const fac = new FacilitatorClient(url, code, created.facilitatorKey);
  await fac.connect();
  const close = await fac.cmd("closeRegistration", { overrides: { T1: { role: "pension", tier: "mid" } } });
  if (!close.ok) throw new Error(`close: ${close.error}`);
  await sleep(300);
  await step("fund card", async () => {
    await phone.getByRole("button", { name: "Open fund card" }).first().click();
    await shot(phone, "05-phone-fundcard", true);
    await phone.getByRole("button", { name: "Got it" }).click();
  });

  const next = async (phase: string) => {
    const r = await fac.cmd(fac.view.room?.phase === "lobby" ? "start" : "next");
    if (!r.ok) throw new Error(`advance to ${phase}: ${r.error}`);
    await fac.waitFor(phase, 10_000);
    await sleep(500);
  };
  const deskHead = () => phone.getByText("You are desk head this round.").isVisible();

  for (let round = 1; round <= 4; round += 1) {
    const tag = `r${round}`;
    await next("briefing");
    if (round === 1) {
      await shot(phone, `10-${tag}-phone-briefing`, true);
      await shot(monitor, `11-${tag}-monitor-briefing`);
    }
    await next("privateForecast");
    await step(`${tag} private forecast`, async () => {
      await phone.getByLabel("Low").fill("4.10");
      await phone.getByLabel("High").fill("4.55");
      await phone.getByLabel("High").blur();
      await phone.getByRole("button", { name: "Lock my forecast" }).click();
      await phone.getByText(/^Saved/).waitFor({ timeout: 3000 });
    });
    if (round === 1) await shot(phone, `12-${tag}-phone-forecast`);
    await next("huddle");
    const head = await deskHead();
    if (round === 1 || head) {
      await shot(phone, `13-${tag}-phone-huddle${head ? "-deskhead" : ""}`, true);
      if (round === 1) await shot(monitor, `14-${tag}-monitor-huddle`);
    }
    await next("auctionBidding");
    if (head) {
      await step(`${tag} bids`, async () => {
        const wi = await phone.locator(".stats .v").nth(1).textContent();
        const w = Number(wi?.replace("%", ""));
        await phone.getByLabel("Bid 1 yield").fill((w - 0.002).toFixed(3));
        await phone.getByLabel("Bid 1 size").fill("8");
        await phone.getByLabel("Bid 2 yield").fill((w + 0.01).toFixed(3));
        await phone.getByLabel("Bid 2 size").fill("6");
        await shot(phone, `15-${tag}-phone-auction-deskhead`, true);
        await phone.getByRole("button", { name: /Submit bids/ }).click();
        await phone.getByText(/Bids submitted/).waitFor({ timeout: 3000 });
      });
    } else if (round === 1) await shot(phone, `15-${tag}-phone-auction`);
    if (round === 1) await shot(monitor, `16-${tag}-monitor-auction-open`);
    await next("trading");
    await step(`${tag} trading`, async () => {
      // Type the targets, then nudge with the steppers, as a player would.
      await phone.getByLabel("10y Treasury weight, percent").fill("40");
      await phone.getByLabel("10y Treasury weight, percent").press("Tab");
      await phone.getByLabel("30y Treasury weight, percent").fill("15");
      await phone.getByLabel("30y Treasury weight, percent").press("Tab");
      await phone.getByRole("button", { name: "Increase 10y Treasury" }).click();
      await phone.getByRole("button", { name: "Increase 2y Treasury" }).click();
      await sleep(1600); // autosave
      await phone.getByText(/Draft saved|Submitted/).first().waitFor({ timeout: 4000 });
    });
    if (round === 1 || head) await shot(phone, `17-${tag}-phone-trading`, true);
    if (round === 1) {
      await shot(monitor, `18-${tag}-monitor-auction-results`);
      await shot(consolePage, `19-${tag}-console-trading`, true);
    }
    await next("forecast");
    if (head) {
      await step(`${tag} fund forecast`, async () => {
        await phone.getByLabel("Low").fill("4.05");
        await phone.getByLabel("High").fill("4.60");
        await phone.getByLabel("High").blur();
        await phone.getByRole("button", { name: "Submit fund forecast" }).click();
        await phone.getByText(/^Saved/).waitFor({ timeout: 3000 });
        await shot(phone, `20-${tag}-phone-fundforecast-deskhead`);
      });
    }
    if (round === 1) await shot(monitor, `21-${tag}-monitor-forecast`);
    await next("debrief");
    await sleep(800);
    if (round <= 2) {
      await shot(phone, `22-${tag}-phone-results`, true);
      await shot(monitor, `23-${tag}-monitor-resolve`);
    }
    if (round < 4) {
      if (round === 1) {
        await sleep(13_000); // the leaderboard takes the second half of the debrief
        await shot(monitor, `24-${tag}-monitor-leaderboard`);
        await shot(phone, `25-${tag}-phone-results-board`, true);
      }
    }
  }
  await fac.cmd("next");
  await fac.waitFor("final", 60_000);
  await sleep(800);
  await shot(phone, "30-phone-final", true);
  await shot(monitor, "31-monitor-final");
  await shot(consolePage, "32-console-final", true);

  // Reload: the seat survives, and the view comes back.
  await step("reload keeps the seat", async () => {
    await phone.reload();
    await phone.getByText("The rounds, revealed").waitFor({ timeout: 5000 });
  });

  for (const b of bots) for (const e of b.errors) failures.push(`bot ${b.opts.name}: ${e}`);
  const replay = (await (await fetch(`${url}/api/rooms/${code}/replay`, { headers: { "x-stopout-key": created.facilitatorKey } })).json()) as { mismatches: unknown[] };
  if (replay.mismatches.length) failures.push(`replay mismatches: ${replay.mismatches.length}`);

  for (const b of bots) b.close();
  fac.close();
  await browser.close();
  await server.close();
  console.log(`screens in ${out}`);
  if (failures.length) {
    console.error(`${failures.length} failures:\n${failures.join("\n")}`);
    process.exit(1);
  }
  console.log("walkthrough passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
