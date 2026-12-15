/* Apply to all bins, Split to fit the bed and Fill the rest copy one bin's divider counts
 * onto others, and those others can be smaller. The fields and the link hold a bin to the
 * dividers that fit across it (mostDividers), but the three copies did not: a 0.5 x 0.5
 * given a 1 x 1's dividers carried more than its own field could ever hold, built them as
 * they stood, and wrote them into the link, which then opened with fewer.
 *
 * Every layout here has a wall of 5 or 10 mm, where the limit is small enough to reach.
 * The numbers are worked by hand from the rule (one wall thick per divider, across the
 * inside of the bin): with a 5 mm wall a bin 0.5 wide takes 1, one cell 5, two cells 13,
 * three 22; with a 10 mm wall one cell takes 1, four cells 13, eight 30; with a 1.2 mm wall
 * one cell takes 31.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

async function openAt(page, hash) {
  await H.forgetSaved(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !H.blankFavicon(m)) errors.push(m.text()); });
  await page.goto(H.BINS_URL + (hash ? '#' + hash : ''));
  await page.waitForFunction(() => !!document.getElementById('fillmap'));
  await page.waitForTimeout(300);
  return errors;
}
const counts = (page) => page.evaluate(() => B().map((b) => [b.u, b.v, b.divX, b.divY]));
/* The layout's own link, with its fields as the page writes them, so a layout built one way
   can be compared with the same one built another. */
const bl = (page) => page.evaluate(() => /[#&]bl=([^&]*)/.exec(shareLink())[1]);
/* every bin holds no more dividers than its own fields would let it ask for */
const heldToFit = (page) => page.evaluate(() => B().every((b) =>
  b.divX <= mostDividers(b.u, b.wall) && b.divY <= mostDividers(b.v, b.wall)));

/* x-y-u-v-height-wall-floor-divX-divY, the leading fields of a bin in a link */
const BINS = (wall, a, b, c, d) => [
  `0-0-3-3-3-${wall}-1.2-${a[0]}-${a[1]}`,        // 3 x 3 at the corner
  `3-0-1-1-3-${wall}-1.2-${b[0]}-${b[1]}`,        // 1 x 1
  `4-0-0.5-0.5-3-${wall}-1.2-${c[0]}-${c[1]}`,    // 0.5 x 0.5
  `5-0-2-1-3-${wall}-1.2-${d[0]}-${d[1]}`,        // 2 x 1
].join('_');

test('Apply to all holds each bin to the dividers that fit across it', async ({ page }) => {
  const errors = await openAt(page, 'bl=' + BINS(5, [8, 8], [0, 0], [0, 0], [0, 0]));
  expect(await counts(page)).toEqual([[3, 3, 8, 8], [1, 1, 0, 0], [0.5, 0.5, 0, 0], [2, 1, 0, 0]]);
  await H.clickCell(page, 0, 0);
  await page.locator('#applyAll').click();
  expect(await counts(page), 'the 1 x 1 and the half bin were given 8 across and along')
    .toEqual([[3, 3, 8, 8], [1, 1, 5, 5], [0.5, 0.5, 1, 1], [2, 1, 8, 5]]);
  expect(await heldToFit(page)).toBe(true);
  // the link says what the bins hold, so it opens to the same layout
  const link = await bl(page);
  await openAt(page, 'bl=' + link);
  expect(await counts(page)).toEqual([[3, 3, 8, 8], [1, 1, 5, 5], [0.5, 0.5, 1, 1], [2, 1, 8, 5]]);
  expect(errors).toEqual([]);
});

test('Apply to all in a wall too thick for a half bin to hold any divider gives it none', async ({ page }) => {
  // 5.9 mm: a half bin is 20.5 mm across, 8.7 mm inside its walls, short of the 11.8 mm one divider needs
  await openAt(page, 'bl=' + BINS(5.9, [2, 2], [0, 0], [0, 0], [0, 0]));
  await H.clickCell(page, 0, 0);
  await page.locator('#applyAll').click();
  expect(await counts(page)).toEqual([[3, 3, 2, 2], [1, 1, 2, 2], [0.5, 0.5, 0, 0], [2, 1, 2, 2]]);
});

test('Apply to all does not touch counts that already fit, nor a plain design\'s link', async ({ page }) => {
  // the same layout, as the link would carry it with the counts already on every bin
  await openAt(page, 'bl=' + BINS(1.2, [3, 2], [3, 2], [3, 2], [3, 2]));
  const want = await bl(page);
  await openAt(page, 'bl=' + BINS(1.2, [3, 2], [0, 0], [0, 0], [0, 0]));
  await H.clickCell(page, 0, 0);
  await page.locator('#applyAll').click();
  expect(await counts(page)).toEqual([[3, 3, 3, 2], [1, 1, 3, 2], [0.5, 0.5, 3, 2], [2, 1, 3, 2]]);
  expect(await bl(page)).toBe(want);
});

test('Apply to all holds a bin to the limit of the wall it is given, not the wall it had', async ({ page }) => {
  // the 1 x 1 starts at 1.2 mm, where 31 fit; it is given 5 mm, where 5 fit
  await openAt(page, 'bl=0-0-3-3-3-5-1.2-8-8_3-0-1-1-3-1.2-1.2-0-0');
  await H.clickCell(page, 0, 0);
  await page.locator('#applyAll').click();
  expect(await page.evaluate(() => B().map((b) => [b.u, b.v, b.wall, b.divX, b.divY])))
    .toEqual([[3, 3, 5, 8, 8], [1, 1, 5, 5, 5]]);
});

test('Apply to all from a bin already over its own limit gives every bin the same count', async ({ page }) => {
  await openAt(page, '');
  // a 1 x 1 holding a 2 x 2's 13 at 5 mm (a resize cut short can leave one), either side of a 2 x 2
  const run = (sourceFirst) => page.evaluate((sourceFirst) => {
    const mk = (x, u) => Object.assign(binFromState(x, 0, u, u), { wall: 5, divX: 0, divY: 0 });
    const src = Object.assign(mk(0, 1), { divX: 13, divY: 13 }), big = mk(3, 2);
    layers = [{ bins: sourceFirst ? [src, big] : [big, src] }]; cur = 0; clearSel();
    selected = sourceFirst ? 0 : 1;
    $('applyAll').click();
    return B().map((b) => `${b.u}x${b.v}:${b.divX}/${b.divY}`).sort();
  }, sourceFirst);
  expect(await run(true), 'source first').toEqual(['1x1:5/5', '2x2:5/5']);
  expect(await run(false), 'source last').toEqual(['1x1:5/5', '2x2:5/5']);
});

test('Apply to all onto removable dividers holds the count to what fits across, not to the rails', async ({ page }) => {
  // a fixed 3 x 3 with 40 both ways, a removable 1 x 1 (31 fit across, its rails hold 10), 1.2 mm walls
  await openAt(page, 'bl=0-0-3-3-3-1.2-1.2-40-40_3-0-1-1-3-1.2-1.2-0-0-0-1-1-1-1-0-0-0-0-1');
  await H.clickCell(page, 0, 0);
  await page.locator('#applyAll').click();
  const one = () => page.evaluate(() => { const b = B()[1], d = builtDivs(b);
    return [b.divX, b.divY, d.divX, d.divY]; });
  expect(await one(), 'asks for 31, built with 10').toEqual([31, 31, 10, 10]);
  expect(await page.evaluate(() => binIssues(B()[1], cur).some((x) =>
    x.note && /built with 10 removable dividers across and 10 along, not the 31 and 31 it asks for/.test(x.t)))).toBe(true);
  const link = await bl(page);
  await H.clickCell(page, 3, 0);
  expect(await one(), 'selecting it changes nothing').toEqual([31, 31, 10, 10]);
  expect(await bl(page)).toBe(link);
});

test('Split to fit holds each piece to the dividers that fit across it', async ({ page }) => {
  // 8 x 1 with 10 mm walls takes 30 across, a 4 x 1 only 13, and neither more than 1 along
  const errors = await openAt(page, 'w=400&d=100&bl=0-0-8-1-3-10-1.2-25-1');
  expect(await counts(page)).toEqual([[8, 1, 25, 1]]);
  await H.clickCell(page, 0, 0);
  await expect(page.locator('#splitFit')).toHaveText(/4×1 \+ 4×1/);
  await page.locator('#splitFit').click();
  expect(await counts(page), 'each piece was given the whole bin\'s 25').toEqual([[4, 1, 13, 1], [4, 1, 13, 1]]);
  expect(await heldToFit(page)).toBe(true);
  expect(errors).toEqual([]);
});

test('Split to fit leaves counts that fit as they were', async ({ page }) => {
  await openAt(page, 'w=400&d=100&bl=0-0-8-1-3-1.2-1.2-3-2');
  await H.clickCell(page, 0, 0);
  await expect(page.locator('#splitFit')).toHaveText(/4×1 \+ 4×1/);
  await page.locator('#splitFit').click();
  expect(await counts(page)).toEqual([[4, 1, 3, 2], [4, 1, 3, 2]]);
});

test('Split to fit holds each piece along its depth too', async ({ page }) => {
  // 1 x 8 with 10 mm walls takes 30 along, a 1 x 4 only 13
  await openAt(page, 'w=100&d=400&bl=0-0-1-8-3-10-1.2-1-25');
  await H.clickCell(page, 0, 0);
  await expect(page.locator('#splitFit')).toHaveText(/1×4 \+ 1×4/);
  await page.locator('#splitFit').click();
  expect(await counts(page)).toEqual([[1, 4, 1, 13], [1, 4, 1, 13]]);
});

test('Fill the rest holds the bins it adds to the dividers that fit across them', async ({ page }) => {
  const errors = await openAt(page, '');
  // nothing selected, so these are the settings of the next bin drawn: 3 x 3, 5 mm walls
  for (const [id, v] of [['u', 3], ['v', 3], ['wall', 5], ['divX', 8], ['divY', 8]]) await H.setField(page, id, v);
  await page.locator('#fillRest').click();
  const all = await counts(page);
  expect(all.filter(([u, v]) => u === 3 && v === 3).length, 'the 3 x 3 bins that fit').toBeGreaterThan(1);
  expect(all.filter(([u, v]) => u === 3 && v === 3).every(([, , x, y]) => x === 8 && y === 8)).toBe(true);
  const small = all.filter(([u, v]) => u === 1 && v === 1);
  expect(small.length, 'the cells a 3 x 3 does not fit in').toBeGreaterThan(0);
  expect(small.every(([, , x, y]) => x === 5 && y === 5), 'each 1 x 1 holds what a 1 x 1 can').toBe(true);
  expect(await heldToFit(page)).toBe(true);
  expect(errors).toEqual([]);
});

test('Fill the rest holds a half bin to its own limit too', async ({ page }) => {
  // a 1.5 x 1.5 leaves half strips beside it, which are filled with half bins
  await openAt(page, 'bl=0-0-1.5-1.5-3-5-1.2-0-0');
  for (const [id, v] of [['wall', 5], ['divX', 5], ['divY', 5]]) await H.setField(page, id, v);
  await page.locator('#fillRest').click();
  const all = await counts(page);
  const halves = all.filter(([u, v]) => u === 0.5 || v === 0.5);
  expect(halves.length, 'half bins were placed').toBeGreaterThan(0);
  expect(halves.every(([u, v, x, y]) => x <= (u === 0.5 ? 1 : 5) && y <= (v === 0.5 ? 1 : 5)),
    'a half bin takes 1 across its half and 5 across a whole cell').toBe(true);
  expect(await heldToFit(page)).toBe(true);
});

test('Fill the rest leaves counts that fit as they were', async ({ page }) => {
  await openAt(page, '');
  for (const [id, v] of [['u', 3], ['v', 3], ['divX', 3], ['divY', 2]]) await H.setField(page, id, v);
  await page.locator('#fillRest').click();
  const all = await counts(page);
  expect(all.length).toBeGreaterThan(6);
  expect(all.every(([, , x, y]) => x === 3 && y === 2)).toBe(true);
});
