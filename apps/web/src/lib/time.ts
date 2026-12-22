import { useEffect, useState } from "preact/hooks";

/** Re-render on a timer; returns this device's clock. */
export function useNow(intervalMs = 250): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** Time left in the phase on the server's clock, or null when the phase has no timer. */
export function remainingMs(room: { endsAt: number | null; pausedRemainingMs: number | null }, now: number, offsetMs: number): number | null {
  if (room.pausedRemainingMs !== null) return room.pausedRemainingMs;
  if (room.endsAt === null) return null;
  return Math.max(0, room.endsAt - (now + offsetMs));
}
