import { monitorEventLoopDelay } from "node:perf_hooks";
import { buildServer } from "../src/server.ts";
import { EventStore } from "../src/store.ts";

/**
 * The session server as the load test runs it: its own process, so the
 * bots' load does not count against it and it can be killed outright.
 * Usage: node scripts/loadServer.ts <port> <sqlite path>. It answers
 * "metrics" messages over the IPC channel with its memory, CPU, and
 * event-loop delay since it started.
 */
const [port, db] = process.argv.slice(2);
const store = new EventStore(db ?? ":memory:");
const server = await buildServer({ store, allowTimeScale: true });
await server.app.listen({ port: Number(port), host: "127.0.0.1" });

const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
const cpu0 = process.cpuUsage();
const t0 = Date.now();
let peakRss = 0;
let peakHeap = 0;
const sample = () => {
  const m = process.memoryUsage();
  peakRss = Math.max(peakRss, m.rss);
  peakHeap = Math.max(peakHeap, m.heapUsed);
};
setInterval(sample, 200).unref();

process.on("message", (msg: { type?: string }) => {
  if (msg?.type !== "metrics") return;
  sample();
  const cpu = process.cpuUsage(cpu0);
  const sockets = server.io.of("/").sockets.size;
  process.send?.({
    type: "metrics",
    seconds: (Date.now() - t0) / 1000,
    peakRssMb: Math.round(peakRss / 2 ** 20),
    peakHeapMb: Math.round(peakHeap / 2 ** 20),
    cpuSeconds: (cpu.user + cpu.system) / 1e6,
    loopDelayMs: { p50: loop.percentile(50) / 1e6, p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 },
    sockets,
  });
});
process.send?.({ type: "ready" });
