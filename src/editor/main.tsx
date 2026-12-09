import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { El, NodeKind, Scene } from "../render/types";
import { Canvas, type View } from "./canvas";
import { boxesOf, check } from "./check";
import { moveElements, translate } from "./geom";
import { Inspector } from "./inspector";
import { galleryCopy } from "../render/outputs";
import { GitHubBackend, LocalBackend, browserLoader, loadConfig, signOut, storeConfig, type GitHubConfig } from "./backend";
import { FolderBackend, allow, folderSupported, forgetFolder, pickFolder, rememberFolder, rememberedFolder } from "./folder";
import { S, attempt, buildAll, clone, createNew, deleteDiagram, deleteImpact, duplicate, loadList, open, save, saveAll, useBackend } from "./store";
import "./style.css";

function useStore() {
  const [, set] = useState(0);
  useEffect(() => S.on(() => set(x => x + 1)), []);
}

// ---- adding and removing elements ---------------------------------------------
function centre(sc: Scene): [number, number] { return [Math.round(sc.width / 2), Math.round(sc.height / 2)]; }

function add(kind: string) {
  const sc = S.scene!;
  const [x, y] = centre(sc);
  let el: El;
  if (kind === "pill") el = { t: "pill", layer: "nodes", x: x - 40, y: y - 14, w: 80, label: "step", step: null };
  else if (kind === "text") el = { t: "text", layer: "nodes", x, y, text: "label", cls: "lab", anchor: "middle" };
  else if (kind === "arrow") el = { t: "edge", layer: "edges", kind: "out", pts: [[x - 50, y], [x + 50, y]] };
  else if (kind === "lane" || kind === "grp") el = {
    t: "svg", layer: "lanes", children: [{
      tag: "rect", attrs: [["x", String(x - 150)], ["y", String(y - 50)], ["width", "300"], ["height", "100"],
      ["rx", kind === "lane" ? "12" : "14"], ["class", kind]],
    }],
  };
  else el = { t: "node", layer: "nodes", x: x - 60, y: y - 22, w: 120, h: 44, kind: kind as NodeKind, label: "New" };
  S.commit(s => { s.elements.push(el); });
  S.setSel([S.scene!.elements.length - 1]);
}

function remove() {
  if (!S.sel.length) return;
  const del = new Set(S.sel);
  S.commit(s => { s.elements = s.elements.filter((_, i) => !del.has(i)); });
  S.setSel([]);
}

let clipboard: El[] = [];
function copy() { if (S.scene) clipboard = S.sel.map(i => clone(S.scene!.elements[i])); }
function paste(offset = 10) {
  if (!clipboard.length || !S.scene) return;
  const start = S.scene.elements.length;
  const els = clipboard.map(e => { const c = clone(e); translate(c, offset, offset); return c; });
  S.commit(s => { s.elements.push(...els); });
  S.setSel(els.map((_, k) => start + k));
}

// ---- keyboard ------------------------------------------------------------------
function onKey(ev: KeyboardEvent, view: View, setView: (v: View) => void) {
  const t = ev.target as HTMLElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) {
    if (ev.key === "Escape" && t.classList.contains("filter")) window.dispatchEvent(new Event("close-menu"));
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "s") { ev.preventDefault(); attempt(save); }
    return;
  }
  const mod = ev.ctrlKey || ev.metaKey;
  const k = ev.key.toLowerCase();
  if (mod && k === "z" && !ev.shiftKey) { ev.preventDefault(); S.undo(); }
  else if (mod && (k === "y" || (k === "z" && ev.shiftKey))) { ev.preventDefault(); S.redo(); }
  else if (mod && k === "s") { ev.preventDefault(); attempt(save); }
  else if (mod && k === "c") { copy(); }
  else if (mod && k === "v") { ev.preventDefault(); paste(); }
  else if (mod && k === "d") { ev.preventDefault(); copy(); paste(); }
  else if (mod && k === "a") { ev.preventDefault(); if (S.scene) S.setSel(S.scene.elements.map((_, i) => i).filter(i => S.scene!.elements[i].layer !== "lanes" || !view.lockBg)); }
  else if (k === "delete" || k === "backspace") { ev.preventDefault(); remove(); }
  else if (k === "escape") { S.setSel([]); window.dispatchEvent(new Event("close-menu")); }
  else if (k.startsWith("arrow")) {
    ev.preventDefault();
    const step = ev.shiftKey ? 10 : 1;
    const d = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] }[k]!;
    moveSel(d[0], d[1]);
  } else if (k === "+" || k === "=") zoomFns?.zoomBy(1.2);
  else if (k === "-") zoomFns?.zoomBy(1 / 1.2);
}

/** Arrow keys: nudge (Shift: 10); arrows attached to moved boxes follow. */
function moveSel(dx: number, dy: number) {
  if (!S.sel.length) return;
  const sel = [...S.sel];
  S.commit(s => moveElements(s, new Map(sel.map(i => [i, [dx, dy] as [number, number]])), boxesOf(s)), "nudge");
}

// ---- the app -------------------------------------------------------------------
/** Drag the right panel's left edge to resize it (double-click: default width). */
const INSP_KEY = "diagram-editor.inspector-width";
const setInspW = (w: number | null) => {
  if (w === null) { document.documentElement.style.removeProperty("--insp-w"); localStorage.removeItem(INSP_KEY); return; }
  w = Math.round(Math.min(Math.max(w, 320), window.innerWidth * 0.6));
  document.documentElement.style.setProperty("--insp-w", w + "px"); localStorage.setItem(INSP_KEY, String(w));
};
{ const w = +(localStorage.getItem(INSP_KEY) ?? 0); if (w) setInspW(w); }
function InspectorResize() {
  const [on, setOn] = useState(false);
  return <div class={`insp-resize${on ? " on" : ""}`} title="Drag to resize · double-click to reset"
    onDblClick={() => setInspW(null)}
    onPointerDown={ev => {
      (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId); setOn(true);
      const mv = (e: PointerEvent) => setInspW(window.innerWidth - e.clientX);
      const el = ev.currentTarget as HTMLElement;
      el.addEventListener("pointermove", mv);
      el.addEventListener("pointerup", () => { el.removeEventListener("pointermove", mv); setOn(false); }, { once: true });
    }} />;
}

/** The "New…" form: a step in a protocol, or a new protocol. */
function NewDialog({ close }: { close: () => void }) {
  const cards = [...new Set(S.scenes.map(s => s.card))];
  const cur = (S.key ?? "").split("/")[0];
  const [card, setCard] = useState(cards.includes(cur) ? cur : cards[0] ?? "");
  const [newCard, setNewCard] = useState("");
  const [cardTitle, setCardTitle] = useState("");
  const [title, setTitle] = useState("");
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<"step" | "blank">("step");
  const [err, setErr] = useState("");
  const isNew = card === "+";
  const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").slice(0, 30);
  const submit = async (ev: Event) => {
    ev.preventDefault();
    setErr("");
    try {
      await createNew(isNew ? { card: newCard, name: "overview", title: "Overview", template: "blank", newCard: { title: cardTitle || newCard } }
        : { card, name, title, template });
      close();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const label = (c: string) => S.cards[c]?.title ?? c;
  return <div class="preview" onClick={close}>
    <form class="preview-inner newdlg" onClick={e => e.stopPropagation()} onSubmit={submit}>
      <h3>New diagram</h3>
      <label>Protocol
        <select value={card} onChange={e => setCard((e.target as HTMLSelectElement).value)}>
          {cards.map(c => <option value={c}>{label(c)}</option>)}
          <option value="+">New protocol…</option>
        </select></label>
      {isNew ? <>
        <label>Protocol title <input type="text" value={cardTitle} autoFocus placeholder="e.g. SD-JWT + ZK"
          onInput={e => { const v = (e.target as HTMLInputElement).value; setCardTitle(v); setNewCard(slug(v)); }} /></label>
        <label>Folder name <input type="text" value={newCard} onInput={e => setNewCard((e.target as HTMLInputElement).value)} /></label>
        <p class="hint">Creates its card (card.json) and an empty overview to draw on. Add steps afterwards with New… again.</p>
      </> : <>
        <label>Step title <input type="text" value={title} autoFocus placeholder="e.g. Range proof"
          onInput={e => { const v = (e.target as HTMLInputElement).value; setTitle(v); setName(slug(v)); }} /></label>
        <label>File name <input type="text" value={name} onInput={e => setName((e.target as HTMLInputElement).value)} /></label>
        <label>Start from
          <select value={template} onChange={e => setTemplate((e.target as HTMLSelectElement).value as "step" | "blank")}>
            <option value="step">Detail step: frame, title and paragraph (like the others)</option>
            <option value="blank">Blank page</option>
          </select></label>
        <p class="hint">Adds it to the card's steps with this title. Link it from the overview by setting a box's “zoom step”.</p>
      </>}
      {err && <p class="error">{err}</p>}
      <div class="btns"><button type="submit" class="primary">Create</button><button type="button" onClick={close}>Cancel</button></div>
    </form>
  </div>;
}

function Sidebar({ filter, setFilter, close }: { filter: string; setFilter: (s: string) => void; close: () => void }) {
  const groups = new Map<string, typeof S.scenes>();
  for (const s of S.scenes) {
    if (filter && !s.key.toLowerCase().includes(filter.toLowerCase())) continue;
    if (!groups.has(s.card)) groups.set(s.card, []);
    groups.get(s.card)!.push(s);
  }
  return <nav class="sidebar">
    <div class="sidebar-head"><strong>Diagrams</strong><button onClick={close} title="Close (Esc)">✕</button></div>
    <input class="filter" placeholder="Filter diagrams…" value={filter} autoFocus onInput={e => setFilter((e.target as HTMLInputElement).value)} />
    {[...groups].map(([card, list]) => <div key={card} class="group">
      <div class="card-name">{S.cards[card]?.title ?? card}{S.cards[card] && S.cardDirty(card) ? " •" : ""}</div>
      {list.sort((a, b) => (a.name === "overview" ? -1 : b.name === "overview" ? 1 : a.name.localeCompare(b.name))).map(s => {
        const step = S.cards[card]?.steps.find(x => x.id === s.name);
        const title = s.name === "overview" ? "Overview" : step?.title.replace(/[_^]\{([^}]*)\}/g, "$1") ?? s.name;
        return <a key={s.key} class={`scene${S.key === s.key ? " on" : ""}`} onClick={() => { open(s.key); close(); }} title={s.key}>
          {title}{S.dirty(s.key) ? <span class="dot"> •</span> : null}
          {s.outputs.static?.length ? <span class="tag">gallery</span> : null}
        </a>;
      })}
    </div>)}
  </nav>;
}

function Preview({ sc, onClose }: { sc: Scene; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    let u = "";
    galleryCopy(sc, browserLoader).then(t => {
      u = URL.createObjectURL(new Blob([t], { type: "image/svg+xml" })); setUrl(u);
    }).catch(e => setErr(String(e)));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [sc]);
  return <div class="preview" onClick={onClose}>
    <div class="preview-inner" onClick={e => e.stopPropagation()}>
      <div class="preview-head">Gallery picture (as an &lt;img&gt;: palette and Inter subset baked in) <button onClick={onClose}>Close</button></div>
      {err || (url ? <img src={url} style={{ width: `${sc.width}px`, maxWidth: "100%" }} /> : "Rendering…")}
    </div>
  </div>;
}

/** The online page's start: a folder on this computer (Chrome/Edge), or a GitHub
 *  repository with the user's token (kept in this browser only). */
function Connect({ onConnect, onFolder, onError, error }: { onConnect: (c: GitHubConfig) => void; onFolder: (d: FileSystemDirectoryHandle) => void; onError: (m: string) => void; error: string }) {
  const [c, setC] = useState<GitHubConfig>(loadConfig()!);
  const [last, setLast] = useState<FileSystemDirectoryHandle | undefined>();
  const [gh, setGh] = useState(!folderSupported() || new URLSearchParams(location.search).has("repo"));
  useEffect(() => { if (folderSupported()) rememberedFolder().then(setLast); }, []);
  const set = (k: keyof GitHubConfig) => (e: Event) => setC({ ...c, [k]: (e.target as HTMLInputElement).value.trim() });
  return <div class="connect">
    <div class="connect-box">
      <h2 class="connect-title"><img src={import.meta.env.BASE_URL + "logo.svg"} alt="" />Shitty Diagram Maker</h2>
      <section>
        <h3>Edit a folder on this computer</h3>
        {folderSupported() ? <>
          <p>Choose your site's <b>docs</b> folder (or the repository that contains it). Saves go straight into its files; commit and push with git as usual. Nothing is uploaded.</p>
          <div class="btns">
            {last && <button class="primary" onClick={() => onFolder(last)}>Continue with “{last.name}”</button>}
            <button class={last ? "" : "primary"} onClick={() => pickFolder().then(onFolder, e => { if (e?.name !== "AbortError") onError(`The folder could not be opened: ${e?.message ?? e}`); })}>{last ? "Choose another folder…" : "Choose folder…"}</button>
          </div>
        </> : <p>Needs Chrome, Edge or another Chromium browser: this browser cannot write to folders on your computer.</p>}
        {error && !gh && <div class="error">{error}</div>}
      </section>
      <section>
        {!gh ? <a class="more" onClick={() => setGh(true)}>…or edit a GitHub repository directly (needs an access token)</a> : <>
        <h3>Edit a GitHub repository</h3>
    <form onSubmit={e => { e.preventDefault(); onConnect(c); }}>
      <p>Each save is a commit, made with your own access token.</p>
      <label>Repository <input value={c.repo} onInput={set("repo")} placeholder="owner/repository" required pattern="[\w.-]+/[\w.-]+" /></label>
      <label>Branch <input value={c.branch} onInput={set("branch")} required /></label>
      <label>Docs folder <input value={c.docs} onInput={set("docs")} placeholder="docs" /><small>the Hugo site's folder in the repository (holds diagrams/ and assets/)</small></label>
      <label>Access token <input type="password" value={c.token} onInput={set("token")} required autocomplete="off" />
        <small>A <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">fine-grained token</a>:
          repository access “Only select repositories” → this repository; permissions → Contents: Read and write; and an expiry date.
          It is stored only in this browser; Sign out forgets it.</small></label>
      {error && gh && <div class="error">{error}</div>}
      <button class="primary" type="submit">Connect</button>
    </form></>}
      </section>
    </div>
  </div>;
}

let zoomFns: { zoomBy: (f: number) => void; fit: () => void } | null = null;   // for the keyboard shortcuts

function App() {
  useStore();
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<View>({ zoom: 1.2, grid: 1, snap: true, lockBg: true });
  const [dark, setDark] = useState(false);
  const [preview, setPreview] = useState(false);
  const [menu, setMenu] = useState(false);
  const [newDlg, setNewDlg] = useState(false);
  const [err, setErr] = useState("");
  const mainRef = useRef<HTMLElement>(null);
  // Fit the diagram to the space: when another one opens, and whenever the
  // space changes (panel resized, window resized), unless zoomed by hand.
  const fitted = useRef(true);
  const fit = () => {
    const sc = S.scene, m = mainRef.current;
    if (!sc || !m) return;
    fitted.current = true;
    // the free space: the scroll area minus its padding, the card's padding and
    // border, and the status bar under the card (measured, not guessed)
    const scroll = m.querySelector(".canvas-scroll") as HTMLElement | null, card = m.querySelector(".ed-card") as HTMLElement | null;
    if (!scroll || !card) return;
    const cs = getComputedStyle(scroll), cc = getComputedStyle(card);
    const px = (v: string) => parseFloat(v) || 0;
    const status = (m.querySelector(".statusbar") as HTMLElement | null);
    const w = scroll.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight)
      - px(cc.paddingLeft) - px(cc.paddingRight) - px(cc.borderLeftWidth) - px(cc.borderRightWidth) - 2;
    const h = scroll.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom)
      - px(cc.paddingTop) - px(cc.paddingBottom) - px(cc.borderTopWidth) - px(cc.borderBottomWidth)
      - (status ? status.offsetHeight + px(getComputedStyle(status).marginTop) : 0) - 2;
    const zoom = Math.min(4, Math.max(.3, Math.min(w / sc.width, h / sc.height)));
    setView(v => ({ ...v, zoom: Math.floor(zoom * 100) / 100 }));
  };
  const zoomBy = (f: number) => { fitted.current = false; setView(v => ({ ...v, zoom: Math.min(4, Math.max(.3, v.zoom * f)) })); };
  useEffect(() => { requestAnimationFrame(fit); }, [S.key]);
  useEffect(() => {
    const m = mainRef.current;
    if (!m) return;
    let w = m.clientWidth;
    let h = m.clientHeight;
    const ro = new ResizeObserver(() => { if (m.clientWidth !== w || m.clientHeight !== h) { w = m.clientWidth; h = m.clientHeight; if (fitted.current) fit(); } });
    ro.observe(m);
    return () => ro.disconnect();
  }, [mainRef.current]);
  zoomFns = { zoomBy, fit };

  const [needLogin, setNeedLogin] = useState(false);
  const start = async () => {
    await loadList();
    let st = document.getElementById("site-css");
    if (!st) { st = document.createElement("style"); st.id = "site-css"; document.head.prepend(st); }
    st.textContent = await S.be!.siteCss();
    const want = location.hash.slice(1);
    await open(S.scenes.some(s => s.key === want) ? want : S.scenes.find(s => s.name === "overview")?.key ?? S.scenes[0].key);
  };
  const connect = (c: GitHubConfig) => {
    storeConfig(c);
    useBackend(new GitHubBackend(c, msg => { S.busy = msg; S.emit(); }));
    setErr("");
    start().then(() => setNeedLogin(false)).catch(e => {
      S.busy = ""; setNeedLogin(true);
      setErr(String(e instanceof Error ? e.message : e).replace(/^Bad credentials$/, "GitHub did not accept the token (Bad credentials)."));
    });
  };
  const openFolder = async (d: FileSystemDirectoryHandle) => {
    setErr("");
    try {
      if (!await allow(d)) throw new Error("The browser was not allowed to edit that folder.");
      const be = await new FolderBackend(d).init();
      useBackend(be);
      await start();
      await rememberFolder(d);
      setNeedLogin(false);
    } catch (e) { S.busy = ""; setNeedLogin(true); setErr(e instanceof Error ? e.message : String(e)); }
  };
  if (import.meta.env.DEV) (window as unknown as { openFolder: typeof openFolder }).openFolder = openFolder;   // tests
  useEffect(() => {
    // npm start: the docs folder through the dev server. The online page (or
    // ?online in dev): a folder on this computer, or GitHub with a token.
    const q = new URLSearchParams(location.search);
    const online = !import.meta.env.DEV || q.has("online") || q.has("github");
    if (!online) { useBackend(new LocalBackend()); start().catch(e => setErr(String(e))); return; }
    const c = loadConfig()!;
    if (c.repo && c.token) connect(c); else setNeedLogin(true);
  }, []);
  useEffect(() => {
    const h = (ev: KeyboardEvent) => onKey(ev, view, setView);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [view]);
  useEffect(() => { document.documentElement.classList.toggle("dark", dark); }, [dark]);
  useEffect(() => { const h = () => setMenu(false); window.addEventListener("close-menu", h); return () => window.removeEventListener("close-menu", h); }, []);
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if ([...S.drafts.keys()].some(k => S.dirty(k))) e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);

  if (needLogin) return <Connect onConnect={connect} onFolder={openFolder} onError={setErr} error={err} />;
  const sc = S.scene;
  const anyDirty = [...S.drafts.keys()].some(k => S.dirty(k)) || Object.keys(S.cards).some(c => S.cardDirty(c));
  const run = attempt;
  const issues = sc ? check(sc).length : 0;
  const [cardName, stepName] = (S.key ?? "/").split("/");
  const cardTitle = S.cards[cardName]?.title ?? cardName;
  const stepTitle = stepName === "overview" ? "Overview"
    : (S.cards[cardName]?.steps.find(x => x.id === stepName)?.title ?? stepName).replace(/[_^]\{([^}]*)\}/g, "$1");

  return <div class="app">
    <header class="toolbar">
      <span class="brand" title="Shitty Diagram Maker"><img src={import.meta.env.BASE_URL + "logo.svg"} alt="" />SDM</span>
      <button class="menu-btn" onClick={() => setMenu(!menu)} title="Choose a diagram">☰ Diagrams</button>
      {sc && <span class="crumb"><span class="crumb-card">{cardTitle}</span> › <strong>{stepTitle}</strong>{S.key && S.dirty(S.key) ? <span class="dot"> •</span> : null}</span>}
      <span class={`mode mode-${S.backendKind}`} title={S.docs}>{S.backendKind === "github" ? `GitHub · ${S.docs.replace(/^github\.com\//, "")}` : S.backendKind === "folder" ? `Folder · ${S.docs}` : "Local files"}</span>
      {S.busy && <span class="busy">{S.busy}</span>}
      <div class="tools">
        <button onClick={() => S.undo()} disabled={!S.draft?.undo.length} title="Undo (Ctrl+Z)">↶</button>
        <button onClick={() => S.redo()} disabled={!S.draft?.redo.length} title="Redo (Ctrl+Shift+Z)">↷</button>
        <span class="sep" />
        <select value="" onChange={e => { const v = (e.target as HTMLSelectElement).value; if (v) add(v); (e.target as HTMLSelectElement).value = ""; }} title="Add an element">
          <option value="">+ Add…</option>
          <option value="func">Step box</option>
          <option value="art">Public value</option>
          <option value="priv">Private value</option>
          <option value="circ">Circuit</option>
          <option value="fs">Transcript</option>
          <option value="proof">Proof</option>
          <option value="pill">Pill (sub-step)</option>
          <option value="text">Text</option>
          <option value="arrow">Arrow</option>
          <option value="lane">Lane</option>
          <option value="grp">Group outline</option>
        </select>
        <button onClick={remove} disabled={!S.sel.length} title="Delete (Del)">Delete</button>
        <span class="sep" />
        <label title="Snap to other elements while dragging (hold Alt to disable)"><input type="checkbox" checked={view.snap} onChange={() => setView({ ...view, snap: !view.snap })} /> Snap</label>
        <label title="Grid for moves that do not snap">grid <select value={view.grid} onChange={e => setView({ ...view, grid: +(e.target as HTMLSelectElement).value })}>
          {[1, 2, 4, 8].map(g => <option key={g} value={g}>{g}</option>)}</select></label>
        <label title="Lanes, bands and frames are not grabbed by a drag, so dragging on them draws a selection. Click one once to select it, then move or resize it."><input type="checkbox" checked={view.lockBg} onChange={() => setView({ ...view, lockBg: !view.lockBg })} /> Lock background</label>
        <span class="sep" />
        <button onClick={() => zoomBy(1 / 1.2)} title="Zoom out (-)">−</button>
        <span class="zoom">{Math.round(view.zoom * 100)}%</span>
        <button onClick={() => zoomBy(1.2)} title="Zoom in (+)">+</button>
        <button onClick={fit} title="Fit to window; keeps fitting as the space changes">Fit</button>
        <button onClick={() => setDark(!dark)} title="Site theme">{dark ? "☾ Dark" : "☀ Light"}</button>
        <button onClick={() => setPreview(true)} disabled={!sc} title="The self-contained copy the gallery uses">Gallery preview</button>
        <span class="sep" />
        <button class="primary" onClick={() => run(() => save())} disabled={!sc || !!S.busy}
          title={S.backendKind === "github" ? "Commit this diagram, its SVGs and its card to GitHub (Ctrl+S)" : "Save this diagram and write its SVGs (Ctrl+S)"}>Save</button>
        <button onClick={() => run(saveAll)} disabled={!anyDirty || !!S.busy} title="Save every edited diagram (on GitHub: one commit)">Save all</button>
        <button onClick={() => run(buildAll)} title="Re-render every diagram's SVGs from the saved JSON">Rebuild all</button>
        <button onClick={() => setNewDlg(true)} title="A new diagram from scratch: a step, or a new protocol">New…</button>
        <button onClick={() => { const n = prompt("Name of the new diagram (its file and step id), e.g. kzgopen"); if (n) run(() => duplicate(n.trim())); }}
          disabled={!sc} title="Start a new diagram from a copy of this one">Duplicate as new…</button>
        <button onClick={() => run(async () => {
          const key = S.key!;
          const { links } = await deleteImpact(key);
          const where = S.backendKind === "github" ? "This makes a commit on GitHub." : "This deletes the files from the folder.";
          const msg = `Delete the diagram “${stepTitle}” (${key})?\n\nIts JSON, its SVG and any gallery copy are deleted, and it is removed from the card.`
            + (links.length ? `\n\nThese boxes open it and will be unlinked:\n${links.map(l => `  ${l.key}: ${l.labels.join(", ")}`).join("\n")}` : "")
            + `\n\n${where} You can get it back from git history.`;
          if (confirm(msg)) await deleteDiagram(key);
        })} disabled={!sc || stepName === "overview" || !!S.busy}
          title={stepName === "overview" ? "A protocol's overview cannot be deleted" : "Delete this diagram, its files and its card entry"}>Delete diagram…</button>
        {S.backendKind === "folder" && <button onClick={() => {
          if ([...S.drafts.keys()].some(k => S.dirty(k)) && !confirm("You have unsaved changes. Close the folder anyway?")) return;
          forgetFolder().then(() => location.reload());
        }} title="Stop editing this folder (the browser forgets it)">Close folder</button>}
        {S.backendKind === "github" && <button onClick={() => {
          if ([...S.drafts.keys()].some(k => S.dirty(k)) && !confirm("You have unsaved changes. Sign out anyway?")) return;
          signOut(); location.reload();
        }} title="Forget the access token in this browser">Sign out</button>}
      </div>
    </header>
    {newDlg && <NewDialog close={() => setNewDlg(false)} />}
    {menu && <div class="drawer-backdrop" onClick={() => setMenu(false)} />}
    {menu && <Sidebar filter={filter} setFilter={setFilter} close={() => setMenu(false)} />}
    <main class="main" ref={mainRef}>
      {err && <div class="error">{err}</div>}
      {sc && <Canvas scene={sc} view={view} />}
      {sc && issues > 0 && <div class="hintbar">{issues} alignment issue{issues > 1 ? "s" : ""}, listed on the right.</div>}
    </main>
    {sc && <Inspector sc={sc} />}
    <InspectorResize />
    {S.toast && <div class="toast">{S.toast}</div>}
    {preview && sc && <Preview sc={sc} onClose={() => setPreview(false)} />}
  </div>;
}

if (import.meta.env.DEV || new URLSearchParams(location.search).has("debug")) (window as unknown as { S: typeof S }).S = S;   // for debugging in the console
render(<App />, document.getElementById("app")!);
