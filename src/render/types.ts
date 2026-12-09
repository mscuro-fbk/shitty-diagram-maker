// A diagram scene: what docs/diagrams/<card>/<name>.json holds. The element
// types mirror the drawing calls of the old Python generators (longfellow.D):
// node(), edge(), text(), the "pill" sub-steps of row(), and raw SVG fragments.

export type Layer = "lanes" | "edges" | "nodes";
export type NodeKind = "func" | "art" | "priv" | "circ" | "fs" | "proof" | "pf";
export type EdgeKind = "out" | "priv" | "abs" | "sq" | "link";
export type Anchor = "start" | "middle" | "end";
export type Pt = [number, number];

export interface TextEl {
  t: "text"; layer: Layer;
  x: number; y: number; text: string; cls: string; anchor: Anchor;
}
/** A paragraph: one text, wrapped into lines `lh` apart within `w` units
 *  (an average character is 5.3 units, as the old generators assumed). A
 *  newline in the text starts a new line. */
export interface ParaEl {
  t: "para"; layer: Layer;
  x: number; y: number; w: number; text: string; cls: string; lh?: number;
}
export interface NodeEl {
  t: "node"; layer: Layer;
  x: number; y: number; w: number; h: number; kind: NodeKind; label: string;
  sub?: string[]; step?: string; vertical?: boolean; extra?: SvgNode[];
}
export interface EdgeEl {
  t: "edge"; layer: Layer; kind: EdgeKind; pts: Pt[]; halo?: boolean;
  label?: { text: string; x: number; y: number; anchor: Anchor };
}
export interface PillEl {          // a sub-step inside a zoomed detail: a green pill, plain type
  t: "pill"; layer: Layer; x: number; y: number; w: number; label: string; step?: string | null;
}
export interface SvgEl {           // raw SVG: lanes, groups, bands, frames, trees
  t: "svg"; layer: Layer; children: SvgNode[];
}
export interface SvgNode {
  tag: string; attrs: [string, string][];
  children?: SvgNode[];
  text?: string;                   // <text> content, in source markup (rich())
  html?: string;                   // <text> content that is not rich() output, verbatim
}
export type El = TextEl | ParaEl | NodeEl | EdgeEl | PillEl | SvgEl;

export interface StaticOut { file: string; css: "standalone" | "thumb" }
export interface Scene {
  id: string; width: number; height: number; label: string;
  outputs: { asset?: string; static?: StaticOut[] };
  elements: El[];
}

export interface CardStep { id: string; title: string; caption: string }
export interface Card {
  eyebrow: string; title: string; summary: string; source: string;
  views: { id: string; label: string }[]; legend?: string[]; steps: CardStep[];
}
