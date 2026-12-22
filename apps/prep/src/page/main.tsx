import interBold from "@fontsource/inter/files/inter-latin-700-normal.woff2?url";
import interMedium from "@fontsource/inter/files/inter-latin-500-normal.woff2?url";
import interRegular from "@fontsource/inter/files/inter-latin-400-normal.woff2?url";
import interSemi from "@fontsource/inter/files/inter-latin-600-normal.woff2?url";
import monoMedium from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2?url";
import monoRegular from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?url";
import soraBold from "@fontsource/sora/files/sora-latin-700-normal.woff2?url";
import { render } from "preact";
import { App } from "./App.tsx";
import "./kit.css";

// Latin subsets only, as woff2, inlined into the page so it works offline.
const faces: Array<[string, number, string]> = [
  ["Inter", 400, interRegular],
  ["Inter", 500, interMedium],
  ["Inter", 600, interSemi],
  ["Inter", 700, interBold],
  ["IBM Plex Mono", 400, monoRegular],
  ["IBM Plex Mono", 500, monoMedium],
  ["Sora", 700, soraBold],
];
const style = document.createElement("style");
style.textContent = faces.map(([family, weight, src]) => `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url(${src}) format("woff2")}`).join("\n");
document.head.append(style);

render(<App />, document.getElementById("app")!);
