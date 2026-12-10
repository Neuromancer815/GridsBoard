  /* Bookmarks, selection/bulk actions, nav and the
   add-widget flow. Composes with the other newtab modules via the shared
   global scope (see index.html). */
  /* ============ BOOKMARKS ============ */
  function openBookmarkUrl(bm) {
    sendMsg('OPEN_URL', { url: bm.url });
  }

  /* ===== Custom SVG icons + self-hosted host detection =====
     A bookmark may carry customIcon: raw <svg>…</svg> markup (set in Edit
     details). It is rendered as an <img> data: URI so its scripts can never
     execute, and it wins over the site favicon everywhere. */
  function customIconSrc(bm) {
    const v = bm && typeof bm.customIcon === 'string' ? bm.customIcon.trim() : '';
    if (!v) return '';
    if (/^data:image\//i.test(v) || /^https?:\/\//i.test(v)) return v;
    if (/<svg[\s>]/i.test(v)) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(v);
    return '';
  }
  function bookmarkIconHtml(bm, cls) {
    const stored = bm.favicon && Favicons.usable(bm.favicon) ? bm.favicon : '';
    const src = customIconSrc(bm);
    if (src) return `<img class="${escapeHtml(cls || 'bm-favicon')}" src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async" data-fav-url="${escapeHtml(bm.url || '')}" data-fav-stored="${escapeHtml(stored)}" data-fav-step="0">`;
    // Private/LAN hosts in normal tiles + rows too: public providers can't
    // reach them and may answer a generic globe, so start from the site's
    // own icon and skip providers in the fallback chain. data-fav-host is
    // kept here (unlike icon-only) so a refetch can swap in the cached icon.
    if (isPrivateIconHost(bm.url)) {
      let iconSrc = stored;
      if (!iconSrc) { try { iconSrc = new URL(bm.url).origin + '/favicon.ico'; } catch (e) { iconSrc = ''; } }
      if (iconSrc) {
        const host = Favicons.hostOf(bm.url);
        return `<img class="${escapeHtml(cls || 'bm-favicon')}" src="${escapeHtml(iconSrc)}" alt="" loading="lazy" decoding="async" data-fav-url="${escapeHtml(bm.url || '')}" data-fav-stored="${escapeHtml(stored)}" data-fav-step="0" data-fav-skip-providers="1"${host ? ` data-fav-host="${escapeHtml(host)}"` : ''}>`;
      }
    }
    return favImg(bm.url, bm.favicon, cls);
  }
  /* Validate/normalize custom-icon textarea input. Accepts raw SVG markup
     or a data:image/svg+xml URI (decoded back to markup). */
  function parseCustomIconInput(raw) {
    let v = String(raw || '').trim();
    if (!v) return { value: null };
    if (/^data:image\/svg\+xml/i.test(v)) {
      const comma = v.indexOf(',');
      if (comma < 0) return { error: 'That SVG data URI is malformed' };
      try { v = (/;base64,/i.test(v.slice(0, comma)) ? atob(v.slice(comma + 1)) : decodeURIComponent(v.slice(comma + 1))).trim(); }
      catch (e) { return { error: 'That SVG data URI could not be decoded' }; }
      if (!v) return { value: null };
    }
    if (v.length > 131072) return { error: 'Custom SVG is too large (max 128 KB)' };
    if (!/<svg[\s>]/i.test(v.slice(0, 1000)) || !/<\/svg>\s*$/i.test(v)) return { error: 'Custom icon must be complete <svg>…</svg> markup' };
    if (/<script[\s>]|\son\w+\s*=|javascript:/i.test(v)) return { error: 'Custom SVG must not contain scripts, event handlers or javascript: URLs' };
    return { value: v };
  }
  /* LAN / private / intranet hosts: public favicon providers cannot reach
     them (and may return a generic globe with HTTP 200), so icon-only mode
     must use the site's own icon and skip providers in the fallback chain. */
  function isPrivateIconHost(url) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    if (!/^https?:$/.test(u.protocol)) return false;
    const h = (u.hostname || '').toLowerCase();
    if (!h) return false;
    if (h === 'localhost' || h === '::1' || h === '[::1]') return true;
    if (h.indexOf(':') !== -1) return true; // IPv6 literal (loopback/ULA/link-local)
    if (/\.(local|lan|home|internal|intranet|corp|ts\.net)$/.test(h)) return true;
    if (h.indexOf('.') === -1) return true; // single-label intranet hostname
    const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = +ipv4[1], b = +ipv4[2];
      return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
    }
    return false;
  }

  /* Virtual bookmarks: live browser data (Most visited, History) rendered
     through the same bookmark-item/tile look and open/copy behavior as a
     real collection, but with no store operations behind them. */
  async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }
  function openVirtualBookmarkMenu(bm, rect, titleEl) {
    const menu = el('div', 'dropdown-menu');
    menu.innerHTML = `
      <div class="ws-item" data-act="open"><span class="mi-ic">${ICONS.openAll}</span>Open</div>
      <div class="ws-item" data-act="opennew"><span class="mi-ic">${ICONS.externalWindow}</span>Open in a new tab</div>
      <div class="ws-item" data-act="copy"><span class="mi-ic">${ICONS.copy}</span>Copy link</div>`;
    const close = showDropdown(menu, rect, 200);
    menu.querySelector('[data-act=open]').onclick = () => { close(); openBookmarkUrl(bm); };
    menu.querySelector('[data-act=opennew]').onclick = () => { close(); sendMsg('OPEN_URL', { url: bm.url, forceNewTab: true }); };
    menu.querySelector('[data-act=copy]').onclick = async () => { close(); if (await copyTextToClipboard(bm.url)) toast('Link copied'); else toast("Couldn't copy"); };
  }
  function renderVirtualBookmark(bm, viewMode) {
    const isTile = viewMode === 'grid';
    const item = el('div', (isTile ? 'bookmark-tile' : 'bookmark-item'));
    item.dataset.bookmarkId = bm.id;
    item.draggable = true;
    const fav = bm.favicon || '';
    const metaHtml = bm.meta ? (isTile
      ? `<div class="bm-meta" title="${escapeHtml(bm.meta)}">${escapeHtml(bm.meta)}</div>`
      : `<span class="bm-meta" title="${escapeHtml(bm.meta)}">${escapeHtml(bm.meta)}</span>`) : '';
    if (isTile) {
      item.innerHTML = `
        <button class="bm-menu-btn" data-act="menu" title="Bookmark actions">${ICONS.dots}</button>
        ${favImg(bm.url, bm.favicon, 'bm-favicon')}
        <div class="bm-title" title="${escapeHtml(bm.title)}">${escapeHtml(bm.title)}</div>
        ${metaHtml}`;
    } else {
      item.innerHTML = `
        ${favImg(bm.url, bm.favicon, 'bm-favicon')}
        <span class="bm-title" title="${escapeHtml(bm.url)}">${escapeHtml(bm.title)}</span>
        ${metaHtml}
        <button class="bm-menu-btn" data-act="menu" title="Bookmark actions">${ICONS.dots}</button>`;
    }
    item.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-tdb-tab', JSON.stringify({ title: bm.title, url: bm.url, favIconUrl: fav }));
      item.classList.add('dragging');
      document.body.classList.add('dragging-tab');
    });
    item.addEventListener('dragend', () => {
      item.classList.remove('dragging');
      document.body.classList.remove('dragging-tab');
    });
    item.addEventListener('click', (e) => {
      const menuBtn = e.target.closest('[data-act=menu]');
      if (menuBtn) {
        e.preventDefault(); e.stopPropagation();
        openVirtualBookmarkMenu(bm, menuBtn.getBoundingClientRect(), item.querySelector('.bm-title'));
        return;
      }
      openBookmarkUrl(bm);
    });
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openVirtualBookmarkMenu(bm, { left: e.clientX, top: e.clientY, bottom: e.clientY, height: 0, width: 0 }, item.querySelector('.bm-title'));
    });
    return item;
  }

  function renderBookmark(bm, viewMode, colBg, col, listWrap) {
    const isTile = viewMode === 'grid';
    const item = el('div', (isTile ? 'bookmark-tile' : 'bookmark-item') + (SELECTED.has(bm.id) ? ' selected' : ''));
    item.draggable = true;
    item.dataset.bookmarkId = bm.id;
    if (col && listWrap) wireBookmarkItemDrop(item, bm, col, viewMode, listWrap);
    const tint = bm.tintColor || colBg;
    if (tint && CU) {
      if (isTile) {
        item.style.background = `color-mix(in srgb, ${tint} 14%, transparent)`;
      } else {
        const base = getComputedStyle(document.documentElement).getPropertyValue('--sub-alt-color').trim() || '#ffffff';
        item.style.background = CU.mix(base, tint, 0.18);
      }
    }
    if (SELECTED.has(bm.id)) {
      item.style.background = isTile
        ? `color-mix(in srgb, var(--main-color) 20%, var(--sub-alt-color))`
        : `color-mix(in srgb, var(--main-color) 20%, var(--bg-color))`;
    }
    // Tooltip: tile shows title (+ page description); rows show the URL (+ description).
    const tipBase = isTile ? bm.title : bm.url;
    const tipText = bm.description ? `${tipBase}\n\n${bm.description}` : tipBase;
    const tagsHtml = (bm.tags || []).slice(0, 2).map(t => `<span class="bm-tag">${escapeHtml(t)}</span>`).join('');
    // Browser-synced collections (History, Most visited) are data rows: they
    // get no visible ⋯ button — management lives in the right-click menu.
    const browserData = !!(col && col.syncSource);
    const menuHtml = browserData ? '' : `<button class="bm-menu-btn" data-act="menu" title="Bookmark actions">${ICONS.dots}</button>`;
    // Browser-synced collections store each entry's visit time; show it as a
    // small relative badge (honoring the "Show visit time" setting).
    const timeHtml = (bm.visitTime && DB.settingsOf(STATE).historyShowTimes !== false)
      ? (isTile
        ? `<div class="bm-meta" title="${escapeHtml(formatRelTime(bm.visitTime))}">${escapeHtml(formatRelTime(bm.visitTime))}</div>`
        : `<span class="bm-meta" title="${escapeHtml(formatRelTime(bm.visitTime))}">${escapeHtml(formatRelTime(bm.visitTime))}</span>`)
      : '';

    if (isTile) {
      const selectHtml = selectMode
        ? `<input type="checkbox" class="bm-select checkbox bm-select-tile" ${SELECTED.has(bm.id) ? 'checked' : ''}>`
        : (bm.pinned ? `<span class="bm-pin-ic">${ICONS.pin}</span>` : '');
      const posterUrl = (steamArtwork(bm) || {}).url || tmdbPosterUrl(bm, 'w500');
      const iconOnly = !posterUrl && col && col.iconOnly;
      const hasThumb = !posterUrl && !iconOnly && !!bm.thumbAt && bookmarkShowsPreview(bm);
      if (hasThumb) item.classList.add('has-thumb');
      if (posterUrl) item.title = tipText;
      // Icon-only source priority (all cases omit data-fav-host so the
      // <=64px download cache never downgrades the chosen icon; the shared
      // error handler still walks the fallback chain on failure):
      //  1. per-bookmark custom SVG (always scalable, never pixelates)
      //  2. private/LAN hosts: the site's own stored icon, else
      //     <origin>/favicon.ico — public providers can't reach these and
      //     may answer a generic globe, so they're skipped in the chain too
      //  3. stored scalable/large icons (SVG, apple-touch, 192+ hints)
      //  4. public sites: 128px provider (best available resolution; the
      //     default 16-32px chain pixelates when stretched to fill a slot)
      const customSrc = customIconSrc(bm);
      const privateHost = !customSrc && isPrivateIconHost(bm.url);
      const storedFav = bm.favicon && Favicons.usable(bm.favicon) ? bm.favicon : '';
      const storedLarge = !!storedFav && (/\.svg(\?|#|$)/i.test(storedFav) || /^data:image\/svg/i.test(storedFav) || /apple-touch-icon|icon[-_]?(\d{3,})/i.test(storedFav));
      let iconSrc = customSrc;
      if (!iconSrc && privateHost) {
        if (storedFav) iconSrc = storedFav;
        else { try { iconSrc = new URL(bm.url).origin + '/favicon.ico'; } catch (e) { iconSrc = ''; } }
      } else if (!iconSrc && storedLarge) {
        iconSrc = storedFav;
      } else if (!iconSrc) {
        const iconHost = hostnameOf(bm.url);
        iconSrc = iconHost
          ? `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encodeURIComponent('https://' + iconHost)}&size=128`
          : storedFav;
      }
      const iconHtml = iconSrc
        ? `<img class="bm-favicon bm-icononly" src="${escapeHtml(iconSrc)}" alt="" loading="lazy" decoding="async" data-fav-url="${escapeHtml(bm.url)}" data-fav-stored="${escapeHtml(storedFav)}" data-fav-step="0"${privateHost ? ' data-fav-skip-providers="1"' : ''}>`
        : favImg(bm.url, bm.favicon, 'bm-favicon bm-icononly');
      item.innerHTML = posterUrl
        ? `${selectHtml}${menuHtml}<img class="bm-poster" src="${escapeHtml(posterUrl)}" alt="" loading="lazy">`
        : iconOnly
          ? `${selectHtml}${menuHtml}${iconHtml}`
          : `
        ${selectHtml}
        ${menuHtml}
        ${hasThumb
          ? `<div class="bm-thumb-wrap"><img class="bm-thumb" data-thumb="${escapeHtml(bm.id)}" alt="" decoding="async">${bookmarkIconHtml(bm, 'bm-favicon')}</div>`
          : bookmarkIconHtml(bm, 'bm-favicon')}
        <div class="bm-title" title="${escapeHtml(tipText)}">${escapeHtml(bm.title)}</div>
        ${timeHtml}`;
    } else {
      item.innerHTML = `
        ${selectMode ? `<input type="checkbox" class="bm-select checkbox" ${SELECTED.has(bm.id) ? 'checked' : ''}>` : ''}
        ${bm.pinned ? `<span class="bm-pin-ic">${ICONS.pin}</span>` : ''}
        ${(steamArtwork(bm) || {}).url || tmdbPosterUrl(bm, 'w185') ? `<img class="bm-poster-list" src="${escapeHtml((steamArtwork(bm) || {}).url || tmdbPosterUrl(bm, 'w185'))}" alt="" loading="lazy">` : bookmarkIconHtml(bm, 'bm-favicon')}
        <span class="bm-title" title="${escapeHtml(tipText)}">${escapeHtml(bm.title)}</span>
        ${timeHtml}
        ${tagsHtml}
        ${menuHtml}`;
    }

    item.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-tdb-bookmark', bm.id);
      e.stopPropagation();
      item.classList.add('dragging');
      document.body.classList.add('dragging-tab');
    });
    item.addEventListener('dragend', () => {
      item.classList.remove('dragging');
      document.body.classList.remove('dragging-tab');
      clearBmDropIndicator();
    });

    item.addEventListener('click', async (e) => {
      const menuBtn = e.target.closest('[data-act=menu]');
      if (menuBtn) {
        e.preventDefault(); e.stopPropagation();
        openBookmarkMenu(bm, menuBtn.getBoundingClientRect(), item.querySelector('.bm-title'));
        return;
      }
      if (e.target.classList.contains('bm-select') || selectMode || e.shiftKey || e.metaKey || e.ctrlKey) {
        e.preventDefault();
        if (e.shiftKey && lastSelectedId && lastSelectedId !== bm.id && selectRange(item, lastSelectedId, bm.id)) return;
        toggleSelect(bm.id);
        return;
      }
      openBookmarkUrl(bm);
    });

    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openBookmarkMenu(bm, { left: e.clientX, top: e.clientY, bottom: e.clientY, height: 0, width: 0 }, item.querySelector('.bm-title'));
    });

    return item;
  }

  /* Should this bookmark's saved page preview be drawn? The per-bookmark
     choice (Edit details → Page preview) wins over the global "Show page
     previews" setting: 'show' / 'hide' override it, anything else follows it. */
  function bookmarkShowsPreview(bm) {
    if (bm.thumbMode === 'hide') return false;
    if (bm.thumbMode === 'show') return true;
    return DB.settingsOf(STATE).showPreviews !== false;
  }

  function openBookmarkMenu(bm, rect, titleEl) {
    const menu = el('div', 'dropdown-menu');
    menu.innerHTML = `
      ${SELECTED.size > 1 && SELECTED.has(bm.id) ? `<div class="ws-item" data-act="openselected"><span class="mi-ic">${ICONS.openAll}</span>Open ${SELECTED.size} selected</div>` : ''}
      <div class="ws-item" data-act="newwin"><span class="mi-ic">${ICONS.externalWindow}</span>Open in new window</div>
      <div class="ws-item" data-act="copy"><span class="mi-ic">${ICONS.copy}</span>Copy link</div>
      <hr>
      <div class="ws-item" data-act="rename"><span class="mi-ic">${ICONS.edit}</span>Rename</div>
      <div class="ws-item" data-act="editdetails"><span class="mi-ic">${ICONS.edit}</span>Edit details…</div>
      <div class="ws-item" data-act="tint"><span class="mi-ic">${ICONS.palette}</span>Background color…</div>
      <hr>
      <div class="ws-item" data-act="pin"><span class="mi-ic">${ICONS.pin}</span>${bm.pinned ? 'Unpin' : 'Pin to top'}</div>
      <div class="ws-item" data-act="dup"><span class="mi-ic">${ICONS.copyPlus}</span>Duplicate</div>
      <div class="ws-item" data-act="select"><span class="mi-ic">${SELECTED.has(bm.id) ? ICONS.check : ICONS.checkSquare}</span>${SELECTED.has(bm.id) ? 'Deselect bookmark' : 'Select bookmark'}${SELECTED.size > 1 ? ` (${SELECTED.size} selected)` : ''}</div>
      <div class="ws-item" data-act="refetch"><span class="mi-ic">${ICONS.refresh}</span>${SELECTED.size > 1 && SELECTED.has(bm.id) ? `Refetch page info (${SELECTED.size})` : 'Refetch page info'}</div>
      <div class="ws-item" data-act="tmdb"><span class="mi-ic">${ICONS.search}</span>${bm.tmdb ? 'Change TMDB poster…' : 'Find TMDB poster…'}</div>
      ${bm.tmdb ? `<div class="ws-item" data-act="tmdb-remove"><span class="mi-ic">${ICONS.close}</span>Remove TMDB poster</div>` : ''}
      <div class="ws-item" data-act="steam"><span class="mi-ic">${ICONS.search}</span>${bm.steam ? 'Change SteamGridDB artwork…' : 'Find SteamGridDB artwork…'}</div>
      ${bm.steam ? `<div class="ws-item" data-act="steam-remove"><span class="mi-ic">${ICONS.close}</span>Remove SteamGridDB artwork</div>` : ''}
      <hr>
      <div class="ws-item" data-act="delete" data-danger><span class="mi-ic">${ICONS.trash}</span>Delete</div>`;
    const close = showDropdown(menu, rect, 210);

    menu.querySelector('[data-act=rename]').onclick = () => { close(); if (titleEl) startInlineRename(bm, titleEl); };
    menu.querySelector('[data-act=editdetails]').onclick = () => { close(); openBookmarkModal(bm); };
    menu.querySelector('[data-act=pin]').onclick = async () => { close(); await DB.toggleBookmarkPin(bm.id); await reload(); };
    menu.querySelector('[data-act=tint]').onclick = () => {
      close();
      openTintPickerModal(bm.tintColor, async (color) => { await DB.updateBookmark(bm.id, { tintColor: color }); await reload(); });
    };
    menu.querySelector('[data-act=copy]').onclick = () => { close(); navigator.clipboard.writeText(bm.url); toast('Link copied'); };
    menu.querySelector('[data-act=newwin]').onclick = () => { close(); sendMsg('OPEN_URLS', { urls: [bm.url], newWindow: true }); };
    menu.querySelector('[data-act=dup]').onclick = async () => { close(); await DB.duplicateBookmark(bm.id); await reload(); };
    menu.querySelector('[data-act=select]').onclick = () => { close(); toggleSelect(bm.id); };
    // refetch asks for site access, which the browser only allows from a click handler — keep this call first.
    menu.querySelector('[data-act=refetch]').onclick = () => { close(); refetchBookmarkMeta(SELECTED.size > 1 && SELECTED.has(bm.id) ? Array.from(SELECTED) : [bm.id]); };
    const openSel = menu.querySelector('[data-act=openselected]');
    if (openSel) openSel.onclick = () => { close(); openSelectedBookmarks(false); };
    menu.querySelector('[data-act=tmdb]').onclick = () => { close(); openTmdbPicker(bm); };
    menu.querySelector('[data-act=steam]').onclick = () => { close(); openSteamGridPicker(bm); };
    const steamRemove = menu.querySelector('[data-act=steam-remove]');
    if (steamRemove) steamRemove.onclick = async () => { close(); await DB.updateBookmark(bm.id, { steam: null }); await reload(); toast('SteamGridDB artwork removed'); };
    const tmdbRemove = menu.querySelector('[data-act=tmdb-remove]');
    if (tmdbRemove) tmdbRemove.onclick = async () => { close(); await DB.updateBookmark(bm.id, { tmdb: null }); await reload(); toast('TMDB poster removed'); };
    menu.querySelector('[data-act=delete]').onclick = () => { close(); deleteBookmarksConfirmed([bm.id]); };
  }

  /* Turns a bookmark's title into an editable field in place — Enter or
     blur saves, Escape cancels. Avoids a dblclick-to-rename gesture since
     a single click on the title already navigates to the bookmark. */
  function startInlineRename(bm, titleEl) {
    if (!titleEl || titleEl.tagName === 'INPUT') return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'inline-rename-input';
    input.value = bm.title;
    titleEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const commit = async () => {
      if (done) return; done = true;
      const val = input.value.trim() || bm.url;
      if (val === bm.title) { restore(); return; }   // nothing changed: no data change means no re-render, so put the title back ourselves
      await DB.updateBookmark(bm.id, { title: val });
      await reload();
    };
    /* Put the original title element back in place of the input. Going through
       reload() is not enough for cancel/no-change: the board skips rebuilding
       a card whose data didn't change, which left the input stuck on screen. */
    const restore = () => { if (input.isConnected) input.replaceWith(titleEl); };
    const cancel = () => { if (done) return; done = true; restore(); };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();   // keep the global Escape handler (clears selection, closes panels) out of an inline edit
        cancel();
      }
    });
    input.addEventListener('blur', commit);
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('dragstart', (e) => e.stopPropagation());
  }

  function wireCollectionDropZone(card, col, listWrap) {
    card.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('application/x-tdb-widget')) return;
      e.preventDefault();
      card.classList.add('drag-over');
    });
    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) {
        card.classList.remove('drag-over');
        clearBmDropIndicator();
      }
    });
    card.addEventListener('drop', async (e) => {
      card.classList.remove('drag-over');
      if (e.target.closest('.bookmark-tile, .bookmark-item')) return; // handled by per-item drop
      const tabData = e.dataTransfer.getData('application/x-tdb-tab');
      const bookmarkId = e.dataTransfer.getData('application/x-tdb-bookmark');
      if (!tabData && !bookmarkId) return;
      e.preventDefault();
      clearBmDropIndicator();

      if (tabData) {
        const tab = JSON.parse(tabData);
        const created = await addBookmarkSmart(col.id, activeWorkspaceId(), { title: tab.title, url: tab.url, favicon: tab.favIconUrl });
        if (created) toast(`Bookmarked to "${col.name}"`);
      } else if (bookmarkId) {
        const ids = SELECTED.has(bookmarkId) && SELECTED.size > 1 ? Array.from(SELECTED) : [bookmarkId];
        await DB.moveBookmarks(ids, col.id);
        SELECTED.clear(); selectMode = false;
        await reload();
      }
    });
  }

  function sortModeLabel(mode) {
    return mode === 'alpha' ? 'A–Z' : mode === 'newest' ? 'Newest first' : mode === 'oldest' ? 'Oldest first' : 'Manual';
  }
  function applySortMode(bms, mode) {
    if (mode === 'alpha') return bms.slice().sort((a, b) => a.title.localeCompare(b.title));
    if (mode === 'newest') return bms.slice().sort((a, b) => b.createdAt - a.createdAt);
    if (mode === 'oldest') return bms.slice().sort((a, b) => a.createdAt - b.createdAt);
    return bms;
  }

  function openAllInCollection(col, newWindow) {
    const bms = applySortMode(bookmarksForCollection(col.id), col.sortMode);
    if (!bms.length) { toast('Nothing to open'); return; }
    sendMsg('OPEN_URLS', { urls: bms.map(b => b.url), newWindow });
  }

  function widgetForCollection(colId) {
    return Object.values(STATE.widgets || {}).find(w => w.type === 'collection' && w.collectionId === colId);
  }

  function openCollectionMenu(col, rect) {
    const menu = el('div', 'dropdown-menu');
    const w = widgetForCollection(col.id);

    menu.innerHTML = `
      <div class="ws-item" data-act="add"><span class="mi-ic">${ICONS.plus}</span>New bookmark here</div>
      <div class="ws-item" data-act="imp-pins"><span class="mi-ic">${ICONS.pin}</span>Import Firefox pins</div>
      <div class="ws-item" data-act="imp-browser"><span class="mi-ic">${ICONS.folder}</span>Import browser bookmarks…</div>
      <div class="ws-item" data-act="tmdb-all"><span class="mi-ic">${ICONS.search}</span>Match all with TMDB…</div>
      <div class="ws-item" data-act="steam-all"><span class="mi-ic">${ICONS.search}</span>Match all with SteamGridDB…</div>
      <div class="ws-item" data-act="select"><span class="mi-ic">${ICONS.checkSquare}</span>Select bookmarks</div>
      <hr>
      <div class="ws-item" data-act="openall"><span class="mi-ic">${ICONS.openAll}</span>Open all bookmarks</div>
      <div class="ws-item" data-act="openallwin"><span class="mi-ic">${ICONS.externalWindow}</span>Open all in new window</div>
      <div class="ws-item" data-act="copylinks"><span class="mi-ic">${ICONS.copy}</span>Copy all links</div>
      <div class="ws-item" data-act="copymd"><span class="mi-ic">${ICONS.clipboard}</span>Copy as Markdown list</div>
      <hr>
      <div class="ws-item" data-act="edit"><span class="mi-ic">${ICONS.edit}</span>Rename</div>
      <div class="ws-item" data-act="colicon"><span class="mi-ic">${ICONS.image}</span>Collection icon…</div>
      ${w ? tintMenuItemHtml() : ''}
      ${col.syncSource ? `<div class="ws-item" data-act="sync"><span class="mi-ic">${ICONS.refresh}</span>Sync from browser now</div>` : ''}
      <hr>
      ${sortMenuItemsHtml(col)}
      ${viewMenuItemsHtml(col)}
      <div class="ws-item" data-act="icononly"><span class="mi-ic">${ICONS.image}</span>Icons only</div>
      ${gridMenuItemsHtml(col)}
      ${w ? sizeMenuItemsHtml(w) : ''}
      <hr>
      <div class="ws-item" data-act="dup"><span class="mi-ic">${ICONS.copyPlus}</span>Duplicate collection</div>
      ${w ? moveBoardMenuItemHtml(w) : ''}
      <div class="ws-item" data-act="movews"><span class="mi-ic">${ICONS.folderInput}</span>Move to workspace…</div>
      <div class="ws-item" data-act="merge"><span class="mi-ic">${ICONS.layers}</span>Merge into…</div>
      <hr>
      <div class="ws-item" data-act="delete" data-danger><span class="mi-ic">${ICONS.trash}</span>Delete collection</div>`;
    const close = showDropdown(menu, rect, 230);
    if (w) wireSizeMenuItems(menu, w, close);
    if (w) wireMoveBoardMenuItem(menu, w, close, rect);
    if (w) wireTintMenuItem(menu, w, close);
    wireViewMenuItems(menu, col, close);
    wireGridMenuItems(menu, col, close);
    menu.querySelector('[data-act=icononly]').onclick = async () => { close(); await DB.updateCollection(col.id, { iconOnly: !col.iconOnly }); await reload(); };
    menu.querySelector('[data-act=add]').onclick = () => { close(); openBookmarkModal(null, col.id); };
    menu.querySelector('[data-act=imp-pins]').onclick = () => { close(); importFirefoxPinsInto(col); };
    menu.querySelector('[data-act=imp-browser]').onclick = () => { close(); openBookmarkImportPicker(col); };
    menu.querySelector('[data-act=tmdb-all]').onclick = () => { close(); matchCollectionTmdb(col); };
    menu.querySelector('[data-act=steam-all]').onclick = () => { close(); matchCollectionSteam(col); };
    menu.querySelector('[data-act=edit]').onclick = () => { close(); openRenameCollectionModal(col); };
    menu.querySelector('[data-act=colicon]').onclick = () => { close(); openCollectionIconModal(col); };
    menu.querySelector('[data-act=select]').onclick = () => { close(); selectMode = true; renderBoard(); };
    const syncItem = menu.querySelector('[data-act=sync]');
    if (syncItem) syncItem.onclick = async () => {
      close();
      toast('Syncing from browser…');
      const res = await sendMsg('SYNC_BROWSER_COLLECTIONS', {});
      await reload();
      toast((res && res.changed) ? `Synced ${res.changed} collection${res.changed === 1 ? '' : 's'}` : 'Collections are up to date');
    };
    menu.querySelector('[data-act=dup]').onclick = async () => { close(); await DB.duplicateCollection(col.id); await reload(); toast('Collection duplicated'); };
    menu.querySelector('[data-act=movews]').onclick = () => { close(); openMoveCollectionPicker(col); };
    menu.querySelector('[data-act=openall]').onclick = () => { close(); openAllInCollection(col, false); };
    menu.querySelector('[data-act=openallwin]').onclick = () => { close(); openAllInCollection(col, true); };
    menu.querySelector('[data-act=copylinks]').onclick = () => {
      close();
      const bms = bookmarksForCollection(col.id);
      navigator.clipboard.writeText(bms.map(b => b.url).join('\n')).then(() => toast(`Copied ${bms.length} link${bms.length === 1 ? '' : 's'}`));
    };
    menu.querySelector('[data-act=copymd]').onclick = () => {
      close();
      const bms = bookmarksForCollection(col.id);
      const md = bms.map(b => `- [${(b.title || b.url).replace(/[[\]]/g, '')}](${b.url})`).join('\n');
      navigator.clipboard.writeText(md).then(() => toast(`Copied "${col.name}" as Markdown`));
    };
    menu.querySelector('[data-act=merge]').onclick = () => { close(); openMergeCollectionPicker(col); };
    wireSortMenuItems(menu, col, close);
    menu.querySelector('[data-act=delete]').onclick = async () => {
      close();
      await DB.deleteCollection(col.id);
      toast(`Deleted "${col.name}"`);
      await reload();
      sendMsg('REBUILD_MENUS');
    };
  }

  function openMoveCollectionPicker(sourceCol) {
    const currentWsId = activeWorkspaceId();
    const wsList = Object.values(STATE.workspaces).sort((a, b) => a.order - b.order);
    const opts = wsList.map(ws => {
      const self = ws.id === currentWsId;
      return `<option value="${ws.id}"${self ? ' disabled' : ''}>${escapeHtml(ws.name)}${self ? ' (current)' : ''}</option>`;
    }).join('');
    const body = `
      <h2>Move "${escapeHtml(sourceCol.name)}"</h2>
      <p class="modal-subtitle">
        The collection and its bookmarks move to the workspace's board, and the dashboard switches to it.
      </p>
      <div class="field"><label>Move to</label>
        <select id="movews-target"><option value="__new__">＋ New workspace…</option>${opts}</select>
      </div>
      <div class="field" id="movews-name-field" style="display:none"><label>New workspace name</label><input type="text" id="movews-name" value="${escapeHtml(sourceCol.name)}"></div>
      <div class="modal-actions">
        <button id="movews-cancel" class="mini-btn">Cancel</button>
        <button id="movews-confirm" class="primary-btn">Move</button>
      </div>`;
    openModal(body, () => {
      const sel = $('#movews-target');
      const nameField = $('#movews-name-field');
      const nameInput = $('#movews-name');
      const toggleName = () => { nameField.style.display = sel.value === '__new__' ? 'block' : 'none'; };
      sel.addEventListener('change', toggleName);
      toggleName();
      $('#movews-cancel').onclick = closeModal;
      $('#movews-confirm').onclick = async () => {
        const targetWsId = sel.value;
        let wsName;
        if (targetWsId === '__new__') {
          wsName = (nameInput.value || '').trim();
          if (!wsName) return;
          const created = await DB.createWorkspace(wsName);
          await DB.moveCollectionToWorkspace(sourceCol.id, created.id);
        } else {
          await DB.moveCollectionToWorkspace(sourceCol.id, targetWsId);
        }
        closeModal();
        toast(`Moved "${sourceCol.name}"`);
        await reload();
        sendMsg('REBUILD_MENUS');
      };
    });
  }

  function openMergeCollectionPicker(sourceCol) {
    const targets = collectionsForActiveWS().filter(c => c.id !== sourceCol.id);
    if (!targets.length) { toast('No other collection to merge into'); return; }
    const body = `
      <h2>Merge "${escapeHtml(sourceCol.name)}"</h2>
      <p class="modal-subtitle">
        All bookmarks move into the collection you pick, then "${escapeHtml(sourceCol.name)}" is deleted.
      </p>
      <div class="field"><label>Merge into</label>
        <select id="merge-target">${targets.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}</select>
      </div>
      <div class="modal-actions">
        <button id="merge-cancel" class="mini-btn">Cancel</button>
        <button id="merge-confirm" class="primary-btn">Merge</button>
      </div>`;
    openModal(body, () => {
      $('#merge-cancel').onclick = closeModal;
      $('#merge-confirm').onclick = async () => {
        const targetId = $('#merge-target').value;
        const targetCol = STATE.collections[targetId];
        const bms = bookmarksForCollection(sourceCol.id);
        if (bms.length) await DB.moveBookmarks(bms.map(b => b.id), targetId);
        await DB.deleteCollection(sourceCol.id);
        closeModal();
        toast(`Merged into "${targetCol.name}"`);
        await reload();
        sendMsg('REBUILD_MENUS');
      };
    });
  }

  /* Collection-icon picker: preset grid + custom SVG upload/paste.
     Shared by the standalone "Collection icon…" modal and the
     New collection modal. wireCollectionIconPicker returns a getter for
     the current choice: { iconName, customIcon } or { error }. */
  function collectionIconPickerHtml(existing) {
    const presets = collectionIconPresets();
    const sel = existing && ICONS[existing.iconName] ? existing.iconName : 'layers';
    return `
      <div class="field"><label>Collection icon</label>
        <div class="custom-icon-row">
          <div class="custom-icon-preview" id="ci-preview" title="Preview"></div>
          <div class="custom-icon-actions">
            <button type="button" id="ci-upload" class="mini-btn">Upload .svg…</button>
            <button type="button" id="ci-default" class="mini-btn">Default</button>
            <input type="file" id="ci-file" accept=".svg,image/svg+xml" hidden>
          </div>
        </div>
        <div class="collection-icon-presets" id="ci-presets" role="radiogroup" aria-label="Preset collection icons">
          ${presets.map(n => `<button type="button" class="collection-icon-preset${n === sel ? ' selected' : ''}" data-preset="${escapeHtml(n)}" role="radio" aria-checked="${n === sel}" title="${escapeHtml(n)}" aria-label="${escapeHtml(n)}">${ICONS[n]}</button>`).join('')}
        </div>
        <textarea id="ci-custom" rows="3" spellcheck="false" placeholder="<svg xmlns=&quot;http://www.w3.org/2000/svg&quot; viewBox=&quot;0 0 24 24&quot;>…</svg>">${existing ? escapeHtml(existing.customIcon || '') : ''}</textarea>
        <div class="hint-text">Pick a preset, or upload/paste a custom SVG (max 128 KB) — a custom SVG wins over the preset, and its colours are automatically overwritten with this collection’s colour. “Default” resets to the layers icon.</div>
      </div>`;
  }
  function wireCollectionIconPicker(existing, baseColorFn) {
    // Preview paints a pasted/uploaded SVG in the collection's vibrant
    // accent so copied Lucide colours are visibly overwritten; the getter
    // still returns the raw parsed SVG and callers recolour it on save with
    // the final accent (vibrant widget tint, else white for no-tint).
    const previewAccent = () => {
      if (!baseColorFn || !CU) return null;
      const base = baseColorFn() || '';
      return base ? CU.vibrant(base) : '#ffffff';
    };
    let selectedPreset = existing && ICONS[existing.iconName] ? existing.iconName : 'layers';
    const ta = $('#ci-custom');
    const paintPresets = () => {
      $$('#ci-presets .collection-icon-preset').forEach(b => {
        const on = b.dataset.preset === selectedPreset && !ta.value.trim();
        b.classList.toggle('selected', on);
        b.setAttribute('aria-checked', String(on));
      });
    };
    const updatePreview = () => {
      const pv = $('#ci-preview');
      const parsed = parseCustomIconInput(ta.value);
      if (!ta.value.trim()) pv.innerHTML = ICONS[selectedPreset] || ICONS.layers;
      else if (parsed.error) pv.innerHTML = '<span class="custom-icon-invalid">Invalid SVG</span>';
      else { const acc = previewAccent(); pv.innerHTML = `<img src="${escapeHtml('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(acc ? CU.recolorSvg(parsed.value, acc) : parsed.value))}" alt="">`; }
      paintPresets();
    };
    ta.addEventListener('input', updatePreview);
    $$('#ci-presets .collection-icon-preset').forEach(b => {
      b.onclick = () => { selectedPreset = b.dataset.preset; ta.value = ''; updatePreview(); };
    });
    $('#ci-upload').onclick = () => $('#ci-file').click();
    $('#ci-file').addEventListener('change', async () => {
      const file = $('#ci-file').files && $('#ci-file').files[0];
      if (!file) return;
      if (file.size > 131072) { toast('SVG file is too large (max 128 KB)'); return; }
      try { ta.value = await file.text(); updatePreview(); }
      catch (e) { toast('Could not read that file'); }
    });
    $('#ci-default').onclick = () => { selectedPreset = 'layers'; ta.value = ''; updatePreview(); };
    updatePreview();
    return () => {
      const parsed = parseCustomIconInput(ta.value);
      if (parsed.error) return { error: parsed.error };
      if (parsed.value) return { iconName: null, customIcon: parsed.value };
      return { iconName: selectedPreset === 'layers' ? null : selectedPreset, customIcon: null };
    };
  }
  function openCollectionIconModal(col) {
    const body = `
      <h2>Collection icon</h2>
      <p class="modal-subtitle">Icon shown in the header of “${escapeHtml(col.name)}”.</p>
      ${collectionIconPickerHtml(col)}
      <div class="modal-actions">
        <button id="ci-cancel" class="mini-btn">Cancel</button>
        <button id="ci-save" class="primary-btn">Save</button>
      </div>`;
    openModal(body, () => {
      const baseColor = () => { const bw = widgetForCollection(col.id); return (bw && bw.tintColor) || ''; };
      const getChoice = wireCollectionIconPicker(col, baseColor);
      $('#ci-cancel').onclick = closeModal;
      $('#ci-save').onclick = async () => {
        const choice = getChoice();
        if (choice.error) { toast(choice.error); return; }
        const base = baseColor();
        const accent = CU ? (base ? CU.vibrant(base) : '#ffffff') : null;
        const customIcon = choice.customIcon && accent ? CU.recolorSvg(choice.customIcon, accent) : choice.customIcon;
        await DB.updateCollection(col.id, { iconName: choice.iconName, customIcon });
        await reload(); closeModal();
      };
    });
  }

  function openCollectionModal(existing, opts) {
    const existingWidget = existing ? widgetForCollection(existing.id) : null;
    const body = `
      <h2>${existing ? 'Rename / recolor' : 'New collection'}</h2>
      <div class="field"><label>Name</label><input type="text" id="mc-name" value="${existing ? escapeHtml(existing.name) : ''}"></div>
      <div class="field"><label>Color</label><div class="color-picker" id="mc-colors"></div></div>
      ${collectionIconPickerHtml(existing)}
      <div class="modal-actions">
        <button id="mc-cancel" class="mini-btn">Cancel</button>
        <button id="mc-save" class="primary-btn">Save</button>
      </div>`;
    openModal(body, () => {
      // "Default" (no tint) is the actual default for new collections — the
      // color picker here controls the widget's real, visible background
      // tint, not the old unused collection.color field.
      renderColorPicker('#mc-colors', existingWidget ? existingWidget.tintColor : null, true);
      const getIconChoice = wireCollectionIconPicker(existing, () => {
        const sw = $('#mc-colors .selected');
        return (sw && sw.dataset.color) || (existingWidget && existingWidget.tintColor) || '';
      });
      $('#mc-cancel').onclick = closeModal;
      $('#mc-name').focus();
      $('#mc-save').onclick = async () => {
        const iconChoice = getIconChoice();
        if (iconChoice.error) { toast(iconChoice.error); return; }
        const name = $('#mc-name').value.trim() || 'Untitled';
        const swatch = $('#mc-colors .selected');
        const tintColor = swatch && swatch.dataset.color ? swatch.dataset.color : null;
        const paintedCustom = (base) => {
          const accent = CU ? (base ? CU.vibrant(base) : '#ffffff') : null;
          return iconChoice.customIcon && accent ? CU.recolorSvg(iconChoice.customIcon, accent) : iconChoice.customIcon;
        };
        if (existing) {
          await DB.updateCollection(existing.id, { name, iconName: iconChoice.iconName, customIcon: paintedCustom(tintColor) });
          if (existingWidget) await DB.updateWidget(existingWidget.id, { tintColor });
        } else {
          const col = await DB.createCollection(activeWorkspaceId(), name);
          if (iconChoice.iconName || iconChoice.customIcon) await DB.updateCollection(col.id, { iconName: iconChoice.iconName, customIcon: paintedCustom(tintColor) });
          if (opts && opts.cells) {
            const fresh0 = await DB.getState();
            const w0 = Object.values(fresh0.widgets).find(x => x.type === 'collection' && x.collectionId === col.id);
            if (w0) await DB.setWidgetCells(w0.id, opts.cells);
          }
          if (tintColor) {
            const fresh = await DB.getState();
            const w = Object.values(fresh.widgets).find(x => x.type === 'collection' && x.collectionId === col.id);
            if (w) await DB.updateWidget(w.id, { tintColor });
          }
        }
        await reload(); closeModal();
        sendMsg('REBUILD_MENUS');
      };
    });
  }

  function openRenameCollectionModal(col) {
    const body = `
      <h2>Rename collection</h2>
      <div class="field"><label>Name</label><input type="text" id="mc-name" value="${escapeHtml(col.name)}"></div>
      <div class="modal-actions">
        <button id="mc-cancel" class="mini-btn">Cancel</button>
        <button id="mc-save" class="primary-btn">Save</button>
      </div>`;
    openModal(body, () => {
      $('#mc-cancel').onclick = closeModal;
      $('#mc-name').focus();
      $('#mc-name').select();
      $('#mc-save').onclick = async () => {
        const name = $('#mc-name').value.trim() || 'Untitled';
        await DB.updateCollection(col.id, { name });
        await reload(); closeModal();
        sendMsg('REBUILD_MENUS');
      };
    });
  }

  function openBookmarkModal(existing, defaultCollectionId) {
    const cols = collectionsForActiveWS();
    const options = cols.map(c => `<option value="${c.id}" ${((existing ? existing.collectionId : defaultCollectionId) === c.id) ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
    const body = `
      <div class="entity-head">
        <span class="entity-fav">${existing ? bookmarkIconHtml(existing, 'bm-favicon') : ICONS.link}</span>
        <div class="entity-heading">
          <h2 title="${existing ? escapeHtml(existing.title) : ''}">${existing ? escapeHtml(existing.title) : 'Add bookmark'}</h2>
          <div class="entity-sub">${existing ? escapeHtml(hostnameOf(existing.url)) : 'Save a link to one of your collections'}</div>
        </div>
      </div>
      <div class="field"><label>URL</label><input type="url" id="mb-url" placeholder="https://example.com" value="${existing ? escapeHtml(existing.url) : ''}"></div>
      <div class="field"><label>Title</label><input type="text" id="mb-title" value="${existing ? escapeHtml(existing.title) : ''}"></div>
      <div class="field"><label>Collection</label><select id="mb-collection">${options}</select></div>
      <div class="field"><label>Tags (comma separated)</label><input type="text" id="mb-tags" value="${existing ? escapeHtml((existing.tags || []).join(', ')) : ''}"></div>
      <div class="field"><label>Notes</label><textarea id="mb-notes">${existing ? escapeHtml(existing.notes || '') : ''}</textarea></div>
      <div class="field"><label>Custom SVG icon (optional)</label>
        <div class="custom-icon-row">
          <div class="custom-icon-preview" id="mb-custom-preview" title="Preview"></div>
          <div class="custom-icon-actions">
            <button type="button" id="mb-custom-upload" class="mini-btn">Upload .svg…</button>
            <button type="button" id="mb-custom-clear" class="mini-btn">Clear</button>
            <input type="file" id="mb-custom-file" accept=".svg,image/svg+xml" hidden>
          </div>
        </div>
        <textarea id="mb-custom-icon" rows="4" spellcheck="false" placeholder="<svg xmlns=&quot;http://www.w3.org/2000/svg&quot; viewBox=&quot;0 0 24 24&quot;>…</svg>">${existing ? escapeHtml(existing.customIcon || '') : ''}</textarea>
        <div class="hint-text">Paste SVG markup or upload an .svg file (max 128 KB). Used instead of the site favicon everywhere — icon-only tiles, normal tiles and rows — and stays crisp at any size. Leave empty to use the site's own icon.</div>
      </div>
      ${existing ? `<div class="field"><label>Page preview (thumbnail)</label>
        <select id="mb-thumb-mode">
          <option value="default" ${(existing.thumbMode !== 'show' && existing.thumbMode !== 'hide') ? 'selected' : ''}>Use global setting (${DB.settingsOf(STATE).showPreviews !== false ? 'on' : 'off'})</option>
          <option value="show" ${existing.thumbMode === 'show' ? 'selected' : ''}>Always show</option>
          <option value="hide" ${existing.thumbMode === 'hide' ? 'selected' : ''}>Never show</option>
        </select>
        <div class="hint-text">${existing.thumbAt ? 'Applies to grid tiles for this bookmark only.' : 'No preview saved yet — right-click the bookmark → Refetch page info to fetch one.'}</div></div>` : ''}
      <div class="modal-actions">
        <button id="mb-cancel" class="mini-btn">Cancel</button>
        <button id="mb-save" class="primary-btn">Save</button>
      </div>`;
    openModal(body, () => {
      $('#mb-cancel').onclick = closeModal;
      $('#mb-url').focus();
      const customTa = $('#mb-custom-icon');
      const updateCustomPreview = () => {
        const pv = $('#mb-custom-preview');
        const parsed = parseCustomIconInput(customTa.value);
        if (!customTa.value.trim()) { pv.innerHTML = existing ? bookmarkIconHtml(existing, 'bm-favicon') : ''; return; }
        pv.innerHTML = parsed.error
          ? '<span class="custom-icon-invalid">Invalid SVG</span>'
          : `<img src="${escapeHtml('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(parsed.value))}" alt="">`;
      };
      customTa.addEventListener('input', updateCustomPreview);
      updateCustomPreview();
      $('#mb-custom-upload').onclick = () => $('#mb-custom-file').click();
      $('#mb-custom-file').addEventListener('change', async () => {
        const file = $('#mb-custom-file').files && $('#mb-custom-file').files[0];
        if (!file) return;
        if (file.size > 131072) { toast('SVG file is too large (max 128 KB)'); return; }
        try { customTa.value = await file.text(); updateCustomPreview(); }
        catch (e) { toast('Could not read that file'); }
      });
      $('#mb-custom-clear').onclick = () => { customTa.value = ''; updateCustomPreview(); customTa.focus(); };
      $('#mb-save').onclick = async () => {
        const url = $('#mb-url').value.trim();
        if (!url) { toast('URL is required'); return; }
        const parsedCustom = parseCustomIconInput(customTa.value);
        if (parsedCustom.error) { toast(parsedCustom.error); return; }
        const title = $('#mb-title').value.trim() || url;
        const collectionId = $('#mb-collection').value;
        const tags = $('#mb-tags').value.split(',').map(t => t.trim()).filter(Boolean);
        const notes = $('#mb-notes').value;
        if (existing) {
          const tm = $('#mb-thumb-mode') ? $('#mb-thumb-mode').value : 'default';
          await DB.updateBookmark(existing.id, { title, url, tags, notes, customIcon: parsedCustom.value, thumbMode: (tm === 'show' || tm === 'hide') ? tm : null });
          if (collectionId !== existing.collectionId) await DB.moveBookmarks([existing.id], collectionId);
        } else {
          await DB.createBookmark(collectionId, activeWorkspaceId(), { title, url, tags, notes, customIcon: parsedCustom.value });
        }
        await reload(); closeModal();
      };
    });
  }

  function renderColorPicker(selector, selectedColor, allowNone) {
    const wrap = $(selector);
    wrap.innerHTML = '';
    wrap.setAttribute('role', 'radiogroup');
    const select = (sw) => {
      $$('.color-swatch', wrap).forEach(x => { x.classList.toggle('selected', x === sw); x.setAttribute('aria-checked', String(x === sw)); x.tabIndex = x === sw ? 0 : -1; });
    };
    const add = (sw, color, label, isSelected) => {
      sw.dataset.color = color;
      sw.title = label; sw.setAttribute('aria-label', label); sw.setAttribute('role', 'radio');
      sw.onclick = () => select(sw);
      sw.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(sw); return; }
        const swatches = $$('.color-swatch', wrap);
        const i = swatches.indexOf(sw);
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const next = swatches[(i + step + swatches.length) % swatches.length];
        select(next); next.focus();
      };
      wrap.appendChild(sw);
      if (isSelected) { sw.classList.add('selected'); }
    };
    if (allowNone) add(el('div', 'color-swatch color-swatch-none'), '', 'Default (no tint)', !selectedColor);
    Themes.COLLECTION_COLORS.forEach(c => {
      const sw = el('div', 'color-swatch');
      sw.style.background = c;
      add(sw, c, c, c === selectedColor);
    });
    // One swatch is always the keyboard entry point and reports its state to screen readers.
    const cur = wrap.querySelector('.color-swatch.selected') || wrap.querySelector('.color-swatch');
    select(wrap.querySelector('.color-swatch.selected') ? cur : null);
    if (!wrap.querySelector('.color-swatch.selected')) cur.tabIndex = 0;
  }

  /* ============ SELECTION / BULK ACTIONS ============ */
  let lastSelectedId = null; // anchor for shift-click range selection
  function toggleSelect(id) {
    if (SELECTED.has(id)) SELECTED.delete(id); else SELECTED.add(id);
    lastSelectedId = id;
    selectMode = SELECTED.size > 0;
    renderBoard();
  }
  /* Shift-click: select everything between the anchor and this bookmark,
     within the same collection card. Returns false if the anchor isn't in
     the same card (caller falls back to a plain toggle). */
  function selectRange(item, fromId, toId) {
    const card = item.closest('.widget') || $('#board');
    const ids = Array.from(card.querySelectorAll('[data-bookmark-id]')).map(n => n.dataset.bookmarkId);
    const a = ids.indexOf(fromId), b = ids.indexOf(toId);
    if (a < 0 || b < 0) return false;
    ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(id => { if (STATE.bookmarks[id]) SELECTED.add(id); });
    lastSelectedId = toId;
    selectMode = SELECTED.size > 0;
    renderBoard();
    return true;
  }
  /* Ids of every real bookmark currently on screen (after the filter box),
     in display order. Virtual rows (History / Most visited) aren't included. */
  function visibleBookmarkIds() {
    return $$('#board [data-bookmark-id]').map(n => n.dataset.bookmarkId).filter(id => STATE.bookmarks[id]);
  }
  function selectAllVisibleBookmarks() {
    const ids = visibleBookmarkIds();
    if (!ids.length) { toast('No bookmarks to select'); return; }
    const all = ids.every(id => SELECTED.has(id));
    if (all) ids.forEach(id => SELECTED.delete(id)); else ids.forEach(id => SELECTED.add(id));
    selectMode = SELECTED.size > 0;
    renderBoard();
  }
  function selectedBookmarksInOrder() {
    const pos = new Map($$('#board [data-bookmark-id]').map((n, i) => [n.dataset.bookmarkId, i]));
    return Array.from(SELECTED).filter(id => STATE.bookmarks[id])
      .sort((a, b) => (pos.has(a) ? pos.get(a) : 1e9) - (pos.has(b) ? pos.get(b) : 1e9))
      .map(id => STATE.bookmarks[id]);
  }
  function clearSelection() { SELECTED.clear(); selectMode = false; lastSelectedId = null; renderBoard(); }
  async function openSelectedBookmarks(newWindow) {
    const bms = selectedBookmarksInOrder();
    const urls = bms.map(b => b.url).filter((u, i, arr) => u && arr.indexOf(u) === i);
    if (!urls.length) { toast('Nothing to open'); return; }
    if (urls.length > 15 && !(await uiConfirm(`Open ${urls.length} tabs at once?`, { title: 'Open bookmarks', okLabel: 'Open' }))) return;
    await sendMsg('OPEN_URLS', { urls, newWindow: !!newWindow });
    toast(`Opened ${urls.length} bookmark${urls.length === 1 ? '' : 's'}${newWindow ? ' in a new window' : ''}`);
    clearSelection();
  }
  /* Re-reads each page's <title> and icon and updates the bookmarks. Must be
     invoked straight from a click: the first thing it does is ask for site
     access (browsers only allow that prompt during a user gesture). */
  let refetching = false;
  async function refetchBookmarkMeta(ids) {
    const list = ids.map(id => STATE.bookmarks[id]).filter(b => b && Favicons.hostOf(b.url));
    if (!list.length) { toast('Nothing to refetch — only web (http/https) bookmarks can be refreshed'); return; }
    if (refetching) { toast('A refetch is already running'); return; }
    const granted = await Favicons.requestAccess();
    refetching = true;
    const total = list.length;
    const wantPreviews = DB.settingsOf(STATE).showPreviews !== false;
    const progress = toast(total === 1 ? 'Refetching page info…' : `Refetching 0 of ${total}…`, { type: 'loading', sticky: true });
    const patches = {};
    let ok = 0, failed = 0, done = 0, previews = 0, i = 0;
    const worker = async () => {
      while (i < list.length) {
        const bm = list[i++];
        try {
          const meta = await Favicons.refetchMeta(bm.url);
          const patch = {};
          if (meta.title && meta.title !== bm.title) patch.title = meta.title;
          // Icons are never touched by refetch: a bookmark's custom SVG and
          // its stored favicon are preserved exactly as they are.
          if (meta.description !== (bm.description || '')) patch.description = meta.description;
          if (meta.siteName !== (bm.siteName || '')) patch.siteName = meta.siteName;
          if (wantPreviews && meta.image && await Thumbs.fetchAndStore(bm.id, meta.image)) { patch.thumbAt = Date.now(); previews++; }
          if (Object.keys(patch).length) patches[bm.id] = patch;
          ok++;
        } catch (e) { failed++; }
        done++;
        if (total > 1) progress.update(`Refetching ${done} of ${total}…`);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    refetching = false;
    if (Object.keys(patches).length) await DB.updateBookmarks(patches);
    await reload();
    const changed = Object.keys(patches).length;
    if (failed && !ok) {
      progress.update(granted ? `Couldn't read ${failed === 1 ? 'that page' : 'any of those pages'}` : "Couldn't read the page — allow site access when prompted and try again", { type: 'error', sticky: false });
    } else {
      const bits = [`${changed} updated`];
      if (previews) bits.push(`${previews} preview${previews === 1 ? '' : 's'}`);
      if (failed) bits.push(`${failed} unreachable`);
      progress.update(total === 1 ? (changed ? 'Page info updated' : 'Already up to date') : `Refetched ${ok} of ${total} — ${bits.join(' · ')}`, { type: failed ? 'warning' : 'success', sticky: false });
    }
  }
  function updateBulkBar() {
    const bar = $('#bulk-bar');
    if (!bar) return;
    // Drop selections that no longer exist (deleted/moved elsewhere via undo, sync, another tab).
    SELECTED.forEach(id => { if (!STATE.bookmarks[id]) SELECTED.delete(id); });
    if (!SELECTED.size && selectMode) selectMode = false;
    bar.classList.toggle('hidden', SELECTED.size === 0);
    $('#bulk-count').textContent = `${SELECTED.size} selected`;
  }
  async function deleteBookmarksConfirmed(ids) {
    if (DB.settingsOf(STATE).confirmDelete && !(await uiConfirm(`Delete ${ids.length} bookmark${ids.length === 1 ? '' : 's'}? This cannot be undone.`, { title: 'Delete bookmarks', danger: true }))) return;
    await DB.deleteBookmarks(ids);
    SELECTED.clear(); selectMode = false;
    toast(`Deleted ${ids.length} bookmark${ids.length === 1 ? '' : 's'}`);
    await reload();
  }

  /* ============ NAV ============ */
  function switchNav() { renderBoard(); }

  /* ============ WIDGETS: add ============ */
  const WIDGET_TYPE_LABELS = {
    notes: 'Notes', todo: 'To-Do', clock: 'Clock',
    topSites: 'Most visited', downloads: 'Recent downloads', history: 'Browsing history'
  };
  async function addWidget(type) {
    if (!WIDGET_TYPE_LABELS[type] && type !== 'collection') { toast('That widget type is no longer available'); return; }
    // Most visited / History are snapshotted into a *real* collection
    // (stored bookmarks + a normal collection widget), not rendered as a
    // live browser-data view.
    if (type === 'topSites' || type === 'history') {
      await addBrowserDataCollection(type);
      return;
    }
    await DB.createWidget(activeWorkspaceId(), type);
    await reload();
    toast(`${WIDGET_TYPE_LABELS[type] || 'Widget'} added`);
  }

  async function addBrowserDataCollection(kind) {
    const s = DB.settingsOf(STATE);
    const msg = { kind, workspaceId: activeWorkspaceId() };
    if (kind === 'history') msg.count = Math.max(1, Number(s.historyCount) || 10);
    else msg.count = Math.max(1, Number(s.topSitesCount) || 12);
    const res = await sendMsg('ADD_BROWSER_COLLECTION', msg);
    if (!res || !res.ok) {
      const err = res && res.error;
      toast(err === 'not supported' ? 'Not supported in this browser' : err === 'empty' ? 'Nothing to copy from the browser yet' : 'Could not create the collection');
      return;
    }
    await reload();
    toast(`Created "${res.name}" collection with ${res.count} item${res.count === 1 ? '' : 's'} — it stays in sync with the browser`);
  }

  function openAddWidgetMenu(anchorBtn) {
    const rect = anchorBtn.getBoundingClientRect();
    const menu = el('div', 'dropdown-menu');
    menu.innerHTML = `
      <div class="ws-item" data-act="notes"><span class="mi-ic">${ICONS.notes}</span>Notes</div>
      <div class="ws-item" data-act="todo"><span class="mi-ic">${ICONS.checkSquare}</span>To-Do</div>
      <div class="ws-item" data-act="clock"><span class="mi-ic">${ICONS.clock}</span>Clock</div>
      <div class="ws-item" data-act="topSites"><span class="mi-ic">${ICONS.grid}</span>Most visited</div>
      <div class="ws-item" data-act="downloads"><span class="mi-ic">${ICONS.download}</span>Downloads</div>
      <div class="ws-item" data-act="history"><span class="mi-ic">${ICONS.rotateCcwClock}</span>History</div>`;
    const close = showDropdown(menu, rect, 200);
    $$('.ws-item', menu).forEach(item => {
      item.onclick = () => {
        close();
        addWidget(item.dataset.act);
      };
    });
  }

  /* ============ IMPORT (into a specific collection) ============ */
  async function topSitesGet(options) {
    return new Promise((resolve) => {
      try {
        const api = chrome.topSites;
        if (!api || !api.get) { resolve([]); return; }
        const p = api.get(options);
        if (p && typeof p.then === 'function') p.then(s => resolve(s || []), () => resolve([]));
        else api.get(() => resolve([]));
      } catch (e) { resolve([]); }
    });
  }

  /* Firefox pins: sites pinned to the default Firefox new tab. The API
     has no pinned flag, so pinned = present with includePinned but
     absent from the plain top-sites list (plus a direct flag check if
     the browser ever sets one). Appended to the given collection,
     skipping URLs it already has. */
  async function importFirefoxPinsInto(col) {
    const withPins = await topSitesGet({ includePinned: true, includeFavicon: true, limit: 100, onePerDomain: false });
    const plain = await topSitesGet({ includeFavicon: true, limit: 100, onePerDomain: false });
    const plainUrls = new Set(plain.map(s => s.url));
    let pins = withPins.filter(s => s && /^https?:/i.test(s.url || '') && s.pinned);
    if (!pins.length) pins = withPins.filter(s => s && /^https?:/i.test(s.url || '') && !plainUrls.has(s.url));
    if (!pins.length) { toast('No pinned shortcuts found on your Firefox new tab'); return; }
    const existing = new Set(bookmarksForCollection(col.id).map(b => b.url));
    let added = 0, skipped = 0;
    for (const s of pins) {
      if (existing.has(s.url)) { skipped++; continue; }
      await DB.createBookmark(col.id, activeWorkspaceId(), { title: s.title || s.url, url: s.url, favicon: s.favicon || '' });
      existing.add(s.url); added++;
    }
    await reload();
    sendMsg('REBUILD_MENUS');
    toast(added ? `Imported ${added} Firefox pin${added === 1 ? '' : 's'} into "${col.name}"${skipped ? ` (${skipped} already there)` : ''}` : 'Those pins are already in this collection');
  }

  /* Selective browser-bookmarks import: pick individual bookmarks (or
     whole folders) from Firefox's bookmark tree; the chosen ones are
     appended to the given collection. */
  async function openBookmarkImportPicker(col) {
    const tree = await new Promise((resolve) => {
      try {
        const p = chrome.bookmarks.getTree();
        if (p && typeof p.then === 'function') p.then(r => resolve(r || []), () => resolve([]));
        else chrome.bookmarks.getTree(r => resolve(r || []));
      } catch (e) { resolve([]); }
    });
    if (!tree.length) { toast('No browser bookmarks found'); return; }
    const selected = new Set();
    const flat = [];
    const walk = (nodes, depth) => {
      for (const n of nodes || []) {
        flat.push({ node: n, depth });
        if (n.children) walk(n.children, depth + 1);
      }
    };
    walk(tree[0] && tree[0].children ? tree[0].children : tree, 0);
    const leavesUnder = (node) => {
      const out = [];
      const rec = (n) => { if (n.url) out.push(n); (n.children || []).forEach(rec); };
      rec(node); return out;
    };
    const body = `
      <h2>Import bookmarks into “${escapeHtml(col.name)}”</h2>
      <p class="modal-subtitle">Tick the bookmarks (or whole folders) to import. Duplicates already in this collection are skipped.</p>
      <div class="bm-import-list">
        ${flat.map(({ node, depth }) => `
          <label class="bm-import-row${node.url ? '' : ' is-folder'}" style="padding-left:${6 + depth * 18}px">
            <input type="checkbox" class="checkbox" data-node-id="${escapeHtml(node.id || '')}"${node.url ? '' : ' data-folder="1"'}>
            ${node.url ? favImg(node.url, '', 'favicon') : `<span class="mi-ic">${ICONS.folder}</span>`}
            <span class="bm-import-title">${escapeHtml(node.title || node.url || 'Folder')}</span>
          </label>`).join('')}
      </div>
      <div class="modal-actions">
        <span class="bm-import-count" id="bm-import-count">0 selected</span>
        <button id="bm-import-cancel" class="mini-btn">Cancel</button>
        <button id="bm-import-go" class="primary-btn" disabled>Import</button>
      </div>`;
    openModal(body, () => {
      const byId = new Map(flat.map(f => [f.node.id, f.node]));
      const boxes = [...document.querySelectorAll('.bm-import-row input[type=checkbox]')];
      const paint = () => {
        let folderToggle = false;
        boxes.forEach(box => {
          const node = byId.get(box.dataset.nodeId);
          if (!node || node.url) return;
          const leaves = leavesUnder(node);
          const n = leaves.filter(l => selected.has(l.id)).length;
          box.checked = n > 0 && n === leaves.length;
          box.indeterminate = n > 0 && n < leaves.length;
          if (folderToggle === false && n > 0) folderToggle = true;
        });
        const count = document.querySelector('#bm-import-count');
        const go = document.querySelector('#bm-import-go');
        if (count) count.textContent = `${selected.size} selected`;
        if (go) go.disabled = !selected.size;
      };
      boxes.forEach(box => {
        box.addEventListener('change', () => {
          const node = byId.get(box.dataset.nodeId);
          if (!node) return;
          const targets = node.url ? [node] : leavesUnder(node);
          if (box.checked) targets.forEach(l => selected.add(l.id));
          else targets.forEach(l => selected.delete(l.id));
          paint();
        });
      });
      paint();
      document.querySelector('#bm-import-cancel').onclick = closeModal;
      document.querySelector('#bm-import-go').onclick = async () => {
        const go = document.querySelector('#bm-import-go');
        if (go) go.disabled = true;
        const existing = new Set(bookmarksForCollection(col.id).map(b => b.url));
        let added = 0, skipped = 0;
        for (const id of selected) {
          const node = byId.get(id);
          if (!node || !node.url) continue;
          if (existing.has(node.url) || !/^https?:/i.test(node.url)) { skipped++; continue; }
          await DB.createBookmark(col.id, activeWorkspaceId(), { title: node.title || node.url, url: node.url });
          existing.add(node.url); added++;
        }
        closeModal();
        await reload();
        sendMsg('REBUILD_MENUS');
        toast(added ? `Imported ${added} bookmark${added === 1 ? '' : 's'} into "${col.name}"${skipped ? ` (${skipped} skipped)` : ''}` : 'Nothing new to import — those are already in this collection');
      };
    });
  }

  /* ============ TMDB POSTERS ============ */
  function parseTmdbQuery(title) {
    let year = null;
    let t = String(title || '').trim();
    const m = t.match(/\((\d{4})\)\s*$/) || t.match(/\s+(\d{4})\s*$/);
    if (m) { year = m[1]; t = t.slice(0, m.index).trim(); }
    return { title: t.replace(/\s+/g, ' '), year };
  }
  async function tmdbTestKey(key) {
    try {
      const r = await fetch('https://api.themoviedb.org/3/configuration?api_key=' + encodeURIComponent(key));
      return r.ok;
    } catch (e) { return false; }
  }
  async function tmdbApiGet(pathAndQuery) {
    const key = DB.tmdbKeyOf(STATE);
    const sep = pathAndQuery.includes('?') ? '&' : '?';
    const res = await fetch(`https://api.themoviedb.org/3${pathAndQuery}${sep}api_key=${encodeURIComponent(key)}`);
    if (!res.ok) throw new Error('TMDB ' + res.status);
    return res.json();
  }
  async function tmdbSearch(title) {
    const data = await tmdbApiGet(`/search/multi?query=${encodeURIComponent(title)}&include_adult=false&language=en-US`);
    return (data.results || [])
      .filter(r => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path)
      .slice(0, 12)
      .map(r => ({
        id: r.id, mediaType: r.media_type,
        title: r.title || r.name || title,
        year: String(r.release_date || r.first_air_date || '').slice(0, 4) || null,
        posterPath: r.poster_path
      }));
  }
  function tmdbScore(hit, title, year) {
    const norm = (s) => String(s || '').trim().toLowerCase();
    let s = 0;
    if (norm(hit.title) === norm(title)) s += 2;
    if (year && hit.year === year) s += 2;
    return s;
  }
  function tmdbBestMatch(results, title, year) {
    if (!results.length) return null;
    return results.slice().sort((a, b) => tmdbScore(b, title, year) - tmdbScore(a, title, year))[0];
  }
  function tmdbPosterUrl(bm, size) {
    return bm.tmdb && bm.tmdb.posterPath ? `https://image.tmdb.org/t/p/${size || 'w500'}${bm.tmdb.posterPath}` : null;
  }
  async function requireTmdbKey() {
    if (DB.tmdbKeyOf(STATE)) return true;
    toast('Add your TMDB API key in Settings → Behavior → TMDB first');
    openSettings();
    openSettingsTab('behavior');
    return false;
  }
  async function openTmdbPicker(bm) {
    if (!(await requireTmdbKey())) return;
    const { title, year } = parseTmdbQuery(bm.title);
    let results;
    try { results = await tmdbSearch(title); }
    catch (e) { toast('TMDB search failed — check your API key / connection'); return; }
    if (!results.length) { toast(`No TMDB matches for “${title}”`); return; }
    results.sort((a, b2) => tmdbScore(b2, title, year) - tmdbScore(a, title, year));
    const body = `
      <h2>Find TMDB poster</h2>
      <p class="modal-subtitle">Matches for “${escapeHtml(title)}”${year ? ` (${escapeHtml(year)})` : ''}. Pick one — its poster replaces this bookmark’s tile.</p>
      <div class="tmdb-pick-list">
        ${results.map((r, i) => `
          <button type="button" class="tmdb-pick-row" data-i="${i}">
            <img class="tmdb-pick-img" src="https://image.tmdb.org/t/p/w92${escapeHtml(r.posterPath)}" alt="" loading="lazy">
            <span class="tmdb-pick-meta"><span class="tmdb-pick-title">${escapeHtml(r.title)}${r.year ? ` (${escapeHtml(r.year)})` : ''}</span><span class="tmdb-pick-type">${r.mediaType === 'tv' ? 'TV series' : 'Movie'}</span></span>
          </button>`).join('')}
      </div>
      <div class="modal-actions"><button id="tmdb-cancel" class="mini-btn">Cancel</button></div>`;
    openModal(body, () => {
      document.querySelector('#tmdb-cancel').onclick = closeModal;
      document.querySelectorAll('.tmdb-pick-row').forEach(row => {
        row.onclick = async () => {
          const hit = results[+row.dataset.i];
          closeModal();
          await DB.updateBookmark(bm.id, { tmdb: { id: hit.id, mediaType: hit.mediaType, title: hit.title, year: hit.year, posterPath: hit.posterPath } });
          await reload();
          toast(`Poster set from TMDB: “${hit.title}”`);
        };
      });
    });
  }
  async function matchCollectionTmdb(col) {
    if (!(await requireTmdbKey())) return;
    const bms = bookmarksForCollection(col.id).filter(b => !b.tmdb);
    if (!bms.length) { toast('Every bookmark in this collection already has a poster'); return; }
    const handle = toast(`Matching ${bms.length} bookmark${bms.length === 1 ? '' : 's'} with TMDB…`, { type: 'loading', sticky: true });
    let matched = 0, failed = 0;
    for (const bm of bms) {
      try {
        const { title, year } = parseTmdbQuery(bm.title);
        const hit = tmdbBestMatch(await tmdbSearch(title), title, year);
        if (hit) { await DB.updateBookmark(bm.id, { tmdb: { id: hit.id, mediaType: hit.mediaType, title: hit.title, year: hit.year, posterPath: hit.posterPath } }); matched++; }
        else failed++;
      } catch (e) { failed++; }
      handle.update(`Matching with TMDB… ${matched + failed}/${bms.length} matched`, { type: 'loading', sticky: true });
    }
    await reload();
    handle.update(`TMDB matching done: ${matched} matched${failed ? `, ${failed} not found` : ''}`, { type: failed ? 'warning' : 'success', sticky: false });
  }

  /* ============ STEAMGRIDDB ARTWORK ============ */
  async function sgdbTestKey(key) {
    // true = accepted, false = rejected (401/403), null = network/CORS failure
    try {
      const r = await fetch('https://www.steamgriddb.com/api/v2/search/autocomplete/portal', { headers: { Authorization: 'Bearer ' + key } });
      return r.ok;
    } catch (e) { return null; }
  }
  async function sgdbApiGet(path) {
    const key = DB.steamKeyOf(STATE);
    const res = await fetch(`https://www.steamgriddb.com/api/v2${path}`, { headers: { Authorization: 'Bearer ' + key } });
    if (!res.ok) throw new Error('SteamGridDB ' + res.status);
    const j = await res.json();
    return j.data;
  }
  async function sgdbSearchGames(title) {
    const data = await sgdbApiGet('/search/autocomplete/' + encodeURIComponent(title));
    return (data || []).slice(0, 12).map(g => ({ id: g.id, name: g.name }));
  }
  async function sgdbGridsFor(gameId) {
    const data = await sgdbApiGet(`/grids/game/${gameId}?dimensions=600x900`);
    return (data || []).filter(g => g && g.url).slice(0, 18);
  }
  function steamArtwork(bm) {
    return bm.steam && bm.steam.url ? bm.steam : null;
  }
  async function requireSteamKey() {
    if (DB.steamKeyOf(STATE)) return true;
    toast('Add your SteamGridDB API key in Settings → Behavior → SteamGridDB first');
    openSettings();
    openSettingsTab('behavior');
    return false;
  }
  async function openSteamGridPicker(bm) {
    if (!(await requireSteamKey())) return;
    const { title } = parseTmdbQuery(bm.title);
    let games;
    try { games = await sgdbSearchGames(title); }
    catch (e) { toast('SteamGridDB search failed — check your API key / connection'); return; }
    if (!games.length) { toast(`No SteamGridDB games found for “${title}”`); return; }
    const body = `
      <h2>Find SteamGridDB artwork</h2>
      <p class="modal-subtitle">Games matching “${escapeHtml(title)}”. Pick the game, then pick its artwork.</p>
      <div class="tmdb-pick-list">
        ${games.map((g, i) => `
          <button type="button" class="tmdb-pick-row" data-gi="${i}">
            <span class="tmdb-pick-meta"><span class="tmdb-pick-title">${escapeHtml(g.name)}</span><span class="tmdb-pick-type">SteamGridDB #${escapeHtml(String(g.id))}</span></span>
          </button>`).join('')}
      </div>
      <div class="modal-actions"><button id="sgdb-cancel" class="mini-btn">Cancel</button></div>`;
    const wireGameList = () => {
      document.querySelector('#sgdb-cancel').onclick = closeModal;
      document.querySelectorAll('.tmdb-pick-row').forEach(row => {
        row.onclick = async () => {
          const game = games[+row.dataset.gi];
          let grids;
          try { grids = await sgdbGridsFor(game.id); }
          catch (e) { toast('SteamGridDB artwork lookup failed'); return; }
          if (!grids.length) { toast(`No artwork found for “${game.name}”`); return; }
          const box = document.querySelector('#modal-box');
          box.innerHTML = `
            <h2>Choose artwork</h2>
            <p class="modal-subtitle">Artwork for “${escapeHtml(game.name)}”.</p>
            <div class="sgdb-grid-list">
              ${grids.map((g, i) => `<button type="button" class="sgdb-grid-pick" data-i="${i}"><img src="${escapeHtml(g.thumb || g.url)}" alt="" loading="lazy"></button>`).join('')}
            </div>
            <div class="modal-actions"><button id="sgdb-back" class="mini-btn">Back</button><button id="sgdb-cancel2" class="mini-btn">Cancel</button></div>`;
          document.querySelector('#sgdb-cancel2').onclick = closeModal;
          document.querySelector('#sgdb-back').onclick = () => openModal(body, wireGameList);
          box.querySelectorAll('.sgdb-grid-pick').forEach(btn => {
            btn.onclick = async () => {
              const grid = grids[+btn.dataset.i];
              closeModal();
              await DB.updateBookmark(bm.id, { steam: { id: game.id, name: game.name, url: grid.url, width: grid.width || null, height: grid.height || null } });
              await reload();
              toast(`Artwork set from SteamGridDB: “${game.name}”`);
            };
          });
        };
      });
    };
    openModal(body, wireGameList);
  }
  async function matchCollectionSteam(col) {
    if (!(await requireSteamKey())) return;
    const bms = bookmarksForCollection(col.id).filter(b => !b.steam);
    if (!bms.length) { toast('Every bookmark in this collection already has SteamGridDB artwork'); return; }
    const handle = toast(`Matching ${bms.length} bookmark${bms.length === 1 ? '' : 's'} with SteamGridDB…`, { type: 'loading', sticky: true });
    let matched = 0, failed = 0;
    for (const bm of bms) {
      try {
        const { title } = parseTmdbQuery(bm.title);
        const games = await sgdbSearchGames(title);
        const norm = (s) => String(s || '').trim().toLowerCase();
        const game = games.find(g => norm(g.name) === norm(title)) || games[0];
        if (game) {
          const grid = (await sgdbGridsFor(game.id))[0];
          if (grid) {
            await DB.updateBookmark(bm.id, { steam: { id: game.id, name: game.name, url: grid.url, width: grid.width || null, height: grid.height || null } });
            matched++;
          } else failed++;
        } else failed++;
      } catch (e) { failed++; }
      handle.update(`Matching with SteamGridDB… ${matched + failed}/${bms.length} matched`, { type: 'loading', sticky: true });
    }
    await reload();
    handle.update(`SteamGridDB matching done: ${matched} matched${failed ? `, ${failed} not found` : ''}`, { type: failed ? 'warning' : 'success', sticky: false });
  }
