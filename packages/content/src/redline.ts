/**
 * A word-level redline of one statement against the prior one, written in
 * the briefing markup: {-deleted-} and {+inserted+}. Paragraphs are kept;
 * a change inside one stays in that paragraph.
 *
 * Words are compared exactly (case and punctuation count), which is how a
 * reader of FOMC statements wants them: "some further" against "further"
 * is a change worth seeing.
 */
const PARA = "\u00b6";

function tokens(text: string): string[] {
  const out: string[] = [];
  const paras = text.trim().split(/\r?\n\s*\r?\n/);
  paras.forEach((p, i) => {
    if (i > 0) out.push(PARA);
    for (const w of p.split(/\s+/)) if (w) out.push(w);
  });
  return out;
}

type Op = { op: "eq" | "del" | "ins"; word: string };

/** Longest common subsequence, then a walk that prefers deletions before insertions. */
function diff(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const L = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1)
      L[at(i, j)] = a[i] === b[j] ? L[at(i + 1, j + 1)]! + 1 : Math.max(L[at(i + 1, j)]!, L[at(i, j + 1)]!);
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ op: "eq", word: a[i]! });
      i += 1;
      j += 1;
    } else if (j >= m || (i < n && L[at(i + 1, j)]! >= L[at(i, j + 1)]!)) {
      ops.push({ op: "del", word: a[i]! });
      i += 1;
    } else {
      ops.push({ op: "ins", word: b[j]! });
      j += 1;
    }
  }
  return ops;
}

export interface RedlineStats {
  deleted: number;
  inserted: number;
  unchanged: number;
}

/** The new statement with its changes against the prior one marked. */
export function redline(prior: string, current: string): { text: string; stats: RedlineStats } {
  const ops = diff(tokens(prior), tokens(current));
  const stats: RedlineStats = { deleted: 0, inserted: 0, unchanged: 0 };
  const paras: string[][] = [[]];
  let run: { op: "del" | "ins"; words: string[] } | null = null;
  const flush = () => {
    if (run) paras[paras.length - 1]!.push(`{${run.op === "del" ? "-" : "+"}${run.words.join(" ")}${run.op === "del" ? "-" : "+"}}`);
    run = null;
  };
  // Group deletions ahead of insertions within one changed stretch, as redlines are read.
  const grouped: Op[] = [];
  for (let k = 0; k < ops.length; ) {
    if (ops[k]!.op === "eq") {
      grouped.push(ops[k]!);
      k += 1;
      continue;
    }
    const dels: Op[] = [];
    const ins: Op[] = [];
    while (k < ops.length && ops[k]!.op !== "eq") {
      (ops[k]!.op === "del" ? dels : ins).push(ops[k]!);
      k += 1;
    }
    grouped.push(...dels, ...ins);
  }
  for (const o of grouped) {
    if (o.word === PARA) {
      // A paragraph break that only one text has is dropped; the other text's paragraphs win.
      flush();
      if (o.op !== "del") paras.push([]);
      continue;
    }
    if (o.op === "eq") {
      flush();
      stats.unchanged += 1;
      paras[paras.length - 1]!.push(o.word);
      continue;
    }
    if (o.op === "del") stats.deleted += 1;
    else stats.inserted += 1;
    const current = run as { op: "del" | "ins"; words: string[] } | null;
    if (current && current.op === o.op) current.words.push(o.word);
    else {
      flush();
      run = { op: o.op, words: [o.word] };
    }
  }
  flush();
  return { text: paras.map((p) => p.join(" ")).filter((p) => p.length > 0).join("\n\n"), stats };
}
