/* Several saved drawers, and the design file that carries them.
 *
 * Each tool used to keep exactly one layout on the device, so a tool chest of eight
 * drawers meant one at a time and a pile of bookmarked links. A saved drawer holds the
 * baseplate and the bins together, so these drive both pages and go between them by the
 * real header links — the claim is that switching drawers on either page brings BOTH
 * halves back, and that the hand-over between the tools keeps working while it does.
 *
 * Served over HTTP rather than opened from disk like the rest of test/ui. The header
 * links point at directories ("bins/", "../"), which a file:// URL does not resolve to
 * their index.html, and the hand-over is exactly what is under test here — faking it with
 * page.goto would skip the code that tells the saved drawer it is happening. The server
 * is H.serveRoot.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const H = require('./helpers.js');

/* Over HTTP the pages register the service worker (sw.js), and a request the worker
   answers never reaches page.route — so the slowed reload below would quietly stop being
   slow. Nothing here is about the worker; offline.spec.js is. */
test.use({ serviceWorkers: 'block' });

let site, base;
test.beforeAll(async () => { site = await H.serveRoot(); base = site.base; });
test.afterAll(() => site.close());

/* Both tools save 400 ms after the last change, and the bins page takes a typed edit into
   the layout 180 ms before that (`schedule` in src/bins/ui.js). `settle` was a sleep of 900
   ms past both: a guess that a busy machine can beat, and there were about 150 of them, over
   two minutes of sleeping in every run. It now waits for the page's own timers. The init script below
   keeps the 180 and 400 ms ones that are set and have neither fired nor been cleared, and
   `settle` returns when none is left, so the save has run, however late it ran. Every other
   timer goes straight through. It is on the context, so a second tab has it too.
   `window.__lateSave`, if a test sets one, is how late (in ms) the 400 ms save then runs. */
function watchSaves() {
  const waiting = new Set();
  window.__savesWaiting = waiting;
  const set = window.setTimeout, clear = window.clearTimeout;
  window.setTimeout = function (fn, ms, ...rest) {
    if (ms !== 400 && ms !== 180) return set.call(this, fn, ms, ...rest);
    const id = set.call(this, function (...args) { waiting.delete(id); return fn.apply(this, args); },
      (ms === 400 && window.__lateSave) || ms, ...rest);
    waiting.add(id);
    return id;
  };
  window.clearTimeout = function (id) { waiting.delete(id); return clear.call(this, id); };
}
test.beforeEach(({ context }) => context.addInitScript(watchSaves));
/* A page that lacks the watch would have `settle` return at once and every check after it
   run before the save: it is an error, not a pass. */
const settle = (page) => page.waitForFunction(() => {
  if (!window.__savesWaiting) throw new Error('settle: this page is not watching its saves');
  return window.__savesWaiting.size === 0;
}, null, { polling: 25, timeout: 30000 });
const platesReady = (page) => page.waitForFunction(() => {
  const t = document.getElementById('pieceTail');
  return typeof drawers !== 'undefined' && t && /ready/.test(t.textContent);
}, null, { timeout: 30000 });
const binsReady = async (page) => {
  await page.waitForFunction(() => typeof drawers !== 'undefined' &&
    !!document.getElementById('fillmap') && typeof B === 'function');
  await page.waitForTimeout(200);
};
const design = (page) => page.evaluate(() => encodeDesc(descriptor()));
const binCount = (page) => page.evaluate(() => B().length);

async function openPlates(page, hash = '') {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + hash);
  await platesReady(page);
  return errors;
}
async function toBins(page) {
  await page.click('#navBins');
  await page.waitForURL(/\/bins\/#/);
  await binsReady(page);
}
async function toPlates(page) {
  await page.click('#navPlates');
  await page.waitForURL((u) => !/\/bins\//.test(u.pathname));
  await platesReady(page);
}

const dialog = (page) => page.locator('#drawersDlg');
async function openDialog(page) {
  await page.click('#drawersBtn');
  await expect(dialog(page)).toBeVisible();
}
async function closeDialog(page) {
  await page.click('#drawersClose');
  await expect(dialog(page)).toBeHidden();
}
async function saveAs(page, name) {
  await openDialog(page);
  await page.fill('#drawersNewName', name);
  await page.press('#drawersNewName', 'Enter');
  await expect(page.locator('#drawersMsg')).toContainText(`Saved as “${name}”`);
  await closeDialog(page);
  await expect(page.locator('#drawerName')).toHaveText(name);
}
const listed = (page) => page.$$eval('#drawersList .dwrow .nm', (els) => els.map((e) => e.textContent));
// every saved drawer's settings, by name, read straight out of storage
const stored = (page) => page.evaluate(() => Object.fromEntries(
  JSON.parse(localStorage.getItem('drawerforge:drawers:v1')).drawers.map((d) => [d.name,
    Object.fromEntries(d.hash.split('&').map((kv) => kv.split('=').map(decodeURIComponent)))])));
/* Opening a drawer reloads the page with that drawer's design, so wait for the reload
   rather than for a duration. */
async function openDrawer(page, name, ready) {
  await openDialog(page);
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('button', { name: `Open ${name}`, exact: true }).click(),
  ]);
  await ready(page);
  await expect(page.locator('#drawerName')).toHaveText(name);
}

/* `settle` is held to the save, not to a time. Here the 400 ms save runs 1.5 s late, as it
   can on a machine with its cores taken, and the design is read out of storage right
   after: a sleep of 900 ms would read it before the save, and found nothing. Both pages,
   for the bins page also has the 180 ms edit before its save. That edit is typed with one
   input event and no sleep after it (setField's 250 ms would let the timer fire first),
   and the page's own arrival save is let run first, so the edit's is the only one left. */
for (const tool of ['plates', 'bins']) {
  test(`settle waits for a ${tool} save that runs late`, async ({ page }) => {
    await page.addInitScript(() => { window.__lateSave = 1500; });
    const errors = await openPlates(page);
    if (tool === 'bins') await toBins(page);
    await settle(page);
    await page.evaluate(() => {
      const e = document.getElementById('drawerW');
      e.value = '437';
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle(page);
    const saved = await page.evaluate((t) => localStorage.getItem(`drawerforge:${t}:v1`), tool);
    expect(saved, 'the save had not run when settle returned').toContain('w=437');
    expect(errors).toEqual([]);
  });
}

/* The page records which drawer it is at its first save, 400 ms after it loads. A reload
   inside that used to find no record of the hand-over and came back unsaved. The page
   reloads itself as it arrives, so the reload is always before that save (see onArrival). */
test('a reload straight after the hand-over is still the drawer that was handed over',
  async ({ page }) => {
    await page.addInitScript(onArrival);
    const errors = await openPlates(page);
    await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    await reloadOnArrival(page, '/bins/', false, '#navBins');
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    expect(await page.inputValue('#drawerW')).toBe('400');
    expect(errors).toEqual([]);
  });

/* Reloads the next page to load at `path` in this tab as soon as it has arrived, before
   its first save, 400 ms on, can run. With `save`, that save runs first, as a reload that
   started just before it finds it: into the drawer, with the address left as it was, and
   with no mark on it, as Chrome brings that reload back (the real interleaving is below).
   For page.addInitScript, with the page told which by reloadOnArrival. */
function onArrival() {
  let race = null;
  try { race = JSON.parse(sessionStorage.getItem('race')); } catch (err) { race = null; }
  if (!Array.isArray(race) || race[0] !== location.pathname) return;
  sessionStorage.removeItem('race');
  addEventListener('DOMContentLoaded', () => {
    const at = location.href;
    if (race[1]) {
      const write = history.replaceState;
      history.replaceState = () => {};     // the reload has the address already
      try { saveNow(); } finally { history.replaceState = write; }
      history.replaceState(null, '');      // and the address's mark went with the save's
    }
    const aside = document.getElementById('setAside');
    sessionStorage.setItem('raced', JSON.stringify([at, location.href,
      aside.style.display === 'none' ? '' : document.getElementById('setAsideMsg').textContent]));
    location.reload();
  });
}
// resolves to what the page said on arriving, before the reload: its set-aside line, or ''
async function reloadOnArrival(page, path, save, go, name = 'Kitchen') {
  await page.evaluate((r) => sessionStorage.setItem('race', JSON.stringify(r)), [path, save]);
  await page.click(go);
  let raced = null;
  await expect.poll(async () => (raced = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('raced'))).catch(() => null)), { timeout: 20000 }).not.toBeNull();
  expect(raced[1], 'the address is still the one the page arrived at').toBe(raced[0]);
  // the page can reload again, onto the drawer, before it settles
  await expect.poll(() => page.textContent('#drawerName').catch(() => ''),
    { message: 'still the drawer', timeout: 20000 }).toBe(name);
  if (path === '/') await platesReady(page); else await binsReady(page);
  return raced[2];
}

/* A reload takes the address as it stands when it starts, and the page's first save can
   still land before the page goes: the save waiting is dropped only when the page is told
   it is going, a few milliseconds later. Landing then, the save put the mark of the
   address it writes into the drawer, while the reload had the address the page was handed
   over at, which had no mark of its own. The page came back unsaved. Those milliseconds
   cannot be hit on purpose, so the save runs as the reload would find it. */
for (const tool of ['bins', 'plates']) for (const link of [false, true]) {
  test(`a ${tool} page reloaded as its first save lands is still the drawer that was handed over` +
    (link ? ', with a link\'s settings' : ''), async ({ page }) => {
    await page.addInitScript(onArrival);
    // someone's link, saved as the drawer as it came, is carried across as theirs
    const errors = await openPlates(page, link ? '#w=520&d=410&v=2' : '');
    if (!link) await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    if (tool === 'bins') await reloadOnArrival(page, '/bins/', true, '#navBins');
    else {
      await toBins(page);
      await settle(page);
      await reloadOnArrival(page, '/', true, '#navPlates');
    }
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    await expect(page.locator('#drawerW')).toHaveValue(link ? '520' : '400');
    await expect(page.locator('#setAside')).toBeHidden();
    // the link's settings are still the link's, not yours, as before the reload
    expect(!!await page.evaluate((k) => localStorage.getItem(k), `drawerforge:${tool}:v1:linked`),
      link ? 'still the link\'s' : 'nothing is a link').toBe(link);
    expect(errors).toEqual([]);
  });
}

/* With someone's link carried across, that reload reopened onto the drawer as opening it
   from the list does, and the link's settings became yours. The layout of yours the link
   had set aside was still there, but the next link took the first one's layout for yours
   and set it aside in its place, and yours was gone. */
test('a link\'s hand-over reloaded as its first save lands still leaves your layout to put back',
  async ({ page }) => {
    await page.addInitScript(onArrival);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(base + 'bins/');
    await binsReady(page);
    await H.setField(page, 'gap', '5');   // your own layout, in no drawer
    await settle(page);
    await page.goto(base + '#w=520&d=410&v=2');
    await platesReady(page);
    await saveAs(page, 'Kitchen');
    expect(await reloadOnArrival(page, '/bins/', true, '#navBins'), 'arriving')
      .toBe('This link replaced the layout you had here.');
    await expect(page.locator('#drawerW')).toHaveValue('520');

    await page.goto('about:blank');
    await page.goto(base + 'bins/#w=250&d=260&bgap=2&v=2');
    await binsReady(page);
    await expect(page.locator('#setAsideMsg')).toHaveText('This link replaced the layout you had here.');
    await page.click('#putBack');
    await expect.poll(() => page.inputValue('#gap').catch(() => ''),
      { message: 'yours comes back', timeout: 20000 }).toBe('5');
    expect(errors).toEqual([]);
  });

/* The same race after a change: the save waiting for it lands as the reload starts. The
   reload reopens onto the drawer, which has the change, rather than coming back unsaved
   as a link. As above, the save runs as the reload finds it. */
for (const tool of ['bins', 'plates']) {
  test(`a ${tool} page reloaded as the save of a change lands is still the drawer, with the change`,
    async ({ page }) => {
      const errors = await openPlates(page);
      await H.setField(page, 'drawerW', '400');
      await saveAs(page, 'Kitchen');
      if (tool === 'bins') await toBins(page);
      await settle(page);
      await Promise.all([page.waitForEvent('load'), page.evaluate(() => {
        const e = document.getElementById('drawerW');
        e.value = '412';
        e.dispatchEvent(new Event('input', { bubbles: true }));
        e.dispatchEvent(new Event('change', { bubbles: true }));
        if (typeof landEdit === 'function') landEdit();   // Bins lands a field's edit on a timer
        const write = history.replaceState;
        history.replaceState = () => {};     // the reload has the address already
        try { saveNow(); } finally { history.replaceState = write; }
        history.replaceState(null, '');      // and the address's mark went with the save's
        location.reload();
      })]);
      // the page can reload again, onto the drawer, before it settles
      await expect.poll(() => page.textContent('#drawerName').catch(() => ''),
        { message: 'still the drawer', timeout: 20000 }).toBe('Kitchen');
      if (tool === 'bins') await binsReady(page); else await platesReady(page);
      await expect(page.locator('#drawerW')).toHaveValue('412');
      await expect(page.locator('#setAside')).toBeHidden();
      expect(await page.evaluate((k) => localStorage.getItem(k), `drawerforge:${tool}:v1:linked`),
        'nothing is a link').toBeFalsy();
      expect(errors).toEqual([]);
    });
}

/* The same race while the browser refuses the drawer's saves (its storage full): the
   change before was refused too, so the address the reload took is the one copy of it,
   and the drawer still has the save before both. The reload took the drawer for newer than
   the page and reopened onto that older save, and the page's next save wrote it over the
   change everywhere. Now it keeps the address, and the later change, which the reload
   never saw, is set aside. The change before has a size in it too, which the next save
   writes: counted from the design the reload took, it was taken for the drawer's. */
for (const tool of ['bins', 'plates']) {
  const ready = tool === 'bins' ? binsReady : platesReady;
  const [field, key, before, refused, raced] = tool === 'bins' ? ['gap', 'bgap', '6', '4', '7']
    : ['connector', 'cn', 'dovetail', 'hclip', 'puzzlekey'];
  test(`with the drawer's saves refused, a ${tool} page reloaded as a change's save lands keeps ` +
    'the change before', async ({ page }) => {
    const errors = await openPlates(page);
    await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    if (tool === 'bins') { await toBins(page); await H.setField(page, field, before); }
    await settle(page);
    expect((await stored(page)).Kitchen[key]).toBe(before);
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k) {
        if (k === 'drawerforge:drawers:v1') throw new DOMException('full', 'QuotaExceededError');
        return write.apply(this, arguments);
      };
    });
    await H.setField(page, 'drawerW', '410');
    if (tool === 'bins') await H.setField(page, field, refused);
    else await page.selectOption('#' + field, refused);
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await settle(page);
    await Promise.all([page.waitForEvent('load'), page.evaluate(([field, v]) => {
      const e = document.getElementById(field);
      e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      if (typeof landEdit === 'function') landEdit();
      const write = history.replaceState;
      history.replaceState = () => {};     // the reload has the address already
      try { saveNow(); } finally { history.replaceState = write; }
      history.replaceState(null, '');      // and the address's mark went with the save's
      location.reload();
    }, [field, raced])]);
    await ready(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    await expect(page.locator('#' + field)).toHaveValue(refused);
    await expect(page.locator('#drawerW')).toHaveValue('410');
    await expect(page.locator('#setAsideMsg')).toHaveText('The layout you had here is set aside.');
    await settle(page);
    expect((await stored(page)).Kitchen, 'the drawer takes it now').toMatchObject({ [key]: refused, w: '410' });
    await page.click('#putBack');
    await expect.poll(() => page.inputValue('#' + field).catch(() => ''),
      { message: 'and Put back brings the later change', timeout: 20000 }).toBe(raced);
    expect(errors).toEqual([]);
  });
}

/* The browser's storage full, once the tab says so, in every page it loads: the drawer's
   saves are refused, and so is any other write that would take more room. For
   page.addInitScript. */
function fullStorage() {
  const write = Storage.prototype.setItem;
  Storage.prototype.setItem = function (k, v) {
    if (this === window.localStorage && sessionStorage.getItem('full') === '1') {
      const was = this.getItem(k);
      if (k === 'drawerforge:drawers:v1' || was === null || String(v).length > was.length) {
        throw new DOMException('full', 'QuotaExceededError');
      }
    }
    return write.apply(this, arguments);
  };
}
/* The same race with the storage full for everything, so the later change cannot be set
   aside either. The page said it was, with a Put back that did nothing, and its first save
   wrote over this browser's save, the one copy of that change left. On Bins also with an
   Extra floor that makes the plates 5 mm tall: Baseplates hands that over as "5.00" and
   Bins writes it "5", which is still no change. `ph` is the plate height Bins is then
   given, the same length as the one it has. */
for (const [tool, floor, ph] of [['bins', '0', '4.35'], ['bins', '0.75', '6'], ['plates', '0']]) {
  const ready = tool === 'bins' ? binsReady : platesReady;
  // each change the same length or shorter, so this browser's own save of it still fits
  const [field, key, before, refused, raced, next] = tool === 'bins' ? ['gap', 'bgap', '6', '4', '7', '5']
    : ['connector', 'cn', 'dovetail', 'puzzle', 'bowtie', 'hclip'];
  test(`with storage full, a ${tool} page reloaded as a change's save lands sets nothing aside ` +
    'it cannot keep' + (floor === '0' ? '' : `, ${floor} mm of extra floor`), async ({ page }) => {
    await page.addInitScript(fullStorage);
    const errors = await openPlates(page);
    await H.setField(page, 'drawerW', '400');
    if (floor !== '0') await H.setField(page, 'bottomPad', floor);
    await saveAs(page, 'Kitchen');
    if (tool === 'bins') { await toBins(page); await H.setField(page, field, before); }
    /* Baseplates by way of Bins, so its save already carries the Bins settings a hand-over
       brings: the trip below adds them otherwise, and the save no longer fits */
    else { await toBins(page); await toPlates(page); }
    await settle(page);
    await page.evaluate(() => sessionStorage.setItem('full', '1'));
    if (tool === 'bins') await H.setField(page, field, refused);
    else await page.selectOption('#' + field, refused);
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await settle(page);
    await Promise.all([page.waitForEvent('load'), page.evaluate(([field, v]) => {
      const e = document.getElementById(field);
      e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      if (typeof landEdit === 'function') landEdit();
      const write = history.replaceState;
      history.replaceState = () => {};     // the reload has the address already
      try { saveNow(); } finally { history.replaceState = write; }
      history.replaceState(null, '');      // and the address's mark went with the save's
      location.reload();
    }, [field, raced])]);
    await ready(page);
    await expect(page.locator('#' + field)).toHaveValue(refused);
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await settle(page);
    await expect(page.locator('#setAside'), 'nothing is said to be set aside').toBeHidden();
    const local = () => page.evaluate((k) => localStorage.getItem(k), `drawerforge:${tool}:v1`);
    expect(await local(), 'the later change is still this browser\'s save').toContain(`${key}=${raced}`);
    /* So it is after a trip to the other page and back that changes nothing there. Every
       hand-over from Bins carries the plate height, which Baseplates never saves, and
       counted as a change it lost the later change at every trip. */
    if (tool === 'bins') { await toPlates(page); await toBins(page); }
    else { await toBins(page); await toPlates(page); }
    await settle(page);
    expect(await local(), 'and after a trip to the other page and back').toContain(`${key}=${raced}`);
    /* Until the next change, which is saved there. On Bins first one the page does not
       count as a change of the design, the plate height alone: held back until a change it
       counted, that was never saved at all. */
    if (tool === 'bins') {
      expect(await local(), 'the plate height as Bins writes it').toContain(
        `ph=${floor === '0' ? '4.25' : '5'}&`);
      await H.setField(page, 'plateH', ph);
      await expect.poll(local, { message: 'the plate height is saved', timeout: 20000 })
        .toContain(`ph=${ph}`);
      await H.setField(page, field, next);
    } else await page.selectOption('#' + field, next);
    await expect.poll(local, { message: 'and so is the next change', timeout: 20000 })
      .toContain(`${key}=${next}`);
    expect(errors).toEqual([]);
  });
}

/* And a hand-over that brings anything changed on the other page is not held back. Bins
   could not set its save aside after that race, and kept it; the drawer's size is then
   changed on Baseplates and brought back. Kept again, this browser's save held the size
   from before, and a visit to Bins with no link took that back to Baseplates. No saved
   drawer, whose refused saves would take the size back on the way (catchUp). */
test('with storage full, a size changed on the other page outlives the save Bins kept back',
  async ({ page }) => {
    await page.addInitScript(fullStorage);
    const errors = await openPlates(page);
    await toBins(page);
    await H.setField(page, 'gap', '6');
    await settle(page);
    await page.evaluate(() => sessionStorage.setItem('full', '1'));
    await H.setField(page, 'gap', '4');
    await settle(page);
    await Promise.all([page.waitForEvent('load'), page.evaluate(() => {
      const e = document.getElementById('gap');
      e.value = '7';
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      landEdit();
      const write = history.replaceState;
      history.replaceState = () => {};     // the reload has the address already
      try { saveNow(); } finally { history.replaceState = write; }
      history.replaceState(null, '');      // and the address's mark went with the save's
      location.reload();
    })]);
    await binsReady(page);
    await settle(page);
    const local = () => page.evaluate(() => localStorage.getItem('drawerforge:bins:v1'));
    expect(await local(), 'the save kept back').toContain('bgap=7');

    await toPlates(page);
    const w = String(+await page.inputValue('#drawerW') + 10);   // the same length, so it fits
    await H.setField(page, 'drawerW', w);
    await settle(page);
    await toBins(page);
    expect(await page.inputValue('#drawerW')).toBe(w);
    await expect.poll(local, { message: 'this browser\'s save has the size as changed', timeout: 20000 })
      .toContain(`w=${w}`);
    await page.goto('about:blank');
    await page.goto(base + 'bins/');
    await binsReady(page);
    expect(await page.inputValue('#drawerW'), 'a visit to Bins with no link').toBe(w);
    await toPlates(page);
    expect(await page.inputValue('#drawerW'), 'and on to Baseplates').toBe(w);
    expect(errors).toEqual([]);
  });

/* With the drawer's saves refused, a size changed on one page goes to the other in the
   address alone, and the drawer still has the size from before. The page at the other
   end caught up with the drawer on the way in, as it does when another tab has moved the
   drawer on, and the size went back. Here nothing has moved the drawer on: it has both
   halves as the page that handed over last saved them. */
for (const tool of ['bins', 'plates']) {
  test(`with storage full, a size changed on ${tool} is the size on the other page`, async ({ page }) => {
    await page.addInitScript(fullStorage);
    const errors = await openPlates(page);
    await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    // there and back first, so each page's own save already has the keys a trip brings
    await toBins(page);
    await toPlates(page);
    if (tool === 'bins') await toBins(page);
    await settle(page);
    await page.evaluate(() => sessionStorage.setItem('full', '1'));
    await H.setField(page, 'drawerW', '410');           // the same length, so the page's own save fits
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    if (tool === 'bins') await toPlates(page); else await toBins(page);
    expect(await page.inputValue('#drawerW'), 'on the other page').toBe('410');
    // reloaded there, and shown again from the back-forward cache: the drawer has not moved on
    await page.reload();
    await (tool === 'bins' ? platesReady : binsReady)(page);
    expect(await page.inputValue('#drawerW'), 'reloaded').toBe('410');
    /* The page marks its address when it attaches to the drawer, which on a busy machine
       can be after it has drawn the map and passed its ready check: read before, the mark
       was not there yet, and "it stays" failed for a page that had done nothing. */
    await page.waitForFunction(() => !!(history.state && history.state.drawerforge), null, { timeout: 30000 });
    const stayed = await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      return !!(history.state && history.state.drawerforge);   // catching up clears it to reload
    });
    expect(stayed, 'shown again from the cache, it stays').toBe(true);
    if (tool === 'bins') await toBins(page); else await toPlates(page);
    expect(await page.inputValue('#drawerW'), 'and back').toBe('410');
    await expect(page.locator('#setAside')).toBeHidden();
    // and Back to the other page, a page of its own come back
    await page.goBack();
    await (tool === 'bins' ? platesReady : binsReady)(page);
    expect(await page.inputValue('#drawerW'), 'Back on the other page').toBe('410');
    /* The size is still to be saved there. With room again, the next change saves it into
       the drawer: counted from the size the page arrived with, the save kept the drawer's. */
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    if (tool === 'bins') await page.selectOption('#connector', 'hclip');
    else await H.setField(page, 'gap', '4');
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'the drawer has the size', timeout: 20000 })
      .toMatchObject(tool === 'bins' ? { w: '410', cn: 'hclip' } : { w: '410', bgap: '4' });
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    expect(errors).toEqual([]);
  });
}

/* So it is on the page that made the change, reloaded, when that page's tool alone has
   saved into the drawer. With no mark of the other page's in it, the drawer was taken to
   have moved on, and the size went back. */
for (const tool of ['bins', 'plates']) {
  test(`with storage full, a size changed on ${tool} is still there after a reload, ` +
    `in a drawer only ${tool} has saved into`, async ({ page }) => {
    const ready = tool === 'bins' ? binsReady : platesReady;
    await page.addInitScript(fullStorage);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(base + (tool === 'bins' ? 'bins/' : ''));
    await ready(page);
    await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    await settle(page);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('drawerforge:drawers:v1'))
      .drawers.map((d) => Object.keys(d.marks).join()))).toEqual([tool]);
    await page.evaluate(() => sessionStorage.setItem('full', '1'));
    await H.setField(page, 'drawerW', '410');
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await settle(page);
    await page.reload();
    await ready(page);
    await settle(page);
    expect(await page.inputValue('#drawerW'), 'reloaded').toBe('410');
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    expect(errors).toEqual([]);
  });
}

/* A layout set aside with the storage full, where the layout fits and the record of whether
   it is a link's does not: the record of the layout set aside before was left beside it,
   to say so for the wrong layout. Here that one is planted: a long layout, so the next
   fits in its place, with a short record, so the next does not. */
test('with storage full, a layout set aside is not given the record of the one before',
  async ({ page }) => {
    await page.addInitScript(fullStorage);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const KEY = 'drawerforge:bins:v1';
    await page.goto(base + 'bins/#w=444&d=444&bl=0-0-1-1-3');   // someone's link
    await binsReady(page);
    await H.setField(page, 'gap', '6');                         // changed, still their drawer
    await settle(page);
    const edited = await page.evaluate((k) => localStorage.getItem(k), KEY);
    expect(edited).toContain('bgap=6');
    await page.evaluate((k) => {
      localStorage.setItem(k + ':prev', 'v=2&' + 'x'.repeat(4000));
      localStorage.setItem(k + ':prev:linked', 'v=2&w=300');
      sessionStorage.setItem('full', '1');
    }, KEY);

    await page.goto('about:blank');
    await page.goto(base + 'bins/#w=555&bl=2-2-1-1-3');         // a second link
    await binsReady(page);
    await expect(page.locator('#putBack')).toBeVisible();
    const kept = await page.evaluate((k) => [localStorage.getItem(k + ':prev'),
      localStorage.getItem(k + ':prev:linked')], KEY);
    expect(kept[0], 'the changed link set aside').toBe(edited);
    expect(kept[1], 'and not with the record before it').toBeNull();
    expect(errors).toEqual([]);
  });

/* The same reload with no save landing. The page is your own drawer handed over, and the
   reload is that page again. Onto a layout another drawer holds, it used to say someone's
   link had replaced your layout, set that aside, and count the drawer's settings as the
   link's. Onto a layout only this browser has, it is set aside as when the page arrived,
   and neither says a link replaced it or that the page went back. */
for (const tool of ['bins', 'plates']) for (const held of [true, false]) {
  test(`a ${tool} page reloaded before its first save after a hand-over is not a link, onto ` +
    (held ? 'another drawer\'s layout' : 'a layout no drawer holds'), async ({ page }) => {
    await page.addInitScript(onArrival);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const saveKey = `drawerforge:${tool}:v1`;
    // this tool's save on the device: another drawer's, or only this browser's
    if (tool === 'bins') {
      await page.goto(base + 'bins/');
      await binsReady(page);
      await H.dragCells(page, [0, 0], [1, 1]);
    } else {
      await page.goto(base);
      await platesReady(page);
      await H.setField(page, 'drawerW', '410');
    }
    if (held) await saveAs(page, 'Other');
    await settle(page);
    const had = await page.evaluate((k) => localStorage.getItem(k), saveKey);
    let said;
    if (tool === 'bins') {
      await page.goto(base);
      await platesReady(page);
      await H.setField(page, 'drawerW', '400');
      await saveAs(page, 'Kitchen');
      said = await reloadOnArrival(page, '/bins/', false, '#navBins');
    } else {
      await page.goto(base + 'bins/');
      await binsReady(page);
      await H.setField(page, 'drawerW', '400');
      await saveAs(page, 'Kitchen');
      said = await reloadOnArrival(page, '/', false, '#navPlates');
    }
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    if (held) {
      expect(said, 'arriving').toBe('');
      await expect(page.locator('#setAside')).toBeHidden();
    } else {
      const words = 'The layout you had here is set aside.';
      expect(said, 'arriving').toBe(words);
      await expect(page.locator('#setAsideMsg')).toHaveText(words);
      await expect(page.locator('#putBack')).toBeVisible();
      expect(await page.evaluate((k) => localStorage.getItem(k + ':prev'), saveKey)).toBe(had);
    }
    expect(await page.evaluate((k) => localStorage.getItem(k + ':linked'), saveKey),
      'nothing is a link').toBeFalsy();
    expect(errors).toEqual([]);
  });
}

/* The same reload after a hand-over with no drawer open. It used to be taken for someone's
   link: it said a link had replaced your layout, and recorded your own layout as the
   link's. It is the hand-over again, and says what the hand-over said. */
test('a bins page reloaded before its first save after a hand-over with no drawer is not a link',
  async ({ page }) => {
    await page.addInitScript(onArrival);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(base + 'bins/');
    await binsReady(page);
    await H.dragCells(page, [0, 0], [1, 1]);
    await settle(page);
    const had = await page.evaluate(() => localStorage.getItem('drawerforge:bins:v1'));
    await page.goto(base);
    await platesReady(page);
    await H.setField(page, 'drawerW', '400');
    await settle(page);
    const words = 'The layout you had here is set aside.';
    expect(await reloadOnArrival(page, '/bins/', false, '#navBins', 'not saved'), 'arriving').toBe(words);
    await expect(page.locator('#setAsideMsg')).toHaveText(words);
    await expect(page.locator('#putBack')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('drawerforge:bins:v1:prev'))).toBe(had);
    expect(await page.evaluate(() => localStorage.getItem('drawerforge:bins:v1:linked')),
      'nothing is a link').toBeFalsy();
    expect(errors).toEqual([]);
  });

/* And after opening a drawer over a design that was not saved, which Open anyway discards.
   Reloaded before its first save, the page set that design aside and offered it back, as
   if it had gone back to an earlier layout. It is the drawer opened again. */
test('a page reloaded before its first save after Open anyway sets nothing aside',
  async ({ page }) => {
    await page.addInitScript(onArrival);
    const errors = await openPlates(page);
    await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    await page.goto('about:blank');
    await page.goto(base + '#w=333&v=2');               // a link, so not the drawer
    await platesReady(page);
    await H.setField(page, 'drawerD', '450');
    await settle(page);
    await expect(page.locator('#drawerName')).toHaveText('not saved');
    await openDialog(page);
    await page.getByRole('button', { name: 'Open Kitchen', exact: true }).click();
    await expect(page.locator('#drawersMsg')).toContainText('replaces it');
    expect(await reloadOnArrival(page, '/', false, '[aria-label="Open anyway: Kitchen"]'), 'arriving')
      .toBe('');
    await expect(page.locator('#setAside')).toBeHidden();
    expect(await page.inputValue('#drawerW')).toBe('400');
    expect(errors).toEqual([]);
  });

/* The page saves 400 ms after a change, and a page being reloaded runs on until the new
   one arrives. On a slow connection that save landed after the reload had taken the
   address from before it, and the page came back unsaved. The server is slowed here so
   the save would always land in that gap.
   The page reloads itself just after the release, the drag's own refresh having armed the
   save, rather than the test reloading after a wait: a fixed wait put the reload close to
   the 400 ms debounce on a slow runner, and a save landing within a few milliseconds of
   the reload marked the drawer with the new layout while the reload carried the old
   address, so the page came back unsaved for a reason that had nothing to do with this. */
test('a reload started before the last save is still the drawer', async ({ page }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Kitchen');
  await toBins(page);
  await settle(page);
  let slow = 0;
  await page.route(/\/bins\/$/, async (route) => {
    await new Promise((r) => setTimeout(r, slow));
    await route.continue();
  });
  slow = 900;
  await page.evaluate(() => addEventListener('pointerup', () => setTimeout(() => location.reload()), { once: true }));
  await Promise.all([page.waitForEvent('load', { timeout: 120000 }), H.dragCells(page, [0, 0], [1, 1])]);
  await binsReady(page);
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  expect(errors).toEqual([]);
});

/* The page saves 400 ms after a change, and a save still waiting as a page goes is
   dropped. Going to the other tool is the page's own doing, so it saves first: a change
   made just before was in the hand-over, but not in the address Back returns to, and the
   page coming back wrote the old setting over it. The reload after Back is what a browser
   without the back-forward cache does. */
test('a change made just before going to the other tool is still there after Back',
  async ({ page }) => {
    const errors = await openPlates(page);
    await saveAs(page, 'Kitchen');
    await settle(page);
    expect((await stored(page)).Kitchen.cn).toBe('dovetail');
    // the change and the click in one go, so the save cannot run between them
    await Promise.all([page.waitForURL(/\/bins\/#/), page.evaluate(() => {
      const s = document.getElementById('connector');
      s.value = 'snap';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('navBins').click();
    })]);
    await binsReady(page);
    await settle(page);
    expect((await stored(page)).Kitchen.cn, 'the hand-over has it').toBe('snap');
    await page.goBack();
    await platesReady(page);
    await page.reload();
    await platesReady(page);
    await settle(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    expect(await page.inputValue('#connector')).toBe('snap');
    expect((await stored(page)).Kitchen.cn, 'and so does the drawer, after Back').toBe('snap');
    expect(errors).toEqual([]);
  });

/* The bins page reads a typed field 180 ms after the typing stops. A link to the other
   tool followed inside that handed over the size from before it, and the page left
   saved the new one after: the baseplates page arrived at the old width, and Back came
   to the new one. */
test('a size typed just before going to the other tool is the one handed over',
  async ({ page }) => {
    const errors = await openPlates(page);
    await saveAs(page, 'Kitchen');
    await toBins(page);
    await settle(page);
    expect(await page.inputValue('#drawerW')).not.toBe('420');
    // the typing and the click in one go, so the field's pass cannot run between them
    await Promise.all([page.waitForURL((u) => !/\/bins\//.test(u.pathname)), page.evaluate(() => {
      const f = document.getElementById('drawerW');
      f.value = '420';
      f.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('navPlates').click();
    })]);
    await platesReady(page);
    expect(await page.inputValue('#drawerW'), 'handed over').toBe('420');
    await settle(page);
    expect((await stored(page)).Kitchen.w, 'the drawer').toBe('420');
    await page.goBack();
    await binsReady(page);
    expect(await page.inputValue('#drawerW'), 'and the bins page, after Back').toBe('420');
    expect(errors).toEqual([]);
  });

/* A link copied from the page is the design as it was then. Opened after a later change
   has been saved, it is an older design than the drawer's, and opening it as the drawer
   would save it over that change. */
test('a link copied before the last change does not open as the drawer', async ({ page, context }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Kitchen');
  await H.setField(page, 'drawerW', '410');
  await settle(page);
  const link = page.url();
  await H.setField(page, 'drawerW', '420');
  await settle(page);

  // pasted over the page in this tab, which reloads onto it: that link, not this page reloaded
  await Promise.all([page.waitForEvent('load'), page.evaluate((l) => { location.href = l; }, link)]);
  await platesReady(page);
  await expect(page.locator('#drawerName')).toHaveText('not saved');
  expect(await page.inputValue('#drawerW')).toBe('410');
  await settle(page);

  // in a new tab, which has only the device's record of the drawer
  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(link);
  await platesReady(other);
  await expect(other.locator('#drawerName')).toHaveText('not saved');
  await settle(other);
  await other.close();

  // and in this tab, which has its own
  await page.goto('about:blank');
  await page.goto(link);
  await platesReady(page);
  await expect(page.locator('#drawerName')).toHaveText('not saved');
  await settle(page);
  expect((await stored(page)).Kitchen.w, 'the later change is still in the drawer').toBe('420');
  expect(errors).toEqual([]);
});

test('two drawers, switched on either page, bring both halves back and survive a reload',
  async ({ page }) => {
    const errors = await openPlates(page);
    await expect(page.locator('#drawerName'), 'a first visit is not a saved drawer').toHaveText('not saved');

    // Kitchen: a 400 mm drawer with one 2x2 bin
    await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    await toBins(page);
    await expect(page.locator('#drawerName'), 'the drawer travels with the hand-over').toHaveText('Kitchen');
    expect(await page.inputValue('#drawerW')).toBe('400');
    await H.dragCells(page, [0, 0], [1, 1]);
    await settle(page);

    /* Garage: saved from the baseplates page as a copy of Kitchen, then made its own. In
       that order — Kitchen is open, so an edit made before the copy is an edit to Kitchen. */
    await toPlates(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    await saveAs(page, 'Garage');
    await H.setField(page, 'drawerW', '500');
    await toBins(page);
    await expect(page.locator('#drawerName')).toHaveText('Garage');
    expect(await binCount(page), 'save-as copies both halves of the drawer').toBe(1);
    await H.dragCells(page, [4, 0], [4, 0]);
    expect(await binCount(page)).toBe(2);
    await settle(page);

    // switch on the bins page: Kitchen's bins, and Kitchen's drawer size
    await openDrawer(page, 'Kitchen', binsReady);
    expect(await binCount(page)).toBe(1);
    expect(await page.inputValue('#drawerW')).toBe('400');
    // ...and its baseplate is the one across the hand-over
    await toPlates(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    expect(await page.inputValue('#drawerW')).toBe('400');

    // switch on the baseplates page: Garage, and Garage's bins across the hand-over
    await openDrawer(page, 'Garage', platesReady);
    expect(await page.inputValue('#drawerW')).toBe('500');
    await toBins(page);
    await expect(page.locator('#drawerName')).toHaveText('Garage');
    expect(await binCount(page)).toBe(2);

    // and Kitchen was not touched by any of it: editing Garage saved into Garage
    await page.reload();
    await binsReady(page);
    await openDialog(page);
    expect(await listed(page)).toEqual(['Garage', 'Kitchen']);
    await expect(page.locator('#drawersList .dwrow.on .nm'), 'and it knows which is open').toHaveText('Garage');
    expect(errors).toEqual([]);
  });

/* Both pages write the drawer's size and the printer, so a page that saved them whether
   or not it had changed them made the rule "the last page to save anything wins". Going
   Back is the plain way to hit it: the page you return to reloads the address it last
   wrote, which still has the old size, and its first save put that size back. */
test('going Back to the other page shows the drawer as it is now, and puts no old size back',
  async ({ page }) => {
    const errors = await openPlates(page);
    await saveAs(page, 'Kitchen');                // 306 wide, saved from the baseplates page
    await settle(page);
    await toBins(page);
    await H.setField(page, 'drawerW', '400');
    await settle(page);
    expect((await stored(page)).Kitchen.w).toBe('400');

    // the browser's Back, not the header link: the baseplates address still says 306
    await page.goBack();
    await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
      { message: 'the page shows the drawer as it is now', timeout: 20000 }).toBe('400');
    await platesReady(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    await settle(page);
    expect((await stored(page)).Kitchen.w, 'and its first save left the width alone').toBe('400');
    expect(errors).toEqual([]);
  });

/* Two tabs on one drawer: each saves only what it changed, so neither undoes the other.
   And a page the browser restores from its back-forward cache, where nothing reloads,
   catches up with the drawer instead of going on showing a size it no longer has. */
test('a second tab resizing the drawer is not undone when the first tab saves', async ({ page, context }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Kitchen');
  await toBins(page);                             // so the bins page has a save of Kitchen
  await settle(page);
  await toPlates(page);
  await settle(page);

  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(base + 'bins/');
  await binsReady(other);
  await expect(other.locator('#drawerName')).toHaveText('Kitchen');
  /* drawers.js keeps its own list of the keys both pages write, and it has to be exactly
     the keys both pages own. The baseplates page lists 'ph' only so as not to echo it, and
     does not write it into a drawer (see the comment above DRAWERS.create in src/ui.js). */
  const platesOwn = await page.evaluate(() => [...OWNED].filter((k) => k !== 'ph'));
  const binsOwn = await other.evaluate(() => [...BINS_OWN]);
  expect(platesOwn.filter((k) => binsOwn.includes(k)).sort(), 'the keys both pages own')
    .toEqual(await page.evaluate(() => [...DRAWERS.SHARED].sort()));

  await H.setField(other, 'drawerW', '400');
  await settle(other);

  /* the first tab still shows 306 (nothing in the page listens to storage for the design,
     so this reads the tab as it did when it waited 900 ms), and changes something of its own */
  expect(await page.inputValue('#drawerW')).toBe('306');
  await page.selectOption('#connector', 'hclip');
  await settle(page);
  const k = (await stored(page)).Kitchen;
  expect(k.w, 'the width the other tab set').toBe('400');
  expect(k.cn, 'and the connector this one set').toBe('hclip');

  await Promise.all([page.waitForEvent('load'), page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))]);
  await platesReady(page);
  expect(await page.inputValue('#drawerW')).toBe('400');
  expect(await page.inputValue('#connector')).toBe('hclip');
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await settle(page);
  expect((await stored(page)).Kitchen).toMatchObject({ w: '400', cn: 'hclip' });
  expect(errors).toEqual([]);
});

/* The backup slots beside each tool's save (see PREV_KEY in src/ui.js). None of the cases
   below is a link replacing your layout, so none of them may write one. */
const slots = (page) => page.evaluate(() => Object.fromEntries(['plates', 'bins'].flatMap((t) =>
  [':prev', ':linked', ':prev:linked'].map((s) => [t + s, localStorage.getItem(`drawerforge:${t}:v1${s}`)]))));

/* Opening a drawer on one page and then taking it to the other replaces what the other
   page showed last, which is another drawer's half. That half is kept in its own drawer,
   so this is no link replacing your layout: no banner, and the backup keeps what it had.
   Someone's link onto the same page still gets both. */
test('taking an opened drawer to the other page sets nothing aside', async ({ page }) => {
  const errors = await openPlates(page);
  await H.setField(page, 'drawerW', '400');
  await saveAs(page, 'Kitchen');
  await toBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await settle(page);
  await toPlates(page);
  await saveAs(page, 'Garage');
  await H.setField(page, 'drawerW', '500');
  await toBins(page);
  await H.dragCells(page, [4, 0], [4, 0]);
  await settle(page);
  const before = await slots(page);

  // Kitchen opened on the baseplates page, over Garage there; the bins page still has Garage
  await toPlates(page);
  await openDrawer(page, 'Kitchen', platesReady);
  await toBins(page);
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  expect(await binCount(page)).toBe(1);
  await expect(page.locator('#setAside')).toBeHidden();
  await settle(page);

  // and the other way: Garage opened on the bins page, over Kitchen on the baseplates page
  await openDrawer(page, 'Garage', binsReady);
  await toPlates(page);
  await expect(page.locator('#drawerName')).toHaveText('Garage');
  expect(await page.inputValue('#drawerW')).toBe('500');
  await expect(page.locator('#setAside')).toBeHidden();
  await settle(page);
  expect(await slots(page), 'nothing was set aside').toEqual(before);

  // someone's link is still a link, drawer or no drawer
  await page.goto('about:blank');
  await openPlates(page, '#w=333&d=444&v=2');
  await expect(page.locator('#setAside')).toBeVisible();
  await expect(page.locator('#drawerName')).toHaveText('not saved');
  expect(errors).toEqual([]);
});

/* Two tabs of one tool on one drawer, and the second moves it on. Reloading the first is
   that tab's own page coming back, not someone's link: no banner and nothing set aside,
   and it is still the drawer, caught up with what the other tab set. It used to come
   back unsaved on the old size, and nothing it did after reached the drawer. */
for (const tool of ['plates', 'bins']) {
  test(`reloading a ${tool} tab after another tab moved its drawer on`, async ({ page, context }) => {
    const ready = tool === 'plates' ? platesReady : binsReady;
    const errors = await openPlates(page);
    await saveAs(page, 'Kitchen');
    if (tool === 'bins') await toBins(page);
    await settle(page);
    const before = await slots(page);

    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(String(e)));
    await other.goto(base + (tool === 'bins' ? 'bins/' : ''));
    await ready(other);
    await expect(other.locator('#drawerName')).toHaveText('Kitchen');
    await H.setField(other, 'drawerW', '650');
    await settle(other);

    await page.reload();
    await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
      { message: 'caught up with the other tab', timeout: 20000 }).toBe('650');
    await ready(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    await expect(page.locator('#setAside')).toBeHidden();
    await H.setField(page, 'drawerD', '420');
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'its edits reach the drawer', timeout: 20000 }).toMatchObject({ w: '650', d: '420' });
    expect(await slots(page), 'nothing was set aside').toEqual(before);
    expect(errors).toEqual([]);
  });
}

// a change to a page's own half alone: the field, the value it is changed to, and its key
const ownChange = (tool) => (tool === 'bins' ? ['gap', '4', 'bgap'] : ['connector', 'hclip', 'cn']);
// and a second, no longer, so the page's own save of it still fits with the storage full
const ownChange2 = (tool) => (tool === 'bins' ? '5' : 'snap');
async function changeOwn(page, tool, to) {
  const [field, v] = ownChange(tool);
  if (tool === 'bins') await H.setField(page, field, to || v);
  else await page.selectOption('#' + field, to || v);
}
// Kitchen at 400, with both pages' marks in it, open in this tab on `tool`
async function kitchenOn(page, tool) {
  const errors = await openPlates(page);
  await H.setField(page, 'drawerW', '400');
  await saveAs(page, 'Kitchen');
  await toBins(page);
  await toPlates(page);
  if (tool === 'bins') await toBins(page);
  await settle(page);
  return errors;
}
// another tab of `tool`, on Kitchen, makes `change` to it
async function inOtherTab(context, tool, errors, change) {
  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(base + (tool === 'bins' ? 'bins/' : ''));
  await (tool === 'bins' ? binsReady : platesReady)(other);
  await expect(other.locator('#drawerName')).toHaveText('Kitchen');
  await change(other);
  await settle(other);
  await other.close();
}
// moves its size to 420, and changes that page's own half too
async function moveKitchen(context, tool, errors, own) {
  await inOtherTab(context, tool, errors, async (other) => {
    await H.setField(other, 'drawerW', '420');
    if (own) await changeOwn(other, tool);
  });
}
// with the storage full from here on, the page's size changed to 410, which the drawer refuses
async function refuseSize(page) {
  await page.evaluate(() => sessionStorage.setItem('full', '1'));
  await H.setField(page, 'drawerW', '410');
  await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
  await settle(page);
}

/* And when the first tab saves a change of its own before it comes back. Its save keeps the
   other tab's size, which it never changed (see mergeDesign in drawers.js), and sets its
   mark all the same, so the drawer had the marks the first tab last knew. Taken for a size
   the drawer had refused, the old size stayed: on the page, in its downloads and in what it
   handed over. Reloaded, and shown again from the back-forward cache. */
for (const tool of ['plates', 'bins']) for (const how of ['reloaded', 'shown again from the cache']) {
  test(`a ${tool} tab that saves after another tab moved its drawer on catches up, ${how}`,
    async ({ page, context }) => {
      const ready = tool === 'plates' ? platesReady : binsReady;
      const errors = await kitchenOn(page, tool);
      await moveKitchen(context, tool, errors, false);
      expect(await page.inputValue('#drawerW')).toBe('400');
      await changeOwn(page, tool);
      const [field, v, key] = ownChange(tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'its change is saved, beside the other tab\'s size', timeout: 20000 })
        .toMatchObject({ w: '420', [key]: v });

      if (how === 'reloaded') await page.reload();
      else await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
        { message: 'caught up with the other tab', timeout: 20000 }).toBe('420');
      await ready(page);
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      expect(await page.inputValue('#' + field), 'with its own change').toBe(v);
      await settle(page);
      expect((await stored(page)).Kitchen).toMatchObject({ w: '420', [key]: v });
      expect(errors).toEqual([]);
    });
}

/* A hand-over onto a drawer whose other half another tab has moved on, with its size: the
   page there takes that half from the drawer (restore, in drawers.js), reloading with the
   drawer's mark for it, and the drawer then had the marks that reload knew. Taken for a
   size the drawer had refused, the old size stayed, handed over and reloaded. */
for (const tool of ['plates', 'bins']) {
  test(`a hand-over from ${tool} that takes the other page's half from the drawer catches up its size`,
    async ({ page, context }) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      const ready = there === 'plates' ? platesReady : binsReady;
      const errors = await kitchenOn(page, tool);
      await moveKitchen(context, there, errors, true);
      expect(await page.inputValue('#drawerW')).toBe('400');
      await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      const [field, v] = ownChange(there);
      for (const step of ['handed over', 'reloaded']) {
        if (step === 'reloaded') await page.reload();
        await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
          { message: step, timeout: 20000 }).toBe('420');
        await ready(page);
        expect(await page.inputValue('#' + field), `${step}, with the other tab's change there`).toBe(v);
        await expect(page.locator('#drawerName')).toHaveText('Kitchen');
        await settle(page);
      }
      expect(errors).toEqual([]);
    });
}

/* As above, with the storage full by the time the first tab comes back: its save that went
   through kept the other tab's size, and a change after it was refused, so the address is
   the one copy of that change. Counted from the drawer's settings, which the page took for
   its own when it came back, the change took in the old size the page still had, and once
   there was room it wrote that over the other tab's. It is counted from what the page last
   saved, and the size the other tab moved on since is caught up: reloaded, and handed over,
   then the change taken back to the first page. */
for (const tool of ['plates', 'bins']) for (const how of ['reloaded', 'handed over']) {
  test(`a ${tool} tab whose save kept another tab's size, then had a change refused, catches up, ${how}`,
    async ({ page, context }) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      const now = how === 'reloaded' ? tool : there;
      const [field, v, key] = ownChange(tool);
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      await moveKitchen(context, tool, errors, false);
      await changeOwn(page, tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'its change is saved, beside the other tab\'s size', timeout: 20000 })
        .toMatchObject({ w: '420', [key]: v });
      await page.evaluate(() => sessionStorage.setItem('full', '1'));
      await changeOwn(page, tool, ownChange2(tool));
      await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
      await settle(page);

      if (how === 'reloaded') await page.reload();
      else await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
        { message: 'caught up with the other tab', timeout: 20000 }).toBe('420');
      await (now === 'bins' ? binsReady : platesReady)(page);
      if (how === 'reloaded') {
        expect(await page.inputValue('#' + field), 'with the change').toBe(ownChange2(tool));
      }
      await settle(page);
      // with room again, the next change saves into the drawer, and keeps the other tab's size
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      const [, first, nowKey] = ownChange(now);
      const next = now !== tool ? first : tool === 'bins' ? '6' : 'bowtie';
      await changeOwn(page, now, next);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'the next change is saved', timeout: 20000 }).toMatchObject({ [nowKey]: next });
      expect((await stored(page)).Kitchen.w, 'the other tab\'s size').toBe('420');
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      if (how === 'handed over') {
        await (tool === 'bins' ? toBins : toPlates)(page);
        expect(await page.inputValue('#' + field), 'the change, back where it was made').toBe(ownChange2(tool));
        await expect.poll(() => stored(page).then((s) => s.Kitchen),
          { message: 'and saved there', timeout: 20000 }).toMatchObject({ w: '420', [key]: ownChange2(tool) });
      }
      expect(errors).toEqual([]);
    });
}

/* With the storage full, a size changed and refused, then another tab on the other page
   changes the depth, and the page comes back, reloaded or from the back-forward cache. It
   catches up the depth and keeps the size, still to be saved. Reloaded, the catch-up was
   counted from the design, so the size was taken for the drawer's and went back; from the
   cache, the reload it took lost that the size was refused, and the next save kept the
   drawer's old one. */
for (const tool of ['plates', 'bins']) for (const how of ['reloaded', 'shown again from the cache']) {
  test(`with storage full, a size changed on ${tool} outlives catching up another tab's depth, ${how}`,
    async ({ page, context }) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      await refuseSize(page);
      await inOtherTab(context, there, errors, (other) => H.setField(other, 'drawerD', '555'));

      if (how === 'reloaded') await page.reload();
      else await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await expect.poll(() => page.inputValue('#drawerD').catch(() => ''),
        { message: 'caught up with the other tab', timeout: 20000 }).toBe('555');
      await (tool === 'bins' ? binsReady : platesReady)(page);
      expect(await page.inputValue('#drawerW'), 'with the size changed').toBe('410');
      await settle(page);
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      await changeOwn(page, tool);
      const [, v, key] = ownChange(tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'with room again, the next change saves the size too', timeout: 20000 })
        .toMatchObject({ w: '410', d: '555', [key]: v });
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      expect(errors).toEqual([]);
    });
}

/* And handed over, onto a page whose own half another tab has moved on, and nothing else:
   the page there takes that half from the drawer (restore), and the reload that takes it
   lost that the size was refused, so the drawer's older size came back over it. */
for (const tool of ['plates', 'bins']) {
  test(`with storage full, a size changed on ${tool} is the size on the other page as it takes its half ` +
    'from the drawer', async ({ page, context }) => {
    const there = tool === 'plates' ? 'bins' : 'plates';
    const [field, v, key] = ownChange(there);
    await page.addInitScript(fullStorage);
    const errors = await kitchenOn(page, tool);
    await inOtherTab(context, there, errors, (other) => changeOwn(other, there));
    await refuseSize(page);
    await page.click(there === 'bins' ? '#navBins' : '#navPlates');
    for (const step of ['handed over', 'reloaded']) {
      if (step === 'reloaded') await page.reload();
      await expect.poll(() => page.inputValue('#' + field).catch(() => ''),
        { message: `${step}, with the other tab's change`, timeout: 20000 }).toBe(v);
      await (there === 'bins' ? binsReady : platesReady)(page);
      expect(await page.inputValue('#drawerW'), step).toBe('410');
      await settle(page);
    }
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    await changeOwn(page, there, ownChange2(there));
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'with room again, the next change saves the size too', timeout: 20000 })
      .toMatchObject({ w: '410', [key]: ownChange2(there) });
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    expect(errors).toEqual([]);
  });
}

/* A refused size handed over is saved on the other page once there is room, and then set
   back there, before Back to the page that made it. That page's address still says the
   size was refused, counted from the size the drawer has again, so it took the size for a
   change still to save, and its first save wrote it over the one set back, with nothing
   done on it. The refusal has landed since, so the page is a page of yours come back, and
   catches up with the drawer. The room comes, and the size is saved:
   - on the other page, by setting it back;
   - there, by a change of that page's own, before it is set back;
   - as the other page arrives, by the save it makes then;
   - before the hand-over, by the save this page makes as it leaves, after which its
     address's mark no longer says the size was refused. That one passes with no ids at
     all, and is here to keep it so. */
for (const tool of ['plates', 'bins']) {
  for (const [room, saved] of [['set back', 'there as it is set back'],
    ['a change first', 'there by a change first'], ['arriving', 'there as that page arrives'],
    ['before the hand-over', 'here as it leaves for that page']]) {
    test(`Back to a ${tool} page whose refused size was saved, then set back on the other page, ` +
      `is the size set back, saved ${saved}`, async ({ page }) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      await page.addInitScript(fullStorage);
      // room from the next page's first line, before it saves on arriving
      await page.addInitScript(() => {
        if (sessionStorage.getItem('roomNext') !== '1') return;
        sessionStorage.removeItem('roomNext');
        sessionStorage.setItem('full', '0');
      });
      const errors = await kitchenOn(page, tool);
      await refuseSize(page);
      if (room === 'before the hand-over') await page.evaluate(() => sessionStorage.setItem('full', '0'));
      if (room === 'arriving') await page.evaluate(() => sessionStorage.setItem('roomNext', '1'));
      await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      await (there === 'bins' ? binsReady : platesReady)(page);
      expect(await page.inputValue('#drawerW'), 'handed over').toBe('410');
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      if (room === 'a change first') await changeOwn(page, there);
      if (room !== 'set back') {
        await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
          { message: 'the size saved', timeout: 20000 }).toBe('410');
      }
      await H.setField(page, 'drawerW', '400');
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'set back there', timeout: 20000 }).toBe('400');
      await settle(page);

      await page.goBack();
      await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
        { message: 'Back, caught up', timeout: 20000 }).toBe('400');
      await (tool === 'bins' ? binsReady : platesReady)(page);
      await settle(page);
      expect((await stored(page)).Kitchen.w, 'the size set back stays').toBe('400');
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      expect(errors).toEqual([]);
    });
  }
}

/* A catch-up for a size the page already has: another tab set the size this page holds
   refused. Nothing on the page changes, so it is not reloaded, and the size is the
   drawer's from then on, not a change still to save. */
for (const tool of ['plates', 'bins']) {
  test(`a ${tool} page holding a refused size another tab has saved since is not reloaded to catch up`,
    async ({ page, context }) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      await refuseSize(page);
      await inOtherTab(context, there, errors, (other) => H.setField(other, 'drawerW', '410'));
      const stayed = await page.evaluate(() => {
        window.notReloaded = true;
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        return !!(history.state && history.state.drawerforge);   // catching up clears it to reload
      });
      expect(stayed, 'shown again from the cache, it stays').toBe(true);
      await settle(page);
      expect(await page.evaluate(() => window.notReloaded === true), 'not reloaded').toBe(true);
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      await changeOwn(page, tool);
      const [, v, key] = ownChange(tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'with room again, the next change saves', timeout: 20000 })
        .toMatchObject({ w: '410', [key]: v });
      expect(errors).toEqual([]);
    });
}

/* And its address's mark says the size is the drawer's too. Left saying the size was
   refused from the size before, a reload after another tab set the size back took the
   page's size for its own change still to save, and wrote it over the one set back once
   there was room. */
for (const tool of ['plates', 'bins']) {
  test(`a ${tool} page that caught up a refused size another tab saved, reloaded after that tab ` +
    'set it back, has the size set back', async ({ page, context }) => {
    const there = tool === 'plates' ? 'bins' : 'plates';
    await page.addInitScript(fullStorage);
    const errors = await kitchenOn(page, tool);
    await refuseSize(page);
    await inOtherTab(context, there, errors, (other) => H.setField(other, 'drawerW', '410'));
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await settle(page);
    await inOtherTab(context, there, errors, (other) => H.setField(other, 'drawerW', '400'));
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    await page.reload();
    await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
      { message: 'reloaded, caught up', timeout: 20000 }).toBe('400');
    await (tool === 'bins' ? binsReady : platesReady)(page);
    await settle(page);
    expect((await stored(page)).Kitchen.w, 'the size set back stays').toBe('400');
    expect(errors).toEqual([]);
  });
}

/* Two pages, each holding a change the drawer refused: the size here, then the depth on
   the other page it was handed over to. Back here, with room again, a change saves the
   size. Forward to the other page still has its depth to save: that save had only this
   page's change in it. With one id for the refusals of both pages, the save here counted
   the depth as landed too, and Forward showed the drawer's depth. */
for (const tool of ['plates', 'bins']) {
  test(`Forward to the page a ${tool} page handed its refused size to keeps a depth refused there, ` +
    'after the size is saved on Back', async ({ page }) => {
    const there = tool === 'plates' ? 'bins' : 'plates';
    const ready = (t) => (t === 'bins' ? binsReady : platesReady);
    await page.addInitScript(fullStorage);
    const errors = await kitchenOn(page, tool);
    await refuseSize(page);
    await page.click(there === 'bins' ? '#navBins' : '#navPlates');
    await ready(there)(page);
    expect(await page.inputValue('#drawerW'), 'handed over').toBe('410');
    await H.setField(page, 'drawerD', '510');
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await settle(page);

    await page.goBack();
    await ready(tool)(page);
    expect(await page.inputValue('#drawerW'), 'Back').toBe('410');
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    await changeOwn(page, tool);
    await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
      { message: 'the size saved here', timeout: 20000 }).toBe('410');
    await settle(page);

    await page.goForward();
    await ready(there)(page);
    await settle(page);
    expect(await page.inputValue('#drawerD'), 'the depth refused there').toBe('510');
    expect(await page.inputValue('#drawerW')).toBe('410');
    await changeOwn(page, there);
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'saved with the next change', timeout: 20000 }).toMatchObject({ w: '410', d: '510' });
    expect(errors).toEqual([]);
  });
}

/* And the size, saved on Back and then set back there, is not a change of the later page's.
   That page's own save as it arrived was refused too, so it holds a refusal of its own,
   still to save, with the size in what it arrived with. Counted from the first page's base,
   the size stayed its change, and Forward to it wrote the size back over the one set back. */
for (const tool of ['plates', 'bins']) {
  test(`Forward to the page a ${tool} page handed its refused size to has the size set back on Back ` +
    'since', async ({ page }) => {
    const there = tool === 'plates' ? 'bins' : 'plates';
    const ready = (t) => (t === 'bins' ? binsReady : platesReady);
    await page.addInitScript(fullStorage);
    const errors = await kitchenOn(page, tool);
    await refuseSize(page);
    await page.click(there === 'bins' ? '#navBins' : '#navPlates');
    await ready(there)(page);
    expect(await page.inputValue('#drawerW'), 'handed over').toBe('410');
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await settle(page);   // its save as it arrives, refused

    await page.goBack();
    await ready(tool)(page);
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    await changeOwn(page, tool);
    await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
      { message: 'the size saved here', timeout: 20000 }).toBe('410');
    await H.setField(page, 'drawerW', '400');
    await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
      { message: 'and set back', timeout: 20000 }).toBe('400');
    await settle(page);

    await page.goForward();
    await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
      { message: 'Forward, the size set back', timeout: 20000 }).toBe('400');
    await ready(there)(page);
    await changeOwn(page, there);
    const [, v, key] = ownChange(there);
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'the next change keeps it', timeout: 20000 }).toMatchObject({ w: '400', [key]: v });
    expect(errors).toEqual([]);
  });
}

/* And three hand-overs on, where the page Forward comes to arrived by a note holding the
   refusals of the pages before it: the note gives each its base. Counted from the first's,
   the size was that page's change again after it was saved and set back. The other pages
   on the way are reloaded to catch up, and the one of the first page's tool onto the
   drawer as it has that half now, so it is the fourth that tells. */
for (const tool of ['plates', 'bins']) {
  test(`Forward three hand-overs on from a ${tool} page has the refused size set back on Back since`,
    async ({ page }) => {
      test.setTimeout(120000);
      const there = tool === 'plates' ? 'bins' : 'plates';
      const ready = (t) => (t === 'bins' ? binsReady : platesReady);
      const full = (on) => page.evaluate((x) => sessionStorage.setItem('full', x ? '1' : '0'), on);
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      await refuseSize(page);
      for (const t of [there, tool, there]) {
        await page.click(t === 'bins' ? '#navBins' : '#navPlates');
        await ready(t)(page);
        await expect(page.locator('#drawerName'), 'its save refused').toHaveText('not saving · Kitchen');
        await settle(page);
      }
      for (const t of [tool, there, tool]) {
        await page.goBack();
        await ready(t)(page);
      }
      await full(false);
      await changeOwn(page, tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'the size saved here', timeout: 20000 }).toBe('410');
      await H.setField(page, 'drawerW', '400');
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'and set back', timeout: 20000 }).toBe('400');
      await settle(page);

      await full(true);
      for (const t of [there, tool, there]) {
        await page.goForward();
        await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
          { message: `Forward to ${t}, the size set back`, timeout: 20000 }).toBe('400');
        await ready(t)(page);
        await settle(page);
      }
      await full(false);
      await changeOwn(page, there);
      const [, v, key] = ownChange(there);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'the next change keeps it', timeout: 20000 }).toMatchObject({ w: '400', [key]: v });
      expect(errors).toEqual([]);
    });
}

/* A page holding a size the drawer refused, saved as another drawer, where a change is
   refused and then saved. Back to the page that made the size, still Kitchen's, keeps the
   size: it went into the other drawer, never Kitchen. The refusal in the other drawer
   took the id of Kitchen's, and its landing counted Kitchen's size as saved, so Back showed
   Kitchen's size from before. */
for (const tool of ['plates', 'bins']) {
  test(`Back to a ${tool} page whose refused size went on into another drawer keeps the size`,
    async ({ page }) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      const ready = (t) => (t === 'bins' ? binsReady : platesReady);
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      await refuseSize(page);
      await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      await ready(there)(page);
      expect(await page.inputValue('#drawerW'), 'handed over').toBe('410');
      await settle(page);   // its save as it arrives refused too, so the size never reaches Kitchen
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      await saveAs(page, 'Pantry');
      expect((await stored(page)).Kitchen.w, 'Kitchen as it was').toBe('400');
      await page.evaluate(() => sessionStorage.setItem('full', '1'));
      await changeOwn(page, there);
      await expect(page.locator('#drawerName')).toHaveText('not saving · Pantry');
      await settle(page);
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      await changeOwn(page, there, ownChange2(there));
      const [, , key] = ownChange(there);
      await expect.poll(() => stored(page).then((s) => s.Pantry),
        { message: 'saved into the other drawer', timeout: 20000 }).toMatchObject({ [key]: ownChange2(there) });
      await settle(page);

      await page.goBack();
      await ready(tool)(page);
      await settle(page);
      expect(await page.inputValue('#drawerW'), 'Back, the size kept').toBe('410');
      await changeOwn(page, tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'and saved into Kitchen, with room', timeout: 20000 }).toBe('410');
      expect(errors).toEqual([]);
    });
}

/* A long run of hand-overs with the storage full, each page's save as it arrives refused, so
   each holds a refusal of its own: more than the 32 ids a page keeps. The last page still
   counts the first page's size as a change, and saves it with room. Set back there, Back to
   the page before it, which holds the first id, has the size set back: the page that saved
   held the ids after it, with its change. Counted from the first id it kept, the last page
   took the size for none of its own, and with the first id still to land, Back to the page
   before wrote the size over the one set back. */
test('after more hand-overs than a page keeps ids for, a refused size is saved, and stays set back',
  async ({ page }) => {
    test.setTimeout(300000);
    await page.addInitScript(fullStorage);
    const errors = await kitchenOn(page, 'plates');
    await refuseSize(page);
    let tool = 'plates';
    for (let i = 0; i < 33; i += 1) {
      tool = tool === 'plates' ? 'bins' : 'plates';
      await page.click(tool === 'bins' ? '#navBins' : '#navPlates');
      await (tool === 'bins' ? binsReady : platesReady)(page);
      await expect(page.locator('#drawerName'), 'its save refused').toHaveText('not saving · Kitchen');
    }
    expect(await page.inputValue('#drawerW')).toBe('410');
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    await changeOwn(page, tool);
    await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
      { message: 'the size saved, with room', timeout: 20000 }).toBe('410');
    await H.setField(page, 'drawerW', '400');
    await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
      { message: 'and set back', timeout: 20000 }).toBe('400');
    await settle(page);

    const before = tool === 'plates' ? 'bins' : 'plates';
    await page.goBack();
    await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
      { message: 'Back, the size set back', timeout: 20000 }).toBe('400');
    await (before === 'bins' ? binsReady : platesReady)(page);
    await changeOwn(page, before);
    const [, v, key] = ownChange(before);
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'the next change keeps it', timeout: 20000 }).toMatchObject({ w: '400', [key]: v });
    expect(errors).toEqual([]);
  });

/* The refusals' ids are only what the page makes, however a record or the tab's note has
   them. A mark whose ids are not, landed in the tab's note as they are, is a refused size
   still to save, and so after the page's own refused save, reloaded again, with none of
   those ids, a long one among them, in its mark since. So is one whose bases are not lists
   and not one to an id, with far more ids landed than the tab keeps. No error, and with
   room the size is saved, and the tab keeps the last 128 landed. A base for each id is
   taken as it is: only the page's own code writes the address's mark. */
test('a refused size outlives refusal ids that are not what the page writes, and bases not one to an id',
  async ({ page }) => {
    await page.addInitScript(fullStorage);
    const errors = await kitchenOn(page, 'plates');
    await refuseSize(page);
    const reloaded = async (why) => {
      await page.reload();
      await platesReady(page);
      await settle(page);
      expect(await page.inputValue('#drawerW'), why).toBe('410');
      await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    };
    const spoil = (bad) => page.evaluate((bad) => {
      const st = history.state.drawerforge;
      const K = 'drawerforge:drawers:tab';
      const n = JSON.parse(sessionStorage.getItem(K) || '{}');
      if (bad === 'ids') {
        const rids = ['Zz', '__proto__', 5, null, 'z'.repeat(1000000)];
        history.replaceState({ drawerforge: { ...st, rids, bases: 'x' } }, '');
        n.landed = ['Zz', '__proto__', '5', 'null'];
      } else {
        history.replaceState({ drawerforge: { ...st, bases: [{}, 'x', [[1, 2]]] } }, '');
        n.landed = Array.from({ length: 100000 }, (_, i) => 'z' + i);
      }
      sessionStorage.setItem(K, JSON.stringify(n));
    }, bad);
    await spoil('ids');
    await reloaded('ids that are not');
    await reloaded('and again, after its own save refused');
    expect(await page.evaluate(() => JSON.stringify(history.state).length), 'its mark').toBeLessThan(10000);
    await spoil('bases');
    await reloaded('bases that are not');
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    await changeOwn(page, 'plates');
    await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
      { message: 'saved, with room', timeout: 20000 }).toBe('410');
    const landed = await page.evaluate(() => JSON.parse(sessionStorage.getItem('drawerforge:drawers:tab')).landed);
    expect(landed, 'the last 128 landed').toHaveLength(128);
    expect(errors).toEqual([]);
  });

/* A page holding a refused size from a mark with no ids, as one from before refusals had
   them, and a tab on the other page saves a depth. Reloaded, its catch-up cannot leave the note for its
   reload, so it stays put. Its first id counts from its own base, as the page does: made
   with the base caught up, a reload after took the page's depth from before for its own
   change, and saved it over the other tab's. */
test('a page whose catch-up cannot leave its note keeps another tab\'s depth once reloaded',
  async ({ page, context }) => {
    await page.addInitScript(fullStorage);
    await page.addInitScript(() => {   // and the tab's note refused, while the tab says so
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (this === window.sessionStorage && k === 'drawerforge:drawers:tab' &&
            sessionStorage.getItem('noteFull') === '1') throw new DOMException('full', 'QuotaExceededError');
        return write.apply(this, arguments);
      };
    });
    const errors = await kitchenOn(page, 'plates');
    await refuseSize(page);
    await page.evaluate(() => {
      const st = { ...history.state.drawerforge };
      delete st.rids;
      delete st.bases;
      history.replaceState({ drawerforge: st }, '');
    });
    await inOtherTab(context, 'bins', errors, (other) => H.setField(other, 'drawerD', '520'));
    await page.evaluate(() => sessionStorage.setItem('noteFull', '1'));
    await page.reload();
    await platesReady(page);
    await settle(page);
    expect(await page.inputValue('#drawerD'), 'stayed put').toBe('380');
    await changeOwn(page, 'plates');
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await settle(page);

    await page.evaluate(() => sessionStorage.setItem('noteFull', '0'));
    await page.reload();
    await expect.poll(() => page.inputValue('#drawerD').catch(() => ''),
      { message: 'reloaded, the other tab\'s depth', timeout: 20000 }).toBe('520');
    await platesReady(page);
    expect(await page.inputValue('#drawerW'), 'and the size refused here').toBe('410');
    await page.evaluate(() => sessionStorage.setItem('full', '0'));
    await changeOwn(page, 'plates', ownChange2('plates'));
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'saved with room', timeout: 20000 }).toMatchObject({ w: '410', d: '520' });
    expect(errors).toEqual([]);
  });

/* Back from the back-forward cache, for real: the page does not load again, and only its
   pageshow sees the return. The browser the tests are given has the cache turned off, and
   the headless shell it runs keeps nothing in it, so these launch the full Chromium build
   with the cache on. `run` gets a page in it, which counts each return from the cache. */
async function withCache(playwright, launchOptions, run) {
  const opts = { ...launchOptions, ignoreDefaultArgs: ['--disable-back-forward-cache'] };
  if (!opts.executablePath) opts.channel = 'chromium';
  const browser = await playwright.chromium.launch(opts);
  try {
    const context = await browser.newContext({ serviceWorkers: 'block',
      viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(watchSaves);   // a context of its own, so not the one from beforeEach
    const page = await context.newPage();
    await page.addInitScript(() => addEventListener('pageshow', (e) => {
      if (!e.persisted) return;
      sessionStorage.setItem('cached', String(Number(sessionStorage.getItem('cached') || 0) + 1));
    }));
    await run(page);
  } finally {
    await browser.close();
  }
}
// Back from the cache, or Forward: by the page's own history, as a return from it fires no load
async function backFromCache(page, forward) {
  const count = () => page.evaluate(() => Number(sessionStorage.getItem('cached') || 0)).catch(() => -1);
  const was = await count();
  await page.evaluate((f) => (f ? history.forward() : history.back()), !!forward);
  await expect.poll(count, { message: 'shown again from the cache', timeout: 20000 }).toBe(was + 1);
}

/* The size refused here is saved on the other page and set back there, as in the tests
   above, and the page comes Back from the cache. Its refusal has landed since, so it is a
   page of yours come back and catches up with the drawer. It took the size for a change of
   its own still to save, and saved it over the one set back at its next change. */
for (const tool of ['plates', 'bins']) {
  test(`Back from the cache to a ${tool} page whose refused size was saved, then set back on the ` +
    'other page, is the size set back', async ({ playwright, launchOptions }) => {
    await withCache(playwright, launchOptions, async (page) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      await refuseSize(page);
      await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      await (there === 'bins' ? binsReady : platesReady)(page);
      expect(await page.inputValue('#drawerW'), 'handed over').toBe('410');
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      await H.setField(page, 'drawerW', '400');
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'saved there, set back', timeout: 20000 }).toBe('400');
      await settle(page);

      await backFromCache(page);
      await expect.poll(() => page.inputValue('#drawerW').catch(() => ''),
        { message: 'Back, caught up', timeout: 20000 }).toBe('400');
      await (tool === 'bins' ? binsReady : platesReady)(page);
      await changeOwn(page, tool);
      const [, v, key] = ownChange(tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'the next change keeps the size set back', timeout: 20000 })
        .toMatchObject({ w: '400', [key]: v });
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      expect(errors).toEqual([]);
    });
  });
}

/* And when a change to the page's own half was refused with the size. The other page
   saves the size, not that change, so the page come Back from the cache still says it is
   not saving into the drawer, until its next change saves it. It said the drawer had its
   changes, while the drawer had its own half from before. */
for (const tool of ['plates', 'bins']) {
  test(`Back from the cache to a ${tool} page whose refused size was saved on the other page, but not ` +
    'its own refused change, still says it is not saving', async ({ playwright, launchOptions }) => {
    await withCache(playwright, launchOptions, async (page) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      const [field, v, key] = ownChange(tool);
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      const was = (await stored(page)).Kitchen[key];
      await page.evaluate(() => sessionStorage.setItem('full', '1'));
      await changeOwn(page, tool);
      await refuseSize(page);
      await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      await (there === 'bins' ? binsReady : platesReady)(page);
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      await changeOwn(page, there);
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'the size saved there', timeout: 20000 }).toBe('410');
      await settle(page);

      await backFromCache(page);
      await settle(page);
      await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
      expect(await page.inputValue('#' + field), 'its own change').toBe(v);
      expect((await stored(page)).Kitchen[key], 'not in the drawer').toBe(was);
      await H.setField(page, 'drawerD', '420');
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'saved with the next change', timeout: 20000 })
        .toMatchObject({ w: '410', d: '420', [key]: v });
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      expect(errors).toEqual([]);
    });
  });
}

/* A refusal made after the page came back from the cache is another, with an id of its own,
   counted from the page as it came back: its records so far went on with the hand-over, and
   the other page holds them. Under the id that page held, its save counted this page's later
   size as saved, and Back to it caught up with that page's. And with the first id landed,
   counted from that one's base, the size had moved on since, and was caught up the same. */
for (const tool of ['plates', 'bins']) {
  test(`Back from the cache to a ${tool} page keeps a size refused after the cache gave it back, ` +
    'once the other page saves the one before', async ({ playwright, launchOptions }) => {
    await withCache(playwright, launchOptions, async (page) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      await page.addInitScript(fullStorage);
      const errors = await kitchenOn(page, tool);
      await refuseSize(page);
      await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      await (there === 'bins' ? binsReady : platesReady)(page);
      await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
      await settle(page);

      await backFromCache(page);
      await H.setField(page, 'drawerW', '420');
      await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
      await settle(page);
      await backFromCache(page, true);
      await page.evaluate(() => sessionStorage.setItem('full', '0'));
      await changeOwn(page, there);
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'the size saved there', timeout: 20000 }).toBe('410');
      await settle(page);

      await backFromCache(page);
      await settle(page);
      expect(await page.inputValue('#drawerW'), 'the size refused here').toBe('420');
      await changeOwn(page, tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen.w),
        { message: 'saved with the next change', timeout: 20000 }).toBe('420');
      expect(errors).toEqual([]);
    });
  });
}

/* And from the cache after its drawer was deleted on the other page: it is not saved, and
   the bar says so, as it does loaded. It still named the drawer. */
for (const tool of ['plates', 'bins']) {
  test(`Back from the cache to a ${tool} page whose drawer was deleted on the other page says it is ` +
    'not saved', async ({ playwright, launchOptions }) => {
    await withCache(playwright, launchOptions, async (page) => {
      const there = tool === 'plates' ? 'bins' : 'plates';
      const errors = await kitchenOn(page, tool);
      await page.click(there === 'bins' ? '#navBins' : '#navPlates');
      await (there === 'bins' ? binsReady : platesReady)(page);
      await openDialog(page);
      await page.getByRole('button', { name: 'Delete Kitchen', exact: true }).click();
      await page.getByRole('button', { name: 'Really delete? Kitchen', exact: true }).click();
      await closeDialog(page);
      await expect(page.locator('#drawerName')).toHaveText('not saved');

      await backFromCache(page);
      await expect(page.locator('#drawerName')).toHaveText('not saved');
      expect(errors).toEqual([]);
    });
  });
}

/* Each page saves its whole half of the drawer, so one whose half is older than the
   drawer's would write it back: a reload of a tab after another tab of the same tool
   changed the drawer, or Back to a page of yours that a later page has moved on. Both
   come back as the drawer is now, and what the other page did stays done. */
test('a reload never writes an older half back over the drawer', async ({ page, context }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Kitchen');
  await settle(page);
  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(base);
  await platesReady(other);
  await expect(other.locator('#drawerName')).toHaveText('Kitchen');
  await other.selectOption('#connector', 'snap');
  await expect.poll(() => stored(page).then((s) => s.Kitchen.cn),
    { message: 'the other tab saved into the drawer', timeout: 20000 }).toBe('snap');

  await page.reload();
  await expect.poll(() => page.inputValue('#connector').catch(() => ''),
    { message: 'the connector the other tab set', timeout: 20000 }).toBe('snap');
  await platesReady(page);
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await settle(page);
  expect((await stored(page)).Kitchen.cn, 'and the drawer keeps it').toBe('snap');

  // the bins page: a bin the other tab added
  await toBins(page);
  await settle(page);
  await other.goto(base + 'bins/');
  await binsReady(other);
  await expect(other.locator('#drawerName')).toHaveText('Kitchen');
  await H.dragCells(other, [0, 0], [1, 1]);
  await expect.poll(() => stored(page).then((s) => s.Kitchen.bl || ''),
    { message: 'the other tab saved into the drawer', timeout: 20000 }).not.toBe('');
  await page.reload();
  await expect.poll(() => binCount(page).catch(() => -1),
    { message: 'the bin the other tab added', timeout: 20000 }).toBe(1);
  await binsReady(page);
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await settle(page);
  expect((await stored(page)).Kitchen.bl, 'and the drawer keeps it').not.toBe('');
  await other.close();

  // one tab: Back to a baseplates page older than the drawer
  await toPlates(page);
  await page.selectOption('#connector', 'hclip');
  await settle(page);
  await toBins(page);
  await settle(page);
  await page.goBack();
  await platesReady(page);
  await page.goBack();
  await binsReady(page);
  await page.goBack();
  await expect.poll(() => page.inputValue('#connector').catch(() => ''),
    { message: 'Back shows the drawer as it is now', timeout: 20000 }).toBe('hclip');
  await platesReady(page);
  await settle(page);
  expect((await stored(page)).Kitchen.cn, 'and the drawer keeps it').toBe('hclip');
  expect(errors).toEqual([]);
});

/* A link handed over from the other page is that link arriving, even onto a save that a
   drawer holds: it says so, and sets the layout it replaces aside, in both directions. */
test('someone\'s link taken to the other page still says it replaced your layout', async ({ page }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Kitchen');
  await toBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await settle(page);
  await toPlates(page);
  await settle(page);
  const key = (t, slot = '') => `drawerforge:${t}:v1${slot}`;
  const read = (k) => page.evaluate((k) => localStorage.getItem(k), k);
  const halves = { plates: await read(key('plates')), bins: await read(key('bins')) };

  // a link opened on the baseplates page and taken to the bins page, whose save is Kitchen's half
  await page.goto('about:blank');
  await openPlates(page, '#w=520&d=410&v=2');
  await toBins(page);
  await expect(page.locator('#setAside')).toBeVisible();
  await expect(page.locator('#putBack')).toBeVisible();
  expect(await read(key('bins', ':prev'))).toBe(halves.bins);

  // and the other way, onto Kitchen's half on the baseplates page, with its backup cleared
  await page.evaluate(([k, h, p]) => { localStorage.setItem(k, h); localStorage.removeItem(p); },
    [key('plates'), halves.plates, key('plates', ':prev')]);
  await page.goto('about:blank');
  await page.goto(base + 'bins/#w=500&d=400&cn=hclip&v=2');
  await binsReady(page);
  await toPlates(page);
  await expect(page.locator('#setAside')).toBeVisible();
  await expect(page.locator('#putBack')).toBeVisible();
  expect(await read(key('plates', ':prev'))).toBe(halves.plates);
  expect(errors).toEqual([]);
});

/* Back to an earlier page of your own, when the browser loads it again rather than keeping
   it — Playwright keeps none, and nor does a browser that has evicted it. Its address is
   older than the save, but it is still your page and not a link: no banner, nothing set
   aside, still the drawer and caught up with it, and the next trip is a hand-over too. */
test('Back to an earlier page of your own is not a link', async ({ page }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Kitchen');
  await toBins(page);
  await H.setField(page, 'drawerW', '450');
  await H.setField(page, 'drawerD', '400');
  await settle(page);
  await toPlates(page);
  await H.setField(page, 'drawerD', '410');
  await settle(page);
  await toBins(page);
  await settle(page);
  const before = await slots(page);

  await page.goBack();
  await platesReady(page);
  await page.goBack();
  await expect.poll(() => page.inputValue('#drawerD').catch(() => ''),
    { message: 'shown at the drawer\'s depth now', timeout: 20000 }).toBe('410');
  await binsReady(page);
  expect(page.url()).toMatch(/\/bins\//);
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await expect(page.locator('#setAside')).toBeHidden();
  await settle(page);

  await toPlates(page);
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await expect(page.locator('#setAside')).toBeHidden();
  await settle(page);
  expect(await slots(page), 'nothing was set aside').toEqual(before);
  expect((await stored(page)).Kitchen).toMatchObject({ w: '450', d: '410' });
  expect(errors).toEqual([]);
});

/* The same with no drawer saved. Going back is what you asked for, but the later layout
   is only in this browser's save, and the first change on the earlier page would write
   over it. So it goes aside, the page says so, and Put back brings it back. On both
   pages, and in a second tab reloaded on an address the first tab has moved on from. */
test('Back to an earlier layout with nothing saved sets the later one aside', async ({ page, context }) => {
  const errors = await openPlates(page);
  const key = (t, slot = '') => `drawerforge:${t}:v1${slot}`;
  const read = (p, k) => p.evaluate((k) => localStorage.getItem(k), k);
  const wentBack = async (p) => {
    await expect(p.locator('#setAside')).toBeVisible();
    await expect(p.locator('#setAsideMsg')).toContainText('went back to an earlier layout');
    await expect(p.locator('#putBack')).toBeVisible();
  };

  await H.setField(page, 'drawerW', '500');
  await page.selectOption('#connector', 'snap');
  await settle(page);
  await toBins(page);
  await settle(page);
  await toPlates(page);
  await H.setField(page, 'drawerW', '600');
  await page.selectOption('#connector', 'hclip');
  await settle(page);
  const later = await read(page, key('plates'));
  await page.goBack();
  await binsReady(page);
  await expect(page.locator('#setAside'), 'the bins page has not moved on').toBeHidden();
  await page.goBack();
  await expect.poll(() => page.inputValue('#connector').catch(() => ''),
    { message: 'Back shows the earlier layout', timeout: 20000 }).toBe('snap');
  await platesReady(page);
  await wentBack(page);
  expect(await read(page, key('plates', ':prev'))).toBe(later);
  await Promise.all([page.waitForEvent('load'), page.click('#putBack')]);
  await platesReady(page);
  expect(await page.inputValue('#connector'), 'Put back brings the later one back').toBe('hclip');
  await settle(page);
  expect(await read(page, key('plates'))).toBe(later);

  // the bins page
  await toBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await settle(page);
  await toPlates(page);
  await settle(page);
  await toBins(page);
  await H.dragCells(page, [3, 0], [4, 1]);
  await settle(page);
  expect(await binCount(page)).toBe(2);
  const laterBins = await read(page, key('bins'));
  await page.goBack();
  await platesReady(page);
  await expect(page.locator('#setAside'), 'the baseplates page has not moved on').toBeHidden();
  await page.goBack();
  await expect.poll(() => binCount(page).catch(() => -1),
    { message: 'Back shows the earlier layout', timeout: 20000 }).toBe(1);
  await binsReady(page);
  await wentBack(page);
  expect(await read(page, key('bins', ':prev'))).toBe(laterBins);

  // a second tab on an older address, reloaded after the first tab moved on
  await toPlates(page);
  await settle(page);
  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(base);
  await platesReady(other);
  await settle(other);
  await page.selectOption('#connector', 'puzzle');
  await settle(page);
  const newer = await read(page, key('plates'));
  await other.reload();
  await platesReady(other);
  await wentBack(other);
  expect(await read(other, key('plates', ':prev'))).toBe(newer);
  await other.close();
  expect(errors).toEqual([]);
});

/* Put back after someone's link, then Back to the link's page: that is the link replacing
   your layout again, not a page of your own. It says so, sets your layout aside again,
   and the link's settings stay the link's. */
test('Back to a link after Put back is still that link', async ({ page }) => {
  const errors = await openPlates(page);
  const key = (t, slot = '') => `drawerforge:${t}:v1${slot}`;
  const read = (k) => page.evaluate((k) => localStorage.getItem(k), k);
  const linkAgain = async () => {
    await expect(page.locator('#setAside')).toBeVisible();
    await expect(page.locator('#setAsideMsg')).toHaveText('This link replaced the layout you had here.');
    await expect(page.locator('#putBack')).toBeVisible();
  };

  await page.selectOption('#connector', 'snap');
  await settle(page);
  const mine = await read(key('plates'));
  await page.goto('about:blank');
  await openPlates(page, '#w=520&d=410&cn=hclip&v=2');
  await linkAgain();
  await settle(page);
  await Promise.all([page.waitForEvent('load'), page.click('#putBack')]);
  await platesReady(page);
  expect(await page.inputValue('#connector')).toBe('snap');
  await settle(page);
  await page.goBack();
  await expect.poll(() => page.inputValue('#connector').catch(() => ''),
    { message: 'Back shows the link', timeout: 20000 }).toBe('hclip');
  await platesReady(page);
  await linkAgain();
  expect(await read(key('plates', ':prev'))).toBe(mine);
  expect(await read(key('plates', ':linked')), 'the link is still a link').toContain('cn=hclip');

  // the bins page
  await page.goto('about:blank');
  await page.goto(base + 'bins/');
  await binsReady(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await settle(page);
  const mineBins = await read(key('bins'));
  await page.goto('about:blank');
  await page.goto(base + 'bins/#w=500&d=400&bl=0-0-2-2-3_3-0-2-2-3&v=2');
  await binsReady(page);
  await linkAgain();
  await settle(page);
  await Promise.all([page.waitForEvent('load'), page.click('#putBack')]);
  await binsReady(page);
  expect(await binCount(page)).toBe(1);
  await settle(page);
  await page.goBack();
  await expect.poll(() => binCount(page).catch(() => -1),
    { message: 'Back shows the link', timeout: 20000 }).toBe(2);
  await binsReady(page);
  await linkAgain();
  expect(await read(key('bins', ':prev'))).toBe(mineBins);
  expect(await read(key('bins', ':linked')), 'the link is still a link').toContain('bl=');
  expect(errors).toEqual([]);
});

/* A page you went Back to carries the other tool's settings as they were when it was
   written, before you changed them over there. Taking it to the other page by the header
   link brings that page up as the drawer has it, not with those older settings: they
   were saved into the drawer in place of yours, and the bins were gone. Both ways. */
test('Back, then the header link, brings the other page up as the drawer has it', async ({ page }) => {
  const errors = await openPlates(page);
  await page.selectOption('#connector', 'snap');
  await settle(page);
  await saveAs(page, 'Kitchen');
  await settle(page);
  await toBins(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  await H.setField(page, 'gap', '6');
  await expect.poll(() => stored(page).then((s) => s.Kitchen.bgap),
    { message: 'the bins saved into the drawer', timeout: 20000 }).toBe('6');
  const bins = (await stored(page)).Kitchen.bl;

  await page.goBack();
  await platesReady(page);
  await toBins(page);
  await expect.poll(() => binCount(page).catch(() => -1),
    { message: 'the bin placed before going Back', timeout: 20000 }).toBe(1);
  await binsReady(page);
  expect(await page.inputValue('#gap')).toBe('6');
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await expect(page.locator('#setAside')).toBeHidden();
  await settle(page);
  expect((await stored(page)).Kitchen, 'and the drawer keeps them').toMatchObject({ bl: bins, bgap: '6' });

  // the other way: a bins page you went Back to, taken to the baseplates page
  await toPlates(page);
  await page.selectOption('#connector', 'hclip');
  await expect.poll(() => stored(page).then((s) => s.Kitchen.cn),
    { message: 'the connector saved into the drawer', timeout: 20000 }).toBe('hclip');
  await page.goBack();
  await binsReady(page);
  await toPlates(page);
  await expect.poll(() => page.inputValue('#connector').catch(() => ''),
    { message: 'the connector set before going Back', timeout: 20000 }).toBe('hclip');
  await platesReady(page);
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await expect(page.locator('#setAside')).toBeHidden();
  await settle(page);
  expect((await stored(page)).Kitchen, 'and the drawer keeps it').toMatchObject({ cn: 'hclip', bl: bins });
  expect(errors).toEqual([]);
});

/* With the browser's storage full, a change reaches the drawer nowhere: the page's
   address holds it. Reloaded, gone Back to, or carried to the other page and back by the
   header links, the page came up with the drawer's older half instead, and the change
   was gone. The junk fills storage to the last byte, so a save that grows the drawer is
   refused. */
const fillStorage = (page) => page.evaluate(() => {
  let i = 0;
  for (let size = 1 << 20; size >= 1; size >>= 1) {
    const s = 'x'.repeat(size);
    for (;;) { try { localStorage.setItem('junk' + i++, s); } catch (err) { break; } }
  }
});
/* Kitchen saved on `tool`, storage filled, and then a change that would grow the drawer,
   so the browser refuses it: the address is the one copy of it. */
async function changeWithStorageFull(page, tool) {
  const errors = await openPlates(page);
  if (tool === 'bins') { await toBins(page); await H.dragCells(page, [0, 0], [1, 1]); }
  await settle(page);
  await saveAs(page, 'Kitchen');
  await settle(page);
  await fillStorage(page);
  if (tool === 'bins') await H.dragCells(page, [2, 0], [3, 1]);
  else await page.selectOption('#connector', 'puzzlekey');
  await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
  return errors;
}
/* The change is on screen, and the page's first save after it landed, past any reload,
   was refused: the change is still too big for the storage. */
async function stillThere(page, tool, how) {
  await expect(page.locator('#drawerName'), `${how}: the change, refused again`)
    .toHaveText('not saving · Kitchen');
  if (tool === 'bins') expect(await binCount(page), how).toBe(2);
  else expect(await page.inputValue('#connector'), how).toBe('puzzlekey');
  await expect(page.locator('#setAside'), how).toBeHidden();
}
for (const tool of ['bins', 'plates']) {
  const ready = tool === 'bins' ? binsReady : platesReady;
  test(`with storage full, a change on ${tool} is still there after the trip to the other page`,
    async ({ page }) => {
      const errors = await changeWithStorageFull(page, tool);
      if (tool === 'bins') { await toPlates(page); await toBins(page); }
      else { await toBins(page); await toPlates(page); }
      await stillThere(page, tool, 'there and back');
      // the drawer was not told the page has a half it could not save, so this is no Back
      await page.reload();
      await ready(page);
      await stillThere(page, tool, 'there and back, then reload');
      expect(errors).toEqual([]);
    });
  test(`with storage full, a change on ${tool} is still there after a reload`, async ({ page }) => {
    const errors = await changeWithStorageFull(page, tool);
    await page.reload();
    await ready(page);
    await stillThere(page, tool, 'reload');
    expect(errors).toEqual([]);
  });
  test(`with storage full, a change on ${tool} is still there after going Back to it`, async ({ page }) => {
    const errors = await changeWithStorageFull(page, tool);
    if (tool === 'bins') await toPlates(page); else await toBins(page);
    await page.goBack();
    await ready(page);
    await stillThere(page, tool, 'Back');
    expect(errors).toEqual([]);
  });
  test(`with storage full, a change on ${tool} is still there when Back brings it from the cache`,
    async ({ page }) => {
      const errors = await changeWithStorageFull(page, tool);
      // the back-forward cache shows the page again without loading it
      const stayed = await page.evaluate(() => {
        dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        return !!(history.state && history.state.drawerforge);   // reopening clears it to reload
      });
      expect(stayed, 'the page stays as it is').toBe(true);
      await stillThere(page, tool, 'Back from the cache');
      expect(errors).toEqual([]);
    });
}

/* Two tabs of one tool on one drawer. The first changes a setting, and the second puts
   it back, so the drawer holds the very save the first tab had before its change. A
   reload of the first tab, or its page coming back from the back-forward cache, still
   finds the drawer moved on, and comes up as the drawer has it. The address's mark used
   to name the save before its own, so the reload took the drawer as not moved on, kept
   its change, and its first save wrote it back over the other tab's. */
for (const tool of ['bins', 'plates']) {
  const ready = tool === 'bins' ? binsReady : platesReady;
  const [field, key, older, newer] = tool === 'bins' ? ['gap', 'bgap', '6', '7']
    : ['connector', 'cn', 'dovetail', 'hclip'];
  const set = (p, v) => (tool === 'bins' ? H.setField(p, field, v) : p.selectOption('#' + field, v));
  for (const cache of [false, true]) {
    test(`a ${tool} tab ${cache ? 'shown again from the back-forward cache' : 'reloaded'} after ` +
      'another tab put the drawer back to an earlier save', async ({ page, context }) => {
      const errors = await openPlates(page);
      if (tool === 'bins') await toBins(page);
      await set(page, older);
      await settle(page);
      await saveAs(page, 'Kitchen');
      await set(page, newer);
      await expect.poll(() => stored(page).then((s) => s.Kitchen[key]),
        { message: 'the first tab\'s change saved', timeout: 20000 }).toBe(newer);

      const other = await context.newPage();
      other.on('pageerror', (e) => errors.push(String(e)));
      await other.goto(base + (tool === 'bins' ? 'bins/' : ''));
      await ready(other);
      await expect(other.locator('#drawerName')).toHaveText('Kitchen');
      await set(other, older);
      await expect.poll(() => stored(other).then((s) => s.Kitchen[key]),
        { message: 'the second tab put it back', timeout: 20000 }).toBe(older);

      if (cache) {
        await Promise.all([page.waitForEvent('load'), page.evaluate(() =>
          dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))]);
      } else await page.reload();
      await expect.poll(() => page.inputValue('#' + field).catch(() => ''),
        { message: 'the drawer as the other tab left it', timeout: 20000 }).toBe(older);
      await ready(page);
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      await expect(page.locator('#setAside')).toBeHidden();
      await settle(page);
      expect((await stored(page)).Kitchen[key], 'and the drawer keeps it').toBe(older);
      expect(errors).toEqual([]);
    });
  }
}

/* Two tabs of one tool on one drawer, and the second changes a setting. The first,
   still showing the drawer as it was and with no change of its own, goes to the other
   page and back. Leaving, it saved its older half over the second tab's change, and
   then the second tab's reload, or its page from the back-forward cache, came up on that
   older half: the change was gone everywhere. A page with nothing new writes nothing
   back, and the first tab comes back with the drawer as the second left it. */
for (const tool of ['bins', 'plates']) {
  const ready = tool === 'bins' ? binsReady : platesReady;
  const [field, key, older, newer] = tool === 'bins' ? ['gap', 'bgap', '6', '7']
    : ['connector', 'cn', 'dovetail', 'hclip'];
  const set = (p, v) => (tool === 'bins' ? H.setField(p, field, v) : p.selectOption('#' + field, v));
  for (const cache of [false, true]) {
    test(`a ${tool} tab with nothing new going to the other page keeps another tab's change` +
      (cache ? ', from the back-forward cache' : ''), async ({ page, context }) => {
      const errors = await openPlates(page);
      if (tool === 'bins') await toBins(page);
      await set(page, older);
      await settle(page);
      await saveAs(page, 'Kitchen');
      await settle(page);

      const other = await context.newPage();
      other.on('pageerror', (e) => errors.push(String(e)));
      await other.goto(base + (tool === 'bins' ? 'bins/' : ''));
      await ready(other);
      await expect(other.locator('#drawerName')).toHaveText('Kitchen');
      await set(other, newer);
      await expect.poll(() => stored(other).then((s) => s.Kitchen[key]),
        { message: 'the second tab\'s change saved', timeout: 20000 }).toBe(newer);

      // the first tab still shows the older value, and goes across and back
      expect(await page.inputValue('#' + field)).toBe(older);
      if (tool === 'bins') await toPlates(page); else await toBins(page);
      if (!cache) {
        // a visit to the page it left, with no link, opens the drawer as the second tab left it
        const third = await context.newPage();
        third.on('pageerror', (e) => errors.push(String(e)));
        await third.goto(base + (tool === 'bins' ? 'bins/' : ''));
        await ready(third);
        await expect(third.locator('#drawerName')).toHaveText('Kitchen');
        expect(await third.inputValue('#' + field), 'a visit after it left').toBe(newer);
        await third.close();
      }
      if (tool === 'bins') await toBins(page); else await toPlates(page);
      await expect.poll(() => page.inputValue('#' + field).catch(() => ''),
        { message: 'the first tab comes back with the drawer as it is', timeout: 20000 }).toBe(newer);
      await ready(page);
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      await expect(page.locator('#setAside')).toBeHidden();
      await settle(page);
      expect((await stored(page)).Kitchen[key], 'the drawer keeps the change').toBe(newer);

      if (cache) {
        await other.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      } else await other.reload();
      await expect.poll(() => other.inputValue('#' + field).catch(() => ''),
        { message: 'the second tab still has its change', timeout: 20000 }).toBe(newer);
      await ready(other);
      await expect(other.locator('#drawerName')).toHaveText('Kitchen');
      await settle(other);
      expect((await stored(other)).Kitchen[key], 'and so does the drawer').toBe(newer);
      expect(errors).toEqual([]);
    });
  }
}

/* The same, with the first tab holding someone's link that it saved as the drawer and has
   not changed. Its trip to the other page carries the link's settings, and the hand-over
   back wrote this tool's half as it carried it, older than the drawer's, over the second
   tab's change. A reload of it came back unsaved on the older half: its address is
   marked as the link's, not the tab's own, and that mark was not taken for the drawer. */
for (const tool of ['bins', 'plates']) {
  const ready = tool === 'bins' ? binsReady : platesReady;
  const [field, key, older, newer] = tool === 'bins' ? ['gap', 'bgap', '6', '7']
    : ['connector', 'cn', 'dovetail', 'hclip'];
  const set = (p, v) => (tool === 'bins' ? H.setField(p, field, v) : p.selectOption('#' + field, v));
  for (const how of ['going to the other page', 'reloaded']) test(`a ${tool} tab holding a link, ` +
    `with nothing new, ${how} keeps another tab's change`, async ({ page, context }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(base + (tool === 'bins' ? 'bins/' : '') + `#w=520&d=410&${key}=${older}&v=2`);
    await ready(page);
    await expect(page.locator('#' + field)).toHaveValue(older);
    await saveAs(page, 'Kitchen');
    await settle(page);
    if (how === 'reloaded') {
      // reloaded once since, so its address is marked as the link's again by the next save
      await page.reload();
      await ready(page);
      await settle(page);
    }

    const other = await context.newPage();
    other.on('pageerror', (e) => errors.push(String(e)));
    await other.goto(base + (tool === 'bins' ? 'bins/' : ''));
    await ready(other);
    await expect(other.locator('#drawerName')).toHaveText('Kitchen');
    await set(other, newer);
    await expect.poll(() => stored(other).then((s) => s.Kitchen[key]),
      { message: 'the second tab\'s change saved', timeout: 20000 }).toBe(newer);

    expect(await page.inputValue('#' + field)).toBe(older);
    if (how === 'reloaded') await page.reload();
    else if (tool === 'bins') { await toPlates(page); await toBins(page); }
    else { await toBins(page); await toPlates(page); }
    await expect.poll(() => page.inputValue('#' + field).catch(() => ''),
      { message: 'the first tab comes back with the drawer as it is', timeout: 20000 }).toBe(newer);
    await ready(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    expect(await page.inputValue('#drawerW'), 'the link\'s settings are still there').toBe('520');
    await settle(page);
    expect((await stored(page)).Kitchen[key], 'the drawer keeps the change').toBe(newer);

    await other.reload();
    await ready(other);
    await expect(other.locator('#drawerName')).toHaveText('Kitchen');
    expect(await other.inputValue('#' + field), 'the second tab still has its change').toBe(newer);
    expect(errors).toEqual([]);
  });
}

/* Two tabs of one tool on one drawer: a tab you left open, and the one you are working in.
   Each page wrote its whole half of the drawer on every save, so the older tab's save put
   back every setting of that half it had not seen change, and the other tab's change was
   gone from the drawer without a word. A page now writes only the settings it changed, as
   it already did for the drawer's size, and keeps the rest as stored. Having saved, the
   older tab is behind the drawer in the settings it kept. It says so and offers to show
   both, but is not reloaded under you: that took a number you were halfway through typing. */
// a second change to a page's own half, in a different setting from ownChange's
const ownOther = (tool) => (tool === 'bins' ? ['drawerH', '90', 'dh'] : ['alignX', 'end', 'ax']);
const setOwn = (p, tool, field, v) => (tool === 'bins' ? H.setField(p, field, v)
  : p.selectOption('#' + field, v));
// how many pages this tab has loaded, to tell a reload from none
const countLoads = () => sessionStorage.setItem('loads', String(Number(sessionStorage.getItem('loads') || 0) + 1));
const loads = (page) => page.evaluate(() => Number(sessionStorage.getItem('loads') || 0)).catch(() => -1);
// a second tab of `tool` on Kitchen, left open
async function secondTab(context, tool, errors) {
  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(String(e)));
  await other.addInitScript(countLoads);
  await other.goto(base + (tool === 'bins' ? 'bins/' : ''));
  await (tool === 'bins' ? binsReady : platesReady)(other);
  await expect(other.locator('#drawerName')).toHaveText('Kitchen');
  await settle(other);
  return other;
}
const news = (page) => page.locator('#drawerNews');
const across = (tool) => (tool === 'bins' ? toPlates : toBins);
const home = (tool) => (tool === 'bins' ? toBins : toPlates);

for (const tool of ['plates', 'bins']) {
  test(`two ${tool} tabs changing different settings of one drawer both keep their change`,
    async ({ page, context }) => {
      const ready = tool === 'bins' ? binsReady : platesReady;
      const errors = await kitchenOn(page, tool);
      const other = await secondTab(context, tool, errors);
      const [field, v, key] = ownChange(tool);
      const [field2, v2, key2] = ownOther(tool);

      await changeOwn(page, tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen[key]),
        { message: 'this tab\'s change is saved', timeout: 20000 }).toBe(v);
      expect(await other.inputValue('#' + field), 'the other tab has not seen it').not.toBe(v);

      const n = await loads(other);
      await setOwn(other, tool, field2, v2);
      await expect.poll(() => stored(page).then((s) => s.Kitchen),
        { message: 'the drawer keeps both changes', timeout: 20000 })
        .toMatchObject({ [key]: v, [key2]: v2 });
      await expect(news(other)).toBeVisible();
      await expect(news(other)).toContainText('changed in another tab');
      await expect(news(other)).toContainText('only its own');
      await other.waitForTimeout(1500);
      expect(await loads(other), 'the tab you are working in is not reloaded under you').toBe(n);
      expect(await other.inputValue('#' + field), 'so it still shows its own copy').not.toBe(v);
      expect(await other.inputValue('#' + field2)).toBe(v2);

      await other.click('#drawerNewsShow');
      await expect.poll(() => other.inputValue('#' + field).catch(() => ''),
        { message: 'asked to, it shows the other tab\'s change', timeout: 20000 }).toBe(v);
      await ready(other);
      expect(await other.inputValue('#' + field2), 'and keeps its own').toBe(v2);
      await expect(other.locator('#drawerName')).toHaveText('Kitchen');
      await expect(news(other)).toBeHidden();
      await expect(other.locator('#setAside')).toBeHidden();
      await settle(other);
      expect((await stored(page)).Kitchen, 'and nothing after undoes either')
        .toMatchObject({ [key]: v, [key2]: v2 });
      await expect(news(page), 'the tab that saved first has nothing to say').toBeHidden();
      expect(errors).toEqual([]);
    });
}

/* The bins page keeps every bin under one setting, so a bin placed in one tab is a change to
   that setting, and a gap changed in the other tab is not: both stay. */
test('a bin placed in one tab and the gap changed in another are both kept', async ({ page, context }) => {
  const errors = await kitchenOn(page, 'bins');
  const other = await secondTab(context, 'bins', errors);
  await H.dragCells(page, [0, 0], [1, 1]);
  await expect.poll(() => stored(page).then((s) => s.Kitchen.bl || ''),
    { message: 'the bin is saved', timeout: 20000 }).not.toBe('');
  const bl = (await stored(page)).Kitchen.bl;
  expect(await binCount(other), 'the other tab has not seen it').toBe(0);

  await H.setField(other, 'gap', '4');
  await expect.poll(() => stored(page).then((s) => s.Kitchen),
    { message: 'the drawer keeps the bin and the gap', timeout: 20000 }).toMatchObject({ bl, bgap: '4' });
  await expect(news(other)).toContainText('only its own');
  expect(await binCount(other), 'not shown until asked').toBe(0);
  await other.click('#drawerNewsShow');
  await expect.poll(() => binCount(other).catch(() => -1),
    { message: 'shown both, the other tab has the bin', timeout: 20000 }).toBe(1);
  await binsReady(other);
  expect(await other.inputValue('#gap')).toBe('4');
  await settle(other);
  expect((await stored(page)).Kitchen).toMatchObject({ bl, bgap: '4' });
  expect(errors).toEqual([]);
});

/* And when the older tab's change is the last thing it does before going to the other
   page: the save it makes as it leaves keeps the other tab's change, and coming back the
   page shows the drawer, both changes in it, rather than the older copy it carried across.
   Nothing is set aside: the page's save in this browser is the drawer's design, not the
   older copy, which no drawer holds. Kept as the older copy, coming back set it aside and
   offered to put it back, the other tab's change undone; and a visit to the site later,
   with no address, came back to it unsaved, no longer in the drawer. */
for (const tool of ['plates', 'bins']) {
  const ready = tool === 'bins' ? binsReady : platesReady;
  async function crossStraightAfter(page, context) {
    const errors = await kitchenOn(page, tool);
    const other = await secondTab(context, tool, errors);
    const [, v, key] = ownChange(tool);
    const [field2, v2, key2] = ownOther(tool);
    await changeOwn(page, tool);
    await expect.poll(() => stored(page).then((s) => s.Kitchen[key]),
      { message: 'this tab\'s change is saved', timeout: 20000 }).toBe(v);
    // inside the save's wait, so the save is the one made on the way out
    await setOwn(other, tool, field2, v2);
    await across(tool)(other);
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'the drawer keeps both changes', timeout: 20000 }).toMatchObject({ [key]: v, [key2]: v2 });
    await settle(other);
    return { errors, other };
  }
  test(`a ${tool} tab that goes to the other page straight after its change comes back with both tabs' changes`,
    async ({ page, context }) => {
      const { errors, other } = await crossStraightAfter(page, context);
      const [field, v, key] = ownChange(tool);
      const [field2, v2, key2] = ownOther(tool);
      await home(tool)(other);
      await expect.poll(() => other.inputValue('#' + field).catch(() => ''),
        { message: 'back on this page, the other tab\'s change is there', timeout: 20000 }).toBe(v);
      await ready(other);
      expect(await other.inputValue('#' + field2), 'with its own').toBe(v2);
      await expect(other.locator('#drawerName')).toHaveText('Kitchen');
      await expect(other.locator('#setAside'), 'and nothing set aside').toBeHidden();
      await settle(other);
      expect((await stored(page)).Kitchen).toMatchObject({ [key]: v, [key2]: v2 });
      expect(errors).toEqual([]);
    });
  test(`after a ${tool} tab's save kept another tab's change, a visit with no address is still the drawer`,
    async ({ page, context }) => {
      const { errors, other } = await crossStraightAfter(page, context);
      const [field, v] = ownChange(tool);
      const [field2, v2] = ownOther(tool);
      await page.close();
      await other.close();
      const third = await context.newPage();
      third.on('pageerror', (e) => errors.push(String(e)));
      await third.goto(base + (tool === 'bins' ? 'bins/' : ''));
      await ready(third);
      await expect(third.locator('#drawerName')).toHaveText('Kitchen');
      expect(await third.inputValue('#' + field)).toBe(v);
      expect(await third.inputValue('#' + field2)).toBe(v2);
      expect(errors).toEqual([]);
    });
}

/* Typing into the older tab: a pause between two keystrokes long enough for the save to
   run on the first is when the save finds the other tab's change. The page says so, and
   is not reloaded, so the second keystroke lands and is the value kept. Saving again keeps
   the same change again, which is nothing new: the page does not say it again. */
test('an older bins tab keeps a number typed in two keystrokes across its save', async ({ page, context }) => {
  const errors = await kitchenOn(page, 'bins');
  const other = await secondTab(context, 'bins', errors);
  await H.setField(page, 'drawerH', '90');
  await expect.poll(() => stored(page).then((s) => s.Kitchen.dh),
    { message: 'this tab\'s change is saved', timeout: 20000 }).toBe('90');
  const n = await loads(other);
  const type = (v) => other.evaluate((v) => {
    const e = document.getElementById('gap');
    e.focus(); e.value = v;
    e.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);
  await type('4');
  await other.waitForTimeout(470);   // past the 180 ms read, inside the 400 ms save after it
  await type('4.5');
  await expect.poll(() => stored(page).then((s) => s.Kitchen),
    { message: 'both keystrokes and the other tab\'s change are kept', timeout: 20000 })
    .toMatchObject({ bgap: '4.5', dh: '90' });
  expect(await loads(other), 'not reloaded').toBe(n);
  expect(await other.inputValue('#gap')).toBe('4.5');
  await expect(news(other)).toContainText('only its own');
  await other.click('#drawerNewsOk');
  await expect(news(other)).toBeHidden();
  await H.setField(other, 'gap', '5');
  await expect.poll(() => stored(page).then((s) => s.Kitchen.bgap),
    { message: 'a later change saves as well', timeout: 20000 }).toBe('5');
  await settle(other);
  await expect(news(other), 'with nothing new to say').toBeHidden();
  expect((await stored(page)).Kitchen.dh).toBe('90');
  expect(errors).toEqual([]);
});

/* Both tabs change the same setting. One of the two values has to go: the later save
   wins, as it does for the drawer's size, and the tab that made it says that the other
   tab had changed it too. */
for (const tool of ['plates', 'bins']) {
  test(`two ${tool} tabs changing the same setting keep the later change, and that tab says so`,
    async ({ page, context }) => {
      const errors = await kitchenOn(page, tool);
      const other = await secondTab(context, tool, errors);
      const [field, v, key] = ownChange(tool);
      const later = ownChange2(tool);

      await changeOwn(page, tool);
      await expect.poll(() => stored(page).then((s) => s.Kitchen[key]),
        { message: 'this tab\'s change is saved', timeout: 20000 }).toBe(v);
      await changeOwn(other, tool, later);
      await expect.poll(() => stored(page).then((s) => s.Kitchen[key]),
        { message: 'the later change is the one kept', timeout: 20000 }).toBe(later);
      await expect(news(other)).toBeVisible();
      await expect(news(other)).toContainText('changed in another tab');
      await expect(news(other)).toContainText('same');
      await expect(other.locator('#drawerNewsShow'), 'it shows the drawer already').toBeHidden();
      expect(await other.inputValue('#' + field)).toBe(later);
      await expect(other.locator('#drawerName')).toHaveText('Kitchen');
      await settle(other);
      expect((await stored(page)).Kitchen[key]).toBe(later);
      expect(errors).toEqual([]);
    });
}

/* And after the tab has said it kept the other tab's changes without showing them, a
   setting of those that you then change in it, still seeing the old value, writes over the
   other tab's: that is said too, though the same kept changes are not said again. */
for (const tool of ['plates', 'bins']) {
  test(`a ${tool} tab that changes a setting the other tab changed, after saying it kept that tab's ` +
    'changes, says so', async ({ page, context }) => {
    const errors = await kitchenOn(page, tool);
    const other = await secondTab(context, tool, errors);
    const [field, v, key] = ownChange(tool);
    const later = ownChange2(tool);
    // two changes in this tab, so one is still kept from it after the other is written over
    await changeOwn(page, tool);
    if (tool === 'bins') await H.setField(page, 'drawerH', '90');
    else await page.selectOption('#alignY', 'end');
    const kept = tool === 'bins' ? { dh: '90' } : { ay: 'end' };
    await expect.poll(() => stored(page).then((s) => s.Kitchen),
      { message: 'this tab\'s changes are saved', timeout: 20000 }).toMatchObject({ [key]: v, ...kept });

    if (tool === 'bins') await H.dragCells(other, [0, 0], [1, 1]);
    else await other.selectOption('#alignX', 'end');
    await expect(news(other)).toContainText('only its own');
    await other.click('#drawerNewsOk');
    await expect(news(other)).toBeHidden();
    expect(await other.inputValue('#' + field), 'the other tab still shows the old value').not.toBe(v);

    await changeOwn(other, tool, later);
    await expect.poll(() => stored(page).then((s) => s.Kitchen[key]),
      { message: 'the later change is the one kept', timeout: 20000 }).toBe(later);
    await expect(news(other)).toBeVisible();
    await expect(news(other)).toContainText('same');
    expect((await stored(page)).Kitchen).toMatchObject(kept);
    expect(errors).toEqual([]);
  });
}

/* A tab left open on the drawer while another tab changes it is behind the drawer. It is
   not reloaded under you while you are looking at it, but when you come back to it, which
   the browser tells a page by showing it again or, for a window beside the other, by
   bringing it to the front, it catches up before you change anything, and says why it
   changed. Its own half changed in the other tab, or the drawer's size changed on the
   other page in another tab. */
const comeBack = {
  shown: (p) => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
  focused: (p) => p.evaluate(() => window.dispatchEvent(new FocusEvent('focus'))),
};
for (const tool of ['plates', 'bins']) for (const what of ['its own settings', 'the drawer size']) {
  for (const how of what === 'its own settings' ? ['shown', 'focused'] : ['shown']) {
    test(`a ${tool} tab you come back to (${how}) after another tab changed ${what} catches up`,
      async ({ page, context }) => {
        const ready = tool === 'bins' ? binsReady : platesReady;
        const there = what === 'the drawer size' ? (tool === 'bins' ? 'plates' : 'bins') : tool;
        const errors = await kitchenOn(page, tool);
        const other = await secondTab(context, there, errors);
        const [field, v, key] = what === 'the drawer size' ? ['drawerW', '420', 'w'] : ownChange(tool);
        if (what === 'the drawer size') await H.setField(other, 'drawerW', '420');
        else await changeOwn(other, tool);
        await expect.poll(() => stored(page).then((s) => s.Kitchen[key]),
          { message: 'the other tab\'s change is saved', timeout: 20000 }).toBe(v);
        expect(await page.inputValue('#' + field), 'shown all along, this tab is as it was').not.toBe(v);

        await comeBack[how](page);
        await expect.poll(() => page.inputValue('#' + field).catch(() => ''),
          { message: 'come back to, it catches up', timeout: 20000 }).toBe(v);
        await ready(page);
        await expect(page.locator('#drawerName')).toHaveText('Kitchen');
        await expect(news(page)).toContainText('changed in another tab');
        await expect(page.locator('#setAside')).toBeHidden();
        await settle(page);
        expect((await stored(page)).Kitchen[key]).toBe(v);
        expect(errors).toEqual([]);
      });
  }
}

/* Not with the drawers dialog open, though: closing the file picker of an import gives the
   window its focus back while the file is still being read, and a name half typed there
   would go too. It catches up the next time it is come back to. */
test('a tab come back to with the drawers dialog open waits until it is closed', async ({ page, context }) => {
  const errors = await kitchenOn(page, 'plates');
  const other = await secondTab(context, 'plates', errors);
  await changeOwn(other, 'plates');
  await expect.poll(() => stored(page).then((s) => s.Kitchen.cn),
    { message: 'the other tab\'s change is saved', timeout: 20000 }).toBe('hclip');
  await page.addInitScript(countLoads);
  await page.click('#drawersBtn');
  await expect(dialog(page)).toBeVisible();
  await page.fill('#drawersNewName', 'Gar');
  await comeBack.focused(page);
  await page.waitForTimeout(1500);
  await expect(dialog(page)).toBeVisible();
  expect(await page.inputValue('#drawersNewName'), 'the name half typed is still there').toBe('Gar');
  expect(await page.inputValue('#connector')).not.toBe('hclip');
  await page.click('#drawersClose');
  await comeBack.focused(page);
  await expect.poll(() => page.inputValue('#connector').catch(() => ''),
    { message: 'closed and come back to, it catches up', timeout: 20000 }).toBe('hclip');
  await platesReady(page);
  expect(errors).toEqual([]);
});

/* And a tab on its own, come back to, has nothing to catch up with: no reload, nothing
   said, whether it arrived by hand-over or has saved since. */
for (const tool of ['plates', 'bins']) {
  test(`a ${tool} tab on its own, come back to, stays as it is`, async ({ page }) => {
    await page.addInitScript(countLoads);
    const errors = await kitchenOn(page, tool);
    const n = await loads(page);
    for (const how of ['shown', 'focused']) await comeBack[how](page);
    await page.waitForTimeout(1500);
    expect(await loads(page), 'arrived by hand-over').toBe(n);
    await changeOwn(page, tool);
    await settle(page);
    for (const how of ['shown', 'focused']) await comeBack[how](page);
    await page.waitForTimeout(1500);
    expect(await loads(page), 'saved since').toBe(n);
    await expect(news(page)).toBeHidden();
    expect(errors).toEqual([]);
  });
}

/* Back from the cache in one tab, past a later page of the same tab that saved into the
   drawer: the page catches up, as it always has (pageshow), and says nothing about another
   tab, since there was none. Chromium shows the page again before pageshow runs, and left
   to that as well, the catch-up for coming back said "changed in another tab". */
test('Back from the cache past a later page of this tab says nothing of another tab',
  async ({ playwright, launchOptions }) => {
    await withCache(playwright, launchOptions, async (page) => {
      const errors = await kitchenOn(page, 'plates');
      await toBins(page);
      await toPlates(page);
      await page.selectOption('#connector', 'hclip');
      await settle(page);
      const count = () => page.evaluate(() => Number(sessionStorage.getItem('cached') || 0)).catch(() => -1);
      const was = await count();
      await page.evaluate(() => history.go(-2));
      await expect.poll(count, { message: 'shown again from the cache', timeout: 20000 }).toBe(was + 1);
      await expect.poll(() => page.inputValue('#connector').catch(() => ''),
        { message: 'it catches up with the later page', timeout: 20000 }).toBe('hclip');
      await platesReady(page);
      await expect(page.locator('#drawerName')).toHaveText('Kitchen');
      await page.waitForTimeout(1000);
      await expect(news(page)).toBeHidden();
      expect(errors).toEqual([]);
    });
  });

test('export, clear the browser, import: the same design comes back', async ({ page }) => {
  const errors = await openPlates(page);
  await H.setField(page, 'drawerW', '412');
  await page.selectOption('#connector', 'hclip');
  await page.locator('#splitSeg button[data-v="staggered"]').click();
  await saveAs(page, 'Workbench');
  await toBins(page);
  await H.dragCells(page, [0, 0], [2, 1]);
  await settle(page);
  const binsDesign = await design(page);
  await toPlates(page);
  await settle(page);
  const platesDesign = await design(page);
  expect(platesDesign, 'the bins half rides along in the baseplates design').toContain('bl=');

  await openDialog(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#drawersExport')]);
  expect(dl.suggestedFilename()).toBe('drawerforge-workbench.json');
  const text = fs.readFileSync(await dl.path(), 'utf8');
  const file = JSON.parse(text);
  expect(file).toMatchObject({ drawerforge: 'drawerforge-drawers', version: 1 });
  expect(file.drawers.map((d) => d.name)).toEqual(['Workbench']);
  expect(file.drawers[0].design, 'readable settings, not a link string').toMatchObject(
    { w: '412', cn: 'hclip', sp: 'staggered' });
  expect(text.length, 'a small file').toBeLessThan(20000);

  // a different device, as far as this page can tell
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await openPlates(page);
  expect(await page.inputValue('#drawerW')).toBe('306');
  await openDialog(page);
  expect(await listed(page)).toEqual([]);

  await page.setInputFiles('#drawersImport',
    { name: 'workbench.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(page.locator('#drawersMsg')).toContainText('Added “Workbench”');
  await expect(page.locator('#drawersMsg')).toHaveClass(/ok/);
  expect(await listed(page)).toEqual(['Workbench']);
  // an import adds to the list; it does not replace what is on screen by itself
  expect(await page.inputValue('#drawerW')).toBe('306');
  await closeDialog(page);

  await openDrawer(page, 'Workbench', platesReady);
  expect(await design(page), 'the baseplates design, byte for byte').toBe(platesDesign);
  await toBins(page);
  expect(await design(page), 'and the bins design, byte for byte').toBe(binsDesign);
  expect(errors).toEqual([]);
});

test('every drawer in one file, and importing it twice keeps both copies apart', async ({ page }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Drawer 10');
  await saveAs(page, 'Drawer 2');
  await H.setField(page, 'drawerW', '350');     // into Drawer 2, the one now open
  await settle(page);

  await openDialog(page);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#drawersExportAll')]);
  const text = fs.readFileSync(await dl.path(), 'utf8');
  const file = JSON.parse(text);
  expect(file.drawers.map((d) => d.name), 'in the order the list shows them').toEqual(['Drawer 2', 'Drawer 10']);
  expect(file.drawers.map((d) => d.design.w)).toEqual(['350', '306']);

  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await openPlates(page);
  await openDialog(page);
  const load = () => page.setInputFiles('#drawersImport',
    { name: 'all.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await load();
  await expect(page.locator('#drawersMsg')).toContainText('Added 2 drawers');
  expect(await listed(page)).toEqual(['Drawer 2', 'Drawer 10']);
  // the same file again: nothing is overwritten, and the copies are named apart
  await load();
  await expect(page.locator('#drawersMsg')).toContainText('“Drawer 2 (2)”');
  expect(await listed(page)).toEqual(['Drawer 2', 'Drawer 2 (2)', 'Drawer 10', 'Drawer 10 (2)']);
  expect(errors).toEqual([]);
});

/* The bins page used to take a drawer width of 0, so a drawer could be saved that the
   importer refuses. Written into "every drawer", it made the whole file refuse to import.
   The page holds a typed 0 to its 1 mm floor now, so the drawer is stored here as the
   older page saved it. */
test('a drawer that would not import is left out of an export, and does not spoil a file',
  async ({ page }) => {
    const errors = await openPlates(page);
    await saveAs(page, 'Good');
    await toBins(page);
    await saveAs(page, 'Zero');
    await H.setField(page, 'drawerW', '0');
    await settle(page);
    expect((await stored(page)).Zero.w).toBe('1');
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('drawerforge:drawers:v1'));
      const d = s.drawers.find((x) => x.name === 'Zero');
      d.hash = d.hash.replace(/(^|&)w=[^&]*/, '$1w=0');
      localStorage.setItem('drawerforge:drawers:v1', JSON.stringify(s));
    });
    expect((await stored(page)).Zero.w).toBe('0');

    await openDialog(page);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#drawersExportAll')]);
    const file = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    expect(file.drawers.map((d) => d.name)).toEqual(['Good']);
    await expect(page.locator('#drawersMsg')).toHaveClass(/bad/);
    await expect(page.locator('#drawersMsg')).toContainText('“Zero” has no drawer width');

    // on its own, the open drawer is not exported at all, and the message says why
    let downloaded = false;
    page.on('download', () => { downloaded = true; });
    await page.evaluate(() => { document.getElementById('drawersMsg').textContent = ''; });
    await page.click('#drawersExport');
    await expect(page.locator('#drawersMsg')).toContainText('“Zero” has no drawer width');
    await page.waitForTimeout(300);
    expect(downloaded).toBe(false);

    // a file with a bad drawer in the middle, as an older export could have written
    const text = JSON.stringify({ drawerforge: 'drawerforge-drawers', version: 1, drawers: [
      { name: 'Shelf', design: { w: '300', d: '200' } },
      { name: 'Broken', design: { w: '0', d: '380' } },
      { name: 'Rack', design: { w: '250', d: '250' } }] });
    await page.setInputFiles('#drawersImport',
      { name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await expect(page.locator('#drawersMsg')).toContainText('Added 2 drawers: “Shelf”, “Rack”');
    await expect(page.locator('#drawersMsg')).toContainText('“Broken” (drawer 2 in that file)');
    expect(await listed(page)).toEqual(['Good', 'Rack', 'Shelf', 'Zero']);
    expect(errors).toEqual([]);
  });

/* The file is untrusted input. Each of these is refused with a message, and the proof
   that "changes nothing" is that the stored list and the design on screen are the same
   strings afterwards as before. */
test('a malformed design file is refused with a message and changes nothing', async ({ page }) => {
  const errors = await openPlates(page);
  await H.setField(page, 'drawerW', '420');
  await saveAs(page, 'Shed');
  await settle(page);
  const stored = () => page.evaluate(() => localStorage.getItem('drawerforge:drawers:v1'));
  const before = { store: await stored(), design: await design(page) };

  const ok = { drawerforge: 'drawerforge-drawers', version: 1 };
  const one = (d) => JSON.stringify(Object.assign({}, ok, { drawers: [d] }));
  const BAD = [
    ['not JSON', '{ "drawerforge": "drawerforge-drawers", '],
    ['some other JSON', JSON.stringify({ name: 'Shed', w: 400 })],
    ['a newer version', JSON.stringify(Object.assign({}, ok, { version: 7, drawers: [] }))],
    ['no drawers', JSON.stringify(Object.assign({}, ok, { drawers: [] }))],
    ['no name', one({ design: { w: '300', d: '300' } })],
    ['no size', one({ name: 'Box', design: { cn: 'hclip' } })],
    ['a key that is not a setting', '{"drawerforge":"drawerforge-drawers","version":1,' +
      '"drawers":[{"name":"Box","design":{"w":"300","d":"300","__proto__":{"x":1}}}]}'],
    ['a value that is not a value', one({ name: 'Box', design: { w: '300', d: '300', bl: { x: 1 } } })],
    ['a value far too long', one({ name: 'Box', design: { w: '300', d: '300', bl: 'x'.repeat(300000) } })],
    ['bin notes that are not notes', one({ name: 'Box', design: { w: '300', d: '300', bnotes: '[[1]]' } })],
  ];
  await openDialog(page);
  for (const [what, body] of BAD) {
    await page.setInputFiles('#drawersImport',
      { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(body) });
    await expect(page.locator('#drawersMsg'), what).toHaveClass(/bad/);
    await expect(page.locator('#drawersMsg'), what).not.toBeEmpty();
    expect(await stored(), `${what}: the stored drawers are untouched`).toBe(before.store);
    expect(await listed(page), what).toEqual(['Shed']);
    // reset the message so the next case cannot pass on this one's
    await page.evaluate(() => { const m = document.getElementById('drawersMsg'); m.className = ''; m.textContent = ''; });
  }
  // a file too big to be a design file is refused before it is even read
  await page.setInputFiles('#drawersImport',
    { name: 'huge.json', mimeType: 'application/json', buffer: Buffer.alloc(6 * 1024 * 1024, 32) });
  await expect(page.locator('#drawersMsg')).toHaveClass(/bad/);
  await expect(page.locator('#drawersMsg')).toContainText('larger than a design file');
  expect(await stored()).toBe(before.store);
  expect(await design(page)).toBe(before.design);
  await expect(page.locator('#drawerName')).toHaveText('Shed');

  /* And a well-formed file is still data, not markup: a name that is HTML is shown as the
     characters it is, and nothing in it runs. */
  const sneaky = '<img src=x onerror="window.__ran=1">';
  await page.setInputFiles('#drawersImport', { name: 'ok.json', mimeType: 'application/json',
    buffer: Buffer.from(one({ name: sneaky, design: { w: '300', d: '200' } })) });
  await expect(page.locator('#drawersMsg')).toHaveClass(/ok/);
  expect((await listed(page)).sort()).toEqual(['Shed', sneaky].sort());
  expect(await page.locator('#drawersDlg img').count()).toBe(0);
  expect(await page.evaluate(() => window.__ran)).toBeUndefined();
  expect(errors).toEqual([]);
});

/* A bin's note is text someone typed, and the bins page lists it in a table it builds as
   markup. From a design file, or a link, a note with markup in it is shown as the
   characters it is. */
test('a bin note from a design file is shown on the bins page as the text it is', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + 'bins/');
  await binsReady(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  const note = '<img src=x onerror=__r=1>';
  const settings = await page.evaluate((note) => {
    const o = descriptor();
    o.bnotes = JSON.stringify([[note]]);
    return Object.fromEntries(DRAWERS.parsePairs(encodeDesc(o)));
  }, note);
  const file = JSON.stringify({ drawerforge: 'drawerforge-drawers', version: 1,
                                drawers: [{ name: 'Noted', design: settings }] });

  await openDialog(page);
  await page.setInputFiles('#drawersImport',
    { name: 'noted.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await expect(page.locator('#drawersMsg')).toHaveClass(/ok/);
  // the bin drawn above is not saved, so opening asks first
  await page.getByRole('button', { name: 'Open Noted', exact: true }).click();
  await Promise.all([page.waitForEvent('load'),
    page.getByRole('button', { name: 'Open anyway: Noted', exact: true }).click()]);
  await binsReady(page);
  await expect(page.locator('#drawerName')).toHaveText('Noted');
  await expect(page.locator('#typeRows .tnote')).toHaveText(note);
  expect(await page.locator('#typeRows img').count()).toBe(0);
  expect(await page.evaluate(() => typeof __r)).toBe('undefined');
  expect(errors).toEqual([]);
});

/* A note in the link that is not a note at all used to stop the map's labels drawing. */
test('bin notes in a link that are not notes are left out, and the page still draws', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + 'bins/');
  await binsReady(page);
  await H.dragCells(page, [0, 0], [1, 1]);
  const hash = await page.evaluate(() => { const o = descriptor(); o.bnotes = '[[1]]'; return encodeDesc(o); });
  await page.goto('about:blank');
  await page.goto(base + 'bins/#' + hash);
  await binsReady(page);
  expect(await binCount(page)).toBe(1);
  expect(await page.evaluate(() => B()[0].note || '')).toBe('');
  expect(errors).toEqual([]);
});

/* Which drawer a page saves into is decided by whether this browser wrote the design it
   arrived with. "Whichever was open last" would save a shared link from someone else into
   your drawer, and Start fresh would overwrite it with the defaults. */
test('a shared link or a fresh start never writes over the drawer you had open', async ({ page }) => {
  const errors = await openPlates(page);
  await H.setField(page, 'drawerW', '400');
  await saveAs(page, 'Kitchen');
  await settle(page);

  // someone else's link: shown, but not saved into Kitchen
  await page.goto('about:blank');
  await openPlates(page, '#w=333&d=444&v=2');
  await expect(page.locator('#drawerName')).toHaveText('not saved');
  expect(await page.inputValue('#drawerW')).toBe('333');
  await H.setField(page, 'drawerD', '450');
  await settle(page);

  // a reload of that link stays unsaved too, rather than finding its way into Kitchen
  await page.reload();
  await platesReady(page);
  await expect(page.locator('#drawerName')).toHaveText('not saved');

  // opening Kitchen over an unsaved design takes two presses, and says why
  await openDialog(page);
  await page.getByRole('button', { name: 'Open Kitchen', exact: true }).click();
  await expect(page.locator('#drawersMsg')).toContainText('replaces it');
  expect(await page.inputValue('#drawerW'), 'the first press only warns').toBe('333');
  await Promise.all([page.waitForEvent('load'),
    page.getByRole('button', { name: 'Open anyway: Kitchen', exact: true }).click()]);
  await platesReady(page);
  expect(await page.inputValue('#drawerW'), 'Kitchen is as it was saved').toBe('400');
  expect(await page.inputValue('#drawerD')).toBe('380');
  await settle(page);

  /* The bare site restores this browser's last layout, which is Kitchen's, so it is still
     Kitchen — and Start fresh from there leaves Kitchen alone. */
  await page.goto('about:blank');
  await openPlates(page);
  await expect(page.locator('#restored')).toBeVisible();
  await expect(page.locator('#drawerName')).toHaveText('Kitchen');
  await Promise.all([page.waitForEvent('load'), page.click('#startFresh')]);
  await platesReady(page);
  await expect(page.locator('#drawerName')).toHaveText('not saved');
  await settle(page);                           // the fresh page has saved its defaults
  await openDrawer(page, 'Kitchen', platesReady);
  expect(await page.inputValue('#drawerW')).toBe('400');
  expect(errors).toEqual([]);
});

/* Two drawers can hold one design, and so share a fingerprint: a backup saved from the
   drawer on screen, or a row of placeholders saved straight from the defaults. Opening
   one used to attach the page to whichever of them was saved last, so the next edit went
   into the other. */
test('opening a drawer saves into that drawer, even when another holds the same design',
  async ({ page }) => {
    const errors = await openPlates(page);
    await H.setField(page, 'drawerW', '400');
    await saveAs(page, 'Kitchen');
    await saveAs(page, 'Kitchen backup');       // the same design, and saved last
    await settle(page);
    await openDrawer(page, 'Kitchen', platesReady);
    await H.setField(page, 'drawerW', '450');
    await settle(page);
    let all = await stored(page);
    expect([all.Kitchen.w, all['Kitchen backup'].w], 'the edit went into Kitchen').toEqual(['450', '400']);
    await page.reload();
    await platesReady(page);
    await expect(page.locator('#drawerName'), 'and a reload stays on it').toHaveText('Kitchen');

    // placeholders: three drawers saved from the defaults, before any of them is measured
    await page.evaluate(() => localStorage.clear());
    await page.goto('about:blank');
    await openPlates(page);
    for (const n of ['Drawer 1', 'Drawer 2', 'Drawer 3']) await saveAs(page, n);
    await settle(page);
    await openDrawer(page, 'Drawer 1', platesReady);
    await H.setField(page, 'drawerD', '420');
    await settle(page);
    all = await stored(page);
    expect([1, 2, 3].map((n) => all[`Drawer ${n}`].d)).toEqual(['420', '380', '380']);

    /* A fresh start shows the defaults, which are exactly what Drawers 2 and 3 hold. It is
       still not a drawer, and a reload of it does not quietly become one. */
    await page.goto('about:blank');
    await openPlates(page);
    await Promise.all([page.waitForEvent('load'), page.click('#startFresh')]);
    await platesReady(page);
    await settle(page);
    await page.reload();
    await platesReady(page);
    await expect(page.locator('#drawerName')).toHaveText('not saved');
    await H.setField(page, 'drawerW', '500');
    await settle(page);
    all = await stored(page);
    expect([1, 2, 3].map((n) => all[`Drawer ${n}`].w), 'no placeholder took the edit')
      .toEqual(['306', '306', '306']);
    expect(errors).toEqual([]);
  });

/* The dialog says changes save into the open drawer as you work, so a save the browser
   refuses (a full quota, say) is said on the bar and in the dialog, not swallowed. */
test('a save into the open drawer that the browser refuses is said, until one goes through',
  async ({ page }) => {
    const errors = await openPlates(page);
    await saveAs(page, 'Kitchen');
    await page.evaluate(() => {
      const real = Storage.prototype.setItem;
      window.__realSetItem = real;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'drawerforge:drawers:v1') throw new DOMException('full', 'QuotaExceededError');
        return real.call(this, k, v);
      };
    });
    await H.setField(page, 'drawerD', '390');
    await settle(page);
    await expect(page.locator('#drawerName')).toHaveText('not saving · Kitchen');
    await expect(page.locator('#drawersBtn')).toHaveAttribute('aria-label', /could not be saved/);
    await openDialog(page);
    await expect(page.locator('#drawersNow')).toContainText('could not be saved into it');
    await closeDialog(page);

    await page.evaluate(() => { Storage.prototype.setItem = window.__realSetItem; });
    await H.setField(page, 'drawerD', '395');
    await settle(page);
    await expect(page.locator('#drawerName')).toHaveText('Kitchen');
    expect((await stored(page)).Kitchen.d).toBe('395');
    expect(errors).toEqual([]);
  });

test('rename and delete, each from the list', async ({ page }) => {
  const errors = await openPlates(page);
  await saveAs(page, 'Top');
  await H.setField(page, 'drawerW', '360');
  await saveAs(page, 'Bottom');

  await openDialog(page);
  await page.getByRole('button', { name: 'Rename Top', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'New name for Top' })).toBeFocused();
  // a name already in use is refused rather than making two drawers nobody can tell apart
  await page.keyboard.press('Control+a');
  await page.keyboard.type('bottom');
  await page.keyboard.press('Enter');
  await expect(page.locator('#drawersMsg')).toContainText('already have a drawer');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Top drawer');
  await page.keyboard.press('Enter');
  expect(await listed(page)).toEqual(['Bottom', 'Top drawer']);
  // Escape abandons a rename without closing the dialog
  await page.getByRole('button', { name: 'Rename Bottom', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeVisible();
  expect(await listed(page)).toEqual(['Bottom', 'Top drawer']);

  // delete takes two presses; deleting the open drawer leaves its design on screen, unsaved
  await page.getByRole('button', { name: 'Delete Bottom', exact: true }).click();
  expect(await listed(page), 'the first press only asks').toEqual(['Bottom', 'Top drawer']);
  await page.getByRole('button', { name: 'Really delete? Bottom', exact: true }).click();
  expect(await listed(page)).toEqual(['Top drawer']);
  await expect(page.locator('#drawerName')).toHaveText('not saved');
  expect(await page.inputValue('#drawerW')).toBe('360');

  await page.reload();
  await platesReady(page);
  await openDialog(page);
  expect(await listed(page)).toEqual(['Top drawer']);
  expect(errors).toEqual([]);
});
