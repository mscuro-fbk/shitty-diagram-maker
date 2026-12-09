// Local mode: file access to the docs site on this machine. Scenes
// (docs/diagrams/<card>/<name>.json, the source), card.json (titles and
// captions), and the rendered outputs (docs/assets/diagrams/…, docs/static/figures/…).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Loader } from "../src/render/fonts";
import { cardJson, cardPath, sceneFiles, sceneJson, sceneOutputs, scenePath, validKey } from "../src/render/outputs";
import type { Card, Scene } from "../src/render/types";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function docsDir(): string {
  if (process.env.DOCS_DIR) return path.resolve(process.env.DOCS_DIR);
  const f = path.join(ROOT, "editor.config.json");
  if (!fs.existsSync(f)) throw new Error("Where is the docs folder? Copy editor.config.example.json to editor.config.json and set \"docs\", or set DOCS_DIR.");
  return path.resolve(ROOT, JSON.parse(fs.readFileSync(f, "utf8")).docs);
}
const inDocs = (rel: string) => path.join(docsDir(), rel);

/** Fonts and the subsetter, from public/ and node_modules. */
export const nodeLoader: Loader = async (file) => {
  const p = file === "harfbuzz-subset.wasm"
    ? path.join(ROOT, "node_modules", "harfbuzzjs", "dist", "harfbuzz-subset.wasm")
    : path.join(ROOT, "public", file);
  const b = await fs.promises.readFile(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

export interface SceneInfo { key: string; card: string; name: string; outputs: Scene["outputs"] }

export function listScenes(): SceneInfo[] {
  const out: SceneInfo[] = [];
  const dir = inDocs("diagrams");
  for (const card of fs.readdirSync(dir).sort()) {
    if (!fs.statSync(path.join(dir, card)).isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(dir, card)).sort()) {
      if (!f.endsWith(".json")) continue;
      const name = f.slice(0, -5);
      const sc = JSON.parse(fs.readFileSync(path.join(dir, card, f), "utf8")) as Scene;
      out.push({ key: `${card}/${name}`, card, name, outputs: sc.outputs });
    }
  }
  return out;
}

export function readScene(key: string): Scene {
  validKey(key);
  return JSON.parse(fs.readFileSync(inDocs(scenePath(key)), "utf8"));
}
export function writeScene(key: string, sc: Scene): void {
  validKey(key);
  fs.writeFileSync(inDocs(scenePath(key)), sceneJson(sc));
}
/** A new scene file; refuses to overwrite one. */
export function createScene(key: string, sc: Scene): void {
  validKey(key);
  const f = inDocs(scenePath(key));
  if (fs.existsSync(f)) throw new Error(`${key} already exists`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, sceneJson(sc));
}

/** Delete a scene: its JSON and the files it renders to. Returns those removed. */
export function deleteScene(key: string): string[] {
  validKey(key);
  const sc = readScene(key);
  return sceneFiles(key, sc).filter(p => {
    const f = inDocs(p);
    if (!fs.existsSync(f)) return false;
    fs.rmSync(f); return true;
  });
}

export function readCard(card: string): Card | null {
  validKey(card + "/x");
  const f = inDocs(cardPath(card));
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
}
export function writeCard(card: string, c: Card): void {
  validKey(card + "/x");
  fs.mkdirSync(path.dirname(inDocs(cardPath(card))), { recursive: true });
  fs.writeFileSync(inDocs(cardPath(card)), cardJson(c));
}

/** Render the scenes' outputs and write those that changed; returns them. */
export async function buildScenes(scenes: Scene[]): Promise<string[]> {
  const changed: string[] = [];
  for (const sc of scenes) for (const o of await sceneOutputs(sc, nodeLoader)) {
    const f = inDocs(o.path);
    if (fs.existsSync(f) && fs.readFileSync(f, "utf8") === o.content) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, o.content);
    changed.push(o.path);
  }
  return changed;
}

export const allScenes = (): Scene[] => listScenes().map(s => readScene(s.key));
