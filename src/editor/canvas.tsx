// The canvas: the scene rendered exactly as on the site (same markup, the
// site's CSS), with an overlay for selection, handles, snapping guides and the
// box selection. All coordinates are the diagram's own units.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { renderScene } from "../render/render";
import type { EdgeEl, NodeEl, Pt, Scene, SvgNode } from "../render/types";
import { type Box, canResize, cx, cy, isBoxy, modelBox, moveElements, movePoint, setBox, translateSvgNode, union } from "./geom";
import { S, clone } from "./store";

export interface View { zoom: number; grid: number; snap: boolean; lockBg: boolean }

type Drag =
  | { mode: "move"; start: Pt; base: Scene; ids: number[]; boxes: Map<number, Box>; moved: boolean; toggle?: number }
  | { mode: "resize"; start: Pt; base: Scene; id: number; h: string; box: Box; moved: boolean }
  | { mode: "point"; start: Pt; base: Scene; id: number; i: number; moved: boolean }
  | { mode: "label"; start: Pt; base: Scene; id: number; moved: boolean }
  | { mode: "inner"; start: Pt; base: Scene; id: number; xi: number; moved: boolean }
  | { mode: "marquee"; start: Pt; cur: Pt; add: boolean; moved: boolean; bg?: number };

interface Guide { x?: number; y?: number }

/** Text being edited in place: which element, which of its texts, where. */
interface TextEdit { eid: number; field: "text" | "label" | "edgeLabel" | "inner"; xi?: number; value: string; box: Box; multi: boolean; small: boolean }

const HANDLES: [string, number, number][] = [["nw", 0, 0], ["n", .5, 0], ["ne", 1, 0], ["e", 1, .5], ["se", 1, 1], ["s", .5, 1], ["sw", 0, 1], ["w", 0, .5]];

export function Canvas({ scene, view }: { scene: Scene; view: View }) {
  const host = useRef<HTMLDivElement>(null);
  const domBoxes = useRef(new Map<number, Box>());
  const drag = useRef<Drag | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [mouse, setMouse] = useState<Pt | null>(null);
  const [editing, setEditing] = useState<TextEdit | null>(null);
  const svg = useMemo(() => renderScene(scene, { ids: true }), [scene]);

  // the DOM's boxes, for what the model cannot size (texts, raw shapes)
  const [, setTick] = useState(0);
  useLayoutEffect(() => {
    const m = new Map<number, Box>();
    host.current?.querySelectorAll<SVGGElement>("g[data-eid]").forEach(g => {
      try { const b = g.getBBox(); m.set(+g.dataset.eid!, { x: b.x, y: b.y, w: b.width, h: b.height }); } catch { /* not rendered */ }
    });
    domBoxes.current = m;
    setTick(t => t + 1);
  }, [svg]);

  const boxOf = (i: number, sc: Scene = scene): Box | null => {
    const e = sc.elements[i];
    if (!e) return null;
    return (isBoxy(e) || e.t === "edge" || e.t === "para" ? modelBox(e) : null) ?? domBoxes.current.get(i) ?? null;
  };

  const toUser = (ev: PointerEvent | MouseEvent): Pt => {
    const r = host.current!.getBoundingClientRect();
    return [(ev.clientX - r.left) / r.width * scene.width, (ev.clientY - r.top) / r.height * scene.height];
  };
  const tol = () => 6 / (host.current!.getBoundingClientRect().width / scene.width);
  const grid = (v: number) => Math.round(v / view.grid) * view.grid;

  /** Lines to snap to: the boxes' sides and centres, arrow points, text anchors. */
  function candidates(skip: Set<number>, sc: Scene) {
    const xs: number[] = [], ys: number[] = [];
    sc.elements.forEach((e, i) => {
      if (skip.has(i)) return;
      if (e.t === "edge") { for (const [x, y] of e.pts) { xs.push(x); ys.push(y); } return; }
      if (e.t === "text" || e.t === "para") { xs.push(e.x); ys.push(e.y); return; }
      if (e.layer === "lanes" && view.lockBg && !isBoxy(e)) return;
      const b = boxOf(i, sc);
      if (b) { xs.push(b.x, cx(b), b.x + b.w); ys.push(b.y, cy(b), b.y + b.h); }
    });
    return { xs, ys };
  }
  function snapAxis(refs: number[], cands: number[], d: number): [number, number | undefined] {
    if (!view.snap) return [grid(d), undefined];
    if (Math.abs(d) <= tol() / 2) return [0, undefined];     // a slight wobble across the drag direction stays put
    let best: [number, number] | null = null;
    for (const r of refs) for (const c of cands) {
      const off = c - (r + d);
      if (Math.abs(off) <= tol() && (!best || Math.abs(off) < Math.abs(best[0]))) best = [off, c];
    }
    return best ? [d + best[0], best[1]] : [grid(d), undefined];
  }

  /** What is under the pointer. With the background locked, a lane, band or
   *  frame is not grabbed (eid null) unless already selected; `bg` names it so
   *  a plain click can select it. */
  function hit(ev: PointerEvent): { eid: number | null; xi?: number; bg?: number } {
    const t = ev.target as Element;
    const g = t.closest?.("g[data-eid]") as SVGGElement | null;
    if (!g) return { eid: null };
    const eid = +g.dataset.eid!;
    const e = scene.elements[eid];
    if (e.layer === "lanes" && view.lockBg && !S.sel.includes(eid)) return { eid: null, bg: eid };     // background locked: lanes, bands, frames
    const xi = (t.closest("[data-xi]") as SVGElement | null)?.dataset.xi;
    return { eid, xi: xi !== undefined ? +xi : undefined };
  }

  function down(ev: PointerEvent) {
    if (ev.button !== 0) return;
    const p = toUser(ev);
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    const h = (ev.target as Element).closest?.("[data-h]") as SVGElement | null;
    const base = clone(scene);
    if (h) {
      const [kind, arg] = h.dataset.h!.split(":");
      const id = S.sel[0];
      if (kind === "r") drag.current = { mode: "resize", start: p, base, id, h: arg, box: boxOf(id)!, moved: false };
      else if (kind === "p") drag.current = { mode: "point", start: p, base, id, i: +arg, moved: false };
      else if (kind === "l") drag.current = { mode: "label", start: p, base, id, moved: false };
      return;
    }
    const { eid, xi, bg } = hit(ev);
    if (eid === null) {
      drag.current = { mode: "marquee", start: p, cur: p, add: ev.shiftKey, moved: false, bg };
      return;
    }
    if (xi !== undefined && S.sel.length === 1 && S.sel[0] === eid) {
      drag.current = { mode: "inner", start: p, base, id: eid, xi, moved: false };
      return;
    }
    let ids = S.sel;
    let toggle: number | undefined;
    if (ev.shiftKey) { if (ids.includes(eid)) toggle = eid; else ids = [...ids, eid]; }
    else if (!ids.includes(eid)) ids = [eid];
    if (ids !== S.sel) S.setSel(ids);
    const boxes = new Map<number, Box>();
    scene.elements.forEach((_, i) => { const b = boxOf(i); if (b) boxes.set(i, b); });
    drag.current = { mode: "move", start: p, base, ids, boxes, moved: false, toggle };
  }

  function move(ev: PointerEvent) {
    const p = toUser(ev);
    setMouse(p);
    const d = drag.current;
    if (!d) return;
    const dx = p[0] - d.start[0], dy = p[1] - d.start[1];
    if (!d.moved && Math.hypot(dx, dy) < tol() / 3) return;
    d.moved = true;
    const free = ev.altKey;                       // Alt: no snapping
    const snapOn = view.snap && !free;
    const g: Guide[] = [];
    const snapX = (refs: number[], v: number, c: { xs: number[] }) => {
      if (!snapOn) return free ? v : grid(v);
      const [r, at] = snapAxis(refs, c.xs, v); if (at !== undefined) g.push({ x: at }); return r;
    };
    const snapY = (refs: number[], v: number, c: { ys: number[] }) => {
      if (!snapOn) return free ? v : grid(v);
      const [r, at] = snapAxis(refs, c.ys, v); if (at !== undefined) g.push({ y: at }); return r;
    };
    if (d.mode === "marquee") {
      d.cur = p;
      setMarquee({ x: Math.min(d.start[0], p[0]), y: Math.min(d.start[1], p[1]), w: Math.abs(dx), h: Math.abs(dy) });
      return;
    }
    const sc = clone(d.base);
    if (d.mode === "move") {
      const u = union(d.ids.map(i => d.boxes.get(i)).filter(Boolean) as Box[]);
      const c = candidates(new Set(d.ids), d.base);
      let mx = dx, my = dy;
      if (u) {
        mx = snapX([u.x, cx(u), u.x + u.w], dx, c);
        my = snapY([u.y, cy(u), u.y + u.h], dy, c);
      }
      if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) my = 0; else mx = 0; }   // Shift: one axis only
      moveElements(sc, new Map(d.ids.map(i => [i, [mx, my] as Pt])), d.boxes);
    } else if (d.mode === "resize") {
      const b = { ...d.box };
      const c = candidates(new Set([d.id]), d.base);
      const mode = canResize(sc.elements[d.id]);
      if (d.h.includes("w")) { const nx = snapX([b.x], dx, c); b.x += nx; b.w -= nx; }
      if (d.h.includes("e")) { const nx = snapX([b.x + b.w], dx, c); b.w += nx; }
      if (mode === "both" && d.h.includes("n")) { const ny = snapY([b.y], dy, c); b.y += ny; b.h -= ny; }
      if (mode === "both" && d.h.includes("s")) { const ny = snapY([b.y + b.h], dy, c); b.h += ny; }
      if (b.w >= 4 && b.h >= 4) setBox(sc.elements[d.id], b);
    } else if (d.mode === "point") {
      const e = sc.elements[d.id] as EdgeEl, o = (d.base.elements[d.id] as EdgeEl).pts;
      const c = candidates(new Set([d.id]), d.base);
      const nx = snapX([o[d.i][0]], dx, c), ny = snapY([o[d.i][1]], dy, c);
      movePoint(e, d.i, o[d.i][0] + nx, o[d.i][1] + ny, o);
    } else if (d.mode === "label") {
      const e = sc.elements[d.id] as EdgeEl, o = (d.base.elements[d.id] as EdgeEl).label!;
      const c = candidates(new Set(), d.base);
      e.label!.x = o.x + snapX([o.x], dx, c); e.label!.y = o.y + snapY([o.y], dy, c);
    } else if (d.mode === "inner") {
      const e = sc.elements[d.id] as NodeEl, child = e.extra![d.xi];
      const bx = parseFloat((d.base.elements[d.id] as NodeEl).extra![d.xi].attrs.find(a => a[0] === "x")?.[1] ?? "0");
      const by = parseFloat((d.base.elements[d.id] as NodeEl).extra![d.xi].attrs.find(a => a[0] === "y")?.[1] ?? "0");
      const c = candidates(new Set(), d.base);
      translateSvgNode(child, snapX([bx], dx, c), ev.shiftKey ? 0 : snapY([by], dy, c));
    }
    setGuides(g);
    S.live(sc);
  }

  function up() {
    const d = drag.current;
    drag.current = null;
    setGuides([]);
    if (!d) return;
    if (d.mode === "marquee") {
      setMarquee(null);
      if (!d.moved) {
        // a click (no drag) on a locked background shape selects it; then it can be moved and resized
        if (d.bg !== undefined) S.setSel(d.add ? [...new Set([...S.sel, d.bg])] : [d.bg]);
        else if (!d.add) S.setSel([]);
        return;
      }
      const m = { x: Math.min(d.start[0], d.cur[0]), y: Math.min(d.start[1], d.cur[1]), w: Math.abs(d.cur[0] - d.start[0]), h: Math.abs(d.cur[1] - d.start[1]) };
      const ids: number[] = [];
      scene.elements.forEach((e, i) => {
        if (e.layer === "lanes" && view.lockBg) return;
        const b = boxOf(i);
        if (b && b.x >= m.x && b.y >= m.y && b.x + b.w <= m.x + m.w && b.y + b.h <= m.y + m.h) ids.push(i);
      });
      S.setSel(d.add ? [...new Set([...S.sel, ...ids])] : ids);
      return;
    }
    if (d.moved) S.pushUndo(d.base);
    else if (d.mode === "move" && d.toggle !== undefined) S.setSel(S.sel.filter(i => i !== d.toggle));
  }

  /** Double-click a text, a box's name, an arrow's label or a T_FS bar entry:
   *  edit it in place. Double-click an arrow elsewhere: add a bend there. */
  function dbl(ev: MouseEvent) {
    // the stage captures the pointer, so the event's target is the stage: find what is under the mouse
    const under = document.elementsFromPoint(ev.clientX, ev.clientY).find(el => host.current?.contains(el) && el !== host.current);
    if (!under) return;
    const { eid, xi } = hit({ target: under } as unknown as PointerEvent);
    if (eid === null) return;
    const e = scene.elements[eid];
    const tEl = under.closest?.("text") as SVGTextElement | null;
    const domBox = (el: SVGGraphicsElement | null): Box | null => {
      if (!el) return null;
      const b = el.getBBox();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    };
    const start = (field: TextEdit["field"], value: string, box: Box | null, multi = false, small = false, x?: number) => {
      if (!box) return;
      S.setSel([eid]);
      setEditing({ eid, field, xi: x, value, box, multi, small });
    };
    if (e.t === "text") return start("text", e.text, domBox(host.current!.querySelector(`g[data-eid="${eid}"]`)), false, e.cls === "lab" || e.cls === "sub");
    if (e.t === "para") return start("text", e.text, modelBox(e), true, true);
    if (e.t === "node" && xi !== undefined && e.extra?.[xi]?.text !== undefined)
      return start("inner", e.extra[xi].text!, domBox(tEl), false, true, xi);
    if (e.t === "node" || e.t === "pill") return start("label", e.label, modelBox(e));
    if (e.t === "edge" && tEl && e.label) return start("edgeLabel", e.label.text, domBox(tEl), false, true);
    if (e.t !== "edge") return;
    const [x, y] = toUser(ev);
    let best = -1, bd = Infinity, at: Pt = [x, y];
    for (let k = 0; k + 1 < e.pts.length; k++) {
      const [x0, y0] = e.pts[k], [x1, y1] = e.pts[k + 1];
      const L = (x1 - x0) ** 2 + (y1 - y0) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / L));
      const q: Pt = [x0 + t * (x1 - x0), y0 + t * (y1 - y0)];
      const dd = Math.hypot(q[0] - x, q[1] - y);
      if (dd < bd) { bd = dd; best = k; at = [Math.round(q[0]), Math.round(q[1])]; }
    }
    S.commit(sc => { (sc.elements[eid] as EdgeEl).pts.splice(best + 1, 0, at); });
    S.setSel([eid]);
  }

  function finishEdit(ok: boolean) {
    const ed = editing;
    setEditing(null);
    if (!ed || !ok) return;
    const v = ed.multi ? ed.value.replace(/[ \t]+\n/g, "\n").trim() : ed.value.replace(/\n/g, " ");
    S.commit(sc => {
      const e = sc.elements[ed.eid] as any;
      if (ed.field === "text" || ed.field === "label") e[ed.field] = v;
      else if (ed.field === "edgeLabel") e.label.text = v;
      else ((e as NodeEl).extra![ed.xi!] as SvgNode).text = v;
    });
  }

  // ---- overlay ----
  const sel = S.sel.filter(i => i < scene.elements.length);
  const one = sel.length === 1 ? scene.elements[sel[0]] : null;
  const zoomPx = host.current ? host.current.getBoundingClientRect().width / scene.width : 1;
  const hs = 4.5 / zoomPx;                        // handle half-size, in units
  const sw = 1 / zoomPx;
  const selBoxes = sel.map(i => boxOf(i)).filter(Boolean) as Box[];
  const hot = S.hot.map(i => boxOf(i)).filter(Boolean) as Box[];
  const pad = 2 / zoomPx;

  return (
    <div class="canvas-scroll">
      <div class={`dcard ed-card${view.lockBg ? " lock-bg" : ""}`} style={{ width: `${scene.width * view.zoom}px` }}>
        <div class="ed-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onDblClick={dbl}
          onPointerLeave={() => setMouse(null)}>
          <div ref={host} class="ed-host" dangerouslySetInnerHTML={{ __html: svg }} />
          {editing && (() => {
            const k = zoomPx, b = editing.box;
            return <textarea class={`ed-inline${editing.multi ? " multi" : ""}`} value={editing.value} autoFocus
              ref={el => { if (el && document.activeElement !== el) { el.focus(); el.select(); } }}
              style={{
                left: `${(b.x - 4) * k}px`, top: `${(b.y - 3) * k}px`,
                width: `${Math.max(b.w + 8, editing.multi ? 0 : 140) * k}px`,
                height: editing.multi ? `${(b.h + 22) * k}px` : undefined,
                fontSize: `${(editing.small ? 10.5 : 13) * k}px`,
              }}
              rows={editing.multi ? undefined : 1}
              onPointerDown={e => e.stopPropagation()} onDblClick={e => e.stopPropagation()}
              onInput={e => setEditing({ ...editing, value: (e.target as HTMLTextAreaElement).value })}
              onKeyDown={e => {
                if (e.key === "Escape") { e.preventDefault(); finishEdit(false); }
                else if (e.key === "Enter" && (!editing.multi || e.ctrlKey || e.metaKey)) { e.preventDefault(); finishEdit(true); }
              }}
              onBlur={() => finishEdit(true)} />;
          })()}
          <svg class="ed-overlay" viewBox={`0 0 ${scene.width} ${scene.height}`} preserveAspectRatio="none">
            {hot.map((b, k) => <rect key={"h" + k} x={b.x - 3 * pad} y={b.y - 3 * pad} width={b.w + 6 * pad} height={b.h + 6 * pad} class="ov-hot" style={{ strokeWidth: 2 * sw }} />)}
            {selBoxes.map((b, k) => <rect key={"s" + k} x={b.x - pad} y={b.y - pad} width={b.w + 2 * pad} height={b.h + 2 * pad} class="ov-sel" style={{ strokeWidth: sw }} />)}
            {guides.map((g, k) => g.x !== undefined
              ? <line key={"g" + k} x1={g.x} x2={g.x} y1={-50} y2={scene.height + 50} class="ov-guide" style={{ strokeWidth: sw }} />
              : <line key={"g" + k} y1={g.y} y2={g.y} x1={-50} x2={scene.width + 50} class="ov-guide" style={{ strokeWidth: sw }} />)}
            {marquee && <rect x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} class="ov-marquee" style={{ strokeWidth: sw }} />}
            {one && canResize(one) && selBoxes[0] && HANDLES
              .filter(([h]) => canResize(one) === "both" || h === "e" || h === "w")
              .map(([h, fx, fy]) => {
                const b = selBoxes[0];
                return <rect key={h} data-h={`r:${h}`} class={`ov-handle cur-${h}`} x={b.x + fx * b.w - hs} y={b.y + fy * b.h - hs} width={2 * hs} height={2 * hs} style={{ strokeWidth: sw }} />;
              })}
            {one?.t === "edge" && one.pts.map(([x, y], i) =>
              <circle key={"p" + i} data-h={`p:${i}`} class="ov-point" cx={x} cy={y} r={hs * 1.1} style={{ strokeWidth: sw }} />)}
            {one?.t === "edge" && one.label &&
              <rect data-h="l:0" class="ov-label" x={one.label.x - hs} y={one.label.y - hs} width={2 * hs} height={2 * hs}
                transform={`rotate(45 ${one.label.x} ${one.label.y})`} style={{ strokeWidth: sw }} />}
          </svg>
        </div>
      </div>
      <div class="statusbar">
        {mouse ? `x ${Math.round(mouse[0])}  y ${Math.round(mouse[1])}` : " "}
        {selBoxes.length === 1 && `   ·   selection x ${r(selBoxes[0].x)} y ${r(selBoxes[0].y)} w ${r(selBoxes[0].w)} h ${r(selBoxes[0].h)}  centre ${r(cx(selBoxes[0]))}, ${r(cy(selBoxes[0]))}`}
      </div>
    </div>
  );
}
const r = (v: number) => Math.round(v * 10) / 10;
