// Right-hand panel: the selection's properties, align/distribute for several,
// the scene and its card.json entry when nothing is selected, and the issues.
import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import type { Anchor, EdgeEl, EdgeKind, El, Layer, NodeEl, NodeKind, Pt, Scene, SvgNode } from "../render/types";
import { check, describe, type Issue } from "./check";
import { type Box, cx, cy, isBoxy, modelBox, moveElements, setAttr, translate } from "./geom";
import { S } from "./store";

const KINDS: NodeKind[] = ["func", "art", "priv", "circ", "fs", "proof"];
const EKINDS: EdgeKind[] = ["out", "priv", "abs", "sq", "link"];
const LAYERS: Layer[] = ["lanes", "edges", "nodes"];
const ANCHORS: Anchor[] = ["start", "middle", "end"];

function Row({ label, children }: { label: string; children: ComponentChildren }) {
  return <label class="row"><span>{label}</span>{children}</label>;
}
function Num({ v, on, k }: { v: number; on: (v: number) => void; k: string }) {
  return <input type="number" step="1" value={Math.round(v * 100) / 100}
    onInput={e => { const x = parseFloat((e.target as HTMLInputElement).value); if (!isNaN(x)) on(x); }} data-k={k} />;
}
function Txt({ v, on, area }: { v: string; on: (v: string) => void; area?: boolean }) {
  return area
    ? <textarea value={v} rows={3} onInput={e => on((e.target as HTMLTextAreaElement).value)} />
    : <input type="text" value={v} onInput={e => on((e.target as HTMLInputElement).value)} />;
}
function Sel<T extends string>({ v, opts, on }: { v: T; opts: readonly T[]; on: (v: T) => void }) {
  return <select value={v} onChange={e => on((e.target as HTMLSelectElement).value as T)}>
    {opts.map(o => <option key={o} value={o}>{o || "(none)"}</option>)}
  </select>;
}

/** Edit element i of the current scene; `k` merges typing into one undo step. */
const edit = (i: number, k: string, f: (e: any) => void) => S.commit(sc => f(sc.elements[i]), `${i}:${k}`);

function steps(): string[] {
  const card = S.key?.split("/")[0];
  return ["", ...(S.cards[card ?? ""]?.steps.map(s => s.id) ?? [])];
}

function PosFields({ e, i }: { e: El & { x: number; y: number }; i: number }) {
  const moveTo = (x: number, y: number) => S.commit(sc => {
    const b = modelBox(sc.elements[i]);
    const boxes = new Map<number, Box>(); if (b) boxes.set(i, b);
    moveElements(sc, new Map([[i, [x - e.x, y - e.y] as Pt]]), boxes);
  }, `${i}:pos`);
  return <div class="pair">
    <Row label="x"><Num k="x" v={e.x} on={x => moveTo(x, e.y)} /></Row>
    <Row label="y"><Num k="y" v={e.y} on={y => moveTo(e.x, y)} /></Row>
  </div>;
}

function SvgNodeFields({ s, path, i }: { s: SvgNode; path: number[]; i: number }) {
  const at = (sc: Scene): SvgNode => {
    const e = sc.elements[i] as any;
    let node: SvgNode = (e.t === "node" ? { children: e.extra } : e) as SvgNode;
    for (const p of path) node = node.children![p];
    return node;
  };
  return <div class="svgnode">
    <div class="tag">&lt;{s.tag}&gt;</div>
    {s.attrs.filter(([k]) => !["data-xi"].includes(k)).map(([k, v]) =>
      <Row key={k} label={k}><Txt v={v} on={nv => S.commit(sc => setAttr(at(sc), k, nv), `${i}:${path.join(".")}:${k}`)} /></Row>)}
    {s.text !== undefined && <Row label="text"><Txt v={s.text} on={nv => S.commit(sc => { at(sc).text = nv; }, `${i}:${path.join(".")}:text`)} /></Row>}
    {s.children?.map((c, k) => <SvgNodeFields key={k} s={c} path={[...path, k]} i={i} />)}
  </div>;
}

function ElementFields({ e, i }: { e: El; i: number }) {
  const layer = <Row label="layer"><Sel v={e.layer} opts={LAYERS} on={v => edit(i, "layer", x => { x.layer = v; })} /></Row>;
  switch (e.t) {
    case "node": {
      const n = e as NodeEl;
      return <>
        <Row label="label"><Txt v={n.label} on={v => edit(i, "label", x => { x.label = v; })} /></Row>
        <Row label="kind"><Sel v={n.kind} opts={KINDS} on={v => edit(i, "kind", x => { x.kind = v; })} /></Row>
        <PosFields e={n} i={i} />
        <div class="pair">
          <Row label="w"><Num k="w" v={n.w} on={v => edit(i, "w", x => { x.w = v; })} /></Row>
          <Row label="h"><Num k="h" v={n.h} on={v => edit(i, "h", x => { x.h = v; })} /></Row>
        </div>
        <Row label="sub-lines"><Txt area v={(n.sub ?? []).join("\n")} on={v => edit(i, "sub", x => { x.sub = v ? v.split("\n") : undefined; })} /></Row>
        <Row label="zoom step"><Sel v={n.step ?? ""} opts={steps()} on={v => edit(i, "step", x => { x.step = v || undefined; })} /></Row>
        <Row label="vertical"><input type="checkbox" checked={!!n.vertical} onChange={ev => edit(i, "vert", x => { x.vertical = (ev.target as HTMLInputElement).checked || undefined; })} /></Row>
        {layer}
        {n.extra?.length ? <details open><summary>Inner elements ({n.extra.length})</summary>
          <p class="hint">Drag these on the canvas while the box is selected (e.g. the labels on a T_FS bar).</p>
          {n.extra.map((c, k) => <SvgNodeFields key={k} s={c} path={[k]} i={i} />)}
        </details> : null}
      </>;
    }
    case "pill":
      return <>
        <Row label="label"><Txt v={e.label} on={v => edit(i, "label", x => { x.label = v; })} /></Row>
        <PosFields e={e} i={i} />
        <Row label="w"><Num k="w" v={e.w} on={v => edit(i, "w", x => { x.w = v; })} /></Row>
        <Row label="zoom step"><Sel v={e.step ?? ""} opts={steps()} on={v => edit(i, "step", x => { x.step = v || null; })} /></Row>
        {layer}
      </>;
    case "para":
      return <>
        <Row label="text"><textarea value={e.text} rows={8} onInput={ev => edit(i, "text", x => { x.text = (ev.target as HTMLTextAreaElement).value; })} /></Row>
        <p class="hint">Wraps by itself; a new line forces a break. Double-click it on the canvas to edit in place.</p>
        <PosFields e={e} i={i} />
        <Row label="width"><Num k="w" v={e.w} on={v => edit(i, "w", x => { x.w = v; })} /></Row>
        <Row label="style"><Sel v={e.cls as any} opts={["", "lab", "b", "sub"]} on={v => edit(i, "cls", x => { x.cls = v; })} /></Row>
        {layer}
      </>;
    case "text":
      return <>
        <Row label="text"><Txt v={e.text} on={v => edit(i, "text", x => { x.text = v; })} /></Row>
        <PosFields e={e} i={i} />
        <Row label="style"><Sel v={e.cls as any} opts={["", "lab", "b", "sub"]} on={v => edit(i, "cls", x => { x.cls = v; })} /></Row>
        <Row label="anchor"><Sel v={e.anchor} opts={ANCHORS} on={v => edit(i, "anchor", x => { x.anchor = v; })} /></Row>
        {layer}
      </>;
    case "edge": {
      const ed = e as EdgeEl;
      return <>
        <Row label="kind"><Sel v={ed.kind} opts={EKINDS} on={v => edit(i, "kind", x => { x.kind = v; })} /></Row>
        <Row label="halo"><input type="checkbox" checked={!!ed.halo} onChange={ev => edit(i, "halo", x => { x.halo = (ev.target as HTMLInputElement).checked || undefined; })} /></Row>
        <div class="sub-h">Points <span class="hint">(double-click the arrow to add one)</span></div>
        {ed.pts.map(([px, py], k) => <div class="pair pts" key={k}>
          <Row label={`${k + 1} x`}><Num k={`p${k}x`} v={px} on={v => edit(i, `p${k}x`, x => { x.pts[k][0] = v; })} /></Row>
          <Row label="y"><Num k={`p${k}y`} v={py} on={v => edit(i, `p${k}y`, x => { x.pts[k][1] = v; })} /></Row>
          <button title="Remove point" disabled={ed.pts.length <= 2} onClick={() => edit(i, "rm", x => { x.pts.splice(k, 1); })}>×</button>
        </div>)}
        <div class="sub-h">Label</div>
        {ed.label ? <>
          <Row label="text"><Txt v={ed.label.text} on={v => edit(i, "ltext", x => { x.label.text = v; })} /></Row>
          <div class="pair">
            <Row label="x"><Num k="lx" v={ed.label.x} on={v => edit(i, "lx", x => { x.label.x = v; })} /></Row>
            <Row label="y"><Num k="ly" v={ed.label.y} on={v => edit(i, "ly", x => { x.label.y = v; })} /></Row>
          </div>
          <Row label="anchor"><Sel v={ed.label.anchor} opts={ANCHORS} on={v => edit(i, "la", x => { x.label.anchor = v; })} /></Row>
          <button onClick={() => edit(i, "lrm", x => { delete x.label; })}>Remove label</button>
        </> : <button onClick={() => edit(i, "ladd", x => {
          const [a, b] = x.pts; x.label = { text: "label", x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 - 7, anchor: "middle" };
        })}>Add label</button>}
        {layer}
      </>;
    }
    case "svg":
      return <>
        {e.children.map((c, k) => <SvgNodeFields key={k} s={c} path={[k]} i={i} />)}
        {layer}
      </>;
  }
}

// ---- several selected: align and distribute ---------------------------------
function align(how: string) {
  const sc = S.scene!;
  const ids = S.sel;
  const boxes = new Map<number, Box>();
  ids.forEach(i => { const e = sc.elements[i]; const b = modelBox(e) ?? domBox(i); if (b) boxes.set(i, b); });
  const bs = [...boxes.values()];
  if (bs.length < 2) return;
  const deltas = new Map<number, Pt>();
  if (how.startsWith("dist")) {
    const hor = how === "dist-h";
    const order = [...boxes].sort((a, b) => hor ? cx(a[1]) - cx(b[1]) : cy(a[1]) - cy(b[1]));
    const first = order[0][1], last = order[order.length - 1][1];
    const total = order.reduce((s, [, b]) => s + (hor ? b.w : b.h), 0);
    const span = hor ? last.x + last.w - first.x : last.y + last.h - first.y;
    const gap = (span - total) / (order.length - 1);
    let at = hor ? first.x : first.y;
    for (const [i, b] of order) {
      deltas.set(i, hor ? [Math.round(at - b.x), 0] : [0, Math.round(at - b.y)]);
      at += (hor ? b.w : b.h) + gap;
    }
  } else {
    // align to the first selected element (the reference)
    const ref = boxes.get(ids[0])!;
    for (const [i, b] of boxes) {
      const d: Pt = [0, 0];
      if (how === "left") d[0] = ref.x - b.x;
      if (how === "cx") d[0] = cx(ref) - cx(b);
      if (how === "right") d[0] = ref.x + ref.w - (b.x + b.w);
      if (how === "top") d[1] = ref.y - b.y;
      if (how === "cy") d[1] = cy(ref) - cy(b);
      if (how === "bottom") d[1] = ref.y + ref.h - (b.y + b.h);
      deltas.set(i, d);
    }
  }
  S.commit(s => {
    const all = new Map<number, Box>();
    s.elements.forEach((e, i) => { if (isBoxy(e)) { const b = modelBox(e); if (b) all.set(i, b); } });
    moveElements(s, deltas, all);
  });
}
// texts and raw shapes have no model box: ask the canvas
function domBox(i: number): Box | null {
  const g = document.querySelector<SVGGElement>(`.ed-host g[data-eid="${i}"]`);
  if (!g) return null;
  const b = g.getBBox();
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}

function Multi() {
  return <div class="panel">
    <h3>{S.sel.length} selected</h3>
    <p class="hint">Aligns to the first one you selected.</p>
    <div class="btns">
      <button onClick={() => align("left")}>⇤ Left</button>
      <button onClick={() => align("cx")}>↔ Centres</button>
      <button onClick={() => align("right")}>⇥ Right</button>
      <button onClick={() => align("top")}>⤒ Top</button>
      <button onClick={() => align("cy")}>↕ Middles</button>
      <button onClick={() => align("bottom")}>⤓ Bottom</button>
    </div>
    <div class="btns">
      <button onClick={() => align("dist-h")}>Distribute horizontally</button>
      <button onClick={() => align("dist-v")}>Distribute vertically</button>
    </div>
  </div>;
}

// ---- nothing selected: the scene and its card entry ---------------------------
function SceneFields({ sc }: { sc: Scene }) {
  const [card, name] = S.key!.split("/");
  const c = S.cards[card];
  const step = c?.steps.find(s => s.id === name);
  const setCard = (f: (c: any) => void) => { f(S.cards[card]); S.emit(); };
  return <div class="panel">
    <h3>Diagram</h3>
    <div class="pair">
      <Row label="width"><Num k="sw" v={sc.width} on={v => S.commit(s => { s.width = v; }, "sw")} /></Row>
      <Row label="height"><Num k="sh" v={sc.height} on={v => S.commit(s => { s.height = v; }, "sh")} /></Row>
    </div>
    <Row label="description (for screen readers)"><Txt area v={sc.label} on={v => S.commit(s => { s.label = v; }, "label")} /></Row>
    <div class="outputs">Writes: {[sc.outputs.asset && `assets/diagrams/${sc.outputs.asset}`, ...(sc.outputs.static ?? []).map(s => `static/figures/${s.file}`)].filter(Boolean).join(", ") || "nothing"}</div>
    {step && <>
      <h3>Card entry (card.json)</h3>
      <Row label="title"><Txt v={step.title} on={v => setCard(() => { step.title = v; })} /></Row>
      <Row label="caption"><Txt area v={step.caption} on={v => setCard(() => { step.caption = v; })} /></Row>
    </>}
    {c && !step && name !== "overview" && sc.outputs.asset &&
      <button onClick={() => setCard(x => { x.steps.push({ id: name, title: name, caption: "" }); })}>Add a card entry for “{name}”</button>}
    {c && name === "overview" && <>
      <h3>Card (card.json)</h3>
      <Row label="eyebrow"><Txt v={c.eyebrow} on={v => setCard(x => { x.eyebrow = v; })} /></Row>
      <Row label="title"><Txt v={c.title} on={v => setCard(x => { x.title = v; })} /></Row>
      <Row label="summary"><Txt area v={c.summary} on={v => setCard(x => { x.summary = v; })} /></Row>
      <Row label="source"><Txt area v={c.source} on={v => setCard(x => { x.source = v; })} /></Row>
    </>}
  </div>;
}

function Issues({ sc }: { sc: Scene }) {
  const issues = useMemo(() => check(sc), [sc]);
  const arrowFixes = issues.filter(i => /^(gap|ctr|slant)-/.test(i.id));
  const fixAll = () => S.commit(s => {
    // re-check after each fix: one can resolve (or move) another
    for (let n = 0; n < 200; n++) {
      const next = check(s).find(i => /^(gap|ctr|slant)-/.test(i.id));
      if (!next) break;
      next.fixes[0].apply(s);
    }
  });
  const apply = (is: Issue, k: number) => { S.commit(s => is.fixes[k].apply(s)); S.hot = []; S.emit(); };
  return <div class="panel issues">
    <h3>Alignment {issues.length ? <span class="badge">{issues.length}</span> : <span class="ok">✓ nothing almost-aligned</span>}</h3>
    {arrowFixes.length > 1 && <button class="primary" onClick={fixAll}>Fix all {arrowFixes.length} arrow issues</button>}
    <ul>
      {issues.map(is => <li key={is.id} onMouseEnter={() => { S.hot = is.eids; S.emit(); }} onMouseLeave={() => { S.hot = []; S.emit(); }}>
        <a onClick={() => S.setSel(is.eids.filter(i => sc.elements[i]))}>{is.msg}</a>
        <div class="btns">{is.fixes.map((f, k) => <button key={k} onClick={() => apply(is, k)}>{f.label}</button>)}</div>
      </li>)}
    </ul>
  </div>;
}

export function Inspector({ sc }: { sc: Scene }) {
  const sel = S.sel.filter(i => i < sc.elements.length);
  return <aside class="inspector">
    {sel.length === 1 && <div class="panel">
      <h3>{describe(sc.elements[sel[0]])} <span class="hint">#{sel[0]} · {sc.elements[sel[0]].t}</span></h3>
      <ElementFields e={sc.elements[sel[0]]} i={sel[0]} />
    </div>}
    {sel.length > 1 && <Multi />}
    {sel.length === 0 && <SceneFields sc={sc} />}
    <Issues sc={sc} />
  </aside>;
}

export { translate };
