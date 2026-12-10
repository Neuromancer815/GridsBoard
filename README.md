> [!WARNING]
> Disclaimer: This project was "vibe coded" primarily for personal use that I decided to open-source, It is provided as-is, without any warranties.
>
> **USE AT YOUR OWN RISK**

<div align="center">

# 🗂️ GridsBoard

**A new tab page for people with too many tabs.**

Bookmarks in color-coded collections · a board of widgets you arrange yourself ·
workspaces.

**v2.0.0** · Firefox (MV2)

</div>

GridsBoard is a fork of [TabsBoard by MAHcodes](https://github.com/MAHcodes/TabsBoard),
maintained at [Neuromancer815/GridsBoard](https://github.com/Neuromancer815/GridsBoard).
The original MIT license and copyright notice are preserved.

---

## ✨ What it does

- 🗂️ **Collections** — group bookmarks into cards you can tint, pin, duplicate
  and merge. Each collection shows tiles or rows, has its own fixed bookmark
  grid (columns × rows, or Auto), and an **Icons only** mode where the site
  icons fill their slots. Drop open tabs or bookmarks straight in, drag to
  reorder, and bulk-select for open/copy/move.
- 🧩 **Widget board** — an 8-column cell grid; rows grow to fit what's placed,
  and the dashboard itself never scrolls. Hit **Edit** in the top bar to move
  widgets by their title bar and resize from any edge or corner (handles sit on
  the card border), use Size presets for common rectangles, or double-click an
  empty cell to place a new collection exactly there. Outside Edit mode,
  nothing moves — and a new collection fills the biggest free rectangle.
- 🎨 **Your colours, your icons** — every collection header has its own icon:
  pick from 41 Lucide presets or upload/paste your own SVG, which is
  automatically recoloured to the collection's accent (the brightest, most
  vibrant version of its tint — or white when it has no tint; the accent also
  colours the collection name). Individual bookmarks can carry a custom SVG
  icon too (Edit details), and refetching page info never resets either kind.
- 🎞️ **Posters & game artwork** — with your own API keys, match movies/TV to
  TMDB posters and games to SteamGridDB grid artwork: pick the exact image per
  bookmark (⋯ menu) or match a whole collection at once. Keys live only in
  this browser profile (Settings → Behavior) and are stripped from every
  export and backup.
- 📥 **Import into a collection** — from the collection's ⋯ menu: your Firefox
  pins, a selective picker over your browser bookmarks (individual bookmarks
  and folders), or just drop open tabs onto the card.
- 🗃️ **Workspaces & boards** — separate setups per work/personal (with their
  own settings), several boards inside each, switched from the top-bar
  dropdowns or with `W` / `B`.
- 🌍 **Browser-data widgets** — Most visited and History as collections that
  stay synced with the browser in the background, and a Downloads widget that
  updates live.
- ⌨️ **Address bar** — type `tb` then anything to search your bookmarks
  without leaving the URL bar.
- 🖱️ **Right-click menu** — add the page, a link, or a selection to GridsBoard.
- 🎨 **187 themes** — every Monkeytype palette, plus a builder for your own.
- 💾 **Yours, locally** — everything lives in browser storage. No account, no
  server, no analytics.

Deliberately focused: Firefox-only, rectangles-only board, no session saving
(Firefox's own restore handles that), no plugins or command palette.

## 🧩 Widgets

`Collection` `Notes` `To-Do` `Clock` `Most visited` `Downloads` `History`

## 🎨 Themes

187 presets, ported straight from [Monkeytype](https://github.com/monkeytypegame/monkeytype)'s
theme set, plus a builder for your own. The builder edits the eight colors this
app actually paints from — background, panels, text, muted text, accent, caret,
and the two error colors — and repaints the page live as you drag the pickers or
type hex values. A contrast readout tells you when the text won't survive the
background. Saved themes live beside the presets, so they show up in the grid,
in the Auto light/dark slots, and they ride along
with your JSON export.

## ⌨️ Shortcuts

| Key | Action |
| --- | --- |
| `?` | Show this list |
| `C` | New collection |
| `V` | Toggle grid / list view |
| `B` / `⇧B` | Next / previous board |
| `W` / `⇧W` | Next / previous workspace |
| `S` | Settings |
| `Esc` | Close dialogs / clear selection |

Two more live in Firefox's own shortcut settings:

| Command | Default |
| --- | --- |
| Open GridsBoard | `Alt+⇧D` |
| Quick-add current tab | `Ctrl/⌘+⇧A` |

## 📦 Install

### 🦊 Firefox

GridsBoard is Firefox-only. Build it yourself (see below) and load it directly. The upstream
TabsBoard listing on AMO installs the original extension, not this fork.

1. `about:debugging#/runtime/this-firefox`
2. **Load Temporary Add-on…** → pick `dist/firefox/manifest.json`

Temporary installs disappear when you close Firefox, and Firefox won't serve an
unsigned `.xpi` as a permanent install. If you want your own build to stick
around, push it through [addons.mozilla.org](https://addons.mozilla.org) as an
unlisted add-on, or sign it yourself with
[web-ext](https://extensionworkshop.com/documentation/develop/getting-started-with-web-ext/):

```bash
web-ext sign --api-key "$AMO_KEY" --api-secret "$AMO_SECRET" \
  --source-dir dist/firefox
```

## 🛠️ Build it yourself

`src/` is the source of truth. `dist/` and the packed `.xpi` are generated and
gitignored, so build before installing. You need Node 22+.

```bash
npm install            # once: dev tooling only, nothing here ships in the extension

node scripts/build.js firefox    # Firefox (MV2) -> dist/firefox
node scripts/build.js            # same
```

Each build also checks that every file the manifest and the pages point at is
present, and leaves tests and tooling out of the package. With
[`just`](https://just.systems) installed, `just firefox`,
`just build` and `just pack-firefox` (a versioned `.xpi`) do the same.

## 🧪 Development

```bash
npm run check      # version sync + ESLint + cross-file lint + unit tests (what CI runs first)
npm test           # unit tests only (node:test; storage, search, themes, migrations)
npm run lint       # ESLint, plus scripts/lint-bundle.js (see below)
npm run lint:ext   # build and lint the Firefox target with Mozilla's web-ext
npm run test:e2e   # browser tests; needs Playwright (below)
npm run sync       # fix version drift
```

Browser tests drive the real new-tab page in Chromium:

```bash
pip install -r tests/e2e/requirements.txt && playwright install chromium
python3 tests/e2e/run_all.py              # all of them
python3 tests/e2e/run_all.py floating     # just the ones whose file name matches
```

A few things worth knowing:

- **The newtab scripts share one global scope** (they are plain `<script>`s, loaded in
  the order listed in `newtab/index.html`), so linting file by file can't tell a typo from a
  function defined elsewhere. `scripts/lint-bundle.js` concatenates them in load order and
  lints the result, which finds undefined names, unused top-level code and duplicate
  declarations, with the real file and line.
- **Versions.** The Firefox manifest (`src/manifest.json`) is the single source of truth.
  Bump it there, then run `npm run sync` to update `package.json` and the version above.
  CI fails if they drift.
- **`innerHTML` is ratcheted.** `npm run lint:ext` counts web-ext's "unsafe assignment to
  innerHTML" warnings against `scripts/lint-ext.baseline.json`. The number may go down, not
  up: build new markup with `escapeHtml` or `textContent`.

## 🗂️ Layout

```
src/
  manifest.json           Firefox MV2 manifest (also the version source of truth)
  background/             background page
  common/                 storage, themes, icons, favicons, thumbnails, search, color utils (Dexie vendored)
  newtab/                 the dashboard UI
  popup/                  toolbar popup
tests/                    unit tests (node:test) and tests/e2e (Playwright)
scripts/                  build, version sync, lint tooling
dist/                     generated builds
```

Data is versioned with a single `SCHEMA_VERSION` (currently `1`). There is no
migration ladder: if the stored data doesn't match, GridsBoard starts fresh
rather than trying to repair it.

## 🙏 Acknowledgements

- **[Monkeytype](https://github.com/monkeytypegame/monkeytype)** — the whole
  color palette. Every theme here is Monkeytype's hex values, copied verbatim,
  nothing recolored. Monkeytype is GPL-3.0; hex color codes aren't copyrightable
  expression, but the credit is theirs and it's here. 🐵
- **[Lucide](https://lucide.dev)** — the built-in icon set, including the
  collection-icon presets (sourced from lucide.dev's `lucide-static` set).
  ISC. ✨
- **[TMDB](https://www.themoviedb.org)** and **[SteamGridDB](https://www.steamgriddb.com)**
  — poster and game-artwork APIs, used only with your own keys.

GridsBoard is based on **[TabsBoard](https://github.com/MAHcodes/TabsBoard)** by
MAHcodes. The acknowledgements above are preserved from the upstream project.

## ⚖️ License

MIT — see [LICENSE](LICENSE). Fork it, ship it, sell it, whatever.

## 🐛 Found a bug?

Open an issue. Include your browser, your OS, and what you did just before it
broke. Screenshots are lovely.
