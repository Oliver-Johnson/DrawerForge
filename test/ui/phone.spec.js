/* The two tools on a phone held upright: the bin's settings as a sheet over the map, the
 * section bar, and the baseplates panels folded below the first.
 *
 * Measured at 390 × 844 in the October 2026 review: tapping a bin opened about 1,500 px
 * of settings ABOVE the map, so every edit was a scroll up to make it and a scroll down to
 * see it, and the baseplates cut map started 2.4 screens below the drawer size. Bins are
 * placed here with a finger, through the same touch plumbing a phone uses, because touch
 * placement is the thing the sheet must not get in the way of.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

/* One finger from the centre of one cell to the centre of another. Playwright's own
   touchscreen only taps, so the drag goes through CDP (see touch.spec.js). */
async function fingerDrag(page, from, to) {
  const a = await H.cellPoint(page, from[0], from[1]);
  const b = await H.cellPoint(page, to[0], to[1]);
  await fingerPath(page, a, b);
  return a;
}
async function fingerPath(page, a, b) {
  const cdp = await page.context().newCDPSession(page);
  const pt = (p) => [{ x: p.x, y: p.y, id: 1, radiusX: 4, radiusY: 4, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(a) });
  for (let i = 1; i <= 6; i++)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: pt({ x: a.x + (b.x - a.x) * i / 6, y: a.y + (b.y - a.y) * i / 6 }) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  await page.waitForTimeout(350);   // the sheet slides up in 160 ms
}
/* Where a cell is on screen as things stand, without scrolling the map into view first
   the way H.cellPoint does: with the sheet up, where the page has been left matters. */
const cellNow = (page, gx, gy) => page.evaluate(({ gx, gy, CELL }) => {
  const svg = document.getElementById('fillmap');
  const ny = svg.getAttribute('viewBox').split(' ').map(Number)[3] / CELL;
  const p = svg.createSVGPoint();
  p.x = (gx + 0.5) * CELL; p.y = (ny - 1 - gy + 0.5) * CELL;
  const q = p.matrixTransform(svg.getScreenCTM());
  return { x: q.x, y: q.y };
}, { gx, gy, CELL: H.CELL });

const sheet = (page) => page.evaluate((CELL) => {
  const s = document.getElementById('s-bin');
  const r = s.getBoundingClientRect();
  const svg = document.getElementById('fillmap');
  const sel = selected >= 0 ? B()[selected] : null;
  let bin = null;
  if (sel) {
    const ny = svg.getAttribute('viewBox').split(' ').map(Number)[3] / CELL;
    const m = svg.getScreenCTM(), p = svg.createSVGPoint();
    p.x = 0; p.y = (ny - sel.y - sel.v) * CELL; const top = p.matrixTransform(m).y;
    p.y = (ny - sel.y) * CELL; const bottom = p.matrixTransform(m).y;
    bin = { top, bottom };
  }
  return { vh: innerHeight, position: getComputedStyle(s).position, top: r.top,
           bottom: r.bottom, open: !s.classList.contains('closed'), bin,
           bar: document.getElementById('jumpbar').getBoundingClientRect().bottom,
           cls: document.body.classList.contains('binsheet') };
}, H.CELL);

test.describe('bins', () => {
  test.beforeEach(async ({ page }) => {
    await H.forgetSaved(page);
    page.__errors = await H.openBins(page);
  });
  test.afterEach(async ({ page }) => {
    expect(page.__errors, 'the page threw while being driven').toEqual([]);
  });

  test('a bin placed with a finger opens its settings as a sheet over the map, not above it',
    async ({ page }) => {
      await fingerDrag(page, [1, 1], [2, 2]);
      const placed = await H.bins(page);
      expect(placed.length, 'a finger drag still places a bin').toBe(1);
      expect([placed[0].u, placed[0].v]).toEqual([2, 2]);

      const s = await sheet(page);
      expect(s.position).toBe('fixed');
      expect(s.bottom).toBeCloseTo(s.vh, 0);
      expect(s.top, 'the sheet leaves the top half of the screen to the map')
        .toBeGreaterThanOrEqual(s.vh * 0.45);
      // the bin you just placed is in view above it, and not under the section bar
      expect(s.bin.bottom).toBeLessThanOrEqual(s.top);
      expect(s.bin.top).toBeGreaterThanOrEqual(s.bar - 1);

      /* Size, height and dividers first: on screen in the sheet without scrolling it, and
         first in the document too, so Tab takes them in the order they are shown. */
      for (const id of ['u', 'v', 'hUnits', 'divX', 'divY']) {
        const r = await page.locator('#' + id).boundingBox();
        expect(r.y, `#${id} is in the sheet`).toBeGreaterThanOrEqual(s.top);
        expect(r.y + r.height, `#${id} is in view without scrolling the sheet`)
          .toBeLessThanOrEqual(s.vh);
      }
      const order = await page.evaluate(() => ['u', 'hUnits', 'divX', 'note', 'wall']
        .map((id) => document.getElementById(id))
        .every((e, i, a) => !i || (a[i - 1].compareDocumentPosition(e) & 4)));
      expect(order, 'width, height, dividers, then the rest').toBe(true);

      const x = await page.locator('#binSheetClose').boundingBox();
      expect(x.height, 'a way out a finger can hit').toBeGreaterThanOrEqual(40);
      await expect(page.locator('#binSheetClose')).toBeVisible();
    });

  test('the map above the sheet still takes a finger, and the sheet edits what it selects',
    async ({ page }) => {
      await fingerDrag(page, [0, 0], [1, 1]);
      expect((await sheet(page)).cls).toBe(true);

      // a second bin, drawn on the part of the map the sheet leaves showing
      const s = await sheet(page);
      const a = await cellNow(page, 4, 5), b = await cellNow(page, 5, 5);
      expect(a.y, 'fixture: these cells are above the sheet').toBeLessThan(s.top);
      expect(a.y, 'and below the section bar').toBeGreaterThan(s.bar);
      await fingerPath(page, a, b);
      const after = await H.bins(page);
      expect(after.length).toBe(2);
      expect(await page.evaluate(() => [selected, B()[selected].x, B()[selected].y]))
        .toEqual([1, 4, 5]);
      expect([after[1].u, after[1].v], 'two cells across, and one deep: no further').toEqual([2, 1]);
      expect((await sheet(page)).cls, 'still a sheet, now for the new bin').toBe(true);
      await expect(page.locator('#u')).toHaveValue('2');
      await expect(page.locator('#v')).toHaveValue('1');

      // and what is typed into the sheet goes to the bin on the map
      await H.setField(page, 'hUnits', 6);
      expect(await page.evaluate(() => B()[1].hUnits)).toBe(6);
      expect(await page.evaluate(() => B()[0].hUnits), 'and only to it').toBe(3);
    });

  /* Drawn up or down the map, the drag above crosses rows, and a row is where it went
     wrong: pressing on an empty cell lets go of the selection, which put the sheet away,
     and panel 03 dropping back into the column above the map moved the map 58 px down
     under a finger that was still on it. A drag from row 3 to row 5 made a bin four rows
     deep at 390 × 844, and five at 320 × 568, where the cells are smaller. Sideways, the
     rows the finger crossed were all one row and it never showed. */
  for (const vp of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    test.describe(`at ${vp.width} × ${vp.height}`, () => {
      test.use({ viewport: vp });

      test('a bin drawn down the map above the sheet covers the cells the finger crossed',
        async ({ page }) => {
          await fingerDrag(page, [1, 1], [2, 2]);
          const s = await sheet(page);
          expect(s.cls).toBe(true);
          const a = await cellNow(page, 4, 3), b = await cellNow(page, 4, 5);
          expect(a.y, 'fixture: the cells are above the sheet').toBeLessThan(s.top);
          expect(b.y, 'and below the section bar').toBeGreaterThan(s.bar);
          await fingerPath(page, a, b);
          const placed = await H.bins(page);
          expect(placed.length).toBe(2);
          expect([placed[1].x, placed[1].y, placed[1].u, placed[1].v],
            'rows 3 to 5, one cell across').toEqual([4, 3, 1, 3]);
          expect((await sheet(page)).cls, 'the sheet stays up, for the new bin').toBe(true);
          await expect(page.locator('#v')).toHaveValue('3');
          // and the map is where it was when the finger came down, now the drag is over
          expect((await cellNow(page, 4, 3)).y).toBeCloseTo(a.y, 0);
        });

      /* A drag that ends over a bin places nothing, and with nothing selected the sheet
         goes, as the X puts it away: the panel goes back into the column above the map,
         and the map is held where it was rather than moved down by the panel's header. */
      test('a drag that places nothing puts the sheet away without moving the map',
        async ({ page }) => {
          await fingerDrag(page, [1, 1], [2, 2]);
          const a = await cellNow(page, 3, 1), b = await cellNow(page, 2, 1);
          expect(a.y, 'fixture: the cells are above the sheet').toBeLessThan((await sheet(page)).top);
          await fingerPath(page, a, b);
          expect((await H.bins(page)).length, 'fixture: the drag ended over the bin').toBe(1);
          const s = await sheet(page);
          expect(s.cls).toBe(false);
          expect(s.position).toBe('static');
          expect((await cellNow(page, 3, 1)).y).toBeCloseTo(a.y, 0);
        });
    });
  }

  test('the X lets go of the bin and puts the sheet away, folded back into the page',
    async ({ page }) => {
      await fingerDrag(page, [1, 1], [2, 2]);
      const was = await cellNow(page, 1, 1);
      await page.locator('#binSheetClose').tap();
      await page.waitForTimeout(200);
      const s = await sheet(page);
      expect(await page.evaluate(() => selected)).toBe(-1);
      // the bin you were looking at is where it was, not 58 px further down
      expect((await cellNow(page, 1, 1)).y).toBeCloseTo(was.y, 0);
      expect(s.cls).toBe(false);
      expect(s.position).toBe('static');
      expect(s.open, 'back in the column, folded as the page first showed it').toBe(false);
      await expect(page.locator('#s-bin>h2>button')).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('#binSheetClose')).toBeHidden();
      expect((await H.bins(page)).length, 'nothing is deleted by closing').toBe(1);

      // and the next bin selected brings it straight back
      const p = await cellNow(page, 1, 1);
      await page.touchscreen.tap(p.x, p.y);
      await page.waitForTimeout(350);
      expect((await sheet(page)).position).toBe('fixed');
      expect((await sheet(page)).open).toBe(true);

      // Escape puts it away too, for a keyboard on a narrow window
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      expect((await sheet(page)).cls).toBe(false);
    });

  /* And from inside it, where focus mostly is while it is up: a number, a menu, the note.
     None of them does anything else with Escape, so it puts the sheet away from each, keeps
     what was typed, and leaves focus on the panel's header where the sheet went. */
  test('Escape puts the sheet away from a field inside it too', async ({ page }) => {
    await fingerDrag(page, [1, 1], [2, 2]);
    for (const id of ['hUnits', 'edgeF', 'note']) {
      if (!(await sheet(page)).cls) {
        const p = await cellNow(page, 1, 1);
        await page.touchscreen.tap(p.x, p.y);
        await page.waitForTimeout(350);
      }
      expect((await sheet(page)).cls, `fixture: the sheet is up before ${id}`).toBe(true);
      await page.locator('#' + id).focus();
      if (id === 'note') await page.keyboard.type('M3 screws');
      if (id === 'edgeF') {
        /* A menu's list, open, is the one place Escape already means something: it closes
           the list, and only the list. The page never sees that key. */
        await page.keyboard.press('Alt+ArrowDown');
        await page.waitForTimeout(150);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
        expect((await sheet(page)).cls, 'Escape in an open menu closes the menu').toBe(true);
      }
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      expect((await sheet(page)).cls, `Escape in #${id} puts the sheet away`).toBe(false);
      expect(await page.evaluate(() => document.activeElement === document.querySelector('#s-bin>h2>button')),
        'focus goes to the panel header').toBe(true);
    }
    expect((await H.bins(page)).length, 'nothing is deleted').toBe(1);
    expect(await page.evaluate(() => B()[0].note), 'the note typed is kept').toBe('M3 screws');
  });

  /* The sheet covers the foot of the screen, and the browser scrolls whatever Tab lands on
     only far enough to be inside the window, which is under the sheet. Measured in the
     October 2026 review: with it up, every one of the 25 stops after it (Checks, the layer
     tabs, Fill and Clear, the downloads, the footer, the tip jar) was focused out of
     sight. So each stop from the sheet's last control to the end of the page is checked
     for being seen: clear of the sheet's box, and the thing actually at its centre. With
     the sheet up and with it folded down to its bar, which covers less. */
  for (const folded of [false, true]) {
    test(`Tab past the ${folded ? 'folded ' : ''}sheet never lands on something it covers`,
      async ({ page }) => {
        await fingerDrag(page, [1, 1], [2, 2]);
        expect((await sheet(page)).cls).toBe(true);
        if (folded) {
          await page.locator('#s-bin>h2>button').tap();
          await expect(page.locator('#s-bin')).toHaveClass(/closed/);
        }
        /* The tip jar comes up on the first scroll, a layer under the sheet in the same
           corner, so it is made to come up: it was one of the stops Tab hid. It waits while
           the sheet is up, and is back once the sheet goes (at the end). */
        await page.evaluate(() => { scrollBy(0, 1); scrollBy(0, -1); });
        await expect(page.locator('#kofi')).not.toHaveAttribute('hidden', '');
        await expect(page.locator('#kofi')).toBeHidden();
        await page.evaluate(() => {
          const all = [...document.querySelectorAll('#s-bin :is(a[href],button,input,select)')]
            .filter((e) => e.getClientRects().length);
          all[all.length - 1].focus();
        });
        const stops = [];
        for (let i = 0; i < 80; i++) {
          await page.keyboard.press('Tab');
          const m = await page.evaluate(() => {
            const a = document.activeElement;
            if (!a || a === document.body || a.closest('header')) return null;
            const s = document.getElementById('s-bin');
            const r = a.getBoundingClientRect(), q = s.getBoundingClientRect();
            /* the middle of each of its boxes, not of the box round them all: a link that
               wraps onto a second line has its overall middle on the words beside it */
            const seen = [...a.getClientRects()].every((b) => {
              const at = document.elementFromPoint(
                Math.min(Math.max(b.left + b.width / 2, 0), innerWidth - 1),
                Math.min(Math.max(b.top + b.height / 2, 0), innerHeight - 1));
              return !!at && (at === a || a.contains(at));
            });
            return { name: a.id || a.getAttribute('aria-label') || a.textContent.trim().slice(0, 24),
                     inSheet: s.contains(a), sheet: getComputedStyle(s).position === 'fixed',
                     /* The map is the one stop the sheet is laid over on purpose: it comes up
                        over the foot of the map, and the page scrolls the selected bin clear
                        above it. The map is a tab stop now, so it is held to what it can
                        meet: its top edge above the sheet, and the middle of it seen. */
                     clear: a.id === 'fillmap' ? r.top < q.top : (r.bottom <= q.top || r.top >= q.bottom),
                     onScreen: r.top >= 0 && r.bottom <= innerHeight, seen };
          });
          if (!m) break;            // off the end of the page, or round to the top
          stops.push(m);
        }
        const after = stops.filter((m) => !m.inSheet);
        expect(after.length, 'fixture: Tab went on past the sheet').toBeGreaterThan(15);
        expect(after.every((m) => m.sheet), 'and the sheet stayed up the whole way').toBe(true);
        const hidden = after.filter((m) => !(m.clear && m.onScreen && m.seen)).map((m) => m.name);
        expect(hidden, 'every stop after the sheet is in sight').toEqual([]);

        await page.locator('#binSheetClose').evaluate((x) => x.click());
        await expect(page.locator('#kofi'), 'the tip jar is back with the sheet gone').toBeVisible();
      });
  }

  test('single-bin mode takes the panel back from the sheet, and leaving it gives it back',
    async ({ page }) => {
      await fingerDrag(page, [1, 1], [2, 2]);
      await page.locator('#focusBin').tap();
      await page.waitForTimeout(300);
      let s = await sheet(page);
      expect(await page.evaluate(() => document.body.classList.contains('binfocus'))).toBe(true);
      expect(s.cls).toBe(false);
      expect(s.position).toBe('static');
      expect(s.open, 'the mode is about this panel, so it stays open').toBe(true);

      await page.locator('#focusExit').tap();
      await page.waitForTimeout(400);
      s = await sheet(page);
      expect(s.position).toBe('fixed');
      expect(s.bin.bottom).toBeLessThanOrEqual(s.top);
    });
});

/* ---- the section bar --------------------------------------------------------- */

for (const tool of [{ name: 'baseplates', open: H.openPlates },
                    { name: 'bins', open: H.openBins }]) {
  test(`${tool.name}: the section bar jumps by scrolling and moving focus, and leaves the address alone`,
    async ({ page }) => {
      await H.forgetSaved(page);
      const errors = await tool.open(page);
      /* The page writes its own layout into the address a moment after it opens; wait for
         that, so what is compared below is the bar's doing and nothing else's. */
      await page.waitForFunction(() => location.hash.length > 3);
      await page.waitForTimeout(600);
      const hash = await page.evaluate(() => location.hash);
      await page.evaluate(() => {
        window.__hashchanges = 0;
        addEventListener('hashchange', () => { window.__hashchanges++; });
      });
      let navigations = 0;
      page.on('framenavigated', () => { navigations++; });

      const bar = page.locator('#jumpbar');
      const barTop = async () => (await bar.boundingBox()).y;
      /* While the header is on screen the bar is up out of sight and takes no room: the
         first screen is the same as it was without one. */
      expect(await page.evaluate(() => scrollY)).toBe(0);
      expect((await bar.boundingBox()).y + (await bar.boundingBox()).height).toBeLessThanOrEqual(0);
      // a long way down, it has come down and stays at the top
      await page.evaluate(() => scrollTo(0, 3000));
      await expect.poll(barTop).toBeCloseTo(0, 0);

      for (const label of ['Map', 'Preview', 'Export', 'Settings']) {
        const b = bar.getByRole('button', { name: label, exact: true });
        await expect.poll(barTop, `the bar is down before ${label} is tapped`).toBeCloseTo(0, 0);
        const r = await b.boundingBox();
        expect(r.height, `${label} is a finger-sized target`).toBeGreaterThanOrEqual(40);
        await b.tap();
        await page.waitForTimeout(150);
        const m = await page.evaluate((ids) => {
          const t = ids.split(' ').map((id) => document.getElementById(id))
            .find((el) => el && el.getClientRects().length);
          const a = document.activeElement;
          return { id: t.id, top: t.getBoundingClientRect().top, vh: innerHeight,
                   bar: document.getElementById('jumpbar').getBoundingClientRect().bottom,
                   focused: a === t || a === t.querySelector(':scope>h2>button') };
        }, await b.getAttribute('data-jump'));
        expect(m.top, `${label} lands ${m.id} clear of the bar`).toBeGreaterThanOrEqual(m.bar - 1);
        expect(m.top, `and on the screen`).toBeLessThan(m.vh / 2);
        expect(m.focused, `${label} moves focus to ${m.id}`).toBe(true);
      }
      expect(await page.evaluate(() => location.hash), 'the layout in the address is untouched')
        .toBe(hash);
      expect(await page.evaluate(() => window.__hashchanges)).toBe(0);
      expect(navigations, 'and the page did not navigate').toBe(0);
      expect(errors).toEqual([]);
    });

  test(`${tool.name}: the section bar is in the Tab order even while it is up, and comes down for focus`,
    async ({ page }) => {
      await H.forgetSaved(page);
      const errors = await tool.open(page);
      const bar = page.locator('#jumpbar');
      expect(await page.evaluate(() => scrollY)).toBe(0);
      // Tab from the header's last control: the next stop is the bar's first button
      await page.locator('header').evaluate((h) => {
        const all = [...h.querySelectorAll('a[href],button,input,select')]
          .filter((e) => e.getClientRects().length);
        all[all.length - 1].focus();
      });
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement.closest('#jumpbar') !== null),
        'Tab reaches the bar').toBe(true);
      await expect.poll(async () => (await bar.boundingBox()).y, 'and it comes down to be seen')
        .toBeCloseTo(0, 0);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      expect(await page.evaluate(() => document.activeElement.closest('#jumpbar')),
        'Enter on it jumps, and focus leaves the bar').toBe(null);
      expect(errors).toEqual([]);
    });
}

/* The bar's scroll padding is for the pages with a bar. The guides share the stylesheet
   and have none, and there it stopped the skip link 60 px short of the top. */
test('the guide, which has no bar, keeps no room at the top for one', async ({ page }) => {
  for (const url of [H.BINS_URL, H.PLATES_URL.replace(/index\.html$/, 'guide/index.html')]) {
    await page.goto(url);
    const m = await page.evaluate(() => ({ bar: !!document.getElementById('jumpbar'),
      pad: getComputedStyle(document.documentElement).scrollPaddingTop }));
    expect(m.pad, url).toBe(m.bar ? '60px' : 'auto');
  }
});

/* A printout is narrower than 980 px, so it gets the phone's layout, and a box fixed to the
   window prints on every page: the bar, and the sheet with its bin's settings. */
test('bins: the bar and the sheet stay off a printout', async ({ page }) => {
  await H.forgetSaved(page);
  const errors = await H.openBins(page);
  await fingerDrag(page, [1, 1], [2, 2]);
  await page.evaluate(() => scrollTo(0, 3000));
  await expect.poll(async () => (await page.locator('#jumpbar').boundingBox()).y).toBeCloseTo(0, 0);
  expect((await sheet(page)).position, 'fixture: the sheet is up').toBe('fixed');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#jumpbar')).toBeHidden();
  await expect(page.locator('#s-bin')).toBeHidden();
  expect(await page.evaluate(() => getComputedStyle(document.body).paddingBottom)).toBe('0px');
  await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('#s-bin')).toBeVisible();
  expect(errors).toEqual([]);
});

/* ---- baseplates: the panels after the first ----------------------------------- */

test('baseplates opens with only the drawer panel open, from the first frame', async ({ page }) => {
  await page.addInitScript(() => {
    window.__open = [];
    const tick = () => {
      // what is drawn, not which class it has: a body laid out is a panel showing open
      const b = document.getElementById('b-printer');
      if (b) window.__open.push(b.getClientRects().length > 0);
      if (document.readyState !== 'complete') requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const errors = await H.openPlates(page);
  const panels = await page.evaluate(() => [...document.querySelectorAll('section.p')].map((s) =>
    [s.id, !s.classList.contains('closed'), s.querySelector(':scope>h2>button').getAttribute('aria-expanded')]));
  expect(panels).toEqual([
    ['s-drawer', true, 'true'], ['s-printer', false, 'false'], ['s-split', false, 'false'],
    ['s-conn', false, 'false'], ['s-mag', false, 'false'], ['s-prof', false, 'false']]);
  const frames = await page.evaluate(() => window.__open);
  expect(frames.length, 'fixture: frames were drawn with the rail in them').toBeGreaterThan(0);
  expect(frames, 'no frame drew panel 02 open first').not.toContain(true);

  // folded, not gone: a tap opens one
  await page.locator('#s-printer>h2>button').tap();
  await expect(page.locator('#bedW')).toBeVisible();

  // and the cut map is now within reach of the first screen, not 2.4 screens down
  await page.locator('#s-printer>h2>button').tap();
  const top = await page.evaluate(() => document.getElementById('cutmap').getBoundingClientRect().top + scrollY);
  expect(top).toBeLessThan(844 * 1.8);
  expect(errors).toEqual([]);
});

/* ---- the desktop is not the phone ------------------------------------------------ */

test.describe('at 1440 × 1000 with a mouse', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, hasTouch: false, isMobile: false });

  test('bins: a selected bin is still panel 03 in the rail, and there is no bar', async ({ page }) => {
    await H.forgetSaved(page);
    const errors = await H.openBins(page);
    await H.dragCells(page, [1, 1], [2, 2]);
    const read = () => page.evaluate(() => {
      const s = document.getElementById('s-bin'), rail = document.querySelector('.rail');
      const r = s.getBoundingClientRect(), q = rail.getBoundingClientRect();
      const t = document.getElementById('thickRow');
      return { position: getComputedStyle(s).position, inRail: rail.contains(s),
               x: r.x, w: r.width, h: r.height, railX: q.x, railW: q.width,
               dividersAfterWalls: t.nextElementSibling === document.getElementById('divRow') };
    });
    const m = await read();
    expect(m.position).toBe('static');
    expect(m.inRail).toBe(true);
    expect(m.x).toBeGreaterThanOrEqual(m.railX);
    expect(m.x + m.w).toBeLessThanOrEqual(m.railX + m.railW);
    expect(m.dividersAfterWalls, 'the panel keeps its desktop order').toBe(true);
    await expect(page.locator('#jumpbar')).toBeHidden();
    await expect(page.locator('#binSheetClose')).toBeHidden();

    /* The selection still sets the class at every width; the claim is that nothing on a
       desktop answers to it. Take it off and nothing moves. */
    expect(await page.evaluate(() => document.body.classList.contains('binsheet'))).toBe(true);
    await page.evaluate(() => document.body.classList.remove('binsheet'));
    expect(await read()).toEqual(m);
    // and printed this wide, the panel is the rail's and is printed with it
    await page.evaluate(() => document.body.classList.add('binsheet'));
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('#s-bin')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('baseplates: every panel that opened before still opens, and there is no bar',
    async ({ page }) => {
      const errors = await H.openPlates(page);
      const open = await page.evaluate(() => [...document.querySelectorAll('section.p')]
        .filter((s) => !s.classList.contains('closed')).map((s) => s.id));
      expect(open).toEqual(['s-drawer', 's-printer', 's-split', 's-conn', 's-mag']);
      await expect(page.locator('#jumpbar')).toBeHidden();
      expect(errors).toEqual([]);
    });

  /* A window that narrows to a phone's width and back: the dividers move up for the sheet
     and back to their desktop place, rather than staying wherever the narrow window put
     them. */
  test('bins: the dividers follow the window between the two orders', async ({ page }) => {
    await H.openBins(page);
    const after = () => page.evaluate(() =>
      document.getElementById('divRow').previousElementSibling.id);
    expect(await after()).toBe('thickRow');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    expect(await after()).toBe('binSizeHint');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(150);
    expect(await after()).toBe('thickRow');
  });
});

/* ---- the cut map and the pieces table are for a finger --------------------------------- */

/* The cut map's click targets were 11 px wide whatever the screen, and a 306 mm drawer at
   320 px puts its grid lines 14.8 px apart: a tap meant for one line landed on its
   neighbour or on nothing, on the one interaction the page is built around. For a touch a
   tap no line took goes to the nearest line within 12 px. A mouse keeps the thin target. */
for (const width of [320, 390]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 700 } });

    /* Nearest line, not wider targets. A wider target for each line was tried first, and the
       column targets then lay over every row line, so a tap on a row line made a column cut.
       What a finger needs is the nearest line to the tap, row or column alike. Positions are read
       from the lines the map drew; "6 px off" is past the 5.5 px either side that a line's
       own target takes and well inside half the gap to the next line, on both sizes. */
    const pointFor = async (page, where) => {
      await page.evaluate(() => document.getElementById('cutmap').scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(150);
      return page.evaluate((where) => {
        const svg = document.getElementById('cutmap'), m = svg.getScreenCTM();
        const at = (x, y) => { const p = svg.createSVGPoint(); p.x = x; p.y = y; const q = p.matrixTransform(m); return [q.x, q.y]; };
        const row = (j) => document.querySelector(`#cutmap .hitline[data-row="${j}"]`);
        const col = (i) => document.querySelector(`#cutmap .hitline[data-band="0"][data-col="${i}"]`);
        const n = (el, a) => parseFloat(el.getAttribute(a));
        const midX = (n(col(2), 'x1') + n(col(3), 'x1')) / 2, midY = (n(row(1), 'y1') + n(row(2), 'y1')) / 2;
        const scale = m.a;
        const off = where.off / scale;
        return where.kind === 'row'
          ? at(midX, n(row(1), 'y1') + off)           // beside row line 1, between columns 2 and 3
          : at(n(col(2), 'x1') + off, midY);          // beside column line 2, between rows 1 and 2
      }, where);
    };
    const tapAt = async (page, where) => {
      const pt = await pointFor(page, where);
      await page.touchscreen.tap(pt[0], pt[1]);
      await page.waitForTimeout(150);
    };
    /* The click event itself, sent to whatever is under the point, with no browser tap
       adjustment in front of it. Chromium moves a touch to the nearest clickable line before
       the page hears of it, so the taps above pass on the unfixed page too; they pin that this
       stays so. A browser that does not adjust a tap, or a click sent from a script, reaches
       the page as this does, and then a click a little off every line did nothing. */
    const clickAt = async (page, where) => {
      const pt = await pointFor(page, where);
      await page.evaluate(([x, y]) => {
        const el = document.elementFromPoint(x, y) || document.getElementById('cutmap');
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
      }, pt);
      await page.waitForTimeout(150);
    };
    // the cuts the page is using: its own once it is manual, the layout's before
    const cuts = (page) => page.evaluate(() => ({ mode: state.splitMode,
      rows: (state.rowCuts || layout.rowCuts).slice(), cols: (state.colCuts || layout.colCuts).map((c) => c.slice()) }));

    for (const [kind, off] of [['row', 0], ['row', 6], ['col', 0], ['col', 6]]) {
      test(`a tap ${off ? `${off} px beside` : 'on'} a ${kind} line makes that ${kind} cut, at ${width}`, async ({ page }) => {
        const errors = await H.openPlates(page, H.PLATES_URL + '#w=450&d=500');
        expect(await page.evaluate(() => matchMedia('(pointer:coarse)').matches), 'fixture: a touch screen').toBe(true);
        const before = await cuts(page);
        expect(before.mode, 'fixture: nothing cut by hand yet').not.toBe('manual');
        await tapAt(page, { kind, off });
        const after = await cuts(page);
        expect(after.mode, 'the tap made no cut').toBe('manual');
        if (kind === 'row') {
          expect(after.rows, 'a tap by a row line did not cut that row').toContain(1);
          expect(after.cols[0], 'it cut a column instead').toEqual(before.cols[0]);
        } else {
          expect(after.cols[0], 'a tap by a column line did not cut that column').toContain(2);
          expect(after.rows, 'it cut a row instead').toEqual(before.rows);
        }
        expect(errors).toEqual([]);
      });
    }

    for (const [kind, off] of [['row', 6], ['col', 6]]) {
      test(`a click ${off} px beside a ${kind} line, sent to the page as it is, makes that ${kind} cut, at ${width}`, async ({ page }) => {
        const errors = await H.openPlates(page, H.PLATES_URL + '#w=450&d=500');
        const before = await cuts(page);
        expect(before.mode, 'fixture: nothing cut by hand yet').not.toBe('manual');
        await clickAt(page, { kind, off });
        const after = await cuts(page);
        expect(after.mode, 'the click made no cut').toBe('manual');
        if (kind === 'row') {
          expect(after.rows, 'a click by a row line did not cut that row').toContain(1);
          expect(after.cols[0], 'it cut a column instead').toEqual(before.cols[0]);
        } else {
          expect(after.cols[0], 'a click by a column line did not cut that column').toContain(2);
          expect(after.rows, 'it cut a row instead').toEqual(before.rows);
        }
        expect(errors).toEqual([]);
      });
    }

    /* Six columns do not fit 278 px, so on a phone each piece is a short card: the piece
       and its size and fit, then its joints, material and the STL button. The button was at
       x = 385 to 433 on a 390 px screen, scrolled off with no cue, and the Material heading
       cut in half beside it. */
    test(`every piece's STL button and material are on screen, at ${width}`, async ({ page }) => {
      const errors = await H.openPlates(page, H.PLATES_URL + '#w=450&d=500');
      const s = await page.evaluate(() => {
        const t = document.getElementById('pieceTable');
        const edge = t.getBoundingClientRect().right;
        const rows = [...document.querySelectorAll('#pieceRows tr')];
        const right = (sel) => rows.map((r) => r.querySelector(sel).getBoundingClientRect().right);
        return { rows: rows.length, edge, vw: innerWidth, over: t.scrollWidth - t.clientWidth,
                 btn: right('button[data-dl]'), mat: right('td:nth-child(6)'), fit: right('td:nth-child(5)'),
                 heads: [...t.querySelectorAll('thead th')].filter((th) => getComputedStyle(th).display !== 'none').length,
                 visible: rows.every((r) => [...r.children].filter((c) => getComputedStyle(c).display !== 'none').length === 6) };
      });
      expect(s.rows, 'fixture: several pieces').toBeGreaterThan(2);
      expect(s.over, 'the table scrolls sideways').toBeLessThanOrEqual(1);
      for (const x of [...s.btn, ...s.mat, ...s.fit]) {
        expect(x, 'a column sits past the edge of the card').toBeLessThanOrEqual(s.edge + 0.5);
        expect(x).toBeLessThanOrEqual(s.vw);
      }
      expect(s.visible, 'every column but the one that repeats Size is shown').toBe(true);
      /* The heading row stays for a screen reader, so it has to name the columns that are
         there: with one cell hidden and its heading not, each value read under the heading
         of the column before it. */
      expect(s.heads, 'a column heading for each cell that is shown').toBe(6);
      // and the button is still the one that downloads the piece
      await expect(page.locator('#pieceRows button[data-dl="A1"]')).toBeEnabled();
      expect(errors).toEqual([]);
    });
  });
}

/* A mouse keeps what it had: thin lines, and the table a table; so does the bins page, whose
   own pieces table shares the stylesheet and is not this one. */
test.describe('with a mouse, and on the other page', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, hasTouch: false, isMobile: false });
  test('baseplates: thin hit lines and a table of rows', async ({ page }) => {
    const errors = await H.openPlates(page);
    const s = await page.evaluate(() => ({
      stroke: parseFloat(getComputedStyle(document.querySelector('#cutmap .hitline')).strokeWidth),
      row: getComputedStyle(document.querySelector('#pieceRows tr')).display,
      grid: getComputedStyle(document.querySelector('#pieceRows td:nth-child(2)')).display }));
    expect(s).toEqual({ stroke: 11, row: 'table-row', grid: 'table-cell' });
    expect(errors).toEqual([]);
  });
  /* A touch laptop's main pointer is its trackpad, so the page is not "coarse", but a finger on
     its screen sends a click that says so. A mouse click a few px off a line still does nothing. */
  test('baseplates: a finger on a mouse-first screen gets the nearest line, a mouse does not', async ({ page }) => {
    const errors = await H.openPlates(page, H.PLATES_URL + '#w=450&d=500');
    expect(await page.evaluate(() => matchMedia('(pointer:coarse)').matches), 'fixture: a mouse-first screen').toBe(false);
    const clickBesideRow = (pointerType) => page.evaluate((pointerType) => {
      const svg = document.getElementById('cutmap'), m = svg.getScreenCTM();
      const n = (el, a) => parseFloat(el.getAttribute(a));
      const row = document.querySelector('#cutmap .hitline[data-row="1"]');
      const col2 = document.querySelector('#cutmap .hitline[data-band="0"][data-col="2"]');
      const col3 = document.querySelector('#cutmap .hitline[data-band="0"][data-col="3"]');
      const p = svg.createSVGPoint();
      p.x = (n(col2, 'x1') + n(col3, 'x1')) / 2; p.y = n(row, 'y1') + 6 / m.a;   // 6 px beside row line 1
      const q = p.matrixTransform(m);
      const el = document.elementFromPoint(q.x, q.y) || svg;
      el.dispatchEvent(new PointerEvent('click', { bubbles: true, clientX: q.x, clientY: q.y, pointerType }));
      return state.splitMode;
    }, pointerType);
    expect(await clickBesideRow('mouse'), 'a mouse click off the line made a cut').not.toBe('manual');
    expect(await clickBesideRow('touch'), 'a finger off the line made no cut').toBe('manual');
    expect(await page.evaluate(() => (state.rowCuts || layout.rowCuts).slice())).toContain(1);
    expect(errors).toEqual([]);
  });
  test('bins: the plates table is still a table on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = await H.openBins(page);
    const rows = await page.evaluate(() => [...document.querySelectorAll('table.pieces tbody tr')]
      .map((r) => getComputedStyle(r).display));
    expect(rows.every((d) => d === 'table-row'), rows.join()).toBe(true);
    expect(errors).toEqual([]);
  });
});
