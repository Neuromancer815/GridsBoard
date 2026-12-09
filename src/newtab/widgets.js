  /* Widget-board rendering: workspace bar, the reconciled grid,
   widget renderers and the drag/resize/drop indicators. Pure classic script
   that composes with dashboard.js/bookmarks.js/palette.js/settings.js via the
   shared global scope — see index.html for load order. */
  /* ============ WORKSPACE BAR ============ */
  function renderWorkspaceBar() {
    const ws = STATE.workspaces[activeWorkspaceId()];
    if (!ws) return;
    $('#workspace-name').textContent = ws.name;

    const menu = $('#workspace-menu');
    const workspaces = Object.values(STATE.workspaces).sort((a, b) => a.order - b.order);
    let html = workspaces.map(w => `
      <div class="ws-item board-switcher-item${w.id === ws.id ? ' active' : ''}" data-workspace="${w.id}">
        <span class="board-switcher-label" style="flex:1">${escapeHtml(w.name)}</span>
        <button class="mi-inline-btn" data-rename="${w.id}" title="Rename">${ICONS.edit}</button>
        ${workspaces.length > 1 ? `<button class="mi-inline-btn" data-delete="${w.id}" title="Delete">${ICONS.trash}</button>` : ''}
      </div>`).join('');
    html += `<hr><button class="ws-add" data-act="new">+ New workspace</button>`;
    menu.innerHTML = html;

    $$('[data-workspace]', menu).forEach(row => {
      row.addEventListener('click', async (e) => {
        if (e.target.closest('[data-rename]') || e.target.closest('[data-delete]')) return;
        menu.classList.add('hidden');
        await DB.setActiveWorkspace(row.dataset.workspace);
        await reload();
      });
    });
    $$('[data-rename]', menu).forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation(); menu.classList.add('hidden');
        const w = STATE.workspaces[btn.dataset.rename];
        const name = await uiPrompt('Workspace name', w ? w.name : '', { okLabel: 'Save', label: 'Name', placeholder: 'Workspace name' });
        if (name) { await DB.updateWorkspace(btn.dataset.rename, { name }); await reload(); }
      };
    });
    $$('[data-delete]', menu).forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation(); menu.classList.add('hidden');
        const w = STATE.workspaces[btn.dataset.delete];
        if (await uiConfirm(`Delete workspace "${w ? w.name : ''}" and everything in it? This can't be undone.`, { title: 'Delete workspace', danger: true })) {
          await DB.deleteWorkspace(btn.dataset.delete);
          await reload();
        }
      };
    });
    menu.querySelector('[data-act=new]').onclick = () => { menu.classList.add('hidden'); openWorkspaceModal(); };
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
  const filterQueryFor = { collections: '', sessions: '' };
  let bmFilter = new Map(); // collectionId -> Set of bookmark ids to show while the filter box is active

  function boardViewVisibleWidgets(all) {
    return all;
  }

  function renderBoard() {
    $('#view-collections').classList.remove('hidden');
    $('#view-sessions').classList.add('hidden');
    renderBoardSwitcher();
    const board = $('#board');
    const focus = captureFocusState();
    // The filter box searches collection names AND the bookmarks inside them
    // (title, tags, site, URL, description, notes — same engine as the palette).
    // A collection whose name matches shows in full; one that only matches
    // through some of its bookmarks shows just those bookmarks.
    const q = filterQueryFor.collections.trim();
    bmFilter = new Map();
    const allWidgets = widgetsForActiveWS().filter(w => {
      if (!q) return true;
      if (w.type !== 'collection') return false; // widgets other than collections have nothing to match
      const col = STATE.collections[w.collectionId];
      if (!col) return false;
      if (BookmarkSearch.matches(q, { title: col.name })) return true;
      const hits = bookmarksForCollection(col.id).filter(b => BookmarkSearch.matches(q, b)).map(b => b.id);
      if (!hits.length) return false;
      bmFilter.set(col.id, new Set(hits));
      return true;
    });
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
      mix(col.name); mix(col.color); mix(col.pinned); mix(col.sortMode);
      mix(col.viewMode); mix(col.description); mix(col.syncSource); mix(DB.settingsOf(STATE).faviconSource);
      const only = bmFilter.get(col.id);
      for (const b of bookmarksForCollection(col.id)) {
        if (only && !only.has(b.id)) continue;
        mix(b.id); mix(b.title); mix(b.url); mix(b.order);
        mix(b.pinned); mix(b.tintColor); mix(b.visitTime || 0); mix(b.favicon);
        mix(b.description); mix(b.thumbAt || 0); mix(b.thumbMode);
        mix(SELECTED.has(b.id) ? 1 : 0);
      }
      mix(DB.settingsOf(STATE).showPreviews);
      return 'col:' + w.id + ':' + h + ':' + bookmarksForCollection(col.id).length + (only ? ':f' + only.size : '');
    }
    if (w.type === 'plugin') return pluginRenderSig(w); // ignores w.data so saving never reloads the iframe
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
    if (w.type === 'plugin') return renderPluginWidget(w); // sandboxed third-party widget (plugins.js)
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
      card.style.background = CU.mix(tintBaseColor(), w.tintColor, 0.16);
    }
    // Board widgets auto-flow (CSS packs them top-left with no empty gaps);
    // data-span/data-rowspan drive their size. No explicit grid cells.
    const header = el('div', 'widget-header');
    header.draggable = true;
    header.innerHTML = `
      <span class="widget-type-ic">${typeIcon}</span>
      ${titleHtml}
      ${headerExtrasHtml || ''}
      <button class="widget-menu-btn" data-act="menu">${ICONS.dots}</button>`;
    header.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-tdb-widget', w.id);
      header.classList.add('dragging');
    });
    header.addEventListener('dragend', () => header.classList.remove('dragging'));
    card.appendChild(header);
    wireWidgetReorderDropZone(card, w);
    wireWidgetResizeHandle(card, w);
    return { card, header };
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

  /* True drag-to-resize: grab a handle on a widget's edge (right = width,
     bottom = height, corner = both) and drag to change its grid span live,
     snapping to whole columns/rows. The menu's 1–N pickers still work too —
     this is just the direct-manipulation path. */
  function getBoardMetrics() {
    const boardEl = $('#board');
    const rect = boardEl.getBoundingClientRect();
    const style = getComputedStyle(boardEl);
    const gap = parseFloat(style.columnGap || style.gap) || 18;
    const cols = (DB.settingsOf(STATE).dashboard && DB.settingsOf(STATE).dashboard.columns) || 4;
    const colWidth = (rect.width - gap * (cols - 1)) / cols;
    return { cols, gap, colWidth };
  }
  function spanWidthPx(span, metrics) { return metrics.colWidth * span + metrics.gap * (span - 1); }

  function wireWidgetResizeHandle(card, w) {
    // right edge — column span
    const handleR = el('div', 'widget-resize-handle');
    handleR.title = 'Drag to resize width';
    // bottom edge — row span
    const handleB = el('div', 'widget-resize-handle-b');
    handleB.title = 'Drag to resize height';
    // bottom-right corner — both at once
    const handleC = el('div', 'widget-resize-handle-c');
    handleC.title = 'Drag to resize width & height';
    card.appendChild(handleR);
    card.appendChild(handleB);
    card.appendChild(handleC);

    function rowSpanPx(rows, rowH, gap) { return rowH * rows + gap * (rows - 1); }

    // liveSpan/liveRow live at this scope (not inside startResize) so that
    // applyLiveSize — a sibling function — can read and update them. Declaring
    // them inside startResize made applyLiveSize throw "liveSpan is not
    // defined", which silently killed resizing on every card.
    let liveSpan = 1;
    let liveRow = 1;

    function applyLiveSize() {
      card.dataset.span = String(liveSpan);
      card.dataset.rowspan = String(liveRow);
    }

    function startResize(e, axes) {
      e.preventDefault();
      e.stopPropagation();
      const metrics = getBoardMetrics();
      const startSpan = w.span || 1;
      const startRow = w.rowSpan || 1;
      const startX = e.clientX;
      const startY = e.clientY;
      const startWidthPx = spanWidthPx(startSpan, metrics);
      // Baseline single-row height: the card's own height split across its rows.
      const startRowPx = card.getBoundingClientRect().height / startRow;
      card.classList.add('resizing');
      liveSpan = startSpan;
      liveRow = startRow;

      const onMove = (ev) => {
        if (axes.x) {
          const deltaX = ev.clientX - startX;
          const candidateWidth = startWidthPx + deltaX;
          let span = Math.round((candidateWidth + metrics.gap) / (metrics.colWidth + metrics.gap));
          span = Math.max(1, Math.min(6, metrics.cols, span));
          if (span !== liveSpan) { liveSpan = span; applyLiveSize(); }
        }
        if (axes.y) {
          const deltaY = ev.clientY - startY;
          const cardHeight = rowSpanPx(startRow, startRowPx, metrics.gap) + deltaY;
          let row = Math.round((cardHeight + metrics.gap) / (startRowPx + metrics.gap));
          row = Math.max(1, Math.min(Math.max(4, metrics.cols), row));
          if (row !== liveRow) { liveRow = row; applyLiveSize(); }
        }
      };
      const onUp = async () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        card.classList.remove('resizing');
        liveSpan = liveSpan !== undefined ? liveSpan : startSpan;
        liveRow = liveRow !== undefined ? liveRow : startRow;
        applyLiveSize();
        const patch = {};
        if (liveSpan !== startSpan) patch.span = liveSpan;
        if (liveRow !== startRow) patch.rowSpan = liveRow;
        if (Object.keys(patch).length) { await DB.updateWidget(w.id, patch); await reload(); }
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    }

    handleR.addEventListener('mousedown', (e) => startResize(e, { x: true, y: false }));
    handleB.addEventListener('mousedown', (e) => startResize(e, { x: false, y: true }));
    handleC.addEventListener('mousedown', (e) => startResize(e, { x: true, y: true }));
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

  /* ---- Size ---------------------------------------------------------------------------------------
     "Size ›" opens a square grid (as many columns and rows as the Board width setting): hover
     highlights from the top-left corner to the cell under the pointer, like the table picker in
     Excel or Word, and one click sets width and height together. Only offered in the Grid view —
     Canvas resizes freely. */
  function sizePickerDims() {
    return Math.max(3, Math.min(6, (DB.settingsOf(STATE).dashboard && DB.settingsOf(STATE).dashboard.columns) || 4));
  }
  const widgetSizeOf = (w) => {
    const n = sizePickerDims();
    return { c: Math.min(n, Math.max(1, w.span || 1)), r: Math.min(n, Math.max(1, w.rowSpan || 1)) };
  };
  function sizeMenuItemsHtml(w) {
    const cur = widgetSizeOf(w);
    return flyoutRowHtml('size', ICONS.maximize, 'Size', `${cur.c} × ${cur.r}`);
  }
  function wireSizeMenuItems(menu, w, close) {
    const row = menu.querySelector('[data-sub=size]');
    if (!row) return;
    menu.__closeAll = close;
    attachFlyout(menu, row, (fly, closeAll) => {
      const n = sizePickerDims(), cur = widgetSizeOf(w);
      let cells = '';
      for (let r = 1; r <= n; r++) for (let c = 1; c <= n; c++) {
        cells += `<button type="button" data-c="${c}" data-r="${r}" class="${c <= cur.c && r <= cur.r ? 'cur' : ''}" tabindex="${c === cur.c && r === cur.r ? 0 : -1}" aria-label="${c} wide, ${r} high"></button>`;
      }
      fly.innerHTML = `<div class="ws-item-label size-label">Size<span class="size-readout" data-size-readout>${cur.c} × ${cur.r}</span></div>
        <div class="size-grid" role="group" aria-label="Widget size, columns by rows" style="--n:${n}">${cells}</div>`;
      const grid = fly.querySelector('.size-grid'), readout = fly.querySelector('[data-size-readout]');
      const btns = Array.from(grid.querySelectorAll('button'));
      const show = (hc, hr) => {
        btns.forEach(b => b.classList.toggle('hot', hc > 0 && +b.dataset.c <= hc && +b.dataset.r <= hr));
        readout.textContent = hc > 0 ? `${hc} × ${hr}` : `${cur.c} × ${cur.r}`;
      };
      grid.addEventListener('mouseover', (e) => { const b = e.target.closest('button'); if (b) show(+b.dataset.c, +b.dataset.r); });
      grid.addEventListener('mouseleave', () => { if (!grid.contains(document.activeElement)) show(0, 0); });
      grid.addEventListener('focusin', (e) => { const b = e.target.closest('button'); if (b) show(+b.dataset.c, +b.dataset.r); });
      grid.addEventListener('focusout', (e) => { if (!grid.contains(e.relatedTarget)) show(0, 0); });
      grid.addEventListener('keydown', (e) => {
        const b = e.target.closest('button');
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!b || !d) return;
        const c = +b.dataset.c + d[0], r = +b.dataset.r + d[1];
        if (c < 1) return;                                      // ← from the first column: the flyout's own handler closes it
        e.preventDefault(); e.stopPropagation();
        const next = btns.find(x => +x.dataset.c === Math.min(n, c) && +x.dataset.r === Math.max(1, Math.min(n, r)));
        btns.forEach(x => { x.tabIndex = x === next ? 0 : -1; });
        next.focus();
      });
      grid.addEventListener('click', async (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        e.stopPropagation();
        closeAll();
        await DB.updateWidget(w.id, { span: +b.dataset.c, rowSpan: +b.dataset.r });
        await reload();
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

  function wireWidgetReorderDropZone(card, w) {
    card.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('application/x-tdb-widget')) {
        e.preventDefault();
        card.classList.add('drag-over');
      }
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', async (e) => {
      card.classList.remove('drag-over');
      const draggedId = e.dataTransfer.getData('application/x-tdb-widget');
      if (!draggedId || draggedId === w.id) return;
      e.preventDefault();
      e.stopPropagation();
      const ordered = widgetsForActiveWS().map(x => x.id);
      const from = ordered.indexOf(draggedId);
      const to = ordered.indexOf(w.id);
      if (from < 0 || to < 0) return;
      ordered.splice(from, 1);
      ordered.splice(to, 0, draggedId);
      await DB.reorderWidgets(ordered);
      await reload();
    });
  }

  function renderCollectionWidget(w) {
    const col = STATE.collections[w.collectionId];
    if (!col) return el('div');
    const only = bmFilter.get(col.id);
    const bms = bookmarksForCollection(col.id).filter(b => !only || only.has(b.id));
    const viewMode = col.viewMode || DB.settingsOf(STATE).viewMode;
    const titleHtml = `
      <span class="widget-title" title="${escapeHtml(col.name)}">${escapeHtml(col.name)}</span>
      ${col.pinned ? `<span class="collection-pin-ic">${ICONS.pin}</span>` : ''}
      <button class="widget-add-btn" data-act="add" title="Add a bookmark">${ICONS.plus}</button>`;
    const { card, header } = widgetShell(w, ICONS.layers, titleHtml);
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
    card.appendChild(body);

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
    const { card, header } = widgetShell(w, opts.icon || ICONS.grid, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body');
    body.appendChild(listEl);
    card.appendChild(body);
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
    });
    return card;
  }

  function renderNotesWidget(w) {
    const titleHtml = `<span class="widget-title">Notes</span>`;
    const { card, header } = widgetShell(w, ICONS.notes, titleHtml);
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
    card.appendChild(body);
    return card;
  }

  function renderTodoWidget(w) {
    const titleHtml = `<span class="widget-title">To-Do</span>`;
    const { card, header } = widgetShell(w, ICONS.checkSquare, titleHtml);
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
    card.appendChild(body);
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
    const { card, header } = widgetShell(w, ICONS.clock, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body clock-body');
    body.innerHTML = `<div class="clock-time" data-clock-time></div><div class="clock-date" data-clock-date></div><div class="clock-tz" data-clock-tz></div>`;
    card.appendChild(body);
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
    const { card, header } = widgetShell(w, ICONS.download, titleHtml);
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
    card.appendChild(body);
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
    const { card, header } = widgetShell(w, ICONS.rotateCcwClock, titleHtml);
    header.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); openGenericWidgetMenu(w, e.currentTarget); };
    const body = el('div', 'widget-body');
    const listWrap = el('div', 'bookmarks-list is-empty');
    listWrap.appendChild(el('div', 'empty-collection-hint', 'Loading…'));
    body.appendChild(listWrap);
    card.appendChild(body);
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
