/**
 * What a browser remembers: its device id, a player's seat in each room,
 * and the facilitator and host keys. Storage can be unavailable (private
 * windows), so every access is guarded and the app still runs, at the
 * cost of rejoining after a reload.
 */
const get = (store: () => Storage, k: string): string | null => {
  try {
    return store().getItem(k);
  } catch {
    return null;
  }
};
const set = (store: () => Storage, k: string, v: string | null): void => {
  try {
    if (v === null) store().removeItem(k);
    else store().setItem(k, v);
  } catch {
    // Storage blocked: keep going without it.
  }
};
const local = () => localStorage;
const session = () => sessionStorage;

let memoryDevice: string | null = null;
export function deviceId(): string {
  const saved = get(local, "stopout:device");
  if (saved) return saved;
  memoryDevice ??= `d-${crypto.randomUUID()}`;
  set(local, "stopout:device", memoryDevice);
  return memoryDevice;
}

export interface Seat {
  playerId: string;
  token: string;
  teamCode: string | null;
}

export function loadSeat(code: string): Seat | null {
  const raw = get(local, `stopout:seat:${code.toUpperCase()}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Seat;
  } catch {
    return null;
  }
}

export const saveSeat = (code: string, seat: Seat | null): void => set(local, `stopout:seat:${code.toUpperCase()}`, seat ? JSON.stringify(seat) : null);

/**
 * A key passed in the link's fragment (never sent to the server in a URL)
 * is kept for this tab and removed from the address bar.
 */
export function takeKey(kind: "facilitator" | "host", code: string): string | null {
  const hash = new URLSearchParams(location.hash.slice(1));
  const fromHash = hash.get("key");
  const k = `stopout:${kind}:${code.toUpperCase()}`;
  if (fromHash) {
    set(session, k, fromHash);
    history.replaceState(null, "", location.pathname + location.search);
    return fromHash;
  }
  return get(session, k);
}

export const saveKey = (kind: "facilitator" | "host", code: string, key: string): void => set(session, `stopout:${kind}:${code.toUpperCase()}`, key);
