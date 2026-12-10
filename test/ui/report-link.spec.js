/* "Report a problem with this design", in the footer of both tools: two links, one that
 * reports with technical information and one that reports without.
 *
 * Someone who finds a fault should be one click from a bug form, and the reporter chooses
 * what comes with it. "With technical information" fills in the form's layout field (this
 * page's design link: the drawer, the bins and any notes typed on them) and its browser
 * field (what the browser says about itself, its user-agent string). "Without" is the
 * empty form: nothing from the page. Both are plain links that make no request of their
 * own; GitHub is reached only when the visitor follows one, and the visitor presses Submit
 * there, so what is sent is theirs to read first. The footer says what each carries.
 *
 * What these pin down:
 *   - the links open the bug form that is in the repository, and the fields the first one
 *     fills are that form's own (a form renamed or a field re-id'd would leave a link that
 *     opens an empty form without anyone noticing),
 *   - "without" is the empty form always, with a design in the address or not, and is a
 *     plain link in the page's own markup, so it works with no script,
 *   - "with" carries the design as it is NOW, not as it was at load: the tools write their
 *     address with replaceState, which fires no hashchange, so the link has to be read
 *     when it is used,
 *   - a change typed a moment before the link is pressed is in it: the tools write their
 *     address a few hundred milliseconds after a change, and the link saves a waiting
 *     change first, as leaving the page does,
 *   - it is aimed by the click itself and by keyboard focus, not only by the pointer,
 *   - an address too long for GitHub drops the layout and keeps the rest, instead of a 414,
 *   - the footer names what each link carries, and prose pages have no such links.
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
  await page.waitForFunction(() => !!document.getElementById('reportLink') &&
    !!document.getElementById('reportPlain'), null, { timeout: 20000 });
}
const hrefOf = (page) => page.evaluate(() => {
  const a = document.getElementById('reportLink');
  a.dispatchEvent(new Event('mouseover', { bubbles: true }));   // what a hover does
  return a.href;
});
const layoutOf = (href) => new URL(href).searchParams.get('layout');
const browserOf = (href) => new URL(href).searchParams.get('browser');
const userAgent = (page) => page.evaluate(() => navigator.userAgent);
// "with technical information", with no design: the form and the browser's own account of itself
const withBrowser = (ua) => FORM + '&browser=' + encodeURIComponent(ua);

/* The page reads the form's name and the field's id from here, so a rename in the form
   shows up in this suite instead of as a link that quietly opens a blank form. */
test('the form the link opens, and the field it fills, are the repository\'s own', () => {
  const form = fs.readFileSync(path.join(H.ROOT, '.github', 'ISSUE_TEMPLATE', 'bug_report.yml'), 'utf8');
  expect(new URL(FORM).searchParams.get('template')).toBe('bug_report.yml');
  expect(form).toMatch(/^\s+id: layout$/m);
  expect(form).toMatch(/^\s+id: browser$/m);
});

for (const tool of TOOLS) {
  /* Both tools write their default design into the address a moment after loading, so
     "no design" is made here rather than waited for. A fragment of one or two characters
     is not a design either: chrome.js asks for three. */
  test(`${tool.name}: with no design in the address the link carries the browser and no layout`,
    async ({ page }) => {
      await open(page, tool);
      // the first save has landed, so nothing is pending that could write a design back
      await expect.poll(() => page.evaluate(() => location.hash)).not.toBe('');
      for (const hash of ['', '#', '#a'])
        await page.evaluate((h) => history.replaceState(null, '', location.pathname + h), hash);
      const ua = await userAgent(page);
      expect(await hrefOf(page)).toBe(withBrowser(ua));
      await page.evaluate(() => history.replaceState(null, '', location.pathname));
      expect(await hrefOf(page)).toBe(withBrowser(ua));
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
      expect(href.startsWith(FORM + '&browser=')).toBe(true);
      expect(browserOf(href), 'the browser says what it is').toBe(await userAgent(page));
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

  /* No wait between the edit and the press: the address is written after a pause, and a
     link that read it as it stood sent GitHub the design from before the edit. The edit is
     made with no helper that waits, and the page is not allowed to save in between. */
  test(`${tool.name}: a change made an instant before the press is in the link`,
    async ({ page }) => {
      await open(page, tool);
      await H.setField(page, 'drawerW', '378');
      await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/378/);
      await page.evaluate(() => {
        const a = document.getElementById('reportLink');
        a.addEventListener('click', (e) => { e.preventDefault(); window.__followed = a.href; });
        const w = document.getElementById('drawerW');
        w.value = '433';
        w.dispatchEvent(new Event('input', { bubbles: true }));
        w.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await page.locator('#reportLink').click();
      const followed = layoutOf(await page.evaluate(() => window.__followed));
      expect(followed, 'the link holds the width just typed').toMatch(/433/);
      expect(followed).toBe(tool.canonical + await page.evaluate(() => location.hash));
    });

  /* A link is reached more ways than a pointer arriving. The click is what runs before
     the browser follows it, whatever came before: a script-made click, with no pointer
     events ahead of it, must still read the design as it is at that moment. A keyboard
     reaches the link by focus and follows it with Enter. Each edit here is typed in with
     no wait, so the link has to save it as well as aim at it. */
  const type = (page, width) => page.evaluate((w) => {
    const f = document.getElementById('drawerW');
    f.value = w;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    f.dispatchEvent(new Event('change', { bubbles: true }));
  }, width);
  test(`${tool.name}: the click itself, and keyboard focus, aim the link`, async ({ page }) => {
    await open(page, tool);
    await page.evaluate(() => {
      const a = document.getElementById('reportLink');
      a.addEventListener('click', (e) => { e.preventDefault(); window.__followed = a.href; });
    });
    await type(page, '391');
    await page.evaluate(() => document.getElementById('reportLink')
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    let followed = layoutOf(await page.evaluate(() => window.__followed));
    expect(followed, 'a click alone').toMatch(/391/);
    expect(followed).toBe(tool.canonical + await page.evaluate(() => location.hash));

    await type(page, '402');
    await page.focus('#reportLink');
    const focused = layoutOf(await page.evaluate(() => document.getElementById('reportLink').href));
    expect(focused, 'focus alone').toMatch(/402/);
    await type(page, '417');
    await page.evaluate(() => { window.__followed = null; });
    await page.keyboard.press('Enter');
    followed = layoutOf(await page.evaluate(() => window.__followed));
    expect(followed, 'Enter on the focused link').toMatch(/417/);
    expect(followed).toBe(tool.canonical + await page.evaluate(() => location.hash));
  });

  test(`${tool.name}: a design too long for an address is left out, and the browser is kept`,
    async ({ page }) => {
      await open(page, tool);
      await page.evaluate(() => history.replaceState(null, '', '#' + 'a=1&'.repeat(2500)));
      expect(await hrefOf(page)).toBe(withBrowser(await userAgent(page)));
      // and a long one that still fits is not thrown away
      await page.evaluate(() => history.replaceState(null, '', '#' + 'a=1&'.repeat(300)));
      const href = await hrefOf(page);
      expect(href.length).toBeLessThan(7000);
      expect(layoutOf(href)).toBe(tool.canonical + '#' + 'a=1&'.repeat(300));
    });

  /* "Without" is the form and nothing else: no layout, no browser, whatever the address
     holds and however the link is reached. It is in the page's own markup too, so a visitor
     with no script gets it, and following it asks the page for nothing. */
  test(`${tool.name}: "without technical information" is the empty form, always`, async ({ page }) => {
    const asked = [];
    page.on('request', (r) => asked.push(r.url()));
    await open(page, tool);
    const built = require('fs').readFileSync(path.join(H.ROOT, tool.path, 'index.html'), 'utf8');
    expect(built, 'the markup itself, before any script').toContain(`<a id="reportPlain" href="${FORM}"`);
    await H.setField(page, 'drawerW', '388');
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/388/);
    await page.evaluate(() => {
      const a = document.getElementById('reportPlain');
      a.addEventListener('click', (e) => { e.preventDefault(); window.__followed = a.href; });
    });
    const plain = page.locator('#reportPlain');
    expect(await plain.getAttribute('href')).toBe(FORM);
    // "nothing from this page" includes the page's address, which a Referer header would carry
    expect(await plain.getAttribute('rel')).toMatch(/noreferrer/);
    await plain.hover();
    await plain.focus();
    await plain.click();
    expect(await plain.getAttribute('href')).toBe(FORM);
    expect(await page.evaluate(() => window.__followed)).toBe(FORM);
    expect(asked.filter((u) => !u.startsWith(site.base)), 'nothing asked of another site').toEqual([]);
  });

  /* The reporter chooses on what the footer says, so it has to say what each link carries:
     the layout link with the notes typed on bins, the browser and system, and that
     "without" carries nothing from the page. */
  test(`${tool.name}: the footer says what each link includes`, async ({ page }) => {
    await open(page, tool);
    const box = (await page.locator('#reportBox').innerText()).replace(/\s+/g, ' ');
    expect(box).toMatch(/Report with technical information/);
    expect(box).toMatch(/report without technical information/i);
    expect(box).toMatch(/layout link/i);
    expect(box).toMatch(/drawer size/i);
    // Bins holds the notes; Baseplates carries over the ones brought from Bins
    expect(box).toMatch(tool.path ? /notes you typed/i : /bin notes brought over from Bins/i);
    // what the browser sends is its own account of itself, which can say more than a name
    expect(box).toMatch(/what your browser says about itself/i);
    expect(box).toMatch(/operating system/i);
    expect(box).toMatch(/phone model and language/i);
    expect(box).toMatch(/before you press Submit/i);
    expect(box).toMatch(/nothing from this page/i);
    // the two links are told apart by their own words, for a list of links read aloud
    expect(await page.locator('#reportLink').innerText()).toMatch(/with technical information/i);
    expect(await page.locator('#reportPlain').innerText()).toMatch(/without technical information/i);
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

/* The link saves a waiting change, but not a press still held on the map: the timed save
   waits for the release (a save in the middle of a drag moved the map under the pointer
   and put the bin a row off), and so does this. */
test('Bins: reaching the link while a bin is held does not save it half way across the map',
  async ({ page }) => {
    await open(page, TOOLS[1]);
    await H.dragCells(page, [0, 0], [1, 1]);
    await expect.poll(() => page.evaluate(() => location.hash), { message: 'the bin is saved' }).toMatch(/bl=\d/);
    const before = await page.evaluate(() => location.hash);
    const from = await H.cellPoint(page, 0, 0), to = await H.cellPoint(page, 3, 3);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.waitForTimeout(700);
    await page.focus('#reportLink');
    expect(await page.evaluate(() => location.hash), 'the held bin is not in the address').toBe(before);
    await page.mouse.up();
  });

test('Baseplates: reaching the link while a press is held on the cut map does not save',
  async ({ page }) => {
    await open(page, TOOLS[0]);
    await expect.poll(() => page.evaluate(() => location.hash)).not.toBe('');
    await page.evaluate(() => {
      document.getElementById('cutmap').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      const w = document.getElementById('drawerW');
      w.value = '477';
      w.dispatchEvent(new Event('input', { bubbles: true }));
      w.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.focus('#reportLink');
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => location.hash), 'nothing saved while the press is held').not.toMatch(/477/);
    // let go: the save that was held goes ahead, as it does without the link
    await page.evaluate(() => dispatchEvent(new PointerEvent('pointerup')));
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/477/);
  });

test('the guide pages have no such link: they hold no design', async ({ page }) => {
  for (const rel of ['guide/', 'guide/split/', 'guide/drawer-sizes/']) {
    await page.goto(site.base + rel);
    expect(await page.locator('#reportLink, #reportPlain, #reportBox').count(), rel).toBe(0);
  }
});
