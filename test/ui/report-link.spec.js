/* "Report a problem with this design", in the footer of both tools.
 *
 * Someone who finds a fault should be one click from a bug form that already holds the
 * design they were looking at: the whole design lives in the address, and a report without
 * it cannot be reproduced. The link is built by the page and makes no request of its own.
 * It goes to GitHub only when the visitor follows it, and the visitor presses Submit
 * there, so what it carries is theirs to read first.
 *
 * What these pin down:
 *   - the link opens the bug form that is in the repository, and the field it fills
 *     is that form's own (a form renamed or a field re-id'd would leave a link that
 *     opens an empty form without anyone noticing),
 *   - it carries the design as it is NOW, not as it was at load: the tools write their
 *     address with replaceState, which fires no hashchange, so the link has to be read
 *     when it is used,
 *   - an address too long for GitHub falls back to the plain form instead of a 414,
 *   - nothing is requested until the link is followed, and prose pages have no such link.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');

test.use({ serviceWorkers: 'block' });
let site;
test.beforeAll(async () => { site = await H.serveRoot(); });
test.afterAll(() => site.close());

const FORM = 'https://github.com/Oliver-Johnson/DrawerForge/issues/new?template=bug_report.yml';
const TOOLS = [
  { name: 'Baseplates', path: '', canonical: 'https://drawerforge.co.uk/' },
  { name: 'Bins', path: 'bins/', canonical: 'https://drawerforge.co.uk/bins/' },
];

async function open(page, tool) {
  await page.goto(site.base + tool.path);
  await page.waitForFunction(() => !!document.getElementById('reportLink'), null, { timeout: 20000 });
}
const hrefOf = (page) => page.evaluate(() => {
  const a = document.getElementById('reportLink');
  a.dispatchEvent(new Event('mouseover', { bubbles: true }));   // what a hover does
  return a.href;
});
const layoutOf = (href) => new URL(href).searchParams.get('layout');

/* The page reads the form's name and the field's id from here, so a rename in the form
   shows up in this suite instead of as a link that quietly opens a blank form. */
test('the form the link opens, and the field it fills, are the repository\'s own', () => {
  const form = fs.readFileSync(path.join(H.ROOT, '.github', 'ISSUE_TEMPLATE', 'bug_report.yml'), 'utf8');
  expect(new URL(FORM).searchParams.get('template')).toBe('bug_report.yml');
  expect(form).toMatch(/^\s+id: layout$/m);
});

for (const tool of TOOLS) {
  test(`${tool.name}: with no design yet the link opens the plain bug form`, async ({ page }) => {
    await open(page, tool);
    expect(await hrefOf(page)).toBe(FORM);
  });

  test(`${tool.name}: the link carries the design as it is now, and only on request`,
    async ({ page }) => {
      const asked = [];
      page.on('request', (r) => asked.push(r.url()));
      await open(page, tool);
      await H.setField(page, 'drawerW', '378');
      await expect.poll(() => page.evaluate(() => location.hash),
        { message: 'the page writes the design into its address' }).toMatch(/378/);
      let design = await page.evaluate(() => location.hash);

      let href = await hrefOf(page);
      expect(href.startsWith(FORM + '&layout=')).toBe(true);
      // the address a visitor to the real site would have, whatever this page is served from
      expect(layoutOf(href)).toBe(tool.canonical + design);

      /* replaceState again, as a later edit does: no hashchange, and the link must follow. */
      await H.setField(page, 'drawerW', '412');
      await expect.poll(() => page.evaluate(() => location.hash),
        { message: 'the page writes the new design into its address' }).toMatch(/412/);
      design = await page.evaluate(() => location.hash);
      href = await hrefOf(page);
      expect(layoutOf(href)).toBe(tool.canonical + design);

      // following it reads the link at that moment, whatever the pointer did before
      await page.evaluate(() => {
        const a = document.getElementById('reportLink');
        a.addEventListener('click', (e) => { e.preventDefault(); window.__followed = a.href; });
      });
      await H.setField(page, 'drawerW', '455');
      await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/455/);
      design = await page.evaluate(() => location.hash);
      await page.locator('#reportLink').click();
      expect(layoutOf(await page.evaluate(() => window.__followed))).toBe(tool.canonical + design);

      expect(asked.filter((u) => !u.startsWith(site.base)), 'nothing asked of another site').toEqual([]);
    });

  test(`${tool.name}: a design too long for an address falls back to the plain form`,
    async ({ page }) => {
      await open(page, tool);
      await page.evaluate(() => history.replaceState(null, '', '#' + 'a=1&'.repeat(2500)));
      expect(await hrefOf(page)).toBe(FORM);
      // and a long one that still fits is not thrown away
      await page.evaluate(() => history.replaceState(null, '', '#' + 'a=1&'.repeat(300)));
      const href = await hrefOf(page);
      expect(href.length).toBeLessThan(7000);
      expect(layoutOf(href)).toBe(tool.canonical + '#' + 'a=1&'.repeat(300));
    });

  test(`${tool.name}: opened from a file, the link gives the site's address, not a folder on disk`,
    async ({ page }) => {
      await page.goto(require('url').pathToFileURL(path.join(H.ROOT, tool.path, 'index.html')).href);
      await page.waitForFunction(() => !!document.getElementById('reportLink'));
      await page.evaluate(() => history.replaceState(null, '', '#some-design'));
      const href = await hrefOf(page);
      expect(layoutOf(href)).toBe(tool.canonical + '#some-design');
      expect(href).not.toMatch(/file:|%3A%2F%2F%2F|Users|home/i);
    });
}

test('the guide pages have no such link: they hold no design', async ({ page }) => {
  for (const rel of ['guide/', 'guide/split/', 'guide/drawer-sizes/']) {
    await page.goto(site.base + rel);
    expect(await page.locator('#reportLink').count(), rel).toBe(0);
  }
});
