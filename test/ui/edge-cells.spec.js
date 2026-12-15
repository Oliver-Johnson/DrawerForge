/* Edge cells (#16, step 3): the leftover past the whole cells filled with cells of its
 * own width, and bins made to match.
 *
 * 333 × 199 is seven cells across with 39 mm over and four deep with 31 mm over, so the
 * plate takes a 39 mm edge column on the right and a 31 mm edge row at the back, and
 * nothing is left for a margin. On the Bins page those are a column at x = 7 and a row at
 * y = 4, drawn at their width, and a bin on them is built to it.
 *
 * The plate's choice travels as the plate's own `mm` key, the way half cells do, so the
 * hand-over is tested by the page's own link, over HTTP as the site is served
 * (H.serveRoot), as bins-plate-grid.spec.js does.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

let site;
test.beforeAll(async () => { site = await H.serveRoot(); });
test.afterAll(() => site.close());

const platesReady = (page) => page.waitForFunction(
  () => /ready/.test(document.getElementById('pieceTail')?.textContent || ''),
  null, { timeout: 30000 });
const binsReady = async (page) => {
  await page.waitForFunction(() => typeof hashReady !== 'undefined' && hashReady &&
    !!document.getElementById('fillmap'));
  await page.waitForTimeout(300);
};
function watch(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !H.blankFavicon(m)) errors.push(m.text()); });
  return errors;
}
// one bin, as packBin writes it, with everything after the size left at the defaults
const bin = (x, y, u, v, h = 3) =>
  [x, y, u, v, h, 1.2, 1.2, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 15].join('-');
const EDGE = 'w=333&d=199&mm=edge&ax=center&ay=center';
async function openBinsAt(page, hash) {
  await page.goto('about:blank');
  await page.goto(site.base + 'bins/#' + hash);
  await binsReady(page);
}
/* The centre of cell (x, y) on the map, in the viewport: through the page's own mapX and
   mapY, which draw an edge cell at its width, and the SVG's screen matrix. */
async function cellAt(page, x, y) {
  await H.mapInView(page);
  return page.evaluate(({ x, y }) => {
    const g = grid(), svg = $('fillmap'), p = svg.createSVGPoint();
    p.x = (mapX(g, x) + mapX(g, x + 1)) / 2;
    p.y = mapY(g, g.ny) - (mapY(g, y) + mapY(g, y + 1)) / 2;
    const q = p.matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }, { x, y });
}
async function drag(page, from, to) {
  const a = await cellAt(page, ...from), b = await cellAt(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(250);
}
const binsNow = (page) => page.evaluate(() => B().map((b) => [b.x, b.y, b.u, b.v]));

test('baseplates: edge cells are laid, drawn and described, and say what they take', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await page.goto(site.base + '#w=333&d=199&v=2');
  await platesReady(page);
  const plain = await page.evaluate(() => shareLink());
  expect(plain, 'fixture: a plain design names no edge cells').not.toMatch(/mm=edge/);

  await H.rebuilt(page, () => page.selectOption('#marginMode', 'edge'));
  const s = await page.evaluate(() => ({
    mode: state.marginMode, edges: [layout.eX, layout.eY], halves: [layout.hX, layout.hY],
    summary: $('gridSummary').textContent, tail: $('mapTail').textContent,
    hint: getComputedStyle($('edgeHint')).display, half: getComputedStyle($('halfHint')).display,
    align: getComputedStyle($('alignRow')).display,
    // each edge cell's box on the map, against a whole cell's width there
    boxes: [...document.querySelectorAll('#cutmap rect.halfcell')].map((r) =>
      [+r.getAttribute('width'), +r.getAttribute('height')]),
    cell: (() => {
      const xs = [...document.querySelectorAll('#cutmap line.gridline')]
        .filter((l) => l.getAttribute('x1') === l.getAttribute('x2'))
        .map((l) => +l.getAttribute('x1')).sort((a, b) => a - b);
      return xs[1] - xs[0];
    })(),
    readme: readmeText(), link: shareLink(),
  }));
  expect(s.mode, 'readControls folded edge into auto').toBe('edge');
  expect(s.edges).toEqual([39, 31]);
  expect(s.halves, 'one or the other: no half cells with edge cells').toEqual([0, 0]);
  expect(s.hint).not.toBe('none');
  expect(s.half).toBe('none');
  expect(s.align, 'the alignment places what is left, so it stays').not.toBe('none');
  expect(s.summary).toContain('cells (294 × 168 mm), plus a 39 mm edge column on the right ' +
    'and a 31 mm edge row at the back · margins L 0.0 / R 0.0 / F 0.0 / B 0.0 mm');
  expect(s.tail).toMatch(/^7\+ × 4\+ cells · /);
  // 4 down the column, 7 along the row and the corner, each at its own width
  const near = (a, b) => Math.abs(a - b) < 0.01;
  expect(s.boxes).toHaveLength(12);
  expect(s.boxes.filter(([w, h]) => near(w, s.cell * 39 / 42) && near(h, s.cell))).toHaveLength(4);
  expect(s.boxes.filter(([w, h]) => near(w, s.cell) && near(h, s.cell * 31 / 42))).toHaveLength(7);
  expect(s.boxes.filter(([w, h]) => near(w, s.cell * 39 / 42) && near(h, s.cell * 31 / 42))).toHaveLength(1);
  await expect(page.locator('#warnings .w').filter({ hasText:
    'Edge cells take edge bins only, made on the Bins page for this drawer: a 39 mm edge column ' +
    'on the right and a 31 mm edge row at the back. They have no magnet or screw holes.' })).toHaveCount(1);
  expect(s.readme).toContain('Edge cells: a 39 mm edge column on the right and a 31 mm edge row ' +
    'at the back, for edge bins made for this drawer on the Bins page; no magnet or screw holes in them');
  // the link carries the mode and nothing else new: the plain link with mm changed
  expect(s.link).toBe(plain.replace(/([#&])mm=auto(&|$)/, '$1mm=edge$2'));

  // reloaded from its link, it is the same plate
  await page.goto('about:blank');
  await page.goto(s.link);
  await platesReady(page);
  expect(await page.evaluate(() => [$('marginMode').value, layout.eX, layout.eY])).toEqual(['edge', 39, 31]);

  // and back to a solid margin, the link is the plain one, byte for byte
  await H.rebuilt(page, () => page.selectOption('#marginMode', 'auto'));
  expect(await page.evaluate(() => shareLink())).toBe(plain);
  expect(errors).toEqual([]);
});

test('baseplates: with no room for an edge cell, Checks says why in the drawer\'s figures', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await page.goto(site.base + '#w=306&d=380&v=2');
  await platesReady(page);
  await H.rebuilt(page, () => page.selectOption('#marginMode', 'edge'));
  expect(await page.evaluate(() => [layout.eX, layout.eY])).toEqual([0, 0]);
  await expect(page.locator('#warnings .w').filter({ hasText:
    'No room for edge cells: 12 mm is left across and 2 mm deep, and an edge cell needs 21 mm.' }))
    .toHaveCount(1);
  expect(await page.evaluate(() => document.querySelectorAll('#cutmap rect.halfcell').length)).toBe(0);
  expect(errors).toEqual([]);
});

test('the hand-over: the Bins map has the edge column and row, at their width', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await page.goto(site.base + '#w=333&d=199&v=2');
  await platesReady(page);
  await H.rebuilt(page, () => page.selectOption('#marginMode', 'edge'));
  await page.click('#toBins');
  await page.waitForURL(/\/bins\/#/);
  await binsReady(page);

  const g = await page.evaluate(() => {
    const g = grid(), svg = $('fillmap');
    const cells = [...svg.querySelectorAll('rect.cell')];
    return { nx: g.nx, ny: g.ny, wx: g.wx, wy: g.wy, ex: g.ex, ey: g.ey,
      vb: svg.getAttribute('viewBox').split(' ').map(Number),
      edge: cells.filter((c) => c.classList.contains('edgecell')).length,
      summary: $('gridSummary').textContent, fields: [$('gridX').value, $('gridY').value] };
  });
  expect([g.nx, g.ny, g.wx, g.wy, g.ex, g.ey]).toEqual([8, 5, 7, 4, 39, 31]);
  // seven whole columns and one 39/42 of one; four whole rows and one 31/42 of one
  expect(g.vb[2]).toBeCloseTo(7 * H.CELL + 39 / 42 * H.CELL, 6);
  expect(g.vb[3]).toBeCloseTo(4 * H.CELL + 31 / 42 * H.CELL, 6);
  expect(g.edge, 'the edge column, the edge row and the corner, marked').toBe(4 + 7 + 1);
  expect(g.summary).toMatch(/^Grid: 7 × 4 cells, plus a 39 mm edge column and a 31 mm edge row · /);
  expect(g.fields, 'the cell fields count whole cells').toEqual(['7', '4']);

  // a bin drawn across the last whole column and the edge column is built to their width
  await drag(page, [6, 0], [7, 0]);
  expect(await binsNow(page)).toEqual([[6, 0, 2, 1]]);
  const one = await page.evaluate(() => ({ hint: $('binSizeHint').textContent,
    name: types().map((t) => fileName(t)), cfg: (({ u, edgeX }) => [u, edgeX])(binCfg(B()[0])) }));
  expect(one.hint).toMatch(/^80\.5 × 41\.5 × 21\.0 mm/);
  expect(one.name).toEqual(['bin-1+39mmx1x3-qty1']);
  expect(one.cfg).toEqual([1 + 39 / 42, 39]);
  await expect(page.locator('#warnings .w').filter({ hasText:
    'One bin stands on the baseplate\'s edge cells, the 39 mm column on the right and the 31 mm ' +
    'row at the back, and is built to their width on narrower feet. Edge bins are made for this ' +
    'drawer: they fit no other baseplate, and have no magnet or screw holes.' })).toHaveCount(1);

  // the README says what the grid is, and which letters on its map are the edge cells
  const readme = (await page.evaluate(() => layoutReadme())).split('\n');
  expect(readme.find((l) => l.startsWith('Drawer:'))).toBe('Drawer: 333 x 199 mm | Grid: 7 x 4 cells @ 42 mm, ' +
    'plus a 39 mm edge column on the right and a 31 mm edge row at the back');
  expect(readme).toContain('LAYER 1 (front of the drawer at the bottom; the last column and the top row ' +
    'are the edge cells):');
  expect(readme).toContain('    A = 1+39mmx1x3');
  // and one bin's README, in focus, says it is an edge bin and for this drawer only
  const own = await page.evaluate(() => { selected = 0; enterFocus(); return layoutReadme(); });
  expect(own).toContain('It is an edge bin, standing on the 39 mm column on the right of the baseplate, ' +
    'built to that width on a foot cut short to match: it fits this drawer\'s baseplate only.');
  await page.evaluate(() => leaveFocus());

  // its link carries the plate's mode back, and the bin as any bin: reloaded, it is the same
  const link = await page.evaluate(() => shareLink());
  expect(link).toMatch(/[#&]mm=edge(&|$)/);
  await page.goto('about:blank');
  await page.goto(link);
  await binsReady(page);
  expect(await binsNow(page)).toEqual([[6, 0, 2, 1]]);
  expect(await page.evaluate(() => types().map((t) => fileName(t)))).toEqual(['bin-1+39mmx1x3-qty1']);
  expect(errors).toEqual([]);
});

test('bins: an edge cell takes a whole bin, not a half-size one, and is not carved', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await openBinsAt(page, `${EDGE}&bl=${bin(7, 0, 1, 1)}_${bin(0, 0, 0.5, 1)}&v=2`);
  expect(await binsNow(page)).toEqual([[7, 0, 1, 1], [0, 0, 0.5, 1]]);

  // the half-size bin, moved onto the edge column, is refused, and the page says why
  const refused = await page.evaluate(() => placeWhy(7, 2, 0.5, 1, 1));
  expect(refused).toBe('An edge cell takes a whole bin, built to its width: not a half-size or carved one.');
  // typed onto the edge: Width 0.5 at column 7 for the whole one is refused too
  await page.evaluate(() => { selected = 0; selExtra.clear(); writeControls(B()[0]); readControls(); drawMap(); });
  await H.setField(page, 'u', 0.5);
  expect((await binsNow(page))[0], 'put back').toEqual([7, 0, 1, 1]);
  await expect(page.locator('#sizeWhy')).toHaveText(
    'An edge cell takes a whole bin, built to its width: not a half-size or carved one.');

  // Carve is greyed for a bin on an edge cell, with its own reason
  await page.evaluate(() => { readControls(); drawMap(); refresh(); });
  await expect(page.locator('#carveMode')).toBeDisabled();
  await expect(page.locator('#shapeOff')).toHaveText(
    'Carve and Merge work in whole cells, so they are off for bins on an edge cell.');
  // and the hole boxes, with the edge cells' reason: the socket under it has none
  await expect(page.locator('#magnets')).toBeDisabled();
  await expect(page.locator('#feetOff')).toHaveText(
    'Edge bins have no magnet or screw holes: the edge cells they stand in have none.');
  // and it is the edge cell's width: 38.5 across, on a 39 mm cell
  expect(await page.evaluate(() => $('binSizeHint').textContent)).toMatch(/^38\.5 × 41\.5/);
  expect(errors).toEqual([]);
});

test('bins: a half-size bin a link puts on an edge cell is flagged in Checks', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await openBinsAt(page, `${EDGE}&bl=${bin(7, 0, 0.5, 1)}&v=2`);
  await expect(page.locator('#warnings .w').filter({ hasText:
    'stands on an edge cell, which takes a whole bin built to its width — make it a whole size, ' +
    'or move it off the edge cells' })).toHaveCount(1);
  expect(errors).toEqual([]);
});

/* The light base (#21) hollows whole and quarter feet; an edge foot is narrowed on one axis,
   and a whole foot's cup came out through its sides. So an edge bin set to Light keeps the
   solid base: the menu stays a choice, as for every other reason, and says why under it and
   in Checks. It is the solid edge bin, keyed, named and weighed as one (bin-audit holds its
   mesh to the solid edge bin's, byte for byte). It keeps asking, so moved off the edge cell it is built light. */
test('bins: an edge bin set to Light keeps the solid base, and says why', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  // a 39 mm edge bin and a whole one
  await openBinsAt(page, `${EDGE}&bl=${bin(7, 0, 1, 1)}_${bin(5, 0, 1, 1)}&v=2`);
  const now = () => page.evaluate(() => B().map((b) => {
    const g = geomFor(b);
    return { key: typeKey(b), vol: volumeMm3(b).filament, light: !!g.meta.light, link: packBin(b) };
  }));
  const names = () => page.evaluate(() => types().map((t) => typeName(t)).sort());
  const solid = (await now())[0];
  await selectBin(page, 0);
  await expect(page.locator('#base')).toBeEnabled();
  await page.locator('#base').selectOption('light');
  await page.waitForTimeout(400);
  const why = 'a bin on an edge cell stands on narrowed feet, which the hollow cups are not made for';
  await expect(page.locator('#baseOff')).toHaveText(`This bin keeps the solid base, because ${why}.`);
  await expect(page.locator('#baseHint')).toBeHidden();
  await expect(page.locator('#warnings')).toContainText(
    `Layer 1, the 1×1 bin at column 8 row 1: keeps the solid base though it is set to Light, because ${why}.`);
  let got = (await now())[0];
  expect(got.light, 'built on the solid base').toBe(false);
  expect(got.key, 'the solid edge bin').toBe(solid.key);
  expect(got.vol, 'weighed as the solid edge bin').toBe(solid.vol);
  expect(got.link.split('-').pop(), 'the link keeps what it asked for').toBe('1');
  expect(await names()).toEqual(['bin-1x1x3-qty1', 'bin-39mmx1x3-qty1']);

  // the whole bin beside it, set to Light, is built light
  await page.evaluate(() => { B()[1].lightBase = true; refresh(); });
  expect((await now())[1].light).toBe(true);
  expect(await names()).toEqual(['bin-1x1x3-light-qty1', 'bin-39mmx1x3-qty1']);

  // moved off the edge cell, the edge bin is a whole one, and built light; back on, solid again
  await page.evaluate(() => { B()[0].x = 3; refresh(); });
  got = await now();
  expect(got[0].light).toBe(true);
  expect(got[0].key).toBe(got[1].key);
  expect(got[0].vol, 'weighed as the light bin it is').toBe(got[1].vol);
  expect(got[0].vol).toBeLessThan(solid.vol);
  expect(await names()).toEqual(['bin-1x1x3-light-qty2']);
  await page.evaluate(() => { B()[0].x = 7; refresh(); });
  got = (await now())[0];
  expect([got.light, got.key, got.vol]).toEqual([false, solid.key, solid.vol]);
  expect(await names()).toEqual(['bin-1x1x3-light-qty1', 'bin-39mmx1x3-qty1']);
  expect(errors).toEqual([]);
});

test('bins: a plain drawer has no edge cells, and its link is what it was', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await openBinsAt(page, `w=333&d=199&bl=${bin(6, 0, 1, 1)}&v=2`);
  const s = await page.evaluate(() => ({ g: (({ nx, ny, ex, ey }) => [nx, ny, ex, ey])(grid()),
    edge: document.querySelectorAll('#fillmap rect.edgecell').length, link: shareLink(),
    name: types().map((t) => fileName(t)) }));
  expect(s.g).toEqual([7, 4, 0, 0]);
  expect(s.edge).toBe(0);
  expect(s.link).not.toMatch(/mm=/);
  expect(s.name).toEqual(['bin-1x1x3-qty1']);
  const readme = await page.evaluate(() => layoutReadme());
  expect(readme).toContain('Drawer: 333 x 199 mm | Grid: 7 x 4 cells @ 42 mm\n');
  expect(readme).toContain('LAYER 1 (front of the drawer at the bottom):');
  expect(readme).not.toMatch(/edge (cell|column|row|bin)/);
  expect(errors).toEqual([]);
});

/* Review round 2. Each part of a page that asked the engine about an edge bin asks it of
 * the bin as built (binCfg, spanBuilt, floorBuilt): its floor, its heights, its
 * dividers, its size on the bed. And the map's way back from a point to a cell (evenX,
 * evenYDown) and the keyboard's cursor take an edge cell as one step.
 *
 * 357 × 357 is eight whole cells each way and 21 mm over, the narrowest edge cell
 * (EDGE_MIN): a 21 mm edge column at x = 8 and a 21 mm edge row at y = 8, and a bin on
 * either is 20.5 mm across it.
 */
const EDGE21 = 'w=357&d=357&mm=edge&ax=center&ay=center';
const binFloor = (x, y, u, v, floor) =>
  [x, y, u, v, 3, 1.2, floor, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 15].join('-');
const binDivs = (x, y, u, v, divX) =>
  [x, y, u, v, 3, 1.2, 1.2, divX, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 15].join('-');
const selectBin = (page, i) => page.evaluate((i) => {
  clearSel(); selected = i; writeControls(B()[i]); readControls(); drawMap(); refresh();
}, i);

test('bins: an edge bin with Screws ticked is built and described with the floor it gets', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  // two 39 mm edge bins with a 1 mm floor, and a whole one beside them
  await openBinsAt(page, `${EDGE}&bl=${binFloor(7, 0, 1, 1, 1)}_${binFloor(7, 1, 1, 1, 1)}_${binFloor(0, 0, 1, 1, 1)}&v=2`);
  await page.evaluate(() => { B()[0].screws = true; B()[2].screws = true; refresh(); });
  const s = await page.evaluate(() => ({
    keys: B().map((b) => typeKey(b)), names: types().map((t) => fileName(t)),
    floors: B().map((b) => floorBuilt(b)), notes: [...document.querySelectorAll('#warnings .w')]
      .map((w) => w.textContent).filter((t) => /floor is built/.test(t)),
  }));
  // the edge bin has no screw holes (feetHolesOff), so its floor is the 1 mm asked for
  expect(s.floors).toEqual([1, 1, 1.85]);
  expect(s.keys[0], 'the screwed edge bin and the plain one are one part').toBe(s.keys[1]);
  expect(s.names.sort()).toEqual(['bin-1x1x3-screws-qty1', 'bin-39mmx1x3-qty2']);
  // Checks says it of the whole bin, whose holes are built, and not of the edge bin
  expect(s.notes).toHaveLength(1);
  expect(s.notes[0]).toBe('Layer 1, the 1×1 bin at column 1 row 1: has screw holes, so its floor is built 1.85 mm ' +
    'thick rather than 1 mm, to keep a skin over the end of each hole.');
  expect(errors).toEqual([]);
});

test('bins: an edge bin\'s heights are the bin as built, on a 21 mm edge cell', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await openBinsAt(page, `${EDGE21}&bl=${bin(8, 0, 1, 1)}&v=2`);
  expect(await page.evaluate(() => (({ nx, wx, ex, ey }) => [nx, wx, ex, ey])(grid()))).toEqual([9, 8, 21, 21]);
  await page.evaluate(() => { B()[0].fingerSlots = { f: true }; refresh(); });
  await selectBin(page, 0);
  const h = await page.evaluate(() => {
    const b = B()[0], built = binHeights(Object.assign(binCfg(b), { hUnits: b.hUnits }));
    return { panel: heightsOf(b), built, cfg: (({ u, edgeX }) => [u, edgeX])(heightCfg(b)),
             slot: fingersBuilt(b), text: $('hResult').textContent };
  });
  // a 21 mm edge bin is 20.5 mm across, too narrow for its slot, so it keeps its lip
  expect(h.cfg).toEqual([0.5, 21]);
  expect(h.slot).toBe('');
  expect(h.built.lipH).toBeGreaterThan(3);
  expect(h.panel.lipH, 'the panel asks the bin as built').toBe(h.built.lipH);
  expect(h.panel.top).toBe(h.built.top);
  expect(h.panel.inside).toBe(h.built.inside);
  expect(errors).toEqual([]);
});

test('bins: an edge bin\'s dividers are held to what fits across it as built', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  // a 21 mm edge bin, one a link asks 20 dividers of, and a whole 1x1 asking 20
  await openBinsAt(page, `${EDGE21}&bl=${bin(8, 0, 1, 1)}_${binDivs(8, 1, 1, 1, 20)}_${binDivs(0, 0, 1, 1, 20)}&v=2`);
  const most = await page.evaluate(() => [mostDividers(0.5, 1.2), mostDividers(1, 1.2)]);
  expect(most, 'fixture: 14 across 20.5 mm, 31 across a whole cell').toEqual([14, 31]);
  // the field's limit is the edge bin's, and 20 typed is held to it
  await selectBin(page, 0);
  expect(await page.evaluate(() => $('divX').max)).toBe('14');
  await H.setField(page, 'divX', 20);
  expect(await page.evaluate(() => B()[0].divX)).toBe(14);
  /* The one the link brought with 20 keeps asking for them, as a link is read (selecting it
     does not rewrite its link), and is built with the 14 that fit, named so, and noted. */
  await selectBin(page, 1);
  const s = await page.evaluate(() => ({ asked: B()[1].divX, cfg: binCfg(B()[1]).divX, divs: builtDivs(B()[1]).divX,
    names: types().map((t) => fileName(t)),
    note: [...document.querySelectorAll('#warnings .w')].map((w) => w.textContent).filter((t) => /it asks for/.test(t)) }));
  expect([s.asked, s.cfg, s.divs]).toEqual([20, 14, 14]);
  expect(s.names.sort()).toEqual(['bin-1x1x3-20x0div-qty1', 'bin-21mmx1x3-14x0div-qty2']);
  expect(s.note).toHaveLength(1);
  expect(s.note[0]).toMatch(/: is built with 14 dividers across, not the 20 it asks for: no more fit across an edge bin 20\.5 mm wide\.$/);
  /* Apply to all from the edge bin a link gave 20: the source's own count is held to its own
     size as built, so the whole bin takes 14 too, not the 20 the source stood with. */
  await selectBin(page, 1);
  await page.click('#applyAll');
  expect(await page.evaluate(() => B().map((b) => b.divX))).toEqual([14, 14, 14]);
  await page.evaluate(() => { B()[1].divX = 20; B()[2].divX = 20; });
  // the same with both edge bins selected (which gives both the count shown): the smallest as built sets it
  await page.evaluate(() => { clearSel(); selected = 0; selExtra.add(1); writeControls(B()[0]); readControls(); });
  expect(await page.evaluate(() => $('divX').max)).toBe('14');
  // Apply to all from the whole bin gives each the most it takes as built
  await selectBin(page, 2);
  await page.click('#applyAll');
  expect(await page.evaluate(() => B().map((b) => b.divX))).toEqual([14, 14, 20]);
  /* Fill the rest and a bin drawn by a drag are made from the settings, 20 across, and hold
     it to the size they are built at: the 72 bins that are whole across keep 20, the 9 in the
     edge column (the corner too) get 14. */
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); drawMap(); refresh(); });
  await H.setField(page, 'divX', 20);
  await page.click('#fillRest');
  await page.waitForTimeout(250);
  const filled = await page.evaluate(() => B().map((b) => [b.x === 8, b.divX]));
  expect(filled).toHaveLength(81);
  expect(filled.filter(([edge]) => edge).map(([, d]) => d), 'edge bins').toEqual(Array(9).fill(14));
  expect(filled.filter(([edge]) => !edge).map(([, d]) => d), 'whole bins').toEqual(Array(72).fill(20));
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); drawMap(); refresh(); });
  await drag(page, [8, 2], [8, 3]);
  expect(await page.evaluate(() => B().map((b) => [b.x, b.y, b.u, b.v, b.divX]))).toEqual([[8, 2, 1, 2, 14]]);
  expect(errors).toEqual([]);
});

test('bins: an edge bin is measured for the bed as built', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  // five whole cells and the 21 mm edge column: 230.5 mm, where six whole are 251.5
  await openBinsAt(page, `${EDGE21}&bl=${bin(3, 0, 6, 1)}&v=2`);
  await H.setField(page, 'bedW', 240);
  await H.setField(page, 'bedD', 240);
  await selectBin(page, 0);
  const s = await page.evaluate(() => ({ hint: $('binSizeHint').textContent,
    split: getComputedStyle($('splitFit')).display, bed: bedFitText().t,
    big: [...document.querySelectorAll('#warnings .w')].some((w) => /too big for your/.test(w.textContent)) }));
  expect(s.hint).toMatch(/^230\.5 × 41\.5/);
  expect(s.split, 'no Split to fit for a bin that fits').toBe('none');
  expect(s.big).toBe(false);
  expect(s.bed).not.toMatch(/wider than|too big/);
  /* Split plans measure the last piece as built too: 6 whole cells and the 21 mm edge are
     272.5 mm, which a 280 bed takes as one piece (it is 292.5 mm at whole size), and a 180
     bed takes as 4 and 3 cells, 167.5 and 104.5 mm. */
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); B().push(
    { x: 2, y: 0, u: 7, v: 1, hUnits: 3, wall: 1.2, floorT: 1.2, divX: 0, divY: 0, solid: 0, scoop: 0, label: 0,
      labelMode: 0, note: '', magnets: false, screws: false, holesEvery: false, insert: 0, insertDepth: 0,
      fingerSlots: {}, lip: true, edges: {} }); });
  await H.setField(page, 'bedW', 280);
  await H.setField(page, 'bedD', 280);
  expect(await page.evaluate(() => splitPlan(B()[0]).xs), 'one piece').toEqual([7]);
  await H.setField(page, 'bedW', 180);
  await H.setField(page, 'bedD', 180);
  expect(await page.evaluate(() => splitPlan(B()[0]).xs)).toEqual([4, 3]);
  /* Split holds each piece's dividers to its size as built: 95 across 7 cells, 84 across the
     3 that end on the edge, and 95 across the 4 whole ones. */
  await page.evaluate(() => { B()[0].divX = 95; });
  await selectBin(page, 0);
  await page.click('#splitFit');
  expect(await page.evaluate(() => B().map((b) => [b.x, b.u, b.divX]))).toEqual([[2, 4, 95], [6, 3, 84]]);
  expect(errors).toEqual([]);
});

test('bins: several 39 mm edge bins selected, removable dividers have the limit of one', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  // two 39 mm edge bins, one above the other, in the column past seven whole cells
  await openBinsAt(page, `${EDGE}&bl=${bin(7, 0, 1, 1)}_${bin(7, 1, 1, 1)}&v=2`);
  await selectBin(page, 0);
  await page.evaluate(() => { document.getElementById('divRemovable').click(); readControls(); });
  const one = await page.evaluate(() => +$('divX').max);
  expect(one, 'one selected: what fits as rails across 39 mm').toBe(9);
  await page.evaluate(() => { clearSel(); selected = 0; selExtra.add(1); writeControls(B()[0]); readControls(); });
  expect(await page.evaluate(() => [selAll().length, +$('divX').max]), 'both selected: the same, not a whole cell\'s 10').toEqual([2, one]);
  expect(errors).toEqual([]);
});

test('bins: Shift and an arrow on an edge bin hold its dividers to its width as built', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  // a 21 mm edge bin a link gave 20 dividers across, which it is built with 14 of
  await openBinsAt(page, `${EDGE21}&bl=${binDivs(8, 0, 1, 1, 20)}&v=2`);
  await selectBin(page, 0);
  expect(await page.evaluate(() => [B()[0].divX, mostDividers(1, 1.2)]), 'fixture: asked 20, a whole cell takes 31').toEqual([20, 31]);
  await page.focus('#fillmap');
  await page.keyboard.press('Shift+ArrowUp');
  /* grown a cell along the column, it is held to the 14 that fit across 20.5 mm, as a grip
     holds it, and not to the 31 of a whole cell */
  expect(await page.evaluate(() => [B()[0].u, B()[0].v, B()[0].divX])).toEqual([1, 2, 14]);
  expect(errors).toEqual([]);
});

/* A point on the map back to its cell, through the page's own drawing (mapX, mapY) and the
   SVG's screen matrix: `fx`, `fy` are how far across cell (x, y) as drawn, from its left
   and from its front. */
async function pointIn(page, x, y, fx, fy) {
  await H.mapInView(page);
  return page.evaluate(({ x, y, fx, fy }) => {
    const g = grid(), svg = $('fillmap'), p = svg.createSVGPoint();
    p.x = mapX(g, x) + fx * (mapX(g, x + 1) - mapX(g, x));
    p.y = mapY(g, g.ny) - (mapY(g, y) + fy * (mapY(g, y + 1) - mapY(g, y)));
    const q = p.matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }, { x, y, fx, fy });
}
const cellOf = (page, p) => page.evaluate(({ x, y }) => {
  const c = cellFromEvent({ clientX: x, clientY: y });
  return [c.x, c.y, c.slot.x, c.slot.y];
}, p);

test('bins: a click on the line between the last whole cell and a 21 mm edge cell lands where it is drawn', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  // whole bins in the last whole row and column, edge bins past them
  await openBinsAt(page, `${EDGE21}&bl=${bin(0, 7, 1, 1)}_${bin(0, 8, 1, 1)}_${bin(7, 0, 1, 1)}_${bin(8, 0, 1, 1)}&v=2`);
  // 0.3 of a cell in front of the edge row's line is the last whole row, not the edge row
  const below = await pointIn(page, 0, 7, 0.6, 0.7);
  expect(await cellOf(page, below)).toEqual([0, 7, 1, 15]);
  await page.mouse.click(below.x, below.y);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => selected), 'the whole bin at row 8').toBe(0);
  // and a quarter of the way into the edge row from its front is the edge row's front half slot
  const edgeRow = await pointIn(page, 0, 8, 0.6, 0.25);
  expect(await cellOf(page, edgeRow)).toEqual([0, 8, 1, 16]);
  await page.mouse.click(edgeRow.x, edgeRow.y);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => selected), 'the edge bin at row 9').toBe(1);
  // across: three quarters into the edge column is its right half slot, the edge column all the same
  const edgeCol = await pointIn(page, 8, 0, 0.75, 0.6);
  expect(await cellOf(page, edgeCol)).toEqual([8, 0, 17, 1]);
  const lastWhole = await pointIn(page, 7, 0, 0.9, 0.6);
  expect(await cellOf(page, lastWhole)).toEqual([7, 0, 15, 1]);
  await page.mouse.click(edgeCol.x, edgeCol.y);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => selected), 'the edge bin in column 9').toBe(3);
  /* And with half steps on, the edge cell is one whole step to a drag: down the edge
     column, and from the last whole column onto it. Half a step there made a half-size
     bin, which an edge cell refuses, so nothing could be drawn on one. */
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); drawMap(); refresh(); });
  await page.click('#stepHalf');
  const dragPts = async (a, b) => {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(250);
  };
  await dragPts(await pointIn(page, 8, 2, 0.2, 0.25), await pointIn(page, 8, 3, 0.9, 0.75));
  expect(await binsNow(page)).toEqual([[8, 2, 1, 2]]);
  await dragPts(await pointIn(page, 7, 5, 0.25, 0.25), await pointIn(page, 8, 5, 0.6, 0.75));
  expect(await binsNow(page)).toEqual([[8, 2, 1, 2], [7, 5, 2, 1]]);
  expect(await page.evaluate(() => types().map((t) => fileName(t)).sort()))
    .toEqual(['bin-1+21mmx1x3-qty1', 'bin-21mmx2x3-qty1']);
  // and Shift and an arrow take a picked-up bin off the edge cell, and back, a whole cell each
  await page.keyboard.press('Shift+ArrowLeft');
  expect((await binsNow(page))[1]).toEqual([7, 5, 1, 1]);
  await page.keyboard.press('Shift+ArrowRight');
  expect((await binsNow(page))[1]).toEqual([7, 5, 2, 1]);
  /* A grip on half steps is the same: the right grip of a 1x1 at column 6 pulled onto the
     edge column takes the whole edge cell, [6, 0, 3, 1] and not a half cell short. */
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); drawMap(); refresh(); });
  await dragPts(await pointIn(page, 6, 0, 0.25, 0.25), await pointIn(page, 6, 0, 0.75, 0.75));
  expect(await binsNow(page)).toEqual([[6, 0, 1, 1]]);
  await page.waitForTimeout(500);
  const g = await page.locator('#fillmap .grip[data-handle="rb"]').boundingBox();
  await dragPts({ x: g.x + g.width / 2, y: g.y + g.height / 2 }, await pointIn(page, 8, 0, 0.5, 0.75));
  expect(await binsNow(page)).toEqual([[6, 0, 3, 1]]);
  /* A bin in the edge column grows along it a whole cell at a time, by Shift and an arrow and
     by its grip: half a cell is a size an edge bin refuses, and it was refused every time. */
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); drawMap(); refresh(); });
  await dragPts(await pointIn(page, 8, 3, 0.2, 0.25), await pointIn(page, 8, 3, 0.9, 0.75));
  expect(await binsNow(page)).toEqual([[8, 3, 1, 1]]);
  await page.keyboard.press('Shift+ArrowUp');
  expect(await binsNow(page), 'Shift and Up').toEqual([[8, 3, 1, 2]]);
  await page.keyboard.press('Shift+ArrowDown');
  expect(await binsNow(page), 'Shift and Down').toEqual([[8, 3, 1, 1]]);
  await page.waitForTimeout(500);
  // its left grip: the right ones of the edge column are at the map's own edge
  const up = await page.locator('#fillmap .grip[data-handle="lb"]').boundingBox();
  await dragPts({ x: up.x + up.width / 2, y: up.y + up.height / 2 }, await pointIn(page, 8, 4, 0.5, 0.75));
  expect(await binsNow(page), 'its grip pulled up the column').toEqual([[8, 3, 1, 2]]);
  // and its front grip down it, past halves: a whole bin at a half row is refused, so it takes the row below
  const down = await page.locator('#fillmap .grip[data-handle="lf"]').boundingBox();
  await dragPts({ x: down.x + down.width / 2, y: down.y + down.height / 2 }, await pointIn(page, 8, 1, 0.5, 0.75));
  expect(await binsNow(page), 'its front grip pulled down the column').toEqual([[8, 1, 1, 4]]);
  /* The same along an edge row: Shift and Left or Right take a whole cell, and the left grip
     pulled along the row lands on the cell the pointer is in. */
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); drawMap(); refresh(); });
  await dragPts(await pointIn(page, 3, 8, 0.2, 0.25), await pointIn(page, 3, 8, 0.9, 0.75));
  expect(await binsNow(page)).toEqual([[3, 8, 1, 1]]);
  await page.keyboard.press('Shift+ArrowRight');
  expect(await binsNow(page), 'Shift and Right along the row').toEqual([[3, 8, 2, 1]]);
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await binsNow(page), 'Shift and Left along the row').toEqual([[3, 8, 1, 1]]);
  await page.waitForTimeout(500);
  const lf = await page.locator('#fillmap .grip[data-handle="lf"]').boundingBox();
  await dragPts({ x: lf.x + lf.width / 2, y: lf.y + lf.height / 2 }, await pointIn(page, 1, 8, 0.75, 0.5));
  expect(await binsNow(page), 'its left grip pulled along the row').toEqual([[1, 8, 3, 1]]);
  /* and a grip pulled across an edge bin, on half steps, lands in the cell of the pointer
     and not a cell short of it, with the refusal showing */
  await page.evaluate(() => { clearSel(); B().splice(0, B().length); drawMap(); refresh(); });
  await dragPts(await pointIn(page, 8, 3, 0.2, 0.25), await pointIn(page, 8, 3, 0.9, 0.75));
  expect(await binsNow(page)).toEqual([[8, 3, 1, 1]]);
  await page.waitForTimeout(500);
  const lb = await page.locator('#fillmap .grip[data-handle="lb"]').boundingBox();
  await dragPts({ x: lb.x + lb.width / 2, y: lb.y + lb.height / 2 }, await pointIn(page, 6, 3, 0.75, 0.5));
  expect(await binsNow(page), 'its left grip pulled across the column').toEqual([[6, 3, 3, 1]]);
  expect(errors).toEqual([]);
});

test('bins: on half steps the keyboard\'s cursor takes an edge cell as one step', async ({ page }) => {
  const errors = watch(page);
  await H.forgetSaved(page);
  await openBinsAt(page, `${EDGE21}&v=2`);
  await page.click('#stepHalf');
  // from the keyboard, as keyboard-map.spec does: Tab from the layer tabs onto the map
  await page.focus('#layerTabs button');
  for (let i = 0; i < 4 && await page.evaluate(() => document.activeElement.id) !== 'fillmap'; i++)
    await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement.id)).toBe('fillmap');
  await page.evaluate(() => { kbX = 7.5; kbY = 7.5; drawMap(); });
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => [kbX, kbY])).toEqual([8, 7.5]);
  // past the start of the edge column there is nowhere to go: it is the edge of the drawer
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => [kbX, kbY])).toEqual([8, 7.5]);
  await expect(page.locator('#mapKeySay')).toContainText('That is the edge of the drawer.');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  expect(await page.evaluate(() => [kbX, kbY])).toEqual([8, 8]);
  // the cursor is the edge cell's box, and Enter places a whole bin there
  const box = await page.evaluate(() => { const r = document.querySelector('#fillmap .kcursor'), g = grid();
    return [+r.getAttribute('width') + 2, mapX(g, 9) - mapX(g, 8)]; });
  expect(box[0]).toBeCloseTo(box[1], 6);
  await page.evaluate(() => { $('u').value = 1; $('v').value = 1; readControls(); });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  expect(await binsNow(page)).toEqual([[8, 8, 1, 1]]);
  expect(await page.evaluate(() => types().map((t) => fileName(t)))).toEqual(['bin-21mmx21mmx3-qty1']);
  // and back left, half a step at a time again
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => [kbX, kbY])).toEqual([7.5, 8]);
  expect(errors).toEqual([]);
});
