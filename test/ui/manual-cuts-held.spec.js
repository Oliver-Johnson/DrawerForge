/* Manual split cuts survive a drawer size that is blank, or on its way to another figure.
 *
 * A blank size field is read as its lowest figure (a blank width is 1 mm, a grid of one
 * cell), and the cuts were then clamped to that grid and written back, so they were gone
 * when the width came back. Typing a new width did the same on the way: "200" over "168"
 * passes through "2" and "20", both valid, both a grid with no room for a cut. A cut a
 * person had clicked in was lost to a keystroke.
 *
 * The design is compared as the link string the page serialises, as in plates-undo.spec.js,
 * so "the cuts are back" is checked as the very design that was there, not as a count of
 * lines on the map. Typing is done with the real keyboard, key by key, because the figure
 * the field passes through is the point.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

/* Four columns and three rows at the default 42 mm pitch, cut across after the first row and
   down after the second column of the front band, and after the first and third of the other. */
const LINK = '#w=168&d=126&sp=manual&rc=1&cc=2_1.3';

const design = (page) => page.evaluate(() => encodeDesc(descriptor()));
const cuts = (page) => page.evaluate(() => [layout.rowCuts, layout.colCuts]);
const CUT_ALL = [[1], [[2], [1, 3]]];
const undoBtn = (page) => page.locator('#undoBtn');

async function arrive(page) {
  await H.forgetSaved(page);
  const errors = await H.openPlates(page, H.PLATES_URL + LINK);
  expect(await cuts(page), 'the link has to arrive with its cuts').toEqual(CUT_ALL);
  return errors;
}

// the whole figure replaced by keystrokes, then the field left, as a person does it
async function typeOver(page, text) {
  const w = page.locator('#drawerW');
  await w.focus();
  await w.selectText();
  await page.keyboard.type(text);
  await w.press('Tab');
}

test('a blank drawer width keeps the cuts, and they are back with the figure', async ({ page }) => {
  const errors = await arrive(page);
  const original = await design(page);

  await page.locator('#drawerW').fill('');
  await expect(page.locator('#errDrawerW'), 'the blank field says so').toContainText('blank');
  // the cut map holds a one-cell-wide grid meanwhile; the link says what the map shows
  expect((await cuts(page))[1], 'no column cut fits a one-column grid').toEqual([[], []]);

  await page.locator('#drawerW').fill('168');
  expect(await cuts(page), 'the cuts came back with the width').toEqual(CUT_ALL);
  expect(await design(page), 'the same design, link and all').toBe(original);
  expect(errors).toEqual([]);
});

test('a blank drawer depth keeps the cuts too', async ({ page }) => {
  await arrive(page);
  const original = await design(page);

  // left with Tab: the field committing blank is where the clamp used to run
  await page.locator('#drawerD').fill('');
  await page.locator('#drawerD').press('Tab');
  expect((await cuts(page))[0], 'a one-row grid has no row cut').toEqual([]);
  await page.locator('#drawerD').fill('126');
  await page.locator('#drawerD').press('Tab');
  expect(await cuts(page)).toEqual(CUT_ALL);
  expect(await design(page)).toBe(original);
});

/* A figure committed as a field leaves it, as the spinner and a settled paste do: both events,
   in one script, on a field that may sit in a collapsed panel. */
const commit = (page, id, value) => page.evaluate(([id, value]) => {
  const e = document.getElementById(id);
  e.value = String(value);
  e.dispatchEvent(new Event('input', { bubbles: true }));
  e.dispatchEvent(new Event('change', { bubbles: true }));
}, [id, value]);

/* On a drawer big enough that the pitch at the field's top (200 mm) still lays a grid, so that
   the page has no "no grid" to hold the cuts for it: the out-of-range pitch is the only
   reason the clamp has to wait. Ten columns and five rows at 84 mm, cuts after the third and
   the sixth column of the front band and after the second row. */
test('a grid pitch out of range, and set back, keeps the cuts', async ({ page }) => {
  await H.forgetSaved(page);
  // not waiting for the build: these are big plates, and only the layout is read here
  await page.goto(H.PLATES_URL + '#w=840&d=420&pi=84&sp=manual&rc=2&cc=3.6_4');
  await page.waitForFunction(() => typeof layout !== 'undefined' && !!layout);
  const all = [[2], [[3, 6], [4]]];
  expect(await cuts(page)).toEqual(all);
  const original = await design(page);

  // 300 mm is past the field's top, so it is read as 200: a grid of 4 by 2, the page still
  // draws it, and four of the five cuts are outside it
  await commit(page, 'pitch', 300);
  await expect(page.locator('#errPitch')).not.toBeEmpty();
  expect(await page.locator('#gridSummary').textContent(), 'there is a grid, so no message').toContain('4 × 2');
  await commit(page, 'pitch', 84);
  expect(await cuts(page)).toEqual(all);
  expect(await design(page)).toBe(original);
});

test('a width under one cell, and typed over again, keeps the cuts', async ({ page }) => {
  await arrive(page);
  const original = await design(page);

  // "30" typed for "300": a valid width, and no grid at all, which the page says
  await typeOver(page, '30');
  expect(await page.locator('#gridSummary').textContent(), 'the page says there is no grid')
    .toContain('enter a valid drawer size');
  expect((await cuts(page))[1]).toEqual([[], []]);
  await typeOver(page, '168');
  expect(await cuts(page)).toEqual(CUT_ALL);
  expect(await design(page)).toBe(original);
});

test('custom margins that leave no cell, and set back, keep the cuts', async ({ page }) => {
  await arrive(page);
  await page.selectOption('#marginMode', 'custom');
  expect(await cuts(page), 'no margin yet, the same grid').toEqual(CUT_ALL);
  const custom = await design(page);

  // 150 mm on the left of 168 leaves 18 mm, under a cell: a valid margin, and no grid
  await commit(page, 'mLeft', 150);
  expect((await cuts(page))[1]).toEqual([[], []]);
  await commit(page, 'mLeft', 0);
  expect(await cuts(page)).toEqual(CUT_ALL);
  expect(await design(page)).toBe(custom);
});

test('typing a new width over the old keeps the cuts it still has room for', async ({ page }) => {
  await arrive(page);
  const original = await design(page);

  /* 420 mm is ten columns and every cut fits, though "4" and "42" on the way leave none. "42" is
     the one that matters: a valid width of exactly one cell, which the page does not call "no
     grid", so only the clamp waiting on typing keeps the cuts through it. */
  await typeOver(page, '420');
  expect(await page.inputValue('#drawerW')).toBe('420');
  expect(await cuts(page)).toEqual(CUT_ALL);
  expect(await design(page)).toBe(original.replace('w=168', 'w=420'));
});

test('a Manual split chosen while the width is blank starts from what the page showed', async ({ page }) => {
  await H.forgetSaved(page);
  await H.openPlates(page, H.PLATES_URL + '#w=420&d=126');
  expect(await cuts(page), 'Balanced splits ten columns in two').toEqual([[], [[5]]]);

  await page.locator('#drawerW').fill('');
  await page.locator('#drawerW').press('Tab');
  await page.click('#splitSeg button[data-v="manual"]');
  expect(await cuts(page), 'a one-column grid has nothing to cut').toEqual([[], [[]]]);
  // nothing was stored to hold, so the Manual split is what was on screen, not the Balanced one after it
  await typeOver(page, '420');
  expect(await cuts(page)).toEqual([[], [[]]]);
  expect(await design(page)).toContain('sp=manual&');
});

test('a width settled on a grid with less room drops the cuts that no longer fit', async ({ page }) => {
  await arrive(page);
  const original = await design(page);

  // 100 mm is two columns: the cut after the second and the one after the third are outside
  await typeOver(page, '100');
  expect(await cuts(page)).toEqual([[1], [[], [1]]]);
  const settled = await design(page);
  expect(settled).toContain('cc=_1');

  // and it is one step in Undo, with no half-typed figure between it and the design before
  await undoBtn(page).click();
  expect(await design(page)).toBe(original);
  expect(await cuts(page)).toEqual(CUT_ALL);
  await expect(undoBtn(page)).toBeDisabled();
});

test('clearing the width and typing it back leaves nothing to undo', async ({ page }) => {
  await arrive(page);
  const original = await design(page);

  await page.locator('#drawerW').fill('');
  await page.locator('#drawerW').fill('168');
  await page.locator('#drawerW').press('Tab');
  expect(await design(page)).toBe(original);
  await expect(undoBtn(page), 'a run that typed its way back to where it began is no step').toBeDisabled();
});

test('a width left blank, and the field left, still holds the cuts', async ({ page }) => {
  await arrive(page);
  const original = await design(page);

  // the field committing blank is the moment the cuts used to be written back clamped
  await page.locator('#drawerW').fill('');
  await page.locator('#drawerW').press('Tab');
  await expect(page.locator('#errDrawerW')).toContainText('blank');
  await typeOver(page, '168');
  expect(await cuts(page)).toEqual(CUT_ALL);
  expect(await design(page)).toBe(original);
});
