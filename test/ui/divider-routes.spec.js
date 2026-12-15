/* A bin keeps no more dividers than fit across it, on every route that makes it smaller.
 *
 * The fields and the link hold a bin's counts to mostDividers, and a grip let go, a
 * Shift+arrow and a bin drawn on the map each end in a pass (readControls) that holds them
 * too. What was left over were the routes that skip that pass or file an undo step before
 * it: a grip resize ended by pointercancel or lostpointercapture (let go in another window
 * after an alt-tab, or a touch the browser took over) never ran it, so the bin was built,
 * exported and saved over its limit and the link opened with fewer; and for a grip let go,
 * a Shift+arrow and a drawn bin the pass filed an undo step whose picture was the bin over
 * its limit, so the first Undo gave back a state no field could hold.
 *
 * Every layout here has a wall of 5 or 5.9 mm, where the limit is small enough to reach. The
 * numbers are worked by hand from the rule (one wall thick per divider, across the inside of
 * the bin): at 5 mm a bin 0.5 wide takes 1, one cell 5, two cells 13, three 22; at 5.9 mm a
 * half cell takes none.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

/* One bin as the link carries it: x, y, size, height, wall, floor, the two counts, then the
   defaults up to the label shelf. */
const BIN = (x, y, u, v, wall, dx, dy, label = 0) =>
  [x, y, u, v, 3, wall, 1.2, dx, dy, 0, 1, 1, 1, 1, 0, label, 0, 0, 0, 0, 0].join('-');

/* The page at a link of its own, through about:blank: a hash alone does not reload it. The
   blank page's favicon line is the hop's, and is let go. */
async function open(page, hash) {
  if (!page.__errors) {
    page.__errors = [];
    page.on('pageerror', (e) => page.__errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !H.blankFavicon(m)) page.__errors.push(m.text()); });
  }
  await page.goto('about:blank');
  await page.goto(H.BINS_URL + (hash ? '#' + hash : ''));
  await page.waitForFunction(() => typeof B === 'function' && !!document.getElementById('fillmap'));
  await page.waitForTimeout(300);
}
test.beforeEach(async ({ page }) => { await H.forgetSaved(page); });
test.afterEach(async ({ page }) => {
  expect(page.__errors, 'the page threw while being driven').toEqual([]);
});

/* The centre of half slot (sx, sy) in viewport pixels, two slots to a cell each way. */
async function slotPoint(page, sx, sy) {
  await H.mapInView(page);
  return page.evaluate(({ sx, sy, CELL }) => {
    const svg = document.getElementById('fillmap');
    const ny = svg.getAttribute('viewBox').split(' ').map(Number)[3] / CELL;
    const p = svg.createSVGPoint();
    p.x = (sx + 0.5) * CELL / 2;
    p.y = (2 * ny - 1 - sy + 0.5) * CELL / 2;
    const q = p.matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }, { sx, sy, CELL: H.CELL });
}
/* The centre of the selected bin's grip, read once its box holds still between two looks. */
async function gripPoint(page, handle) {
  const box = () => page.locator(`#fillmap .grip[data-handle="${handle}"]`).boundingBox();
  let last = null;
  await expect.poll(async () => {
    const b = await box(), still = !!(b && last && Math.abs(b.x - last.x) < 0.5 && Math.abs(b.y - last.y) < 0.5);
    last = b;
    return still;
  }, { message: `the ${handle} grip stops moving`, intervals: [50, 100, 100, 200] }).toBe(true);
  return { x: last.x + last.width / 2, y: last.y + last.height / 2 };
}
/* How a press that never gets its release ends: the two events the map listens for. */
const endBy = (page, how) => how === 'up' ? page.mouse.up()
  : page.evaluate((how) => document.getElementById('fillmap')
      .dispatchEvent(new PointerEvent(how, { bubbles: true })), how).then(() => page.mouse.up());

const look = (page) => page.evaluate(() => B().map((b) => `${b.u}x${b.v}:${b.divX}/${b.divY}`));
const over = (page) => page.evaluate(() => B().filter((b) =>
  b.divX > mostDividers(b.u, b.wall) || b.divY > mostDividers(b.v, b.wall)).length);
const undoSteps = (page) => page.evaluate(() => undoStack.length);
const bl = (page) => page.evaluate(() => /[#&]bl=([^&]*)/.exec(shareLink())[1]);

/* The grip at the right-back corner of the one bin, pressed, taken to the half slot (sx, sy)
   and ended as `how` says. Leaves the map as the page has it at once after. */
async function pullGrip(page, [sx, sy], how) {
  const g = await gripPoint(page, 'rb'), to = await slotPoint(page, sx, sy);
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await endBy(page, how);
  await page.waitForTimeout(300);
}

for (const how of ['up', 'pointercancel', 'lostpointercapture']) {
  test(`a grip pulled in to one cell and ended by ${how} holds the dividers to that cell`, async ({ page }) => {
    await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
    expect(await look(page)).toEqual(['2x2:13/13']);
    await H.clickCell(page, 0, 0);
    await pullGrip(page, [1, 1], how);                  // the slot of cell (0, 0)'s far corner: 1 x 1
    expect(await look(page), 'the bin kept the 2 x 2\'s 13 each way').toEqual(['1x1:5/5']);
    expect(await over(page)).toBe(0);
    // the resize is one step whichever way it ended, and Undo gives back the 2 x 2
    expect(await undoSteps(page)).toBe(1);
    // so the link says what the bin is, and opens to the same bin
    const link = await bl(page);
    await open(page, 'bl=' + link);
    expect(await look(page)).toEqual(['1x1:5/5']);
  });
}

test('after a grip ended by pointercancel, one Undo gives back the bin as it was', async ({ page }) => {
  await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
  await H.clickCell(page, 0, 0);
  await pullGrip(page, [1, 1], 'pointercancel');
  expect(await undoSteps(page), 'the resize is one step').toBe(1);
  await page.locator('#undoBtn').click();
  await page.waitForTimeout(300);
  expect(await look(page), 'the bin before the resize, not a 1 x 1 with 13 each way').toEqual(['2x2:13/13']);
  expect(await undoSteps(page)).toBe(0);
});

for (const how of ['up', 'pointercancel', 'lostpointercapture']) {
  test(`a grip pulled in to half a cell and ended by ${how} holds the dividers to that`, async ({ page }) => {
    await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
    await page.locator('#stepHalf').click();
    await H.clickCell(page, 0, 0);
    await pullGrip(page, [0, 0], how);
    expect(await look(page)).toEqual(['0.5x0.5:1/1']);
    const link = await bl(page);
    await open(page, 'bl=' + link);
    expect(await look(page)).toEqual(['0.5x0.5:1/1']);
  });
}

test('the dividers are held while the grip is down, and come back if it is pulled out again', async ({ page }) => {
  await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
  await H.clickCell(page, 0, 0);
  const g = await gripPoint(page, 'rb'), in1 = await slotPoint(page, 1, 1), out2 = await slotPoint(page, 3, 3);
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(in1.x, in1.y, { steps: 8 });
  expect(await look(page), 'at 1 x 1 mid-drag, which a save or a hand-over made now would carry')
    .toEqual(['1x1:5/5']);
  await page.mouse.move(out2.x, out2.y, { steps: 8 });
  expect(await look(page), 'pulled back out to 2 x 2 in the same drag').toEqual(['2x2:13/13']);
  await page.mouse.move(in1.x, in1.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await look(page), 'let go at 1 x 1').toEqual(['1x1:5/5']);
});

test('after a grip let go, one Undo gives back the bin as it was', async ({ page }) => {
  await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
  await H.clickCell(page, 0, 0);
  await pullGrip(page, [1, 1], 'up');
  expect(await look(page)).toEqual(['1x1:5/5']);
  expect(await undoSteps(page), 'the resize is one step').toBe(1);
  await page.locator('#undoBtn').click();
  await page.waitForTimeout(300);
  expect(await look(page), 'the bin before the resize, not a 1 x 1 with 13 each way').toEqual(['2x2:13/13']);
  expect(await undoSteps(page)).toBe(0);
});

test('after Shift+arrow resizes, one Undo gives back the bin as it was', async ({ page }) => {
  await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
  await H.clickCell(page, 0, 0);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.waitForTimeout(300);
  expect(await look(page), 'one cell narrower: 5 across it, the 13 along stay').toEqual(['1x2:5/13']);
  expect(await undoSteps(page), 'the key is one step').toBe(1);
  await page.locator('#undoBtn').click();
  await page.waitForTimeout(300);
  expect(await look(page)).toEqual(['2x2:13/13']);
  expect(await undoSteps(page)).toBe(0);
});

test('after Shift+arrows shrink then grow a bin, it keeps what it was held to', async ({ page }) => {
  await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
  await H.clickCell(page, 0, 0);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowRight');
  await page.waitForTimeout(300);
  expect(await look(page), 'a count held to fit is not raised again by a larger bin').toEqual(['2x2:5/13']);
});

test('a bin drawn on the map is one undo step, and Undo takes it away', async ({ page }) => {
  await open(page, '');
  // nothing selected, so these are the settings of the next bin drawn: 3 x 3, 5 mm walls, 22 each way
  for (const [id, v] of [['u', 3], ['v', 3], ['wall', 5], ['divX', 22], ['divY', 22]]) await H.setField(page, id, v);
  await H.dragCells(page, [0, 0], [1, 0]);               // drawn 2 x 1, whatever the settings say
  expect(await look(page), '2 wide takes 13 across, 1 deep takes 5 along').toEqual(['2x1:13/5']);
  expect(await undoSteps(page), 'drawing it is one step').toBe(1);
  await page.locator('#undoBtn').click();
  await page.waitForTimeout(300);
  expect(await look(page), 'the first Undo takes the bin away').toEqual([]);
});

test('a bin drawn by a click holds the settings\' counts to a cell, and Undo takes it away', async ({ page }) => {
  await open(page, '');
  for (const [id, v] of [['u', 3], ['v', 3], ['wall', 5], ['divX', 22], ['divY', 22]]) await H.setField(page, id, v);
  const p = await H.cellPoint(page, 0, 0);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await look(page)).toEqual(['1x1:5/5']);
  expect(await undoSteps(page)).toBe(1);
  await page.locator('#undoBtn').click();
  await page.waitForTimeout(300);
  expect(await look(page)).toEqual([]);
});

/* Counts that already fit are not touched on any of these routes, so a plain design's link
   stays as it was. A 2 x 2 with 1.2 mm walls takes 31 across a cell. */
for (const how of ['up', 'pointercancel']) {
  test(`counts that fit stay as they were on a grip ended by ${how}`, async ({ page }) => {
    await open(page, 'bl=' + BIN(0, 0, 2, 2, 1.2, 3, 2));
    await H.clickCell(page, 0, 0);
    await pullGrip(page, [1, 1], how);
    expect(await look(page)).toEqual(['1x1:3/2']);
    expect(await undoSteps(page)).toBe(1);
  });
}
test('counts that fit stay as they were after Shift+arrow, and Undo gives the 2 x 2 back', async ({ page }) => {
  await open(page, 'bl=' + BIN(0, 0, 2, 2, 1.2, 3, 2));
  await H.clickCell(page, 0, 0);
  await page.keyboard.press('Shift+ArrowLeft');
  await page.waitForTimeout(300);
  expect(await look(page)).toEqual(['1x2:3/2']);
  await page.locator('#undoBtn').click();
  await page.waitForTimeout(300);
  expect(await look(page)).toEqual(['2x2:3/2']);
});

/* What the page exports: PR #120's bin, a 5.9 mm wall on a half cell, where no divider fits
   and two of them share edges with the wall. Counted in the mesh the page builds for the
   bin, as the file would be written. */
const badEdges = (page) => page.evaluate(() => B().map((b) => {
  const edges = new Map(), key = (v) => v.map((x) => Math.round(x * 1000) / 1000).join(',');
  for (const p of geomFor(b).polys) {
    const v = p.verts;
    for (let i = 1; i + 1 < v.length; i++) {
      const t = [v[0], v[i], v[i + 1]];
      for (let j = 0; j < 3; j++) {
        const a = key(t[j]), c = key(t[(j + 1) % 3]), k = a < c ? a + '|' + c : c + '|' + a;
        edges.set(k, (edges.get(k) || 0) + 1);
      }
    }
  }
  let n = 0;
  for (const c of edges.values()) if (c !== 2) n++;
  return n;
}));
for (const how of ['pointercancel', 'up then Undo']) {
  test(`a 5.9 mm wall bin pulled to half a cell (${how}) builds a closed mesh`, async ({ page }) => {
    await open(page, 'bl=' + BIN(0, 0, 2, 2, 5.9, 2, 2));
    await page.locator('#stepHalf').click();
    await H.clickCell(page, 0, 0);
    if (how === 'pointercancel') {
      await pullGrip(page, [0, 0], 'pointercancel');
    } else {
      await pullGrip(page, [0, 0], 'up');
      await page.locator('#undoBtn').click();
      await page.waitForTimeout(300);
    }
    expect(await over(page), 'no bin over its limit').toBe(0);
    expect(await badEdges(page), 'every edge of the exported mesh is shared by two faces').toEqual([0]);
  });
}

/* The pass a release runs also puts the label shelf back inside a bin made shallower, so the
   link says what the bin is built with; a press the page lost did not. */
for (const how of ['pointercancel', 'lostpointercapture']) {
  test(`a grip ended by ${how} also holds the label shelf, as a release does`, async ({ page }) => {
    await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13, 60));
    await page.locator('#stepHalf').click();
    await H.clickCell(page, 0, 0);
    await pullGrip(page, [0, 0], how);
    expect(await page.evaluate(() => B().map((b) => b.label)), 'a 0.5 deep bin takes a shelf of 21')
      .toEqual([21]);
    const link = await bl(page);
    await open(page, 'bl=' + link);
    expect(await page.evaluate(() => B().map((b) => b.label))).toEqual([21]);
  });
}

/* Merge gives the merged bin the primary's settings and the box of the cells the bins cover.
   That box is narrower than the primary's own where the primary was carved down to fewer
   columns or rows than its box. Across: two 3 x 1 bins at 5 mm asking for 22 across, each
   carved to its first cell, one above the other, merge into a 1 x 2, where 5 fit across.
   Along: two 1 x 3 bins asking for 22 along, side by side, merge into a 2 x 1. */
for (const [way, links, carve, second, merged, back] of [
  ['across', BIN(0, 0, 3, 1, 5, 22, 5) + '_' + BIN(0, 1, 3, 1, 5, 22, 5),
    [[0, 0, [[1, 0], [2, 0]]], [0, 1, [[1, 1], [2, 1]]]], [0, 1], '1x2:5/5', ['3x1:22/5', '3x1:22/5']],
  ['along', BIN(0, 0, 1, 3, 5, 5, 22) + '_' + BIN(1, 0, 1, 3, 5, 5, 22),
    [[0, 0, [[0, 1], [0, 2]]], [1, 0, [[1, 1], [1, 2]]]], [1, 0], '2x1:5/5', ['1x3:5/22', '1x3:5/22']],
]) {
  test(`a merge narrower than its primary's box holds the counts ${way}, in one undo step`, async ({ page }) => {
    await open(page, 'bl=' + links);
    for (const [x, y, cells] of carve) {
      await H.clickCell(page, x, y);
      for (const [cx, cy] of cells) await H.clickCell(page, cx, cy, ['Alt']);
    }
    await H.clickCell(page, 0, 0);
    await H.clickCell(page, second[0], second[1], ['Control']);
    const before = await undoSteps(page);
    await page.locator('#mergeBins').click();
    await page.waitForTimeout(300);
    expect(await look(page)).toEqual([merged]);
    expect(await undoSteps(page) - before, 'the merge is one step').toBe(1);
    await page.locator('#undoBtn').click();
    await page.waitForTimeout(300);
    expect(await look(page), 'the two bins back, not a bin asking for more than fits').toEqual(back);
    expect(await over(page)).toBe(0);
  });
}

/* Every grip case above pulls in both ways at once, so a slip that swapped the two (nu for nv)
   held each count to the other's size and went unseen. One cell narrower and as deep: */
test('a grip pulled in across only holds the count across, and leaves the one along', async ({ page }) => {
  await open(page, 'bl=' + BIN(0, 0, 2, 2, 5, 13, 13));
  await H.clickCell(page, 0, 0);
  await pullGrip(page, [1, 3], 'pointercancel');
  expect(await look(page)).toEqual(['1x2:5/13']);
  expect(await undoSteps(page)).toBe(1);
});
