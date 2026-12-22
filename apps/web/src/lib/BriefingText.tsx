/**
 * A facilitator-written briefing. Plain text, with three optional marks:
 * "## " starts a kicker line, "# " a title, and lines starting with "|" form
 * a table (first row is the header; a "|---|" row is skipped; a cell
 * wrapped in ** is bold). Anything else is a paragraph. Nothing is parsed
 * as HTML, so a briefing cannot inject markup.
 */
type Block = { kind: "kicker"; text: string } | { kind: "title"; text: string } | { kind: "p"; text: string } | { kind: "table"; rows: string[][] };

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
    else out.push({ kind: "p", text: line });
  }
  return out;
}

const bold = (c: string) => /^\*\*.*\*\*$/.test(c);
const strip = (c: string) => c.replace(/^\*\*|\*\*$/g, "");

export function BriefingText({ text, size }: { text: string; size: "phone" | "monitor" }) {
  const big = size === "monitor";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: big ? 18 : 10 }}>
      {parseBriefing(text).map((b) => {
        if (b.kind === "kicker") return <span class="kicker" style={{ fontSize: big ? 18 : 11, letterSpacing: big ? 3 : 2 }}>{b.text}</span>;
        if (b.kind === "title")
          return (
            <h1 class="title" style={{ fontSize: big ? 30 : 17, lineHeight: 1.2, letterSpacing: big ? -0.5 : -0.2 }}>
              {b.text}
            </h1>
          );
        if (b.kind === "p") return <p style={{ margin: 0, fontSize: big ? 20 : 13, color: "var(--muted)", lineHeight: 1.4 }}>{b.text}</p>;
        const [head, ...body] = b.rows;
        return (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: big ? 24 : 13 }}>
            {head && (
              <thead>
                <tr style={{ fontSize: big ? 17 : 11, color: "var(--muted)", borderBottom: "2px solid var(--line-strong)" }}>
                  {head.map((c, i) => (
                    <th scope="col" style={{ textAlign: i === 0 ? "left" : "right", fontWeight: bold(c) ? 600 : 400, padding: big ? "8px 0" : "4px 0", color: bold(c) ? "var(--text)" : undefined }}>
                      {strip(c)}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody style={{ fontFamily: "var(--font-num)", textAlign: "right" }}>
              {body.map((r, ri) => (
                <tr style={{ borderBottom: `1px solid ${ri === body.length - 1 ? "var(--line-strong)" : "var(--line)"}`, height: big ? 58 : 34 }}>
                  {r.map((c, i) =>
                    i === 0 ? (
                      <th scope="row" style={{ textAlign: "left", fontFamily: "var(--font-text)", fontWeight: bold(c) ? 600 : 400 }}>
                        {strip(c)}
                      </th>
                    ) : (
                      <td style={{ fontWeight: bold(head?.[i] ?? "") || bold(c) ? 600 : 400 }}>{strip(c).replace(/^-(?=\d)/, "\u2212")}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}
