// Render every scene in <docs>/diagrams to the site's SVG files.
import { allScenes, buildScenes } from "../server/docs";

const changed = await buildScenes(allScenes());
console.log(changed.length ? changed.map(f => "wrote " + f).join("\n") : "all outputs up to date");
