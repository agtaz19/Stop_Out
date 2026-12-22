/**
 * The briefing markup facilitators and writers use. Plain text, with a few
 * marks:
 *
 * - "## " starts a kicker line and "# " a title.
 * - Lines starting with "|" form a table: the first row is the header, a
 *   "|---|" row is skipped, and a cell wrapped in ** is bold.
 * - Inside a paragraph, {-words-} are struck out and {+words+} inserted,
 *   the way Fed watchers redline a statement against the prior one.
 *   `redline()` writes these marks from two texts.
 *
 * Nothing is parsed as HTML, so a briefing cannot inject markup.
 */
export interface Run {
  text: string;
  mark?: "ins" | "del";
}

export type Block =
  | { kind: "kicker"; text: string }
  | { kind: "title"; text: string }
  | { kind: "p"; runs: Run[] }
  | { kind: "table"; rows: string[][] };

const MARK = /\{([+-])([\s\S]*?)\1\}/g;

/** Split a paragraph into plain, inserted, and deleted runs. */
export function parseRuns(line: string): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const m of line.matchAll(MARK)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index) });
    out.push({ text: m[2]!, mark: m[1] === "+" ? "ins" : "del" });
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ text: line.slice(at) });
  return out;
}

export function parseBriefing(text: string): Block[] {
  const out: Block[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("|")) {
      const cells = line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      const last = out[out.length - 1];
      if (last?.kind === "table") last.rows.push(cells);
      else out.push({ kind: "table", rows: [cells] });
    } else if (line.startsWith("## ")) out.push({ kind: "kicker", text: line.slice(3) });
    else if (line.startsWith("# ")) out.push({ kind: "title", text: line.slice(2) });
    else out.push({ kind: "p", runs: parseRuns(line) });
  }
  return out;
}

/** True when a briefing holds redline marks. */
export const hasRedline = (text: string): boolean => /\{[+-][\s\S]*?[+-]\}/.test(text);
