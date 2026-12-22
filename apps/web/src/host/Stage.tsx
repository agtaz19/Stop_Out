import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { clock } from "../lib/format.ts";
import { remainingMs, useNow } from "../lib/time.ts";

/**
 * The shared monitor is laid out on a fixed 1600 x 900 canvas, as in the
 * mockups, and scaled to fit whatever screen or projector shows it.
 */
export function Stage({ children }: { children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const fit = () => {
      const k = Math.min(window.innerWidth / 1600, window.innerHeight / 900);
      if (ref.current) ref.current.style.transform = `scale(${k})`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  return (
    <div class="stage">
      <div class="monitor" ref={ref} style={{ position: "relative" }}>
        {children}
      </div>
    </div>
  );
}

export function MonitorHead({ left, phase, code, timer, timerLabel }: { left: string; phase: string; code?: string | undefined; timer?: { endsAt: number | null; pausedRemainingMs: number | null; offsetMs: number } | undefined; timerLabel?: string | undefined }) {
  const now = useNow(250);
  const ms = timer ? remainingMs(timer, now, timer.offsetMs) : null;
  return (
    <header class="mon-head">
      <div class="left">
        <img src="/fqe-logo.png" alt="FQE" />
        <span class="round">{left}</span>
        <span class="phase">{phase}</span>
      </div>
      {code ? <span class="code">Room {code}</span> : <span />}
      <span style={{ display: "flex", alignItems: "baseline", gap: 14 }}>
        {timerLabel && <span style={{ fontSize: 20, color: "var(--muted)" }}>{timerLabel}</span>}
        {ms !== null && (
          <span class="timer" style={timer?.pausedRemainingMs !== null ? { color: "var(--muted)" } : undefined}>
            {clock(ms)}
          </span>
        )}
      </span>
    </header>
  );
}

export function Callout({ title, body, warn, mono }: { title: ComponentChildren; body?: ComponentChildren; warn?: boolean; mono?: boolean }) {
  return (
    <div class="mon-callout" style={warn ? { borderLeftColor: "var(--warn)" } : undefined}>
      <span style={{ fontSize: mono ? 26 : 24, fontWeight: 600, fontFamily: mono ? "var(--font-num)" : undefined, color: warn ? "var(--warn)" : undefined }}>{title}</span>
      {body && <span style={{ fontSize: 19, color: warn ? "var(--text)" : "var(--muted)", lineHeight: 1.4 }}>{body}</span>}
    </div>
  );
}

/** A horizontal share bar row (positioning and submissions). */
export function ShareRow({ label, share, strong }: { label: string; share: number; strong?: boolean }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "110px 1fr 64px", gap: 12, alignItems: "center", fontSize: 18 }}>
      <span>{label}</span>
      <div style={{ height: 22, background: "var(--surface-2)" }}>
        <div style={{ width: `${Math.round(share * 100)}%`, height: 22, background: strong ? "var(--text)" : "var(--muted)" }} />
      </div>
      <span class="num" style={{ textAlign: "right" }}>
        {Math.round(share * 100)}%
      </span>
    </div>
  );
}
