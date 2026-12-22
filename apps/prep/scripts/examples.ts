/**
 * Print the seven worked examples as plain text, with every number
 * computed by the engine:
 *
 *   pnpm --filter @stop-out/prep examples
 */
import { workedExamples } from "../src/examples.ts";
import { printTable } from "../src/text.ts";

for (const e of workedExamples()) {
  console.log(`\n${e.title.toUpperCase()}\n`);
  console.log(e.question, "\n");
  for (const s of e.setup) console.log(s);
  for (const t of e.tables) {
    console.log("");
    if (t.caption) console.log(t.caption);
    printTable(t.head, t.rows);
  }
  console.log("");
  e.steps.forEach((s, i) => console.log(`${i + 1}. ${s}`));
  console.log(`\nTake from it: ${e.takeaway}`);
}
