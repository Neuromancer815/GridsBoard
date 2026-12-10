"""Grid board: no view switcher, no sidebar/pane/canvas; bookmark popup header.
Run: python3 tests/e2e/board_views.py"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from browser_stub import run, PAGE
def vis(pg, sel): return pg.evaluate("s=>{const n=document.querySelector(s);if(!n)return false;const b=n.getBoundingClientRect();return getComputedStyle(n).display!=='none'&&b.width>0&&b.height>0}", sel)
def settle(pg, ms=500): pg.wait_for_timeout(ms)
with run('dark', path=PAGE) as (pg, errs):
    pg.evaluate("""async()=>{const s=await DB.getState();const c=Object.values(s.collections)[0];
      await DB.createBookmark(c.id,s.meta.activeWorkspaceId,{title:'Alpha',url:'https://alpha.test'});
      await DB.createBookmark(c.id,s.meta.activeWorkspaceId,{title:'Beta',url:'https://beta.test'});
      await reload();}""")
    settle(pg)
    assert pg.locator('#board-view-toggle').count() == 0
    assert pg.locator('#sidebar').count() == 0 and pg.locator('#pane-list').count() == 0 and pg.locator('#canvas-tidy-btn').count() == 0
    assert pg.locator('#board > .widget').count() >= 1
    assert not pg.evaluate("document.querySelector('#board').classList.contains('canvas')")
    # Settings -> Board keeps the column picker (grid only)
    pg.evaluate('openSettings()'); settle(pg, 300)
    pg.click('.settings-tab[data-tab=board]'); settle(pg, 200)
    assert pg.locator('#row-board-cols').count() == 0  # fixed 8-column cell board, no width setting
    pg.keyboard.press('Escape'); settle(pg, 300)
    # the bookmark popup, with the favicon / title / host header
    pg.locator('.bookmark-item, .bookmark-tile').first.hover()
    pg.evaluate("openBookmarkModal(Object.values(STATE.bookmarks)[0])"); settle(pg, 300)
    assert vis(pg, '.modal .entity-head') and not vis(pg, '#inspector')
    assert pg.inner_text('.modal .entity-heading h2').strip() == 'Alpha' and 'alpha.test' in pg.inner_text('.modal .entity-sub')
    assert pg.locator('.modal .entity-head button').count() == 0
    pg.keyboard.press('Escape'); settle(pg, 200)
    pg.evaluate("openBookmarkModal(null, Object.values(STATE.collections)[0].id)"); settle(pg, 300)
    assert 'Add bookmark' in pg.inner_text('.modal .entity-heading h2')
    assert not errs, errs
print('board views e2e passed')
