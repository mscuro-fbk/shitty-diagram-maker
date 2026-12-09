// Where diagrams are read from and saved to.
//  - Local (npm start): the Vite dev server's file API, on the docs folder on disk.
//  - Folder (the online page, Chrome/Edge): a folder on this computer, see folder.ts.
//  - GitHub (the Pages build, or ?github): the GitHub REST API with the user's
//    own access token, kept in this browser's localStorage. Each save is one
//    commit with the JSON and the SVGs it renders to.
import wasmUrl from "harfbuzzjs/dist/harfbuzz-subset.wasm?url";
import type { Loader } from "../render/fonts";
import { cardJson, cardPath, sceneFiles, sceneJson, sceneOutputs, scenePath, validKey, type OutFile } from "../render/outputs";
import type { Card, Scene } from "../render/types";

export interface SceneInfo { key: string; card: string; name: string; outputs: Scene["outputs"] }
export interface Listing { scenes: SceneInfo[]; cards: Record<string, Card | null>; where: string }
export interface SaveSet {
  scenes: { key: string; scene: Scene }[]; cards: { card: string; data: Card }[];
  removed?: { key: string; scene: Scene }[];      // diagrams to delete, with all their files
}

export interface Backend {
  kind: "local" | "folder" | "github";
  list(): Promise<Listing>;
  readScene(key: string): Promise<Scene>;
  /** Write scenes (and their SVGs) and cards; returns the files written. */
  save(set: SaveSet): Promise<string[]>;
  create(key: string, sc: Scene): Promise<string[]>;
  buildAll(): Promise<string[]>;
  /** The site's diagram CSS and fonts, so the canvas looks like the site. */
  siteCss(): Promise<string>;
}

/** Fonts and the subsetter for the gallery copies, from this app's own files. */
export const browserLoader: Loader = async (file) => {
  const url = file === "harfbuzz-subset.wasm" ? wasmUrl : import.meta.env.BASE_URL + file;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`cannot load ${file}`);
  return r.arrayBuffer();
};

async function json<T>(r: Response): Promise<T> {
  const v = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((v as { error?: string; message?: string }).error ?? (v as { message?: string }).message ?? r.statusText);
  return v as T;
}

// ---- local ------------------------------------------------------------------------
export class LocalBackend implements Backend {
  kind = "local" as const;
  async list(): Promise<Listing> {
    const v = await json<{ docs: string; scenes: SceneInfo[]; cards: Record<string, Card | null> }>(await fetch("/api/scenes"));
    return { scenes: v.scenes, cards: v.cards, where: v.docs };
  }
  async readScene(key: string) { return json<Scene>(await fetch(`/api/scene?key=${encodeURIComponent(key)}`)); }
  async save(set: SaveSet) {
    const out: string[] = [];
    for (const { key, scene } of set.scenes) {
      const r = await json<{ changed: string[] }>(await fetch(`/api/scene?key=${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify(scene) }));
      out.push(scenePath(key), ...r.changed);
    }
    for (const { card, data } of set.cards) {
      await json(await fetch(`/api/card?card=${card}`, { method: "PUT", body: JSON.stringify(data) }));
      out.push(cardPath(card));
    }
    for (const { key } of set.removed ?? [])
      out.push(...(await json<{ removed: string[] }>(await fetch(`/api/scene?key=${encodeURIComponent(key)}`, { method: "DELETE" }))).removed.map(p => `−${p}`));
    return out;
  }
  async create(key: string, sc: Scene) {
    const r = await json<{ changed: string[] }>(await fetch(`/api/scene?key=${encodeURIComponent(key)}`, { method: "POST", body: JSON.stringify(sc) }));
    return [scenePath(key), ...r.changed];
  }
  async buildAll() { return (await json<{ changed: string[] }>(await fetch("/api/build", { method: "POST" }))).changed; }
  async siteCss() { return (await fetch("/site.css")).text(); }
}

// ---- GitHub ---------------------------------------------------------------------------
export interface GitHubConfig { repo: string; branch: string; docs: string; token: string; api?: string }   // api: for tests (a mock); default GitHub
const CFG = "diagram-editor.github";

export function loadConfig(): GitHubConfig | null {
  const q = new URLSearchParams(location.search);
  const saved = JSON.parse(localStorage.getItem(CFG) ?? "null") as GitHubConfig | null;
  const c: GitHubConfig = { repo: "", branch: "main", docs: "docs", token: "", ...saved };
  // ?repo=owner/name&branch=…&docs=… prefill (a link you can bookmark; never the token)
  if (q.get("repo")) c.repo = q.get("repo")!;
  if (q.get("branch")) c.branch = q.get("branch")!;
  if (q.get("docs") !== null) c.docs = q.get("docs")!;
  return c;
}
export function storeConfig(c: GitHubConfig) { localStorage.setItem(CFG, JSON.stringify(c)); }
export function signOut() {
  const c = loadConfig();
  if (c) storeConfig({ ...c, token: "" });
}

const enc = new TextEncoder(), dec = new TextDecoder();
/** Git's blob id for a text: sha1("blob <len>\0" + bytes). */
async function blobSha(text: string): Promise<string> {
  const body = enc.encode(text), head = enc.encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  const h = new Uint8Array(await crypto.subtle.digest("SHA-1", all));
  return [...h].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function pool<T, R>(items: T[], n: number, f: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await f(items[i]); }
  }));
  return out;
}

export class GitHubBackend implements Backend {
  kind = "github" as const;
  private shas = new Map<string, string>();      // repo path -> blob sha, as last seen
  private scenes = new Map<string, Scene>();
  constructor(private c: GitHubConfig, private onProgress?: (msg: string) => void) {}

  private get prefix() { return this.c.docs ? this.c.docs.replace(/\/+$/, "") + "/" : ""; }
  private api(path: string, init: RequestInit = {}) {
    return fetch(`${this.c.api ?? "https://api.github.com"}/repos/${this.c.repo}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.c.token}`, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", ...(init.headers ?? {}),
      },
    });
  }
  private async head(): Promise<{ commit: string; tree: string }> {
    const ref = await json<{ object: { sha: string } }>(await this.api(`/git/ref/heads/${encodeURIComponent(this.c.branch)}`));
    const commit = await json<{ tree: { sha: string } }>(await this.api(`/git/commits/${ref.object.sha}`));
    return { commit: ref.object.sha, tree: commit.tree.sha };
  }
  private async tree(sha: string): Promise<Map<string, string>> {
    const t = await json<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>(await this.api(`/git/trees/${sha}?recursive=1`));
    if (t.truncated) throw new Error("the repository is too large to list in one go");
    return new Map(t.tree.filter(e => e.type === "blob").map(e => [e.path, e.sha]));
  }
  private async readText(path: string): Promise<string> {
    const sha = this.shas.get(path);
    if (!sha) throw new Error(`${path} is not in ${this.c.repo}@${this.c.branch}`);
    const b = await json<{ content: string }>(await this.api(`/git/blobs/${sha}`));
    return dec.decode(Uint8Array.from(atob(b.content.replace(/\n/g, "")), c => c.charCodeAt(0)));
  }
  private async readBytes(path: string): Promise<Uint8Array> {
    const b = await json<{ content: string }>(await this.api(`/git/blobs/${this.shas.get(path)}`));
    return Uint8Array.from(atob(b.content.replace(/\n/g, "")), c => c.charCodeAt(0));
  }

  async list(): Promise<Listing> {
    this.onProgress?.(`Reading ${this.c.repo} (${this.c.branch})…`);
    const { tree } = await this.head();
    this.shas = await this.tree(tree);
    const re = new RegExp(`^${this.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}diagrams/([a-z0-9-]+)/([A-Za-z0-9_-]+)\\.json$`);
    const keys = [...this.shas.keys()].map(p => re.exec(p)).filter(Boolean).map(m => `${m![1]}/${m![2]}`).sort();
    if (!keys.length) throw new Error(`no diagrams found under ${this.prefix}diagrams/ in ${this.c.repo}@${this.c.branch}`);
    let done = 0;
    const scenes = await pool(keys, 8, async key => {
      const sc = JSON.parse(await this.readText(this.prefix + scenePath(key))) as Scene;
      this.scenes.set(key, sc);
      this.onProgress?.(`Loading diagrams… ${++done}/${keys.length}`);
      return sc;
    });
    const cards: Record<string, Card | null> = {};
    for (const key of keys) {
      const card = key.split("/")[0];
      if (card in cards) continue;
      const p = this.prefix + cardPath(card);
      cards[card] = this.shas.has(p) ? JSON.parse(await this.readText(p)) : null;
    }
    this.onProgress?.("");
    return {
      scenes: keys.map((key, i) => ({ key, card: key.split("/")[0], name: key.split("/")[1], outputs: scenes[i].outputs })),
      cards, where: `github.com/${this.c.repo} · ${this.c.branch}`,
    };
  }

  async readScene(key: string) {
    const sc = this.scenes.get(key);
    if (!sc) throw new Error(`unknown diagram ${key}`);
    return structuredClone(sc);
  }

  /** One commit with the given files (only those that differ). `sources`: the
   *  files the user edited, which must not have changed on GitHub meanwhile. */
  private async commit(files: OutFile[], sources: Set<string>, message: string, isNew = false, del: string[] = []): Promise<string[]> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const head = await this.head();
      const remote = await this.tree(head.tree);
      const changes: { path: string; content: string | null; sha: string | null }[] = [];
      for (const f of del) {
        const path = this.prefix + f;
        if (!remote.has(path)) continue;
        if (sources.has(f) && remote.get(path) !== this.shas.get(path))
          throw new Error(`${f} was changed on GitHub since you opened it. Reload before deleting it.`);
        changes.push({ path, content: null, sha: null });
      }
      for (const f of files) {
        const path = this.prefix + f.path;
        const sha = await blobSha(f.content);
        if (remote.get(path) === sha) continue;
        if (sources.has(f.path)) {
          if (isNew && remote.has(path)) throw new Error(`${f.path} already exists on GitHub`);
          if (!isNew && remote.get(path) !== this.shas.get(path))
            throw new Error(`${f.path} was changed on GitHub since you opened it (by another save or push). Reload to get the latest version; your edits here are not saved.`);
        }
        changes.push({ path, content: f.content, sha });
      }
      if (!changes.length) { this.shas = remote; return []; }
      const tree = await json<{ sha: string }>(await this.api("/git/trees", {
        method: "POST", body: JSON.stringify({ base_tree: head.tree, tree: changes.map(c => c.content === null
          ? { path: c.path, mode: "100644", type: "blob", sha: null }
          : { path: c.path, mode: "100644", type: "blob", content: c.content }) }),
      }));
      const commit = await json<{ sha: string }>(await this.api("/git/commits", {
        method: "POST", body: JSON.stringify({ message, tree: tree.sha, parents: [head.commit] }),
      }));
      const r = await this.api(`/git/refs/heads/${encodeURIComponent(this.c.branch)}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha }) });
      if (r.status === 422 && attempt < 2) continue;     // someone pushed in between: redo on the new head
      await json(r);
      this.shas = remote;
      for (const c of changes) if (c.sha) this.shas.set(c.path, c.sha); else this.shas.delete(c.path);
      return changes.map(c => (c.sha ? "" : "−") + c.path.slice(this.prefix.length));
    }
    throw new Error("the branch kept moving; try again");
  }

  async save(set: SaveSet) {
    const files: OutFile[] = [], sources = new Set<string>();
    for (const { key, scene } of set.scenes) {
      validKey(key);
      files.push({ path: scenePath(key), content: sceneJson(scene) }, ...await sceneOutputs(scene, browserLoader));
      sources.add(scenePath(key));
    }
    for (const { card, data } of set.cards) { files.push({ path: cardPath(card), content: cardJson(data) }); sources.add(cardPath(card)); }
    const del: string[] = [];
    for (const { key, scene } of set.removed ?? []) { validKey(key); del.push(...sceneFiles(key, scene)); sources.add(scenePath(key)); }
    const names = [...set.scenes.map(s => s.key), ...set.cards.map(c => `${c.card} card`)];
    const gone = (set.removed ?? []).map(r => r.key);
    const message = gone.length ? `Delete diagram${gone.length > 1 ? "s" : ""} ${gone.join(", ")}` : `Edit diagrams: ${names.join(", ")}`;
    const written = await this.commit(files, sources, `${message}\n\nSaved with Shitty Diagram Maker.`, false, del);
    for (const { key, scene } of set.scenes) this.scenes.set(key, structuredClone(scene));
    for (const { key } of set.removed ?? []) this.scenes.delete(key);
    return written;
  }

  async create(key: string, sc: Scene) {
    validKey(key);
    const files = [{ path: scenePath(key), content: sceneJson(sc) }, ...await sceneOutputs(sc, browserLoader)];
    const written = await this.commit(files, new Set([scenePath(key)]), `Add diagram ${key}\n\nSaved with Shitty Diagram Maker.`, true);
    this.scenes.set(key, structuredClone(sc));
    return written;
  }

  async buildAll() {
    const files: OutFile[] = [];
    let n = 0;
    for (const sc of this.scenes.values()) {
      files.push(...await sceneOutputs(sc, browserLoader));
      this.onProgress?.(`Rendering… ${++n}/${this.scenes.size}`);
    }
    this.onProgress?.("");
    return this.commit(files, new Set(), "Rebuild diagram SVGs\n\nSaved with Shitty Diagram Maker.");
  }

  async siteCss() {
    // the site's own diagram CSS, and its Inter, with the font files from the repo
    const read = (p: string) => this.shas.has(this.prefix + p) ? this.readText(this.prefix + p) : Promise.resolve("");
    let fonts = await read("assets/css/fonts.css");
    for (const m of [...new Set(fonts.match(/url\(\/fonts\/[^)]+\)/g) ?? [])]) {
      const p = this.prefix + "static" + m.slice(4, -1);
      if (!this.shas.has(p)) continue;
      const url = URL.createObjectURL(new Blob([await this.readBytes(p) as BlobPart], { type: "font/woff2" }));
      fonts = fonts.split(m).join(`url(${url})`);
    }
    return fonts + "\n" + await read("assets/css/diagram-card.css");
  }
}
