import type { Ack } from "@stop-out/server/protocol";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { io, type Socket } from "socket.io-client";

export type { Ack };

export type SocketAuth =
  | { room: string; role: "player"; token: string; deviceId: string }
  | { room: string; role: "host" | "spectator" | "facilitator"; key: string };

export type ConnStatus = "connecting" | "live" | "reconnecting" | "refused";

export interface Conn<V> {
  view: V | null;
  status: ConnStatus;
  /** Why the server refused the connection (bad key, device awaiting approval). */
  error: string | null;
  /** Server clock minus this device's clock, in ms; timers use the server's. */
  offsetMs: number;
  send: (type: string, payload?: Record<string, unknown>) => Promise<Ack>;
}

const ACK_TIMEOUT_MS = 5000;
const RETRIES = 3;
/** A refused phone (new device awaiting approval) asks again this often. */
const REFUSED_RETRY_MS = 4000;

let cidCounter = 0;
const newCid = () => `${Date.now().toString(36)}-${(cidCounter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/**
 * One live connection to a room. The server pushes the whole view for this
 * screen on every change, so a reconnect needs no catch-up logic. Commands
 * carry a client id; a retry after a lost acknowledgment reuses it, and
 * the server applies it once.
 */
export function useRoom<V extends { room?: { serverNow: number } }>(auth: SocketAuth | null): Conn<V> {
  const [view, setView] = useState<V | null>(null);
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [offsetMs, setOffset] = useState(0);
  const socketRef = useRef<Socket | null>(null);
  const key = auth ? JSON.stringify(auth) : "";

  useEffect(() => {
    if (!auth) return;
    const s = io({ auth, transports: ["websocket", "polling"], reconnectionDelay: 500, reconnectionDelayMax: 5000 });
    socketRef.current = s;
    let retry: ReturnType<typeof setTimeout> | null = null;
    s.on("connect", () => {
      setStatus("live");
      setError(null);
    });
    s.on("disconnect", () => setStatus("reconnecting"));
    s.on("connect_error", (err: Error) => {
      // A refusal by the server's auth check is not retried automatically by Socket.IO.
      if (!s.active) {
        setStatus("refused");
        setError(err.message);
        retry = setTimeout(() => s.connect(), REFUSED_RETRY_MS);
      } else setStatus("reconnecting");
    });
    s.on("view", (v: V) => {
      if (v.room) setOffset(v.room.serverNow - Date.now());
      setView(v);
    });
    return () => {
      if (retry) clearTimeout(retry);
      s.close();
      socketRef.current = null;
    };
  }, [key]);

  const send = useMemo(
    () =>
      async (type: string, payload: Record<string, unknown> = {}): Promise<Ack> => {
        const cid = newCid();
        for (let attempt = 0; attempt < RETRIES; attempt += 1) {
          const s = socketRef.current;
          if (!s || !s.connected) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          try {
            return (await s.timeout(ACK_TIMEOUT_MS).emitWithAck("cmd", { type, cid, ...payload })) as Ack;
          } catch {
            // Lost acknowledgment: try again with the same client id.
          }
        }
        return { ok: false, error: "no connection to the server; your last saved entry still counts" };
      },
    [],
  );

  return { view, status, error, offsetMs, send };
}

export async function postJson<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return (await res.json()) as T;
}

export async function getJson<T>(path: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, { headers });
  return (await res.json()) as T;
}
