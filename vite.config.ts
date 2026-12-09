// Local mode (npm start): this plugin adds the file API the editor needs
// (scenes, card.json, build) on top of Vite, and serves the docs site's diagram
// CSS and fonts, so the canvas looks exactly like the site. The GitHub Pages
// build (npm run build) has no server: the editor talks to the GitHub API.
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";
import {
  allScenes, buildScenes, createScene, deleteScene, docsDir, listScenes, readCard, readScene, writeCard, writeScene,
} from "./server/docs";
import type { Card, Scene } from "./src/render/types";

function body(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let s = "";
    req.on("data", c => (s += c));
    req.on("end", () => ok(s));
    req.on("error", fail);
  });
}

function send(res: ServerResponse, code: number, data: unknown, type = "application/json") {
  res.statusCode = code;
  res.setHeader("Content-Type", type);
  res.end(type === "application/json" ? JSON.stringify(data) : String(data));
}

function api(): Plugin {
  return {
    name: "diagram-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://x");
        const q = (k: string) => url.searchParams.get(k) ?? "";
        try {
          if (url.pathname === "/api/scenes" && req.method === "GET") {
            const scenes = listScenes();
            const cards: Record<string, Card | null> = {};
            for (const s of scenes) if (!(s.card in cards)) cards[s.card] = readCard(s.card);
            return send(res, 200, { docs: docsDir(), scenes, cards });
          }
          if (url.pathname === "/api/scene" && req.method === "GET") return send(res, 200, readScene(q("key")));
          if (url.pathname === "/api/scene" && req.method === "PUT") {
            const sc = JSON.parse(await body(req)) as Scene;
            writeScene(q("key"), sc);
            return send(res, 200, { changed: await buildScenes([sc]) });
          }
          if (url.pathname === "/api/scene" && req.method === "POST") {
            const sc = JSON.parse(await body(req)) as Scene;
            createScene(q("key"), sc);
            return send(res, 200, { changed: await buildScenes([sc]) });
          }
          if (url.pathname === "/api/scene" && req.method === "DELETE") return send(res, 200, { removed: deleteScene(q("key")) });
          if (url.pathname === "/api/card" && req.method === "PUT") {
            writeCard(q("card"), JSON.parse(await body(req)) as Card);
            return send(res, 200, { ok: true });
          }
          if (url.pathname === "/api/build" && req.method === "POST")
            return send(res, 200, { changed: await buildScenes(allScenes()) });
          if (url.pathname === "/site.css") {
            const css = ["assets/css/fonts.css", "assets/css/diagram-card.css"]
              .map(f => fs.readFileSync(path.join(docsDir(), f), "utf8")).join("\n");
            return send(res, 200, css, "text/css");
          }
          if (url.pathname.startsWith("/fonts/")) {
            const f = path.join(docsDir(), "static", path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ""));
            if (!f.startsWith(path.join(docsDir(), "static", "fonts")) || !fs.existsSync(f)) return send(res, 404, "not found", "text/plain");
            res.setHeader("Content-Type", "font/woff2");
            return res.end(fs.readFileSync(f));
          }
        } catch (e) {
          return send(res, 500, { error: String(e instanceof Error ? e.message : e) });
        }
        next();
      });
    },
  };
}

export default defineConfig({
  // GitHub Pages serves the app under /<repository>/ (the workflow sets BASE)
  base: process.env.BASE ?? "/",
  plugins: [preact(), api()],
  server: { port: 5178, host: "127.0.0.1" },
});
