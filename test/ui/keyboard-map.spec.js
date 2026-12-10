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

/* The way back to the map after a pointer has been used: from the layer tabs, one Tab. A
   press leaves the map focused but not the keyboard's (a click must not turn Space into
   "place a bin"), so a test that sets a scene up with the mouse and then drives it with keys
   has to arrive the way a keyboard user does. */
async function reachMap(page) {
  await page.focus('#layerTabs button');
  expect((await tabTo(page, (a) => a.id === 'fillmap', 4))?.id, 'Tab never reached the map').toBe('fillmap');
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
  await reachMap(page);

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
  await reachMap(page);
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
  await reachMap(page);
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

  // a tap on the words opens panel 01 and puts the caret in the width. The button itself
  // takes no press (it would stand on a row of cells), so the tap goes to where it is drawn.
  await expect(page.locator('#s-drawer')).toHaveClass(/closed/);
  const box = await ask.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('#s-drawer')).not.toHaveClass(/closed/);
  expect(await activeId(page)).toBe('drawerW');
  expect(await binsNow(page), 'and the tap placed nothing').toEqual([]);

  // it does not stand between the pointer and the map: a drag through the middle places a bin
  await H.dragCells(page, [2, 3], [3, 3]);
  expect(await binsNow(page)).toEqual([[2, 3, 2, 1]]);
  // and it goes as soon as there is a bin
  await expect(prompt).toBeHidden();

  // back to an empty drawer, back to the prompt
  await page.click('#clearAll');
  await expect(prompt).toBeVisible();
});

test('the prompt\'s button is there for the keyboard: Enter on it opens the drawer panel', async ({ page }) => {
  await H.openBins(page);
  await page.focus('#mapPromptSize');
  await expect(page.locator('#s-drawer')).toHaveClass(/closed/);
  await page.keyboard.press('Enter');
  await expect(page.locator('#s-drawer')).not.toHaveClass(/closed/);
  expect(await activeId(page)).toBe('drawerW');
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

/* ---- what the first review of this change found ---------------------------------- */

/* The live region has to be somewhere a screen reader can hear it. `toHaveText` reads
 * textContent, which a node inside display:none has all the same; the accessibility tree
 * is what a screen reader reads, and a node nobody renders is not in it. The region was
 * first put in the focus view's bar, which is display:none everywhere else. */
test('the live region is in the accessibility tree, not just in the page', async ({ page }) => {
  await H.openBins(page);
  await onMap(page);
  await page.keyboard.press('ArrowRight');
  const say = page.locator('#mapKeySay');
  await expect(say).toHaveText(/^Column 2, row 1: empty\./);

  const dead = await page.evaluate(() => {
    for (let n = document.getElementById('mapKeySay'); n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || n.hidden || n.getAttribute('aria-hidden') === 'true')
        return n.id || n.tagName;
    }
    return null;
  });
  expect(dead, 'something above the live region is not rendered').toBeNull();

  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#mapKeySay' });
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  expect(nodes[0].ignored, 'a screen reader skips this node').toBe(false);
  expect(nodes[0].role.value).toBe('status');
});

/* A live region says what changed, and the same words twice are no change. */
test('a second press at the edge of the drawer is said again', async ({ page }) => {
  await H.openBins(page);
  await onMap(page);
  await page.keyboard.press('ArrowLeft');
  const first = await page.textContent('#mapKeySay');
  expect(first).toMatch(/That is the edge of the drawer\.$/);
  await page.keyboard.press('ArrowLeft');
  const second = await page.textContent('#mapKeySay');
  expect(second, 'identical text would not be announced').not.toBe(first);
  expect(second.replace(/ /g, '')).toBe(first.replace(/ /g, ''));
  await page.keyboard.press('ArrowLeft');
  expect(await page.textContent('#mapKeySay')).not.toBe(second);
});

/* The map keeps focus after a press (it has to, to be the target of the keyboard), but a
 * press is not the keyboard arriving. Space and Enter are then the page's, as they always
 * were: before this was pinned, a mouse user who deleted a bin and pressed Space to scroll
 * got a new bin where the old one had been. */
test('after a click the keys are the page\'s: Space places nothing and is left to scroll', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [2, 2], [3, 3]);
  await H.clickCell(page, 2, 2);
  await page.keyboard.press('Delete');
  expect(await binsNow(page)).toEqual([]);

  await page.evaluate(() => {
    window.__k = [];
    document.addEventListener('keydown', (e) => window.__k.push([e.key, e.defaultPrevented]));
  });
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  expect(await binsNow(page), 'a stray key placed a bin').toEqual([]);
  expect(await page.evaluate(() => window.__k), 'a key the page should keep was taken')
    .toEqual([[' ', false], ['Enter', false], ['ArrowDown', false]]);

  // the keyboard arriving is what turns them into the cursor's
  await reachMap(page);
  await page.keyboard.press('Space');
  expect((await binsNow(page)).length).toBe(1);
});

/* Escape deselecting a bin you clicked is new for a pointer user: it is the same key that
 * puts a picked-up bin down. */
test('Escape after a click puts the clicked bin down', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [1, 1], [1, 1]);
  expect(await picked(page)).toBe(0);
  await page.keyboard.press('Escape');
  expect(await picked(page)).toBe(-1);
  expect(await binsNow(page)).toEqual([[1, 1, 1, 1]]);
});

/* Focus that comes after a key is the keyboard's, whatever the last pointer did. */
test('a button focused after a key is the keyboard\'s, one the pointer pressed is not', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [2, 2], [2, 2]);
  await page.click('#stepWhole');                    // the pointer, last
  await page.keyboard.press('Shift');                // then a key: what takes focus next is the keyboard's
  await page.focus('#dupBtn');
  await page.keyboard.press('ArrowRight');
  expect(await binsNow(page), 'the arrows belong to the button the keyboard is on').toEqual([[2, 2, 1, 1]]);

  await page.click('#stepWhole');                    // a pressed button passes the arrows on
  await page.keyboard.press('ArrowRight');
  expect(await binsNow(page)).toEqual([[3, 2, 1, 1]]);
});

/* ---- the menu's items say what they did ------------------------------------------- */

async function menuItemKey(page, label) {
  await page.locator('#ctxmenu button', { hasText: label }).focus();
  await page.keyboard.press('Enter');
}

test('an item chosen from the menu says what it did, and not that the bin is picked up', async ({ page }) => {
  const errors = await H.openBins(page);
  await onMap(page);
  await page.keyboard.press('Enter');                // a 1 by 1, picked up
  /* Every write, as it happens. A MutationObserver reports once a task and so sees only the
     last: the "picked up" this guards against was written first and replaced at once. */
  await page.evaluate(() => {
    window.__say = [];
    const el = document.getElementById('mapKeySay');
    const d = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
    Object.defineProperty(el, 'textContent', {
      configurable: true,
      get() { return d.get.call(this); },
      set(v) { window.__say.push(v); d.set.call(this, v); },
    });
  });

  await page.keyboard.press('Shift+F10');
  await menuItemKey(page, 'Mark as printed');
  await expect(page.locator('#ctxmenu')).toBeHidden();
  await page.keyboard.press('Shift+F10');
  await menuItemKey(page, 'Mark as not printed');
  await page.keyboard.press('Shift+F10');
  await menuItemKey(page, 'Delete');
  await expect(page.locator('#ctxmenu')).toBeHidden();

  expect(await binsNow(page)).toEqual([]);
  expect(await page.evaluate(() => window.__say), 'nothing is said about a bin before it is deleted')
    .toEqual(['Marked as printed.', 'Marked as not printed.', 'Deleted the bin.']);
  expect(await activeId(page), 'and the keyboard is back on the map').toBe('fillmap');
  expect(errors).toEqual([]);
});

/* The identity check in menuItem is the second lock on the menu: the first closes it when
 * the layout changes, and this keeps an item from acting on a bin that is no longer there.
 * Nothing the page does reaches it, so the test takes the bin out from under an open menu. */
test('a menu left open over a bin that has gone does nothing when an item is pressed', async ({ page }) => {
  const errors = await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);
  await H.dragCells(page, [3, 0], [3, 0]);
  const p = await H.cellPoint(page, 0, 0);
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await expect(page.locator('#ctxmenu')).toBeVisible();

  await page.evaluate(() => { layers[cur].bins.reverse(); });   // index 0 is now the other bin
  await page.locator('#ctxmenu button', { hasText: 'Delete' }).click();
  await expect(page.locator('#ctxmenu')).toBeHidden();
  expect(await binsNow(page), 'the item acted on a bin the menu was not opened for').toHaveLength(2);
  expect(errors).toEqual([]);
});

/* On Windows the browser can raise its own menu as the menu key is let go, by which time
 * focus is in ours. Headless Linux fires no such event, so it is sent. */
test('a native context menu is not raised over ours just after the menu key', async ({ page }) => {
  await H.openBins(page);
  await onMap(page);
  await page.keyboard.press('Enter');
  const raised = () => page.evaluate(() => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.querySelector('#ctxmenu button').dispatchEvent(e);
    return e.defaultPrevented;
  });
  await page.keyboard.press('Shift+F10');
  await expect(page.locator('#ctxmenu')).toBeVisible();
  expect(await raised(), 'the browser menu would sit over the page menu').toBe(true);
  await page.waitForTimeout(900);
  expect(await raised(), 'a right-click long after is nobody\'s to swallow').toBe(false);
});

/* ---- the prompt, where the map is short --------------------------------------------- */

/* The cells whose centres lie under the prompt's words, from where the map is on screen. */
async function cellsUnderPrompt(page) {
  await H.cellPoint(page, 0, 0);                     // scrolls the map into view
  return page.evaluate(({ CELL }) => {
    const svg = document.getElementById('fillmap');
    const r = document.getElementById('mapPromptSize').getBoundingClientRect();
    const vb = svg.getAttribute('viewBox').split(' ').map(Number);
    const nx = vb[2] / CELL, ny = vb[3] / CELL, out = [];
    for (let gx = 0; gx < nx; gx++) for (let gy = 0; gy < ny; gy++) {
      const p = svg.createSVGPoint();
      p.x = (gx + 0.5) * CELL; p.y = (ny - 1 - gy + 0.5) * CELL;
      const q = p.matrixTransform(svg.getScreenCTM());
      if (q.x > r.left && q.x < r.right && q.y > r.top && q.y < r.bottom) out.push([gx, gy]);
    }
    return out;
  }, { CELL: H.CELL });
}

for (const vp of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
  test.describe(`at ${vp.width} x ${vp.height}`, () => {
    test.use({ viewport: vp });

    test('the words are over a row of cells, and a drag from under them still places a bin', async ({ page }) => {
      await H.openBins(page);
      const under = await cellsUnderPrompt(page);
      expect(under.length, 'the words should be over some cells at this size').toBeGreaterThan(0);
      const [gx, gy] = under[0];
      const p = await H.cellPoint(page, gx, gy);
      expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y).closest('#fillmap'), p),
        'a press there lands on the map, not on the words').toBe(true);

      await H.dragCells(page, [gx, gy], [gx + 1, gy]);
      expect(await binsNow(page)).toEqual([[gx, gy, 2, 1]]);
      await expect(page.locator('#s-drawer')).toHaveClass(/closed/);
    });

    test('a plain tap on the words opens the drawer panel and places nothing', async ({ page }) => {
      await H.openBins(page);
      const [gx, gy] = (await cellsUnderPrompt(page))[0];
      const p = await H.cellPoint(page, gx, gy);
      await page.mouse.click(p.x, p.y);
      await expect(page.locator('#s-drawer')).not.toHaveClass(/closed/);
      expect(await activeId(page)).toBe('drawerW');
      expect(await binsNow(page)).toEqual([]);

      // a tap on any cell outside the words places a bin as it always did
      await H.clickCell(page, 0, 0);
      expect(await binsNow(page)).toEqual([[0, 0, 1, 1]]);
    });
  });
}

test('a map too small for the words does not carry them', async ({ page }) => {
  await H.openBins(page);
  await page.goto('about:blank');
  await page.goto(H.BINS_URL + '#w=50&d=50');
  await page.waitForFunction(() => typeof THREE !== 'undefined');
  await settle(page);
  expect(await page.evaluate(() => { const g = grid(); return [g.nx, g.ny]; })).toEqual([1, 1]);
  await expect(page.locator('#mapPrompt')).toBeHidden();
});

/* ---- what the second review found ------------------------------------------------- */

/* A tap on a touch screen is read at the release, and the click the browser sends after it
 * goes to whatever is then under the finger. The panel used to be opened at the release, so
 * the page had moved by the time the click arrived and it landed on a control in the panel:
 * at 412 x 915 one tap switched the drawer to inches. */
for (const vp of [{ width: 390, height: 844 }, { width: 412, height: 915 }, { width: 360, height: 640 }]) {
  test.describe(`a touch screen at ${vp.width} x ${vp.height}`, () => {
    test.use({ viewport: vp, hasTouch: true, isMobile: true });

    test('a tap on the words opens the drawer panel on the width, and presses nothing in it', async ({ page }) => {
      for (const f of [0.1, 0.5, 0.9]) {
        const errors = await H.openBins(page);
        await H.cellPoint(page, 0, 0);                  // scrolls the map into view
        const box = await page.locator('#mapPromptSize').boundingBox();
        await page.touchscreen.tap(box.x + box.width * f, box.y + box.height / 2);
        await expect(page.locator('#s-drawer'), `a tap ${f} of the way across`).not.toHaveClass(/closed/);
        await expect.poll(() => activeId(page), { message: `the caret, ${f} of the way across` }).toBe('drawerW');
        expect(await page.evaluate(() => [state.drawerW, state.drawerD, $('drawerW').value]),
          'a control in the panel took the tap').toEqual([306, 380, '306']);
        expect(await binsNow(page)).toEqual([]);
        expect(errors).toEqual([]);
      }
    });
  });
}

/* Blurring the map because the window went away, and focusing it as the window came back, is
 * not the keyboard arriving: Delete then Space, with another page visited between, put a bin
 * where the deleted one had been. Real activation needs the browser's focus emulation off. */
test('coming back to the window does not hand the keys to the cursor', async ({ page, context }) => {
  await H.openBins(page);
  await H.dragCells(page, [2, 2], [3, 3]);
  await H.clickCell(page, 2, 2);
  await page.keyboard.press('Delete');
  expect(await binsNow(page)).toEqual([]);

  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  const away = async () => {
    const other = await context.newPage();
    await other.goto('about:blank');
    await other.bringToFront();
    await other.waitForTimeout(300);
    await page.bringToFront();
    await page.waitForTimeout(300);
    await other.close();
  };
  await away();
  expect(await page.evaluate(() => document.hasFocus() && document.activeElement.id)).toBe('fillmap');
  expect(await page.evaluate(() => kbMap), 'no key was pressed while away').toBe(false);
  await page.keyboard.press('Space');
  expect(await binsNow(page), 'a stray Space placed a bin').toEqual([]);

  // and a map the keyboard had keeps it across the same trip, saying nothing new
  await reachMap(page);
  await page.keyboard.press('ArrowRight');
  const said = await page.textContent('#mapKeySay');
  await away();
  expect(await page.evaluate(() => kbMap)).toBe(true);
  expect(await page.textContent('#mapKeySay'), 'coming back is not news').toBe(said);
  await page.keyboard.press('ArrowRight');
  expect((await cursor(page))[0]).toBeGreaterThan(0);
});

/* The ring and the amber cursor are the keyboard's. After a click the keys are not the
 * cursor's, so a cursor drawn there would answer to nothing. */
test('the map shows its ring and cursor to the keyboard, not after a click', async ({ page }) => {
  await H.openBins(page);
  const look = () => page.evaluate(() => ({
    cursor: getComputedStyle(document.querySelector('#fillmap .kcursor')).display,
    ring: getComputedStyle(document.getElementById('fillmap')).outlineStyle,
  }));
  await H.dragCells(page, [2, 2], [2, 2]);
  await H.clickCell(page, 2, 2);
  await page.keyboard.press('Delete');
  expect(await activeId(page)).toBe('fillmap');
  expect(await look(), 'a pointer gets neither').toEqual({ cursor: 'none', ring: 'none' });

  await reachMap(page);
  const kb = await look();
  expect(kb.cursor).toBe('block');
  expect(kb.ring).not.toBe('none');
});

test('Duplicate from the menu says so only when there was room for a copy', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [0, 0], [0, 0]);
  await reachMap(page);
  await page.keyboard.press('Shift+F10');
  await menuItemKey(page, 'Duplicate');
  expect(await binsNow(page)).toHaveLength(2);
  await expect(page.locator('#mapKeySay')).toHaveText('Duplicated, and the copy is picked up.');

  // a bin that fills the drawer has nowhere to be copied to
  await page.click('#clearAll');
  const [nx, ny] = await page.evaluate(() => { const g = grid(); return [g.nx, g.ny]; });
  await H.dragCells(page, [0, 0], [nx - 1, ny - 1]);
  await reachMap(page);
  await page.keyboard.press('Shift+F10');
  await menuItemKey(page, 'Duplicate');
  expect(await binsNow(page), 'nothing was copied').toHaveLength(1);
  await expect(page.locator('#mapKeySay')).toHaveText('There is no room for a copy.');
});

/* A press that does not move focus (a touch scroll over the page) says nothing about who
 * gave the focus it leaves. */
test('a press elsewhere leaves a button the keyboard reached the keyboard\'s', async ({ page }) => {
  await H.openBins(page);
  await H.dragCells(page, [2, 2], [2, 2]);
  await page.keyboard.press('Shift');
  await page.focus('#dupBtn');
  await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })));
  await page.keyboard.press('ArrowRight');
  expect(await binsNow(page), 'the arrows are still the button\'s').toEqual([[2, 2, 1, 1]]);
});

test('the prompt fits a drawer of five columns, and not one of three', async ({ page }) => {
  await H.openBins(page);
  for (const [w, d, shown] of [[215, 300, true], [130, 130, false]]) {
    await page.goto('about:blank');
    await page.goto(H.BINS_URL + `#w=${w}&d=${d}`);
    await page.waitForFunction(() => typeof THREE !== 'undefined');
    await settle(page);
    const [nx] = await page.evaluate(() => { const g = grid(); return [g.nx]; });
    await expect(page.locator('#mapPrompt'), `${nx} columns`).toBeVisible({ visible: shown });
  }
});
