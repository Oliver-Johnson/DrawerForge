/* The wait for a rebuild, held to a rebuild that is late.
 *
 * The baseplates page starts a rebuild 260 ms after the last change, and for that long the
 * piece table still says "4 ready" about the design before it. Specs that waited for
 * "ready" straight after a change (a11y.spec.js, keys.spec.js) read the old build, or the
 * moment half way through the new one, whenever the machine was slow enough to put the
 * rebuild past the 250 ms setField sleeps. Here the rebuild is made 1.5 s late on purpose,
 * so the race is lost every time instead of now and then, and a helper that returns on the
 * old build fails these cases whatever the machine is doing.
 */
'use strict';
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const set = window.setTimeout;
    window.setTimeout = function (fn, ms, ...rest) {
      return set.call(this, fn, ms === 260 ? 1500 : ms, ...rest);   // the rebuild's debounce
    };
  });
});

const facts = (page) => page.evaluate(() => ({
  token: buildToken, plan: printPlan !== null, tail: document.getElementById('pieceTail').textContent,
  nx: layout.nx,
}));

test('rebuilt returns only once the change has been rebuilt', async ({ page }) => {
  await H.openPlates(page);
  const was = await facts(page);
  await H.rebuilt(page, () => page.evaluate(() => {
    const e = document.getElementById('connector');
    e.value = 'hclip';
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  }));
  const now = await facts(page);
  expect(now.token, 'a build began after the change').toBeGreaterThan(was.token);
  expect(now.plan, 'and it finished, with a print plan').toBe(true);
  expect(await page.locator('#three').getAttribute('aria-label')).toMatch(/H-clips/);
});

test('setFields makes every change, then waits for the rebuild of all of them', async ({ page }) => {
  await H.openPlates(page);
  const was = await facts(page);
  // two changes that leave the same pieces, so the old build still says "ready" meanwhile
  await H.setFields(page, { connector: 'bowtie', keyMount: 'wall' });
  const now = await facts(page);
  expect(now.token, 'a build began after the changes').toBeGreaterThan(was.token);
  expect(now.plan).toBe(true);
  expect(await page.evaluate(() => [state.connector, state.keyMount]), 'both fields were set')
    .toEqual(['bowtie', 'wall']);
  expect(await page.evaluate(() => Object.keys(builds).length === layout.pieces.length),
    'every piece is built').toBe(true);
  expect(await page.locator('#three').getAttribute('aria-label')).toMatch(/bowtie/i);
});

test('a change the page refuses to build is waited for as refused, not as ready', async ({ page }) => {
  await H.openPlates(page);
  const was = await facts(page);
  await H.setFields(page, { drawerW: 9999, drawerD: 9999 }, { refused: true });
  const now = await facts(page);
  expect(now.token, 'the rebuild began and stopped at the checks').toBeGreaterThan(was.token);
  expect(now.tail).toMatch(/not building/);
  expect(now.plan, 'and the old print plan is gone').toBe(false);
});
