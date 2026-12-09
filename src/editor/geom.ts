// Geometry on scene elements: boxes, moving, resizing, and arrows that follow
// the boxes they touch.
import { n, paraLines } from "../render/render";
import type { El, EdgeEl, Pt, Scene, SvgNode } from "../render/types";

export interface Box { x: number; y: number; w: number; h: number }

export const cx = (b: Box) => b.x + b.w / 2;
export const cy = (b: Box) => b.y + b.h / 2;
export function union(bs: Box[]): Box | null {
  if (!bs.length) return null;
  const x0 = Math.min(...bs.map(b => b.x)), y0 = Math.min(...bs.map(b => b.y));
  const x1 = Math.max(...bs.map(b => b.x + b.w)), y1 = Math.max(...bs.map(b => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export const inside = (p: Pt, b: Box, m = 0) =>
  p[0] >= b.x - m && p[0] <= b.x + b.w + m && p[1] >= b.y - m && p[1] <= b.y + b.h + m;

const attr = (s: SvgNode, k: string) => s.attrs.find(a => a[0] === k)?.[1];
const numAttr = (s: SvgNode, k: string) => parseFloat(attr(s, k) ?? "0");
export function setAttr(s: SvgNode, k: string, v: string) {
  const a = s.attrs.find(x => x[0] === k);
  if (a) a[1] = v; else s.attrs.push([k, v]);
}

/** The single shape an svg element is (a lane, a group outline, a band, a
 *  frame): its rect, or null when it is something else (a tree, several shapes). */
export function svgShape(e: El): SvgNode | null {
  if (e.t !== "svg" || e.children.length !== 1) return null;
  let c = e.children[0];
  if (c.tag === "g" && c.children?.length === 1) c = c.children[0];
  return ["rect", "polygon", "path", "circle"].includes(c.tag) ? c : null;
}

function nums(s: string): number[] {
  return (s.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? []).map(Number);
}

export function shapeBox(c: SvgNode): Box | null {
  if (c.tag === "rect") return { x: numAttr(c, "x"), y: numAttr(c, "y"), w: numAttr(c, "width"), h: numAttr(c, "height") };
  if (c.tag === "circle") {
    const r = numAttr(c, "r");
    return { x: numAttr(c, "cx") - r, y: numAttr(c, "cy") - r, w: 2 * r, h: 2 * r };
  }
  if (c.tag === "polygon") {
    const v = nums(attr(c, "points") ?? "");
    const xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2 === 1);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  return null;
}

/** The box an element is drawn in, from the model (null: ask the DOM). */
export function modelBox(e: El): Box | null {
  if (e.t === "node") return { x: e.x, y: e.y, w: e.w, h: e.h };
  if (e.t === "para") return { x: e.x, y: e.y - 11, w: e.w, h: (paraLines(e).length - 1) * (e.lh ?? 16) + 15 };
  if (e.t === "pill") return { x: e.x, y: e.y, w: e.w, h: 28 };
  if (e.t === "edge") {
    const xs = e.pts.map(p => p[0]), ys = e.pts.map(p => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  const s = svgShape(e);
  return s ? shapeBox(s) : null;
}

export const isLane = (e: El) => svgShape(e)?.attrs.some(([k, v]) => k === "class" && v === "lane") ?? false;

/** Box-like elements: what arrows attach to and what alignment is about. */
export const isBoxy = (e: El) => {
  if (e.t === "node" || e.t === "pill") return true;
  const s = e.t === "svg" ? svgShape(e) : null;
  if (!s) return false;
  return !(s.tag === "circle" && parseFloat(s.attrs.find(a => a[0] === "r")?.[1] ?? "0") < 4);   // junction dots
};

// ---- moving -------------------------------------------------------------------
const PATH_ARGS: Record<string, string> = { M: "xy", L: "xy", T: "xy", H: "x", V: "y", C: "xyxyxy", S: "xyxy", Q: "xyxy", A: "-----xy" };

/** Shift the absolute coordinates of a path's d (relative commands stay). */
export function translatePath(d: string, dx: number, dy: number): string {
  const tok = /([MLHVCSQTAZmlhvcsqtaz])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/g;
  let cmd = "", k = 0, first = true, out = "", last = 0;
  for (const m of d.matchAll(tok)) {
    if (m[1]) {
      cmd = m[1]; k = 0;
      if (cmd !== "m" || !first) first = false;
      continue;
    }
    let pat = PATH_ARGS[cmd] ?? "";
    if (cmd === "m" && first) pat = "xy";       // a path's first m is absolute
    const role = pat ? pat[k % pat.length] : "-";
    if (cmd === "m" && first && k >= 2) first = false;
    k++;
    if (role === "-") continue;
    const v = parseFloat(m[2]) + (role === "x" ? dx : dy);
    out += d.slice(last, m.index) + n(v);
    last = m.index! + m[0].length;
  }
  return out + d.slice(last);
}

function translateSvgNode(s: SvgNode, dx: number, dy: number) {
  for (const a of s.attrs) {
    const [k, v] = a;
    if (["x", "cx", "x1", "x2"].includes(k)) a[1] = n(parseFloat(v) + dx);
    else if (["y", "cy", "y1", "y2"].includes(k)) a[1] = n(parseFloat(v) + dy);
    else if (k === "points") a[1] = nums(v).map((q, i) => n(q + (i % 2 ? dy : dx)))
      .reduce((acc, q, i) => acc + (i === 0 ? "" : i % 2 ? "," : " ") + q, "");
    else if (k === "d") a[1] = translatePath(v, dx, dy);
    else if (k === "transform") a[1] = v.replace(/rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)/,
      (_, r, x, y) => `rotate(${r} ${n(+x + dx)} ${n(+y + dy)})`);
  }
  s.children?.forEach(c => translateSvgNode(c, dx, dy));
}
export { translateSvgNode };

export function translate(e: El, dx: number, dy: number) {
  if (!dx && !dy) return;
  switch (e.t) {
    case "node": case "pill": case "text": case "para":
      e.x += dx; e.y += dy;
      if (e.t === "node") e.extra?.forEach(c => translateSvgNode(c, dx, dy));
      break;
    case "edge":
      e.pts = e.pts.map(([x, y]) => [x + dx, y + dy]);
      if (e.label) { e.label.x += dx; e.label.y += dy; }
      break;
    case "svg":
      e.children.forEach(c => translateSvgNode(c, dx, dy));
  }
}

/** Move point i of an edge, keeping the segments next to it straight (a
 *  horizontal neighbour segment stays horizontal, a vertical one vertical).
 *  When that neighbour is the edge's other end and sits on something that does
 *  not move (`fixed`), the end stays and the edge gets a bend (a Z) instead. */
export function movePoint(e: EdgeEl, i: number, x: number, y: number,
  orig: Pt[] = e.pts.map(p => [...p] as Pt), fixed?: (p: Pt) => boolean) {
  const [ox, oy] = orig[i];
  const pts: Pt[] = orig.map(p => [...p] as Pt);
  pts[i] = [x, y];
  const elbows: { after: number; pts: Pt[] }[] = [];
  for (const j of [i - 1, i + 1]) {
    if (j < 0 || j >= orig.length) continue;
    const [qx, qy] = orig[j];
    const hor = Math.abs(qy - oy) < 0.01 && Math.abs(qx - ox) >= 0.01;
    const ver = Math.abs(qx - ox) < 0.01 && Math.abs(qy - oy) >= 0.01;
    if (!hor && !ver) continue;
    const isEnd = j === 0 || j === orig.length - 1;
    if (isEnd && fixed?.(orig[j]) && (hor ? Math.abs(y - qy) > 0.01 : Math.abs(x - qx) > 0.01)) {
      const m = hor ? (x + qx) / 2 : (y + qy) / 2;
      const zi: Pt[] = hor ? [[m, y], [m, qy]] : [[x, m], [qx, m]];      // from point i towards j
      elbows.push({ after: Math.min(i, j), pts: j > i ? zi : zi.reverse() });
      continue;
    }
    if (hor) pts[j] = [pts[j][0], y];
    else pts[j] = [x, pts[j][1]];
  }
  for (const el of elbows.sort((a, b) => b.after - a.after)) pts.splice(el.after + 1, 0, ...el.pts);
  e.pts = pts;
}

export interface Attach { edge: number; end: number }

/** Edge ends that touch the given boxes (and are not themselves moving). */
export function attachedEnds(sc: Scene, boxes: Map<number, Box>, moving: Set<number>): Map<number, Attach[]> {
  const out = new Map<number, Attach[]>();
  sc.elements.forEach((e, ei) => {
    if (e.t !== "edge" || moving.has(ei)) return;
    for (const end of [0, e.pts.length - 1]) {
      for (const [bi, b] of boxes) {
        if (inside(e.pts[end], b, 2.5)) {
          if (!out.has(bi)) out.set(bi, []);
          out.get(bi)!.push({ edge: ei, end });
          break;
        }
      }
    }
  });
  return out;
}

/** Move elements by their own deltas; edge ends touching a moved box follow it
 *  (and an edge with both ends on moved boxes moves whole). Mutates `sc`. */
export function moveElements(sc: Scene, deltas: Map<number, Pt>, boxes: Map<number, Box>, follow = true) {
  const att = follow ? attachedEnds(sc, new Map([...boxes].filter(([i]) => deltas.has(i))), new Set(deltas.keys())) : new Map();
  for (const [i, [dx, dy]] of deltas) translate(sc.elements[i], dx, dy);
  const perEdge = new Map<number, { end: number; d: Pt }[]>();
  for (const [bi, list] of att) for (const a of list) {
    if (!perEdge.has(a.edge)) perEdge.set(a.edge, []);
    perEdge.get(a.edge)!.push({ end: a.end, d: deltas.get(bi)! });
  }
  for (const [ei, ends] of perEdge) {
    const e = sc.elements[ei] as EdgeEl;
    const both = ends.length >= 2 && ends[0].d[0] === ends[1].d[0] && ends[0].d[1] === ends[1].d[1] && ends[0].end !== ends[1].end;
    if (both) { translate(e, ends[0].d[0], ends[0].d[1]); continue; }
    // the end that stays: on a box that is not moving
    const still = [...boxes].filter(([i]) => !deltas.has(i) && isBoxy(sc.elements[i]) && !isLane(sc.elements[i])).map(([, b]) => b);
    const fixed = (p: Pt) => still.some(b => inside(p, b, 2.5));
    const { end, d } = ends[0];
    movePoint(e, end, e.pts[end][0] + d[0], e.pts[end][1] + d[1], undefined, fixed);
    if (ends.length > 1 && ends[1].end !== end) {   // the other end on another moved box
      const last = ends[1].end === 0 ? 0 : e.pts.length - 1;
      movePoint(e, last, e.pts[last][0] + ends[1].d[0], e.pts[last][1] + ends[1].d[1], undefined, fixed);
    }
  }
}

// ---- resizing -----------------------------------------------------------------
export function canResize(e: El): "both" | "w" | null {
  if (e.t === "node") return "both";
  if (e.t === "pill" || e.t === "para") return "w";
  const s = svgShape(e);
  return s && s.tag === "rect" ? "both" : null;
}

export function setBox(e: El, b: Box) {
  const r = (v: number) => Math.round(v * 100) / 100;
  if (e.t === "node") Object.assign(e, { x: r(b.x), y: r(b.y), w: r(b.w), h: r(b.h) });   // inner texts stay put
  else if (e.t === "pill" || e.t === "para") Object.assign(e, { x: r(b.x), w: r(b.w) });
  else {
    const s = svgShape(e);
    if (s?.tag === "rect") {
      setAttr(s, "x", n(b.x)); setAttr(s, "y", n(b.y)); setAttr(s, "width", n(b.w)); setAttr(s, "height", n(b.h));
    }
  }
}
