// Folder mode: the online page reads and writes a docs folder on this computer
// through the browser's File System Access API (Chrome, Edge and other
// Chromium browsers). No server and no token: the browser asks once to allow
// the folder, and once per visit to confirm it. Commit and push with git as usual.
import { cardJson, cardPath, sceneFiles, sceneJson, sceneOutputs, scenePath, validKey, type OutFile } from "../render/outputs";
import type { Card, Scene } from "../render/types";
import { browserLoader, type Backend, type Listing, type SaveSet } from "./backend";

// the parts of the API that TypeScript's DOM types do not have yet
type Perm = "granted" | "denied" | "prompt";
interface Dir extends FileSystemDirectoryHandle {
  queryPermission(o: { mode: "readwrite" }): Promise<Perm>;
  requestPermission(o: { mode: "readwrite" }): Promise<Perm>;
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
}
declare global { interface Window { showDirectoryPicker?(o?: { id?: string; mode?: "readwrite" }): Promise<FileSystemDirectoryHandle> } }

export const folderSupported = () => typeof window.showDirectoryPicker === "function";

// ---- remembering the folder between visits (IndexedDB can store the handle) ----
const DB = "shitty-diagram-maker", STORE = "kv", KEY = "folder";
function idb<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((res, rej) => {
    const o = indexedDB.open(DB, 1);
    o.onupgradeneeded = () => o.result.createObjectStore(STORE);
    o.onerror = () => rej(o.error);
    o.onsuccess = () => {
      const r = f(o.result.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => res(r.result as T); r.onerror = () => rej(r.error);
    };
  });
}
export const rememberedFolder = () => idb<FileSystemDirectoryHandle | undefined>("readonly", s => s.get(KEY)).catch(() => undefined);
export const rememberFolder = (d: FileSystemDirectoryHandle) => idb("readwrite", s => s.put(d, KEY));
export const forgetFolder = () => idb("readwrite", s => s.delete(KEY));

/** Ask for a folder: the docs folder, or the repository holding docs/. */
export async function pickFolder(): Promise<FileSystemDirectoryHandle> {
  return window.showDirectoryPicker!({ id: "docs", mode: "readwrite" });
}
/** Permission for this visit; must run in a click handler when it has to ask. */
export async function allow(d: FileSystemDirectoryHandle): Promise<boolean> {
  const h = d as Dir;
  if (!h.queryPermission) return true;                 // e.g. the origin-private test folder
  if (await h.queryPermission({ mode: "readwrite" }) === "granted") return true;
  return await h.requestPermission({ mode: "readwrite" }) === "granted";
}

const exists = async (f: () => Promise<unknown>) => { try { await f(); return true; } catch { return false; } };

export class FolderBackend implements Backend {
  kind = "folder" as const;
  private docs!: FileSystemDirectoryHandle;
  private loaded = new Map<string, string>();          // path -> text as last read or written
  constructor(private root: FileSystemDirectoryHandle) {}

  /** The docs folder: the first folder, from the chosen one down to three
   *  levels below it, that holds both diagrams/ and assets/. */
  async init() {
    const skip = new Set(["node_modules", "public", "resources", "static", "content", "layouts", "themes"]);
    const isDocs = async (d: FileSystemDirectoryHandle) =>
      await exists(() => d.getDirectoryHandle("diagrams")) && await exists(() => d.getDirectoryHandle("assets"));
    let level: { d: FileSystemDirectoryHandle; path: string }[] = [{ d: this.root, path: this.root.name }];
    for (let depth = 0; depth <= 3 && level.length; depth++) {
      for (const x of level) if (await isDocs(x.d)) { this.docs = x.d; this.docsName = x.path; return this; }
      const next: typeof level = [];
      for (const x of level) for await (const e of (x.d as Dir).values())
        if (e.kind === "directory" && !e.name.startsWith(".") && !skip.has(e.name)) next.push({ d: e as FileSystemDirectoryHandle, path: `${x.path}/${e.name}` });
      level = next.slice(0, 400);
    }
    // the diagrams folder itself, or a folder inside the docs: say which one to pick
    let inner = false;
    for await (const e of (this.root as Dir).values())
      if (e.kind === "directory" && await exists(() => (e as FileSystemDirectoryHandle).getFileHandle("overview.json"))) { inner = true; break; }
    if (inner) throw new Error(`“${this.root.name}” is the diagrams folder itself. Choose the folder above it (the site's docs folder, with diagrams/ and assets/).`);
    // say what the browser actually handed over, to tell a wrong folder from a wrong branch
    const seen: string[] = [];
    for await (const e of (this.root as Dir).values()) seen.push(e.kind === "directory" ? e.name + "/" : e.name);
    seen.sort();
    const hint = seen.includes("assets/") && !seen.includes("diagrams/")
      ? " It has assets/ but no diagrams/: is this copy of the repository on the branch with the diagrams (docs-redesign), and pulled?"
      : seen.includes("docs/") ? " Its docs/ has no diagrams/: is this copy on the branch with the diagrams, and pulled?" : "";
    throw new Error(`No diagrams found in “${this.root.name}”.${hint} The folder contains: ${seen.slice(0, 30).join(", ") || "nothing"}${seen.length > 30 ? ", …" : ""}.`);
  }
  private docsName = "";
  get name() { return this.docsName; }

  private async dir(parts: string[], create = false) {
    let d = this.docs;
    for (const p of parts) d = await d.getDirectoryHandle(p, { create });
    return d;
  }
  private async file(path: string, create = false) {
    const parts = path.split("/");
    return (await this.dir(parts.slice(0, -1), create)).getFileHandle(parts.at(-1)!, { create });
  }
  private async readText(path: string) { return (await (await this.file(path)).getFile()).text(); }
  private async readTextOr(path: string): Promise<string | null> { try { return await this.readText(path); } catch { return null; } }
  private async write(path: string, content: string) {
    const w = await (await this.file(path, true)).createWritable();
    await w.write(content); await w.close();
    this.loaded.set(path, content);
  }
  /** Write the files that differ from what is on disk; returns those written. */
  private async writeAll(files: OutFile[]) {
    const out: string[] = [];
    for (const f of files) {
      if (await this.readTextOr(f.path) === f.content) continue;
      await this.write(f.path, f.content); out.push(f.path);
    }
    return out;
  }
  /** Refuse to overwrite a source file changed on disk since it was opened (a git pull, another tab). */
  private async unchanged(path: string) {
    const now = await this.readTextOr(path), then = this.loaded.get(path);
    if (then !== undefined && now !== null && now !== then)
      throw new Error(`${path} changed on disk since you opened it (a git pull or another window?). Reload to get the latest version; your edits here are not saved.`);
  }

  async list(): Promise<Listing> {
    const scenes: Listing["scenes"] = [], cards: Record<string, Card | null> = {};
    const cardsDir = (await this.dir(["diagrams"])) as Dir;
    const names: string[] = [];
    for await (const e of cardsDir.values()) if (e.kind === "directory") names.push(e.name);
    for (const card of names.sort()) {
      const files: string[] = [];
      for await (const e of ((await cardsDir.getDirectoryHandle(card)) as Dir).values())
        if (e.kind === "file" && e.name.endsWith(".json")) files.push(e.name.slice(0, -5));
      for (const name of files.sort()) {
        const key = `${card}/${name}`;
        const text = await this.readText(scenePath(key));
        this.loaded.set(scenePath(key), text);
        scenes.push({ key, card, name, outputs: (JSON.parse(text) as Scene).outputs });
      }
      const c = await this.readTextOr(cardPath(card));
      if (c !== null) this.loaded.set(cardPath(card), c);
      cards[card] = c === null ? null : JSON.parse(c);
    }
    if (!scenes.length) throw new Error(`no diagrams in ${this.name}/diagrams/`);
    return { scenes, cards, where: this.name };
  }
  async readScene(key: string) {
    validKey(key);
    const text = await this.readText(scenePath(key));
    this.loaded.set(scenePath(key), text);
    return JSON.parse(text) as Scene;
  }
  async save(set: SaveSet) {
    for (const { key } of set.scenes) { validKey(key); await this.unchanged(scenePath(key)); }
    for (const { card } of set.cards) await this.unchanged(cardPath(card));
    const files: OutFile[] = [];
    for (const { key, scene } of set.scenes) files.push({ path: scenePath(key), content: sceneJson(scene) }, ...await sceneOutputs(scene, browserLoader));
    for (const { card, data } of set.cards) files.push({ path: cardPath(card), content: cardJson(data) });
    for (const { key } of set.removed ?? []) { validKey(key); await this.unchanged(scenePath(key)); }
    const out = await this.writeAll(files);
    for (const { key, scene } of set.removed ?? []) for (const p of sceneFiles(key, scene)) {
      const parts = p.split("/");
      try { await (await this.dir(parts.slice(0, -1))).removeEntry(parts.at(-1)!); out.push(`−${p}`); this.loaded.delete(p); }
      catch { /* already gone */ }
    }
    return out;
  }
  async create(key: string, sc: Scene) {
    validKey(key);
    if (await this.readTextOr(scenePath(key)) !== null) throw new Error(`${key} already exists`);
    return this.writeAll([{ path: scenePath(key), content: sceneJson(sc) }, ...await sceneOutputs(sc, browserLoader)]);
  }
  async buildAll() {
    const { scenes } = await this.list();
    const files: OutFile[] = [];
    for (const s of scenes) files.push(...await sceneOutputs(await this.readScene(s.key), browserLoader));
    return this.writeAll(files);
  }
  async siteCss() {
    let fonts = await this.readTextOr("assets/css/fonts.css") ?? "";
    for (const m of [...new Set(fonts.match(/url\(\/fonts\/[^)]+\)/g) ?? [])]) {
      try {
        const f = await (await this.file("static" + m.slice(4, -1))).getFile();
        fonts = fonts.split(m).join(`url(${URL.createObjectURL(f)})`);
      } catch { /* a missing font file: the browser falls back */ }
    }
    return fonts + "\n" + (await this.readTextOr("assets/css/diagram-card.css") ?? "");
  }
}
