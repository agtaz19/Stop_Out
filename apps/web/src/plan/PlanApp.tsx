import {
  autoAuctionRounds,
  autoRoundCount,
  createRng,
  LOCKED_RULES,
  type MarketWindow,
  PARAM_BOUNDS,
  type PreflightReport,
  PRESETS,
  type PresetId,
  realismWarnings,
  type Regime,
  REGIMES,
  regimeSpec,
  resolvePlan,
  type RoundPlan,
  type SessionPlan,
  type SyntheticSpec,
  syntheticWindow,
  validateSyntheticSpec,
  windowFromTable,
} from "@stop-out/engine";
import { useEffect, useMemo, useState } from "preact/hooks";
import { saveKey } from "../lib/identity.ts";
import { getJson, postJson } from "../lib/net.ts";
import { PathChart } from "./PathChart.tsx";

const DRAFT_KEY = "stopout:plan-draft";
const FORMATS = [
  ["in_person", "In person"],
  ["remote", "Remote"],
  ["hybrid", "Hybrid"],
] as const;

type Format = (typeof FORMATS)[number][0];
interface Draft {
  plan: SessionPlan;
  players: number;
  format: Format;
}

const newSeed = () => Math.random().toString(36).slice(2, 8);

function fictionalRound(regime: Regime, seed: string, auction: boolean): RoundPlan {
  const spec = regimeSpec(regime, createRng(`editor:${seed}`), seed);
  return { source: { kind: "fictional", spec }, ...(auction ? { auction: {} } : {}) };
}

function starterPlan(players: number): SessionPlan {
  const n = autoRoundCount(players);
  const auctions = new Set(autoAuctionRounds(players, n));
  const regimes: Regime[] = ["calm", "selloff", "rally", "inflation-scare", "stress", "whipsaw", "calm", "selloff"];
  return { name: "Club session", preset: "standard", rounds: Array.from({ length: n }, (_, i) => fictionalRound(regimes[i % regimes.length]!, newSeed(), auctions.has(i + 1))) };
}

function loadDraft(): Draft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (raw) return JSON.parse(raw) as Draft;
  } catch {
    // No saved draft.
  }
  return { plan: starterPlan(30), players: 30, format: "in_person" };
}

/** Read and write a dotted path in a plain object. */
const getPath = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), o);
function setPath<T extends object>(o: T, path: string, value: unknown): T {
  const [head, ...rest] = path.split(".");
  const cur = (o as Record<string, unknown>)[head!];
  if (!rest.length) {
    const out = { ...(o as Record<string, unknown>) };
    if (value === undefined) delete out[head!];
    else out[head!] = value;
    return out as T;
  }
  return { ...(o as Record<string, unknown>), [head!]: setPath((cur && typeof cur === "object" ? cur : {}) as object, rest.join("."), value) } as T;
}

/** The round's market, built the way the server will build it (real data is built by the data pipeline). */
function roundWindow(r: RoundPlan, i: number): { w: MarketWindow | null; errors: string[] } {
  try {
    if (r.source.kind === "fictional") {
      const errors = validateSyntheticSpec(r.source.spec);
      return errors.length ? { w: null, errors } : { w: syntheticWindow(`fictional:round-${i + 1}`, r.source.spec), errors: [] };
    }
    if (r.source.kind === "table") return { w: windowFromTable(`table:round-${i + 1}`, r.source.rows), errors: [] };
  } catch (e) {
    return { w: null, errors: [(e as Error).message] };
  }
  return { w: null, errors: [] };
}

/** Plan editor: preset, parameters within bounds, a round-by-round market plan, checks, and room creation. */
export default function PlanApp() {
  const [d, setD] = useState<Draft>(loadDraft);
  const [episodes, setEpisodes] = useState<string[]>([]);
  const organizer = useOrganizerKey();
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    } catch {
      // Storage blocked: the draft lives only in this tab.
    }
  }, [d]);
  useEffect(() => {
    getJson<{ ok: boolean; episodeIds?: string[] }>("/api/plans/context")
      .then((r) => setEpisodes(r.episodeIds ?? []))
      .catch(() => setEpisodes([]));
  }, []);
  const plan = d.plan;
  const setPlan = (p: SessionPlan) => setD({ ...d, plan: p });
  const fullPlan: SessionPlan = useMemo(() => ({ ...plan, overrides: { ...(plan.overrides ?? {}), format: d.format } }), [plan, d.format]);

  return (
    <div class="desk">
      <header class="desk-head">
        <div>
          <span class="kicker" style={{ fontSize: 12 }}>
            Plan a session
          </span>
          <h1>{plan.name || "Untitled session"}</h1>
          <span class="muted" style={{ fontSize: 14 }}>
            Set the parameters and every round's market before the event, check the plan, then create the room.
          </span>
        </div>
        <div class="desk-controls">
          <PlanFile plan={plan} onLoad={(p) => setPlan(p)} />
          <button class="btn" type="button" onClick={() => confirm("Replace this plan with a fresh starter plan?") && setD({ ...d, plan: starterPlan(d.players) })}>
            New plan
          </button>
        </div>
      </header>
      <div class="desk-grid">
        <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
          <Session d={d} setD={setD} />
          <Params plan={plan} setPlan={setPlan} />
          <Rounds plan={plan} setPlan={setPlan} episodes={episodes} players={d.players} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          {organizer.required && <OrganizerKey organizer={organizer} />}
          <Check plan={fullPlan} players={d.players} headers={organizer.headers} />
          <Create plan={fullPlan} headers={organizer.headers} />
          <section class="panel" aria-label="Fixed rules">
            <h2>Fixed rules</h2>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "var(--muted)", display: "flex", flexDirection: "column", gap: 4 }}>
              {LOCKED_RULES.map((x) => (
                <li>{x}</li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

function PlanFile({ plan, onLoad }: { plan: SessionPlan; onLoad: (p: SessionPlan) => void }) {
  const save = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" }));
    a.download = `${(plan.name || "plan").replace(/\s+/g, "_")}-plan.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <>
      <button class="btn" type="button" onClick={save}>
        Save plan file
      </button>
      <label class="btn" style={{ display: "inline-flex", alignItems: "center", cursor: "pointer" }}>
        Open plan file
        <input
          type="file"
          accept="application/json,.json"
          class="sr-only"
          onChange={async (e) => {
            const f = e.currentTarget.files?.[0];
            if (!f) return;
            try {
              const p = JSON.parse(await f.text()) as SessionPlan;
              if (typeof p.name === "string" && Array.isArray(p.rounds)) onLoad(p);
              else alert("That file is not a session plan.");
            } catch {
              alert("That file is not valid JSON.");
            }
          }}
        />
      </label>
    </>
  );
}

function Session({ d, setD }: { d: Draft; setD: (d: Draft) => void }) {
  const plan = d.plan;
  return (
    <section class="panel" aria-label="Session">
      <h2>Session</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
        <label class="stack">
          Name
          <input class="field" style={{ fontFamily: "var(--font-text)" }} value={plan.name} onInput={(e) => setD({ ...d, plan: { ...plan, name: e.currentTarget.value } })} />
        </label>
        <label class="stack">
          Format
          <select class="field" value={d.format} onChange={(e) => setD({ ...d, format: e.currentTarget.value as Format })}>
            {FORMATS.map(([k, l]) => (
              <option value={k}>{l}</option>
            ))}
          </select>
        </label>
        <label class="stack">
          Expected players (5 to 1,000)
          <input class="field" type="number" min={5} max={1000} value={d.players} onChange={(e) => setD({ ...d, players: Math.max(5, Math.min(1000, Math.round(Number(e.currentTarget.value) || 5))) })} />
        </label>
        <label class="stack">
          Preset
          <select class="field" value={plan.preset} onChange={(e) => setD({ ...d, plan: { ...plan, preset: e.currentTarget.value as PresetId } })}>
            {(Object.keys(PRESETS) as PresetId[]).map((k) => (
              <option value={k}>{PRESETS[k].label}</option>
            ))}
          </select>
        </label>
      </div>
      <span class="muted" style={{ fontSize: 13 }}>
        {PRESETS[plan.preset]?.description} Suggested rounds for {d.players} players: {autoRoundCount(d.players)}, with auctions in rounds {autoAuctionRounds(d.players, autoRoundCount(d.players)).join(" and ")}.
      </span>
    </section>
  );
}

const GROUPS: [string, string][] = [
  ["timersSeconds", "Timers (seconds)"],
  ["costs", "Trading costs and repo"],
  ["auction", "Auctions"],
];

function Params({ plan, setPlan }: { plan: SessionPlan; setPlan: (p: SessionPlan) => void }) {
  const resolved = useMemo(() => resolvePlan(plan).params, [plan]);
  const set = (path: string, raw: string) => {
    const x = raw.trim() === "" ? undefined : Number(raw);
    setPlan({ ...plan, overrides: setPath(plan.overrides ?? {}, path, x !== undefined && Number.isFinite(x) ? x : undefined) });
  };
  return (
    <section class="panel" aria-label="Parameters">
      <h2>Parameters</h2>
      <span class="muted" style={{ fontSize: 13 }}>
        Blank fields use the preset's value. Each field shows its allowed range.
      </span>
      {GROUPS.map(([prefix, label]) => (
        <details>
          <summary style={{ cursor: "pointer", fontSize: 14, padding: "4px 0" }}>{label}</summary>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 10, marginTop: 8 }}>
            {PARAM_BOUNDS.filter(([p, min, max]) => p.startsWith(`${prefix}.`) && min !== max).map(([p, min, max]) => {
              const own = getPath(plan.overrides, p);
              const eff = getPath(resolved, p) as number;
              const bad = typeof own === "number" && (own < min || own > max);
              return (
                <label class="stack">
                  <span>
                    {p.slice(prefix.length + 1)} <span style={{ fontSize: 11 }}>({min} to {max})</span>
                  </span>
                  <input class="field" inputMode="decimal" aria-invalid={bad ? "true" : "false"} placeholder={String(eff)} value={typeof own === "number" ? String(own) : ""} onChange={(e) => set(p, e.currentTarget.value)} />
                </label>
              );
            })}
          </div>
        </details>
      ))}
    </section>
  );
}

function Rounds({ plan, setPlan, episodes, players }: { plan: SessionPlan; setPlan: (p: SessionPlan) => void; episodes: string[]; players: number }) {
  const setRound = (i: number, r: RoundPlan) => setPlan({ ...plan, rounds: plan.rounds.map((x, j) => (j === i ? r : x)) });
  const move = (i: number, by: -1 | 1) => {
    const rs = [...plan.rounds];
    const j = i + by;
    if (j < 0 || j >= rs.length) return;
    [rs[i], rs[j]] = [rs[j]!, rs[i]!];
    setPlan({ ...plan, rounds: rs });
  };
  return (
    <section class="panel" aria-label="Rounds">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <h2>Rounds · {plan.rounds.length}</h2>
        <span class="muted" style={{ fontSize: 13 }}>
          3 to 12 rounds. Suggested for {players} players: {autoRoundCount(players)}.
        </span>
      </div>
      {plan.rounds.map((r, i) => (
        <RoundEditor
          i={i}
          r={r}
          episodes={episodes}
          onChange={(x) => setRound(i, x)}
          onRemove={plan.rounds.length > 3 ? () => setPlan({ ...plan, rounds: plan.rounds.filter((_, j) => j !== i) }) : null}
          onMove={(by) => move(i, by)}
        />
      ))}
      <button class="btn" type="button" disabled={plan.rounds.length >= 12} onClick={() => setPlan({ ...plan, rounds: [...plan.rounds, fictionalRound("calm", newSeed(), false)] })}>
        Add a round
      </button>
    </section>
  );
}

const SOURCE_LABEL = { fictional: "Fictional", preset: "Curated episode", historical: "Historical dates", table: "Uploaded CSV" } as const;

function RoundEditor({ i, r, episodes, onChange, onRemove, onMove }: { i: number; r: RoundPlan; episodes: string[]; onChange: (r: RoundPlan) => void; onRemove: (() => void) | null; onMove: (by: -1 | 1) => void }) {
  const { w, errors } = useMemo(() => roundWindow(r, i), [r.source, i]);
  const warnings = useMemo(() => (w ? realismWarnings(w) : []), [w]);
  const [regime, setRegime] = useState<Regime>("calm");
  const [csvErrors, setCsvErrors] = useState<string[]>([]);
  const kind = r.source.kind;
  const setKind = (k: keyof typeof SOURCE_LABEL) => {
    const base = { ...r };
    if (k === "fictional") onChange({ ...base, source: fictionalRound(regime, newSeed(), false).source });
    else if (k === "preset") onChange({ ...base, source: { kind: "preset", episodeId: episodes[0] ?? "" } });
    else if (k === "historical") onChange({ ...base, source: { kind: "historical", start: "", end: "" } });
    else onChange({ ...base, source: { kind: "table", rows: [] } });
  };
  const spec = r.source.kind === "fictional" ? r.source.spec : null;
  const setSpec = (s: SyntheticSpec) => onChange({ ...r, source: { kind: "fictional", spec: s } });
  const shift = (k: "2y" | "10y" | "30y"): number => {
    const e = spec?.endShiftBp;
    return typeof e === "number" ? e : (e?.[k] ?? 0);
  };
  const setShift = (k: "2y" | "10y" | "30y", x: number) => {
    if (!spec) return;
    const e = spec.endShiftBp;
    const base = typeof e === "number" ? { "3m": e, "2y": e, "5y": e, "10y": e, "30y": e } : { ...e };
    base[k] = x;
    if (k === "10y") base["5y"] = ((base["2y"] ?? 0) + x) / 2;
    setSpec({ ...spec, endShiftBp: base });
  };
  const num = (label: string, value: number, set: (x: number) => void, step = 1) => (
    <label class="stack">
      {label}
      <input class="field" type="number" step={step} value={Number(value.toFixed(2))} onChange={(e) => Number.isFinite(Number(e.currentTarget.value)) && set(Number(e.currentTarget.value))} />
    </label>
  );
  return (
    <div style={{ border: "1px solid var(--line)", padding: 14, display: "flex", flexDirection: "column", gap: 10, background: "var(--bg)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <b class="num">Round {i + 1}</b>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <select class="field" style={{ width: "auto", height: 36 }} aria-label={`Round ${i + 1} market source`} value={kind} onChange={(e) => setKind(e.currentTarget.value as keyof typeof SOURCE_LABEL)}>
            {Object.entries(SOURCE_LABEL).map(([k, l]) => (
              <option value={k}>{l}</option>
            ))}
          </select>
          <label style={{ fontSize: 13, display: "flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={!!r.auction} onChange={(e) => onChange(e.currentTarget.checked ? { ...r, auction: {} } : (({ auction: _a, ...rest }) => rest)(r))} />
            Auction
          </label>
          <button class="btn" type="button" style={{ minHeight: 36 }} aria-label={`Move round ${i + 1} up`} onClick={() => onMove(-1)}>
            ↑
          </button>
          <button class="btn" type="button" style={{ minHeight: 36 }} aria-label={`Move round ${i + 1} down`} onClick={() => onMove(1)}>
            ↓
          </button>
          {onRemove && (
            <button class="btn" type="button" style={{ minHeight: 36 }} onClick={onRemove}>
              Remove
            </button>
          )}
        </div>
      </div>
      {spec && (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
            <label class="stack" style={{ minWidth: 160 }}>
              Generate from a regime
              <select class="field" value={regime} onChange={(e) => setRegime(e.currentTarget.value as Regime)}>
                {REGIMES.map((x) => (
                  <option value={x}>{x}</option>
                ))}
              </select>
            </label>
            <button class="btn" type="button" onClick={() => onChange({ ...r, source: fictionalRound(regime, newSeed(), false).source })}>
              Generate
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 8 }}>
            {num("Trading days", spec.tradingDays, (x) => setSpec({ ...spec, tradingDays: Math.round(x) }))}
            {num("Start 10y (%)", spec.startCurvePct["10y"], (x) => setSpec({ ...spec, startCurvePct: { ...spec.startCurvePct, "10y": x } }), 0.05)}
            {num("2y move (bp)", shift("2y"), (x) => setShift("2y", x))}
            {num("10y move (bp)", shift("10y"), (x) => setShift("10y", x))}
            {num("30y move (bp)", shift("30y"), (x) => setShift("30y", x))}
            {num("VIX start", spec.vix.start, (x) => setSpec({ ...spec, vix: { ...spec.vix, start: x } }))}
            {num("VIX peak", spec.vix.peak, (x) => setSpec({ ...spec, vix: { ...spec.vix, peak: x } }))}
            {num("VIX end", spec.vix.end, (x) => setSpec({ ...spec, vix: { ...spec.vix, end: x } }))}
            {spec.equity && num("S&P return (%)", spec.equity.endReturnPct, (x) => setSpec({ ...spec, equity: { ...spec.equity!, endReturnPct: x } }), 0.5)}
          </div>
        </>
      )}
      {r.source.kind === "preset" && (
        <label class="stack">
          Episode
          {episodes.length ? (
            <select class="field" value={r.source.episodeId} onChange={(e) => onChange({ ...r, source: { kind: "preset", episodeId: e.currentTarget.value } })}>
              {episodes.map((x) => (
                <option value={x}>{x}</option>
              ))}
            </select>
          ) : (
            <span class="warn" style={{ fontSize: 13 }}>
              No curated episodes are built on this server yet. Use a fictional or uploaded market.
            </span>
          )}
        </label>
      )}
      {r.source.kind === "historical" && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label class="stack">
            Start date
            <input class="field" type="date" value={r.source.start} onChange={(e) => onChange({ ...r, source: { ...(r.source as { kind: "historical"; start: string; end: string }), start: e.currentTarget.value } })} />
          </label>
          <label class="stack">
            End date
            <input class="field" type="date" value={r.source.end} onChange={(e) => onChange({ ...r, source: { ...(r.source as { kind: "historical"; start: string; end: string }), end: e.currentTarget.value } })} />
          </label>
          <span class="muted" style={{ fontSize: 12, gridColumn: "1 / -1" }}>
            Historical dates need the data pipeline to build the window before the event.
          </span>
        </div>
      )}
      {r.source.kind === "table" && (
        <label class="stack">
          Market path CSV (date, 3m, 2y, 5y, 10y, 30y in percent, spx, vix)
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={async (e) => {
              const f = e.currentTarget.files?.[0];
              if (!f) return;
              const res = await postJson<{ ok: boolean; rows: unknown[]; errors: string[] }>("/api/plans/csv", { csv: await f.text() });
              setCsvErrors(res.errors ?? []);
              if (!res.errors?.length) onChange({ ...r, source: { kind: "table", rows: res.rows as never } });
            }}
          />
          {r.source.rows.length > 0 && <span style={{ fontSize: 12 }}>{r.source.rows.length} rows loaded.</span>}
        </label>
      )}
      {w && <PathChart w={w} />}
      {[...errors, ...csvErrors].length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, color: "var(--warn)", fontSize: 12 }}>
          {[...errors, ...csvErrors].map((x) => (
            <li>{x}</li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, color: "var(--muted)", fontSize: 12 }}>
          {warnings.map((x) => (
            <li>Realism: {x}</li>
          ))}
        </ul>
      )}
      <details>
        <summary style={{ cursor: "pointer", fontSize: 13 }}>Briefing and debrief text {r.briefing ? "· briefing set" : ""}</summary>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
          <label class="stack">
            Briefing (shown at the start; "# " title, "## " kicker, "|" table rows)
            <textarea class="field" value={r.briefing ?? ""} onChange={(e) => onChange(e.currentTarget.value ? { ...r, briefing: e.currentTarget.value } : (({ briefing: _b, ...rest }) => rest)(r))} />
          </label>
          <label class="stack">
            Debrief note (shown on the monitor after the round)
            <textarea class="field" value={r.debrief ?? ""} onChange={(e) => onChange(e.currentTarget.value ? { ...r, debrief: e.currentTarget.value } : (({ debrief: _b, ...rest }) => rest)(r))} />
          </label>
        </div>
      </details>
    </div>
  );
}

const ORGANIZER_KEY = "stopout:organizer";

interface Organizer {
  required: boolean;
  key: string;
  setKey: (k: string) => void;
  headers: Record<string, string>;
}

/** The server's organizer key, kept for this tab only, when the server asks for one. */
function useOrganizerKey(): Organizer {
  const [required, setRequired] = useState(false);
  const [key, setKeyState] = useState(() => {
    try {
      return sessionStorage.getItem(ORGANIZER_KEY) ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    getJson<{ keyRequired?: boolean }>("/api/organizer")
      .then((r) => setRequired(r.keyRequired === true))
      .catch(() => setRequired(false));
  }, []);
  const setKey = (k: string) => {
    setKeyState(k);
    try {
      sessionStorage.setItem(ORGANIZER_KEY, k);
    } catch {
      // Storage blocked: the key lives only in this page.
    }
  };
  const headers = useMemo((): Record<string, string> => (key ? { "x-stopout-admin": key } : {}), [key]);
  return { required, key, setKey, headers };
}

function OrganizerKey({ organizer }: { organizer: Organizer }) {
  return (
    <section class="panel" aria-label="Organizer key">
      <h2>Organizer key</h2>
      <label class="stack">
        <span style={{ fontSize: 13 }}>This server needs its organizer key to create rooms and run preflights.</span>
        <input class="field" type="password" autoComplete="off" value={organizer.key} onInput={(e) => organizer.setKey(e.currentTarget.value)} />
      </label>
    </section>
  );
}

function Check({ plan, players, headers }: { plan: SessionPlan; players: number; headers: Record<string, string> }) {
  const [res, setRes] = useState<{ errors: string[]; warnings: string[]; preflight: PreflightReport | null } | null>(null);
  const [busy, setBusy] = useState<"check" | "preflight" | null>(null);
  const run = async (pre: boolean) => {
    setBusy(pre ? "preflight" : "check");
    try {
      const r = await postJson<{ ok: boolean; error?: string; errors?: string[]; warnings?: string[]; preflight?: PreflightReport | null }>("/api/plans/check", { plan, players, preflight: pre }, headers);
      setRes(r.ok ? { errors: r.errors ?? [], warnings: r.warnings ?? [], preflight: r.preflight ?? null } : { errors: [r.error ?? "check failed"], warnings: [], preflight: null });
    } catch {
      setRes({ errors: ["could not reach the server"], warnings: [], preflight: null });
    }
    setBusy(null);
  };
  return (
    <section class="panel" aria-label="Check the plan">
      <h2>Check</h2>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button class="btn" type="button" disabled={busy !== null} onClick={() => run(false)}>
          {busy === "check" ? "Checking…" : "Check plan"}
        </button>
        <button class="btn" type="button" disabled={busy !== null} onClick={() => run(true)}>
          {busy === "preflight" ? "Running bot sessions…" : "Preflight with bots"}
        </button>
      </div>
      {res && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
          {res.errors.length === 0 ? <span class="good">No errors. The plan can run.</span> : <span class="warn">{res.errors.length} errors block this plan.</span>}
          {res.errors.map((x) => (
            <span class="warn">• {x}</span>
          ))}
          {res.warnings.map((x) => (
            <span class="muted">• {x}</span>
          ))}
          {res.preflight && (
            <div class="table-wrap">
              <table class="grid" style={{ fontSize: 12 }}>
                <thead>
                  <tr>
                    <th scope="col">R</th>
                    <th scope="col" class="n">
                      10y bp
                    </th>
                    <th scope="col" class="n">
                      Stops
                    </th>
                    <th scope="col" class="n">
                      Margin
                    </th>
                    <th scope="col" class="n">
                      Blow-ups
                    </th>
                    <th scope="col" class="n">
                      Tail bp
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {res.preflight.rounds.map((r) => (
                    <tr>
                      <td class="num">{r.round}</td>
                      <td class="n">{r.tenYearMoveBp.toFixed(0)}</td>
                      <td class="n">{(r.drawdownStopShare.mean * 100).toFixed(0)}%</td>
                      <td class="n">{(r.marginShortfallShare.mean * 100).toFixed(0)}%</td>
                      <td class="n">{(r.blowUpShare.mean * 100).toFixed(1)}%</td>
                      <td class="n">{r.auction ? r.auction.tailBp.mean.toFixed(1) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <span class="muted">
                {res.preflight.sessions} bot sessions · {res.preflight.falseFlagsPerSession.toFixed(2)} false flags per session
              </span>
              {res.preflight.warnings.map((x) => (
                <span class="warn" style={{ display: "block" }}>
                  • {x}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function Create({ plan, headers }: { plan: SessionPlan; headers: Record<string, string> }) {
  const [autoApprove, setAutoApprove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ roomCode: string; facilitatorKey: string; hostKey: string } | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await postJson<{ ok: boolean; error?: string; roomCode: string; facilitatorKey: string; hostKey: string }>("/api/rooms", { plan, autoApprove }, headers);
      if (r.ok) {
        saveKey("facilitator", r.roomCode, r.facilitatorKey);
        saveKey("host", r.roomCode, r.hostKey);
        setMade(r);
      } else setError(r.error ?? "could not create the room");
    } catch {
      setError("could not reach the server");
    }
    setBusy(false);
  };
  if (made) {
    const consoleUrl = `${location.origin}/console/${made.roomCode}#key=${encodeURIComponent(made.facilitatorKey)}&host=${encodeURIComponent(made.hostKey)}`;
    const hostUrl = `${location.origin}/host/${made.roomCode}#key=${encodeURIComponent(made.hostKey)}`;
    return (
      <section class="panel" aria-label="Room created">
        <h2>Room {made.roomCode}</h2>
        <span style={{ fontSize: 13 }}>Save these links now. The keys are shown once; the server keeps only their hashes.</span>
        <a href={consoleUrl}>Open the facilitator console</a>
        <a href={hostUrl} target="_blank" rel="noopener">
          Open the shared monitor
        </a>
        <label class="stack">
          Facilitator key
          <input class="field" readOnly value={made.facilitatorKey} onFocus={(e) => e.currentTarget.select()} />
        </label>
        <label class="stack">
          Host key (monitor and spectators)
          <input class="field" readOnly value={made.hostKey} onFocus={(e) => e.currentTarget.select()} />
        </label>
        <span class="muted" style={{ fontSize: 13 }}>
          Players join at {location.host}/join with code {made.roomCode}.
        </span>
      </section>
    );
  }
  return (
    <section class="panel" aria-label="Create the room">
      <h2>Create the room</h2>
      <label style={{ fontSize: 13, display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" checked={autoApprove} onChange={(e) => setAutoApprove(e.currentTarget.checked)} />
        Approve every entry automatically (closed groups only)
      </label>
      <button class="btn-primary" type="button" disabled={busy} onClick={create}>
        {busy ? "Creating…" : "Create room"}
      </button>
      {error && (
        <span role="alert" class="warn" style={{ fontSize: 13 }}>
          {error}
        </span>
      )}
    </section>
  );
}
