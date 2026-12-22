import { parseBriefing, type Run } from "@stop-out/content";

const bold = (c: string) => /^\*\*.*\*\*$/.test(c);
const strip = (c: string) => c.replace(/^\*\*|\*\*$/g, "");

const runNode = (r: Run) =>
  r.mark === "del" ? <del class="red-del">{r.text}</del> : r.mark === "ins" ? <ins class="red-ins">{r.text}</ins> : r.text;

/** A briefing in the shared markup (see @stop-out/content, briefing.ts), with FOMC redlines drawn as struck and inserted words. */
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
        if (b.kind === "p") {
          const red = b.runs.some((r) => r.mark);
          return (
            <p style={{ margin: 0, fontSize: big ? (red ? 22 : 20) : 13, color: red ? "var(--text)" : "var(--muted)", lineHeight: red ? 1.55 : 1.4 }}>
              {b.runs.map(runNode)}
            </p>
          );
        }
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
