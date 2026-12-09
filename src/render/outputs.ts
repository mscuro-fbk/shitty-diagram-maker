// The files a scene renders to, as paths relative to the docs folder: its SVG
// in assets/diagrams/ and, for gallery pictures, the self-contained copy in
// static/figures/ (palette and an Inter subset baked in).
import { embeddedFonts, type Loader } from "./fonts";
import { renderScene, standalone } from "./render";
import type { Scene } from "./types";

export interface OutFile { path: string; content: string }

export async function sceneOutputs(sc: Scene, load: Loader): Promise<OutFile[]> {
  const svg = renderScene(sc);
  const out: OutFile[] = [];
  if (sc.outputs.asset) out.push({ path: `assets/diagrams/${sc.outputs.asset}`, content: svg });
  for (const st of sc.outputs.static ?? [])
    out.push({ path: `static/figures/${st.file}`, content: standalone(svg, st.css, await embeddedFonts(svg, load)) });
  return out;
}

/** Every file a scene owns: its JSON and what it renders to (for deleting it). */
export const sceneFiles = (key: string, sc: Scene): string[] => [
  scenePath(key),
  ...(sc.outputs.asset ? [`assets/diagrams/${sc.outputs.asset}`] : []),
  ...(sc.outputs.static ?? []).map(st => `static/figures/${st.file}`),
];

/** The gallery copy of any scene (for the preview), even one without a static output. */
export async function galleryCopy(sc: Scene, load: Loader): Promise<string> {
  const svg = renderScene(sc);
  return standalone(svg, sc.outputs.static?.[0]?.css ?? "standalone", await embeddedFonts(svg, load));
}

/** Scene keys ("card/name") <-> file paths, relative to the docs folder. */
export const scenePath = (key: string) => `diagrams/${key}.json`;
export const cardPath = (card: string) => `assets/diagrams/${card}/card.json`;
export function validKey(key: string): [string, string] {
  const m = /^([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/.exec(key);
  if (!m) throw new Error(`bad diagram name: ${key}`);
  return [m[1], m[2]];
}

export const sceneJson = (sc: Scene) => JSON.stringify(sc, null, 1) + "\n";
export const cardJson = (c: unknown) => JSON.stringify(c, null, 2) + "\n";
