/* A Manual split with every column cut taken out is a link, a save and an Undo step.
 *
 * A split of one band with no column cuts is written "cc=", an empty field. loadFromHash read an
 * empty field as "no cuts given" and put no list of bands in the state at all, so the layout fell
 * back to the Balanced split and the link opened with cuts nobody had put there: the design on the
 * screen was not the design the link named. Undo and Redo go through the same read, so a step
 * to or from that design came back as the cuts that had just been taken out, and looked as if it
 * had done nothing.
 *
 * Each case reads what the page believes (its state and its layout), not what a box looks
 * like, and the link is followed through about:blank so it is a real load of the page.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

test.use({ serviceWorkers: 'block' });
let site;
test.beforeAll(async () => { site = await H.serveRoot(); });
test.afterAll(() => site.close());

const settle = (page) => page.waitForTimeout(900);   // past the 400 ms save debounce
async function arrive(page, hash) {
  await page.goto('about:blank');
  await page.goto(site.base + hash);
  await page.waitForFunction(() => typeof THREE !== 'undefined' && typeof layout !== 'undefined' && !!layout);
  await settle(page);
}
const design = (page) => page.evaluate(() => encodeDesc(descriptor()));
const cutsOf = (page) => page.evaluate(() => ({
  state: state.colCuts, layout: layout.colCuts, rows: layout.rowCuts, pieces: layout.pieces.length,
}));
/* The two fields of the link this fix is about, read out of what the page would write */
const fields = async (page) => {
  const o = Object.fromEntries((await design(page)).split('&').map((kv) => kv.split('=')));
  return `rc=${o.rc}&cc=${o.cc}`;
};
// the page has saved the design it shows (see hostile-links.spec.js, `saved`)
const saved = (page) => expect.poll(() => page.evaluate(() =>
  (typeof timer === 'undefined' || timer === null) &&
  localStorage.getItem(SAVE_KEY) === encodeDesc(descriptor())), { message: 'the page has saved' })
  .toBe(true);

const ONE = '#w=420&d=84&sp=manual&rc=&cc=5';   // one band, one cut at column 5
const NONE = '#w=420&d=84&sp=manual&rc=&cc=';    // the same with that cut taken out

async function openList(page) {
  await page.focus('#cutDetails summary');
  await page.keyboard.press('Enter');
  await expect(page.locator('#cutChecksBody input').first()).toBeVisible();
}

test('a Manual link with an empty cc has no column cuts, rather than balanced ones', async ({ page }) => {
  await arrive(page, NONE);
  expect(await page.evaluate(() => state.splitMode)).toBe('manual');
  expect(await cutsOf(page)).toEqual({ state: [[]], layout: [[]], rows: [], pieces: 1 });
  expect(await fields(page), 'the link is written back as it came').toBe('rc=&cc=');
  // and the Balanced split of the same size is one with a cut, so these are different designs
  await arrive(page, '#w=420&d=84');
  expect((await cutsOf(page)).layout).toEqual([[5]]);
});

test('the empty band is read as one band, and every other link reads as before', async ({ page }) => {
  // two bands, each with no cuts: unchanged, and the band after the end of the list is still Balanced
  await arrive(page, '#w=420&d=84&sp=manual&rc=1&cc=_');
  expect(await cutsOf(page)).toMatchObject({ state: [[], []], layout: [[], []], rows: [1], pieces: 2 });
  await arrive(page, '#w=420&d=168&sp=manual&rc=1&cc=_3');
  expect((await cutsOf(page)).layout).toEqual([[], [3]]);
  // no cc at all, which is not a link this page writes: the columns are still left to Balanced
  await arrive(page, '#w=420&d=84&sp=manual&rc=');
  expect((await cutsOf(page)).layout).toEqual([[5]]);
  await arrive(page, '#w=420&d=84&sp=manual');
  expect((await cutsOf(page)).layout).toEqual([[5]]);
  // entries that are not cuts are dropped, and a list of nothing else is a band with no cuts, as it was
  await arrive(page, '#w=420&d=84&sp=manual&rc=&cc=x.0.1.5');
  expect((await cutsOf(page)).layout).toEqual([[1, 5]]);
  await arrive(page, '#w=420&d=84&sp=manual&rc=&cc=x.0');
  expect((await cutsOf(page)).layout).toEqual([[]]);
});

test('taking the last column cut out gives a link and a save that reopen with none', async ({ page }) => {
  await arrive(page, ONE);
  expect(await cutsOf(page)).toMatchObject({ state: [[5]], pieces: 2 });
  await openList(page);
  await page.locator('#cutChecksBody input[data-cut="c0-5"]').uncheck();
  await expect.poll(() => fields(page)).toBe('rc=&cc=');
  expect(await cutsOf(page)).toEqual({ state: [[]], layout: [[]], rows: [], pieces: 1 });
  await saved(page);
  const link = await page.evaluate(() => shareLink());
  expect(link).toContain('rc=&cc=&');
  const mine = await design(page);

  // the share link: a fresh load of the page
  await arrive(page, link.slice(link.indexOf('#')));
  expect(await design(page), 'the link reopens as the design it was made from').toBe(mine);
  expect(await cutsOf(page)).toEqual({ state: [[]], layout: [[]], rows: [], pieces: 1 });

  // the save, read on a bare visit
  await page.goto('about:blank');
  await page.goto(site.base);
  await page.waitForFunction(() => typeof THREE !== 'undefined' && typeof layout !== 'undefined' && !!layout);
  await settle(page);
  expect(await design(page), 'a visit with nothing in the address reads the save').toBe(mine);
  expect(await cutsOf(page)).toEqual({ state: [[]], layout: [[]], rows: [], pieces: 1 });
});

test('Undo and Redo carry the step that takes the last column cut out', async ({ page }) => {
  await arrive(page, ONE);
  const before = await design(page);
  await openList(page);
  await page.locator('#cutChecksBody input[data-cut="c0-5"]').uncheck();
  await expect.poll(() => fields(page)).toBe('rc=&cc=');
  const after = await design(page);
  expect(after).not.toBe(before);

  await page.click('#undoBtn');
  await expect.poll(() => design(page), 'Undo brings the cut back').toBe(before);
  expect((await cutsOf(page)).layout).toEqual([[5]]);

  await page.click('#redoBtn');
  await expect.poll(() => design(page), 'Redo takes it out again, rather than showing it still there').toBe(after);
  expect(await cutsOf(page)).toEqual({ state: [[]], layout: [[]], rows: [], pieces: 1 });
  await expect(page.locator('#redoBtn')).toBeDisabled();

  // the other way round: Undo from a design with no cuts to one with one, and back
  await page.click('#undoBtn');
  await expect.poll(() => design(page)).toBe(before);
  await expect(page.locator('#undoBtn'), 'one step, so one Undo is back where the page opened')
    .toBeDisabled();
});

test('cuts put back after the last was taken out are kept, and the link says so', async ({ page }) => {
  await arrive(page, NONE);
  await openList(page);
  await page.locator('#cutChecksBody input[data-cut="c0-3"]').check();
  await expect.poll(() => fields(page)).toBe('rc=&cc=3');
  await page.locator('#cutChecksBody input[data-cut="c0-3"]').uncheck();
  await expect.poll(() => fields(page)).toBe('rc=&cc=');
  expect((await cutsOf(page)).layout).toEqual([[]]);
  // a row cut over the empty band takes it into two empty bands, which is the link the page already wrote
  await page.locator('#cutChecksBody input[data-cut="r1"]').check();
  await expect.poll(() => fields(page)).toBe('rc=1&cc=_');
  await page.click('#undoBtn');
  await expect.poll(() => fields(page)).toBe('rc=&cc=');
  expect((await cutsOf(page)).layout).toEqual([[]]);
});
