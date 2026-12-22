/**
 * Build the desk prep kit as one self-contained HTML file:
 *
 *   pnpm --filter @stop-out/prep build
 *
 * Vite bundles the page with fonts inlined as data URIs; this script then
 * folds the bundle's script and stylesheet into the HTML, so the file opens
 * from disk (file://), from an email attachment, or from a USB stick with
 * no network and nothing to install.
 */
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
export const KIT_FILE = "Stop_Out-Desk_Prep_Kit.html";

await build({ root, configFile: join(root, "vite.config.ts"), logLevel: "warn" });

let html = readFileSync(join(dist, "index.html"), "utf8");
const assets = join(dist, "assets");
const files = readdirSync(assets);
const read = (rel: string) => readFileSync(join(dist, rel.replace(/^\.\//, "")), "utf8");

html = html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/g, (_, src: string) => {
  const js = read(src).replace(/<\/script/gi, "<\\/script");
  return `<script type="module">${js}</script>`;
});
html = html.replace(/<link rel="stylesheet" crossorigin href="([^"]+)">/g, (_, href: string) => `<style>${read(href)}</style>`);
if (/(src|href)="\.\/assets\//.test(html)) throw new Error("an asset was left outside the page");

const out = join(dist, KIT_FILE);
writeFileSync(out, html);
rmSync(join(dist, "index.html"));
for (const f of files) rmSync(join(assets, f));
rmSync(assets, { recursive: true });
console.log(`${out} (${(statSync(out).size / 1024).toFixed(0)} KB)`);
