// Editor state: one draft per opened scene (with its undo history), the
// selection, and the card.json drafts. Components re-render on emit().
import type { Card, Scene } from "../render/types";
import type { Backend } from "./backend";

export type { SceneInfo } from "./backend";
import type { SceneInfo } from "./backend";

export interface Draft {
  key: string; scene: Scene; saved: string;      // JSON as last loaded/saved
  undo: Scene[]; redo: Scene[]; mergeKey?: string; mergeAt?: number;
}

export const clone = <T>(v: T): T => structuredClone(v);

class Store {
  docs = "";
  scenes: SceneInfo[] = [];
  cards: Record<string, Card | null> = {};
  cardsSaved: Record<string, string> = {};
  drafts = new Map<string, Draft>();
  key: string | null = null;
  sel: number[] = [];
  hot: number[] = [];                 // elements to highlight (hovered issue)
  toast = "";
  busy = "";                          // a save or load in progress
  backendKind: Backend["kind"] = "local";
  be: Backend | null = null;
  private subs = new Set<() => void>();

  get draft(): Draft | null { return this.key ? this.drafts.get(this.key) ?? null : null; }
  get scene(): Scene | null { return this.draft?.scene ?? null; }
  dirty(key: string) { const d = this.drafts.get(key); return !!d && JSON.stringify(d.scene) !== d.saved; }
  cardDirty(card: string) { return JSON.stringify(this.cards[card]) !== this.cardsSaved[card]; }

  on(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f); }; }
  emit() { this.subs.forEach(f => f()); }

  /** Change the scene, with undo. mergeKey: consecutive edits of the same
   *  field (typing) within a second make one undo step. */
  commit(mut: (sc: Scene) => void, mergeKey?: string) {
    const d = this.draft;
    if (!d) return;
    const now = Date.now();
    const merge = mergeKey && d.mergeKey === mergeKey && now - (d.mergeAt ?? 0) < 1000;
    if (!merge) { d.undo.push(clone(d.scene)); if (d.undo.length > 300) d.undo.shift(); }
    d.redo = [];
    d.mergeKey = mergeKey; d.mergeAt = now;
    const next = clone(d.scene);
    mut(next);
    d.scene = next;
    this.emit();
  }
  /** Live update while dragging (no history); finish with pushUndo(base). */
  live(sc: Scene) { const d = this.draft; if (d) { d.scene = sc; this.emit(); } }
  pushUndo(base: Scene) { const d = this.draft; if (d) { d.undo.push(base); d.redo = []; d.mergeKey = undefined; this.emit(); } }
  undo() {
    const d = this.draft; if (!d?.undo.length) return;
    d.redo.push(d.scene); d.scene = d.undo.pop()!; d.mergeKey = undefined;
    this.sel = this.sel.filter(i => i < d.scene.elements.length); this.emit();
  }
  redo() {
    const d = this.draft; if (!d?.redo.length) return;
    d.undo.push(d.scene); d.scene = d.redo.pop()!; d.mergeKey = undefined;
    this.sel = this.sel.filter(i => i < d.scene.elements.length); this.emit();
  }
  setSel(s: number[]) { this.sel = s; this.emit(); }
  say(msg: string) { this.toast = msg; this.emit(); setTimeout(() => { if (this.toast === msg) { this.toast = ""; this.emit(); } }, 4000); }
}

export const S = new Store();

export function backend(): Backend {
  if (!S.be) throw new Error("not connected");
  return S.be;
}
export function useBackend(b: Backend) { S.be = b; S.backendKind = b.kind; }

export async function loadList() {
  const v = await backend().list();
  S.docs = v.where; S.scenes = v.scenes; S.cards = v.cards;
  for (const [k, c] of Object.entries(v.cards)) S.cardsSaved[k] = JSON.stringify(c);
  S.emit();
}

export async function open(key: string) {
  if (!S.drafts.has(key)) {
    const sc = await backend().readScene(key);
    S.drafts.set(key, { key, scene: sc, saved: JSON.stringify(sc), undo: [], redo: [] });
  }
  S.key = key; S.sel = []; S.hot = [];
  history.replaceState(null, "", location.search + "#" + key);
  S.emit();
}

/** Save diagrams (default: the open one) and the cards they belong to, at once
 *  (on GitHub: one commit). */
async function saveKeys(keys: string[], allCards = false) {
  const scenes = keys.filter(k => S.dirty(k)).map(k => ({ key: k, scene: S.drafts.get(k)!.scene }));
  const cardNames = allCards ? Object.keys(S.cards) : [...new Set(keys.map(k => k.split("/")[0]))];
  const cards = cardNames.filter(c => S.cards[c] && S.cardDirty(c)).map(c => ({ card: c, data: S.cards[c]! }));
  if (!scenes.length && !cards.length) { S.say("Nothing to save"); return; }
  S.busy = "Saving…"; S.emit();
  try {
    const written = await backend().save({ scenes, cards });
    for (const { key, scene } of scenes) S.drafts.get(key)!.saved = JSON.stringify(scene);
    for (const { card, data } of cards) S.cardsSaved[card] = JSON.stringify(data);
    const where = S.backendKind === "github" ? "Committed" : "Saved";
    S.say(written.length ? `${where}: ${written.join(", ")}` : "Already up to date");
  } finally { S.busy = ""; S.emit(); }
}

export const save = (key = S.key) => key ? saveKeys([key]) : Promise.resolve();

/** Run an action, showing its error (if any) instead of failing silently. */
export function attempt(f: () => Promise<unknown>) {
  return f().catch(e => S.say("Error: " + (e instanceof Error ? e.message : String(e))));
}
export const saveAll = () => saveKeys([...S.drafts.keys()], true);

/** Copy the current diagram to a new one in the same card (its own SVG, no gallery copy). */
export async function duplicate(name: string) {
  const sc = S.scene, key = S.key;
  if (!sc || !key) return;
  const card = key.split("/")[0];
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error("use letters, digits, - and _ only");
  const prefix = sc.id.split("-")[0];
  const copy: Scene = { ...clone(sc), id: `${prefix}-${name}`, outputs: { asset: `${card}/${name}.svg` } };
  S.busy = "Creating…"; S.emit();
  try { await backend().create(`${card}/${name}`, copy); } finally { S.busy = ""; S.emit(); }
  await loadList();
  await open(`${card}/${name}`);
  S.say(`Created ${card}/${name}; add its card entry on the right, and point a box's zoom step at it`);
}

export interface NewDiagram {
  card: string; name: string; title: string;
  template: "step" | "blank";
  newCard?: { title: string };      // a new protocol: its overview + card.json
}
const LEGEND = ["func", "art", "priv", "fs", "proof", "out", "in", "link", "abs", "sq"];

/** A new diagram from scratch. A step gets the same skeleton as the existing
 *  ones (frame, bold title, paragraph) and its entry in card.json; a new
 *  protocol gets an empty overview and a new card.json. */
export async function createNew(o: NewDiagram) {
  const ok = /^[a-z0-9][a-z0-9_-]*$/;
  if (!ok.test(o.card)) throw new Error("protocol name: lower-case letters, digits, - and _ only");
  const name = o.newCard ? "overview" : o.name;
  if (!ok.test(name)) throw new Error("diagram name: lower-case letters, digits, - and _ only");
  const key = `${o.card}/${name}`;
  if (S.scenes.some(s => s.key === key)) throw new Error(`${key} already exists`);
  if (o.newCard && S.scenes.some(s => s.card === o.card)) throw new Error(`a protocol “${o.card}” already exists`);
  // the id prefix the card's diagrams share (bp-…, bs-…); a new card uses its name
  const prefix = S.scenes.length && !o.newCard
    ? (await backend().readScene(S.scenes.find(s => s.card === o.card)!.key)).id.split("-")[0] : o.card;
  const title = o.title.trim() || name;
  let sc: Scene;
  if (o.newCard) {
    sc = { id: `${prefix}-overview`, width: 900, height: 400, label: `${o.newCard.title}: overview.`, outputs: { asset: `${o.card}/overview.svg` }, elements: [] };
  } else if (o.template === "step") {
    sc = {
      id: `${prefix}-${name}`, width: 760, height: 234, label: `${title}.`, outputs: { asset: `${o.card}/${name}.svg` },
      elements: [
        { t: "svg", layer: "lanes", children: [{ tag: "g", attrs: [["class", "n k-func"]], children: [{ tag: "rect", attrs: [["x", "40"], ["y", "24"], ["width", "612"], ["height", "196"], ["class", "sh"]] }] }] },
        { t: "text", layer: "nodes", x: 58, y: 48, text: title, cls: "b", anchor: "start" },
        { t: "para", layer: "nodes", x: 58, y: 68, w: 576, text: "Describe this step here. Double-click to edit.", cls: "lab" },
      ],
    };
  } else {
    sc = { id: `${prefix}-${name}`, width: 760, height: 300, label: `${title}.`, outputs: { asset: `${o.card}/${name}.svg` }, elements: [] };
  }
  S.busy = "Creating…"; S.emit();
  try { await backend().create(key, sc); } finally { S.busy = ""; S.emit(); }
  await loadList();
  if (o.newCard) {
    S.cards[o.card] = { eyebrow: "Protocol", title: o.newCard.title, summary: "", source: "", views: [{ id: "overview", label: "Show" }], legend: LEGEND, steps: [] };
    S.cardsSaved[o.card] = "null";
  } else if (S.cards[o.card] && !S.cards[o.card]!.steps.some(x => x.id === name)) {
    S.cards[o.card]!.steps.push({ id: name, title, caption: "" });
  }
  await open(key);
  await save(key);       // the card.json entry (the diagram itself is already written)
  S.say(o.newCard
    ? `Created protocol “${o.card}”. To show it on the site, put {{< diagram-card "${o.card}" "bare" >}} in its page.`
    : `Created ${key}. To open it from the overview, select a box there and set its “zoom step” to ${name}.`);
}

export async function buildAll() {
  S.busy = "Rebuilding…"; S.emit();
  try {
    const changed = await backend().buildAll();
    S.say(changed.length ? `Rebuilt ${changed.length} files` : "All outputs already up to date");
  } finally { S.busy = ""; S.emit(); }
}
