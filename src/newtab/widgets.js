  /* Widget-board rendering: workspace bar, the reconciled grid,
   widget renderers and the drag/resize/drop indicators. Pure classic script
   that composes with dashboard.js/bookmarks.js/settings.js via the
   shared global scope — see index.html for load order. */
  /* ============ WORKSPACE BAR ============ */
  function renderWorkspaceBar() {
    const ws = STATE.workspaces[activeWorkspaceId()];
    if (!ws) return;
    $('#workspace-name').textContent = ws.name;
  }

  /* Same dynamic pattern as the board switcher: build the menu on click and
     anchor it under the workspace button via showDropdown (rect.bottom + 4,
     left-aligned to the button, clamped to the viewport). */
  function openWorkspaceMenu(anchorBtn) {
    const ws = STATE.workspaces[activeWorkspaceId()];
    if (!ws) return;
    const rect = anchorBtn.getBoundingClientRect();
    const menu = el('div', 'dropdown-menu');
    menu.id = 'workspace-menu';
    const workspaces = Object.values(STATE.workspaces).sort((a, b) => a.order - b.order);
    let html = workspaces.map(w => `
      <div class="ws-item board-switcher-item${w.id === ws.id ? ' active' : ''}" data-workspace="${w.id}">
        <span class="board-switcher-label" style="flex:1">${escapeHtml(w.name)}</span>
        <button class="mi-inline-btn" data-rename="${w.id}" title="Rename">${ICONS.edit}</button>
        ${workspaces.length > 1 ? `<button class="mi-inline-btn" data-delete="${w.id}" title="Delete">${ICONS.trash}</button>` : ''}
      </div>`).join('');
    html += `<hr><button class="ws-add" data-act="new">+ New workspace</button>`;
    menu.innerHTML = html;
    const close = showDropdown(menu, rect, 240);

    $$('[data-workspace]', menu).forEach(row => {
      row.addEventListener('click', async (e) => {
        if (e.target.closest('[data-rename]') || e.target.closest('[data-delete]')) return;
        close();
        await DB.setActiveWorkspace(row.dataset.workspace);
        await reload();
      });
    });
    $$('[data-rename]', menu).forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation(); close();
        const w = STATE.workspaces[btn.dataset.rename];
        const name = await uiPrompt('Workspace name', w ? w.name : '', { okLabel: 'Save', label: 'Name', placeholder: 'Workspace name' });
        if (name) { await DB.updateWorkspace(btn.dataset.rename, { name }); await reload(); }
      };
    });
    $$('[data-delete]', menu).forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation(); close();
        const w = STATE.workspaces[btn.dataset.delete];
        if (await uiConfirm(`Delete workspace "${w ? w.name : ''}" and everything in it? This can't be undone.`, { title: 'Delete workspace', danger: true })) {
          await DB.deleteWorkspace(btn.dataset.delete);
          await reload();
        }
      };
    });
    menu.querySelector('[data-act=new]').onclick = () => { close(); openWorkspaceModal(); };
  }

  function openWorkspaceModal() {
    const current = STATE.workspaces[activeWorkspaceId()];
    const others = Object.values(STATE.workspaces).filter(w => !current || w.id !== current.id).sort((a, b) => a.order - b.order);
    // Every workspace has its own settings; this only decides where the new one starts from.
    const body = `
      <h2>New workspace</h2>
      <div class="field"><label for="mws-name">Name</label><input type="text" id="mws-name" value=""></div>
      <div class="field"><label for="mws-settings">Start with settings from</label>
        <div class="select-wrap"><select id="mws-settings">
          <option value="">${current ? escapeHtml(current.name) + ' (current workspace)' : 'Current workspace'}</option>
          ${others.map(w => `<option value="${escapeHtml(w.id)}">${escapeHtml(w.name)}</option>`).join('')}
          <option value="defaults">Default settings</option>
        </select></div>
        <div class="hint-text">A copy — after this the two workspaces' settings are independent.</div>
      </div>
      <div class="modal-actions">
        <button id="mws-cancel" class="mini-btn">Cancel</button>
        <button id="mws-save" class="primary-btn">Save</button>
      </div>`;
    openModal(body, () => {
      $('#mws-cancel').onclick = closeModal;
      $('#mws-name').focus();
      $('#mws-save').onclick = async () => {
        const name = $('#mws-name').value.trim() || 'Workspace';
        const from = $('#mws-settings').value;
        const w = await DB.createWorkspace(name, from ? { settingsFrom: from } : undefined);
        await DB.setActiveWorkspace(w.id);
        await reload(); closeModal();
      };
    });
  }

  /* Add a history entry to a collection. <info> is { title, url, favicon }. */
  function openUrlAddToCollectionMenu(info, rect) {
    const cols = collectionsForActiveWS();
    if (!cols.length) { toast('Create a collection first'); return; }
    const menu = el('div', 'dropdown-menu');
    cols.forEach(c => {
      const item = el('div', 'ws-item');
      item.innerHTML = `<span style="flex:1">${escapeHtml(c.name)}</span>`;
      item.onclick = async () => {
        menu.remove();
        const created = await addBookmarkSmart(c.id, activeWorkspaceId(), { title: info.title, url: info.url, favicon: info.favicon || '' });
        if (created) toast(`Added to "${c.name}"`);
      };
      menu.appendChild(item);
    });
    showDropdown(menu, rect, 240);
  }
  /* ============ BOARD (widgets) ============ */

  function boardViewVisibleWidgets(all) {
    return all;
  }

  function renderBoard() {
    renderBoardSwitcher();
    const board = $('#board');
    const focus = captureFocusState();
    const allWidgets = widgetsForActiveWS();
    // Split view shows just the selected widget; the other views show them all.
    const widgets = boardViewVisibleWidgets(allWidgets);

    // Reconcile: reuse cards whose rendered data hasn't changed instead of
    // wiping the board and rebuilding every bookmark from scratch. This keeps
    // the notes/to-do inputs' focus, drag activity, and scroll position intact
    // across unrelated re-renders (the biggest regular cost was the notes
    // autosave and each click triggering a full rebuild).
    const prevBySig = new Map(); // widgetId -> card
    board.querySelectorAll(':scope > .widget').forEach(node => {
      if (node.dataset.widgetId) prevBySig.set(node.dataset.widgetId, node);
    });
    const prevGhost = board.querySelector(':scope > .widget-ghost');
    const ordered = [];
    widgets.forEach(w => {
      const prev = prevBySig.get(w.id);
      const sig = widgetRenderSig(w);
      if (prev && prev.dataset.sig === sig) {
        ordered.push(prev);
      } else {
        const fresh = renderWidget(w);
        fresh.dataset.sig = sig;
        if (prev) prev.replaceWith(fresh);
        ordered.push(fresh);
      }
    });

    let ghost = prevGhost || renderGhostWidget();
    if (!prevGhost) board.appendChild(ghost);
    // The ghost tile must always be last — move it if a card grew past it.
    if (board.lastElementChild !== ghost) board.appendChild(ghost);

    // Drop cards that no longer belong on this board (filtered out, widget
    // deleted, board switched).
    board.querySelectorAll(':scope > .widget').forEach(node => {
      if (!widgets.some(w => w.id === node.dataset.widgetId)) node.remove();
    });

    // Re-order to match the target layout, moving existing cards in place.
    let ref = board.firstChild;
    ordered.forEach(node => {
      if (node === ref) { ref = ref.nextSibling; return; }
      board.insertBefore(node, ref);
    });

    layoutBoardCells();
    restoreFocusState(focus);
    syncLiveCards();
    updateBulkBar();
  }

  /* A cheap, deterministic fingerprint of everything that affects a widget's
     rendered output. Matching fingerprint on the next board pass means the
     card can be reused as-is (no DOM rebuild). Non-collection widgets are
     small, so their JSON is the fingerprint; collection widgets hash the
     collection + every bookmark with an FNV-style rolling hash so layout and
     content changes are caught without allocating huge signature strings. */
  function widgetRenderSig(w) {
    if (w.type === 'collection') {
      const col = STATE.collections[w.collectionId];
      if (!col) return w.id + ':' + w.collectionId;
      let h = 0;
      const mix = (v) => {
        const s = String(v == null ? '' : v);
        for (let i = 0; i < s.length; i++) {
          h = ((h << 5) - h + s.charCodeAt(i)) | 0;
        }
      };
      mix(w.tintColor); mix(w.tintColor && tintBaseColor());   // the card's own background, and the theme colour it is mixed into
      mix(JSON.stringify(DB.normalizeCells(w)));   // footprint: a moved/resized card must rebuild so its handlers see fresh cells
      mix(col.name); mix(col.color); mix(col.pinned); mix(col.sortMode);
      mix(col.viewMode); mix(col.description); mix(col.syncSource); mix(DB.settingsOf(STATE).faviconSource); mix(col.bookmarkCols || 0); mix(col.bookmarkRows || 0); mix(col.iconOnly ? 1 : 0); mix(col.iconName || ''); mix(col.customIcon || '');
      for (const b of bookmarksForCollection(col.id)) {
        mix(b.id); mix(b.title); mix(b.url); mix(b.order);
        mix(b.pinned); mix(b.tintColor); mix(b.visitTime || 0); mix(b.favicon);
        mix(b.description); mix(b.thumbAt || 0); mix(b.thumbMode); mix(b.tmdb ? b.tmdb.posterPath : ''); mix(b.steam ? b.steam.url : ''); mix(b.customIcon || '');
        mix(SELECTED.has(b.id) ? 1 : 0);
      }
      mix(DB.settingsOf(STATE).showPreviews);
      return 'col:' + w.id + ':' + h + ':' + bookmarksForCollection(col.id).length;
    }
    // Canvas rectangles change on every drag; they're applied as CSS variables, so they must not force a rebuild.
    return JSON.stringify(w, (k, v) => (k === 'cx' || k === 'cy' || k === 'cw' || k === 'ch' || k === 'cz') ? undefined : v) + (w.tintColor ? '|' + tintBaseColor() : '');
  }

  /* Before a board rebuild, remember exactly which widget widget stood on and
     whether a text field inside it was focused (plus caret position), so we
     can hand focus straight back afterwards. Without this, the notes widget's
     autosave re-render would kick the caret out of the textarea mid-typing. */
  function captureFocusState() {
    const ae = document.activeElement;
    if (!ae || !ae.closest) return null;
    const card = ae.closest('.widget');
    if (!card || !card.dataset.widgetId) return null;
    const editable = ae.matches('textarea, input, [contenteditable]') ? ae : null;
    const sibs = editable ? Array.from(card.querySelectorAll('textarea, input, [contenteditable]')) : null;
    return {
      wid: card.dataset.widgetId,
      editable: !!editable,
      index: sibs ? sibs.indexOf(editable) : -1,
      start: editable ? editable.selectionStart : null,
      end: editable ? editable.selectionEnd : null
    };
  }
  function restoreFocusState(f) {
    if (!f) return;
    const card = document.querySelector(`.widget[data-widget-id="${CSS.escape ? CSS.escape(f.wid) : f.wid.replace(/["\\]/g, '')}"]`);
    if (!card) return;
    if (!f.editable) { card.focus(); return; }
    const sibs = card.querySelectorAll('textarea, input, [contenteditable]');
    const target = sibs[f.index >= 0 ? f.index : 0];
    if (!target) return;
    target.focus();
    if (typeof target.setSelectionRange === 'function') target.setSelectionRange(f.start, f.end);
  }

  /* Live widgets (clock) only need a DOM tick while running. */
  let liveCardRefs = [];
  let liveTickTimer = null;
  const LIVE_TICK_MS = 30000;
  function syncLiveCards() {
    liveCardRefs = [];
    $$('#board .widget[data-widget-id]').forEach(card => {
      const w = STATE.widgets[card.dataset.widgetId];
      if (w && w.type === 'clock') {
        liveCardRefs.push({ card, w });
      }
    });
    ensureLiveTick();
  }
  function ensureLiveTick() {
    if (liveTickTimer) return;
    liveTickTimer = setTimeout(liveTickRunner, LIVE_TICK_MS);
  }
  function liveTickRunner() {
    liveTickTimer = null;
    for (const ref of liveCardRefs) {
      if (!ref.card.isConnected) continue;
      if (ref.w.type === 'clock') { updateClockNode(ref.card, ref.w.format, ref.w.timezone); }
    }
    ensureLiveTick();
  }

  function renderBoardSwitcher() {
    const board = STATE.boards[activeBoardId()];
    $('#board-switcher-name').textContent = board ? board.name : 'Board';
  }

  function openBoardSwitcherMenu(anchorBtn) {
    const rect = anchorBtn.getBoundingClientRect();
    const menu = el('div', 'dropdown-menu');
    const boards = boardsForActiveWS();
    const curId = activeBoardId();
    let html = boards.map(b => `
      <div class="ws-item board-switcher-item${b.id === curId ? ' active' : ''}" data-board="${b.id}">
        <span class="board-switcher-label" style="flex:1">${escapeHtml(b.name)}</span>
        <button class="mi-inline-btn" data-rename="${b.id}" title="Rename">${ICONS.edit}</button>
        ${boards.length > 1 ? `<button class="mi-inline-btn" data-delete="${b.id}" title="Delete">${ICONS.trash}</button>` : ''}
      </div>`).join('');
    html += `<hr><button class="ws-add" data-act="new">+ New board</button>`;
    menu.innerHTML = html;
    const close = showDropdown(menu, rect, 240);

    $$('[data-board]', menu).forEach(row => {
      row.addEventListener('click', async (e) => {
        if (e.target.closest('[data-rename]') || e.target.closest('[data-delete]')) return;
        close();
        await DB.setActiveBoard(activeWorkspaceId(), row.dataset.board);
        await reload();
      });
    });
    $$('[data-rename]', menu).forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation(); close();
        const board = STATE.boards[btn.dataset.rename];
        const name = await uiPrompt('Board name', board ? board.name : '', { okLabel: 'Save', label: 'Name', placeholder: 'Board name' });
        if (name) { await DB.renameBoard(btn.dataset.rename, name); await reload(); }
      };
    });
    $$('[data-delete]', menu).forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation(); close();
        const board = STATE.boards[btn.dataset.delete];
        if (!(await uiConfirm(`Delete board "${board ? board.name : ''}"? Its widgets move to another board — nothing is deleted.`, { title: 'Delete board', danger: true }))) return;
        const res = await DB.deleteBoard(btn.dataset.delete);
        if (res && res.ok) toast(`Moved ${res.movedCount} widget${res.movedCount === 1 ? '' : 's'} to "${res.movedTo}"`);
        await reload();
      };
    });
    menu.querySelector('[data-act=new]').onclick = async () => {
      close();
      const name = await uiPrompt('New board name', `Board ${boardsForActiveWS().length + 1}`, { okLabel: 'Create', label: 'Name', placeholder: 'Board name' });
      if (name === null) return;
      await DB.createBoard(activeWorkspaceId(), name);
      await reload();
    };
  }

  function renderWidget(w) {
    if (w.type === 'collection') return renderCollectionWidget(w);
    if (w.type === 'notes') return renderNotesWidget(w);
    if (w.type === 'todo') return renderTodoWidget(w);
    if (w.type === 'clock') return renderClockWidget(w);
    if (w.type === 'topSites') return renderTopSitesWidget(w);
    if (w.type === 'downloads') return renderDownloadsWidget(w);
    if (w.type === 'history') return renderHistoryWidget(w);
    return el('div');
  }

  /* The theme colour a widget's tint is mixed into. */
  function tintBaseColor() {
    return getComputedStyle(document.documentElement).getPropertyValue('--sub-alt-color').trim() || '#ffffff';
  }

  function widgetShell(w, typeIcon, titleHtml, headerExtrasHtml) {
    const card = el('div', 'widget');
    card.dataset.widgetId = w.id;
    card.dataset.span = String(w.span || 1);
    card.dataset.rowspan = String(w.rowSpan || 1);
    if (w.tintColor && CU) {
      card.style.setProperty('--widget-bg', CU.mix(tintBaseColor(), w.tintColor, 0.16));
      // Header ⋯ / + hover uses this so it matches the bookmark-tile
      // background exactly (tiles: color-mix(tint 14%, transparent)).
      card.style.setProperty('--tile-hover-bg', `color-mix(in srgb, ${w.tintColor} 14%, transparent)`);
    }
    const content = el('div', 'widget-content');
    card.appendChild(content);
    const header = el('div', 'widget-header');
    header.innerHTML = `
      <span class="widget-type-ic">${typeIcon}</span>
      ${titleHtml}
      ${headerExtrasHtml || ''}
      <button class="widget-menu-btn" data-act="menu">${ICONS.dots}</button>`;
    content.appendChild(header);
    wireWidgetMoveDrag(card, w, header);
    return { card, header, content };
  }

  /* Shared "Background color" menu item + modal — available on every
     widget type (not just collections). Default (tintColor: null) means
     "use the normal surface color, untouched"; picking a color blends it
     in as a solid tint, no gradient, no global switch involved. */
  function tintMenuItemHtml() {
    return `<div class="ws-item" data-act="tint"><span class="mi-ic">${ICONS.palette}</span>Background color…</div>`;
  }
  function wireTintMenuItem(menu, w, close) {
    const btn = menu.querySelector('[data-act=tint]');
    if (btn) btn.onclick = () => { close(); openWidgetTintModal(w); };
  }
  function openWidgetTintModal(w) {
    openTintPickerModal(w.tintColor, async (color) => { await DB.updateWidget(w.id, { tintColor: color }); await reload(); });
  }

  /* Shared background-color picker modal — used for widget tint and, below,
     per-bookmark tint. Takes the current color (or null) and an async
     setter to call with the chosen value (or null for "no tint"). */
  function openTintPickerModal(currentColor, onSet) {
    const body = `
      <h2>Background color</h2>
      <p class="modal-subtitle">Leave unset to use the normal background.</p>
      <div class="field"><label>Color</label><div class="color-picker" id="mtc-colors"></div></div>
      <div class="modal-actions">
        <button id="mtc-none" class="mini-btn">No tint (default)</button>
        <button id="mtc-cancel" class="mini-btn">Cancel</button>
        <button id="mtc-save" class="primary-btn">Save</button>
      </div>`;
    openModal(body, () => {
      renderColorPicker('#mtc-colors', currentColor || null);
      $('#mtc-cancel').onclick = closeModal;
      $('#mtc-none').onclick = async () => { await onSet(null); closeModal(); };
      $('#mtc-save').onclick = async () => {
        const swatch = $('#mtc-colors .selected');
        await onSet(swatch ? swatch.dataset.color : null);
        closeModal();
      };
    });
  }

/* ============ CELL BOARD LAYOUT (8 columns x dynamic rows) ============
   Widgets occupy sets of board cells (`w.cells`, [x, y] 0-based), so any
   rectangle size. The board element is a
   plain positioned container; each card is absolutely positioned by
   percentage calc()s from its bounding box, and non-rectangular
   footprints are clipped with a polygon tracing the cell union.
   Layout is pure CSS once the --pos-* custom properties are set, so
   window resizes just re-run CSS layout — no JS resize handling. */


  function cellsBBoxOf(cells) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of cells) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
    return { minX, minY, maxX, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  function boardWidgetsAll() {
    const bid = activeBoardId();
    return Object.values(STATE.widgets || {}).filter(w => w.boardId === bid && DB.WIDGET_TYPES.includes(w.type) && (w.type !== 'collection' || STATE.collections[w.collectionId]));
  }

  function boardRows() {
    let rows = 1;
    for (const w of boardWidgetsAll()) for (const [, y] of DB.normalizeCells(w)) if (y + 1 > rows) rows = y + 1;
    return rows;
  }

  function boardGapPx() {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gap')) || 18;
  }

  function boardCellPx(boardEl, rows) {
    const rect = boardEl.getBoundingClientRect();
    const gap = boardGapPx();
    return { w: (rect.width - (DB.BOARD_COLS - 1) * gap) / DB.BOARD_COLS, h: (rect.height - (rows - 1) * gap) / rows, gap, rect };
  }

  /* Cell under a viewport point, or null outside the board / on a gap line. */
  function cellFromPoint(clientX, clientY) {
    const board = $('#board');
    if (!board) return null;
    const rows = boardRows();
    const { w, h, gap, rect } = boardCellPx(board, rows);
    if (w <= 0 || h <= 0) return null;
    const x = Math.floor((clientX - rect.left + gap) / (w + gap));
    const y = Math.floor((clientY - rect.top + gap) / (h + gap));
    if (x < 0 || x >= DB.BOARD_COLS || y < 0 || y >= rows) return null;
    if ((clientX - rect.left) - x * (w + gap) > w || (clientY - rect.top) - y * (h + gap) > h) return null;
    return { x, y };
  }

  function occupiedByOthers(excludeId) {
    const occ = new Set();
    for (const w of boardWidgetsAll()) {
      if (w.id === excludeId) continue;
      for (const [x, y] of DB.normalizeCells(w)) occ.add(x + ',' + y);
    }
    return occ;
  }

  function cellsOverlapOthers(cells, excludeId) {
    const occ = occupiedByOthers(excludeId);
    return cells.some(([x, y]) => occ.has(x + ',' + y));
  }

  function largestComponentOf(cells) {
    const set = new Set(cells.map(([x, y]) => x + ',' + y));
    let best = [];
    while (set.size) {
      const seed = set.values().next().value;
      const comp = []; const stack = [seed]; set.delete(seed);
      while (stack.length) {
        const k = stack.pop(); comp.push(k);
        const [x, y] = k.split(',').map(Number);
        for (const n of [(x + 1) + ',' + y, (x - 1) + ',' + y, x + ',' + (y + 1), x + ',' + (y - 1)]) {
          if (set.has(n)) { set.delete(n); stack.push(n); }
        }
      }
      if (comp.length > best.length) best = comp;
    }
    return best.map(k => k.split(',').map(Number));
  }

  function setCellVars(el, cells, rows) {
    const bb = cellsBBoxOf(cells);
    const g = 'var(--gap)';
    el.style.setProperty('--pos-left', `calc(${bb.minX} * ((100% - 7 * ${g}) / 8 + ${g}))`);
    el.style.setProperty('--pos-top', `calc(${bb.minY} * ((100% - ${Math.max(0, rows - 1)} * ${g}) / ${rows} + ${g}))`);
    el.style.setProperty('--pos-width', `calc(${bb.w} * ((100% - 7 * ${g}) / 8) + ${bb.w - 1} * ${g})`);
    el.style.setProperty('--pos-height', `calc(${bb.h} * ((100% - ${Math.max(0, rows - 1)} * ${g}) / ${rows}) + ${bb.h - 1} * ${g})`);
  }

  function applyCellLayout(card, cells, rows) {
    setCellVars(card, cells, rows);
    const bb = cellsBBoxOf(cells);
    card.style.setProperty('--content-left', '0%');
    card.style.setProperty('--content-top', '0%');
    card.style.setProperty('--content-width', '100%');
    card.style.setProperty('--content-height', '100%');
    card.dataset.span = String(bb.w);
    card.dataset.rowspan = String(bb.h);
    // The board-level resize handles track the same footprint.
    const layer = document.querySelector(`#board > .widget-handles[data-for="${CSS.escape(card.dataset.widgetId || '')}"]`);
    if (layer) {
      setCellVars(layer, cells, rows);
      // During drags the layer follows the CSS-var preview; measured px
      // positioning is re-applied at rest by layoutBoardCells/refresh.
      layer.style.left = layer.style.top = layer.style.width = layer.style.height = '';
    }
    const shadow = document.querySelector(`#board > .widget-shadow[data-for="${CSS.escape(card.dataset.widgetId || '')}"]`);
    if (shadow) {
      setCellVars(shadow, cells, rows);
      shadow.style.left = shadow.style.top = shadow.style.width = shadow.style.height = '';
    }
  }

  /* Tile grids fill the collection exactly: pick the column count that
     makes cells as square as possible for the count, then stretch the
     1fr tracks to fill both axes (last row may be short).
     Runs each layout pass and on board resize (ResizeObserver). */
  function layoutTileGrids() {
    document.querySelectorAll('#board .bookmarks-list.view-grid').forEach(listWrap => {
      const count = listWrap.children.length;
      if (!count) return;
      const W = listWrap.clientWidth, H = listWrap.clientHeight;
      listWrap.style.gridTemplateColumns = '';
      listWrap.style.gridTemplateRows = '';
      if (W <= 0 || H <= 0) return;
      const cs = getComputedStyle(listWrap);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const innerW = W - padX, innerH = H - padY;
      if (innerW <= 0 || innerH <= 0) return;
      // Per-collection fixed grid when the user set one (⋯ → Grid);
      // otherwise the automatic fit. 0 means Auto for either dimension.
      const cardEl = listWrap.closest('.widget');
      const wRec = cardEl && STATE.widgets[cardEl.dataset.widgetId];
      const col = wRec && wRec.collectionId ? STATE.collections[wRec.collectionId] : null;
      const clampDim = (v) => { const n = Math.round(Number(v) || 0); return Math.max(0, Math.min(12, n)); };
      const fixedCols = col ? clampDim(col.bookmarkCols) : 0;
      const fixedRows = col ? clampDim(col.bookmarkRows) : 0;
      let cols;
      if (fixedCols > 0) cols = fixedCols;
      else {
        cols = Math.round(Math.sqrt(count * (innerW / innerH)));
        cols = Math.max(1, Math.min(count, cols || 1));
      }
      const rows = fixedRows > 0 ? fixedRows : Math.ceil(count / cols);
      listWrap.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
      listWrap.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    });
  }

  /* Position every card (and the ghost tile) from stored cells. Runs on
     each board pass; pure CSS handles window resizes between passes. */
  function layoutBoardCells() {
    const board = $('#board');
    if (!board) return;
    const all = boardWidgetsAll();
    const cellsById = new Map();
    let rows = 1;
    const occ = new Set();
    for (const w of all) {
      const cells = DB.normalizeCells(w);
      cellsById.set(w.id, cells);
      for (const [x, y] of cells) { occ.add(x + ',' + y); if (y + 1 > rows) rows = y + 1; }
    }
    // The ghost tile must never expand the board: it only ever sits in a
    // free cell of the rows the widgets already occupy. (Counting its
    // would-be row re-divided the board on every reload, squishing all
    // widgets and leaving a phantom buffer row at the bottom.)
    let gx = 0, gy = 0, placed = false;
    for (let y = 0; y < rows && !placed; y++) for (let x = 0; x < DB.BOARD_COLS; x++) {
      if (!occ.has(x + ',' + y)) { gx = x; gy = y; placed = true; break; }
    }
    board.style.setProperty('--board-rows', String(rows));
    board.querySelectorAll(':scope > .widget').forEach(card => {
      const cells = cellsById.get(card.dataset.widgetId);
      if (cells) applyCellLayout(card, cells, rows);
    });
    const ghost = board.querySelector(':scope > .widget-ghost');
    if (ghost) {
      applyCellLayout(ghost, [[gx, gy]], rows);
      ghost.style.visibility = placed ? '' : 'hidden';
    }
    syncHandleLayers(board, cellsById, rows);
    layoutTileGrids();
  }

  /* Resize handles live on board-level layers positioned exactly over
     each widget but extending OUTSIDE its bounds, so grabbing a header
     interior always moves and only grabbing an outside edge resizes.
     The layer itself ignores pointer events; only handles catch them. */
  /* Position a handle layer exactly over its collection's rendered
     border box (measured, not recalculated), so grips sit centered on
     the visible border and corners at the theoretical (square) corners
     even where the card itself is rounded. */
  function positionLayerMeasured(board, layer) {
    const card = board.querySelector(`:scope > .widget[data-widget-id="${CSS.escape(layer.dataset.for)}"]`);
    if (!card) return;
    // offset* are in layout units (unaffected by the html zoom factor),
    // unlike getBoundingClientRect which returns zoom-scaled coords.
    layer.style.left = card.offsetLeft + 'px';
    layer.style.top = card.offsetTop + 'px';
    layer.style.width = card.offsetWidth + 'px';
    layer.style.height = card.offsetHeight + 'px';
  }

  function refreshHandleLayers() {
    const board = $('#board');
    if (!board) return;
    board.querySelectorAll(':scope > .widget-handles, :scope > .widget-shadow').forEach(layer => positionLayerMeasured(board, layer));
  }

  function syncHandleLayers(board, cellsById, rows) {
    if (!board.dataset.hoverWired) {
      board.dataset.hoverWired = '1';
      board.addEventListener('pointerover', (e) => {
        const card = e.target.closest && e.target.closest('.widget');
        board.querySelectorAll(':scope > .widget-handles.show').forEach(l => {
          if (!card || l.dataset.for !== card.dataset.widgetId) l.classList.remove('show');
        });
        if (card) {
          const layer = board.querySelector(`:scope > .widget-handles[data-for="${CSS.escape(card.dataset.widgetId)}"]`);
          if (layer) layer.classList.add('show');
        }
      });
    }
    const seen = new Set();
    cellsById.forEach((cells, wid) => {
      seen.add(wid);
      let layer = board.querySelector(`:scope > .widget-handles[data-for="${CSS.escape(wid)}"]`);
      if (!layer) {
        layer = el('div', 'widget-handles');
        layer.dataset.for = wid;
        for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
          const handle = el('div', 'widget-resize-handle');
          handle.dataset.dir = dir;
          handle.title = 'Drag to resize';
          layer.appendChild(handle);
        }
        board.appendChild(layer);
        wireWidgetResizeHandles(layer, wid);
      }
      setCellVars(layer, cells, rows);
      positionLayerMeasured(board, layer);
    });
    board.querySelectorAll(':scope > .widget-handles').forEach(layer => {
      if (!seen.has(layer.dataset.for)) layer.remove();
    });
    syncShadowLayers(board, cellsById, rows);
  }

  /* Shadow layers sit UNDER every card (z-index 0 < cards 1), so a
     collection's all-around shadow can never paint over its neighbors.
     Sized from the same measured border box as the handles. */
  function syncShadowLayers(board, cellsById, rows) {
    const seen = new Set();
    cellsById.forEach((cells, wid) => {
      seen.add(wid);
      let el = board.querySelector(`:scope > .widget-shadow[data-for="${CSS.escape(wid)}"]`);
      if (!el) {
        el = document.createElement('div');
        el.className = 'widget-shadow';
        el.dataset.for = wid;
        board.insertBefore(el, board.firstChild);
      }
      setCellVars(el, cells, rows);
      positionLayerMeasured(board, el);
    });
    board.querySelectorAll(':scope > .widget-shadow').forEach(el => {
      if (!seen.has(el.dataset.for)) el.remove();
    });
  }

  /* Grow/shrink a footprint from one edge. Growing extends only the rows
     (or columns) that reach that edge, so L/T/U profiles are preserved;
     shrinking crops the edge strip and keeps the largest piece. */
  function applyEdgeResize(startCells, dir, dcx, dcy) {
    const set = new Set(startCells.map(([x, y]) => x + ',' + y));
    const bbox = () => cellsBBoxOf(Array.from(set).map(k => k.split(',').map(Number)));
    const step = (axis, sign) => {
      const bb = bbox();
      if (axis === 'x') {
        const edgeX = sign > 0 ? bb.maxX : bb.minX;
        const rowsAtEdge = startCellsRows(set, bb, axis, edgeX);
        for (const y of rowsAtEdge) {
          const nx = edgeX + sign;
          if (nx < 0 || nx >= DB.BOARD_COLS) continue;
          set.add(nx + ',' + y);
        }
      } else {
        const edgeY = sign > 0 ? bb.maxY : bb.minY;
        const colsAtEdge = startCellsRows(set, bb, axis, edgeY);
        for (const x of colsAtEdge) set.add(x + ',' + (edgeY + sign));
      }
    };
    const crop = (axis, sign) => {
      const bb = bbox();
      set.forEach(k => {
        const [x, y] = k.split(',').map(Number);
        if (axis === 'x' ? (sign > 0 ? x === bb.maxX : x === bb.minX) : (sign > 0 ? y === bb.maxY : y === bb.minY)) set.delete(k);
      });
    };
    function startCellsRows(s, bb, axis, edge) {
      const out = new Set();
      s.forEach(k => {
        const [x, y] = k.split(',').map(Number);
        if (axis === 'x' ? x === edge : y === edge) out.add(axis === 'x' ? y : x);
      });
      return Array.from(out);
    }
    const run = (axis, sign, steps) => {
      const n = Math.abs(steps);
      for (let i = 0; i < n; i++) {
        if (!set.size) break;
        if (steps > 0) step(axis, sign); else crop(axis, sign);
      }
    };
    if (dir.includes('e')) run('x', 1, dcx);
    if (dir.includes('w')) run('x', -1, -dcx);
    if (dir.includes('s')) run('y', 1, dcy);
    if (dir.includes('n')) run('y', -1, -dcy);
    if (!set.size) return startCells;
    return largestComponentOf(Array.from(set).map(k => k.split(',').map(Number)));
  }

  function cellsInBounds(cells) {
    return cells.length > 0 && cells.every(([x, y]) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < DB.BOARD_COLS && y >= 0);
  }

  /* Pointer-drag a widget by its header: snaps to whole cells, previews
     live, and refuses drops that would overlap another widget. */
  function wireWidgetMoveDrag(card, w, header) {
    header.addEventListener('pointerdown', (e) => {
      if (!editMode || e.button !== 0 || e.target.closest('button, input, textarea, select, a, [contenteditable]')) return;
      const board = $('#board');
      if (!board) return;
      const rows = boardRows();
      const { w: cw, h: ch, gap } = boardCellPx(board, rows);
      if (cw <= 0 || ch <= 0) return;
      e.preventDefault();
      const startCells = DB.normalizeCells((STATE.widgets && STATE.widgets[w.id]) || w);
      const startX = e.clientX, startY = e.clientY;
      let candidate = startCells, valid = true, moved = false, lastValid = startCells;
      try { header.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
      card.classList.add('drag-moving');
      document.body.classList.add('dragging-widget');
      const onMove = (ev) => {
        const dcx = Math.round((ev.clientX - startX) / (cw + gap));
        const dcy = Math.round((ev.clientY - startY) / (ch + gap));
        const bb = cellsBBoxOf(startCells);
        const clx = Math.max(-bb.minX, Math.min(DB.BOARD_COLS - 1 - bb.maxX, dcx));
        // Cap at the current row count — moving into a new row would
        // re-divide the whole board and squish every other widget.
        const cly = Math.max(-bb.minY, Math.min((rows - 1) - bb.maxY, dcy));
        candidate = (clx === 0 && cly === 0) ? startCells : startCells.map(([x, y]) => [x + clx, y + cly]);
        moved = candidate !== startCells;
        valid = !cellsOverlapOthers(candidate, w.id);
        if (valid) { lastValid = candidate; applyCellLayout(card, candidate, rows); }
        card.classList.toggle('drop-invalid', !valid);
      };
      const onUp = async () => {
        header.removeEventListener('pointermove', onMove);
        header.removeEventListener('pointerup', onUp);
        card.classList.remove('drag-moving', 'drop-invalid');
        document.body.classList.remove('dragging-widget');
        if (!moved) return;
        const settled = valid ? candidate : lastValid;
        if (JSON.stringify(settled) !== JSON.stringify(startCells)) { await DB.setWidgetCells(w.id, settled); await reload(); }
        else applyCellLayout(card, startCells, rows);
      };
      header.addEventListener('pointermove', onMove);
      header.addEventListener('pointerup', onUp);
    });
  }

  /* Eight resize handles (4 sides + 4 corners), pointer-driven, snapped
     to cells. Growing an edge extends the rectangle; shrinking
     crops it. Drops that overlap another widget are refused. */
  function wireWidgetResizeHandles(layer, wid) {
    const cardEl = () => document.querySelector(`#board > .widget[data-widget-id="${CSS.escape(wid)}"]`);
    layer.querySelectorAll('.widget-resize-handle').forEach(handle => {
      const dir = handle.dataset.dir;
      // Right-clicks landing on a handle still open the widget menu.
      handle.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const card = cardEl();
        const hd = card && card.querySelector(':scope > .widget-header');
        if (hd) hd.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
      });
      handle.addEventListener('pointerdown', (e) => {
        if (!editMode) return;
        e.preventDefault(); e.stopPropagation();
        const board = $('#board');
        const w = STATE.widgets && STATE.widgets[wid];
        const card = cardEl();
        if (!board || !w || !card) return;
        const rows = boardRows();
        const { w: cw, h: ch, gap } = boardCellPx(board, rows);
        if (cw <= 0 || ch <= 0) return;
        const startCells = DB.normalizeCells(w);
        const startX = e.clientX, startY = e.clientY;
        let candidate = startCells, valid = true, lastValid = startCells;
        try { handle.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
        card.classList.add('resizing');
        document.body.classList.add('dragging-widget');
        const onMove = (ev) => {
          const dcx = Math.round((ev.clientX - startX) / (cw + gap));
          const dcy = Math.round((ev.clientY - startY) / (ch + gap));
          if (dcx === 0 && dcy === 0) { candidate = startCells; valid = true; }
          else {
            candidate = applyEdgeResize(startCells, dir, dcx, dcy);
            // Cap at the current row count: growing into a brand-new row
            // would re-divide the whole board and squish every other widget.
            const trimmed = candidate.filter(([, y]) => y < rows);
            if (trimmed.length) candidate = largestComponentOf(trimmed);
            valid = cellsInBounds(candidate) && !cellsOverlapOthers(candidate, w.id);
          }
          if (valid) { lastValid = candidate; applyCellLayout(card, candidate, rows); }
          card.classList.toggle('drop-invalid', !valid);
        };
        const onUp = async () => {
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          card.classList.remove('resizing', 'drop-invalid');
          document.body.classList.remove('dragging-widget');
          const settled = valid ? candidate : lastValid;
          const cellKey = (cs) => cs.map(([x, y]) => x + ',' + y).sort().join(';');
          if (cellKey(settled) === cellKey(startCells)) { applyCellLayout(card, startCells, rows); return; }
          await DB.setWidgetCells(w.id, settled); await reload();
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
      });
    });
  }

  /* ---- Hover flyouts -------------------------------------------------------------------------
     A row such as "Size ›" or "View ›" opens its own small panel beside the menu. It opens on hover
     (after a short delay, so sweeping past doesn't flicker), on click, or with Enter / → on the
     focused row, and closes when the pointer leaves both the row and the panel, when another item
     is hovered, or with ← / Esc. The panel is a child of the menu, so it goes away with it.
     `build(flyout, closeAll)` fills and wires the panel; closeAll closes the whole menu. */
  function flyoutRowHtml(key, iconHtml, label, valueText) {
    return `<div class="ws-item ws-sub" data-sub="${key}" role="menuitem" aria-haspopup="true" aria-expanded="false" tabindex="0"><span class="mi-ic">${iconHtml}</span>${label}${valueText ? `<span class="ws-sub-value">${escapeHtml(valueText)}</span>` : ''}<span class="mi-right">${ICONS.chevronRight}</span></div>`;
  }
  function attachFlyout(menu, row, build) {
    let fly = null, openTimer = null, closeTimer = null;
    const closeFly = () => {
      clearTimeout(openTimer); clearTimeout(closeTimer);
      if (fly) { fly.remove(); fly = null; }
      row.classList.remove('open'); row.setAttribute('aria-expanded', 'false');
    };
    const scheduleClose = () => { clearTimeout(openTimer); clearTimeout(closeTimer); closeTimer = setTimeout(closeFly, 220); };
    const open = (focusFirst) => {
      clearTimeout(closeTimer);
      if (fly) { if (focusFirst) focusInside(); return; }
      menu.querySelectorAll('.ws-flyout').forEach(f => f.__close && f.__close());   // one flyout at a time
      fly = el('div', 'dropdown-menu ws-flyout');
      fly.__close = closeFly;
      fly.setAttribute('role', 'menu');
      build(fly, () => menu.__closeAll ? menu.__closeAll() : closeFly());
      fly.style.visibility = 'hidden';
      menu.appendChild(fly);
      // Beside the menu on the right; flip to the left when there isn't room. Aligned with the row, kept on screen.
      const m = menu.getBoundingClientRect(), r = row.getBoundingClientRect(), f = fly.getBoundingClientRect();
      let left = m.right + 4;
      if (left + f.width > window.innerWidth - 8) left = Math.max(8, m.left - f.width - 4);
      const top = Math.max(8, Math.min(r.top - 7, window.innerHeight - f.height - 8));
      fly.style.left = left + 'px'; fly.style.top = top + 'px'; fly.style.visibility = 'visible';
      row.classList.add('open'); row.setAttribute('aria-expanded', 'true');
      fly.addEventListener('click', (e) => e.stopPropagation());   // blank areas of the panel must not close the menu
      fly.addEventListener('mouseenter', () => clearTimeout(closeTimer));
      fly.addEventListener('mouseleave', scheduleClose);
      fly.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFly(); row.focus(); }
      });
      if (focusFirst) focusInside();
    };
    const focusInside = () => { const t = fly && (fly.querySelector('[tabindex="0"]') || fly.querySelector('.ws-item, button')); if (t) t.focus(); };
    row.addEventListener('mouseenter', () => { clearTimeout(closeTimer); clearTimeout(openTimer); openTimer = setTimeout(() => open(false), 90); });
    row.addEventListener('mouseleave', scheduleClose);
    row.addEventListener('click', (e) => { e.stopPropagation(); clearTimeout(openTimer); open(false); });   // never toggles shut: a click after hover-open must not hide it
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); open(true); }
    });
    // Hovering any other plain item in the menu puts the flyout away.
    menu.addEventListener('mouseover', (e) => {
      const it = e.target.closest('.ws-item');
      if (it && it !== row && !it.closest('.ws-flyout')) scheduleClose();
    });
  }

/* ---- Size ----------------------------------------------------------------------------------
   "Size ›" applies a rectangle footprint anchored at the widget's
   current top-left cell. Edge/corner drags resize freely. */
  const SIZE_PRESETS = [
    { id: '1x1', label: '1 × 1', cells: [[0, 0]] },
    { id: '2x1', label: '2 × 1', cells: [[0, 0], [1, 0]] },
    { id: '1x2', label: '1 × 2', cells: [[0, 0], [0, 1]] },
    { id: '2x2', label: '2 × 2', cells: [[0, 0], [1, 0], [0, 1], [1, 1]] },
    { id: '3x2', label: '3 × 2', cells: [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]] },
    { id: '2x3', label: '2 × 3', cells: [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2], [1, 2]] },
    { id: '3x3', label: '3 × 3', cells: [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2]] }
  ];
  function sizeMenuItemsHtml(w) {
    if (!editMode) return '';
    const bb = cellsBBoxOf(DB.normalizeCells(w));
    return flyoutRowHtml('size', ICONS.maximize, 'Size', `${bb.w} × ${bb.h}`);
  }
  function wireSizeMenuItems(menu, w, close) {
    const row = menu.querySelector('[data-sub=size]');
    if (!row) return;
    menu.__closeAll = close;
    attachFlyout(menu, row, (fly, closeAll) => {
      fly.innerHTML = '<div class="ws-item-label">Size</div>' + SIZE_PRESETS.map(s =>
        `<div class="ws-item" data-size="${s.id}"><span class="mi-ic">${ICONS.grid}</span>${escapeHtml(s.label)}</div>`
      ).join('');
      fly.querySelectorAll('[data-size]').forEach(item => {
        item.onclick = async (e) => {
          e.stopPropagation();
          const preset = SIZE_PRESETS.find(s => s.id === item.dataset.size);
          closeAll();
          const fresh = (STATE.widgets && STATE.widgets[w.id]) || w;
          const bb = cellsBBoxOf(DB.normalizeCells(fresh));
          const candidate = preset.cells.map(([x, y]) => [x + bb.minX, y + bb.minY]);
          if (!cellsInBounds(candidate) || cellsOverlapOthers(candidate, w.id)) { toast('No room for that size there — move the widget or free up space first'); return; }
          await DB.setWidgetCells(w.id, candidate);
          await reload();
        };
      });
    });
  }

  /* "Move to board…": shown only when the workspace has another board to move to. Opens a second
     small menu listing the other boards, where the first one was. */
  function moveBoardMenuItemHtml(w) {
    return boardsForActiveWS().length > 1
      ? `<div class="ws-item" data-act="moveboard"><span class="mi-ic">${ICONS.move}</span>Move to board…</div>` : '';
  }
  function wireMoveBoardMenuItem(menu, w, close, rect) {
    const item = menu.querySelector('[data-act=moveboard]');
    if (!item) return;
    item.onclick = () => {
      close();
      const sub = el('div', 'dropdown-menu');
      const boards = boardsForActiveWS().filter(b => b.id !== w.boardId);
      sub.innerHTML = `<div class="ws-item-label">Move to board</div>` +
        boards.map(b => `<div class="ws-item" data-board="${escapeHtml(b.id)}"><span class="mi-ic">${ICONS.move}</span>${escapeHtml(b.name)}</div>`).join('');
      const closeSub = showDropdown(sub, rect, 200);
      $$('[data-board]', sub).forEach(row => {
        row.onclick = async () => {
          closeSub();
          const res = await DB.moveWidgetToBoard(w.id, row.dataset.board);
          await reload();
          if (res && res.ok) toast(`Moved to "${res.boardName}"`, 'Show', () => jumpToBoard(row.dataset.board));
        };
      });
    };
  }

  /* Menu sections joined by one divider each, so an empty section (no size picker in Canvas, no
     "Move to board" with a single board) never leaves a doubled divider. */
  const menuSections = (...sections) => sections.map(x => (x || '').replace(/(<hr>\s*)+$/, '')).filter(Boolean).join('<hr>');

  /* A flyout that is just a short list of choices with the current one checked (View, Sort). */
  function wireChoiceFlyout(menu, key, title, choices, currentId, onPick, close) {
    const row = menu.querySelector(`[data-sub=${key}]`);
    if (!row) return;
    menu.__closeAll = close;
    attachFlyout(menu, row, (fly, closeAll) => {
      const item = (c) => `<div class="ws-item${currentId === c.id ? ' active' : ''}" role="menuitemradio" aria-checked="${currentId === c.id}" tabindex="${currentId === c.id ? 0 : -1}" data-choice="${c.id}">${c.icon ? `<span class="mi-ic">${c.icon}</span>` : ''}${c.label}${currentId === c.id ? `<span class="mi-right">${ICONS.check}</span>` : ''}</div>`;
      fly.innerHTML = `<div class="ws-item-label">${title}</div>${choices.map(item).join('')}`;
      const items = Array.from(fly.querySelectorAll('[data-choice]'));
      fly.addEventListener('keydown', (e) => {
        const i = items.indexOf(document.activeElement);
        if (i < 0 || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        e.preventDefault(); e.stopPropagation();
        const next = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
        items.forEach(x => { x.tabIndex = x === next ? 0 : -1; });
        next.focus();
      });
      items.forEach(it => {
        const pick = async (e) => {
          e.stopPropagation();
          closeAll();
          await onPick(it.dataset.choice);
        };
        it.addEventListener('click', pick);
        it.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
      });
    });
  }

  /* "View ›": Tiles or Rows for the bookmarks inside this collection. */
  function viewMenuItemsHtml(col) {
    const current = col.viewMode || DB.settingsOf(STATE).viewMode;
    return flyoutRowHtml('view', ICONS.eye, 'View', current === 'list' ? 'Rows' : 'Tiles');
  }
  function wireViewMenuItems(menu, col, close) {
    const current = col.viewMode || DB.settingsOf(STATE).viewMode;
    wireChoiceFlyout(menu, 'view', 'View', [
      { id: 'grid', icon: ICONS.grid, label: 'Tiles' }, { id: 'list', icon: ICONS.list, label: 'Rows' }
    ], current === 'list' ? 'list' : 'grid', async (id) => {
      await DB.setCollectionViewMode(col.id, id);
      await reload();
    }, close);
  }

  /* "Grid ›": fixed bookmark columns/rows for this collection (0 = Auto). */
  function gridMenuItemsHtml(col) {
    const dim = (v) => { const n = Math.round(Number(v) || 0); return n >= 1 && n <= 12 ? String(n) : 'Auto'; };
    return flyoutRowHtml('grid', ICONS.grid, 'Grid bookmarks', `${dim(col.bookmarkCols)} × ${dim(col.bookmarkRows)}`);
  }
  function wireGridMenuItems(menu, col, close) {
    const row = menu.querySelector('[data-sub=grid]');
    if (!row) return;
    menu.__closeAll = close;
    attachFlyout(menu, row, (fly, closeAll) => {
      const clampDim = (v) => Math.max(0, Math.min(12, Math.round(Number(v) || 0)));
      let cols = clampDim(col.bookmarkCols), rows = clampDim(col.bookmarkRows);
      const show = (v) => v === 0 ? 'Auto' : String(v);
      fly.innerHTML = `<div class="ws-item-label">Bookmark grid</div>
        <div class="ws-item" data-grid="cols"><span class="mi-ic">${ICONS.columns}</span>Columns
          <span class="mi-right"><button type="button" class="mi-inline-btn" data-dec="cols">−</button><span data-val="cols">${show(cols)}</span><button type="button" class="mi-inline-btn" data-inc="cols">+</button></span></div>
        <div class="ws-item" data-grid="rows"><span class="mi-ic">${ICONS.rows}</span>Rows
          <span class="mi-right"><button type="button" class="mi-inline-btn" data-dec="rows">−</button><span data-val="rows">${show(rows)}</span><button type="button" class="mi-inline-btn" data-inc="rows">+</button></span></div>
        <div class="ws-item" data-act="grid-auto"><span class="mi-ic">${ICONS.refresh}</span>Reset to Auto</div>`;
      const paint = () => {
        fly.querySelector('[data-val=cols]').textContent = show(cols);
        fly.querySelector('[data-val=rows]').textContent = show(rows);
      };
      const save = async () => { await DB.updateCollection(col.id, { bookmarkCols: cols, bookmarkRows: rows }); };
      fly.addEventListener('click', async (e) => {
        const dec = e.target.closest('[data-dec]'), inc = e.target.closest('[data-inc]');
        e.stopPropagation();
        if (dec || inc) {
          const key = (dec || inc).dataset.dec || (dec || inc).dataset.inc;
          const cur = key === 'cols' ? cols : rows;
          const next = inc ? (cur === 0 ? 2 : Math.min(12, cur + 1)) : (cur <= 1 ? 0 : cur - 1);
          if (key === 'cols') cols = next; else rows = next;
          paint(); await save(); return;
        }
        if (e.target.closest('[data-act=grid-auto]')) { cols = 0; rows = 0; await save(); closeAll(); await reload(); }
      });
      paint();
    });
  }

  /* "Sort ›": how the bookmarks in this collection are ordered. */
  function sortMenuItemsHtml(col) {
    return flyoutRowHtml('sort', ICONS.sort, 'Sort', sortModeLabel(col.sortMode));
  }
  function wireSortMenuItems(menu, col, close) {
    wireChoiceFlyout(menu, 'sort', 'Sort by', ['manual', 'alpha', 'newest', 'oldest'].map(id => ({ id, label: sortModeLabel(id) })),
      ['alpha', 'newest', 'oldest'].includes(col.sortMode) ? col.sortMode : 'manual', async (id) => {
        await DB.setCollectionSortMode(col.id, id);
        await reload();
        toast(`Sorted: ${sortModeLabel(id)}`);
      }, close);
  }

  /* Collection header icon: custom SVG (uploaded/pasted) wins, then the
     chosen preset, then the default layers icon. */
  function collectionIconPresets() {
    return ['layers', 'folder', 'globe', 'link', 'star', 'heart', 'home', 'briefcase', 'archive', 'clock', 'notes', 'calendar', 'search', 'settings', 'palette', 'tag', 'pin', 'download', 'monitor', 'music', 'film', 'gamepad', 'code', 'mail', 'bookmark', 'image', 'grid', 'list', 'newspaper', 'camera', 'coffee', 'bookOpen', 'shoppingCart', 'wallet', 'graduationCap', 'plane', 'trophy', 'rss', 'zap', 'lightbulb', 'utensils']
      .filter(n => ICONS[n]);
  }
  /* The collection's accent: its widget tint boosted to the brightest/
     most vibrant variant, or plain white when it has no tint. Used for the
     header icon (custom SVGs are recoloured to it at render, presets via
     CSS currentColor) and the collection name text. */
  function collectionAccentHex(col, w) {
    const vibrant = w && w.tintColor && CU ? CU.vibrant(w.tintColor) : null;
    return vibrant || '#ffffff';
  }
  function collectionIconHtml(col, accentHex) {
    const svg = col && typeof col.customIcon === 'string' ? col.customIcon.trim() : '';
    if (svg && /<svg[\s>]/i.test(svg)) {
      const painted = accentHex && CU ? CU.recolorSvg(svg, accentHex) : svg;
      return `<img class="collection-custom-icon" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(painted)}" alt="">`;
    }
    return ICONS[col && ICONS[col.iconName] ? col.iconName : 'layers'] || ICONS.layers;
  }

  function renderCollectionWidget(w) {
    const col = STATE.collections[w.collectionId];
    if (!col) return el('div');
    const bms = bookmarksForCollection(col.id);
    const viewMode = col.viewMode || DB.settingsOf(STATE).viewMode;
    const titleHtml = `
      <span class="widget-title" title="${escapeHtml(col.name)}">${escapeHtml(col.name)}</span>
      ${col.pinned ? `<span class="collection-pin-ic">${ICONS.pin}</span>` : ''}
      <button class="widget-add-btn" data-act="add" title="Add a bookmark">${ICONS.plus}</button>`;
    const accentHex = collectionAccentHex(col, w);
    const { card, header, content } = widgetShell(w, collectionIconHtml(col, accentHex), titleHtml);
    if (accentHex) card.style.setProperty('--collection-accent', accentHex);
    card.classList.toggle('pinned', !!col.pinned);
    header.querySelector('[data-act=add]').onclick = (e) => { e.stopPropagation(); openBookmarkModal(null, col.id); };
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openCollectionMenu(col, e.currentTarget.getBoundingClientRect()); };
    card.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.widget-menu-btn') || e.target.closest('.widget-add-btn')) return; // those already do their own thing
      e.preventDefault();
      e.stopPropagation();
      openCollectionMenu(col, { left: e.clientX, top: e.clientY, bottom: e.clientY, height: 0, width: 0 });
    });

    const body = el('div', 'widget-body');
    const listWrap = el('div', 'bookmarks-list' + (viewMode === 'grid' && bms.length ? ' view-grid' : '') + (!bms.length ? ' is-empty' : ''));
    if (!bms.length) listWrap.appendChild(el('div', 'empty-collection-hint', 'Drop tabs here, or add a bookmark'));
    bms.forEach(bm => listWrap.appendChild(renderBookmark(bm, viewMode, w.tintColor, col, listWrap)));

    body.appendChild(listWrap);
    content.appendChild(body);

    wireCollectionDropZone(card, col, listWrap);
    return card;
  }

  function renderBrowserDataWidget(w, opts) {
    /* Renders live browser data (Most visited / History) in the exact same
       card + bookmark list/tile layout a real collection uses, so they read
       and behave like ordinary collection widgets. opts.fetch(done) supplies
       [{title, url, favicon, _i}]; items honor the global view mode and the
       widget's row count. */
    const viewMode = DB.settingsOf(STATE).viewMode || 'grid';
    const shownCount = opts.count || w.count || 8;
    const metaFor = opts.meta || (() => '');
    const listEl = el('div', 'bookmarks-list is-empty');
    listEl.appendChild(el('div', 'empty-collection-hint', 'Loading…'));
    const titleHtml = `<span class="widget-title">${escapeHtml(opts.title || '')}</span>`;
    const { card, header, content } = widgetShell(w, opts.icon || ICONS.grid, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body');
    body.appendChild(listEl);
    content.appendChild(body);
    opts.fetch((items) => {
      items = (items || []).slice(0, shownCount);
      listEl.innerHTML = '';
      listEl.classList.toggle('view-grid', viewMode === 'grid' && items.length > 0);
      listEl.classList.toggle('is-empty', !items.length);
      if (!items.length) {
        listEl.appendChild(el('div', 'empty-collection-hint', opts.emptyText || 'Nothing here yet'));
        return;
      }
      items.forEach(item => listEl.appendChild(renderVirtualBookmark({
        id: 'vbm-' + w.id + (item._i !== undefined ? '-' + item._i : '-' + Math.random().toString(36).slice(2)),
        title: item.title || hostnameOf(item.url) || item.url,
        url: item.url,
        favicon: item.favicon || '',
        meta: metaFor(item)
      }, viewMode)));
      layoutTileGrids();
    });
    return card;
  }

  function renderNotesWidget(w) {
    const titleHtml = `<span class="widget-title">Notes</span>`;
    const { card, header, content } = widgetShell(w, ICONS.notes, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body notes-body');
    const ta = el('textarea', 'notes-textarea');
    ta.placeholder = 'Jot something down…';
    ta.value = w.text || '';
    let debounce;
    ta.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(async () => { await DB.updateWidget(w.id, { text: ta.value }); STATE = await DB.getState(); }, 400);
    });
    body.appendChild(ta);
    content.appendChild(body);
    return card;
  }

  function renderTodoWidget(w) {
    const titleHtml = `<span class="widget-title">To-Do</span>`;
    const { card, header, content } = widgetShell(w, ICONS.checkSquare, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body todo-body');
    const items = w.items || [];
    const listEl = el('div', 'todo-list');
    items.forEach(item => {
      const row = el('label', 'todo-item' + (item.done ? ' done' : ''));
      row.innerHTML = `
        <input type="checkbox" class="checkbox" ${item.done ? 'checked' : ''}>
        <span class="todo-text">${escapeHtml(item.text)}</span>
        <button type="button" class="todo-del" title="Delete to-do item">${ICONS.trash}</button>`;
      row.querySelector('input').onchange = async (e) => {
        const next = items.map(it => it.id === item.id ? { ...it, done: e.target.checked } : it);
        await DB.updateWidget(w.id, { items: next });
        await reload();
      };
      row.querySelector('.todo-del').onclick = async (e) => {
        e.preventDefault();
        const next = items.filter(it => it.id !== item.id);
        await DB.updateWidget(w.id, { items: next });
        await reload();
      };
      listEl.appendChild(row);
    });
    body.appendChild(listEl);

    const addRow = el('div', 'todo-add-row');
    const input = el('input');
    input.type = 'text'; input.placeholder = 'Add an item…';
    const addBtn = el('button', 'mini-btn', '+');
    const submit = async () => {
      const text = input.value.trim();
      if (!text) return;
      const next = items.concat([{ id: DB.uid(), text, done: false }]);
      await DB.updateWidget(w.id, { items: next });
      await reload();
    };
    addBtn.onclick = submit;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    addRow.appendChild(input); addRow.appendChild(addBtn);
    body.appendChild(addRow);
    content.appendChild(body);
    return card;
  }

  const CLOCK_TZ_PRESETS = [
    'UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
    'America/Toronto', 'America/Mexico_City', 'America/Sao_Paulo',
    'Europe/London', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid', 'Europe/Rome',
    'Europe/Moscow', 'Europe/Istanbul', 'Africa/Cairo', 'Africa/Lagos',
    'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok',
    'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul',
    'Australia/Sydney', 'Australia/Melbourne', 'Pacific/Auckland'
  ];

  function renderClockWidget(w) {
    const titleHtml = `<span class="widget-title">Clock</span>`;
    const { card, header, content } = widgetShell(w, ICONS.clock, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body clock-body');
    body.innerHTML = `<div class="clock-time" data-clock-time></div><div class="clock-date" data-clock-date></div><div class="clock-tz" data-clock-tz></div>`;
    content.appendChild(body);
    updateClockNode(card, w.format || '24', w.timezone || '');
    return card;
  }

  function updateClockNode(card, format, timezone) {
    const now = new Date();
    const timeEl = card.querySelector('[data-clock-time]');
    const dateEl = card.querySelector('[data-clock-date]');
    const tzEl = card.querySelector('[data-clock-tz]');
    if (!timeEl) return;
    const tzOpts = timezone ? { timeZone: timezone } : {};
    try {
      timeEl.textContent = now.toLocaleTimeString([], Object.assign(tzOpts, format === '12' ? { hour: 'numeric', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit', hour12: false }));
      dateEl.textContent = now.toLocaleDateString([], Object.assign({}, tzOpts, { weekday: 'long', month: 'long', day: 'numeric' }));
      if (tzEl) tzEl.textContent = timezone || '';
    } catch {
      timeEl.textContent = now.toLocaleTimeString([], format === '12' ? { hour: 'numeric', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit', hour12: false });
      dateEl.textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
      if (tzEl) tzEl.textContent = '';
    }
  }
  function updateClockWidgets() {
    $$('.widget[data-span] .clock-body').forEach(body => {
      const card = body.closest('.widget');
      const w = STATE.widgets[card.dataset.widgetId];
      updateClockNode(card, w ? (w.format || '24') : '24', w ? (w.timezone || '') : '');
    });
  }

  function openClockTzModal(w) {
    const body = `
      <h2>Clock timezone</h2>
      <p class="hint-text">Pick a timezone, or leave empty to use your local time. Example: America/New_York, Europe/Berlin, Asia/Tokyo, UTC.</p>
      <div class="field"><label>Timezone</label><input type="text" id="mctz-tz" list="mctz-list" value="${escapeHtml(w.timezone || '')}" placeholder="e.g. Europe/Berlin"><datalist id="mctz-list">${CLOCK_TZ_PRESETS.map(t => `<option value="${t}">`).join('')}</datalist></div>
      <div class="modal-actions">
        <button id="mctz-cancel" class="mini-btn">Cancel</button>
        <button id="mctz-save" class="primary-btn">Save</button>
      </div>`;
    openModal(body, () => {
      $('#mctz-cancel').onclick = closeModal;
      $('#mctz-save').onclick = async () => {
        await DB.updateWidget(w.id, { timezone: $('#mctz-tz').value.trim() });
        await reload(); closeModal();
      };
    });
  }

  /* ---- Most visited: chrome.topSites hits the browser's most-visited list.
     Rendered as a normal collection widget (shared bookmark layout, open /
     copy / drag-to-save behavior). ---- */
  function renderTopSitesWidget(w) {
    return renderBrowserDataWidget(w, {
      title: 'Most visited', icon: ICONS.grid, emptyText: 'No top sites yet',
      fetch: (done) => {
        const finish = (sites) => done((sites || []).map((s, i) => ({ title: s.title || hostnameOf(s.url) || s.url, url: s.url, favicon: s.favicon || '', _i: i })));
        const api = chrome.topSites;
        if (!api || !api.get) { done([]); return; }
        try {
          // Firefox: pass {newtab:true} so the list matches the real
          // new-tab page (its default can come back empty). Chrome's
          // topSites.get is callback-only and takes no options.
          const isFx = (chrome.runtime && chrome.runtime.getURL('t').indexOf('moz-extension://') === 0);
          const opts = isFx ? { newtab: true, limit: Math.max(w.count || 8, 12) } : undefined;
          const p = api.get(opts);
          if (p && typeof p.then === 'function') p.then(finish, () => done([]));
          else api.get(finish);
        } catch (e) { done([]); }
      }
    });
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0, v = bytes;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
  }
  function formatRelTime(ts) {
    if (!ts) return '';
    const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }

  /* ---- Recent downloads: chrome.downloads lists the browser's recent
     completed downloads. Rows open the file (or reveal it in the download
     manager via the folder button). Fresh data on each render, like the
     Most visited widget. ---- */
  function renderDownloadsWidget(w) {
    const titleHtml = `<span class="widget-title">Downloads</span>`;
    const { card, header, content } = widgetShell(w, ICONS.download, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body bs-body');
    const list = el('div', 'bs-list');
    body.appendChild(list);
    const fill = (data) => {
      list.innerHTML = '';
      const items = (data && data.downloads) || [];
      if (!items.length) { body.appendChild(el('div', 'empty-collection-hint', 'No downloads yet')); return; }
      items.forEach(d => {
        const name = d.filename ? d.filename.split('/').pop() : hostnameOf(d.url);
        const row = el('div', 'bs-item');
        row.innerHTML = `
          ${favImg(d.url, '', 'favicon')}
          <span class="bs-title" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
          <span class="bs-meta">${formatBytes(d.size)}${d.endTime ? ' · ' + formatRelTime(new Date(d.endTime).getTime()) : ''}</span>`;
        row.addEventListener('click', (e) => {
          e.preventDefault();
          sendMsg('SHOW_DOWNLOAD', { id: d.id });
        });
        list.appendChild(row);
      });
    };
    sendMsg('GET_DOWNLOADS', { count: w.count || 8 }).then(fill, () => fill({ downloads: [] }));
    content.appendChild(body);
    return card;
  }


  /* ---- Browsing history: chrome.history shows pages visited recently.
     Rows are grouped by day (Today / Yesterday / weekday), show a relative
     visit time and visit count, mark pages typed into the address bar, and
     carry the same favicon/tile layout as a real collection. The ⋯ / right-
     click menu can open/copy the page, add it to a collection, inspect every
     visit (Details) or delete history back to the browser. ---- */
  function renderHistoryWidget(w) {
    const s = DB.settingsOf(STATE);
    const count = Math.max(1, Number(w.count || s.historyCount) || 10);
    const showTimes = s.historyShowTimes !== false;
    const viewMode = DB.settingsOf(STATE).viewMode || 'grid';
    const isTile = viewMode === 'grid';
    const titleHtml = `<span class="widget-title">History</span>`;
    const { card, header, content } = widgetShell(w, ICONS.rotateCcwClock, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body');
    const listWrap = el('div', 'bookmarks-list is-empty');
    listWrap.appendChild(el('div', 'empty-collection-hint', 'Loading…'));
    body.appendChild(listWrap);
    content.appendChild(body);
    const fill = (raw) => {
      const items = (raw || []).slice(0, count);
      listWrap.classList.toggle('view-grid', viewMode === 'grid' && items.length > 0);
      listWrap.classList.toggle('is-empty', !items.length);
      listWrap.innerHTML = '';
      if (!items.length) { listWrap.appendChild(el('div', 'empty-collection-hint', 'No browsing history yet')); return; }
      const n = new Date();
      const todayStart = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
      let lastKey = null;
      items.forEach((it, i) => {
        const t = it.lastVisitTime || 0;
        const key = t >= todayStart ? 'Today' : t >= todayStart - 86400000 ? 'Yesterday' : new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
        if (key !== lastKey) {
          listWrap.appendChild(el('div', 'hs-day-label', escapeHtml(key)));
          lastKey = key;
        }
        const fav = it.favIconUrl || '';
        const metaBits = [];
        if (showTimes && t) metaBits.push(formatRelTime(t));
        if (it.visitCount) metaBits.push(it.visitCount + (it.visitCount === 1 ? ' visit' : ' visits'));
        const metaStr = metaBits.join(' · ');
        const info = { url: it.url, title: it.title || it.url, favicon: fav, visitCount: it.visitCount || 0, typedCount: it.typedCount || 0, lastVisitTime: t };
        const item = el('div', isTile ? 'bookmark-tile hs-item' : 'bookmark-item hs-item');
        item.draggable = true;
        if (isTile) {
          item.innerHTML = `
            ${favImg(info.url, it.favIconUrl, 'bm-favicon')}
            <div class="bm-title" title="${escapeHtml(info.url)}">${escapeHtml(info.title)}</div>
            ${it.typedCount ? `<div class="hs-typed" title="Typed ${it.typedCount}x into the address bar"></div>` : ''}
            ${metaStr ? `<div class="bm-meta" title="${escapeHtml(metaStr)}">${escapeHtml(metaStr)}</div>` : ''}`;
        } else {
          item.innerHTML = `
            ${favImg(info.url, it.favIconUrl, 'bm-favicon')}
            <span class="bm-title" title="${escapeHtml(info.url)}">${escapeHtml(info.title)}</span>
            ${it.typedCount ? `<span class="hs-typed" title="Typed ${it.typedCount}x into the address bar"></span>` : ''}
            ${metaStr ? `<span class="bm-meta" title="${escapeHtml(metaStr)}">${escapeHtml(metaStr)}</span>` : ''}`;
        }
        item.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData('application/x-tdb-tab', JSON.stringify({ title: info.title, url: info.url, favIconUrl: fav }));
          item.classList.add('dragging');
          document.body.classList.add('dragging-tab');
        });
        item.addEventListener('dragend', () => {
          item.classList.remove('dragging');
          document.body.classList.remove('dragging-tab');
        });
        item.addEventListener('click', (e) => {
          e.preventDefault();
          openBookmarkUrl({ url: info.url });
        });
        item.addEventListener('contextmenu', (e) => {
          e.preventDefault(); e.stopPropagation();
          openHistoryMenu(info, { left: e.clientX, top: e.clientY, bottom: e.clientY, height: 0, width: 0 });
        });
        listWrap.appendChild(item);
      });
    };
    sendMsg('GET_HISTORY', { count: Math.max(count, 30), days: w.days || 1 })
      .then((data) => fill((data && data.history) || []), () => fill([]));
    return card;
  }

  /* ---- History entry context menu: open/copy/add-to-collection/Details.
     No destructive actions here — inspecting a page's visits is handled by
     the Details modal, which can forget the page via deleteUrl. ---- */
  function openHistoryMenu(info, rect) {
    const menu = el('div', 'dropdown-menu');
    menu.innerHTML = `
      <div class="ws-item" data-act="open"><span class="mi-ic">${ICONS.openAll}</span>Open</div>
      <div class="ws-item" data-act="opennew"><span class="mi-ic">${ICONS.externalWindow}</span>Open in a new tab</div>
      <div class="ws-item" data-act="copy"><span class="mi-ic">${ICONS.copy}</span>Copy link</div>
      <div class="ws-item" data-act="addcol"><span class="mi-ic">${ICONS.folderPlus}</span>Add to Collection…</div>
      <hr>
      <div class="ws-item" data-act="details"><span class="mi-ic">${ICONS.target}</span>Details<span class="mi-right">${ICONS.chevronRight}</span></div>`;
    const close = showDropdown(menu, rect, 240);
    menu.querySelector('[data-act=open]').onclick = () => { close(); openBookmarkUrl({ url: info.url }); };
    menu.querySelector('[data-act=opennew]').onclick = () => { close(); sendMsg('OPEN_URL', { url: info.url, forceNewTab: true }); };
    menu.querySelector('[data-act=copy]').onclick = async () => { close(); if (await copyTextToClipboard(info.url)) toast('Link copied'); else toast("Couldn't copy"); };
    menu.querySelector('[data-act=addcol]').onclick = (e) => { close(); openUrlAddToCollectionMenu({ title: info.title, url: info.url, favicon: info.favicon }, { left: e.clientX, top: e.clientY, bottom: e.clientY, height: 0, width: 0 }); };
    menu.querySelector('[data-act=details]').onclick = () => { close(); openHistoryDetailsModal(info); };
  }

  /* ---- History "Details" modal, rebuilt around the full chrome.history
     surface. Reads: getVisits (per-visit timeline + transition kinds) and
     two search calls — one reconciling this page's own counters, one scoped
     to its hostname for the "Site" tab. Writes: addUrl ("Remember") and
     deleteUrl ("Forget this page" / the per-page loop behind "Forget this
     site"). The onVisited / onVisitRemoved / onTitleChanged events keep an
     open modal live; the bulk clears don't exist anywhere in the UI. */
  const TRANSITION_LABELS = {
    link: 'Followed a link', typed: 'Typed into the address bar', reload: 'Reloaded',
    auto_bookmark: 'Opened from a bookmark', form_submit: 'Submitted a form',
    generated: 'Redirected', keyword: 'Opened from a search', keyword_generated: 'Redirected from a search',
    auto_subframe: 'Embedded (frame)', auto_toplevel: 'Opened automatically',
    manual_subframe: 'Navigated (frame)', embed: 'Embedded',
    start_page: 'Start-up page', anchor: 'Via an anchor link'
  };
  const TRANSITION_DOTS = {
    typed: 'typed', reload: 'reload', auto_bookmark: 'book',
    form_submit: 'form', generated: 'gen', keyword: 'kw', keyword_generated: 'kw',
    auto_toplevel: 'auto', link: 'link', start_page: 'start', anchor: 'anchor',
    auto_subframe: 'embed', embed: 'embed', manual_subframe: 'embed'
  };
  function transitionLabel(t) { return TRANSITION_LABELS[t] || 'Visited'; }
  function transitionDotClass(t) { return TRANSITION_DOTS[t] || 'other'; }
  // Row time is just the clock — the day grouping header already says which
// day a visit belongs to, so a per-row "Today · " prefix would just be noise.
  function formatVisitTime(ts) {
    if (!ts) return '';
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  function formatFullDate(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function dayGroupKey(ts) {
    const d = new Date(ts);
    const today = new Date().setHours(0, 0, 0, 0);
    const day = d.setHours(0, 0, 0, 0);
    if (day === today) return { label: 'Today', key: 'today' };
    if (day === today - 86400000) return { label: 'Yesterday', key: 'yesterday' };
    return { label: d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }), key: String(day) };
  }

  function openHistoryDetailsModal(info) {
    const fav = info.favicon || '';
    const host = hostnameOf(info.url);
    const MAX_VISITS = 60;
    const alive = { v: true };
    let refreshTimer = null;
    let lastDetails = null;

    const dispose = () => {
      alive.v = false;
      if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
      if (chrome.history && chrome.history.onVisited) {
        chrome.history.onVisited.removeListener(onVisited);
        chrome.history.onVisitRemoved.removeListener(onVisitRemoved);
        chrome.history.onTitleChanged.removeListener(onTitleChanged);
      }
    };
    function onVisited(item) { if (item && item.url === info.url) scheduleRefresh(); }
    function onVisitRemoved() { scheduleRefresh(); }
    function onTitleChanged(item) {
      if (!alive.v || !item || item.url !== info.url || !item.title) return;
      const t = $('#hdm-title');
      if (t) t.textContent = item.title;
    }
    function scheduleRefresh() {
      if (!alive.v) return;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { refreshTimer = null; load(); }, 280);
    }

    function setStat(id, text) { const n = document.getElementById(id); if (n) n.textContent = text; }

    function renderVisits(visits) {
      const panel = $('#hdm-panel-visits');
      if (!panel) return;
      panel.innerHTML = '';
      if (!visits.length) {
        panel.appendChild(el('div', 'hdm-empty', 'No visit records found. Visiting the page writes one.'));
        return;
      }
      const shown = visits.slice(-MAX_VISITS);
      const hidden = visits.length - shown.length;
      let lastKey = null;
      shown.forEach((v, i) => {
        const g = dayGroupKey(v.visitTime);
        if (g.key !== lastKey) { lastKey = g.key; panel.appendChild(el('div', 'hdm-day', escapeHtml(g.label))); }
        /* A day's last visit is not the list's last child — the next day header
           follows it — so it needs to be marked for the border rule. */
        const next = shown[i + 1];
        const moreFollow = hidden > 0 || (next && dayGroupKey(next.visitTime).key === g.key);
        const row = el('div', 'hdm-row' + (moreFollow ? '' : ' hdm-row-last'));
        row.innerHTML = `
          <span class="hdm-dot ${transitionDotClass(v.transition)}" title="${escapeHtml(transitionLabel(v.transition))}"></span>
          <span class="hdm-time">${escapeHtml(formatVisitTime(v.visitTime))}</span>
          <span class="hdm-trans">${escapeHtml(transitionLabel(v.transition))}</span>`;
        panel.appendChild(row);
      });
      if (hidden > 0) {
        panel.appendChild(el('div', 'hdm-day', `+ ${hidden} older visit${hidden === 1 ? '' : 's'} not shown`));
      }
    }

    function renderDomain(domain) {
      const panel = $('#hdm-panel-domain');
      if (!panel) return;
      panel.innerHTML = '';
      if (!domain || !domain.host) {
        panel.appendChild(el('div', 'hdm-empty', 'No site data found.'));
        return;
      }
      const sum = el('div', 'hdm-dsum');
      const bits = [];
      bits.push(`${domain.pageCount} page${domain.pageCount === 1 ? '' : 's'}`);
      bits.push(`${domain.totalVisits} visit${domain.totalVisits === 1 ? '' : 's'}`);
      if (domain.totalTyped) bits.push(`${domain.totalTyped} typed`);
      sum.innerHTML = `
        <div class="hdm-dsum-n">${escapeHtml(bits.join(' · '))}</div>
        <div class="hdm-dsum-s">${domain.firstVisit ? 'activity since ' + escapeHtml(formatFullDate(domain.firstVisit)) : ''}</div>`;
      panel.appendChild(sum);
      if (!domain.pages.length) {
        panel.appendChild(el('div', 'hdm-empty', 'Nothing else recorded on this site yet.'));
        return;
      }
      const list = el('div', 'hdm-dlist');
      domain.pages.forEach(p => {
        const r = el('div', 'hdm-drow');
        r.innerHTML = `
          ${favImg(p.url, p.favIconUrl, 'favicon')}
          <span class="hdm-drow-title" title="${escapeHtml(p.url)}">${escapeHtml(p.title || p.url)}</span>
          <span class="hdm-drow-meta">${p.visitCount} visit${p.visitCount === 1 ? '' : 's'}${p.typedCount ? ' · ' + p.typedCount + ' typed' : ''}</span>`;
        r.addEventListener('click', () => openBookmarkUrl({ url: p.url }));
        list.appendChild(r);
      });
      panel.appendChild(list);
      const forgetSite = $('#hdm-forget-site');
      if (forgetSite) {
        forgetSite.title = `Remove every page on ${domain.host} from your browsing history`;
        forgetSite.classList.remove('hidden');
      }
    }

    function fill(details) {
      if (!details || !details.ok) {
        const panel = $('#hdm-panel-visits');
        if (panel) panel.innerHTML = '<div class="hdm-empty">Couldn\'t read browser history.</div>';
        setStat('hdm-stat-visits', '—');
        setStat('hdm-stat-first', '—');
        setStat('hdm-stat-last', '—');
        return;
      }
      lastDetails = details;
      const page = details.page || {};
      const visits = details.visits || [];
      const domain = details.domain || null;
      if (page.title && page.title !== info.url) {
        const t = $('#hdm-title');
        if (t && (!info.title || info.title === info.url)) t.textContent = page.title;
      }
      if (page.favIconUrl) { const f = $('.hdm-fav'); if (f) f.src = page.favIconUrl; }
      // "typed" counts the typed transitions in the actual timeline rather than
      // trusting search's typedCount, which can report 0 for a visit whose
      // transition IS "typed" (they're tracked separately by the browser).
      const typedVisits = visits.filter(v => /typed/.test(v.transition || '')).length;
      setStat('hdm-stat-visits', String(page.visitCount != null ? page.visitCount : visits.length));
      setStat('hdm-stat-typed', String(typedVisits || '—'));
      setStat('hdm-stat-first', formatFullDate(visits.length ? visits[0].visitTime : page.lastVisitTime));
      setStat('hdm-stat-last', page.lastVisitTime ? formatRelTime(page.lastVisitTime) : '—');
      setStat('hdm-tab-visits-n', String(visits.length));
      setStat('hdm-tab-domain-n', domain ? String(domain.pageCount) : '0');
      renderVisits(visits);
      renderDomain(domain);
    }

    async function load() {
      if (!alive.v) return;
      const res = await sendMsg('GET_HISTORY_DETAILS', { url: info.url, title: info.title || '' });
      if (!alive.v) return;
      fill(res || { ok: false });
    }

    openModal(`
      <div class="hdm">
        <div class="hdm-head">
          ${favImg(info.url, fav, 'hdm-fav')}
          <div class="hdm-title-wrap">
            <h2 class="hdm-title" id="hdm-title" title="${escapeHtml(info.url)}">${escapeHtml(info.title || info.url)}</h2>
            <a class="hdm-host" href="${escapeHtml(info.url)}" target="_blank" rel="noopener">${escapeHtml(host)}</a>
          </div>
          <button class="icon-btn" id="hdm-close" title="Close"></button>
        </div>

        <div class="hdm-stats">
          <div class="hdm-stat"><span class="hdm-stat-n" id="hdm-stat-visits">…</span><span class="hdm-stat-l">visits</span></div>
          <div class="hdm-stat"><span class="hdm-stat-n" id="hdm-stat-typed">…</span><span class="hdm-stat-l">typed</span></div>
          <div class="hdm-stat"><span class="hdm-stat-n" id="hdm-stat-first">…</span><span class="hdm-stat-l">first seen</span></div>
          <div class="hdm-stat"><span class="hdm-stat-n" id="hdm-stat-last">…</span><span class="hdm-stat-l">last visit</span></div>
        </div>

        <div class="segmented hdm-tabs" role="tablist">
          <button class="hdm-tab active" id="hdm-tab-visits" role="tab" aria-selected="true">Visits <span class="hdm-tab-n" id="hdm-tab-visits-n"></span></button>
          <button class="hdm-tab" id="hdm-tab-domain" role="tab" aria-selected="false">Site <span class="hdm-tab-n" id="hdm-tab-domain-n"></span></button>
        </div>

        <div class="hdm-panel" id="hdm-panel-visits"><div class="hdm-empty">Loading visit records…</div></div>
        <div class="hdm-panel hidden" id="hdm-panel-domain"><div class="hdm-empty">Loading site activity…</div></div>
      </div>

      <div class="modal-actions">
        <div class="hdm-foot-group">
          <button class="mini-btn danger" id="hdm-forget"><span class="btn-ic-sm">${ICONS.trash}</span>Forget page</button>
          <button class="mini-btn danger hidden" id="hdm-forget-site"><span class="btn-ic-sm">${ICONS.trash}</span>Forget site</button>
        </div>
        <button class="mini-btn" id="hdm-cancel">Cancel</button>
      </div>`, () => {
      $('#hdm-close').innerHTML = icon('close');

      const switchTab = (which) => {
        $('#hdm-tab-visits').classList.toggle('active', which === 'visits');
        $('#hdm-tab-domain').classList.toggle('active', which === 'domain');
        $('#hdm-tab-visits').setAttribute('aria-selected', which === 'visits');
        $('#hdm-tab-domain').setAttribute('aria-selected', which === 'domain');
        $('#hdm-panel-visits').classList.toggle('hidden', which !== 'visits');
        $('#hdm-panel-domain').classList.toggle('hidden', which !== 'domain');
      };
      $('#hdm-tab-visits').onclick = () => switchTab('visits');
      $('#hdm-tab-domain').onclick = () => switchTab('domain');

      $('#hdm-close').onclick = () => { dispose(); closeModal(); };
      $('#hdm-cancel').onclick = () => { dispose(); closeModal(); };
      $('#hdm-forget').onclick = async () => {
        if (!(await uiConfirm('Remove this page from your browsing history? This forgets every visit.\n\nIt cannot be undone.', { title: 'Forget this page', okLabel: 'Forget page', danger: true }))) return;
        dispose();
        const res = await sendMsg('DELETE_HISTORY', { mode: 'url', url: info.url });
        closeModal();
        if (res && res.ok) {
          toast('Page removed from history');
          boardInvalidateForHistory();
        } else {
          toast("Couldn't remove that page");
        }
      };
      $('#hdm-forget-site').onclick = async () => {
        const domain = lastDetails && lastDetails.domain;
        if (!domain || !domain.pages || !domain.pages.length) return;
        const ok = await uiConfirm(`Remove every page on ${domain.host} from your browsing history?`, { title: `Forget ${domain.host}`, okLabel: 'Forget site', danger: true });
        dispose();
        if (!ok) return;
        let failed = 0;
        closeModal();
        for (const p of domain.pages) {
          const res = await sendMsg('DELETE_HISTORY', { mode: 'url', url: p.url });
          if (!(res && res.ok)) failed++;
        }
        if (failed) toast(`Removed ${domain.pages.length - failed} page${domain.pages.length - failed === 1 ? '' : 's'} (${failed} failed)`);
        else toast(`Forgot ${domain.pages.length} page${domain.pages.length === 1 ? '' : 's'} on ${domain.host}`);
        boardInvalidateForHistory();
      };

      // Keep the open modal in sync with the browser's history events.
      if (chrome.history && chrome.history.onVisited) {
        chrome.history.onVisited.addListener(onVisited);
        chrome.history.onVisitRemoved.addListener(onVisitRemoved);
        chrome.history.onTitleChanged.addListener(onTitleChanged);
      }
      // Backdrop click also cleans up the listeners.
      registerOverlayCloser('modal-overlay', () => { dispose(); closeModal(); });
      load();
    }, 'hdm-modal');
  }

  /* The History widget re-fetches on reload but reconciles cards by signature,
     so a page removed from history wouldn't leave. Wipe the board to force a
     fresh render (mirrors what the history widget menu does). */
  function boardInvalidateForHistory() {
    const board = $('#board');
    if (board) board.innerHTML = '';
    reload();
  }

  function openGenericWidgetMenu(w, anchorBtn) {
    const rect = anchorBtn.getBoundingClientRect();
    const menu = el('div', 'dropdown-menu');
    const WIDGET_LABELS = { notes: 'Notes', todo: 'To-Do', clock: 'Clock', topSites: 'Most visited', downloads: 'Downloads', history: 'History' };
    const wl = WIDGET_LABELS[w.type];
    const removeLabel = wl ? `Delete ${wl} widget` : 'Delete widget';
    let extra = '';
    if (w.type === 'clock') {
      extra = `<div class="ws-item" data-act="fmt"><span class="mi-ic">${ICONS.clock}</span>${(w.format || '24') === '24' ? 'Switch to 12-hour' : 'Switch to 24-hour'}</div><div class="ws-item" data-act="edittz"><span class="mi-ic">${ICONS.globe}</span>Change timezone…</div><hr>`;
    } else if (w.type === 'downloads' || w.type === 'history') {
      extra = `<div class="ws-item" data-act="refreshlist"><span class="mi-ic">${ICONS.refresh}</span>Refresh list</div><hr>`;
    }
    menu.innerHTML = menuSections(
      `${extra.replace(/<hr>\s*$/, '')}${tintMenuItemHtml()}`,
      sizeMenuItemsHtml(w),
      moveBoardMenuItemHtml(w),
      `<div class="ws-item" data-act="remove" data-danger><span class="mi-ic">${ICONS.trash}</span>${removeLabel}</div>`);
    const close = showDropdown(menu, rect, 200);
    const fmtBtn = menu.querySelector('[data-act=fmt]');
    if (fmtBtn) fmtBtn.onclick = async () => { close(); await DB.updateWidget(w.id, { format: (w.format || '24') === '24' ? '12' : '24' }); await reload(); };
    const editTzBtn = menu.querySelector('[data-act=edittz]');
    if (editTzBtn) editTzBtn.onclick = () => { close(); openClockTzModal(w); };
    wireSizeMenuItems(menu, w, close);
    wireMoveBoardMenuItem(menu, w, close, rect);
    wireTintMenuItem(menu, w, close);
    menu.querySelector('[data-act=remove]').onclick = async () => {
      close();
      await DB.deleteWidget(w.id);
      await reload();
    };
  }

  /* ---- ghost "drop a tab here to create a collection" tile ---- */
  function renderGhostWidget() {
    const ghost = el('div', 'widget-ghost');
    ghost.innerHTML = `<span class="ghost-ic">${ICONS.plus}</span><span>New collection</span>`;
    ghost.addEventListener('click', () => openCollectionModal());
    ghost.addEventListener('dragover', (e) => {
      const ok = e.dataTransfer.types.includes('application/x-tdb-tab') ||
                 e.dataTransfer.types.includes('application/x-tdb-bookmark');
      if (ok) { e.preventDefault(); ghost.classList.add('drag-over'); }
    });
    ghost.addEventListener('dragleave', () => ghost.classList.remove('drag-over'));
    ghost.addEventListener('drop', async (e) => {
      const tabData = e.dataTransfer.getData('application/x-tdb-tab');
      e.preventDefault();
      ghost.classList.remove('drag-over');
      if (tabData) {
        const tab = JSON.parse(tabData);
        const name = hostnameOf(tab.url) || 'New Collection';
        const col = await DB.createCollection(activeWorkspaceId(), name);
        await DB.createBookmark(col.id, activeWorkspaceId(), { title: tab.title, url: tab.url, favicon: tab.favIconUrl });
        toast(`Created "${col.name}"`);
        await reload();
        sendMsg('REBUILD_MENUS');
        return;
      }
      const bookmarkId = e.dataTransfer.getData('application/x-tdb-bookmark');
      if (bookmarkId) {
        const bm = STATE.bookmarks[bookmarkId];
        if (!bm) return;
        const name = hostnameOf(bm.url) || 'New Collection';
        const col = await DB.createCollection(activeWorkspaceId(), name);
        await DB.moveBookmarks([bookmarkId], col.id);
        toast(`Created "${col.name}"`);
        await reload();
        sendMsg('REBUILD_MENUS');
      }
    });
    return ghost;
  }

  /* ============ BOOKMARK DROP INDICATORS ============ */

  function clearBmDropIndicator() {
    if (bmDropIndicator) {
      if (bmDropIndicator.classList.contains('bookmark-item') || bmDropIndicator.classList.contains('bookmark-tile')) {
        bmDropIndicator.classList.remove('drop-before', 'drop-after');
      } else {
        bmDropIndicator.remove();
      }
      bmDropIndicator = null;
    }
  }

  function getDropIndex(e, item, viewMode) {
    const isGrid = viewMode === 'grid';
    if (isGrid) {
      const rect = item.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      return e.clientX < midX ? null : 'after';
    } else {
      return e.clientY < (item.getBoundingClientRect().top + item.getBoundingClientRect().height / 2) ? null : 'after';
    }
  }

  function showDropIndicator(e, item, viewMode) {
    if (viewMode === 'grid') {
      const rect = item.getBoundingClientRect();
      const before = e.clientX < rect.left + rect.width / 2;
      clearBmDropIndicator();
      bmDropIndicator = item;
      item.classList.add(before ? 'drop-before' : 'drop-after');
    } else {
      const rect = item.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      clearBmDropIndicator();
      const indicator = el('div', 'bm-drop-indicator horizontal');
      item.parentNode.insertBefore(indicator, before ? item : item.nextSibling);
      bmDropIndicator = indicator;
      return indicator;
    }
    return item;
  }

  function wireBookmarkItemDrop(item, bm, col, viewMode, listWrap) {
    item.addEventListener('dragover', (e) => {
      const hasBookmark = e.dataTransfer.types.includes('application/x-tdb-bookmark');
      const hasTab = e.dataTransfer.types.includes('application/x-tdb-tab');
      if (!hasBookmark && !hasTab) return;
      e.preventDefault();
      e.stopPropagation();
      showDropIndicator(e, item, viewMode);
    });

    item.addEventListener('drop', async (e) => {
      const tabData = e.dataTransfer.getData('application/x-tdb-tab');
      const bookmarkId = e.dataTransfer.getData('application/x-tdb-bookmark');
      if (!tabData && !bookmarkId) return;
      e.preventDefault();
      e.stopPropagation();
      const beforeOrAfter = getDropIndex(e, item, viewMode);
      clearBmDropIndicator();
      const idx = beforeOrAfter === 'after' ? Array.from(listWrap.querySelectorAll('.bookmark-tile, .bookmark-item')).indexOf(item) + 1 : Array.from(listWrap.querySelectorAll('.bookmark-tile, .bookmark-item')).indexOf(item);
      if (tabData) {
        const tab = JSON.parse(tabData);
        const created = await addBookmarkSmart(col.id, activeWorkspaceId(), { title: tab.title, url: tab.url, favicon: tab.favIconUrl });
        if (created) {
          await DB.moveBookmarks([created.id], col.id, idx);
          toast(`Bookmarked to "${col.name}"`);
          await reload();
        }
      } else if (bookmarkId) {
        const ids = SELECTED.has(bookmarkId) && SELECTED.size > 1 ? Array.from(SELECTED) : [bookmarkId];
        const sameCol = ids.every(id => STATE.bookmarks[id] && STATE.bookmarks[id].collectionId === col.id);
        if (sameCol) {
          const bms = bookmarksForCollection(col.id).map(b => b.id);
          const others = bms.filter(id => !ids.includes(id));
          others.splice(Math.min(idx, others.length), 0, ...ids.filter(id => bms.includes(id)));
          await DB.reorderBookmarks(col.id, others);
        } else {
          await DB.moveBookmarks(ids, col.id, idx);
        }
        SELECTED.clear(); selectMode = false;
        await reload();
      }
    });
  }
