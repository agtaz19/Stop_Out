import { Monitor } from "./HostApp.tsx";

/** A remote viewer's copy of the shared monitor (remote and hybrid formats). */
export default function SpectatorApp({ code }: { code: string }) {
  return <Monitor code={code} role="spectator" />;
}
