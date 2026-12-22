import { BENCHMARK_LABEL, CARDS, GLOSSARY, type RuleSection, rulesSheet } from "@stop-out/content";
import type { Role } from "@stop-out/engine";
import { useMemo, useState } from "preact/hooks";
import { type Example, type Table, workedExamples } from "../examples.ts";
import { Sandbox } from "./Sandbox.tsx";

const ROLES: readonly Role[] = ["macro", "bank", "pension", "balanced"];

const NAV = [
  ["rules", "Rules"],
  ["cards", "Fund cards"],
  ["glossary", "Glossary"],
  ["examples", "Worked examples"],
  ["sandbox", "Sandbox"],
] as const;

export function App() {
  const examples = useMemo(workedExamples, []);
  return (
    <>
      <header class="top">
        <div class="wrap top-row">
          <div>
            <div class="kicker">Stop-Out</div>
            <h1 class="title">Desk prep kit</h1>
          </div>
          <nav aria-label="Sections">
            {NAV.map(([id, label]) => (
              <a href={`#${id}`}>{label}</a>
            ))}
          </nav>
        </div>
      </header>
      <main class="wrap">
        <p class="lede">
          Everything in the game, before the game. Read the rules and your fund card, learn the terms, work through the examples, then practice in the sandbox. The sandbox runs the
          same engine as the game, on this computer, with no connection needed. Practice windows are fictional and never appear in a game.
        </p>

        <Section id="rules" kicker="Part 1" title="Rules">
          <Rules sections={rulesSheet()} />
        </Section>

        <Section id="cards" kicker="Part 2" title="Fund cards">
          <p class="muted">Your fund's role is assigned when registration closes. Read all four: the other funds in the market are playing these.</p>
          <div class="cards">
            {ROLES.map((r) => {
              const c = CARDS[r];
              return (
                <article class="card">
                  <h3>{c.title}</h3>
                  <dl>
                    <dt>Your job</dt>
                    <dd>{c.job}</dd>
                    <dt>Benchmark</dt>
                    <dd>{BENCHMARK_LABEL[r]}</dd>
                    <dt>How you are judged</dt>
                    <dd>{c.judged}</dd>
                    <dt>Limits</dt>
                    <dd>{c.limits}</dd>
                  </dl>
                  <div class="wrong">
                    <b>What usually goes wrong</b>
                    <span>{c.wrong}</span>
                  </div>
                </article>
              );
            })}
          </div>
        </Section>

        <Section id="glossary" kicker="Part 3" title="Glossary">
          <Glossary />
        </Section>

        <Section id="examples" kicker="Part 4" title="Worked examples">
          <p class="muted">Each number below is computed by the game's engine on a small, fixed market. Work them through with a calculator; you should get the same answers.</p>
          <ol class="toc">
            {examples.map((e) => (
              <li>
                <a href={`#ex-${e.id}`}>{e.title.replace(/^\d+\.\s*/, "")}</a>
              </li>
            ))}
          </ol>
          {examples.map((e) => (
            <ExampleView e={e} />
          ))}
        </Section>

        <Section id="sandbox" kicker="Part 5" title="Sandbox">
          <Sandbox />
        </Section>
      </main>
      <footer class="wrap foot muted">Stop-Out is open source under the MIT license. This kit runs offline; nothing you enter leaves this computer.</footer>
    </>
  );
}

function Section({ id, kicker, title, children }: { id: string; kicker: string; title: string; children: preact.ComponentChildren }) {
  return (
    <section id={id} class="part" aria-labelledby={`${id}-h`}>
      <div class="kicker">{kicker}</div>
      <h2 id={`${id}-h`} class="title">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Rules({ sections }: { sections: readonly RuleSection[] }) {
  return (
    <div class="rules">
      {sections.map((s) => (
        <div class="rule">
          <h3>{s.title}</h3>
          {s.text && <p>{s.text}</p>}
          {s.steps && (
            <ol>
              {s.steps.map((x) => (
                <li>
                  <b>{x.label}.</b> {x.text}
                </li>
              ))}
            </ol>
          )}
          {s.bullets && (
            <ul>
              {s.bullets.map((x) => (
                <li>
                  <b>{x.label}.</b> {x.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function Glossary() {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle ? GLOSSARY.filter((g) => `${g.term} ${g.meaning}`.toLowerCase().includes(needle)) : GLOSSARY;
  return (
    <>
      <label class="search">
        <span class="sr-only">Search the glossary</span>
        <input class="field" type="search" placeholder="Search terms" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
      </label>
      <dl class="glossary">
        {shown.map((g) => (
          <div class="term">
            <dt>{g.term}</dt>
            <dd>
              {g.meaning}
              <span class="where">Where you see it: {g.where}</span>
            </dd>
          </div>
        ))}
      </dl>
      {shown.length === 0 && <p class="muted">No term matches “{q}”.</p>}
    </>
  );
}

export function DataTable({ t }: { t: Table }) {
  return (
    <div class="table-wrap">
      <table class="data">
        {t.caption && <caption>{t.caption}</caption>}
        <thead>
          <tr>
            {t.head.map((h) => (
              <th scope="col">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r) => (
            <tr>
              {r.map((c, i) => (i === 0 ? <th scope="row">{c}</th> : <td>{c}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExampleView({ e }: { e: Example }) {
  return (
    <article class="example" id={`ex-${e.id}`}>
      <h3>{e.title}</h3>
      <p class="question">{e.question}</p>
      {e.setup.map((s) => (
        <p>{s}</p>
      ))}
      {e.tables.map((t) => (
        <DataTable t={t} />
      ))}
      <ol class="steps">
        {e.steps.map((s) => (
          <li>{s}</li>
        ))}
      </ol>
      <p class="takeaway">
        <b>Take from it.</b> {e.takeaway}
      </p>
    </article>
  );
}
