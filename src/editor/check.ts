// Alignment checker: things that are almost, but not quite, aligned. Exact
// alignment and clearly deliberate offsets are left alone; each issue comes
// with fixes that move one side onto the other.
import type { EdgeEl, El, Pt, Scene } from "../render/types";
import { type Box, cx, cy, isBoxy, modelBox, moveElements, movePoint, translate } from "./geom";

export interface Fix { label: string; apply: (sc: Scene) => void }
export interface Issue { id: string; msg: string; eids: number[]; fixes: Fix[] }

const TOL = 4;          // up to this many units off counts as "meant to be aligned"
const EPS = 0.05;
const near = (d: number, tol = TOL) => Math.abs(d) > EPS && Math.abs(d) <= tol;
const r1 = (v: number) => Math.round(v * 10) / 10;

export function describe(e: El): string {
  switch (e.t) {
    case "node": return `“${e.label}”`;
    case "pill": return `pill “${e.label}”`;
    case "text": return `text “${e.text.length > 24 ? e.text.slice(0, 22) + "…" : e.text}”`;
    case "para": return `paragraph “${e.text.slice(0, 22)}…”`;
    case "edge": return `${e.kind} arrow${e.label ? ` “${e.label.text}”` : ""}`;
    case "svg": {
      const c = e.children[0];
      const cls = c?.attrs.find(a => a[0] === "class")?.[1] ?? c?.tag;
      return cls === "lane" ? "lane" : cls === "grp" ? "group outline" : `shape (${cls})`;
    }
  }
}

export function boxesOf(sc: Scene): Map<number, Box> {
  const m = new Map<number, Box>();
  sc.elements.forEach((e, i) => { if (isBoxy(e)) { const b = modelBox(e); if (b) m.set(i, b); } });
  return m;
}

/** Move element i by (dx, dy), arrows on it following. */
const shift = (i: number, dx: number, dy: number) => (sc: Scene) =>
  moveElements(sc, new Map([[i, [dx, dy] as Pt]]), boxesOf(sc));

export function check(sc: Scene): Issue[] {
  const out: Issue[] = [];
  const boxes = boxesOf(sc);
  const els = sc.elements;
  const ids = [...boxes.keys()];
  const isLane = (i: number) => describe(els[i]) === "lane";

  // 1. boxes whose centres are almost in one column / row
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
    const i = ids[a], j = ids[b], A = boxes.get(i)!, B = boxes.get(j)!;
    if (isLane(i) || isLane(j)) continue;
    const dX = cx(B) - cx(A), dY = cy(B) - cy(A);
    if (near(dX)) out.push({
      id: `cx-${i}-${j}`, eids: [i, j],
      msg: `${describe(els[i])} and ${describe(els[j])}: centres ${r1(Math.abs(dX))} apart horizontally`,
      fixes: [{ label: `Move ${describe(els[j])}`, apply: shift(j, -dX, 0) }, { label: `Move ${describe(els[i])}`, apply: shift(i, dX, 0) }],
    });
    if (near(dY)) out.push({
      id: `cy-${i}-${j}`, eids: [i, j],
      msg: `${describe(els[i])} and ${describe(els[j])}: centres ${r1(Math.abs(dY))} apart vertically`,
      fixes: [{ label: `Move ${describe(els[j])}`, apply: shift(j, 0, -dY) }, { label: `Move ${describe(els[i])}`, apply: shift(i, 0, dY) }],
    });
  }

  // 2. arrows that end on a box: almost centred on it, or stopping just short
  const ends: { e: number; end: number; p: Pt }[] = [];
  els.forEach((e, i) => { if (e.t === "edge") for (const end of [0, e.pts.length - 1]) ends.push({ e: i, end, p: e.pts[end] }); });
  const sides = new Map<string, { e: number; end: number; p: Pt }[]>();
  for (const en of ends) for (const [bi, B] of boxes) {
    if (isLane(bi)) continue;
    const [x, y] = en.p;
    const inX = x >= B.x - EPS && x <= B.x + B.w + EPS, inY = y >= B.y - EPS && y <= B.y + B.h + EPS;
    const dTop = y - B.y, dBot = y - (B.y + B.h), dL = x - B.x, dR = x - (B.x + B.w);
    let side = "";
    if (inX && Math.abs(dTop) <= EPS) side = "top";
    else if (inX && Math.abs(dBot) <= EPS) side = "bottom";
    else if (inY && Math.abs(dL) <= EPS) side = "left";
    else if (inY && Math.abs(dR) <= EPS) side = "right";
    if (side) {
      const k = `${bi}:${side}`;
      if (!sides.has(k)) sides.set(k, []);
      sides.get(k)!.push(en);
      continue;
    }
    // just short of (or just past) a side
    const edge = els[en.e] as EdgeEl;
    const q = edge.pts[en.end === 0 ? 1 : en.end - 1];
    const vertical = Math.abs(q[0] - x) < EPS, horizontal = Math.abs(q[1] - y) < EPS;
    let gap = 0, dir: Pt = [0, 0], where = "";
    if (vertical && inX && near(dTop)) { gap = -dTop; dir = [0, 1]; where = "top"; }
    else if (vertical && inX && near(dBot)) { gap = -dBot; dir = [0, 1]; where = "bottom"; }
    else if (horizontal && inY && near(dL)) { gap = -dL; dir = [1, 0]; where = "left"; }
    else if (horizontal && inY && near(dR)) { gap = -dR; dir = [1, 0]; where = "right"; }
    // ending up to 1.5 inside the box is hidden under it (boxes are drawn over arrows)
    const into = (where === "top" || where === "left") ? gap < 0 : gap > 0;
    if (where && into && Math.abs(gap) <= 1.5) continue;
    if (where) out.push({
      id: `gap-${en.e}-${en.end}-${bi}`, eids: [en.e, bi],
      msg: `${describe(edge)} ${into ? "runs into" : "stops short of"} the ${where} of ${describe(els[bi])} by ${r1(Math.abs(gap))}`,
      fixes: [{
        label: "Snap the arrow to the box", apply: (s) => {
          const e = s.elements[en.e] as EdgeEl;
          const [px, py] = e.pts[en.end];
          movePoint(e, en.end, px + dir[0] * gap, py + dir[1] * gap);
        },
      }],
    });
  }
  for (const [k, list] of sides) {
    const [bs, side] = k.split(":"), bi = +bs, B = boxes.get(bi)!;
    const vert = side === "top" || side === "bottom";
    const coord = (p: Pt) => (vert ? p[0] : p[1]);
    const centre = vert ? cx(B) : cy(B);
    if (list.length > 2) continue;
    const mid = list.reduce((s, en) => s + coord(en.p), 0) / list.length;
    const d = centre - mid;
    if (!near(d, list.length === 2 ? 6 : TOL)) continue;
    const what = list.length === 2 ? "arrow pair" : describe(els[list[0].e]);
    out.push({
      id: `ctr-${k}`, eids: [...list.map(l => l.e), bi],
      msg: `${what} on the ${side} of ${describe(els[bi])} is ${r1(Math.abs(d))} off its centre`,
      fixes: [
        {
          label: list.length === 2 ? "Centre the pair" : "Centre the arrow", apply: (s) => {
            for (const en of list) {
              const e = s.elements[en.e] as EdgeEl;
              const [px, py] = e.pts[en.end];
              movePoint(e, en.end, vert ? px + d : px, vert ? py : py + d);
            }
          },
        },
        { label: `Move ${describe(els[bi])}`, apply: (s) => moveElements(s, new Map([[bi, [vert ? -d : 0, vert ? 0 : -d] as Pt]]), boxesOf(s), false) },
      ],
    });
  }

  // 3. almost straight segments
  els.forEach((e, i) => {
    if (e.t !== "edge") return;
    for (let k = 0; k + 1 < e.pts.length; k++) {
      const [x0, y0] = e.pts[k], [x1, y1] = e.pts[k + 1];
      const dx = x1 - x0, dy = y1 - y0;
      const slantV = near(dx, 3) && Math.abs(dy) > 10, slantH = near(dy, 3) && Math.abs(dx) > 10;
      if (!slantV && !slantH) continue;
      out.push({
        id: `slant-${i}-${k}`, eids: [i],
        msg: `${describe(e)}: segment ${k + 1} is ${r1(Math.abs(slantV ? dx : dy))} off ${slantV ? "vertical" : "horizontal"}`,
        fixes: [{
          label: "Straighten", apply: (s) => {
            const ed = s.elements[i] as EdgeEl;
            const j = k + 1 === ed.pts.length - 1 && k !== 0 ? k : k + 1;   // move the end not at the arrow tip when possible
            const [ax, ay] = ed.pts[j === k ? k + 1 : k];
            ed.pts[j] = slantV ? [ax, ed.pts[j][1]] : [ed.pts[j][0], ay];
          },
        }],
      });
    }
  });

  // 4. centred texts almost on a box's centre line (labels under, over or in a box)
  els.forEach((e, i) => {
    if (e.t !== "text" || e.anchor !== "middle") return;
    for (const [bi, B] of boxes) {
      if (isLane(bi)) continue;
      if (e.x < B.x || e.x > B.x + B.w) continue;
      if (e.y < B.y - 40 || e.y > B.y + B.h + 40) continue;
      const d = cx(B) - e.x;
      if (!near(d, 3)) continue;
      out.push({
        id: `txt-${i}-${bi}`, eids: [i, bi],
        msg: `${describe(e)} is ${r1(Math.abs(d))} off the centre of ${describe(els[bi])}`,
        fixes: [{ label: "Centre the text", apply: (s) => translate(s.elements[i], d, 0) }],
      });
    }
  });
  return out;
}
