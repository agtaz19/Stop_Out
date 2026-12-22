/**
 * Open the built prep kit from disk in a browser with the network off, run
 * a sandbox round, and fail on any console error, any network request, a
 * missing font, or a page wider than a phone:
 *
 *   pnpm --filter @stop-out/prep build && pnpm --filter @stop-out/prep check
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const file = join(fileURLToPath(new URL("..", import.meta.url)), "dist", "Stop_Out-Desk_Prep_Kit.html");
const url = `file://${file}`;
const failures: string[] = [];
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, offline: true });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && failures.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => failures.push(`page error: ${e.message}`));
  page.on("request", (r) => !/^(data|file):/.test(r.url()) && failures.push(`network request: ${r.url()}`));
  await page.goto(url);
  await page.waitForSelector("#sandbox");
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return ["Inter", "IBM Plex Mono", "Sora"].filter((f) => !document.fonts.check(`16px "${f}"`));
  });
  if (fonts.length) failures.push(`fonts not loaded: ${fonts.join(", ")}`);
  if ((await page.locator(".example").count()) !== 7) failures.push("expected seven worked examples");

  await page.getByLabel("Practice window").selectOption("selloff");
  const weights = page.locator("#sandbox .row-field input");
  await weights.nth(0).fill("30");
  await weights.nth(1).fill("250");
  await page.getByRole("button", { name: "Run the round" }).click();
  await page.waitForSelector(".results .stats", { timeout: 5000 });
  const rank = await page.locator(".results .stat").filter({ hasText: "Rank" }).innerText();
  if (!/of 41/.test(rank)) failures.push(`unexpected rank text: ${rank}`);

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(url);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 0) failures.push(`page scrolls sideways at phone width by ${overflow}px`);
} finally {
  await browser.close();
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("prep kit check passed");
