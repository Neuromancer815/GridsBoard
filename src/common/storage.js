/* TabsBoard — shared storage & data model
 * Works identically under chrome.* (Chrome MV3) and chrome.* alias (Firefox MV2).
 * The state is persisted in IndexedDB through Dexie (see "Persistence" below):
 * one row per record, only changed rows are written, and there is no 10 MB
 * chrome.storage quota to hit. The app still sees one plain state object via
 * getState() / setState(mutator).
 */

/* Key of the legacy single-blob store. Only read once, to migrate old installs into Dexie. */
const STORAGE_KEY = 'tdb_data';
/* The data shape is version 1 and always will be until there is a reason to
   change it — there is no migration ladder. Anything stored under a different
   version is thrown away and replaced with a fresh install (see init()). */
const SCHEMA_VERSION = 1;

const DEFAULT_COLLECTION_COLORS = (typeof self !== 'undefined' && self.Themes) ? self.Themes.COLLECTION_COLORS : [
  '#6366f1', '#ec4899', '#f59e0b', '#10b981',
  '#06b6d4', '#8b5cf6', '#ef4444', '#84cc16', '#f97316', '#14b8a6', '#a855f7', '#0ea5e9'
];

/* Notification preferences (Settings → Notifications). Three channels:
   - toast*:   the in-app toasts shown in the dashboard
   - browser*: system notifications raised by the background script
   Stored as settings.notifications; always read through notificationSettings()
   so installs / backups that predate these keys still get these defaults. */
const NOTIFICATION_DEFAULTS = {
  toastLevel: 'all',            // all | important (errors, warnings, anything with an action such as Undo) | errors | off
  toastPosition: 'bottom-right', // bottom-right | bottom-left | bottom-center | top-right | top-left | top-center
  toastDuration: 0,             // ms on screen; 0 = automatic (by message length), -1 = stay until dismissed
  toastMax: 4,                  // most toasts visible at once
  toastSize: 'normal',          // small | normal | large
  toastProgress: true,          // countdown bar along the bottom of each toast
  toastIcons: true,             // status icon on each toast
  toastPauseOnHover: true,      // hovering a toast pauses its countdown
  toastGroupDuplicates: true,   // repeat of a visible message shows ×N instead of stacking
  browserEnabled: true,         // system notifications from the background script
  browserSelectionSaved: true,  //   ...when highlighted text is saved from the context menu
  browserTimeout: 0,            // seconds before auto-clear; 0 = browser default, -1 = stay until dismissed (Chrome only)
  browserSilent: false,         // no sound
};
function notificationSettings(settings) {
  return Object.assign({}, NOTIFICATION_DEFAULTS, (settings && settings.notifications) || {});
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

function now() { return Date.now(); }

/* Resolves which board a newly created widget should land on: the
   workspace's current active board, or its first board if that's somehow
   missing. Centralizing this means every widget-creating function just
   takes a workspaceId like before — no call site elsewhere needs to know
   boards exist at all. */
function activeBoardIdFor(d, workspaceId) {
  const ws = d.workspaces[workspaceId];
  if (ws && ws.activeBoardId && d.boards[ws.activeBoardId]) return ws.activeBoardId;
  const fallback = Object.values(d.boards).filter(b => b.workspaceId === workspaceId).sort((a, b) => a.order - b.order)[0];
  return fallback ? fallback.id : null;
}

/* ---------- Board grid layout (8 columns x dynamic rows) ----------

   The board is a grid of cells: 8 columns wide, rows created on demand
   (the dashboard renders at least 4). Each widget carries `cells` — the
   list of [x, y] cell coordinates (0-based) it occupies. Footprints
   are always complete rectangles (custom shapes were removed).
   Legacy span/row/col fields are kept in sync from the cells bounding
   box for anything that still reads them, and widgets saved before
   cells existed are normalised from their old rect on read. */

const BOARD_COLS = 8;

function normalizeCells(w) {
  if (!w) return [];
  if (Array.isArray(w.cells) && w.cells.length) {
    const out = [];
    for (const c of w.cells) {
      const x = Array.isArray(c) ? c[0] : c && c.x;
      const y = Array.isArray(c) ? c[1] : c && c.y;
      if (Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < BOARD_COLS && y >= 0) out.push([x, y]);
    }
    if (out.length) {
      // Custom shapes are retired: anything non-rectangular (legacy
      // L/T/U footprints) is rectified to its bounding box. Overlaps
      // this may create are resolved by repairBoardCells.
      const bb = cellsBBox(out);
      if (out.length !== bb.w * bb.h) {
        const rect = [];
        for (let y = bb.minY; y <= bb.maxY; y++) for (let x = bb.minX; x <= bb.maxX; x++) rect.push([x, y]);
        return rect;
      }
      return out;
    }
  }
  const col = Math.max(1, w.col || 1) - 1;
  const row = Math.max(1, w.row || 1) - 1;
  const span = Math.max(1, w.span || 1), rowSpan = Math.max(1, w.rowSpan || 1);
  const out = [];
  for (let y = row; y < row + rowSpan; y++) for (let x = col; x < col + span && x < BOARD_COLS; x++) out.push([x, y]);
  return out.length ? out : [[0, 0]];
}

function cellsBBox(cells) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of cells) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  return { minX, minY, maxX, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/* Keep the legacy rect fields in step with the cells. */
function syncWidgetRect(w) {
  const cells = normalizeCells(w);
  const bb = cellsBBox(cells);
  w.cells = cells;
  w.col = bb.minX + 1; w.row = bb.minY + 1; w.span = bb.w; w.rowSpan = bb.h;
}

function occupiedCellsOfBoard(d, boardId, ignoreId) {
  const occ = new Set();
  for (const w of Object.values(d.widgets || {})) {
    if (w.boardId !== boardId || w.id === ignoreId) continue;
    for (const [x, y] of normalizeCells(w)) occ.add(x + ',' + y);
  }
  return occ;
}

function cellsAreFree(occ, cells) {
  return cells.every(([x, y]) => x >= 0 && x < BOARD_COLS && y >= 0 && !occ.has(x + ',' + y));
}

/* Validate a proposed footprint: in bounds, integer cells, no overlap
   with other widgets on the board. Returns the (possibly trimmed to its
   largest connected piece) cells, or null when unusable. */
function validateCells(d, boardId, widgetId, cells) {
  if (!Array.isArray(cells) || !cells.length) return null;
  const clean = [];
  const seen = new Set();
  for (const c of cells) {
    const x = Array.isArray(c) ? c[0] : c && c.x;
    const y = Array.isArray(c) ? c[1] : c && c.y;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= BOARD_COLS || y < 0) return null;
    const k = x + ',' + y;
    if (!seen.has(k)) { seen.add(k); clean.push([x, y]); }
  }
  if (!cellsAreFree(occupiedCellsOfBoard(d, boardId, widgetId), clean)) return null;
  const bb = cellsBBox(clean);
  if (clean.length !== bb.w * bb.h) return null; // rectangles only
  return clean;
}

/* First free single cell, scanning top-left to bottom-right. */
function firstEmptyCell(d, boardId) {
  const occ = occupiedCellsOfBoard(d, boardId, null);
  for (let y = 0; ; y++) for (let x = 0; x < BOARD_COLS; x++) {
    if (!occ.has(x + ',' + y)) return { x, y };
  }
}

/* Translate a shape (list of [x,y]) to the first origin scanning
   top-left to bottom-right where the whole shape fits on `boardId`. */
function firstFitWithOcc(occ, relCells) {
  const bb = cellsBBox(relCells);
  const rel = relCells.map(([x, y]) => [x - bb.minX, y - bb.minY]);
  for (let oy = 0; ; oy++) {
    for (let ox = 0; ox + bb.w <= BOARD_COLS; ox++) {
      const placed = rel.map(([x, y]) => [x + ox, y + oy]);
      if (cellsAreFree(occ, placed)) return placed;
    }
  }
}

function placeShapeFirstFit(d, boardId, relCells, ignoreId) {
  return firstFitWithOcc(occupiedCellsOfBoard(d, boardId, ignoreId), relCells);
}

/* One-time repair for boards saved under the old auto-flow layout, whose
   stored row/col can overlap (drag-swap only changed order). Walks each
   board in widget order, keeping shapes that are free and re-seating
   overlaps at the first fitting spot. Shapes are preserved. */
async function repairBoardCells() {
  return setState((d) => {
    let changed = false;
    for (const board of Object.values(d.boards || {})) {
      const occ = new Set();
      const ws = Object.values(d.widgets || {}).filter(w => w.boardId === board.id).sort((a, b) => (a.order || 0) - (b.order || 0));
      for (const w of ws) {
        let cells = normalizeCells(w);
        if (!cellsAreFree(occ, cells)) {
          cells = firstFitWithOcc(occ, cells);
          changed = true;
        }
        for (const [x, y] of cells) occ.add(x + ',' + y);
        const before = JSON.stringify(w.cells || null);
        w.cells = cells;
        syncWidgetRect(w);
        if (JSON.stringify(w.cells) !== before) changed = true;
      }
    }
    return changed;
  });
}

/* Largest empty rectangle on a board (by area; ties prefer higher up,
   then wider). Searches the rows the board currently occupies, plus one
   fresh row below them, so a new widget always has somewhere to go. */
function largestFreeRect(d, boardId) {
  const occ = occupiedCellsOfBoard(d, boardId, null);
  let maxY = -1;
  for (const w of Object.values(d.widgets || {})) {
    if (w.boardId !== boardId) continue;
    for (const [, y] of normalizeCells(w)) if (y > maxY) maxY = y;
  }
  const rowsAvail = Math.max(1, maxY + 1);
  let best = null;
  const consider = (x0, y0, x1, y1) => {
    const area = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (!best || area > best.area ||
        (area === best.area && (y0 < best.y0 || (y0 === best.y0 && (x1 - x0) > (best.x1 - best.x0))))) {
      best = { x0, y0, x1, y1, area };
    }
  };
  for (let y0 = 0; y0 < rowsAvail; y0++) {
    for (let y1 = y0; y1 < rowsAvail; y1++) {
      for (let x0 = 0; x0 < BOARD_COLS; x0++) {
        for (let x1 = x0; x1 < BOARD_COLS; x1++) {
          let ok = true;
          for (let y = y0; y <= y1 && ok; y++) for (let x = x0; x <= x1; x++) if (occ.has(x + ',' + y)) { ok = false; break; }
          if (ok) consider(x0, y0, x1, y1);
        }
      }
    }
  }
  consider(0, rowsAvail, BOARD_COLS - 1, rowsAvail);
  if (!best) return null;
  const cells = [];
  for (let y = best.y0; y <= best.y1; y++) for (let x = best.x0; x <= best.x1; x++) cells.push([x, y]);
  return cells;
}

/* Assign cells to a widget already in `d.widgets[wid]`: keep its current
   footprint when it is valid (e.g. a preset cell from a dblclick), else
   move the same shape to the first fitting spot. Brand-new widgets (no
   explicit cells, 1x1 default) instead fill the biggest free rectangle
   on the board — customising from there is an Edit-mode activity. */
function assignWidgetPosition(d, wid) {
  const w = d.widgets[wid];
  if (!w) return;
  const hasExplicit = Array.isArray(w.cells) && w.cells.length > 0;
  const legacySized = (w.span || 1) > 1 || (w.rowSpan || 1) > 1;
  const valid = validateCells(d, w.boardId, wid, normalizeCells(w));
  if (hasExplicit && valid) { w.cells = valid; syncWidgetRect(w); return; }
  if (hasExplicit || legacySized) {
    const placed = placeShapeFirstFit(d, w.boardId, normalizeCells(w), wid);
    if (placed) { w.cells = placed; syncWidgetRect(w); return; }
  }
  const rect = largestFreeRect(d, w.boardId);
  if (rect) { w.cells = rect; syncWidgetRect(w); return; }
  const spot = firstEmptyCell(d, w.boardId);
  w.cells = [[spot.x, spot.y]];
  syncWidgetRect(w);
}

/* Set a widget's footprint (move/resize/shape). Refuses footprints that
   leave the board or overlap another widget. Returns true on success. */
async function setWidgetCells(id, cells) {
  let ok = false;
  await setState((d) => {
    const w = d.widgets[id];
    if (!w) return;
    const valid = validateCells(d, w.boardId, id, cells);
    if (!valid) return;
    w.cells = valid;
    syncWidgetRect(w);
    ok = true;
  });
  return ok;
}

/* Move a widget to a specific footprint (cells array). Kept name for
   existing callers/tests; validation is the same as setWidgetCells. */
async function moveWidgetTo(id, cells) {
  return setWidgetCells(id, cells);
}


/* ---------- Settings: one set per workspace ----------

   Every workspace owns its own settings (theme, density, board width,
   widget defaults, notifications…), stored on the workspace record itself as
   `workspaces[id].settings`. Switching workspace switches the whole look and
   behavior; a backup carries them because they live inside the workspace rows.

   Three things are deliberately NOT per workspace, because the data they
   govern is shared by all workspaces (kept in `meta.globalSettings`):
     - customThemes        the library of themes you built; which one a workspace
                           *uses* (themeId / lightThemeId / darkThemeId) is per workspace

   Code never reads these raw rows. settingsOf(state[, workspaceId]) returns the
   resolved view — defaults, then the workspace's own values, then the shared
   keys — so a key added in a later version just works on old data. Writes go
   through updateSettings(patch[, workspaceId]), which routes each key to the
   right place. */

const GLOBAL_SETTING_KEYS = ['customThemes'];

/* The themes a fresh workspace uses (themeId 'auto' = follow the OS between these two).
   Keep in step with Themes.DEFAULT_LIGHT_ID / DEFAULT_DARK_ID in themes.js. */
const DEFAULT_LIGHT_THEME_ID = 'iceberg_light';
const DEFAULT_DARK_THEME_ID = 'iceberg_dark';

function defaultGlobalSettings() {
  return {
    customThemes: [],          // user-built themes (Themes builder); any workspace can pick any of them
  };
}

function defaultWorkspaceSettings() {
  return {
    themeId: 'auto',           // preset id, custom theme id, or 'auto' (follows the OS)
    density: 'comfortable',    // spacious | comfortable | compact | dense
    radius: 'default',         // shape scale: sharp | default | rounded
    searchEngine: 'google',    // fallback engine for address-bar + palette web search
    viewMode: 'grid',          // grid | list — bookmark tiles vs rows *inside* a collection widget
    confirmDelete: true,
    faviconSource: 'google',   // google | duckduckgo | none
    animations: true,
    borders: true,              // show 1px outlines around cards, buttons, and inputs
    floatingBars: false,        // lift the top bar off the edges as a separate floating panel, with a gap around it
    popupBlur: true,            // blur the page behind modals, the palette, and settings
    openBookmarksInNewTab: false, // false = open bookmarks in the current tab, true = open in a new tab
    lightThemeId: DEFAULT_LIGHT_THEME_ID, // used when themeId is 'auto' and the OS is in light mode
    darkThemeId: DEFAULT_DARK_THEME_ID,   // used when themeId is 'auto' and the OS is in dark mode
    clockFormat: '24',         // '12' | '24' — default for new Clock widgets
    recentlyClosedLimit: 20,   // legacy setting, kept for backup compatibility
    historyShowTimes: true,    // show a relative visit time on History widget entries
    historyCount: 10,          // how many entries each History widget lists
    topSitesCount: 12,         // how many top sites each Most visited collection syncs
    showPreviews: true,        // global switch for page-preview thumbnails on grid tiles (each bookmark can override it in Edit details)
    notifications: Object.assign({}, NOTIFICATION_DEFAULTS), // see NOTIFICATION_DEFAULTS
    showShortcutsButton: true, // show the keyboard-shortcuts button in the header
    interfaceFontSize: 100,       // interface font size as a % (80–150)
    interfaceFont: '',         // custom interface font family; '' = system default
    dashboard: {
      columns: 4               // board width in columns (3–6); each widget spans 1–N of these
    },
  };
}

function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function cloneJSON(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

/* defaults ⊕ own, merging the nested groups (dashboard, notifications)
   one level deep so a workspace that only stored { dashboard: { columns: 5 } }
   still resolves every other dashboard key. */
function mergeSettingGroups(base, own) {
  const out = cloneJSON(base);
  for (const [k, v] of Object.entries(own || {})) {
    if (v === undefined) continue;
    out[k] = (isPlainObject(v) && isPlainObject(out[k])) ? Object.assign(out[k], cloneJSON(v)) : cloneJSON(v);
  }
  return out;
}

/* The settings of one workspace, fully resolved. Pure: never mutates `d`. */
function resolveSettings(d, workspaceId) {
  const ws = d && d.workspaces && workspaceId ? d.workspaces[workspaceId] : null;
  const out = mergeSettingGroups(defaultWorkspaceSettings(), ws && isPlainObject(ws.settings) ? ws.settings : {});
  const shared = Object.assign(defaultGlobalSettings(), d && d.meta && isPlainObject(d.meta.globalSettings) ? cloneJSON(d.meta.globalSettings) : {});
  for (const k of GLOBAL_SETTING_KEYS) out[k] = shared[k];
  out.notifications = notificationSettings(out);
  return out;
}

/* Resolved settings of `workspaceId` (default: the active workspace) from a
   state returned by getState(). Cached per state object — getState() hands out
   a fresh object after every change, so the cache can never go stale. Treat the
   result as read-only; change settings with updateSettings(). */
const _settingsCache = new WeakMap();
function settingsOf(state, workspaceId) {
  if (!state || typeof state !== 'object') return resolveSettings(null, null);
  const id = workspaceId || (state.meta && state.meta.activeWorkspaceId) || null;
  let per = _settingsCache.get(state);
  if (!per) { per = new Map(); _settingsCache.set(state, per); }
  if (!per.has(id)) per.set(id, resolveSettings(state, id));
  return per.get(id);
}

/* Just the shared (cross-workspace) settings. */
/* TMDB API key: lives on meta (not in globalSettings) so backups never
   carry it — export strips it and import drops it. */
function tmdbKeyOf(state) {
  return state && state.meta && typeof state.meta.tmdbApiKey === 'string' ? state.meta.tmdbApiKey : '';
}
async function setTmdbKey(key) {
  const v = String(key || '').trim().slice(0, 64);
  return setState((d) => { d.meta.tmdbApiKey = v; });
}
function steamKeyOf(state) {
  return state && state.meta && typeof state.meta.steamGridDbKey === 'string' ? state.meta.steamGridDbKey : '';
}
async function setSteamKey(key) {
  const v = String(key || '').trim().slice(0, 128);
  return setState((d) => { d.meta.steamGridDbKey = v; });
}

function globalSettingsOf(state) {
  const s = settingsOf(state);
  const out = {};
  for (const k of GLOBAL_SETTING_KEYS) out[k] = s[k];
  return out;
}

/* A resolved settings object minus the shared keys: exactly what a workspace stores. */
function workspaceOnlySettings(resolved) {
  const out = cloneJSON(resolved) || {};
  for (const k of GLOBAL_SETTING_KEYS) delete out[k];
  return out;
}

/* ---- Validation of settings that arrive from outside (backup files, old installs) ----
   A backup is untrusted input and some values end up in CSS or drive layout
   math, so anything that isn't a known key of the right type and range is
   dropped (it then resolves to its default). Not applied to values the UI
   itself writes. */
const SETTING_ENUMS = {
  density: ['spacious', 'comfortable', 'compact', 'dense'],
  radius: ['sharp', 'default', 'rounded', 'extra', 'none'],
  searchEngine: ['google', 'duckduckgo', 'bing'],
  viewMode: ['grid', 'list'],
  faviconSource: ['google', 'duckduckgo', 'none'],
  clockFormat: ['12', '24']
};
const SETTING_RANGES = {
  recentlyClosedLimit: [0, 500],
  historyCount: [1, 200], topSitesCount: [1, 200], interfaceFontSize: [80, 150]
};
const GROUP_RANGES = { dashboard: { columns: [3, 6] } };
const NOTIFICATION_ENUMS = {
  toastLevel: ['all', 'important', 'errors', 'off'],
  toastPosition: ['bottom-right', 'bottom-left', 'bottom-center', 'top-right', 'top-left', 'top-center'],
  toastSize: ['small', 'normal', 'large']
};
const NOTIFICATION_RANGES = { toastDuration: [-1, 120000], toastMax: [1, 10], browserTimeout: [-1, 3600] };
const THEME_ID_RE = /^[A-Za-z0-9_.-]{1,80}$/;
const THEME_HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CUSTOM_THEME_COLOR_KEYS = ['bg', 'main', 'caret', 'sub', 'subAlt', 'text', 'error', 'errorExtra', 'colorfulError', 'colorfulErrorExtra'];
const MAX_CUSTOM_THEMES_STORED = 20;   // keep in step with Themes.MAX_CUSTOM_THEMES

function cleanLeaf(key, value, def, enums, ranges) {
  if (typeof def === 'boolean') return typeof value === 'boolean' ? { ok: true, value } : { ok: false };
  if (typeof def === 'number') {
    if (typeof value !== 'number' || !isFinite(value)) return { ok: false };
    const r = ranges && ranges[key];
    if (r && (value < r[0] || value > r[1])) return { ok: false };
    return { ok: true, value: Math.round(value) };
  }
  if (typeof def === 'string') {
    if (typeof value !== 'string') return { ok: false };
    if (enums && enums[key]) return enums[key].includes(value) ? { ok: true, value } : { ok: false };
    if (key === 'themeId' || key === 'lightThemeId' || key === 'darkThemeId') return THEME_ID_RE.test(value) ? { ok: true, value } : { ok: false };
    if (key === 'interfaceFont') {
      const f = value.trim();
      return f.length <= 40 && !/["'\\<>{};\n\r]/.test(f) ? { ok: true, value: f } : { ok: false };
    }
    return value.length <= 200 ? { ok: true, value } : { ok: false };
  }
  return { ok: false };
}

/* Returns only the valid, known workspace-level keys of `raw` (never the shared ones). */
function sanitizeWorkspaceSettings(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  const defs = defaultWorkspaceSettings();
  for (const [key, def] of Object.entries(defs)) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (isPlainObject(def)) {
      if (!isPlainObject(value)) continue;
      const enums = key === 'notifications' ? NOTIFICATION_ENUMS : null;
      const ranges = key === 'notifications' ? NOTIFICATION_RANGES : (GROUP_RANGES[key] || null);
      const group = {};
      for (const [sub, subDef] of Object.entries(def)) {
        if (!(sub in value)) continue;
        const r = cleanLeaf(sub, value[sub], subDef, enums, ranges);
        if (r.ok) group[sub] = r.value;
      }
      out[key] = group;
    } else {
      const r = cleanLeaf(key, value, def, SETTING_ENUMS, SETTING_RANGES);
      if (r.ok) out[key] = r.value;
    }
  }
  return out;
}

function sanitizeCustomThemes(list) {
  const out = [];
  const seen = new Set();
  for (const t of Array.isArray(list) ? list : []) {
    if (!isPlainObject(t) || typeof t.id !== 'string' || !/^custom-[A-Za-z0-9_-]{1,60}$/.test(t.id) || seen.has(t.id)) continue;
    const rec = { id: t.id, name: String(t.name == null ? '' : t.name).trim().slice(0, 40) || 'My theme', type: t.type === 'light' ? 'light' : 'dark', custom: true };
    for (const k of CUSTOM_THEME_COLOR_KEYS) if (typeof t[k] === 'string' && THEME_HEX_RE.test(t[k].trim())) rec[k] = t[k].trim();
    seen.add(t.id);
    out.push(rec);
    if (out.length >= MAX_CUSTOM_THEMES_STORED) break;
  }
  return out;
}

function sanitizeGlobalSettings(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  if ('customThemes' in raw) out.customThemes = sanitizeCustomThemes(raw.customThemes);
  return out;
}

/* Brings any state — an old install that stored one flat `meta.settings` for the
   whole app, a legacy blob, an old backup — to the current layout, in place:
   the flat settings are copied to every workspace (so nothing changes visibly
   after the upgrade) and the shared keys move to `meta.globalSettings`.
   Idempotent, and a no-op on state that is already current. Returns true if it
   changed anything. */
function normalizeSettingsLayout(state) {
  if (!state || typeof state !== 'object') return false;
  if (!isPlainObject(state.meta)) state.meta = {};
  let changed = false;
  const legacy = isPlainObject(state.meta.settings) ? state.meta.settings : null;
  if (legacy) {
    const own = sanitizeWorkspaceSettings(legacy);
    for (const ws of Object.values(state.workspaces || {})) {
      if (ws && !isPlainObject(ws.settings)) ws.settings = cloneJSON(own);
    }
    state.meta.globalSettings = Object.assign(defaultGlobalSettings(), sanitizeGlobalSettings(legacy), isPlainObject(state.meta.globalSettings) ? state.meta.globalSettings : {});
    delete state.meta.settings;
    changed = true;
  }
  if (!isPlainObject(state.meta.globalSettings)) { state.meta.globalSettings = defaultGlobalSettings(); changed = true; }
  for (const ws of Object.values(state.workspaces || {})) {
    if (ws && !isPlainObject(ws.settings)) { ws.settings = defaultWorkspaceSettings(); changed = true; }
  }
  return changed;
}

function defaultState() {
  const wsId = uid();
  const boardId = uid();
  const colId = uid();
  const widgetId = uid();
  return {
    version: SCHEMA_VERSION,
    meta: {
      activeWorkspaceId: wsId,
      globalSettings: defaultGlobalSettings()
    },
    workspaces: {
      [wsId]: { id: wsId, name: 'Personal', order: 0, activeBoardId: boardId, createdAt: now(), settings: defaultWorkspaceSettings() }
    },
    boards: {
      [boardId]: { id: boardId, workspaceId: wsId, name: 'Board 1', order: 0, createdAt: now() }
    },
    collections: {
      [colId]: { id: colId, workspaceId: wsId, name: 'Reading List', color: '#6366f1', order: 0, pinned: false, description: '', sortMode: 'manual', viewMode: null, createdAt: now() }
    },
    widgets: {
      [widgetId]: { id: widgetId, workspaceId: wsId, boardId, type: 'collection', collectionId: colId, span: 1, rowSpan: 1, col: 1, row: 1, tintColor: null, order: 0, createdAt: now() }
    },
    bookmarks: {}
  };
}

/* ---------- Persistence: Dexie (IndexedDB) ----------

   The app state keeps the exact same in-memory shape as before — one object
   with `meta`, `workspaces`, `boards`, `collections`, `widgets`, `bookmarks`,
   every function in this file (and every caller in
   the dashboard / background / popup) keeps using getState() and
   setState(mutator) unchanged.

   What changed is how it is stored. Instead of one `tdb_data` blob that was
   re-serialised in full on every edit (and capped by the 10 MB
   chrome.storage quota), each record is its own IndexedDB row, one table per
   collection of records. setState() runs the mutator inside a single
   read-write transaction, diffs the result against what it read, and writes
   only the rows that actually changed. Because the read-modify-write happens
   in one IndexedDB transaction, writes from the dashboard and the background
   worker are serialised by the browser instead of racing each other.

   Tables use out-of-line keys: the key is the record's id in its dictionary,
   exactly like the old object-of-objects layout, so nothing about the data
   model has to be rewritten. */

const DB_NAME = 'tdb_store';
const RECORD_TABLES = ['workspaces', 'boards', 'collections', 'widgets', 'bookmarks'];
const META_TABLE = 'meta';          // rows: '__version', '__rev', plus one row per key of state.meta
const REV_STORAGE_KEY = 'tdb_rev';  // tiny chrome.storage.local value used purely as a cross-context "something changed" signal
const VERSION_ROW = '__version';
const REV_ROW = '__rev';

let _tdbDb = null;
let _tdbReady = null;

function tdbDexie() {
  if (_tdbDb) return _tdbDb;
  const Ctor = (typeof Dexie !== 'undefined') ? Dexie : (typeof self !== 'undefined' ? self.Dexie : null);
  if (!Ctor) throw new Error('Dexie is not loaded — include common/dexie.min.js before storage.js');
  const store = { [META_TABLE]: '' };
  RECORD_TABLES.forEach(t => { store[t] = ''; });   // '' = out-of-line primary key (we supply the id)
  _tdbDb = new Ctor(DB_NAME);
  _tdbDb.version(1).stores(store);
  _tdbDb.version(2).stores(store); // v2: sessions/trash/plugin tables dropped
  return _tdbDb;
}

function tdbTables() {
  const d = tdbDexie();
  return [d[META_TABLE]].concat(RECORD_TABLES.map(t => d[t]));
}

/* The legacy single-blob store, only ever read once to migrate old installs. */
function legacyGet() {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return resolve(null);
    try {
      chrome.storage.local.get(STORAGE_KEY, (res) => resolve(res && res[STORAGE_KEY] ? res[STORAGE_KEY] : null));
    } catch (e) { resolve(null); }
  });
}
function legacyRemove() {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return resolve();
    try { chrome.storage.local.remove(STORAGE_KEY, () => resolve()); } catch (e) { resolve(); }
  });
}

/* Cross-context change signal. IndexedDB has no cross-context change event in
   extensions, so after each committed write we bump a tiny key in
   chrome.storage.local. onChange() listeners (dashboard, background) re-read
   the state when it fires. */
function notifyChanged(rev) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return resolve();
    try { chrome.storage.local.set({ [REV_STORAGE_KEY]: { n: rev, t: Date.now() } }, () => { void (chrome.runtime && chrome.runtime.lastError); resolve(); }); }
    catch (e) { resolve(); }
  });
}
function onChange(cb) {
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.onChanged) return;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[REV_STORAGE_KEY]) cb();
  });
}

async function readTable(table) {
  const [keys, vals] = await Promise.all([table.toCollection().primaryKeys(), table.toArray()]);
  const out = {};
  for (let i = 0; i < keys.length; i++) out[keys[i]] = vals[i];
  return out;
}

/* Reads every table into the in-memory state object. Must be called inside a
   Dexie transaction that includes all tables. */
async function readState() {
  const d = tdbDexie();
  const [metaRows, ...tables] = await Promise.all([readTable(d[META_TABLE])].concat(RECORD_TABLES.map(t => readTable(d[t]))));
  const state = { version: metaRows[VERSION_ROW], meta: {} };
  let rev = 0;
  for (const [k, v] of Object.entries(metaRows)) {
    if (k === VERSION_ROW) continue;
    if (k === REV_ROW) { rev = v || 0; continue; }
    state.meta[k] = v;
  }
  RECORD_TABLES.forEach((t, i) => { state[t] = tables[i]; });
  return { state, rev };
}

/* JSON fingerprints of everything currently stored, used to find which rows a
   mutator actually changed. */
function fingerprint(state) {
  const fp = { meta: new Map(), tables: {} };
  fp.meta.set(VERSION_ROW, JSON.stringify(state.version));
  for (const [k, v] of Object.entries(state.meta || {})) fp.meta.set(k, JSON.stringify(v));
  for (const t of RECORD_TABLES) {
    const m = new Map();
    for (const [k, v] of Object.entries(state[t] || {})) m.set(k, JSON.stringify(v));
    fp.tables[t] = m;
  }
  return fp;
}

/* Diff `state` against `before` and write only what changed. Returns the
   number of rows touched. Inside a Dexie transaction. */
async function writeDiff(state, before) {
  const d = tdbDexie();
  let touched = 0;
  const syncTable = async (table, current, prev) => {
    const putKeys = [], putVals = [], delKeys = [];
    for (const [k, v] of Object.entries(current || {})) {
      if (v === undefined) continue;
      if (prev.get(k) !== JSON.stringify(v)) { putKeys.push(k); putVals.push(v); }
    }
    for (const k of prev.keys()) {
      if (!current || !(k in current) || current[k] === undefined) delKeys.push(k);
    }
    if (putKeys.length) await table.bulkPut(putVals, putKeys);
    if (delKeys.length) await table.bulkDelete(delKeys);
    touched += putKeys.length + delKeys.length;
  };
  // meta table: version + one row per state.meta key
  const metaCurrent = Object.assign({}, state.meta || {}, { [VERSION_ROW]: state.version });
  const metaPrev = new Map(before.meta);
  metaPrev.delete(REV_ROW);
  await syncTable(d[META_TABLE], metaCurrent, metaPrev);
  for (const t of RECORD_TABLES) await syncTable(d[t], state[t], before.tables[t]);
  return touched;
}

/* Writes a complete state into empty tables (fresh install, or legacy migration). */
async function writeFull(state) {
  const d = tdbDexie();
  const metaKeys = [VERSION_ROW, REV_ROW], metaVals = [SCHEMA_VERSION, 0];
  for (const [k, v] of Object.entries(state.meta || {})) { metaKeys.push(k); metaVals.push(v); }
  await d[META_TABLE].bulkPut(metaVals, metaKeys);
  for (const t of RECORD_TABLES) {
    const keys = Object.keys(state[t] || {});
    if (keys.length) await d[t].bulkPut(keys.map(k => state[t][k]), keys);
  }
}

/* Opens the database and, the first time (per context), makes sure it holds a
   valid state: seeds it from the old `tdb_data` blob if one exists (one-time
   migration, verified before the old copy is deleted), otherwise from a fresh
   default state. Safe to call from several contexts at once — the seed runs
   in a transaction that re-checks whether someone else got there first. */
function ensureReady() {
  if (_tdbReady) return _tdbReady;
  _tdbReady = (async () => {
    const d = tdbDexie();
    await d.open();
    if ((await d[META_TABLE].get(VERSION_ROW)) === SCHEMA_VERSION) return;
    const legacy = await legacyGet();
    const migrating = !!(legacy && legacy.version === SCHEMA_VERSION);
    /* No migration ladder for the data *shape* (see SCHEMA_VERSION): a legacy
       blob of an unknown version, or no data at all, means a fresh install.
       Only the storage *engine* moved, and a blob of the current shape is
       carried over intact. */
    const seed = migrating ? legacy : defaultState();
    if (migrating) normalizeSettingsLayout(seed);   // old blob: one flat settings object -> per-workspace
    let seeded = false;
    await d.transaction('rw', tdbTables(), async () => {
      if ((await d[META_TABLE].get(VERSION_ROW)) === SCHEMA_VERSION) return; // another context already seeded
      await Promise.all(tdbTables().map(t => t.clear()));
      await writeFull(seed);
      seeded = true;
    });
    if (seeded && migrating) {
      // Only drop the old blob once every record demonstrably made it across.
      const ok = await d.transaction('r', tdbTables(), async () => {
        const { state } = await readState();
        return RECORD_TABLES.every(t => Object.keys(state[t] || {}).length === Object.keys(seed[t] || {}).length);
      });
      if (ok) await legacyRemove();
    }
  })().then(migrateSettingsLayout);
  _tdbReady.catch(() => { _tdbReady = null; });   // let the next call retry (e.g. a transient open error)
  return _tdbReady;
}

/* One-time, in-place upgrade of an install that predates per-workspace
   settings: the single flat `meta.settings` row is copied into every workspace
   and removed, and the shared keys move to `meta.globalSettings`. Runs in one
   transaction that re-checks first, so two contexts racing at startup can't
   both do it. The cheap probe makes every later start a single row read. */
async function migrateSettingsLayout() {
  const d = tdbDexie();
  const [oldRow, globalRow] = await Promise.all([d[META_TABLE].get('settings'), d[META_TABLE].get('globalSettings')]);
  if (oldRow === undefined && globalRow !== undefined) return;
  let rev = 0;
  await d.transaction('rw', tdbTables(), async () => {
    const read = await readState();
    const before = fingerprint(read.state);
    if (!normalizeSettingsLayout(read.state)) return;
    if (await writeDiff(read.state, before)) {
      rev = read.rev + 1;
      await d[META_TABLE].put(rev, REV_ROW);
    }
  });
  if (rev) await notifyChanged(rev);
}

async function init() {
  return getState();
}

async function getState() {
  await ensureReady();
  const d = tdbDexie();
  const { state } = await d.transaction('r', tdbTables(), () => readState());
  return state;
}

/* Factory reset: wipes every workspace, board, collection, bookmark, and
   widget back to a pristine install. Returns the fresh state. */
async function clearAll() {
  await ensureReady();
  const d = tdbDexie();
  const fresh = defaultState();
  let rev = 0;
  await d.transaction('rw', tdbTables(), async () => {
    const cur = await d[META_TABLE].get(REV_ROW);
    await Promise.all(tdbTables().map(t => t.clear()));
    await writeFull(fresh);
    rev = (cur || 0) + 1;
    await d[META_TABLE].put(rev, REV_ROW);
  });
  await notifyChanged(rev);
  return fresh;
}

/* Runs `mutatorFn(state)` against the current state and persists what it
   changed. The read, the mutation and the write all happen in ONE IndexedDB
   transaction, so concurrent writers (dashboard + background) can't clobber
   each other. The mutator must be synchronous — it runs inside the
   transaction. Returns the mutator's return value, or the state if it
   returned nothing. */
async function setState(mutatorFn) {
  await ensureReady();
  const d = tdbDexie();
  let result, state, rev = 0, touched = 0;
  await d.transaction('rw', tdbTables(), async () => {
    const read = await readState();
    state = read.state;
    const before = fingerprint(state);
    result = mutatorFn(state);
    state.version = SCHEMA_VERSION;   // a "replace" import must not be able to change the stored schema version
    touched = await writeDiff(state, before);
    if (touched) {
      rev = read.rev + 1;
      await d[META_TABLE].put(rev, REV_ROW);
    }
  });
  if (touched) await notifyChanged(rev);
  return result !== undefined ? result : state;
}

/* Storage overview for the Settings → Data panel. */
async function storageStats() {
  await ensureReady();
  const d = tdbDexie();
  const counts = {};
  for (const t of RECORD_TABLES) counts[t] = await d[t].count();
  let usage = null, quota = null, persisted = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage) {
      if (navigator.storage.estimate) { const e = await navigator.storage.estimate(); usage = e.usage; quota = e.quota; }
      if (navigator.storage.persisted) persisted = await navigator.storage.persisted();
    }
  } catch (e) { /* estimate is best-effort */ }
  return { counts, usage, quota, persisted };
}

/* ---------- Workspaces ---------- */

/* `opts.settingsFrom` picks where the new workspace's settings start from:
   a workspace id (copy that workspace's), 'defaults' (factory settings), or
   nothing (copy the active workspace's, so a new workspace looks like the one
   you were just in). From then on the two are independent. */
async function createWorkspace(name, opts) {
  const o = opts || {};
  return setState((d) => {
    const id = uid();
    const order = Object.keys(d.workspaces).length;
    const boardId = uid();
    let settings;
    if (o.settingsFrom === 'defaults') settings = defaultWorkspaceSettings();
    else {
      const from = (o.settingsFrom && d.workspaces[o.settingsFrom]) ? o.settingsFrom : d.meta.activeWorkspaceId;
      settings = workspaceOnlySettings(resolveSettings(d, from));
    }
    d.boards[boardId] = { id: boardId, workspaceId: id, name: 'Board 1', order: 0, createdAt: now() };
    d.workspaces[id] = { id, name: name || 'New Workspace', order, activeBoardId: boardId, createdAt: now(), settings };
    return d.workspaces[id];
  });
}

/* Move a collection (with its bookmarks and widget) into a brand-new
   workspace, then make that workspace active so the user lands on it.
   The collection widget moves onto the new workspace's board. */
async function moveCollectionToNewWorkspace(colId, name) {
  const created = await createWorkspace(name);
  await moveCollectionToWorkspace(colId, created.id);
}

/* Move a collection (with its bookmarks and widget) onto an existing
   workspace's active board, then make that workspace active so the user
   lands on it. */
async function moveCollectionToWorkspace(colId, wsId) {
  return setState((d) => {
    const col = d.collections[colId];
    const ws = d.workspaces[wsId];
    if (!col || !ws) return;
    col.workspaceId = ws.id;
    for (const bm of Object.values(d.bookmarks || {})) {
      if (bm.collectionId === colId) bm.workspaceId = ws.id;
    }
    const widget = Object.values(d.widgets || {}).find(w => w.type === 'collection' && w.collectionId === colId);
    if (widget) {
      widget.workspaceId = ws.id;
      widget.boardId = ws.activeBoardId;
      delete widget.row; delete widget.col;
      assignWidgetPosition(d, widget.id);
    }
    d.meta.activeWorkspaceId = ws.id;
  });
}

async function updateWorkspace(id, patch) {
  return setState((d) => {
    if (d.workspaces[id]) Object.assign(d.workspaces[id], patch);
    return d.workspaces[id];
  });
}

async function deleteWorkspace(id) {
  return setState((d) => {
    delete d.workspaces[id];
    for (const cid of Object.keys(d.collections)) {
      if (d.collections[cid].workspaceId === id) delete d.collections[cid];
    }
    for (const bid of Object.keys(d.bookmarks)) {
      if (d.bookmarks[bid].workspaceId === id) delete d.bookmarks[bid];
    }
    for (const wid of Object.keys(d.widgets)) {
      if (d.widgets[wid].workspaceId === id) delete d.widgets[wid];
    }
    for (const bid of Object.keys(d.boards || {})) {
      if (d.boards[bid].workspaceId === id) delete d.boards[bid];
    }
    if (d.meta.activeWorkspaceId === id) {
      const remaining = Object.values(d.workspaces).sort((a, b) => a.order - b.order);
      d.meta.activeWorkspaceId = remaining.length ? remaining[0].id : null;
    }
  });
}

async function setActiveWorkspace(id) {
  return setState((d) => { d.meta.activeWorkspaceId = id; });
}

/* ---------- Collections ---------- */

async function createCollection(workspaceId, name, color) {
  return setState((d) => {
    const id = uid();
    const siblings = Object.values(d.collections).filter(c => c.workspaceId === workspaceId);
    const order = siblings.length;
    d.collections[id] = {
      id, workspaceId,
      name: name || 'New Collection',
      color: color || DEFAULT_COLLECTION_COLORS[order % DEFAULT_COLLECTION_COLORS.length],
      iconName: null, customIcon: null,
      order, pinned: false, description: '', sortMode: 'manual', viewMode: null, createdAt: now()
    };
    const wid = uid();
    const boardId = activeBoardIdFor(d, workspaceId);
    const widgetOrder = Object.values(d.widgets).filter(w => w.boardId === boardId).length;
    d.widgets[wid] = { id: wid, workspaceId, boardId, type: 'collection', collectionId: id, span: 1, rowSpan: 1, tintColor: null, order: widgetOrder, createdAt: now() };
    assignWidgetPosition(d, wid);
    return d.collections[id];
  });
}

async function updateCollection(id, patch) {
  if (patch && 'customIcon' in patch) patch = Object.assign({}, patch, { customIcon: cleanCustomIcon(patch.customIcon) });
  if (patch && 'iconName' in patch) patch = Object.assign({}, patch, { iconName: (typeof patch.iconName === 'string' && /^[a-zA-Z][a-zA-Z0-9]{0,31}$/.test(patch.iconName)) ? patch.iconName : null });
  return setState((d) => {
    if (d.collections[id]) Object.assign(d.collections[id], patch);
    return d.collections[id];
  });
}

async function toggleCollectionPin(id) {
  return setState((d) => {
    if (d.collections[id]) d.collections[id].pinned = !d.collections[id].pinned;
  });
}

async function duplicateCollection(id) {
  return setState((d) => {
    const src = d.collections[id];
    if (!src) return;
    const newId = uid();
    const siblings = Object.values(d.collections).filter(c => c.workspaceId === src.workspaceId);
    d.collections[newId] = { ...src, id: newId, name: src.name + ' (copy)', order: siblings.length, pinned: false, createdAt: now() };
    const srcBookmarks = Object.values(d.bookmarks).filter(b => b.collectionId === id);
    srcBookmarks.forEach((b, i) => {
      const bid = uid();
      d.bookmarks[bid] = { ...b, id: bid, collectionId: newId, order: i, createdAt: now() };
    });
    const srcWidget = Object.values(d.widgets).find(w => w.type === 'collection' && w.collectionId === id);
    const wid = uid();
    const boardId = (srcWidget && srcWidget.boardId) || activeBoardIdFor(d, src.workspaceId);
    const widgetOrder = Object.values(d.widgets).filter(w => w.boardId === boardId).length;
    d.widgets[wid] = { id: wid, workspaceId: src.workspaceId, boardId, type: 'collection', collectionId: newId, span: srcWidget ? srcWidget.span : 1, rowSpan: srcWidget ? (srcWidget.rowSpan || 1) : 1, tintColor: srcWidget ? (srcWidget.tintColor || null) : null, order: widgetOrder, createdAt: now() };
    assignWidgetPosition(d, wid);
    return d.collections[newId];
  });
}

async function reorderCollections(orderedIds) {
  return setState((d) => {
    orderedIds.forEach((id, i) => { if (d.collections[id]) d.collections[id].order = i; });
  });
}

async function setCollectionSortMode(id, mode) {
  return setState((d) => {
    const col = d.collections[id];
    if (!col) return;
    col.sortMode = mode;
    const bms = Object.values(d.bookmarks).filter(b => b.collectionId === id);
    if (mode === 'alpha') bms.sort((a, b) => a.title.localeCompare(b.title));
    else if (mode === 'newest') bms.sort((a, b) => b.createdAt - a.createdAt);
    else if (mode === 'oldest') bms.sort((a, b) => a.createdAt - b.createdAt);
    if (mode !== 'manual') bms.forEach((b, i) => { b.order = i; });
  });
}

async function setCollectionViewMode(id, mode) {
  return setState((d) => {
    if (d.collections[id]) d.collections[id].viewMode = mode; // null | 'grid' | 'list'
  });
}

async function deleteCollection(id) {
  return setState((d) => {
    if (!d.collections[id]) return;
    for (const b of Object.values(d.bookmarks).filter(b => b.collectionId === id)) delete d.bookmarks[b.id];
    delete d.collections[id];
    const widget = Object.values(d.widgets).find(w => w.type === 'collection' && w.collectionId === id);
    if (widget) delete d.widgets[widget.id];
  });
}

/* ---------- Bookmarks ---------- */

/* Only keep favicon URLs an extension page can actually load; chrome://,
   about:, other extensions' URLs and dead blob: URLs just render broken. */
function cleanFavicon(f) {
  return (typeof f === 'string' && (/^https?:\/\//i.test(f) || /^data:image\//i.test(f))) ? f : '';
}

/* Per-bookmark custom SVG icon (raw markup). Rendered only as an <img>
   data: URI, so scripts inside it can never execute; still reject them
   (and event handlers / javascript: URLs) here as defence in depth. */
function cleanCustomIcon(s) {
  if (typeof s !== 'string') return null;
  const v = s.trim();
  if (!v) return null;
  if (v.length > 131072) return null;
  if (!/<svg[\s>]/i.test(v.slice(0, 1000)) || !/<\/svg>\s*$/i.test(v)) return null;
  if (/<script[\s>]|\son\w+\s*=|javascript:/i.test(v)) return null;
  return v;
}

async function createBookmark(collectionId, workspaceId, { title, url, favicon, tags, notes, customIcon }) {
  favicon = cleanFavicon(favicon);
  return setState((d) => {
    const id = uid();
    const siblings = Object.values(d.bookmarks).filter(b => b.collectionId === collectionId);
    d.bookmarks[id] = {
      id, collectionId, workspaceId,
      title: title || url, url,
      favicon: favicon || '',
      customIcon: cleanCustomIcon(customIcon),
      tags: tags || [],
      notes: notes || '',
      pinned: false,
      tintColor: null,
      order: siblings.length,
      createdAt: now()
    };
    return d.bookmarks[id];
  });
}

async function updateBookmark(id, patch) {
  if (patch && 'favicon' in patch) patch = Object.assign({}, patch, { favicon: cleanFavicon(patch.favicon) });
  if (patch && 'customIcon' in patch) patch = Object.assign({}, patch, { customIcon: cleanCustomIcon(patch.customIcon) });
  return setState((d) => {
    if (d.bookmarks[id]) Object.assign(d.bookmarks[id], patch);
    return d.bookmarks[id];
  });
}

/* Free-form canvas: store {id: {cx, cy, cw, ch, cz}} rectangles for many widgets in ONE write. */

/* Apply many bookmark patches ({id: patch}) in ONE write, so refetching 40
   bookmarks triggers a single re-render instead of 40. */
async function updateBookmarks(patches) {
  return setState((d) => {
    for (const [id, patch] of Object.entries(patches || {})) {
      if (!d.bookmarks[id]) continue;
      const p = Object.assign({}, patch);
      if ('favicon' in p) p.favicon = cleanFavicon(p.favicon);
      if ('customIcon' in p) p.customIcon = cleanCustomIcon(p.customIcon);
      Object.assign(d.bookmarks[id], p);
    }
  });
}

async function toggleBookmarkPin(id) {
  return setState((d) => {
    if (d.bookmarks[id]) d.bookmarks[id].pinned = !d.bookmarks[id].pinned;
  });
}

async function duplicateBookmark(id) {
  return setState((d) => {
    const src = d.bookmarks[id];
    if (!src) return;
    const nid = uid();
    const siblings = Object.values(d.bookmarks).filter(b => b.collectionId === src.collectionId);
    d.bookmarks[nid] = { ...src, id: nid, order: siblings.length, pinned: false, createdAt: now() };
    return d.bookmarks[nid];
  });
}

async function moveBookmarks(ids, targetCollectionId, targetIndex) {
  return setState((d) => {
    if (targetIndex === undefined || targetIndex === null) {
      const maxOrder = Math.max(-1, ...Object.values(d.bookmarks).filter(b => b.collectionId === targetCollectionId && !ids.includes(b.id)).map(b => b.order));
      ids.forEach((id, i) => {
        if (d.bookmarks[id]) {
          d.bookmarks[id].collectionId = targetCollectionId;
          d.bookmarks[id].order = maxOrder + 1 + i;
        }
      });
      return;
    }
    const siblings = Object.values(d.bookmarks).filter(b => b.collectionId === targetCollectionId && !ids.includes(b.id)).sort((a, b) => a.order - b.order);
    const toInsert = ids.map(id => d.bookmarks[id]).filter(Boolean);
    const insertAt = Math.min(targetIndex, siblings.length);
    const result = siblings.slice(0, insertAt).concat(toInsert).concat(siblings.slice(insertAt));
    result.forEach((bm, i) => { bm.collectionId = targetCollectionId; bm.order = i; });
  });
}

async function reorderBookmarks(collectionId, orderedIds) {
  return setState((d) => {
    orderedIds.forEach((id, i) => { if (d.bookmarks[id]) d.bookmarks[id].order = i; });
  });
}

async function deleteBookmarks(ids) {
  return setState((d) => {
    for (const id of ids) delete d.bookmarks[id];
  });
}

/* ---------- Widgets (dashboard board) ---------- */
const WIDGET_TYPES = ['collection', 'notes', 'todo', 'clock', 'topSites', 'downloads', 'history'];

function widgetDefaults(type, settings) {
  const s = settings || {};
  const base = { tintColor: null }; // per-widget background tint override; null = default surface color
  if (type === 'notes') return { ...base, text: '' };
  if (type === 'todo') return { ...base, items: [] };
  if (type === 'clock') return { ...base, format: s.clockFormat || '24', timezone: '' };
  if (type === 'topSites') return { ...base, count: 8 };
  if (type === 'downloads') return { ...base, count: 8 };
  if (type === 'history') return { ...base, count: 10, days: 1 };
  return base;
}

async function createWidget(workspaceId, type, extra) {
  return setState((d) => {
    const id = uid();
    const boardId = activeBoardIdFor(d, workspaceId);
    const order = Object.values(d.widgets).filter(w => w.boardId === boardId).length;
    d.widgets[id] = { id, workspaceId, boardId, type, span: 1, rowSpan: 1, order, createdAt: now(), ...widgetDefaults(type, resolveSettings(d, workspaceId)), ...(extra || {}) };
    assignWidgetPosition(d, id);
    return d.widgets[id];
  });
}

async function updateWidget(id, patch) {
  return setState((d) => {
    if (d.widgets[id]) Object.assign(d.widgets[id], patch);
    return d.widgets[id];
  });
}

async function deleteWidget(id) {
  return setState((d) => { delete d.widgets[id]; });
}

async function reorderWidgets(orderedIds) {
  return setState((d) => {
    orderedIds.forEach((id, i) => { if (d.widgets[id]) d.widgets[id].order = i; });
  });
}

/* ---------- Boards (named layouts within a workspace) ---------- */

async function createBoard(workspaceId, name) {
  return setState((d) => {
    const id = uid();
    const siblings = Object.values(d.boards).filter(b => b.workspaceId === workspaceId);
    d.boards[id] = { id, workspaceId, name: name || `Board ${siblings.length + 1}`, order: siblings.length, createdAt: now() };
    if (d.workspaces[workspaceId]) d.workspaces[workspaceId].activeBoardId = id;
    return d.boards[id];
  });
}

async function renameBoard(id, name) {
  return setState((d) => { if (d.boards[id]) d.boards[id].name = name || d.boards[id].name; });
}

async function deleteBoard(id) {
  return setState((d) => {
    const board = d.boards[id];
    if (!board) return { ok: false, reason: 'not-found' };
    const siblings = Object.values(d.boards).filter(b => b.workspaceId === board.workspaceId && b.id !== id);
    if (!siblings.length) return { ok: false, reason: 'last-board' };
    // Never destroy widgets (and the collections/bookmarks behind them) —
    // fold them into the next board instead of deleting them along with
    // the board they happened to be sitting on.
    const target = siblings.sort((a, b) => a.order - b.order)[0];
    const widgetsHere = Object.values(d.widgets).filter(w => w.boardId === id);
    let targetOrder = Object.values(d.widgets).filter(w => w.boardId === target.id).length;
    // Fold each widget's shape into the first fitting spot on the target board.
    widgetsHere.forEach(w => {
      const shape = normalizeCells(w);
      w.boardId = target.id; w.order = targetOrder++;
      const placed = placeShapeFirstFit(d, target.id, shape, w.id);
      if (placed) { w.cells = placed; syncWidgetRect(w); }
    });
    delete d.boards[id];
    if (d.workspaces[board.workspaceId] && d.workspaces[board.workspaceId].activeBoardId === id) {
      d.workspaces[board.workspaceId].activeBoardId = target.id;
    }
    return { ok: true, movedTo: target.name, movedCount: widgetsHere.length };
  });
}

/* Move a widget (and so the collection it shows) to another board of the same workspace. It joins
   the end of the target board; canvas positions are dropped so it gets packed into free space. */
async function moveWidgetToBoard(widgetId, boardId) {
  return setState((d) => {
    const w = d.widgets[widgetId], target = d.boards[boardId], from = w && d.boards[w.boardId];
    if (!w || !target) return { ok: false, reason: 'not-found' };
    if (w.boardId === boardId) return { ok: false, reason: 'same-board' };
    if (from && from.workspaceId !== target.workspaceId) return { ok: false, reason: 'other-workspace' };
    w.order = Object.values(d.widgets).filter(x => x.boardId === boardId).length;
    const shape = normalizeCells(w);
    w.boardId = boardId;
    const placed = placeShapeFirstFit(d, boardId, shape, w.id);
    if (placed) { w.cells = placed; syncWidgetRect(w); }
    return { ok: true, boardName: target.name };
  });
}

async function setActiveBoard(workspaceId, boardId) {
  return setState((d) => { if (d.workspaces[workspaceId]) d.workspaces[workspaceId].activeBoardId = boardId; });
}

/* ---------- Settings ---------- */

/* Applies `patch` to the settings of one workspace (default: the active one).
   Each key is routed to where it lives: the shared keys (GLOBAL_SETTING_KEYS) go
   to meta.globalSettings, everything else to the workspace's own settings.
   Nested groups (dashboard, notifications) are shallow-merged so a
   patch like { dashboard: { columns: 5 } } keeps its sibling keys. */
async function updateSettings(patch, workspaceId) {
  return setState((d) => {
    const ws = d.workspaces[workspaceId || d.meta.activeWorkspaceId];
    if (!isPlainObject(d.meta.globalSettings)) d.meta.globalSettings = defaultGlobalSettings();
    const defs = defaultWorkspaceSettings();
    for (const [key, value] of Object.entries(patch || {})) {
      if (GLOBAL_SETTING_KEYS.includes(key)) { d.meta.globalSettings[key] = value; continue; }
      if (!ws) continue;
      if (!isPlainObject(ws.settings)) ws.settings = workspaceOnlySettings(resolveSettings(d, ws.id));
      const cur = ws.settings[key];
      if (isPlainObject(value) && (isPlainObject(cur) || isPlainObject(defs[key]))) {
        ws.settings[key] = Object.assign({}, isPlainObject(defs[key]) ? defs[key] : {}, isPlainObject(cur) ? cur : {}, value);
      } else {
        ws.settings[key] = value;
      }
    }
  });
}

/* Copies one workspace's settings onto another (the shared keys are untouched —
   they are not per workspace). */
async function copyWorkspaceSettings(fromId, toId) {
  return setState((d) => {
    if (!d.workspaces[fromId] || !d.workspaces[toId] || fromId === toId) return false;
    d.workspaces[toId].settings = workspaceOnlySettings(resolveSettings(d, fromId));
    return true;
  });
}

/* Sets a workspace's settings to exactly `settings` (as returned by
   settingsOf(); the shared keys in it are ignored). Used to undo a copy/reset. */
async function replaceWorkspaceSettings(workspaceId, settings) {
  return setState((d) => {
    const ws = d.workspaces[workspaceId];
    if (!ws) return false;
    ws.settings = workspaceOnlySettings(settings);
    return true;
  });
}

/* Puts a workspace's settings back to the factory defaults. */
async function resetWorkspaceSettings(workspaceId) {
  return setState((d) => {
    const ws = d.workspaces[workspaceId || d.meta.activeWorkspaceId];
    if (!ws) return false;
    ws.settings = defaultWorkspaceSettings();
    return true;
  });
}

/* Deletes a custom theme from the shared library and, in the same write, moves
   every workspace that was using it back to a preset. Returns the names of the
   workspaces that had to be changed. */
async function deleteCustomTheme(themeId) {
  return setState((d) => {
    const g = d.meta.globalSettings;
    if (!isPlainObject(g) || !Array.isArray(g.customThemes)) return [];
    g.customThemes = g.customThemes.filter(t => t && t.id !== themeId);
    const touched = [];
    for (const ws of Object.values(d.workspaces)) {
      if (!ws || !isPlainObject(ws.settings)) continue;
      const st = ws.settings;
      let hit = false;
      if (st.themeId === themeId) { st.themeId = (typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches) ? DEFAULT_DARK_THEME_ID : DEFAULT_LIGHT_THEME_ID; hit = true; }
      if (st.lightThemeId === themeId) { st.lightThemeId = DEFAULT_LIGHT_THEME_ID; hit = true; }
      if (st.darkThemeId === themeId) { st.darkThemeId = DEFAULT_DARK_THEME_ID; hit = true; }
      if (hit) touched.push(ws.name);
    }
    return touched;
  });
}

/* ---------- Import / Export ----------

   A backup is the stored state itself: every table, `meta` (active workspace,
   shared settings) and — because they live on the workspace
   records — each workspace's own settings, all in the one file. Files from
   before per-workspace settings (one flat `meta.settings`) still import: those
   settings are applied to each workspace in the file. */

async function exportJSON() {
  const d = await getState();
  let appVersion;
  try { appVersion = chrome.runtime.getManifest().version; } catch (e) { /* not in an extension page (tests) */ }
  const out = Object.assign({ backup: { app: 'TabsBoard', format: 2, exportedAt: new Date().toISOString(), appVersion } }, d);
  // Write every workspace's settings out in full, so a restore doesn't depend on
  // the defaults of whatever version happens to import it.
  out.workspaces = {};
  for (const [id, ws] of Object.entries(d.workspaces)) {
    out.workspaces[id] = Object.assign({}, ws, { settings: workspaceOnlySettings(resolveSettings(d, id)) });
  }
  out.meta = Object.assign({}, d.meta, { globalSettings: globalSettingsOf(d) });
  delete out.meta.tmdbApiKey; // never export API keys
  delete out.meta.steamGridDbKey;
  return JSON.stringify(out, null, 2);
}

function backupError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/* Parses and validates a backup file's text. Returns the parsed object with
   its settings normalised to the current layout: each workspace's `settings`
   is sanitised (or null when the file carries none for it), `meta.globalSettings`
   is sanitised. Throws an Error with a `.code` ('not-json' | 'not-backup'). */
function parseBackup(jsonString) {
  let incoming;
  try { incoming = JSON.parse(jsonString); }
  catch (e) { throw backupError('not-json', 'That file is not valid JSON.'); }
  const isTable = (v) => isPlainObject(v);
  if (!isPlainObject(incoming) || !isTable(incoming.workspaces) || !Object.values(incoming.workspaces).some(isPlainObject)) {
    throw backupError('not-backup', "That file doesn't look like a GridsBoard backup.");
  }
  const meta = isPlainObject(incoming.meta) ? incoming.meta : {};
  const legacyFlat = isPlainObject(meta.settings) ? meta.settings : null;   // pre-per-workspace backups
  const legacyOwn = legacyFlat ? sanitizeWorkspaceSettings(legacyFlat) : null;
  const workspaces = {};
  for (const [id, ws] of Object.entries(isTable(incoming.workspaces) ? incoming.workspaces : {})) {
    if (!isPlainObject(ws)) continue;
    const copy = Object.assign({}, ws);
    copy.settings = isPlainObject(ws.settings) ? sanitizeWorkspaceSettings(ws.settings) : (legacyOwn ? cloneJSON(legacyOwn) : null);
    workspaces[id] = copy;
  }
  const globals = Object.assign({}, legacyFlat ? sanitizeGlobalSettings(legacyFlat) : {}, sanitizeGlobalSettings(meta.globalSettings));
  const normMeta = Object.assign({}, meta, { globalSettings: globals });
  delete normMeta.tmdbApiKey; // keys are never restored from backups
  delete normMeta.steamGridDbKey;
  delete normMeta.settings;
  return Object.assign({}, incoming, { workspaces, meta: normMeta });
}

/* What a backup file contains, for the import dialog. Never writes anything.
   Throws like parseBackup. */
function inspectBackup(jsonString) {
  const b = parseBackup(jsonString);
  const count = (t) => (isPlainObject(b[t]) ? Object.keys(b[t]).length : 0);
  const wsList = Object.values(b.workspaces).sort((x, y) => (x.order || 0) - (y.order || 0));
  return {
    workspaces: wsList.length,
    workspaceNames: wsList.map(w => String(w.name || 'Workspace')),
    collections: count('collections'),
    bookmarks: count('bookmarks'),
    widgets: count('widgets'),
    hasSettings: wsList.some(w => w.settings),
    settingsWorkspaces: wsList.filter(w => w.settings).length,
    customThemes: (b.meta.globalSettings.customThemes || []).length,
    exportedAt: (isPlainObject(b.backup) && typeof b.backup.exportedAt === 'string') ? b.backup.exportedAt : null
  };
}

/* mode 'merge'   adds the file's workspaces next to yours (new ids; nothing existing is touched)
   mode 'replace' makes the file the whole truth
   opts.settings  (default true) carry the file's settings across. When false, or when the
                  file has none, imported workspaces start from your active workspace's
                  current settings instead. */
async function importJSON(jsonString, mode = 'merge', opts) {
  const useFileSettings = !opts || opts.settings !== false;
  const incoming = parseBackup(jsonString);
  return setState((d) => {
    // Fallback look for workspaces that arrive without (or without wanting) settings.
    const fallbackSettings = () => workspaceOnlySettings(resolveSettings(d, d.meta.activeWorkspaceId));
    const settingsFor = (ws) => (useFileSettings && ws.settings) ? cloneJSON(ws.settings) : fallbackSettings();
    if (!isPlainObject(d.meta.globalSettings)) d.meta.globalSettings = defaultGlobalSettings();

    if (mode === 'replace') {
      const keptShared = useFileSettings ? null : cloneJSON(globalSettingsOf(d));
      const keptLook = useFileSettings ? null : fallbackSettings();
      for (const t of RECORD_TABLES) d[t] = isPlainObject(incoming[t]) ? incoming[t] : {};
      for (const ws of Object.values(d.workspaces)) {
        ws.settings = (useFileSettings && ws.settings) ? ws.settings : (keptLook ? cloneJSON(keptLook) : defaultWorkspaceSettings());
      }
      const inMeta = incoming.meta || {};
      d.meta = {
        activeWorkspaceId: d.workspaces[inMeta.activeWorkspaceId] ? inMeta.activeWorkspaceId : ((Object.values(d.workspaces).sort((a, b) => (a.order || 0) - (b.order || 0))[0] || {}).id || null),
        globalSettings: Object.assign(defaultGlobalSettings(), useFileSettings ? inMeta.globalSettings : keptShared)
      };
      return { mode: 'replace', workspaces: Object.keys(d.workspaces).length, settingsImported: useFileSettings && Object.values(incoming.workspaces).some(w => w.settings) };
    }

    // merge mode: add incoming workspaces/boards/collections/bookmarks
    // with fresh ids to avoid collisions, but keep structure intact.
    const idMap = {};
    const summary = { mode: 'merge', workspaces: 0, settingsImported: false, themesAdded: 0, themesSkipped: 0 };

    // Custom themes are a shared library: add the ones you don't have. A theme
    // whose id is taken by a *different* theme gets a new id, and the settings
    // of the incoming workspaces are pointed at it.
    const themeRemap = {};
    if (useFileSettings) {
      const lib = d.meta.globalSettings.customThemes = Array.isArray(d.meta.globalSettings.customThemes) ? d.meta.globalSettings.customThemes : [];
      for (const t of incoming.meta.globalSettings.customThemes || []) {
        const same = lib.find(x => x.id === t.id);
        if (same && JSON.stringify(same) === JSON.stringify(t)) continue;
        if (lib.length >= MAX_CUSTOM_THEMES_STORED) { summary.themesSkipped++; continue; }
        let id = t.id;
        if (same) { id = 'custom-' + uid(); themeRemap[t.id] = id; }
        lib.push(Object.assign({}, t, { id }));
        summary.themesAdded++;
      }
    }
    const libIds = new Set((d.meta.globalSettings.customThemes || []).map(t => t.id));
    const fixThemeRefs = (st) => {
      for (const k of ['themeId', 'lightThemeId', 'darkThemeId']) {
        if (typeof st[k] !== 'string') continue;
        if (themeRemap[st[k]]) st[k] = themeRemap[st[k]];
        else if (st[k].indexOf('custom-') === 0 && !libIds.has(st[k])) delete st[k];   // theme not in the file's library: fall back to default
      }
      return st;
    };

    // Workspaces (board ids are remapped below, so keep activeBoardId valid).
    const incomingWorkspaces = Object.values(incoming.workspaces || {}).sort((x, y) => (x.order || 0) - (y.order || 0));
    for (const ws of incomingWorkspaces) {
      const nid = uid();
      idMap[ws.id] = nid;
      const activeBoardId = idMap[ws.activeBoardId] || ws.activeBoardId;
      const settings = fixThemeRefs(settingsFor(ws));
      if (useFileSettings && ws.settings) summary.settingsImported = true;
      d.workspaces[nid] = { ...ws, id: nid, name: ws.name, activeBoardId, order: Object.keys(d.workspaces).length, settings };
      summary.workspaces++;
    }
    // Boards — each workspace needs its board(s) for widgets to render on.
    for (const b of Object.values(incoming.boards || {})) {
      const nid = uid();
      idMap[b.id] = nid;
      d.boards[nid] = { ...b, id: nid, workspaceId: idMap[b.workspaceId] || b.workspaceId };
    }
    for (const ws of incomingWorkspaces) {
      // activeBoardId was copied before its board had a new id; fix it up now.
      const w = d.workspaces[idMap[ws.id]];
      if (w && idMap[ws.activeBoardId]) w.activeBoardId = idMap[ws.activeBoardId];
    }
    for (const col of Object.values(incoming.collections || {})) {
      const nid = uid();
      idMap[col.id] = nid;
      d.collections[nid] = { ...col, id: nid, workspaceId: idMap[col.workspaceId] || col.workspaceId };
    }
    for (const bm of Object.values(incoming.bookmarks || {})) {
      const nid = uid();
      d.bookmarks[nid] = {
        ...bm, id: nid,
        collectionId: idMap[bm.collectionId] || bm.collectionId,
        workspaceId: idMap[bm.workspaceId] || bm.workspaceId
      };
    }
    // Widgets — remap, and keep each widget on the cell it had when it fits (the
    // imported workspace brings its own board width, so layouts and gaps come
    // back as saved); anything that doesn't fit is packed into the first free cell.
    for (const w of Object.values(incoming.widgets || {})) {
      const nid = uid();
      idMap['w:' + w.id] = nid;
      const place = Object.assign({}, w, {
        id: nid,
        workspaceId: idMap[w.workspaceId] || w.workspaceId,
        boardId: idMap[w.boardId] || w.boardId,
        collectionId: w.collectionId != null ? (idMap[w.collectionId] || w.collectionId) : w.collectionId
      });
      const importedCells = validateCells(d, place.boardId, null, normalizeCells(place));
      d.widgets[nid] = place;
      if (importedCells) { place.cells = importedCells; syncWidgetRect(place); }
      else assignWidgetPosition(d, nid);
    }
    // Any collection that has no widget (e.g. older imports without widgets)
    // gets a brand-new collection widget so it shows up on its workspace's
    // first board.
    const collectionsSeen = new Set(
      Object.values(d.widgets || {})
        .filter(x => x.type === 'collection' && x.collectionId)
        .map(x => x.collectionId)
    );
    const incomingColIds = Object.values(incoming.collections || {}).map(c => c.id).map(id => idMap[id] || id);
    for (const cid of incomingColIds) {
      if (!collectionsSeen.has(cid) && d.collections[cid]) {
        const col = d.collections[cid];
        const board = Object.values(d.boards || {})
          .filter(b => b.workspaceId === col.workspaceId)
          .sort((a, b) => a.order - b.order)[0];
        if (!board) continue;
        const nid = uid();
        d.widgets[nid] = {
          id: nid, workspaceId: col.workspaceId, boardId: board.id,
          type: 'collection', collectionId: cid,
          span: 1, rowSpan: 1, tintColor: null, order: 0, createdAt: now()
        };
        assignWidgetPosition(d, nid);
      }
    }
    return summary;
  });
}

/* Imports browser bookmarks in bulk: one atomic storage write (so context
   menus don't rebuild per bookmark). `items` is a flat list of
   { collection, title, url } where `collection` names group bookmarks —
   each distinct name becomes a collection (plus a collection widget, like
   createCollection does) and its bookmarks go underneath it. */
async function addBrowserCollection(wsId, name, bookmarks, syncSource) {
  /* Snapshots live browser data (top sites / history) into a real collection:
     one atomic write creates the collection, its bookmarks, and the
     collection widget that shows it. When `syncSource` is given ('topSites'
     or 'history') the background sync keeps the collection mirrored against
     the browser's current data. */
  return setState((d) => {
    const colId = uid();
    const existing = Object.values(d.collections).filter(c => c.workspaceId === wsId);
    d.collections[colId] = {
      id: colId, workspaceId: wsId,
      name: name || 'Collection',
      color: DEFAULT_COLLECTION_COLORS[existing.length % DEFAULT_COLLECTION_COLORS.length],
      order: existing.length, pinned: false, description: '', sortMode: 'manual', viewMode: null, createdAt: now(),
      ...(syncSource ? { syncSource } : {})
    };
    const boardId = activeBoardIdFor(d, wsId);
    let order = 0;
    (bookmarks || []).slice(0, 200).forEach((b) => {
      if (!b || !b.url) return;
      const id = uid();
      d.bookmarks[id] = {
        id, collectionId: colId, workspaceId: wsId,
        title: b.title || b.url, url: b.url,
        favicon: b.favicon || '', tags: [], notes: '', pinned: false, tintColor: null,
        order: order++, createdAt: now(),
        ...((b.visitTime || b.lastVisitTime) ? { visitTime: b.visitTime || b.lastVisitTime } : {})
      };
    });
    const widgetOrder = Object.values(d.widgets).filter(w => w.boardId === boardId).length;
    const wid = uid();
    d.widgets[wid] = { id: wid, workspaceId: wsId, boardId, type: 'collection', collectionId: colId, span: 1, rowSpan: 1, tintColor: null, order: widgetOrder, createdAt: now() };
    assignWidgetPosition(d, wid);
    return { collectionId: colId, widgetId: wid, name: name || 'Collection', count: order };
  });
}

/* Keeps a browser-synced collection mirrored against the current browser
   data: adds entries that appeared, updates titles/favicons/times, and
   removes entries that left the visible window. Returns what changed so the
   caller can decide whether context menus need rebuilding. */
async function syncBrowserCollection(colId, items, syncSource, max) {
  /* Mirrors the collection against the browser in one pass, but does a no-op
     (no storage write) when nothing actually changed. That matters because the
     background syncs on every tab close; a write would fire storage.onChanged
     in every open dashboard and force a full re-render even when the URL set
     is identical. The plan is computed against a read first, then applied in
     a single atomic write only if entries were added/removed/updated. */
  const state = await getState();
  const col = state.collections[colId];
  if (!col || (col.syncSource && col.syncSource !== syncSource)) return { added: 0, removed: 0, updated: 0, changed: false };
  const list = (items || []).slice(0, max);
  const byUrl = new Map();
  list.forEach(it => byUrl.set(it.url, it));
  const existing = Object.values(state.bookmarks).filter(b => b.collectionId === colId);
  const alive = new Set();
  const removedIds = [];
  const updatedBms = [];
  existing.forEach((b) => {
    const src = byUrl.get(b.url);
    if (!src) { removedIds.push(b.id); return; }
    alive.add(b.url);
    if ((src.title && b.title !== src.title) || (src.favicon && b.favicon !== src.favicon) || (src.visitTime && b.visitTime !== src.visitTime)) updatedBms.push(b);
  });
  const addedItems = [];
  list.forEach((it) => {
    if (alive.has(it.url)) return;
    addedItems.push(it);
    alive.add(it.url);
  });
  if (!addedItems.length && !removedIds.length && !updatedBms.length) return { added: 0, removed: 0, updated: 0, changed: false };

  return setState((d) => {
    let added = 0, removed = 0, updated = 0;
    removedIds.forEach((id) => { if (d.bookmarks[id]) { delete d.bookmarks[id]; removed++; } });
    updatedBms.forEach((b) => {
      const db = d.bookmarks[b.id];
      const src = byUrl.get(b.url);
      if (!db || !src) return;
      if (src.title && db.title !== src.title) { db.title = src.title; updated++; }
      if (src.favicon && db.favicon !== src.favicon) { db.favicon = src.favicon; updated++; }
      if (src.visitTime && db.visitTime !== src.visitTime) { db.visitTime = src.visitTime; updated++; }
    });
    addedItems.forEach((it) => {
      if (Object.values(d.bookmarks).some(x => x.collectionId === colId && x.url === it.url)) return;
      const id = uid();
      const siblings = Object.values(d.bookmarks).filter(x => x.collectionId === colId);
      d.bookmarks[id] = {
        id, collectionId: colId, workspaceId: col.workspaceId,
        title: it.title || it.url, url: it.url,
        favicon: it.favicon || '', tags: [], notes: '', pinned: false, tintColor: null,
        order: siblings.length, createdAt: now(),
        ...(it.visitTime ? { visitTime: it.visitTime } : {})
      };
      added++;
    });
    return { added, removed, updated, changed: true };
  });
}

async function importBrowserBookmarks(items, wsIdOverride) {
  return setState((d) => {
    const wsId = wsIdOverride || d.meta.activeWorkspaceId;
    const MAX_BOOKMARKS = 250;
    const MAX_COLLECTIONS = 6;
    const created = { collections: 0, bookmarks: 0, skippedBookmarks: 0 };
    const colIds = {};
    (items || []).forEach(it => {
      if (!it || !it.url) return;
      if (created.bookmarks >= MAX_BOOKMARKS) { created.skippedBookmarks++; return; }
      let colId = colIds[it.collection];
      if (!colId) {
        if (created.collections >= MAX_COLLECTIONS) return;
        colId = uid();
        const existing = Object.values(d.collections).filter(c => c.workspaceId === wsId);
        d.collections[colId] = {
          id: colId, workspaceId: wsId,
          name: it.collection || 'Imported bookmarks',
          color: DEFAULT_COLLECTION_COLORS[existing.length % DEFAULT_COLLECTION_COLORS.length],
          order: existing.length, pinned: false, description: '', sortMode: 'manual', viewMode: null, createdAt: now()
        };
        const boardId = activeBoardIdFor(d, wsId);
        const widgetOrder = Object.values(d.widgets).filter(w => w.boardId === boardId).length;
        const wid = uid();
        d.widgets[wid] = { id: wid, workspaceId: wsId, boardId, type: 'collection', collectionId: colId, span: 1, rowSpan: 1, tintColor: null, order: widgetOrder, createdAt: now() };
        assignWidgetPosition(d, wid);
        colIds[it.collection] = colId;
        created.collections++;
      }
      const id = uid();
      const siblings = Object.values(d.bookmarks).filter(b => b.collectionId === colId);
      d.bookmarks[id] = {
        id, collectionId: colId, workspaceId: wsId,
        title: it.title || it.url, url: it.url,
        favicon: '', tags: [], notes: '', pinned: false, tintColor: null,
        order: siblings.length, createdAt: now()
      };
      created.bookmarks++;
    });
    return created;
  });
}

function bookmarksHTMLExport(collections, bookmarksByCollection) {
  let html = '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n';
  for (const col of collections) {
    html += `  <DT><H3>${escapeHtml(col.name)}</H3>\n  <DL><p>\n`;
    for (const bm of (bookmarksByCollection[col.id] || [])) {
      html += `    <DT><A HREF="${escapeHtml(bm.url)}">${escapeHtml(bm.title)}</A>\n`;
    }
    html += '  </DL><p>\n';
  }
  html += '</DL><p>\n';
  return html;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const TabsDB = {
  uid, DEFAULT_COLLECTION_COLORS, NOTIFICATION_DEFAULTS, notificationSettings,
  init, getState, setState, clearAll, onChange, storageStats,
  createWorkspace, updateWorkspace, deleteWorkspace, setActiveWorkspace, moveCollectionToNewWorkspace, moveCollectionToWorkspace,
  createCollection, updateCollection, reorderCollections, deleteCollection,
  toggleCollectionPin, duplicateCollection, setCollectionSortMode, setCollectionViewMode,
  createBookmark, updateBookmark, updateBookmarks, moveBookmarks, reorderBookmarks, deleteBookmarks, toggleBookmarkPin, duplicateBookmark,
  updateSettings, settingsOf, globalSettingsOf, copyWorkspaceSettings, resetWorkspaceSettings, replaceWorkspaceSettings, deleteCustomTheme,
  defaultWorkspaceSettings, GLOBAL_SETTING_KEYS, DEFAULT_LIGHT_THEME_ID, DEFAULT_DARK_THEME_ID,
  WIDGET_TYPES, createWidget, updateWidget, deleteWidget, reorderWidgets, setWidgetCells, normalizeCells, validateCells, repairBoardCells, BOARD_COLS,
  createBoard, renameBoard, moveWidgetToBoard, deleteBoard, setActiveBoard,
  moveWidgetTo,
  occupiedCellsOfBoard, firstEmptyCell, assignWidgetPosition,
  exportJSON, importJSON, inspectBackup, bookmarksHTMLExport,
  importBrowserBookmarks, tmdbKeyOf, setTmdbKey, steamKeyOf, setSteamKey,
  addBrowserCollection, syncBrowserCollection
};

if (typeof module !== 'undefined') module.exports = TabsDB;
