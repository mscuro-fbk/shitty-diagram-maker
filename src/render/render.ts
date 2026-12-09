// Scene -> SVG, the same markup the Python generators wrote (longfellow.D in the
// docs repo's history): classes only, themed by the site's diagram-card.css.
// Shared by the editor (live preview) and the build (cli/build.ts, the save API).
import type { El, EdgeEl, NodeEl, ParaEl, PillEl, Pt, Scene, SvgNode, TextEl } from "./types";

export function escape(s: string): string {          // Python html.escape(s, quote=True)
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

/** 'R_{sig}' -> sub/superscript tspans (dy-based, works in every browser);
 *  two or more spaces become an em space, so numbered lists keep their gaps. */
export function rich(s: string): string {
  let out = "", last = 0;
  for (const m of s.matchAll(/([_^])\{([^}]*)\}/g)) {
    out += escape(s.slice(last, m.index));
    const d = m[1] === "_" ? 4 : -5;
    out += `<tspan dy="${d}" font-size="72%">${escape(m[2])}</tspan><tspan dy="${-d}">​</tspan>`;
    last = m.index! + m[0].length;
  }
  out += escape(s.slice(last));
  return out.replace(/ {2,}/g, " ");
}

/** Numbers as SVG attributes: no float noise, no trailing zeros. */
export function n(v: number): string {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? "0" : String(r);
}

/** Polyline -> path with each bend rounded by a quadratic curve. The radius
 *  shrinks on short segments so a bend never eats more than half of one. */
export function rounded(pts: Pt[], r = 12): string {
  const f = (v: number) => v.toFixed(1).replace(/0+$/, "").replace(/\.$/, "");
  if (pts.length < 3) return "M" + pts.map(([a, b]) => `${f(a)},${f(b)}`).join(" L");
  const out = [`M${f(pts[0][0])},${f(pts[0][1])}`];
  for (let i = 0; i + 2 < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], [x2, y2] = pts[i + 2];
    const l1 = Math.hypot(x1 - x0, y1 - y0), l2 = Math.hypot(x2 - x1, y2 - y1);
    const k = Math.min(r, l1 / 2, l2 / 2);
    const ax = x1 - (x1 - x0) / l1 * k, ay = y1 - (y1 - y0) / l1 * k;
    const bx = x1 + (x2 - x1) / l2 * k, by = y1 + (y2 - y1) / l2 * k;
    out.push(`L${f(ax)},${f(ay)} Q${f(x1)},${f(y1)} ${f(bx)},${f(by)}`);
  }
  out.push(`L${f(pts[pts.length - 1][0])},${f(pts[pts.length - 1][1])}`);
  return out.join(" ");
}

const KIND: Record<string, string> = { pf: "proof" };   // drawing kind -> colour class
const MARK: Record<string, string> = { out: "out", priv: "priv", abs: "fs", sq: "fs", link: "out" };

export function textSvg(e: Pick<TextEl, "x" | "y" | "text" | "cls" | "anchor">): string {
  return `<text x="${n(e.x)}" y="${n(e.y)}" text-anchor="${e.anchor}" class="${e.cls}">${rich(e.text)}</text>`;
}

/** Greedy word wrap on the width a reader sees: _{…} and ^{…} markup is not
 *  drawn, and sub/superscripts are set at 72 %. No lone word on the last line.
 *  A no-break space (\u00a0) keeps two words together. */
export function wrap(text: string, width: number): string[] {
  const len = (s: string) => [...s].length;
  const seen = (w: string) => {
    let small = 0;
    for (const m of w.matchAll(/[_^]\{([^}]*)\}/g)) small += len(m[1]);
    return len(w.replace(/[_^]\{[^}]*\}/g, "")) + 0.72 * small;
  };
  let lines: string[] = [], cur = "";
  for (const w of text.split(" ").filter(Boolean)) {
    if (cur && seen(cur) + 1 + seen(w) > width) { lines.push(cur); cur = w; }
    else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > 1 && !lines[lines.length - 1].includes(" ")) {
    const prev = lines[lines.length - 2], k = prev.lastIndexOf(" ");
    if (k > 0) lines = [...lines.slice(0, -2), prev.slice(0, k), `${prev.slice(k + 1)} ${lines[lines.length - 1]}`];
  }
  return lines;
}
export const CHAR = 5.3;                     // units per average character, for wrapping
export const paraLines = (e: ParaEl) => e.text.split("\n").flatMap(p => p.trim() ? wrap(p, e.w / CHAR) : [""]);

export function paraSvg(e: ParaEl): string {
  return paraLines(e).map((l, k) => textSvg({ x: e.x, y: e.y + (e.lh ?? 16) * k, text: l, cls: e.cls, anchor: "start" })).join("\n");
}

export function svgNode(s: SvgNode): string {
  const a = s.attrs.map(([k, v]) => ` ${k}="${v}"`).join("");
  if (s.tag === "text") return `<text${a}>${s.html ?? rich(s.text ?? "")}</text>`;
  if (s.children) return `<${s.tag}${a}>${s.children.map(svgNode).join("")}</${s.tag}>`;
  return `<${s.tag}${a}/>`;
}

function stepAttrs(step: string, label: string): string {
  return ` step" data-step="${step}" tabindex="0" role="button" aria-label="Show ${escape(label)} details`;
}

export function nodeSvg(e: NodeEl, ids = false): string {
  const { x, y, w, h, kind } = e;
  const sub = e.sub ?? [];
  const g: string[] = [];
  if (kind === "func") g.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="10" class="sh"/>`);
  else if (kind === "fs") g.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="6" class="sh"/>`);
  else if (kind === "circ") {
    const i = 10;
    g.push(`<polygon points="${n(x + i)},${n(y)} ${n(x + w - i)},${n(y)} ${n(x + w)},${n(y + h)} ${n(x)},${n(y + h)}" class="sh"/>`);
  } else if (kind === "proof") {
    g.push(`<path d="M${n(x)},${n(y)} H${n(x + w)} V${n(y + h - 8)} Q${n(x + w * .75)},${n(y + h - 18)} ${n(x + w / 2)},${n(y + h - 8)} ` +
      `T${n(x)},${n(y + h - 8)} Z" class="sh"/>`);
  } else g.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" class="sh"/>`);
  const cx = x + w / 2;
  if (e.vertical) {
    const cy = y + h / 2;
    g.push(`<text x="${n(cx)}" y="${n(cy)}" dy="4" text-anchor="middle" transform="rotate(-90 ${n(cx)} ${n(cy)})">${rich(e.label)}</text>`);
  } else {
    const cy = y + h / 2 - (kind === "proof" ? 5 : 0);
    const top = cy - sub.length * 7 + 4;
    const bold = ["func", "proof", "pf"].includes(kind) ? ' class="b"' : "";
    g.push(`<text x="${n(cx)}" y="${n(top)}" text-anchor="middle"${bold}>${rich(e.label)}</text>`);
    sub.forEach((s, k) => g.push(`<text x="${n(cx)}" y="${n(top + 15 + k * 13)}" text-anchor="middle" class="sub">${rich(s)}</text>`));
  }
  const extra = (e.extra ?? []).map((c, k) => ids ? { ...c, attrs: [...c.attrs, ["data-xi", String(k)] as [string, string]] } : c);
  const body = g.join("") + extra.map(svgNode).join("");
  const cls = KIND[kind] ?? kind;
  return e.step
    ? `<g class="n k-${cls}${stepAttrs(e.step, e.label)}">${body}</g>`
    : `<g class="n k-${cls}">${body}</g>`;
}

export function pillSvg(e: PillEl): string {
  const st = e.step ? stepAttrs(e.step, e.label) : "";
  return `<g class="n k-func${st}"><rect x="${n(e.x)}" y="${n(e.y)}" width="${n(e.w)}" height="28" rx="14" class="sh"/>` +
    `<text x="${n(e.x + e.w / 2)}" y="${n(e.y + 18)}" text-anchor="middle">${rich(e.label)}</text></g>`;
}

export function edgeSvg(e: EdgeEl, id: string, ids = false): string[] {
  const d = rounded(e.pts);
  const out: string[] = [];
  if (ids) out.push(`<path d="${d}" class="ed-hit"/>`);   // editor: a wide invisible stroke to pick the edge by
  if (e.halo) out.push(`<path d="${d}" class="e-halo"/>`);   // a card-coloured underlay, so a crossing reads as passing over
  out.push(`<path d="${d}" class="e e-${e.kind}" marker-end="url(#${id}-${MARK[e.kind]})"/>`);
  if (e.label) out.push(textSvg({ ...e.label, cls: "lab" }));
  return out;
}

/** The SVG strings one element contributes to its layer. */
export function elementSvg(e: El, id: string, ids = false): string[] {
  switch (e.t) {
    case "text": return [textSvg(e)];
    case "para": return ids ? [paraSvg(e).replace(/\n/g, "")] : paraSvg(e).split("\n");
    case "node": return [nodeSvg(e, ids)];
    case "pill": return [pillSvg(e)];
    case "edge": return edgeSvg(e, id, ids);
    case "svg": return [e.children.map(svgNode).join("")];
  }
}

export interface RenderOpts {
  /** Editor mode: each element wrapped in <g data-eid="i">, for picking. */
  ids?: boolean;
}

export function renderScene(sc: Scene, opts: RenderOpts = {}): string {
  const defs = ["out", "priv", "fs"].map(k =>
    `<marker id="${sc.id}-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" ` +
    `markerHeight="6.5" orient="auto-start-reverse"><path d="M0.5,1.5 L9.5,5 L0.5,8.5 L2.5,5 Z" ` +
    `class="mk-${k}"/></marker>`).join("");
  const lines: string[] = [];
  for (const layer of ["lanes", "edges", "nodes"] as const) {
    sc.elements.forEach((e, i) => {
      if (e.layer !== layer) return;
      const parts = elementSvg(e, sc.id, opts.ids);
      if (opts.ids) lines.push(`<g data-eid="${i}">${parts.join("")}</g>`);
      else lines.push(...parts);
    });
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(sc.width)} ${n(sc.height)}" class="dsvg" ` +
    `role="img" aria-label="${escape(sc.label)}"><defs>${defs}</defs>\n` + lines.join("\n") + "\n</svg>\n";
}

// ---- standalone copies for <img> (gallery pictures): palette baked in -------
const PAL = {
  ink: "#121417", mut: "#5e6670", ln: "#2f3640", ground: "#f5f7f9", frame: "#dde2e8",
  art: "#ffffff", artL: "#2f3640", fn: "#d9f2ea", fnL: "#009e73", cc: "#dcebf6", ccL: "#0072b2",
  pv: "#fbe5d6", pvL: "#d55e00", fs: "#f7e6f0", fsL: "#b85c90", pf: "#fdf0d2", pfL: "#b77f00",
};
const P = PAL;
export const STANDALONE_CSS = `
text{font-family:'Inter Embedded',Inter,'Helvetica Neue',Helvetica,Arial,sans-serif;fill:${P.ink};font-size:13px}
.sub,.lab{font-size:10.5px;fill:${P.mut}} .b{font-weight:600}
.lane{fill:${P.ground};stroke:${P.frame}} .sh{stroke-width:1.4}
.k-art .sh{fill:${P.art};stroke:${P.artL}} .k-priv .sh{fill:${P.pv};stroke:${P.pvL};stroke-dasharray:5 3}
.k-func .sh{fill:${P.fn};stroke:${P.fnL}} .k-circ .sh{fill:${P.cc};stroke:${P.ccL}}
.k-fs .sh{fill:${P.fs};stroke:${P.fsL}} .k-proof .sh{fill:${P.pf};stroke:${P.pfL};stroke-width:1.6}
.e{fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round} .e-out{stroke:${P.ln}} .e-priv{stroke:${P.pvL};stroke-width:1.7}
.e-link{stroke:${P.ln};stroke-dasharray:5 3} .e-abs{stroke:${P.fsL}} .e-sq{stroke:${P.fsL};stroke-dasharray:0.1 3.6;stroke-width:1.9}
.mk-out{fill:${P.ln}} .mk-priv{fill:${P.pvL}} .mk-fs{fill:${P.fsL}}
.c-pv{fill:${P.pv};stroke:${P.pvL};stroke-width:.6} .c-data{fill:${P.art};stroke:${P.artL};stroke-width:.6}
.c-ext{fill:${P.cc};stroke:${P.ccL};stroke-width:.6} .tree{stroke:${P.ln};stroke-width:1.1;fill:none}
.tnode{fill:${P.art};stroke:${P.ln};stroke-width:1.1}
.e-halo{fill:none;stroke:#fff;stroke-width:6}
.grp{fill:none;stroke:${P.mut};stroke-width:1;stroke-dasharray:4 3}
.go,.step.link{display:none} .hit{fill:none;stroke:none}
.step[data-step="fs"]:has(>.hit)>.sh{fill:none;stroke:none}
`;
// gallery thumbnails: a size up, so they stay legible at ~430 px wide
export const THUMB_CSS = STANDALONE_CSS.replace("font-size:13px", "font-size:16px").replace("font-size:10.5px", "font-size:12.5px");

/** The self-contained copy: `fonts` is the @font-face CSS for the Inter subset
 *  the picture uses (see server/fonts.ts). */
export function standalone(svg: string, css: "standalone" | "thumb", fonts: string): string {
  return svg.replace("<defs>", `<style>${fonts}${css === "thumb" ? THUMB_CSS : STANDALONE_CSS}</style><defs>`);
}
