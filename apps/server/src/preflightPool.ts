import { Worker } from "node:worker_threads";
import type { PreflightReport, SessionPlan } from "@stop-out/engine";

/** A preflight that runs longer than this is stopped; 1,000 players over 12 rounds takes about a minute. */
export const PREFLIGHT_TIMEOUT_MS = 180_000;

/**
 * Run a preflight in a worker thread. A 1,000-player preflight takes about 35
 * seconds of CPU; on the main thread it would hold every live room's timers
 * and sockets for that long.
 */
export function runPreflight(plan: SessionPlan, players: number, dataDir: string | undefined): Promise<PreflightReport> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./preflightWorker.ts", import.meta.url), {
      workerData: { plan, players, dataDir },
      execArgv: [...process.execArgv, "--disable-warning=ExperimentalWarning"],
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("timed out"))), PREFLIGHT_TIMEOUT_MS);
    worker.once("message", (report: PreflightReport) => finish(() => resolve(report)));
    worker.once("error", (err) => finish(() => reject(err)));
    worker.once("exit", (code) => finish(() => reject(new Error(`worker exited with code ${code}`))));
  });
}
