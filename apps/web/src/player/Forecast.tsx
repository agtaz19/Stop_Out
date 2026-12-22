import { useState } from "preact/hooks";
import { yieldPct } from "../lib/format.ts";
import type { Conn } from "../lib/net.ts";
import { DeskHeadNote, Foot, PercentField, PhoneHead, type PV, Section, type SendState, SendStatus, useClosed } from "./parts.tsx";

type Props = { v: PV; offsetMs: number; send: Conn<PV>["send"] };

function RangeForm({ v, offsetMs, send, initial, command, cta, note }: { v: PV; offsetMs: number; send: Props["send"]; initial: { lower: number; upper: number } | null; command: string; cta: string; note: string }) {
  const closed = useClosed(v, offsetMs);
  const [lower, setLower] = useState<number | null>(initial?.lower ?? null);
  const [upper, setUpper] = useState<number | null>(initial?.upper ?? null);
  const [state, setState] = useState<SendState>(initial ? { kind: "ok", at: Date.now(), text: "Saved" } : { kind: "idle" });
  const bad = lower !== null && upper !== null && !(lower < upper);
  const submit = async () => {
    if (lower === null || upper === null || bad) return;
    setState({ kind: "busy" });
    const r = await send(command, { lower, upper });
    setState(r.ok ? { kind: "ok", at: Date.now(), text: "Saved" } : { kind: "error", error: r.error });
  };
  const now10 = v.market?.curve["10y"] ?? null;
  return (
    <>
      <Section title="10y yield at the end of the round">
        <span class="muted" style={{ fontSize: 12 }}>
          Give a range you are 80% sure of. Now: <span class="num">{now10 === null ? "n/a" : yieldPct(now10)}</span>. A narrow range scores better, but a miss costs more the further it lands outside.
        </span>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <label class="stack">
            Low (%)
            <PercentField label="Low" value={lower} onChange={setLower} invalid={bad} />
          </label>
          <label class="stack">
            High (%)
            <PercentField label="High" value={upper} onChange={setUpper} invalid={bad} />
          </label>
        </div>
        {bad && (
          <span role="alert" style={{ fontSize: 12, color: "var(--warn)" }}>
            The low end must be below the high end.
          </span>
        )}
      </Section>
      <Foot note={note}>
        <button class="btn-primary" type="button" disabled={closed || lower === null || upper === null || bad || state.kind === "busy"} onClick={submit}>
          {cta}
        </button>
        <SendStatus state={state} />
      </Foot>
    </>
  );
}

/** Private forecast: each member's own range, locked before the huddle so it cannot be copied. */
export function PrivateForecast({ v, offsetMs, send }: Props) {
  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} />
      <RangeForm
        v={v}
        offsetMs={offsetMs}
        send={send}
        initial={v.inputs?.memberForecast ?? null}
        command="memberForecast"
        cta="Lock my forecast"
        note="Your team sees it in the huddle. You can change it until the timer ends."
      />
    </main>
  );
}

/** Fund forecast: the desk head enters the fund's range; it counts for 200 points over the session. */
export function FundForecast({ v, offsetMs, send }: Props) {
  const f = v.fund!;
  const median = v.inputs?.teamMedian ?? null;
  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} />
      <Section label="Desk head">
        <DeskHeadNote f={f} action="enters the fund's forecast" />
        {median && (
          <span class="muted" style={{ fontSize: 12 }}>
            Team median range{" "}
            <span class="num">
              {yieldPct(median.lower)} to {yieldPct(median.upper)}
            </span>
            .
          </span>
        )}
      </Section>
      {f.iAmDeskHead ? (
        <RangeForm v={v} offsetMs={offsetMs} send={send} initial={v.inputs?.fundForecast ?? median} command="fundForecast" cta="Submit fund forecast" note="Forecasts are scored on the interval score: width plus misses." />
      ) : (
        <Foot note="Nothing to enter. Talk the range through with your desk head." />
      )}
    </main>
  );
}
