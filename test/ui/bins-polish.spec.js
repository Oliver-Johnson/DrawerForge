/* The small things a review of the bins page turned up: field outlines you can see, a Fill
 * button that names the size it fills with, a console free of the 3D library's complaints,
 * labels that say what they are, an empty drawer that is not called a warning, and a note
 * for a floor too thin to print between the feet.
 *
 * Each case is written to fail against the page as it was, and says in a comment what it
 * was.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

test.afterEach(async ({ page }) => {
  expect(page.__errors || [], 'the page threw while being driven').toEqual([]);
});

/* ---- field outlines ------------------------------------------------------------- */

/* WCAG's 3:1 for the edge of a control. A text box was an outline of #2c353f on a field of
   #242c35 on a panel of #1f262e: 1.14:1 to the field and 1.1:1 to the panel, so a person
   who cannot see a faint change could not see where a field started or ended. The ratio
   is worked out here from the computed colours, against BOTH what is inside the outline
   and what is outside it, because an outline that stands out from one and not the other
   is only half an edge. */
const contrastOf = (page, selector) => page.evaluate((sel) => {
  const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 4).map(Number);
  const lum = ([r, g, b]) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  // the nearest background that is really painted: a transparent box shows what is under it
  const behind = (el) => {
    for (let e = el.parentElement; e; e = e.parentElement) {
      const c = rgb(getComputedStyle(e).backgroundColor);
      if (c.length === 3 || (c.length === 4 && c[3] > 0.99)) return c;
    }
    return rgb(getComputedStyle(document.body).backgroundColor);
  };
  const el = document.querySelector(sel);
  const cs = getComputedStyle(el);
  return { edge: cs.borderTopColor, inside: cs.backgroundColor,
           toInside: ratio(rgb(cs.borderTopColor), rgb(cs.backgroundColor)),
           toOutside: ratio(rgb(cs.borderTopColor), behind(el)) };
}, selector);

for (const [tool, open, fields] of [
  ['bins', H.openBins, ['#drawerW', '#hMode']],
  ['baseplates', H.openPlates, ['#bedW', '#tolerance']],
]) {
  test(`${tool}: the outline of a text box and a menu stands out from the field and the panel`,
    async ({ page }) => {
      page.__errors = await open(page);
      for (const sel of fields) {
        const c = await contrastOf(page, sel);
        expect(c.toInside, `${sel} outline ${c.edge} against its field ${c.inside}`).toBeGreaterThanOrEqual(3);
        expect(c.toOutside, `${sel} outline ${c.edge} against the panel`).toBeGreaterThanOrEqual(3);
      }
    });
}

test('bins: an empty cell of the drawer map is outlined as plainly as a field', async ({ page }) => {
  await H.forgetSaved(page);
  page.__errors = await H.openBins(page);
  const r = await page.evaluate(() => {
    const cell = document.querySelector('#fillmap .cell');
    const cs = getComputedStyle(cell);
    return { stroke: cs.stroke, fill: cs.fill };
  });
  const lum = (s) => {
    const [R, G, Bl] = s.match(/[\d.]+/g).slice(0, 3).map((c) => {
      c = +c / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * R + 0.7152 * G + 0.0722 * Bl;
  };
  const [hi, lo] = [lum(r.stroke), lum(r.fill)].sort((a, b) => b - a);
  expect((hi + 0.05) / (lo + 0.05), `cell outline ${r.stroke} on ${r.fill}`).toBeGreaterThanOrEqual(3);
});

/* ---- Fill the rest -------------------------------------------------------------- */

/* The button read "Fill the rest with 1×1" with a 2×2 bin selected, and then filled the
   drawer with 2×2 bins first. The label was written from the size new bins are drawn at,
   and the click takes the selected bin's settings and size (the fields hold them), so the
   two said different things. The label now says what the click does. */
test('bins: the Fill button names the size it fills with, with a bin selected or not', async ({ page }) => {
  await H.forgetSaved(page);
  page.__errors = await H.openBins(page);
  const label = () => page.locator('#fillSize').textContent();
  const sizeOfLast = () => page.evaluate(() => { const b = B()[B().length - 1]; return `${b.u}×${b.v}`; });

  await expect(page.locator('#fillSize')).toHaveText('1×1');
  await H.dragCells(page, [0, 0], [1, 1]);          // a 2×2, left selected
  expect(await page.evaluate(() => selected)).toBeGreaterThanOrEqual(0);
  expect(await label(), 'with the 2×2 selected').toBe('2×2');

  // and that really is what the click fills with first
  await page.locator('#fillRest').click();
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => B().length)).toBeGreaterThan(2);
  expect(await page.evaluate(() => { const b = B()[1]; return `${b.u}×${b.v}`; })).toBe('2×2');
  // the click took the selection away, and the label follows it
  expect(await page.evaluate(() => selected)).toBe(-1);
  expect(await label()).toBe(await page.evaluate(() => `${state.u}×${state.v}`));

  // another bin, another size: the label tracks the selection, not the last one drawn
  await page.locator('#clearAll').click();
  await H.dragCells(page, [0, 0], [2, 0]);          // 3×1
  expect(await label()).toBe('3×1');
  await H.dragCells(page, [0, 3], [1, 4]);          // 2×2 again
  expect(await label()).toBe('2×2');
  await H.clickCell(page, 1, 0);                    // back to the 3×1 by clicking it
  expect(await page.evaluate(() => { const b = B()[selAll()[0]]; return `${b.u}×${b.v}`; })).toBe('3×1');
  expect(await label()).toBe('3×1');
  expect(await sizeOfLast()).toBe('2×2');
});

/* ---- the 3D library's console ---------------------------------------------------- */

/* three.js r128 logged "THREE.MeshLambertMaterial: 'flatShading' is not a property of
   this material" for every material the bins preview made, because Lambert in this
   version has no such property: the look the line asked for was never there, and the
   noise hid any warning that mattered. Taking the property off changes nothing on screen. */
test('bins: the page makes its 3D materials without a single warning from three.js', async ({ page }) => {
  await H.forgetSaved(page);
  const warned = [];
  page.on('console', (m) => { if (m.type() === 'warning' || /^THREE\./.test(m.text())) warned.push(m.text()); });
  page.__errors = await H.openBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);           // the drawer view's material
  await page.locator('#scratchBinMap').click();      // the one-bin view's, and the loose parts'
  await page.waitForTimeout(400);
  expect(warned.filter((t) => /THREE/.test(t))).toEqual([]);
});

/* ---- wording -------------------------------------------------------------------- */

/* "Entered as" next to "Height (7 mm units)" did not say what it chose between, and
   "Dividers across" / "Dividers along" did not say which way a divider ran. A divider
   counted by divX stands at one place along the width, so you cross divX of them going
   from the left to the right; divY, from the front to the back. */
test('bins: the height menu and the two divider counts say what they are', async ({ page }) => {
  await H.forgetSaved(page);
  page.__errors = await H.openBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await expect(page.locator('label:has(#hMode) > b')).toHaveText('Height unit');
  await expect(page.locator('label:has(#divX) > b')).toHaveText('Dividers (left to right)');
  await expect(page.locator('label:has(#divY) > b')).toHaveText('Dividers (front to back)');
  // and the labels still name the fields to a screen reader
  await expect(page.getByRole('combobox', { name: 'Height unit' })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Dividers (left to right)' })).toBeAttached();
  await expect(page.getByRole('spinbutton', { name: 'Dividers (front to back)' })).toBeAttached();
  /* The rest of the page (Checks, the plates' names) still says "across" and "along", so the
     hint under the fields says which is which, in those words. */
  await page.locator('#divHint button.more').click();
  await expect(page.locator('#divHint .moretext')).toBeVisible();
  await expect(page.locator('#divHint')).toContainText('left-to-right ones across');
  await expect(page.locator('#divHint')).toContainText('front-to-back ones along');
});

/* An empty drawer is where everyone starts, not something wrong with the layout: the line
   that says so carried the same amber warning sign as a bin that will not print. */
test('bins: "No bins yet" is information, and a real note keeps its warning sign', async ({ page }) => {
  await H.forgetSaved(page);
  page.__errors = await H.openBins(page);
  const sign = (text) => page.evaluate((t) => {
    const w = [...document.querySelectorAll('#warnings .w')].find((e) => e.textContent.includes(t));
    return w ? getComputedStyle(w, '::before').content : null;
  }, text);
  expect(await sign('No bins yet'), 'the empty drawer line is there').not.toBeNull();
  expect(await sign('No bins yet')).not.toContain('⚠');
  await expect(page.locator('#warnings .w.err')).toHaveCount(0);

  // a bin with something to say keeps the sign
  await H.dragCells(page, [0, 0], [1, 1]);
  await H.setField(page, 'wall', 3);                 // thicker than the lip stands on: a note
  const note = await sign('thicker than the');
  expect(note, 'the wall note is there').not.toBeNull();
  expect(note).toContain('⚠');
});

/* ---- a floor too thin to print between the feet --------------------------------- */

/* A floor of 0 is accepted. On a bin of one cell the foot fills the floor, but on one with
   two or more the floor between the feet is only the 0.2 mm that spans the channel there:
   one printed layer over a gap, which can tear or leave a slit. Checks said nothing. */
test.describe('a floor too thin to print between the feet', () => {
  const noteOf = (page) => page.locator('#warnings .w').filter({ hasText: /between (its|their) feet/ });

  test('says so for a bin of two cells, and not for one that is fine', async ({ page }) => {
    await H.forgetSaved(page);
    page.__errors = await H.openBins(page);
    await H.dragCells(page, [0, 0], [1, 0]);         // 2×1
    await expect(noteOf(page)).toHaveCount(0);       // the default 1.2 mm floor
    await H.setField(page, 'floorT', 0);
    await expect(noteOf(page)).toHaveCount(1);
    await expect(noteOf(page)).toContainText('has a 0 mm floor');
    await expect(noteOf(page)).toContainText('only 0.2 mm');
    await expect(page.locator('#warnings .w.err')).toHaveCount(0);   // a note: it prints
    await H.setField(page, 'floorT', 0.3);
    await expect(noteOf(page)).toContainText('has a 0.3 mm floor');
    await expect(noteOf(page)).toContainText('only 0.4 mm');
    await H.setField(page, 'floorT', 1.2);
    await expect(noteOf(page)).toHaveCount(0);
  });

  test('is not said for a single cell, a solid block, or a floor the screws raise', async ({ page }) => {
    await H.forgetSaved(page);
    page.__errors = await H.openBins(page);
    await H.dragCells(page, [0, 0], [0, 0]);         // 1×1: the foot is under the whole floor
    await H.setField(page, 'floorT', 0);
    await expect(noteOf(page)).toHaveCount(0);

    await page.locator('#clearAll').click();
    await H.dragCells(page, [0, 0], [1, 0]);         // 2×1 again
    await H.setField(page, 'floorT', 0);
    await expect(noteOf(page)).toHaveCount(1);
    // screws raise the floor to 1.85, so there is no thin floor to speak of
    await page.evaluate(() => { const e = document.getElementById('screws'); e.checked = true;
      e.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForTimeout(250);
    await expect.poll(() => page.evaluate(() => builtFloorT(B()[0]))).toBeGreaterThan(1);
    await expect(noteOf(page)).toHaveCount(0);
    await page.evaluate(() => { const e = document.getElementById('screws'); e.checked = false;
      e.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForTimeout(250);
    await expect(noteOf(page)).toHaveCount(1);
    // a solid block has no floor to be thin
    await page.evaluate(() => { const e = document.getElementById('solid'); e.checked = true;
      e.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.waitForTimeout(250);
    await expect(noteOf(page)).toHaveCount(0);
  });

  test('a drawer of such bins says it once, naming them', async ({ page }) => {
    await H.forgetSaved(page);
    page.__errors = await H.openBins(page);
    await H.setField(page, 'u', 2);                  // new bins are drawn 2×1
    await H.setField(page, 'floorT', 0);
    await page.locator('#fillRest').click();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => B().length)).toBeGreaterThan(5);
    await expect(noteOf(page)).toHaveCount(1);
    await expect(noteOf(page)).toContainText('bins have a 0 mm floor');
  });
});
