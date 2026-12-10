/* Browser-level checks for the things a mouse never notices.
 *
 * Every case here is a finding from a review that drove the real pages, so like the
 * rest of test/ui this is a record of bugs rather than a wish list. The worst of them
 * was not a rough edge: panels 01 and 02 load collapsed, a collapsed panel's body is
 * display:none, and the header was a bare <h2> with a click listener — so the drawer
 * size and the printer bed were not reachable by keyboard at all. Not slow to reach.
 * Absent. The baseplates page had the same shape and the same bug in panel 06, the
 * socket profile, which is why the panel cases below run against both tools.
 *
 * Each assertion is written to fail against the code as it was. Where a test could
 * pass by accident — a label written once into the markup, an aria attribute that
 * never moves — it checks the value CHANGES with the state as well as matching it.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const path = require('path');
const { pathToFileURL } = require('url');
const H = require('./helpers.js');

const pageUrl = (rel) => pathToFileURL(path.join(H.ROOT, rel)).href;

const OWNED_PAGES = [
  ['baseplates', 'index.html'],
  ['bins', 'bins/index.html'],
  ['guide', 'guide/index.html'],
  ['guide/split', 'guide/split/index.html'],
  ['guide/drawer-sizes', 'guide/drawer-sizes/index.html'],
];

/* Both tools have the same rail of collapsing panels, and both ship at least one of
   them closed, so the panel cases below run against each. The closed panel and the
   first field inside it differ — bins loads 01 and 02 closed, baseplates loads 06 —
   and that is the whole of what the two pages disagree about here. */
const PANEL_TOOLS = [
  { name: 'bins', open: H.openBins, closed: 's-drawer', field: 'drawerW' },
  { name: 'baseplates', open: H.openPlates, closed: 's-prof', field: 'tolerance' },
];

/* Tab forward until `match` is happy, and say where focus ended up. Bounded, because
   the tab ring wraps: without a cap a control that is never reachable spins forever
   instead of failing. */
async function tabUntil(page, match, limit = 60) {
  const seen = [];
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return null;
      const sec = a.closest('section.p');
      return {
        tag: a.tagName,
        id: a.id,
        text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
        section: sec ? sec.id : null,
        inHeader: !!a.closest('section.p>h2'),
        expanded: a.getAttribute('aria-expanded'),
      };
    });
    if (at) seen.push(at);
    if (at && match(at)) return { hit: at, seen };
  }
  return { hit: null, seen };
}

/* ---- the collapsed panel ------------------------------------------------- */

/* Enter and Space are tested separately rather than in a loop over the two keys,
   because they reach a button by different routes — Enter fires click on keydown,
   Space on keyup — and a hand-rolled key handler has historically got exactly one
   of them right. */
for (const tool of PANEL_TOOLS) for (const key of ['Enter', 'Space']) {
  test(`${tool.name}: a keyboard can reach a collapsed panel header and open it with ${key}`,
    async ({ page }) => {
      await tool.open(page);

      // the panel has to actually be collapsed, or this test proves nothing
      await expect(page.locator('#' + tool.closed)).toHaveClass(/closed/);
      await expect(page.locator('#' + tool.field)).toBeHidden();

      const { hit, seen } = await tabUntil(page, (a) => a.section === tool.closed && a.inHeader);
      expect(hit,
        `Tab never stopped on the header of #${tool.closed}, so its fields cannot be reached. ` +
        'Focus visited: ' + seen.map((s) => s.tag + '#' + s.id).join(' → ')).not.toBeNull();
      expect(hit.expanded).toBe('false');

      await page.keyboard.press(key);
      await expect(page.locator('#' + tool.closed)).not.toHaveClass(/closed/);
      await expect(page.locator('#' + tool.field)).toBeVisible();
      // and the field is now genuinely usable from where the keyboard already is
      await page.keyboard.press('Tab');
      await expect(page.locator('#' + tool.field)).toBeFocused();
    });
}

for (const tool of PANEL_TOOLS)
test(`${tool.name}: aria-expanded tracks the panel, in both directions`, async ({ page }) => {
  await tool.open(page);

  const read = () => page.evaluate(() =>
    [...document.querySelectorAll('section.p')].map((s) => {
      const b = s.querySelector(':scope>h2>button');
      return { id: s.id, open: !s.classList.contains('closed'),
               expanded: b ? b.getAttribute('aria-expanded') : null };
    }));

  const before = await read();
  expect(before.length).toBeGreaterThan(2);
  for (const p of before) {
    expect(p.expanded, `${p.id} has no header button`).not.toBeNull();
    expect(p.expanded, `${p.id} starts out of step with its own class`)
      .toBe(String(p.open));
  }
  // the two states have to both be represented, or "matches" is a coincidence
  expect(new Set(before.map((p) => p.expanded)).size).toBe(2);

  // toggle every one of them, so a value written once into the markup is caught
  await page.evaluate(() =>
    document.querySelectorAll('section.p>h2>button').forEach((b) => b.click()));

  const after = await read();
  for (let i = 0; i < after.length; i++) {
    expect(after[i].open, `${after[i].id} did not toggle`).toBe(!before[i].open);
    expect(after[i].expanded, `${after[i].id} left aria-expanded behind`)
      .toBe(String(after[i].open));
  }
});

/* ---- the map and the preview --------------------------------------------- */

test('the map says what it is showing, and keeps saying it as the drawer fills',
  async ({ page }) => {
    await H.openBins(page);

    const label = () => page.locator('#fillmap').getAttribute('aria-label');
    const empty = await label();
    expect(empty).toBeTruthy();
    expect(empty).toMatch(/no bins on this layer/i);
    expect(empty).toMatch(/layer 1 of 1/i);
    // the grid size is read out, and it is the real one rather than a guess
    const g = await page.evaluate(() => { const q = grid(); return [q.nx, q.ny]; });
    expect(empty).toContain(`${g[0]} by ${g[1]} cells`);

    await H.dragCells(page, [0, 0], [2, 1]);       // a 3x2 bin in the front-left corner
    const filled = await label();
    expect(filled, 'the label never changed, so it is markup rather than state')
      .not.toBe(empty);
    expect(filled).toMatch(/1 bin on this layer/i);
    expect(filled).toContain('3 by 2 at column 1, row 1');

    // and it follows a layer change, which is the state you are most likely to lose
    await page.locator('#addLayer').click();
    await page.waitForTimeout(200);
    const layer2 = await label();
    expect(layer2).toMatch(/layer 2 of 2/i);
    expect(layer2).toMatch(/no bins on this layer/i);
  });

/* The Steps switch is two buttons in a group named by its label, each saying whether it
   is the one on, and worked from the keyboard like any button. What it changes is how
   the map draws, which a screen reader cannot see, so the map's own label says it. */
test('the steps switch is a labelled pair a keyboard can work, and the map says which',
  async ({ page }) => {
    await H.openBins(page);
    const group = page.getByRole('group', { name: 'Steps' });
    await expect(group.getByRole('button')).toHaveText(['Whole cells', 'Half cells']);
    const pressed = () => page.evaluate(() => ['stepWhole', 'stepHalf'].map((id) =>
      document.getElementById(id).getAttribute('aria-pressed')));
    const label = () => page.locator('#fillmap').getAttribute('aria-label');
    expect(await pressed()).toEqual(['true', 'false']);
    expect(await label()).not.toMatch(/half-cell steps/);

    const { hit } = await tabUntil(page, (a) => a.id === 'stepHalf');
    expect(hit, 'never tabbed onto the Half cells button').not.toBeNull();
    await page.keyboard.press('Enter');
    expect(await pressed()).toEqual(['false', 'true']);
    expect(await label()).toMatch(/Drawing in half-cell steps\.$/);

    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => document.activeElement.id)).toBe('stepWhole');
    await page.keyboard.press('Space');
    expect(await pressed()).toEqual(['true', 'false']);
    expect(await label()).not.toMatch(/half-cell steps/);
    // why a place was refused is said where a screen reader hears it
    await expect(page.locator('#stepWhy')).toHaveAttribute('role', 'status');
  });

test('the 3D preview is labelled with what it contains', async ({ page }) => {
  await H.openBins(page);
  const label = () => page.locator('#three').getAttribute('aria-label');

  expect(await label()).toMatch(/empty/i);
  await H.dragCells(page, [0, 0], [1, 1]);
  const filled = await label();
  expect(filled).toMatch(/1 bin over 1 layer/i);
  expect(filled).toMatch(/tallest stack [\d.]+ millimetres/i);
});

/* The same for the baseplates preview, which had neither the role nor a label at all —
   on the tool the site opens on. Written to fail against a label that merely exists:
   every fact in it is compared against the page's own model, and both the grid and the
   joint are moved to check the label moves with them. A label set once and left is the
   failure mode the bins page has shipped, where an early return skips the update and it
   reads "loading" for the life of the session. */
test('the baseplates preview is labelled, and the label follows the design',
  async ({ page }) => {
    await H.openPlates(page);
    const label = () => page.locator('#three').getAttribute('aria-label');

    expect(await page.locator('#three').getAttribute('role')).toBe('img');

    const first = await label();
    const m = await page.evaluate(() =>
      ({ nx: layout.nx, ny: layout.ny, n: layout.pieces.length }));
    expect(first).toContain(`${m.nx} by ${m.ny} cell baseplate`);
    expect(first).toContain(`${m.n} piece`);
    expect(first, 'fixture: the default joint is dovetail tabs').toMatch(/dovetail tabs/);

    // the joint moves, and the label with it
    await H.setFields(page, { connector: 'hclip' });
    const joint = await label();
    expect(joint, 'the label ignored the joint changing').not.toBe(first);
    expect(joint).toMatch(/H-clips/);

    // and so does the grid
    await H.setFields(page, { drawerW: 500 });
    const bigger = await label();
    const m2 = await page.evaluate(() => [layout.nx, layout.ny]);
    expect(m2[0], 'fixture: the drawer must really have gained cells')
      .toBeGreaterThan(m.nx);
    expect(bigger).toContain(`${m2[0]} by ${m2[1]} cell baseplate`);

    // and it does not go on describing a design that is no longer possible
    await H.setField(page, 'drawerW', '');
    await page.waitForTimeout(900);
    const gone = await label();
    expect(gone, 'the label outlived the design').not.toBe(bigger);
    expect(gone).toMatch(/nothing to show/i);
  });

/* ---- structure ----------------------------------------------------------- */

for (const [name, rel] of OWNED_PAGES) {
  test(`${name} has one main landmark and a skip link that reaches it`,
    async ({ page }) => {
      await page.goto(pageUrl(rel));
      await expect(page.locator('main')).toHaveCount(1);

      const skip = page.locator('a.skip');
      await expect(skip).toHaveCount(1);
      // it is the first thing Tab finds, or it is not a skip link
      await page.keyboard.press('Tab');
      await expect(skip).toBeFocused();
      // and visible once focused — parked off-screen until then is fine, hidden is not
      await expect(skip).toBeInViewport();

      const target = await skip.getAttribute('href');
      expect(target).toMatch(/^#\w/);
      /* window.Node, not the bare name. src/core.js declares `class Node` for the BSP
         tree at top level, which puts a binding in the global lexical scope and
         shadows the DOM interface for everything evaluated in the page afterwards —
         so a bare `Node.DOCUMENT_POSITION_PRECEDING` is undefined on the tools and
         this check silently passed nothing. The window property is untouched, because
         a class declaration does not become one. */
      const landed = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        el.focus();
        return { ok: document.activeElement === el, afterHeader:
          !!(el.compareDocumentPosition(document.querySelector('header')) &
             window.Node.DOCUMENT_POSITION_PRECEDING) };
      }, target);
      expect(landed, `${target} does not exist`).not.toBeNull();
      /* Honest about its reach: on the guide pages, deleting tabindex="-1" fails this
         assertion, which is the point of it. On the tools it does not, because the
         stage is a scroll container and Chrome makes those focusable on their own —
         so in Chromium the attribute is redundant there. It stays in the markup
         because that is a Chrome behaviour, not a specified one, and this suite runs
         one engine. Do not read a pass here as proof the attribute is present. */
      expect(landed.ok, 'the skip target cannot take focus, so Tab carries on from the nav')
        .toBe(true);
      expect(landed.afterHeader, 'the skip target sits before the nav it should skip')
        .toBe(true);
    });

  test(`${name} puts no interactive content inside a link`, async ({ page }) => {
    await page.goto(pageUrl(rel));
    const bad = await page.evaluate(() =>
      [...document.querySelectorAll('a button, a a, a input, a select, a textarea')]
        .map((e) => e.outerHTML.slice(0, 90)));
    expect(bad, 'interactive content inside an <a> is invalid HTML').toEqual([]);
  });
}

/* ---- the tip jar --------------------------------------------------------- */

test('the tip jar is not covering the page the moment you arrive', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await H.openBins(page);

  await expect(page.locator('#kofi')).toBeHidden();
  // nothing has reserved space for a panel that is not there
  expect(await page.evaluate(() =>
    document.documentElement.classList.contains('kofi-on'))).toBe(false);

  await page.mouse.wheel(0, 400);
  await expect(page.locator('#kofi')).toBeVisible();
  expect(await page.evaluate(() =>
    document.documentElement.classList.contains('kofi-on'))).toBe(true);

  // and dismissing it takes the reserved space away with it
  await page.locator('#kofiX').click();
  await expect(page.locator('#kofi')).toBeHidden();
  expect(await page.evaluate(() =>
    document.documentElement.classList.contains('kofi-on'))).toBe(false);
});

test('a dismissed tip jar stays dismissed across a reload', async ({ page }) => {
  await H.openBins(page);
  await page.mouse.wheel(0, 400);
  await expect(page.locator('#kofi')).toBeVisible();
  await page.locator('#kofiX').click();

  await page.reload();
  await page.waitForFunction(() => !!document.getElementById('fillmap'));
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(300);
  await expect(page.locator('#kofi')).toBeHidden();
});

/* ---- focus you can see --------------------------------------------------- */

/* .seg sets overflow:hidden to round the group's ends, and a focus ring is drawn
   OUTSIDE the element by definition, so the group clipped it away — tabbing onto a
   layer button left a faint background shift as the only cue. The fix is a ring drawn
   inside the button, which is what a negative offset means, so that is what is
   asserted: a positive or zero offset is the bug coming back. */
test('a focused segmented button draws a ring the group cannot clip', async ({ page }) => {
  await H.openBins(page);
  const { hit } = await tabUntil(page, (a) => a.text.startsWith('Layer 1'));
  expect(hit, 'never tabbed onto a segmented control').not.toBeNull();

  const ring = await page.evaluate(() => {
    const s = getComputedStyle(document.activeElement);
    return { width: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset),
             style: s.outlineStyle, clipped: getComputedStyle(
               document.activeElement.parentElement).overflow };
  });
  expect(ring.clipped, 'the group no longer clips, so this test is measuring nothing')
    .toBe('hidden');
  expect(ring.style).not.toBe('none');
  expect(ring.width).toBeGreaterThan(0);
  expect(ring.offset).toBeLessThan(0);
});

test('reduced motion reaches every transition, not just the scrollbar', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await H.openBins(page);
  await page.evaluate(() => document.documentElement.classList.add('kofi-on'));

  const moving = await page.evaluate(() => {
    const out = [];
    const check = (sel, name) => {
      const el = document.querySelector(sel);
      if (!el) { out.push(name + ' (missing)'); return; }
      const t = getComputedStyle(el).transitionProperty;
      if (t && t !== 'none') out.push(name + ': ' + t);
    };
    check('section.p .caret', 'panel caret');
    check('.tog input', 'toggle knob');
    check('#kofi', 'tip jar');
    check('a.skip', 'skip link');
    check('header nav a', 'nav tab');
    return out;
  });
  expect(moving, 'these still animate under prefers-reduced-motion').toEqual([]);
});

/* ---- the baseplates page: the split, the cut map and the checks, for a keyboard and a
   screen reader. The first thing each of these found is that the page was silent or
   unreachable there, so each is written to fail on the page as it was. ---------------- */

/* The four split buttons said which mode was picked by a CSS class alone, so a screen
   reader read "Balanced, button" four times, and a click on the map that moved the split to
   Manual changed nothing it could say. aria-pressed is checked on every button, not only on
   the picked one: three that say "false" are three a reader can tell are off. */
test('baseplates: the split buttons say which is picked, and a click on the map moves it to Manual',
  async ({ page }) => {
    await H.openPlates(page);
    const pressed = () => page.$$eval('#splitSeg button',
      (bs) => bs.map((b) => [b.dataset.v, b.getAttribute('aria-pressed')]));
    const onlyThis = async (v) => {
      const all = await pressed();
      expect(all.map(([, p]) => p).sort(), `every button says whether it is pressed: ${JSON.stringify(all)}`)
        .toEqual(['false', 'false', 'false', 'true']);
      expect(all.filter(([, p]) => p === 'true').map(([k]) => k)).toEqual([v]);
    };
    await expect(page.getByRole('group', { name: 'Split mode' })).toBeVisible();
    await onlyThis('balanced');
    await expect(page.getByRole('button', { name: 'Balanced', pressed: true })).toBeVisible();

    await page.click('#splitSeg button[data-v="plates"]');
    await onlyThis('plates');
    await expect(page.getByRole('button', { name: 'Fewest plates', pressed: true })).toBeVisible();

    // the stray click on a grid line, which is what makes a split manual
    await page.evaluate(() => document.querySelector('#cutmap .hitline')
      .dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await onlyThis('manual');
    await expect(page.getByRole('button', { name: 'Manual', pressed: true })).toBeVisible();
  });

/* Manual split is the only way to fix a piece that is too big for the bed, and its only
   input was a click on a 11 px line in an image: no keyboard could reach it. The same lines
   are a list of tick boxes now. This walks it as a keyboard user would — Tab to the box,
   Space to tick it — and checks what a cut is: the split goes to Manual, there is one piece
   more, the box keeps focus through the redraw, the map and the list agree, and Undo takes
   it back. */
test('baseplates: a cut can be made, unmade and undone from the keyboard, through the list of cuts',
  async ({ page }) => {
    await H.openPlates(page);
    const model = () => page.evaluate(() => ({
      mode: state.splitMode, pieces: layout.pieces.length,
      rows: layout.rowCuts.slice(), cols: layout.colCuts.map((c) => c.slice()),
    }));
    const before = await model();
    expect(before.mode, 'fixture: starts on an automatic split').not.toBe('manual');

    // closed, it costs the page nothing
    expect(await page.locator('#cutChecksBody input').count()).toBe(0);

    await expect(page.locator('#cutDetails summary'), 'no list of cuts on the page').toHaveCount(1);
    await page.focus('#cutDetails summary');
    await page.keyboard.press('Enter');
    await expect(page.locator('#cutDetails')).toHaveAttribute('open', '');
    // the toggle event draws the list a moment after the fold opens
    await page.waitForFunction(() => document.getElementById('cutChecksBody').children.length > 0);
    expect(await page.locator('#cutChecksBody input[data-cut]').count(),
      'a box for every grid line the map has a target for').toBe(
      await page.locator('#cutmap .hitline').count());

    // the list shows the cuts the layout has, each as ticked and nothing else
    const agrees = () => page.evaluate(() => {
      const bad = [];
      document.querySelectorAll('#cutChecksBody input[data-row]').forEach((el) => {
        if (el.checked !== layout.rowCuts.includes(+el.dataset.row)) bad.push(el.dataset.cut);
      });
      document.querySelectorAll('#cutChecksBody input[data-band]').forEach((el) => {
        if (el.checked !== layout.colCuts[+el.dataset.band].includes(+el.dataset.col)) bad.push(el.dataset.cut);
      });
      return bad;
    });
    expect(await agrees(), 'ticked where the layout cuts').toEqual([]);

    // Tab from the summary to a box that is not ticked: the second column of the front band
    const target = 'c0-2';
    let reached = false;
    for (let i = 0; i < 40 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate((t) => document.activeElement.dataset.cut === t, target);
    }
    expect(reached, 'Tab never reached the tick box').toBe(true);
    expect(await page.evaluate(() => document.activeElement.checked)).toBe(false);

    await page.keyboard.press('Space');
    const cut = await model();
    expect(cut.mode, 'a cut from the list is a manual split, as a click on the map is').toBe('manual');
    expect(cut.pieces).toBe(before.pieces + 1);
    expect(cut.cols[0]).toContain(2);
    expect(await page.evaluate(() => document.activeElement.dataset.cut),
      'the redraw dropped focus off the box').toBe(target);
    expect(await page.evaluate(() => document.activeElement.checked)).toBe(true);
    expect(await agrees()).toEqual([]);
    await expect(page.getByRole('button', { name: 'Manual', pressed: true })).toBeVisible();
    // and it is a cut on the map too, not only in the list
    expect(await page.locator('#cutmap .cutline').count()).toBeGreaterThan(
      before.rows.length + before.cols.reduce((n, c) => n + c.length, 0));

    // Space again takes it away
    await page.keyboard.press('Space');
    const gone = await model();
    expect(gone.pieces).toBe(before.pieces);
    expect(gone.cols[0]).not.toContain(2);

    // a row cut, across the whole plate: the first row line
    await page.focus('#cutChecksBody input[data-cut="r1"]');
    await page.keyboard.press('Space');
    const rowed = await model();
    expect(rowed.rows).toContain(1);
    expect(rowed.pieces).toBeGreaterThan(before.pieces);
    expect(await agrees()).toEqual([]);

    /* A column in a band that is not the first, now that the row cut has made three: its
       box names its own band, so the other two are left alone, and the focus that comes
       back is on it and not on the same column of the first band. Every band starts with the
       same cuts, so a box that cut the wrong band would show only here. */
    await page.focus('#cutChecksBody input[data-cut="c1-3"]');
    await page.keyboard.press('Space');
    const later = await model();
    expect(later.cols.length, 'fixture: the row cut made three bands').toBe(3);
    expect(later.cols[1]).toContain(3);
    expect(later.cols[0]).not.toContain(3);
    expect(later.cols[2]).not.toContain(3);
    expect(await page.evaluate(() => document.activeElement.dataset.cut)).toBe('c1-3');
    expect(await agrees()).toEqual([]);

    // Undo is the page's own, and one step is one cut: the column, then the row
    await expect(page.locator('#undoBtn')).toBeEnabled();
    await page.click('#undoBtn');
    const undone = await model();
    expect(undone.cols[1]).not.toContain(3);
    expect(undone.rows).toContain(1);
    expect(await agrees()).toEqual([]);
    await page.click('#undoBtn');
    expect((await model()).rows).not.toContain(1);
    expect(await agrees()).toEqual([]);
  });

/* A split into more than the 60 pieces the page allows is an error to fix, not a grid too big
   to cut: the boxes stay, so the cut that went over can be unticked from the keyboard. They
   were swapped for "the grid is larger than this tool will build", with nothing left to
   work, and focus went to the page. */
test('baseplates: past 60 pieces the list of cuts stays, to take a cut away', async ({ page }) => {
  /* One band with the four column cuts the Balanced split makes at this size. They are in the link
     because "cc=" is a band with no cuts, and this fixture wants five pieces to a band. */
  await page.goto(H.PLATES_URL + '#w=1260&d=1260&sp=manual&rc=&cc=6.12.18.24');
  await page.waitForFunction(() => typeof layout !== 'undefined' && layout && layout.nx > 20);
  await page.focus('#cutDetails summary');
  await page.keyboard.press('Enter');
  await expect(page.locator('#cutChecksBody input').first()).toBeVisible();
  const pieces = () => page.evaluate(() => layout.pieces.length);
  expect(await pieces(), 'fixture: a drawer of many cells, under the limit').toBeLessThan(60);
  // cut across the whole plate until it is over the limit
  for (let j = 1; j < 30 && await pieces() <= 60; j++)
    await page.evaluate((j) => document.querySelector(`#cutChecksBody input[data-cut="r${j}"]`).click(), j);
  const over = await pieces();
  expect(over, 'fixture: over the limit').toBeGreaterThan(60);
  await expect(page.locator('#cutChecksBody')).not.toContainText('larger than this tool');
  expect(await page.locator('#cutChecksBody input[data-row]:checked').count()).toBeGreaterThan(0);
  // and a keyboard can take the last cut away again
  const last = await page.evaluate(() => [...document.querySelectorAll('#cutChecksBody input[data-row]:checked')]
    .pop().dataset.cut);
  await page.focus(`#cutChecksBody input[data-cut="${last}"]`);
  await page.keyboard.press('Space');
  expect(await pieces()).toBeLessThan(over);
  expect(await page.evaluate(() => document.activeElement.dataset.cut), 'focus left the list').toBe(last);
});

/* With no grid to lay (#100: a blank, out-of-range or under-one-cell size, or margins with
   no room for a cell) the map says "no grid" and draws no cut lines, so the list of cuts must
   not offer boxes for the clamped drawer behind it: ticking one would edit a plate nobody can
   see and flip the split to Manual. It says what the map says, and the boxes return with a
   good size. */
test.describe('baseplates: the list of cuts offers nothing to tick while there is no grid', () => {
  const list = (page) => page.evaluate(() => ({
    boxes: document.querySelectorAll('#cutChecksBody input').length,
    text: document.getElementById('cutChecksBody').textContent,
    summary: document.getElementById('gridSummary').textContent,
    mode: state.splitMode,
  }));
  const openList = async (page) => {
    await page.focus('#cutDetails summary');
    await page.keyboard.press('Enter');
    await expect(page.locator('#cutDetails')).toHaveAttribute('open', '');
    // the toggle event draws the list a moment after the fold opens
    await page.waitForFunction(() => document.getElementById('cutChecksBody').children.length > 0);
  };
  const cases = [
    ['a blank width', 'drawerW', ''], ['a zero width', 'drawerW', '0'],
    ['a width past the limit', 'drawerW', '99999'], ['a width under one cell', 'drawerW', '30'],
    ['a blank depth', 'drawerD', ''],
  ];
  for (const [what, id, value] of cases) {
    test(what, async ({ page }) => {
      const errors = await H.openPlates(page);
      await openList(page);
      await expect(page.locator('#cutChecksBody input').first(), 'fixture: boxes while the size is good').toBeAttached();
      await H.setField(page, id, value);
      const s = await list(page);
      expect(s.summary).toMatch(/^Grid: (enter a valid drawer size first|the margins)/);
      expect(s.boxes, 'tick boxes for a drawer the map does not show').toBe(0);
      expect(s.text, 'the list does not say what the map says').toContain(s.summary);
      expect(s.mode, 'nothing was ticked').not.toBe('manual');
      await H.setField(page, id, '306');
      const back = await list(page);
      expect(back.boxes, 'the list did not come back with a good size').toBeGreaterThan(0);
      expect(back.boxes).toBe(await page.locator('#cutmap .hitline').count());
      expect(errors).toEqual([]);
    });
  }

  test('margins that leave no room for a cell', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(H.PLATES_URL + '#w=306&d=306&mm=custom&ml=200&mr=200');
    await page.waitForFunction(() => /not building/.test(document.getElementById('pieceTail').textContent));
    await openList(page);
    const s = await list(page);
    expect(s.summary).toBe('Grid: the margins leave no room for a cell.');
    expect(s.boxes, 'tick boxes for a drawer the map does not show').toBe(0);
    expect(s.text).toContain(s.summary);
    expect(errors).toEqual([]);
  });
});

/* A screen reader says what is written into a live region, and says it again for a write
   that put the same words back. drawWarnings runs a dozen times for one change, so the
   rows are left alone when they would read the same. The pieces line is read once a build
   settles — "6 ready" — and not for the "building 3/6" count that ticks up through it. */
test('baseplates: the checks and the pieces line are live regions that speak once',
  async ({ page }) => {
    await H.openPlates(page);
    expect(await page.getAttribute('#warnings', 'role')).toBe('status');
    expect(await page.getAttribute('#pieceLive', 'role')).toBe('status');

    // a design that has a check on it: a joint that brings its own floor
    await H.setField(page, 'connector', 'puzzle');
    const same = await page.evaluate(() => {
      const row = document.querySelector('#warnings .w');
      if (!row) return null;
      drawWarnings(); drawWarnings();
      return row === document.querySelector('#warnings .w');
    });
    expect(same, 'fixture: the design has a check to show').not.toBeNull();
    expect(same, 'the same checks were written into the live region again').toBe(true);
    // ...and a check that changes is written
    await H.setField(page, 'connector', 'dovetail');
    expect(await page.locator('#warnings .w').count()).toBe(0);

    /* Nothing left running before it is recorded, or a build still going from the changes
       above would put its "ready" into the record as well. The 400 ms is the page's 260 ms wait
       before a build starts, which "ready" on screen does not yet mean has: until then the
       last design's pieces are still what the table lists. */
    const settled = async () => {
      await page.waitForTimeout(400);
      await page.waitForFunction(() => document.getElementById('status').textContent === '' &&
        !!printPlan && /ready/.test(document.getElementById('pieceTail').textContent),
      null, { timeout: 60000 });
    };
    await settled();
    // what #pieceLive says over a rebuild: recorded as it is written
    await page.evaluate(() => {
      window.__said = [];
      new MutationObserver(() => window.__said.push(document.getElementById('pieceLive').textContent))
        .observe(document.getElementById('pieceLive'), { childList: true, characterData: true, subtree: true });
    });
    await H.setField(page, 'drawerW', 330);
    await settled();
    const said = await page.evaluate(() => window.__said.filter(Boolean));
    expect(said.filter((t) => /building/.test(t)), 'the build count was read out').toEqual([]);
    expect(said.length, `said once the build was done: ${JSON.stringify(said)}`).toBe(1);
    expect(said[0]).toBe(await page.textContent('#pieceTail'));

    /* A size typed back over a blank one inside the build's wait: the pieces still held are
       the last design's (dropBuild has emptied them), and "ready" must be said once, when
       the build is done, and not at once as well. */
    await page.evaluate(() => { window.__said.length = 0; });
    await page.evaluate(() => {
      const e = document.getElementById('drawerW');
      for (const v of ['', '330']) {
        e.value = v;
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await settled();
    const again = await page.evaluate(() => window.__said.filter((t) => /ready/.test(t)));
    expect(again, `ready, said before the new design was built: ${JSON.stringify(again)}`).toHaveLength(1);

    /* Blocked by a check that is not a stop: no cuts left, so the one piece is bigger than the
       bed. The pieces line says so, as it does for a blank size. The boxes are unticked from
       the list, since a drawer this size has no other cuts to take away. */
    await page.focus('#cutDetails summary');
    await page.keyboard.press('Enter');
    await expect(page.locator('#cutChecksBody input').first()).toBeVisible();
    for (let i = 0; i < 20; i++)
      if (!await page.evaluate(() => { const b = document.querySelector('#cutChecksBody input:checked');
        if (b) b.click(); return !!b; })) break;
    await expect(page.locator('#warnings')).toContainText(/exceeds the \d+ × \d+ bed/);
    await expect(page.locator('#pieceLive')).toHaveText(/not building/);

    // and for a size that is not one: said, and it is the line the visible tail shows
    await H.setField(page, 'drawerW', '');
    await expect(page.locator('#pieceLive')).toHaveText(/not building/);
    expect(await page.textContent('#pieceTail')).toMatch(/not building/);
  });

/* Four buttons in the table all read "STL". Their name now says which piece, so a list of
   the page's buttons is a list of different things; the words "STL" are still in each, so
   a voice command that says what is on the button still finds it. */
test('baseplates: each piece has its own download button, by name', async ({ page }) => {
  await H.openPlates(page);
  const names = await page.$$eval('#pieceRows button[data-dl]', (bs) => bs.map((b) => b.getAttribute('aria-label')));
  const ids = await page.evaluate(() => layout.pieces.map((p) => p.id));
  expect(names.length, 'fixture: more than one piece').toBeGreaterThan(1);
  expect(new Set(names).size, `names: ${JSON.stringify(names)}`).toBe(names.length);
  expect(names).toEqual(ids.map((id) => `Download piece ${id} (STL)`));
  // the accessible name, as the browser works it out, and the visible word inside it
  for (const id of ids) {
    const b = page.locator(`#pieceRows button[data-dl="${id}"]`);
    await expect(b).toHaveAccessibleName(`Download piece ${id} (STL)`);
    await expect(b).toHaveText('STL');
  }
});
