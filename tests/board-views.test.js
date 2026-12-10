/* Boards are grid-only; moving/deleting boards preserves widgets.
 * Run: node tests/board-views.test.js (needs dexie + fake-indexeddb) */
try { require('fake-indexeddb/auto'); global.Dexie = require('dexie'); }
catch (e) { console.error('Install dev deps first: npm i -D dexie fake-indexeddb'); process.exit(2); }
const assert = require('assert');
const store = {}; const listeners = [];
global.chrome = { runtime: {}, storage: {
  local: {
    get(k, cb) { cb(k in store ? { [k]: JSON.parse(JSON.stringify(store[k])) } : {}); },
    set(o, cb) { const ch = {}; for (const [k, v] of Object.entries(o)) { ch[k] = { oldValue: store[k], newValue: v }; store[k] = JSON.parse(JSON.stringify(v)); } listeners.forEach(l => l(ch, 'local')); cb && cb(); },
    remove(k, cb) { delete store[k]; cb && cb(); }
  },
  onChanged: { addListener(l) { listeners.push(l); } }
}};
const DB = require('../src/common/storage.js');

(async () => {
  let s = await DB.getState();
  const ws = s.meta.activeWorkspaceId;
  let st = DB.settingsOf(s);
  assert.strictEqual(st.boardMode, undefined, 'board view setting removed; boards are grid');
  const migrated = DB.sanitizeWorkspaceSettings ? DB.sanitizeWorkspaceSettings({ layout: 'explorer', boardMode: 'split' }) : null;
  if (migrated) assert.strictEqual(migrated.boardMode, undefined);

  // deleting a board folds its widgets into the next board
  const b1 = Object.values(s.boards)[0];
  const b2 = await DB.createBoard(ws, 'Second');
  await DB.createWidget(ws, 'notes');
  s = await DB.getState();
  await DB.setActiveBoard(ws, b1.id);
  const cw2 = await DB.createWidget(ws, 'todo');
  await DB.deleteBoard(b1.id);
  s = await DB.getState();
  assert.strictEqual(s.widgets[cw2.id].boardId, b2.id, 'moved widgets land on surviving board');

  // moving a widget to another board of the same workspace
  const mv = await DB.createWidget(ws, 'notes');
  s = await DB.getState();
  const from = s.widgets[mv.id].boardId;
  const other = Object.values(s.boards).find(b => b.id !== from && b.workspaceId === ws);
  if (other) {
    const before = Object.values(s.widgets).filter(x => x.boardId === other.id).length;
    const res = await DB.moveWidgetToBoard(mv.id, other.id);
    assert.ok(res.ok && res.boardName === other.name);
    s = await DB.getState();
    assert.strictEqual(s.widgets[mv.id].boardId, other.id);
    assert.strictEqual(s.widgets[mv.id].order, before, 'joins the end of the target board');
    assert.strictEqual((await DB.moveWidgetToBoard(mv.id, other.id)).ok, false, 'same board is a no-op');
  }
  assert.strictEqual((await DB.moveWidgetToBoard(mv.id, 'nope')).ok, false);

  // bookmarks no longer carry an activity log
  const colId = Object.values(s.collections)[0].id;
  const bm = await DB.createBookmark(colId, ws, { title: 'A', url: 'https://a.test' });
  await DB.updateBookmark(bm.id, { notes: 'hello' });
  s = await DB.getState();
  assert.ok(!('history' in s.bookmarks[bm.id]) && !('updatedAt' in s.bookmarks[bm.id]));

  // removed widget types are unknown to the type list
  assert.ok(!DB.WIDGET_TYPES.includes('search') && !DB.WIDGET_TYPES.includes('rss') && !DB.WIDGET_TYPES.includes('cpu'));
  assert.ok(DB.WIDGET_TYPES.includes('notes') && DB.WIDGET_TYPES.includes('clock'));

  // footprints are rectangles only: L-shapes are refused on write and
  // rectified to their bounding box when read from legacy data
  const rw = await DB.createWidget(ws, 'notes');
  assert.strictEqual(await DB.setWidgetCells(rw.id, [[6, 5], [6, 6], [7, 6]]), false, 'L footprint refused');
  assert.strictEqual(await DB.setWidgetCells(rw.id, [[6, 5], [7, 5], [6, 6], [7, 6]]), true, 'rectangle accepted');
  await DB.updateWidget(rw.id, { cells: [[6, 5], [6, 6], [7, 6]] });   // legacy bypass
  await DB.repairBoardCells();
  s = await DB.getState();
  assert.deepStrictEqual(DB.normalizeCells(s.widgets[rw.id]), [[6, 5], [7, 5], [6, 6], [7, 6]], 'legacy shape rectified to bbox');

  console.log('board-views tests passed');
})().catch(e => { console.error(e); process.exit(1); });
