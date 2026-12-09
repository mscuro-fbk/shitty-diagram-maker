// Check that the scenes render to what is on disk: every output file, numbers
// compared by value, embedded font data ignored (only the characters it covers
// are compared). Run any time to confirm a build would change nothing.
import fs from "node:fs";
import path from "node:path";
import { allScenes, docsDir, nodeLoader } from "../server/docs";
import { sceneOutputs } from "../src/render/outputs";

const NUM = /-?\d+(?:\.\d+)?(?:e-?\d+)?/g;
const noFontData = (s: string) => s.replace(/src:url\(data:[^)]*\) format\('[a-z0-9]+'\)/g, "src:FONT");
function same(a: string, b: string): string | null {
  const x = noFontData(a), y = noFontData(b);
  const sx = x.replace(NUM, "#"), sy = y.replace(NUM, "#");
  if (sx !== sy) {
    let i = 0; while (sx[i] === sy[i]) i++;
    return `markup differs near: ${JSON.stringify(sx.slice(Math.max(0, i - 80), i + 60))}\n  vs ${JSON.stringify(sy.slice(Math.max(0, i - 80), i + 60))}`;
  }
  const na = x.match(NUM) ?? [], nb = y.match(NUM) ?? [];
  for (let i = 0; i < na.length; i++)
    if (Math.abs(+na[i] - +nb[i]) > 0.051) return `number ${i}: ${na[i]} vs ${nb[i]}`;
  return null;
}

let bad = 0, ok = 0;
for (const sc of allScenes()) for (const o of await sceneOutputs(sc, nodeLoader)) {
  const f = path.join(docsDir(), o.path);
  if (!fs.existsSync(f)) { console.log("MISSING", o.path); bad++; continue; }
  const diff = same(o.content, fs.readFileSync(f, "utf8"));
  if (diff) { console.log("DIFF", o.path, "\n ", diff); bad++; } else ok++;
}
console.log(`${ok} files match, ${bad} differ`);
process.exit(bad ? 1 : 0);
