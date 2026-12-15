/* STEP for CAD (#25), on both tools.
 *
 * The download dialog has a "For CAD" group: one STEP file per part, and every part in a
 * ZIP with a README. What the files hold is checked in node (test/step-check.js); this
 * is the page end: the rows are there, they download a real STEP and a ZIP of them, and
 * the row says what came out once it has, in place: the dialog is not drawn again under
 * the button that was pressed.
 */
'use strict';
const fs = require('fs');
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');
const JSZip = require('../../vendor/jszip.min.js');

// what a STEP file from this tool has to be, at the least, read off its text
const looksLikeStep = (text, what) => {
  expect(text.startsWith('ISO-10303-21;\n'), `${what} is not a STEP file`).toBe(true);
  expect(text.trimEnd().endsWith('END-ISO-10303-21;'), `${what} is cut short`).toBe(true);
  expect(text).toContain("FILE_SCHEMA(('AUTOMOTIVE_DESIGN");
  expect(text).toMatch(/=(MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS)\(/);
  expect(text).toContain('=CLOSED_SHELL(');
  expect(text).toContain('=ADVANCED_FACE(');
};

for (const tool of [
  { name: 'bins', open: H.openBins, zip: /^drawerforge-bins-\d+x\d+-step\.zip$/, one: /^bin-.*\.step$/ },
  { name: 'baseplates', open: H.openPlates, zip: /^gridfinity-baseplate-\d+x\d+-step\.zip$/, one: /^baseplate-[A-Z]\d+\.step$/ },
]) {
  test.describe(tool.name, () => {
    test.beforeEach(async ({ page }) => {
      page.__errors = await tool.open(page);
      if (tool.name === 'bins') {
        await page.locator('#fillRest').click();
        await page.waitForTimeout(400);
      }
    });
    test.afterEach(async ({ page }) => {
      expect(page.__errors, 'the page threw while being driven').toEqual([]);
    });

    test('the For CAD rows download a STEP solid and a ZIP of them', async ({ page }) => {
      test.setTimeout(120000);
      await page.locator('#openExport').click();
      await expect(page.locator('#exFiles .exgroup', { hasText: 'For CAD' })).toHaveCount(1);
      const zipBtn = page.locator('#exFiles [data-ex="stepzip"]');
      await expect(zipBtn).toHaveCount(1);
      await expect(zipBtn).toBeEnabled({ timeout: 60000 });
      const rows = page.locator('#exFiles [data-ex="step"]');
      expect(await rows.count(), 'a STEP row for each part').toBeGreaterThan(0);
      // the row says what the file is before it has been written: what is exact and what is not
      const row = rows.first().locator('xpath=..');
      await expect(row.locator('.meta')).toContainText('flat faces whole, curves as facets');
      await expect(rows.first()).toHaveAttribute('aria-label', /for CAD \(STEP\)$/);
      // nothing is promised before the file is written, and a change to the line is announced
      await expect(row.locator('.meta')).not.toContainText('a solid to edit');
      await expect(row.locator('.meta')).toHaveAttribute('aria-live', 'polite');
      await expect(zipBtn.locator('xpath=..').locator('.meta')).toHaveAttribute('aria-live', 'polite');

      await rows.first().evaluate((b) => { b.dataset.pressed = '1'; });
      const [one] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), rows.first().click()]);
      expect(one.suggestedFilename()).toMatch(tool.one);
      const text = fs.readFileSync(await one.path(), 'utf8');
      looksLikeStep(text, one.suggestedFilename());
      // and afterwards, how many bodies it came out as, said in place
      await expect(row.locator('.meta')).toContainText(/one solid|separate solids|overlapping bodies/);
      await expect(page.locator('#exFiles [data-pressed="1"]'), 'the row was drawn again').toHaveCount(1);
      await expect(rows.first()).toHaveText('STEP');

      const [z] = await Promise.all([page.waitForEvent('download', { timeout: 90000 }), zipBtn.click()]);
      expect(z.suggestedFilename()).toMatch(tool.zip);
      const zip = await JSZip.loadAsync(fs.readFileSync(await z.path()));
      const names = Object.keys(zip.files);
      expect(names).toContain('README.txt');
      const steps = names.filter((n) => n.endsWith('.step'));
      expect(steps.length, 'a STEP file for every part').toBeGreaterThanOrEqual(await rows.count());
      for (const n of steps) looksLikeStep(await zip.file(n).async('string'), n);
      expect(await zip.file('README.txt').async('string')).toMatch(/Flat faces are whole faces/);
    });
  });
}

/* The share link is the design, and a STEP download changes nothing about it. */
test('a STEP download leaves the share link as it was', async ({ page }) => {
  const errors = await H.openPlates(page);
  const before = await page.evaluate(() => location.hash);
  await page.locator('#openExport').click();
  await Promise.all([page.waitForEvent('download', { timeout: 60000 }),
                     page.locator('#exFiles [data-ex="step"]').first().click()]);
  expect(await page.evaluate(() => location.hash)).toBe(before);
  expect(errors).toEqual([]);
});

/* The fallback, said where the file is taken. A bin with its note raised on the shelf is
   one the union cannot yet settle (see the report on #25): it goes out as one solid per
   shell of the mesh, and the row and the README say to combine them, rather than a file
   that quietly arrives in pieces. */
test('the ZIP row counts a lid that comes out as overlapping bodies, after the dialog is redrawn', async ({ page }) => {
  test.setTimeout(120000);
  await H.forgetSaved(page);
  const errors = await H.openBins(page);
  await H.dragCells(page, [0, 0], [5, 3]);                 // a 6x4x3
  await page.locator('#lid').check();
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => $('arcSegs').value)).toBe('12');
  await page.locator('#openExport').click();
  const zipBtn = page.locator('#exFiles [data-ex="stepzip"]');
  const [z] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), zipBtn.click()]);
  const zip = await JSZip.loadAsync(fs.readFileSync(await z.path()));
  expect(await zip.file('README.txt').async('string')).toMatch(/lid-6x4-[a-z]+\.step: 5 bodies/);
  await page.locator('#exportClose').click();
  await page.locator('#openExport').click();
  await expect(page.locator('#exFiles [data-ex="stepzip"]').locator('xpath=..').locator('.meta'))
    .toContainText('1 part in overlapping bodies');
  expect(errors).toEqual([]);
});

test('a part that does not union says so: on its row and in the README', async ({ page }) => {
  test.setTimeout(120000);
  await H.forgetSaved(page);
  const errors = await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);                 // a 1x1x3, selected
  await page.fill('#note', 'M3 screws');
  await page.selectOption('#labelMode', '1');
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => B()[0].labelMode)).toBe(1);
  await page.locator('#openExport').click();
  const btn = page.locator('#exFiles [data-ex="step"]').first();
  const [one] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), btn.click()]);
  const text = fs.readFileSync(await one.path(), 'utf8');
  looksLikeStep(text, one.suggestedFilename());
  const bodies = (text.match(/=MANIFOLD_SOLID_BREP\(/g) || []).length;
  expect(bodies, 'the fixture should be a part the union leaves alone').toBeGreaterThan(1);
  await expect(btn.locator('xpath=..').locator('.meta'))
    .toContainText(`${bodies} overlapping bodies: combine them in your CAD`);
  // Only the clicked row changes in place; the next time the dialog opens, the
  // ZIP row knows the part it has written.
  await page.locator('#exportClose').click();
  await page.locator('#openExport').click();
  const zipBtn = page.locator('#exFiles [data-ex="stepzip"]');
  const zipMeta = zipBtn.locator('xpath=..').locator('.meta');
  await expect(zipMeta).toContainText('1 part in overlapping bodies');
  await expect(page.locator('#exFiles [data-ex="step"]').first().locator('xpath=..').locator('.meta'))
    .toContainText(`${bodies} overlapping bodies: combine them in your CAD`);
  const [z] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), zipBtn.click()]);
  expect(z.suggestedFilename()).toMatch(/^drawerforge-bins-.*-step\.zip$/);
  const zip = await JSZip.loadAsync(fs.readFileSync(await z.path()));
  expect(await zip.file('README.txt').async('string'))
    .toContain(`${one.suggestedFilename()}: ${bodies} bodies`);
  await expect(zipMeta).toContainText('1 part in overlapping bodies, the README says which');
  expect(errors).toEqual([]);
});

/* A bin on the light base is hollow cups open into the cavity. Its STEP is still closed
   solids (one fused solid, or one per shell where the union gives up), never an open shell. */
test('a light-base bin downloads a closed STEP solid', async ({ page }) => {
  test.setTimeout(120000);
  const errors = await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);
  await page.locator('#base').selectOption('light');
  await page.waitForTimeout(400);
  await expect(page.locator('#typeRows')).toContainText('light base');
  await page.locator('#openExport').click();
  const rows = page.locator('#exFiles [data-ex="step"]');
  await expect(rows.first()).toBeEnabled({ timeout: 60000 });
  const [one] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), rows.first().click()]);
  expect(one.suggestedFilename()).toMatch(/^bin-.*light.*\.step$/);
  const text = fs.readFileSync(await one.path(), 'utf8');
  looksLikeStep(text, one.suggestedFilename());
  expect(errors).toEqual([]);
});
