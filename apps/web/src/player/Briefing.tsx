import type { Conn } from "../lib/net.ts";
import { bp, yieldPct } from "../lib/format.ts";
import { Foot, PhoneHead, type PV, Section } from "./parts.tsx";
import { BriefingText } from "../lib/BriefingText.tsx";

/** Briefing on the phone: the same release as the shared screen, plus the market at release. */
export function Briefing({ v, offsetMs }: { v: PV; offsetMs: number; send: Conn<PV>["send"]; onCard: () => void }) {
  const m = v.market;
  const next = v.room.phaseSeconds;
  return (
    <main class="phone">
      <PhoneHead v={v} offsetMs={offsetMs} />
      {m?.briefing ? (
        <Section title="Release">
          <BriefingText text={m.briefing} size="phone" />
        </Section>
      ) : (
        <Section title="Release">
          <span class="muted" style={{ fontSize: 13 }}>
            No written release this round. Read the market below and the shared screen.
          </span>
        </Section>
      )}
      {m && (
        <Section title="Market at release">
          <div class="stats">
            <div>
              <span>2y</span>
              <span class="v">{yieldPct(m.curve["2y"])}</span>
            </div>
            <div>
              <span>10y</span>
              <span class="v">{yieldPct(m.curve["10y"])}</span>
            </div>
            <div>
              <span>30y</span>
              <span class="v">{yieldPct(m.curve["30y"])}</span>
            </div>
            <div>
              <span>2s10s</span>
              <span class="v">{bp((m.curve["10y"] - m.curve["2y"]) * 1e4)}</span>
            </div>
            <div>
              <span>VIX</span>
              <span class={`v${m.stress > 1.05 ? " warn" : ""}`}>{Math.round(m.vix)}</span>
            </div>
            <div>
              <span>Round length</span>
              <span class="v">{m.tradingDays} days</span>
            </div>
          </div>
        </Section>
      )}
      <Foot note={`Next: your own 10y forecast (${next.privateForecast ?? 15}s), then the huddle.`} />
    </main>
  );
}
