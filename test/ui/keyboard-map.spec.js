/* The drawer map from the keyboard.
 *
 * The map is where a layout is made, and until now it could only be used with a pointer:
 * it was an image with no tab stop, and the arrow keys and Delete only ever acted on a bin
 * a pointer had selected. A keyboard or screen-reader user could press "Fill the rest" and
 * type numbers, and could not make or edit a layout at all.
 *
 * It is ONE tab stop, not one per bin: a drawer of sixty bins would otherwise be sixty
 * presses of Tab to get past. Inside it a cursor cell moves with the arrows, Enter places a
 * bin there or picks up the one that is there, and a picked-up bin is the selected bin the
 * arrows, Shift+arrows and Delete already worked on. Escape or Enter puts it down again.
 *
 * Every test here starts from the keyboard; where a pointer sets a scene up, it says so.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

const settle = (page) => page.waitForTimeout(250);
const binsNow = (page) => page.evaluate(() => B().map((b) => [b.x, b.y, b.u, b.v]));
const picked = (page) => page.evaluate(() => selected);
const cursor = (page) => page.evaluate(() => [kbX, kbY]);
const activeId = (page) => page.evaluate(() => document.activeElement && document.activeElement.id);

/* Tab forward until `match` is happy. Bounded, because the tab ring wraps. */
async function tabTo(page, match, limit = 60) {
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const a = document.activeElement;
      return a && a !== document.body ? { id: a.id, tag: a.tagName } : null;
    });
    if (at && match(at)) return at;
  }
  return null;
}

/* Put focus on the map the way a keyboard user gets there, and check it is there. */
async function onMap(page) {
  const at = await tabTo(page, (a) => a.id === 'fillmap');
  expect(at, 'Tab never reached the map').not.toBeNull();
}

test('the map is one tab stop, and it is not a picture', async ({ page }) => {
  await H.openBins(page);
  expect(await page.getAttribute('#fillmap', 'tabindex')).toBe('0');
  // an image that carries every interaction is the wrong thing to call it
  expect(await page.getAttribute('#fillmap', 'role')).not.toBe('img');
  expect(await page.getAttribute('#fillmap', 'aria-label')).toBeTruthy();

  // bins draw no tab stops of their own
  await H.dragCells(page, [0, 0], [1, 1]);
  await H.dragCells(page, [3, 3], [3, 3]);
  await H.dragCells(page, [5, 0], [5, 2]);
  expect(await page.locator('#fillmap [tabindex], #fillmap a, #fillmap button').count()).toBe(0);

  // one Tab reaches it from the layer tabs, and the next one leaves
  await page.focus('#layerTabs button');
  expect((await tabTo(page, (a) => a.id === 'fillmap', 3))?.id).toBe('fillmap');
  await page.keyboard.press('Tab');
  expect(await activeId(page)).not.toBe('fillmap');
  expect(await page.evaluate(() => !!document.activeElement.closest('#fillmap'))).toBe(false);
});

test('a keyboard alone can place a bin, resize it, move it, put it down and delete it', async ({ page }) => {
  const errors = await H.openBins(page);
  await onMap(page);
  expect(await cursor(page), 'the cursor starts at the front-left cell').toEqual([0, 0]);

  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  expect(await cursor(page)).toEqual([2, 1]);
  expect(await binsNow(page), 'moving the cursor places nothing').toEqual([]);

  await page.keyboard.press('Enter');
  expect(await binsNow(page)).toEqual([[2, 1, 1, 1]]);
  expect(await picked(page), 'the new bin is the selected one, as after a drag').toBe(0);

  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowUp');
  expect(await binsNow(page), 'Shift+arrows resize it').toEqual([[2, 1, 2, 2]]);
  await page.keyboard.press('ArrowLeft');
  expect(await binsNow(page), 'arrows move it').toEqual([[1, 1, 2, 2]]);

  // Escape puts it down: the arrows are the cursor's again, and it is where the bin is
  await page.keyboard.press('Escape');
  expect(await picked(page)).toBe(-1);
  expect(await cursor(page)).toEqual([1, 1]);
  await page.keyboard.press('ArrowRight');
  expect(await cursor(page)).toEqual([2, 1]);
  expect(await binsNow(page), 'the bin did not move').toEqual([[1, 1, 2, 2]]);

  // Enter on a bin picks it up rather than placing another; Enter again puts it down
  await page.keyboard.press('Enter');
  expect(await picked(page)).toBe(0);
  expect(await binsNow(page)).toEqual([[1, 1, 2, 2]]);
  await page.keyboard.press('Enter');
  expect(await picked(page)).toBe(-1);

  await page.keyboard.press('Enter');
  await page.keyboard.press('Delete');
  expect(await binsNow(page)).toEqual([]);
  expect(await activeId(page), 'the keyboard never left the map').toBe('fillmap');
  expect(errors).toEqual([]);
});

test('the cursor stays on the grid, and the arrows do not scroll the page', async ({ page }) => {
  await H.openBins(page);
  await onMap(page);
  const g = await page.evaluate(() => { const q = grid(); return [q.nx, q.ny]; });
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  expect(await cursor(page), 'the front-left corner has nothing beyond it').toEqual([0, 0]);
  for (let i = 0; i < g[0] + 3; i++) await page.keyboard.press('ArrowRight');
  for (let i = 0; i < g[1] + 3; i++) await page.keyboard.press('ArrowUp');
  expect(await cursor(page)).toEqual([g[0] - 1, g[1] - 1]);

  // an arrow nobody took scrolls the page; one the map used must be marked as taken. This
  // listener is added after the page's own, so it sees what they left.
  await page.evaluate(() => {
    window.__taken = [];
    document.addEventListener('keydown', (e) => window.__taken.push([e.key, e.defaultPrevented]));
  });
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => window.__taken), 'the page would scroll under the cursor')
    .toEqual([['ArrowLeft', true], ['ArrowDown', true]]);
});

test('the cursor says what is under it, where a screen reader will hear it', async ({ page }) => {
  await H.openBins(page);
  const say = page.locator('#mapKeySay');
  await expect(say).toHaveAttribute('role', 'status');
  await H.dragCells(page, [2, 0], [3, 0]);          // by pointer: a 2 by 1 bin
  await page.keyboard.press('Escape');
  await page.focus('#fillmap');

  await page.keyboard.press('ArrowLeft');            // column 2, row 1: nothing there
  await expect(say).toHaveText(/^Column 2, row 1: empty\./);
  await page.keyboard.press('ArrowRight');           // column 3, row 1: the bin
  await expect(say).toHaveText(/Column 3, row 1: 2 by 1 bin, 21 mm tall\. .*Enter/);
  await page.keyboard.press('Enter');
  await expect(say).toHaveText(/Picked up the 2 by 1 bin/);
  await page.keyboard.press('ArrowUp');
  await expect(say).toHaveText(/Moved to column 3, row 2/);
  await page.keyboard.press('Shift+ArrowRight');
  await expect(say).toHaveText(/Now 3 by 1 at column 3, row 2/);
  await page.keyboard.press('Escape');
  await expect(say).toHaveText(/Put down/);
});

test('a bin that will not fit is refused with a reason, and nothing is placed', async ({ page }) => {
  await H.openBins(page);
  await H.setField(page, 'u', 3);                    // the next bin is 3 wide
  await onMap(page);
  const nx = await page.evaluate(() => grid().nx);
  for (let i = 0; i < nx; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  expect(await binsNow(page), 'it hangs over the edge').toEqual([]);
  await expect(page.locator('#stepWhy')).toHaveText(/3×1 bin does not fit inside the drawer there/);

  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  expect(await binsNow(page), 'and fits two columns in').toEqual([[nx - 3, 0, 3, 1]]);
  await expect(page.locator('#stepWhy')).toHaveText('');

  // and one whose far end would run into a bin
  await page.keyboard.press('Escape');                // put down: the cursor is on that bin
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  expect(await binsNow(page), 'three wide from here reaches into it').toEqual([[nx - 3, 0, 3, 1]]);
  await expect(page.locator('#stepWhy')).toHaveText(/in the way/);
});

test('on half steps the cursor moves by halves, and a whole bin is refused one', async ({ page }) => {
  await H.openBins(page);
  await page.click('#stepHalf');
  await page.focus('#fillmap');
  await page.keyboard.press('ArrowRight');
  expect(await cursor(page)).toEqual([0.5, 0]);
  await page.keyboard.press('Enter');
  expect(await binsNow(page), 'a whole-size bin cannot stand on a half step').toEqual([]);
  await expect(page.locator('#stepWhy')).toHaveText('A whole-size bin sits on whole cells.');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  expect(await binsNow(page)).toEqual([[1, 0, 1, 1]]);
});

test('a pointer press puts the cursor where it landed', async ({ page }) => {
  await H.openBins(page);
  await H.clickCell(page, 4, 5);
  await page.keyboard.press('Escape');               // put the new bin down
  await page.focus('#fillmap');
  expect(await cursor(page)).toEqual([4, 5]);
});

test('the key help is there for a screen reader as well as the eye', async ({ page }) => {
  await H.openBins(page);
  const id = await page.getAttribute('#fillmap', 'aria-describedby');
  expect(id).toBeTruthy();
  const help = await page.locator('#' + id).textContent();
  expect(help).toMatch(/arrows/i);
  expect(help).toMatch(/Enter/);
  expect(help).toMatch(/Shift\+F10/);
});

/* ---- the right-click menu, reached without a mouse -------------------------------- */

test('the menu opens from the keyboard, and Escape and Tab hand focus back to the map', async ({ page }) => {
  const errors = await H.openBins(page);
  await onMap(page);
  await page.keyboard.press('Enter');                // a bin, picked up
  const menu = page.locator('#ctxmenu');
  await expect(menu).toBeHidden();

  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await expect(menu.locator('.head')).toHaveText('1×1×3');
  await expect(menu).toHaveAttribute('aria-label', 'Bin actions');
  expect(await page.evaluate(() => !!document.activeElement.closest('#ctxmenu'))).toBe(true);

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  expect(await activeId(page), 'Escape returns to where the menu came from').toBe('fillmap');
  expect(await picked(page), 'and the bin is still the one picked up').toBe(0);

  await page.keyboard.press('ContextMenu');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(menu, 'Tab leaves the menu rather than walking round it').toBeHidden();
  expect(await page.evaluate(() => document.activeElement !== document.body &&
    !document.activeElement.closest('#ctxmenu') && !document.activeElement.closest('#fillmap')),
    'focus went on to the next thing after the map').toBe(true);

  // an item chosen from the keyboard gives focus back as well
  await page.focus('#fillmap');
  await page.keyboard.press('Shift+F10');
  await page.keyboard.press('Enter');                // the first item: Mark as printed
  await expect(menu).toBeHidden();
  expect(await page.evaluate(() => B()[0].done)).toBe(true);
  expect(await activeId(page)).toBe('fillmap');

  // with the cursor on an empty cell there is no bin to ask about
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeHidden();
  expect(errors).toEqual([]);
});

test('a focused menu item has an outline a low-vision user can see', async ({ page }) => {
  await H.openBins(page);
  await onMap(page);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+F10');
  await expect(page.locator('#ctxmenu')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  const ring = await page.evaluate(() => {
    const cs = getComputedStyle(document.activeElement);
    return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), item: document.activeElement.textContent };
  });
  expect(ring.item).not.toBe('Mark as printed');       // the ArrowDown moved on
  expect(ring.style).not.toBe('none');
  expect(ring.width).toBeGreaterThanOrEqual(2);
});

/* ---- the layer tabs --------------------------------------------------------------- */

test('the layer tabs say which layer is on, and a press keeps the keyboard on its tab', async ({ page }) => {
  await H.openBins(page);
  await page.click('#addLayer');
  await settle(page);
  const bar = page.locator('#layerTabs');
  await expect(bar).toHaveAttribute('role', 'group');
  await expect(bar).toHaveAttribute('aria-label', 'Layers');
  const pressed = () => page.$$eval('#layerTabs button', (bs) => bs.map((b) => b.getAttribute('aria-pressed')));
  expect(await pressed(), 'layer 2 is the one just added').toEqual(['false', 'true']);

  await page.focus('#layerTabs button:nth-child(1)');
  await page.keyboard.press('Enter');
  expect(await pressed()).toEqual(['true', 'false']);
  expect(await page.evaluate(() => document.activeElement.textContent),
    'focus stays on the tab that was pressed, not thrown to the top of the page').toMatch(/^Layer 1/);

  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  expect(await pressed()).toEqual(['false', 'true']);
  expect(await page.evaluate(() => document.activeElement.textContent)).toMatch(/^Layer 2/);
  expect(await page.evaluate(() => !!document.activeElement.closest('#layerTabs'))).toBe(true);
});

/* ---- the first-time prompt -------------------------------------------------------- */

test('an empty drawer says where to start, and says the drawer size is a guess', async ({ page }) => {
  await H.openBins(page);
  const prompt = page.locator('#mapPrompt');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText('Drag across the grid to place a bin');
  const ask = prompt.getByRole('button', { name: /Set your real drawer size under 01 Drawer & grid/ });
  await expect(ask).toBeVisible();

  // the button opens panel 01 and puts the caret in the width
  await expect(page.locator('#s-drawer')).toHaveClass(/closed/);
  await ask.click();
  await expect(page.locator('#s-drawer')).not.toHaveClass(/closed/);
  expect(await activeId(page)).toBe('drawerW');

  // it does not stand between the pointer and the map: a drag through the middle places a bin
  await H.dragCells(page, [2, 3], [3, 3]);
  expect(await binsNow(page)).toEqual([[2, 3, 2, 1]]);
  // and it goes as soon as there is a bin
  await expect(prompt).toBeHidden();

  // back to an empty drawer, back to the prompt
  await page.click('#clearAll');
  await expect(prompt).toBeVisible();
});

test('the prompt asks only about a drawer size nobody has set, and only on an empty drawer', async ({ page }) => {
  await H.openBins(page);
  await page.goto('about:blank');
  await page.goto(H.BINS_URL + '#w=500&d=400');
  await page.waitForFunction(() => typeof THREE !== 'undefined');
  await settle(page);
  const prompt = page.locator('#mapPrompt');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText('Drag across the grid to place a bin');
  await expect(prompt.getByRole('button')).toBeHidden();

  // a second, empty layer over a drawer that has bins is not a first visit
  await H.dragCells(page, [0, 0], [0, 0]);
  await page.click('#addLayer');
  await settle(page);
  await expect(prompt).toBeHidden();
});
