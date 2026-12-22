/**
 * Redline a statement against the prior one, for a briefing:
 *
 *   pnpm --filter @stop-out/content redline -- prior.txt current.txt
 *
 * Prints the current statement in the briefing markup, with {-deleted-} and
 * {+inserted+} words, and a count of changes on stderr. Paste the output
 * under the briefing's title in the plan editor.
 */
import { readFileSync } from "node:fs";
import { redline } from "../src/redline.ts";

const [prior, current] = process.argv.slice(2).filter((a) => a !== "--");
if (!prior || !current) {
  console.error("usage: redline <prior statement file> <current statement file>");
  process.exit(2);
}
const out = redline(readFileSync(prior, "utf8"), readFileSync(current, "utf8"));
console.log(out.text);
console.error(`${out.stats.deleted} words deleted, ${out.stats.inserted} inserted, ${out.stats.unchanged} unchanged`);
