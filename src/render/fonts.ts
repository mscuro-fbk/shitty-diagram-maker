// Inter subsets for the standalone (gallery) SVGs: an <img> SVG cannot load the
// page's web fonts, so each picture carries the site's Inter (latin, latin-ext,
// greek, symbols), subset to the characters it uses and embedded as base64 WOFF.
// Runs in the browser and in Node: HarfBuzz's subsetter in WebAssembly, zlib via
// CompressionStream. `load` fetches a file from public/ (fonts, the wasm).

export type Loader = (file: string) => Promise<ArrayBuffer>;

interface Hb {
  memory: WebAssembly.Memory;
  malloc(n: number): number; free(p: number): void;
  hb_blob_create(p: number, n: number, mode: number, u: number, d: number): number;
  hb_blob_destroy(b: number): void; hb_blob_get_data(b: number, n: number): number; hb_blob_get_length(b: number): number;
  hb_face_create(b: number, i: number): number; hb_face_destroy(f: number): void; hb_face_reference_blob(f: number): number;
  hb_subset_input_create_or_fail(): number; hb_subset_input_destroy(i: number): void;
  hb_subset_input_unicode_set(i: number): number; hb_subset_input_set(i: number, which: number): number;
  hb_set_add(s: number, c: number): void; hb_set_clear(s: number): void; hb_set_invert(s: number): void;
  hb_subset_or_fail(face: number, input: number): number;
}

interface Fonts { hb: Hb; order: string[]; cmaps: Map<string, Set<number>>; ttf: Map<string, Uint8Array> }
let ready: Promise<Fonts> | null = null;

export function initFonts(load: Loader): Promise<Fonts> {
  ready ??= (async () => {
    const wasm = await load("harfbuzz-subset.wasm");
    const { instance } = await WebAssembly.instantiate(wasm, {});
    const meta = JSON.parse(new TextDecoder().decode(await load("subset-fonts/cmaps.json"))) as { order: string[]; cmaps: Record<string, number[]> };
    const ttf = new Map<string, Uint8Array>();
    for (const n of meta.order) ttf.set(n, new Uint8Array(await load(`subset-fonts/${n}.ttf`)));
    return {
      hb: instance.exports as unknown as Hb, order: meta.order, ttf,
      cmaps: new Map(Object.entries(meta.cmaps).map(([k, v]) => [k, new Set(v)])),
    };
  })();
  ready.catch(() => { ready = null; });     // a failed load is retried next time
  return ready;
}

const HB_SUBSET_SETS_LAYOUT_FEATURE_TAG = 6;

function subset(hb: Hb, font: Uint8Array, cps: number[]): Uint8Array {
  const p = hb.malloc(font.byteLength);
  new Uint8Array(hb.memory.buffer).set(font, p);
  const blob = hb.hb_blob_create(p, font.byteLength, 2 /* writable */, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);
  const input = hb.hb_subset_input_create_or_fail();
  const uni = hb.hb_subset_input_unicode_set(input);
  for (const c of cps) hb.hb_set_add(uni, c);
  const feats = hb.hb_subset_input_set(input, HB_SUBSET_SETS_LAYOUT_FEATURE_TAG);   // keep every layout feature
  hb.hb_set_clear(feats); hb.hb_set_invert(feats);
  const out = hb.hb_subset_or_fail(face, input);
  hb.hb_subset_input_destroy(input);
  if (!out) { hb.hb_face_destroy(face); hb.free(p); throw new Error("font subsetting failed"); }
  const res = hb.hb_face_reference_blob(out);
  const data = hb.hb_blob_get_data(res, 0), len = hb.hb_blob_get_length(res);
  const bytes = new Uint8Array(hb.memory.buffer, data, len).slice();
  hb.hb_blob_destroy(res); hb.hb_face_destroy(out); hb.hb_face_destroy(face); hb.free(p);
  return bytes;
}

async function zlib(data: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** TTF -> WOFF 1.0 (each table zlib-compressed when that is smaller). */
async function woff(ttf: Uint8Array): Promise<Uint8Array> {
  const v = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const num = v.getUint16(4);
  const tables: { tag: number; sum: number; data: Uint8Array; comp: Uint8Array }[] = [];
  for (let i = 0; i < num; i++) {
    const o = 12 + 16 * i;
    const off = v.getUint32(o + 8), len = v.getUint32(o + 12);
    const data = ttf.subarray(off, off + len);
    const z = await zlib(data);
    tables.push({ tag: v.getUint32(o), sum: v.getUint32(o + 4), data, comp: z.length < data.length ? z : data });
  }
  const pad = (n: number) => (n + 3) & ~3;
  let size = 44 + 20 * num;
  const offs = tables.map(t => { const o = size; size += pad(t.comp.length); return o; });
  const out = new Uint8Array(size), w = new DataView(out.buffer);
  w.setUint32(0, 0x774f4646); w.setUint32(4, v.getUint32(0)); w.setUint32(8, size); w.setUint16(12, num);
  w.setUint32(16, 12 + 16 * num + tables.reduce((s, t) => s + pad(t.data.length), 0));
  w.setUint16(20, 1);                                            // version 1.0
  tables.forEach((t, i) => {
    const o = 44 + 20 * i;
    w.setUint32(o, t.tag); w.setUint32(o + 4, offs[i]); w.setUint32(o + 8, t.comp.length);
    w.setUint32(o + 12, t.data.length); w.setUint32(o + 16, t.sum);
    out.set(t.comp, offs[i]);
  });
  return out;
}

function base64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unescapeHtml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m);
}

/** @font-face CSS ('Inter Embedded') covering the characters an SVG draws. */
export async function embeddedFonts(svg: string, load: Loader): Promise<string> {
  const f = await initFonts(load);
  const text = unescapeHtml(svg.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, ""));
  const left = new Set<number>([0x20]);
  for (const ch of text) if (!/\s/.test(ch) || "   ".includes(ch)) left.add(ch.codePointAt(0)!);
  const out: string[] = [];
  for (const n of f.order) {
    const cmap = f.cmaps.get(n)!;
    const cps = [...left].filter(c => cmap.has(c)).sort((a, b) => a - b);
    if (!cps.length) continue;
    cps.forEach(c => left.delete(c));
    const data = base64(await woff(subset(f.hb, f.ttf.get(n)!, cps)));
    const rng = cps.map(c => "U+" + c.toString(16).toUpperCase().padStart(4, "0")).join(",");
    out.push(`@font-face{font-family:'Inter Embedded';font-weight:100 900;src:url(data:font/woff;base64,${data}) format('woff');unicode-range:${rng}}`);
  }
  return out.join("");
}
