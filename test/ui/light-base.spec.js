/* The Base menu on the bins page (issue #21, the efficient or lite base): Solid, as every
 * bin always was, or Light, every foot printed as a hollow cup that opens into the bin.
 *
 * The geometry is the audit's (test/bin-audit.js builds light bins of every kind and holds
 * them closed, wound, fold-free, on the plain foot's outside, with walls at least
 * LIGHT.t thick, and weighs them against their meshes). What is tested here is that the
 * page asks the engine for it, says what the bin gets and what it saves, says why a bin
 * that asks for it is kept on the solid base, keeps the two apart as parts and files,
 * weighs them as built, and carries the choice in the link without changing the link of
 * a bin on the solid base: a link the page would write differently opens with the "link
 * replaced your layout" banner.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');
// the engine itself, in Node, to measure what the page builds (no-lip.spec does the same)
const G = require('../../src/core.js');
const { buildBin } = require('../../src/bins/bin.js');
const { enclosedVolume } = require('../enclosed-volume.js');
const meshOf = (cfg) => enclosedVolume(buildBin(G, cfg).polys);

const settle = (page) => page.waitForTimeout(400);
const setBase = async (page, value) => {
  await page.locator('#base').selectOption(value);
  await settle(page);
};
const checks = (page) => page.locator('#warnings');
const LEAD = 'Each foot prints as a hollow cup at least 1 mm thick that opens into the bin, so the floor dips ' +
  'into a pocket over every foot.';

test.beforeEach(async ({ page }) => {
  await H.forgetSaved(page);
  page.__errors = await H.openBins(page);
});
test.afterEach(async ({ page }) => {
  expect(page.__errors, 'the page threw while being driven').toEqual([]);
});

test('a Base menu under the stacking lip, Solid unless a bin says otherwise; none for a solid block', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  const row = page.locator('#baseRow');
  await expect(row).toBeVisible();
  await expect(page.locator('#base')).toHaveValue('solid');
  expect(await page.locator('#base option').allTextContents()).toEqual(['Solid', 'Light — hollow feet']);
  await expect(page.locator('#base')).toHaveAttribute('aria-describedby', 'baseHint baseOff');
  await expect(page.locator('#baseHint'), 'nothing to say about the solid base').toBeHidden();
  await expect(page.locator('#baseOff')).toBeHidden();
  // after the lip's hint, before the holes in the feet
  expect(await page.evaluate(() => {
    const at = (id) => [...document.querySelectorAll('#s-bin [id]')].indexOf(document.getElementById(id));
    return at('lipGone') < at('baseRow') && at('baseRow') < at('baseHint') && at('baseOff') < at('feetRow');
  })).toBe(true);

  await setBase(page, 'light');
  await expect(page.locator('#baseHint')).toBeVisible();
  await expect(page.locator('#baseHint')).toContainText(LEAD);

  // a solid block has no base to choose
  await page.locator('#solid').check();
  await settle(page);
  await expect(row).toBeHidden();
  await expect(page.locator('#baseHint')).toBeHidden();
  await page.locator('#solid').uncheck();
  await settle(page);
  await expect(row).toBeVisible();
  await expect(page.locator('#baseHint')).toBeVisible();
});

test('set to Light, a bin is built on hollow feet, weighs less, and is its own part, file and link', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);                  // a 1x1x3, selected
  const read = () => page.evaluate(() => {
    const b = B()[0], g = geomFor(b);
    return { key: typeKey(b), name: typeName(types()[0]), light: !!g.meta.light, total: g.meta.totalH,
             link: packBin(b), weighed: volumeMm3(b), cfg: binCfg(b), vol: g.vol, h: $('hResult').textContent,
             label: typeLabel(types()[0]), saves: $('baseSaves').textContent };
  });
  const plain = await read();
  expect(plain.light).toBe(false);
  expect(plain.cfg.lightBase, 'the engine is told it is solid').toBe(false);
  expect(plain.link.split('-')).toHaveLength(21);

  await setBase(page, 'light');
  const light = await read();
  expect(light.light, 'built on the light base').toBe(true);
  expect(light.cfg.lightBase).toBe(true);
  expect(light.total, 'as tall as before: the base is the same height').toBe(plain.total);
  expect(light.h, 'and the same height quoted').toBe(plain.h);
  expect(light.key, 'a part of its own').toBe(plain.key + '-light');
  expect(light.name).toBe('bin-1x1x3-light-qty1');
  expect(plain.name).toBe('bin-1x1x3-qty1');
  expect(light.label).toBe('1×1×3, light base');
  await expect(page.locator('#typeRows')).toContainText('light base');
  // lighter, by what the cups leave out, and the plastic it is built of says the same
  expect(light.vol, 'the filament estimate follows the build').toBeLessThan(plain.vol);
  const saved = (plain.weighed.filament - light.weighed.filament) * 1.24 / 1000;
  expect(saved, 'about 2 g a cell').toBeGreaterThan(1.5);
  expect(saved).toBeLessThan(2.5);
  expect(Math.abs(light.weighed.raw / meshOf(light.cfg) - 1), 'the plastic it is built of').toBeLessThan(0.015);
  expect(light.saves).toBe(`This bin weighs about ${(light.weighed.filament * 1.24 / 1000).toFixed(1)} g, ` +
    `${saved.toFixed(1)} g less than on the solid base.`);
  // the link: one trailing field, 1, the five before it standing as 0
  expect(light.link.split('-')).toHaveLength(27);
  expect(light.link.split('-').slice(21)).toEqual(['0', '0', '0', '0', '0', '1']);
  expect(light.link.split('-').slice(0, 21)).toEqual(plain.link.split('-'));
  // the README's list says so
  const readme = await page.evaluate(() => layoutReadme());
  expect(readme).toContain('1 x  1x1x3  (41.5 x 41.5 x 24.9 mm incl. lip)  light base');

  // set back to Solid it is the plain bin, the plain part and the plain link, to the byte
  await setBase(page, 'solid');
  const back = await read();
  expect([back.key, back.name, back.link, back.vol, back.light]).toEqual([plain.key, plain.name, plain.link, plain.vol, false]);
  await expect(page.locator('#baseHint')).toBeHidden();
});

test('a bin on the light base and one on the solid are two parts, two files', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await H.dragCells(page, [1, 0], [1, 0]);                  // the second is selected
  await setBase(page, 'light');
  expect(await page.evaluate(() => [...typeNames().values()].sort()))
    .toEqual(['bin-1x1x3-light-qty1', 'bin-1x1x3-qty1']);
  const files = [];
  for (const i of [0, 1]) {
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#typeRows button[data-t]').nth(i).click(),
    ]);
    files.push(dl.suggestedFilename());
  }
  expect(files.sort()).toEqual(['bin-1x1x3-light-qty1.stl', 'bin-1x1x3-qty1.stl']);
  // each file is the bin it is named for
  expect(await page.evaluate(() => types().map((t) => [typeName(t), !!geomFor(t.b).meta.light]).sort()))
    .toEqual([['bin-1x1x3-light-qty1', true], ['bin-1x1x3-qty1', false]]);
  const readme = await page.evaluate(() => layoutReadme());
  expect(readme).toMatch(/1 x {2}1x1x3 {2}\(41\.5 x 41\.5 x 24\.9 mm incl\. lip\) {2}light base/);

  // two bins that ask the same: one part of two
  await H.clickCell(page, 0, 0);
  await setBase(page, 'light');
  expect(await page.evaluate(() => types().map((t) => [typeName(t), t.qty])))
    .toEqual([['bin-1x1x3-light-qty2', 2]]);
});

/* Whatever stands on the floor needs the solid base, and so do holes in the feet: a bin set
   to Light with any of them keeps the solid base, says why under the menu and in Checks, and
   is the solid part, named, keyed and weighed as one. Its link keeps what it asked for, so
   taking the dividers off gives it the light base back. */
for (const [what, fields, why] of [
  ['fixed dividers', { divX: 1 }, 'fixed dividers stand on a flat floor, and would leave gaps under them into the hollow feet'],
  ['removable dividers', { divX: 1, divRemovable: true }, 'removable dividers’ rails and plates stand on a flat floor'],
  ['a scoop', { scoop: 8 }, 'a scoop would have to bridge a hollow foot'],
  ['magnet holes', { magnets: true }, 'magnet and screw holes need the feet solid round them'],
  ['holes for AA cells', { insert: 1 }, 'holes across the floor stand on a flat floor'],
  ['10 mm walls on a half-size bin', { u: 0.5, wall: 10 }, 'walls this thick leave no room for a hollow foot under them'],
]) {
  test(`with ${what} a bin keeps the solid base, and says why`, async ({ page }) => {
    await H.dragCells(page, [0, 0], [0, 0]);
    await setBase(page, 'light');
    const plainOf = (f) => page.evaluate((f) => {
      const b = Object.assign({}, B()[0], f, { lightBase: false });
      return { key: typeKey(b), vol: volumeMm3(b).filament };
    }, f);
    const solid = await plainOf(fields);
    await page.evaluate((f) => {
      Object.assign(B()[0], f);
      writeControls(B()[0]); readControls(); refresh();
    }, fields);
    await settle(page);
    const got = await page.evaluate(() => {
      const b = B()[0];
      return { key: typeKey(b), vol: volumeMm3(b).filament, light: !!geomFor(b).meta.light, asked: b.lightBase,
               link: packBin(b), name: typeName(types()[0]) };
    });
    expect(got.asked, 'it still asks for it').toBe(true);
    expect(got.light, 'and is built on the solid base').toBe(false);
    expect(got.key, 'the solid part').toBe(solid.key);
    expect(got.name).not.toContain('-light');
    expect(got.vol, 'weighed as the solid bin').toBe(solid.vol);
    expect(got.link.split('-').pop(), 'the link keeps what it asked for').toBe('1');
    await expect(page.locator('#baseOff')).toBeVisible();
    await expect(page.locator('#baseOff')).toHaveText(`This bin keeps the solid base, because ${why}.`);
    await expect(page.locator('#baseHint')).toBeHidden();
    await expect(checks(page)).toContainText(`keeps the solid base though it is set to Light, because ${why}.`);
  });
}

test('the note is said once for all the bins kept solid for one reason', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await H.dragCells(page, [1, 0], [1, 0]);
  await page.evaluate(() => {
    // the selection first: with a bin selected readControls writes the panel onto it
    clearSel();
    for (const b of B()) Object.assign(b, { lightBase: true, scoop: 8 });
    readControls(); refresh();
  });
  await settle(page);
  await expect(checks(page)).toContainText('2 bins keep the solid base though they are set to Light, because ' +
    'a scoop would have to bridge a hollow foot: the 1×1 on layer 1 at column 1 row 1 and the 1×1 on layer 1 at column 2 row 1.');
});

test('a light bin comes back from its link, and a link from before is the solid bin it was', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await setBase(page, 'light');
  // the address is written a moment after the edit
  await page.waitForFunction(() => decodeURIComponent(location.hash).includes('-15-0-0-0-0-0-1&'));
  const link = await page.evaluate(() => location.hash);
  /* A real load of that link, through about:blank as insert-holes.spec opens one: the bin
     is light, the menu says so, and the page writes the link it read, so nothing is set aside. */
  await page.goto('about:blank');
  await page.goto(H.BINS_URL + link);
  await page.waitForFunction(() => typeof THREE !== 'undefined');
  await settle(page);
  const back = await page.evaluate(() => ({ light: B()[0].lightBase, built: !!geomFor(B()[0]).meta.light, hash: location.hash }));
  expect(back).toEqual({ light: true, built: true, hash: link });
  await expect(page.locator('#setAsideMsg'), 'the link replaced nothing').toBeHidden();
  await H.clickCell(page, 0, 0);
  await expect(page.locator('#base')).toHaveValue('light');

  // a link of 21 fields, as every link before this was, is the solid bin
  const old = await page.evaluate(() => {
    clearSel();
    loadFromHash('bl=' + encodeURIComponent('0-0-1-1-3-1.2-1.2-0-0-0-1-1-1-1-0-0-0-0-0-0-15'));
    readControls(); refresh();
    return { light: !!B()[0].lightBase, built: !!geomFor(B()[0]).meta.light, packed: packBin(B()[0]) };
  });
  expect(old).toEqual({ light: false, built: false, packed: '0-0-1-1-3-1.2-1.2-0-0-0-1-1-1-1-0-0-0-0-0-0-15' });
});

test('Apply to all and a newly drawn bin take the base from the panel', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await H.dragCells(page, [1, 0], [1, 0]);
  await setBase(page, 'light');
  await page.locator('#applyAll').click();
  await settle(page);
  expect(await page.evaluate(() => B().map((b) => !!b.lightBase))).toEqual([true, true]);
  // with nothing selected the panel is the next bin's: drawn, it is light
  await page.evaluate(() => { clearSel(); writeControls(state); readControls(); refresh(); });
  await settle(page);
  await setBase(page, 'light');
  await H.dragCells(page, [2, 0], [2, 0]);
  expect(await page.evaluate(() => B().map((b) => !!b.lightBase))).toEqual([true, true, true]);
});
