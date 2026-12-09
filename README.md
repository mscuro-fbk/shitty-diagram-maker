# Shitty Diagram Maker

It makes diagrams. They are fine, actually.

A visual editor for the protocol diagrams of a Hugo docs site. It
edits the JSON scenes in `docs/diagrams/<card>/<name>.json` and renders them into
the SVGs the site uses. It runs in three ways, with the same features:

**Online, on a folder of your computer** (no install, no token): open the
published page in Chrome or Edge, click *Choose folder…* and pick the site's
`docs` folder (or the repository holding it). Saves go straight into its files;
commit and push with git as usual. The browser remembers the folder and asks
you to confirm it once per visit. Firefox and Safari cannot write to folders.

**Online, on a GitHub repository**: connect the page to the repository with
your own access token, and each Save is a commit there (see below).

**Locally**, on a checkout of the docs repository:

    npm install
    npm start              # http://127.0.0.1:5178, edits the files on disk
    npm run build-svgs     # re-render every diagram's SVGs from the JSON
    npm run verify         # check that the SVGs on disk match the JSON
    npm run check          # type-check

Local mode needs Node 20+. Copy `editor.config.example.json` to `editor.config.json`
and set the docs folder in it (or set `DOCS_DIR=...`). To try GitHub mode locally, open `http://127.0.0.1:5178/?github`.

## GitHub Pages and the GitHub mode

Publishing: push this repository to GitHub, then Settings → Pages → Source:
**GitHub Actions**. `.github/workflows/pages.yml` builds and publishes on every
push to `main`, at `https://<user>.github.io/shitty-diagram-maker/` (the repository's name).

Connecting (once per browser): the page asks for the docs repository
(`owner/name`), the branch to commit to, the docs folder (`docs`) and an access
token. Make a **fine-grained personal access token**
(GitHub → Settings → Developer settings → Fine-grained tokens → Generate):
- Repository access: *Only select repositories* → the docs repository;
- Permissions: *Contents: Read and write* (nothing else);
- an expiry date.

The token stays in that browser (localStorage), is sent only to api.github.com,
and **Sign out** forgets it. Anyone can open the page, but without a token that
can write to your repository they can neither read a private repository nor
save anything. A link like `…/?repo=owner/name&branch=my-branch` prefills
the form (never put the token in a link).

Saving commits the diagram's JSON, its SVGs and its card.json together, with
the message "Edit diagrams: …". If the same diagram was changed on GitHub
since you loaded it, the save is refused (reload to get the latest); if only
other files changed, the commit goes on top. To review edits before they reach
the site, commit to a separate branch and open a pull request from it.

## Using it

- **Pick** a diagram on the left. Click to select, Shift-click to add, drag on
  empty space to select a box of elements. *Lock background* (on by default)
  makes lanes, bands and detail frames ignore clicks; turn it off to edit them.
- **Move** by dragging or with the arrow keys (Shift: 10). Arrow ends that touch
  a moved box follow it; if the other end sits on a box that stays, the arrow
  gets a bend instead of tilting. Dragging snaps to the sides and centres of
  other boxes and to arrow points (magenta guide lines); hold **Alt** to move
  freely, **Shift** to keep to one axis.
- **Resize** boxes with their handles. **Arrows**: drag their points,
  double-click an arrow to add a bend, remove points in the inspector; the
  pink diamond moves an arrow's label.
- **Texts inside a box** (the labels on a T_FS bar): select the box, then drag them.
- **Inspector** (right): every property of the selection, as fields. With
  several selected: align (to the first selected) and distribute. With nothing
  selected: the diagram's size and description, and its card.json entry
  (title, caption), or the card itself on an overview.
- **Alignment** (right, below): near-misses the eye catches but the hand does
  not: box centres 1 to 4 units apart, arrow pairs off their box's centre,
  arrows stopping short of a box, slightly slanted segments, centred labels
  off their box. Hover an issue to highlight it, click a fix to apply it.
- **Save** (Ctrl+S) writes the JSON and that diagram's SVGs (and card.json):
  to disk (Hugo's dev server picks it up), or as one commit on GitHub.
  **Save all** saves every edited diagram (on GitHub: in one commit). Undo/redo: Ctrl+Z / Ctrl+Shift+Z.
  Copy, paste, duplicate: Ctrl+C / V / D. Delete: Del.
- **Gallery preview** shows the self-contained copy the gallery's `<img>` uses;
  **☀/☾** switches the site's light and dark theme.
- **Duplicate as new…** starts a new diagram from the current one; add its card
  entry in the inspector and point a box's *zoom step* at it.

## Layout

    src/render/   scene types and the renderer (shared by the editor and the build)
    src/editor/   the UI: canvas, inspector, alignment checks, geometry
    src/render/fonts.ts      Inter subsets for the gallery copies (HarfBuzz in WebAssembly)
    src/editor/backend.ts    where diagrams live: local files, or the GitHub API
    server/       local mode: file access to the docs folder
    cli/          build and verify
    public/subset-fonts/     the site's Inter as TTF, for subsetting (tools/make_fonts.py)
                             (kept for reference; they are retired in the docs repo)

## License

MIT, see `LICENSE`. Included third-party parts keep their own licenses: the
Inter font in `public/subset-fonts/` (SIL Open Font License 1.1, see
`LICENSE-Inter.txt`) and HarfBuzz's subsetter from the `harfbuzzjs` package
(MIT, see `public/LICENSE-harfbuzzjs.txt`), which the built page bundles.
