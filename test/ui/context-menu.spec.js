/* Right-click a bin.
 *
 * The actions on a bin were scattered: delete and duplicate are buttons in the rail,
 * the printed mark is a checkbox two panels away, and moving a bin between layers could
 * not be done at all — you deleted it and drew it again on the other tab. All of it is
 * now on the thing itself, on the map and in the preview.
 *
 * The preview matters as much as the map here, because the map shows one layer at a
 * time and the preview is where you SEE that a bin is on the wrong one.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

const settle = (page) => page.waitForTimeout(600);
const items = (page) => page.$$eval('#ctxmenu button',
  (els) => els.map((e) => e.textContent + (e.disabled ? ' [disabled]' : '')));

/* A point on the canvas that is over a bin AND not covered by anything.
 * The preview is tall and narrow at test width, so the default framing can leave a
 * corner bin off screen entirely — hence backing off until it is in view rather than
 * assuming the middle of the canvas will do. */
async function binPointInPreview(page) {
  await page.locator('#three').scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  return page.evaluate(() => {
    const cv = document.getElementById('three');
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    for (let tries = 0; tries < 8; tries++) {
      render();
      const c = cv.getBoundingClientRect();
      for (let fy = 0.08; fy < 0.95; fy += 0.03)
        for (let fx = 0.08; fx < 0.95; fx += 0.03) {
          const x = c.left + c.width * fx, y = c.top + c.height * fy;
          if (document.elementFromPoint(x, y) !== cv) continue;
          ndc.set(fx * 2 - 1, -(fy * 2 - 1));
          ray.setFromCamera(ndc, camera);
          if (ray.intersectObjects(group.children, false)
                 .some((h) => h.object.userData && h.object.userData.bin))
            return { x: Math.round(c.width * fx), y: Math.round(c.height * fy) };
        }
      dist = Math.min(4000, dist * 1.6);      // back off and look again
    }
    return null;
  });
}

test('right-click on the map offers the actions for that bin', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await settle(page);
  const pt = await H.cellPoint(page, 0, 0);
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await settle(page);

  await expect(page.locator('#ctxmenu')).toBeVisible();
  await expect(page.locator('#ctxmenu .head')).toHaveText('2×2×3');
  const list = await items(page);
  expect(list).toContain('Mark as printed');
  expect(list).toContain('Rename…');
  expect(list).toContain('Duplicate');
  expect(list).toContain('Delete');
  // with one layer there is nowhere to move it, and the entry says so rather than lying
  expect(list.join('|')).toMatch(/Move to layer….*\[disabled\]|Move to a new layer on top/);
});

test('the menu marks printed, and closes after acting', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);
  await settle(page);
  const pt = await H.cellPoint(page, 0, 0);
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await settle(page);
  await page.click('#ctxmenu button:has-text("Mark as printed")');
  await settle(page);
  expect(await page.evaluate(() => B().filter((b) => b.done).length)).toBe(1);
  await expect(page.locator('#ctxmenu')).toBeHidden();

  // and it offers the reverse next time, rather than the same entry twice
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await settle(page);
  expect(await items(page)).toContain('Mark as not printed');
});

test('a bin can be moved to another layer, which was impossible before', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);
  await settle(page);
  await page.click('#addLayer');
  await settle(page);
  await page.evaluate(() => { cur = 0; drawLayerTabs(); drawMap(); refresh(); });
  await settle(page);

  const pt = await H.cellPoint(page, 0, 0);
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await settle(page);
  await page.click('#ctxmenu button:has-text("Move to layer 2")');
  await settle(page);

  expect(await page.evaluate(() => layers[0].bins.length), 'left the first layer').toBe(0);
  expect(await page.evaluate(() => layers[1].bins.length), 'arrived on the second').toBe(1);
  expect(await page.evaluate(() => cur), 'and follows it there').toBe(1);
});

test('a layer that would overlap is offered but refused, not silently allowed', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);
  await settle(page);
  await page.click('#addLayer');
  await settle(page);
  await H.dragCells(page, [0, 0], [0, 0]);          // same cell on layer 2
  await settle(page);
  await page.evaluate(() => { cur = 0; drawLayerTabs(); drawMap(); refresh(); });
  await settle(page);

  const pt = await H.cellPoint(page, 0, 0);
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await settle(page);
  const list = await items(page);
  expect(list.find((t) => t.startsWith('Move to layer 2')),
    'the cell is taken up there, so the move must be refused up front')
    .toMatch(/\(occupied\).*\[disabled\]/);
});

test('right-click in the preview opens the menu for the bin under the cursor', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await settle(page);
  const pos = await binPointInPreview(page);
  expect(pos, 'could not find the bin on screen to click').not.toBeNull();

  await page.locator('#three').click({ button: 'right', position: pos });
  await settle(page);
  await expect(page.locator('#ctxmenu')).toBeVisible();
  await page.click('#ctxmenu button:has-text("Mark as printed")');
  await settle(page);
  expect(await page.evaluate(() => B().filter((b) => b.done).length)).toBe(1);
});

test('Escape closes the menu, and clicking away closes it', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);
  await settle(page);
  const pt = await H.cellPoint(page, 0, 0);

  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await settle(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#ctxmenu')).toBeHidden();

  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await settle(page);
  await page.mouse.click(pt.x + 200, pt.y);
  await expect(page.locator('#ctxmenu')).toBeHidden();
});

/* ---- keys that belong to the control that has the focus -------------------------- */

/* The page's own arrow and Delete keys act on the selected bin. They ran for a key typed
 * in the right-click menu too — the menu's own handler moved focus down the list and the
 * page's moved the bin — and Delete there removed the bin while the menu stayed up, whose
 * next item then threw. The same for any button the keyboard had reached. */
const binAt = (page) => page.evaluate(() => ({ at: B().map((b) => [b.x, b.y, b.u, b.v]), undo: uStack().length }));

async function rightClickOnBin(page, gx, gy) {
  const pt = await H.cellPoint(page, gx, gy);
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await expect(page.locator('#ctxmenu')).toBeVisible();
}

test('the arrow keys in the menu move through its items and leave the bin where it is', async ({ page }) => {
  const errors = await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  await settle(page);
  const before = await binAt(page);
  await rightClickOnBin(page, 1, 1);

  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp'])
    await page.keyboard.press(k);
  expect(await binAt(page), 'the bin did not move, grow or file an undo step').toEqual(before);
  expect(await page.evaluate(() => !!document.activeElement.closest('#ctxmenu')),
    'and the menu still has the focus it moved down').toBe(true);
  expect(errors).toEqual([]);
});

test('Delete and Backspace in the menu are the menu\'s, so the bin stays and the menu works', async ({ page }) => {
  const errors = await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  await settle(page);
  await rightClickOnBin(page, 1, 1);

  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  expect((await binAt(page)).at, 'the bin is still there').toHaveLength(1);
  await expect(page.locator('#ctxmenu')).toBeVisible();

  await page.click('#ctxmenu button:has-text("Duplicate")');
  await settle(page);
  expect((await binAt(page)).at).toHaveLength(2);
  expect(errors, 'an item of the menu threw').toEqual([]);
});

test('Undo with the menu open closes it, so no item can act on a bin that has gone', async ({ page }) => {
  const errors = await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  await settle(page);
  await rightClickOnBin(page, 1, 1);

  await page.keyboard.press('Control+z');
  await settle(page);
  expect((await binAt(page)).at, 'the drawing was undone').toEqual([]);
  await expect(page.locator('#ctxmenu'), 'the menu was about a bin that is not there').toBeHidden();
  expect(errors).toEqual([]);
});

test('arrows and Delete on a button the keyboard has reached do not touch the bin', async ({ page }) => {
  const errors = await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  await settle(page);
  const before = await binAt(page);

  // reached by Tab, the way a keyboard user gets there
  await page.focus('#dupBtn');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement.id)).toBe('addLayer');
  for (const k of ['ArrowRight', 'ArrowUp', 'Shift+ArrowRight', 'Delete', 'Backspace'])
    await page.keyboard.press(k);
  expect(await binAt(page), 'the bin was moved, resized or deleted from a button').toEqual(before);

  // the keys that are the page's own still work from there
  await page.keyboard.press('Control+z');
  await settle(page);
  expect((await binAt(page)).at, 'Ctrl+Z is the page\'s from anywhere').toEqual([]);
  expect(errors).toEqual([]);
});

/* The other side of it, which the half-cells spec relies on: press a button with the
 * mouse and the arrows are still the selected bin's. Only focus the keyboard moved to a
 * control is the control's. */
test('a button pressed with the mouse still lets the arrows move the selected bin', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  await settle(page);
  await page.click('#stepWhole');
  await page.keyboard.press('ArrowRight');
  expect((await binAt(page)).at).toEqual([[2, 1, 1, 1]]);
});
/* ---- the menu's own keyboard use -------------------------------------------------- */

test('Escape and a chosen item hand focus back to where the menu was opened from', async ({ page }) => {
  const errors = await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  await settle(page);
  const opener = () => page.evaluate(() => document.activeElement && document.activeElement.id);

  await rightClickOnBin(page, 1, 1);
  await page.keyboard.press('Escape');
  await expect(page.locator('#ctxmenu')).toBeHidden();
  expect(await opener(), 'Escape left the page with nothing focused').toBe('fillmap');

  await rightClickOnBin(page, 1, 1);
  await page.keyboard.press('Enter');                  // Mark as printed
  await expect(page.locator('#ctxmenu')).toBeHidden();
  expect(await page.evaluate(() => B()[0].done)).toBe(true);
  expect(await opener(), 'an item left the focus on a button that was removed').toBe('fillmap');
  expect(errors).toEqual([]);
});

test('the menu has a name, Tab leaves it, and the item with focus has an outline', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  await settle(page);
  await rightClickOnBin(page, 1, 1);

  await expect(page.locator('#ctxmenu')).toHaveAttribute('aria-label', 'Bin actions');
  // the background it gets on focus is 1.12:1 against the menu: the outline is what shows it
  const ring = await page.evaluate(() => {
    const cs = getComputedStyle(document.activeElement);
    return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) };
  });
  expect(ring.style).not.toBe('none');
  expect(ring.width).toBeGreaterThanOrEqual(2);

  await page.keyboard.press('Tab');
  await expect(page.locator('#ctxmenu'), 'Tab walked round the menu instead of leaving it').toBeHidden();
  expect(await page.evaluate(() => !!document.activeElement.closest('#ctxmenu'))).toBe(false);
});
