import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EpisodeFile, PlanContext } from "@stop-out/engine";

/** Episode files and the plan context from the repository's data directory. */
export function dataAccess(dataDir: string | undefined) {
  const cache = new Map<string, EpisodeFile>();
  const loadEpisode = (key: string): EpisodeFile => {
    if (!dataDir) throw new Error("no data directory configured");
    if (!/^[a-z0-9-]+$/.test(key)) throw new Error(`${key}: custom real-date windows are built in phase 8`);
    let ep = cache.get(key);
    if (!ep) {
      ep = JSON.parse(readFileSync(join(dataDir, "episodes", `${key}.json`), "utf8")) as EpisodeFile;
      cache.set(key, ep);
    }
    return ep;
  };
  const planContext = (): PlanContext => {
    if (!dataDir) return { episodeIds: [], reservedWindows: [] };
    let episodeIds: string[] = [];
    try {
      episodeIds = readdirSync(join(dataDir, "episodes")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    } catch {
      episodeIds = [];
    }
    let reservedWindows: PlanContext["reservedWindows"] = [];
    try {
      const defs = JSON.parse(readFileSync(join(dataDir, "episode_windows.json"), "utf8")) as { episodes: Array<{ id: string; kind: string; start: string; end: string }> };
      reservedWindows = defs.episodes.filter((e) => e.kind === "practice").map(({ id, start, end }) => ({ id, start, end }));
    } catch {
      reservedWindows = [];
    }
    return { episodeIds, reservedWindows };
  };
  return { loadEpisode, planContext };
}
