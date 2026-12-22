import { resolve } from "node:path";
import { buildServer } from "./server.ts";
import { EventStore } from "./store.ts";

/**
 * Run the session server. Environment:
 *   PORT          (default 8080)
 *   HOST          (default 0.0.0.0)
 *   STOPOUT_DB    SQLite file for the event log (default ./stopout.sqlite)
 *   STOPOUT_DATA  the repository's data directory (default ../../data)
 *   STOPOUT_WEB   the built web client (default ../web/dist)
 *   STOPOUT_ADMIN_KEY  the organizer key for creating rooms and running
 *                 preflights; set it on any server the public can reach
 */
const store = new EventStore(process.env.STOPOUT_DB ?? "stopout.sqlite");
const server = await buildServer({
  store,
  dataDir: resolve(process.env.STOPOUT_DATA ?? new URL("../../../data", import.meta.url).pathname),
  webDir: resolve(process.env.STOPOUT_WEB ?? new URL("../../web/dist", import.meta.url).pathname),
  logger: true,
  ...(process.env.STOPOUT_ADMIN_KEY ? { adminKey: process.env.STOPOUT_ADMIN_KEY } : {}),
});
if (!process.env.STOPOUT_ADMIN_KEY) server.app.log.warn("STOPOUT_ADMIN_KEY is not set: anyone who reaches this server can create rooms");
const port = Number(process.env.PORT ?? 8080);
await server.app.listen({ port, host: process.env.HOST ?? "0.0.0.0" });

const stop = async () => {
  await server.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
