import { parentPort, workerData } from "node:worker_threads";
import { preflight, type SessionPlan } from "@stop-out/engine";
import { dataAccess } from "./data.ts";

/** Runs one preflight off the server's event loop, so live rooms keep their timers. */
const input = workerData as { plan: SessionPlan; players: number; dataDir: string | undefined };
const data = dataAccess(input.dataDir);
parentPort!.postMessage(preflight(input.plan, { players: input.players, sessions: 6, loadEpisode: data.loadEpisode }));
