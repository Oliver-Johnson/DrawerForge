/* The stacking lip's tick box on the bins page (issue #97): a bin with a plain top edge, its
 * walls at full height, on the same base.
 *
 * The geometry is the audit's (test/bin-audit.js builds every kind of bin without a lip and
 * holds it closed, wound, at full height and on the same base as the one with it). What is
 * tested here is that the page asks the engine for it when the box is unticked, says what
 * the bin gets and what it gives up, keeps it apart from the bin with a lip as a part and a
 * file, and carries it in the link without changing the link of a bin that has its lip: a
 * link the page would write differently opens with the "link replaced your layout" banner.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');
// the engine itself, in Node, to measure what the page builds (finger-slots.spec does the same)
const G = require('../../src/core.js');
const { buildBin } = require('../../src/bins/bin.js');
const { enclosedVolume } = require('../enclosed-volume.js');
const meshOf = (cfg) => enclosedVolume(buildBin(G, cfg).polys);

const settle = (page) => page.waitForTimeout(400);
const lipBox = (page) => page.locator('#lip');
const setLip = async (page, on) => {
  if (on) await lipBox(page).check(); else await lipBox(page).uncheck();
  await settle(page);
};
const checks = (page) => page.locator('#warnings');
const HINT = 'Untick for a plain top edge at full height: easier to reach into, but nothing can stack on ' +
  'this bin, and it takes no lid.';

test.beforeEach(async ({ page }) => {
  await H.forgetSaved(page);
  page.__errors = await H.openBins(page);
});
test.afterEach(async ({ page }) => {
  expect(page.__errors, 'the page threw while being driven').toEqual([]);
});

test('a Stacking lip box under the finger slots, ticked, with its hint; none for a solid block', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  const row = page.locator('#lipRow');
  await expect(row).toBeVisible();
  expect(await row.locator('label.tog').allTextContents()).toEqual([' Stacking lip']);
  await expect(lipBox(page), 'on unless a bin says otherwise').toBeChecked();
  await expect(lipBox(page), 'its hint, and the line that says why it does nothing').toHaveAttribute('aria-describedby', 'lipHint lipGone');
  await expect(page.locator('#lipHint')).toContainText(HINT);
  await expect(page.locator('#lipGone'), 'nothing to explain on a bin with a lip').toBeHidden();
  // under the finger slots, before the feet
  expect(await page.evaluate(() => {
    const at = (id) => [...document.querySelectorAll('#s-bin [id]')].indexOf(document.getElementById(id));
    return at('fingerHint') < at('lipRow') && at('lipRow') < at('lipHint') && at('lipHint') < at('feetRow');
  })).toBe(true);

  // a solid block has no lip to choose about
  await page.locator('#solid').check();
  await settle(page);
  await expect(row).toBeHidden();
  await expect(page.locator('#lipHint')).toBeHidden();
  await page.locator('#solid').uncheck();
  await settle(page);
  await expect(row).toBeVisible();
});

test('unticked, a bin has a plain top edge at full height, and is its own part, file and link', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);                  // a 1x1x3, selected
  const read = () => page.evaluate(() => {
    const b = B()[0], g = geomFor(b);
    return { key: typeKey(b), name: typeName(types()[0]), meta: { lip: g.meta.hasLip, total: g.meta.totalH },
             link: packBin(b), weighed: volumeMm3(b), cfg: binCfg(b), vol: g.vol, h: $('hResult').textContent,
             label: typeLabel(types()[0]), size: $('binSizeHint').textContent };
  });
  const plain = await read();
  expect(plain.meta).toEqual({ lip: true, total: 24.95 });
  expect(plain.link.split('-')).toHaveLength(21);
  expect(plain.cfg.lip, 'the engine is told it has one').toBe(true);
  expect(plain.h).toContain('+ 3.95 mm lip');
  expect(plain.size).toBe('41.5 × 41.5 × 21.0 mm (+3.95 lip)');

  await setLip(page, false);
  const bare = await read();
  expect(bare.meta, 'built without a lip, as tall as its walls').toEqual({ lip: false, total: 21 });
  expect(bare.cfg.lip).toBe(false);
  expect(bare.h, 'no lip quoted').not.toContain('lip');
  expect(bare.h).toContain('21 mm overall');
  expect(bare.size, 'the size line under it quotes none either').toBe('41.5 × 41.5 × 21.0 mm');
  expect(bare.key, 'a part of its own').toBe(plain.key + '-nolip');
  expect(bare.name).toBe('bin-1x1x3-nolip-qty1');
  expect(plain.name).toBe('bin-1x1x3-qty1');
  expect(bare.label).toBe('1×1×3, no stacking lip');
  await expect(page.locator('#typeRows')).toContainText('no stacking lip');
  expect(bare.vol, 'the filament estimate leaves the lip out').toBeLessThan(plain.vol);
  /* By the lip's own term, as binVolume weighs it, and the mesh agrees: the plastic of the
     bin built without the lip is what the estimate says. */
  expect(bare.weighed.parts.lip, 'no lip weighed').toBe(0);
  expect(plain.weighed.raw - bare.weighed.raw).toBeCloseTo(plain.weighed.parts.lip, 6);
  expect(plain.weighed.parts.lip).toBeGreaterThan(1000);
  expect(Math.abs(bare.weighed.raw / meshOf(bare.cfg) - 1), 'the plastic it is built of').toBeLessThan(0.015);
  // the link: one trailing field, 1, the three before it standing as 0
  expect(bare.link.split('-')).toHaveLength(26);
  expect(bare.link.split('-').slice(21)).toEqual(['0', '0', '0', '0', '1']);
  expect(bare.link.split('-').slice(0, 21)).toEqual(plain.link.split('-'));

  // ticked again it is the plain bin, the plain part and the plain link, to the byte
  await setLip(page, true);
  const back = await read();
  expect([back.key, back.name, back.link, back.vol]).toEqual([plain.key, plain.name, plain.link, plain.vol]);
  expect(back.link.split('-')).toHaveLength(21);
  expect(back.h).toContain('+ 3.95 mm lip');
  expect(back.size).toBe(plain.size);
});

test('a bin with its lip and one without are two parts, two files, and the README says which', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await H.dragCells(page, [1, 0], [1, 0]);                  // the second is selected
  await setLip(page, false);
  expect(await page.evaluate(() => types().length), 'two parts, not one of two').toBe(2);
  expect(await page.evaluate(() => [...typeNames().values()].sort()))
    .toEqual(['bin-1x1x3-nolip-qty1', 'bin-1x1x3-qty1']);
  const files = [];
  for (const i of [0, 1]) {
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#typeRows button[data-t]').nth(i).click(),
    ]);
    files.push(dl.suggestedFilename());
  }
  expect(files.sort()).toEqual(['bin-1x1x3-nolip-qty1.stl', 'bin-1x1x3-qty1.stl']);
  // each file is the bin it is named for
  expect(await page.evaluate(() => types().map((t) => [typeName(t), geomFor(t.b).meta.totalH]).sort()))
    .toEqual([['bin-1x1x3-nolip-qty1', 21], ['bin-1x1x3-qty1', 24.95]]);
  const readme = await page.evaluate(() => layoutReadme());
  expect(readme).toContain('1 x  1x1x3  (41.5 x 41.5 x 21.0 mm)  no stacking lip');
  expect(readme).toMatch(/1 x {2}1x1x3 {2}\(41\.5 x 41\.5 x 2[45]\.\d mm incl\. lip\)\n/);

  // two bins that ask the same, both without: one part of two
  await H.clickCell(page, 0, 0);
  await setLip(page, false);
  expect(await page.evaluate(() => types().map((t) => [typeName(t), t.qty])))
    .toEqual([['bin-1x1x3-nolip-qty2', 2]]);
});

test('a bin with its lip turned off takes no lid, and the panel says why', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await page.locator('#lid').check();
  await settle(page);
  await expect(page.locator('#lidHint')).toBeVisible();
  expect(await page.evaluate(() => lidParts().length)).toBe(1);

  await setLip(page, false);
  await expect(page.locator('#lidNoLipOff')).toBeVisible();
  await expect(page.locator('#lidNoLipOff')).toHaveText(
    'This bin has its stacking lip turned off, so it has no lip for a lid to grip. Tick Stacking lip to give it one.');
  await expect(page.locator('#lidHint')).toBeHidden();
  await expect(page.locator('#lidNoLip')).toBeHidden();
  await expect(page.locator('#lidNoLipSlot')).toBeHidden();
  expect(await page.evaluate(() => lidParts().length), 'no lid in the downloads').toBe(0);
  expect(await page.evaluate(() => layoutReadme())).not.toContain('Lid');

  await setLip(page, true);
  await expect(page.locator('#lidNoLipOff')).toBeHidden();
  await expect(page.locator('#lidHint')).toBeVisible();
  expect(await page.evaluate(() => lidParts().length)).toBe(1);
});

test('a bin stacked on one without its lip is told it has none to sit on', async ({ page }) => {
  const stack = async (lip) => {
    await page.evaluate((lipBelow) => {
      /* The selection first: with a bin selected readControls writes the panel's box onto
         it, which is the lip the bin below was just given. */
      clearSel();
      const below = Object.assign({}, B()[0] || { u: 1, v: 1, hUnits: 3, wall: 1.2, floorT: 1.2, divX: 0, divY: 0,
        edges: { f: 1, b: 1, l: 1, r: 1 } }, { x: 0, y: 0, lip: lipBelow });
      const above = Object.assign({}, below, { lip: true });
      loadFromHash('bl=' + encodeURIComponent(packLayers([{ bins: [below] }, { bins: [above] }])));
      readControls(); refresh();
    }, lip);
    await settle(page);
  };
  await H.dragCells(page, [0, 0], [0, 0]);
  await stack(false);
  await expect(checks(page)).toContainText('the bin below has its stacking lip turned off, so there is no lip to sit on');
  await stack(true);
  await expect(checks(page)).not.toContainText('no lip to sit on');
});

test('the drawer-height sums follow the box: a bin without its lip needs 3.95 mm less', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);                  // a 1x1x3, 21 mm, 24.95 with its lip
  // room for the walls and 1 mm over, not for the lip
  const room = await page.evaluate(() => state.plateH + 22);
  await H.setField(page, 'drawerH', room);
  await settle(page);
  expect(await page.evaluate(() => grid().avail)).toBeCloseTo(22, 6);
  await expect(checks(page)).toContainText('reaches 24.9 mm');
  await expect(checks(page)).toContainText('The tallest stack is 24.9 mm but only 22.0 mm is available above the baseplate.');
  await expect(checks(page)).toContainText('The tallest that fits is 2 units (14 mm + lip), in one bin or a stack.');
  // no bin there is without its lip, so nothing is said of one
  await expect(checks(page)).not.toContainText('With no stacking lip');

  await setLip(page, false);
  await expect(checks(page), 'it fits now').not.toContainText('reaches');
  await expect(checks(page)).toContainText('Tallest stack 21.0 mm of 22.0 mm available — 1.0 mm spare (the top bin has no stacking lip)');
  await expect(checks(page)).not.toContainText('includes the 3.95 mm top lip');
  expect(await page.evaluate(() => stackHeight())).toBe(21);

  // a unit more is 28 mm, past 22 whatever the lip: it says what fits instead
  await H.setField(page, 'hUnits', 4);
  await settle(page);
  await expect(checks(page)).toContainText('reaches 28.0 mm, past the 22.0 mm available — 3 units is the tallest that fits here');
  await expect(checks(page)).toContainText('The tallest stack is 28.0 mm but only 22.0 mm is available above the baseplate. ' +
    'The tallest that fits is 2 units (14 mm + lip), in one bin or a stack. With no stacking lip, 3 units (21 mm) fit.');
  await setLip(page, true);
  await expect(checks(page)).toContainText('reaches 31.9 mm, past the 22.0 mm available — 2 units is the tallest that fits here');
});

test('the tallest stack names the top lip as it always did, whatever stands above the rim', async ({ page }) => {
  /* Cells standing in a bin's holes can be the top of the stack, above its rim. The line then
     says the lip the bin has, as it did before the box: it is "no stacking lip" only for a
     bin that has none. */
  await H.dragCells(page, [0, 0], [0, 0]);
  await page.selectOption('#insert', '1');                  // holes for AA cells
  await H.setField(page, 'drawerH', 120);
  await settle(page);
  await expect(checks(page)).toContainText('Tallest stack');
  await expect(checks(page)).toContainText('(includes the 3.95 mm top lip)');
  await expect(checks(page)).not.toContainText('the top bin has no stacking lip');
  await setLip(page, false);
  await expect(checks(page)).toContainText('(the top bin has no stacking lip)');
  await expect(checks(page)).not.toContainText('includes the 3.95 mm top lip');
  await setLip(page, true);
  await expect(checks(page)).toContainText('(includes the 3.95 mm top lip)');
});

test('the lip off is carried by the link, a saved layout and a copy, and a plain link is as it always was', async ({ page }) => {
  // a link from before the box: two bins, read and written back to the byte
  const old = '0-0-2-1-3-1.2-1.2-1-0-0-1-1-1-1-8-12-0-0-0-0-15_0-1-1-1-3-1.2-1.2-0-0-0-1-1-1-1-0-0-0-0-0-0-15-1';
  await page.evaluate((bl) => { loadFromHash('bl=' + encodeURIComponent(bl)); readControls(); refresh(); }, old);
  await settle(page);
  expect(await page.evaluate(() => packLayers(layers))).toBe(old);
  expect(await page.evaluate(() => B().map((b) => b.lip))).toEqual([true, true]);
  const before = await page.evaluate(() => descString());

  // off and on again leaves it as it was, and off is a field at the end of the one bin
  await H.clickCell(page, 0, 0);
  await setLip(page, false);
  expect(await page.evaluate(() => descString())).not.toBe(before);
  expect(await page.evaluate(() => packBin(B()[0]).split('-').slice(21))).toEqual(['0', '0', '0', '0', '1']);
  expect(await page.evaluate(() => packBin(B()[1]).split('-').length), 'the other is as it was').toBe(22);
  await setLip(page, true);
  expect(await page.evaluate(() => descString())).toBe(before);

  // the lip off on the second, which has holes in its feet: the field rides beside them
  await H.clickCell(page, 0, 1);
  await setLip(page, false);
  const link = await page.evaluate(() => descString());
  expect(await page.evaluate(() => packBin(B()[1]).split('-').slice(21))).toEqual(['1', '0', '0', '0', '1']);
  await page.evaluate((h) => { clearSel(); loadFromHash(h); readControls(); refresh(); }, link);
  await settle(page);
  expect(await page.evaluate(() => B().map((b) => b.lip))).toEqual([true, false]);
  expect(await page.evaluate(() => B()[1].magnets), 'its holes kept').toBe(true);
  await H.clickCell(page, 0, 1);
  await expect(lipBox(page)).not.toBeChecked();
  await H.clickCell(page, 0, 0);
  await expect(lipBox(page)).toBeChecked();
  expect(await page.evaluate(() => descString())).toBe(link);

  // a layout kept in a drawer comes back as it went: the design string is the link's
  expect(await page.evaluate(() => decodeURIComponent(encodeDesc(descriptor())).includes('-0-0-0-0-1'))).toBe(true);
  await page.evaluate(() => { for (const b of B()) b.lip = true; });
  await page.evaluate((h) => { clearSel(); loadFromHash(h); readControls(); refresh(); }, link);
  await settle(page);
  expect(await page.evaluate(() => B().map((b) => b.lip))).toEqual([true, false]);
});

test('a wall lowered or a slot takes the lip whatever the box says, and the panel says so', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await expect(page.locator('#lipGone')).toBeHidden();
  await page.locator('#edgeF').selectOption('0.5');
  await settle(page);
  await expect(lipBox(page)).toBeChecked();
  await expect(page.locator('#lipGone')).toBeVisible();
  await expect(page.locator('#lipGone')).toHaveText('This bin has no stacking lip as it is: a lowered wall takes it away.');
  // lowered, the box changes nothing about the part: it is the bin it was
  const lowered = await page.evaluate(() => [typeKey(B()[0]), typeName(types()[0])]);
  await setLip(page, false);
  await expect(page.locator('#lipGone')).toBeHidden();
  expect(await page.evaluate(() => [typeKey(B()[0]), typeName(types()[0])]), 'nothing more is built').toEqual(lowered);
  await setLip(page, true);
  await page.locator('#edgeF').selectOption('1');
  await settle(page);
  await expect(page.locator('#lipGone')).toBeHidden();

  await page.locator('#fingerF').check();
  await settle(page);
  await expect(page.locator('#lipGone')).toHaveText('This bin has no stacking lip as it is: a finger slot takes it away.');
  await page.locator('#fingerF').uncheck();
  await settle(page);
  await expect(page.locator('#lipGone')).toBeHidden();
});

test('new bins take the box, several selected take it together, and Undo puts the lip back', async ({ page }) => {
  // nothing selected: the box is the next bin's, and Fill the rest draws with it
  if (await page.locator('#s-bin.closed').count()) await page.locator('#s-bin > h2 > button').click();
  await setLip(page, false);
  await H.dragCells(page, [0, 0], [0, 0]);
  expect(await page.evaluate(() => B()[0].lip), 'the new bin takes it').toBe(false);
  await expect(lipBox(page)).not.toBeChecked();
  await page.locator('#fillRest').click();
  await settle(page);
  const n = await page.evaluate(() => B().length);
  expect(n).toBeGreaterThan(3);
  expect(await page.evaluate(() => B().every((b) => b.lip === false))).toBe(true);
  expect(await page.evaluate(() => types().length), 'all one part').toBe(1);
  expect(await page.evaluate(() => typeName(types()[0]))).toBe(`bin-1x1x3-nolip-qty${n}`);

  // select two and tick the box: both have a lip again
  await H.clickCell(page, 0, 0);
  await H.clickCell(page, 1, 0, ['Control']);
  await expect(page.locator('#binPanelTitle')).toHaveText('2 bins selected');
  await setLip(page, true);
  expect(await page.evaluate(() => B().filter((b) => b.lip).length)).toBe(2);
  expect(await page.evaluate(() => types().length), 'a part with a lip, and one without').toBe(2);

  // Undo is the step of its own, and takes the two back
  await page.locator('#undoBtn').click();
  await settle(page);
  expect(await page.evaluate(() => B().every((b) => b.lip === false))).toBe(true);

  // and copied to every bin
  await H.clickCell(page, 0, 0);
  await setLip(page, true);
  await page.locator('#applyAll').click();
  await settle(page);
  expect(await page.evaluate(() => B().every((b) => b.lip === true))).toBe(true);
});

test('removable plates are counted for the bin built: no lip to notch, so one more fits, and the field follows', async ({ page }) => {
  await H.dragCells(page, [0, 0], [0, 0]);
  await H.setField(page, 'wall', 0.4);
  await H.setField(page, 'divX', 40);
  await page.locator('#divRemovable').check();
  await settle(page);
  const asBuilt = () => page.evaluate(() => {
    const b = B()[0];
    return { asked: b.divX, built: builtDivs(b).divX, most: Number($('divX').max), engine: dividersBuilt(binCfg(b)).divX };
  });
  /* On a 0.4 mm wall the lip's notches stop the plates across at 10; with no lip there is
     nothing to notch, and the 11th goes in. The field's limit is the count that is built. */
  expect(await asBuilt()).toMatchObject({ built: 10, most: 10, engine: 10 });
  await setLip(page, false);
  expect(await asBuilt(), 'what the page lists is what the engine builds, and the field is held to it')
    .toMatchObject({ built: 11, most: 11, engine: 11 });
  // the part says plates and no lip, in the key and the name
  expect(await page.evaluate(() => typeName(types()[0]))).toBe('bin-1x1x3-11x0div-nolip-qty1');
  expect(await page.evaluate(() => typeKey(B()[0]))).toMatch(/-nolip$/);
  await setLip(page, true);
  expect((await asBuilt()).built).toBe(10);
});
