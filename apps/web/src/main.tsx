import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/sora/700.css";
import "./styles/app.css";
import type { ComponentType } from "preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

/**
 * One app, one screen per path. Each screen loads as its own chunk, so a
 * phone downloads the player code only, never the console or plan editor.
 */
type Page = { load: () => Promise<{ default: ComponentType<{ code: string }> }>; code: string };

function route(path: string): Page | null {
  const [, first = "", code = ""] = path.split("/");
  let c: string;
  try {
    c = decodeURIComponent(code).toUpperCase();
  } catch {
    return null;
  }
  switch (first) {
    case "":
      return { load: () => import("./Home.tsx"), code: "" };
    case "join":
    case "play":
      return { load: () => import("./player/PlayerApp.tsx"), code: c };
    case "host":
      return { load: () => import("./host/HostApp.tsx"), code: c };
    case "watch":
      return { load: () => import("./host/SpectatorApp.tsx"), code: c };
    case "console":
      return { load: () => import("./console/ConsoleApp.tsx"), code: c };
    case "plan":
      return { load: () => import("./plan/PlanApp.tsx"), code: "" };
    default:
      return null;
  }
}

function App() {
  const page = route(location.pathname);
  const [Comp, setComp] = useState<ComponentType<{ code: string }> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    page
      ?.load()
      .then((m) => setComp(() => m.default))
      .catch(() => setFailed(true));
  }, []);
  if (!page) return <p style={{ padding: 24 }}>Page not found. <a href="/">Start here</a>.</p>;
  if (failed) return <p style={{ padding: 24 }}>The page could not load. Check the connection and reload.</p>;
  return Comp ? <Comp code={page.code} /> : null;
}

render(<App />, document.getElementById("app")!);
