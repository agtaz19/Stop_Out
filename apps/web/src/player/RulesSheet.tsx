import { ATTESTATION, type RuleSection, rulesSheet } from "@stop-out/content";
import { useState } from "preact/hooks";
import type { Conn } from "../lib/net.ts";
import { type PV, Section, type SendState, SendStatus } from "./parts.tsx";

/** The player rules sheet, fitted to this session's rounds and leaderboard. */
export function RulesText({ sections }: { sections: readonly RuleSection[] }) {
  return (
    <>
      {sections.map((s) => (
        <Section title={s.title}>
          {s.text && <p class="rules-p">{s.text}</p>}
          {s.steps && (
            <ol class="rules-list">
              {s.steps.map((x) => (
                <li>
                  <b>{x.label}.</b> {x.text}
                </li>
              ))}
            </ol>
          )}
          {s.bullets && (
            <ul class="rules-list">
              {s.bullets.map((x) => (
                <li>
                  <b>{x.label}.</b> {x.text}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ))}
    </>
  );
}

/**
 * Lobby rules: the whole sheet and the attestation until the player
 * accepts, then a one-line reminder that reopens the sheet.
 */
export function LobbyRules({ v, send }: { v: PV; send: Conn<PV>["send"] }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SendState>({ kind: "idle" });
  const sections = rulesSheet({ rounds: v.room.rounds, leaderboardRounds: v.room.leaderboardRounds });
  const accept = async () => {
    setState({ kind: "busy" });
    const r = await send("attest");
    setState(r.ok ? { kind: "ok", at: Date.now(), text: "Accepted" } : { kind: "error", error: r.error });
  };
  if (v.me.attested && !open)
    return (
      <Section title="Rules">
        <span class="muted" style={{ fontSize: 13 }}>
          You accepted the rules.{" "}
          <button type="button" class="linkish" onClick={() => setOpen(true)}>
            Read them again
          </button>
        </span>
      </Section>
    );
  return (
    <>
      <Section title="Rules" aside="About three minutes">
        <span class="muted" style={{ fontSize: 13 }}>
          Read these before round 1. {v.me.attested ? "" : "Accept them at the bottom."}
        </span>
      </Section>
      <RulesText sections={sections} />
      {v.me.attested ? (
        <Section>
          <button class="btn" type="button" onClick={() => setOpen(false)}>
            Close the rules
          </button>
        </Section>
      ) : (
        <Section title="Attestation">
          <p class="rules-p" style={{ fontWeight: 500 }}>
            “{ATTESTATION}”
          </p>
          <button class="btn-primary" type="button" disabled={state.kind === "busy" || v.me.status === "rejected"} onClick={accept}>
            I accept
          </button>
          <SendStatus state={state} />
        </Section>
      )}
    </>
  );
}
