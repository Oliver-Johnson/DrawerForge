/* The pages carry a Content-Security-Policy, and everything the tools do runs inside it.
 *
 * Every page says nothing is uploaded and nothing is tracked, and the build refuses a
 * page that links to another site. That covers what is written in the page. The policy
 * covers the rest: a script nobody wrote that arrives through a bug (the bin-notes
 * markup injection was one), or an address that a later change builds out of pieces,
 * and the browser then refuses to run it, or to ask for it, and says so.
 *
 * A policy that is too tight is worse than none, because it breaks a tool for everyone
 * and shows nothing but a dead button. So the second half of this file is the proof
 * that it is not: both tools, every kind of download, a saved drawer and the share
 * link, the guides, and the service worker's offline copy, each driven from a real
 * browser with a listener on every violation the browser reports and on every request
 * that leaves the site. None is allowed.
 *
 * The page list comes from tools/manifest.js, so a page added to the site is covered
 * without anyone remembering this file. Only Chromium runs here; the policy has to be
 * opened once from disk in Firefox and Safari by hand (see the pull request).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');
const PAGES = require('../../tools/manifest.js');
const JSZip = require('../../vendor/jszip.min.js');

let site;
test.beforeAll(async () => { site = await H.serveRoot(); });
test.afterAll(() => site.close());

/* What the browser reports, as it reports it. The listener goes in before any page
   script runs, so a script refused while the page is still loading is counted too. */
async function watch(page, allowed) {
  const seen = { violations: [], errors: [], offsite: [] };
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(
      `${e.violatedDirective} ${e.blockedURI} ${e.sample || ''}`.trim()));
  });
  page.on('pageerror', (e) => seen.errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !H.blankFavicon(m)) seen.errors.push(m.text().slice(0, 300));
  });
  /* The context's request event, not page.route: it also reports what the service
     worker asks for, which a route on the page never sees. */
  page.context().on('request', (r) => {
    const u = r.url();
    if (!allowed.some((a) => u.startsWith(a))) seen.offsite.push(u);
  });
  seen.collect = async () => {
    const v = await page.evaluate(() => window.__csp.splice(0)).catch(() => []);
    seen.violations.push(...v);
  };
  return seen;
}
const quiet = async (seen, what) => {
  await seen.collect();
  expect(seen.violations, `${what}: the policy refused something`).toEqual([]);
  expect(seen.errors, `${what}: errors on the page`).toEqual([]);
  expect(seen.offsite, `${what}: a request left the site`).toEqual([]);
};
const OFFSITE_OK = ['data:', 'blob:'];
const platesReady = (page) => page.waitForFunction(() => typeof THREE !== 'undefined' &&
  typeof JSZip !== 'undefined' && !!document.querySelector('canvas') &&
  /ready/.test((document.getElementById('pieceTail') || {}).textContent || ''), null, { timeout: 60000 });
const binsReady = (page) => page.waitForFunction(() => typeof THREE !== 'undefined' &&
  typeof JSZip !== 'undefined' && !!document.querySelector('canvas') &&
  !!document.getElementById('fillmap') && typeof B === 'function', null, { timeout: 60000 });
const download = async (page, clicker) => {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), clicker()]);
  const size = fs.statSync(await d.path()).size;
  expect(size, `${d.suggestedFilename()} came out empty`).toBeGreaterThan(100);
  return d.suggestedFilename();
};
/* The "OrcaSlicer project" row asks for a 3MF the user saved in the slicer, so its button
   opens a file picker rather than downloading. Answer it with one that holds settings (a
   bed big enough for any plan here and a filament list), and expect the project. */
async function savedProjectFixture() {
  const z = new JSZip();
  z.file('3D/3dmodel.model', '<model/>');
  z.file('Metadata/project_settings.config', JSON.stringify({
    printer_settings_id: 'CSP fixture', printable_area: ['0x0', '400x0', '400x400', '0x400'],
    filament_colour: ['#FFFFFF'] }));
  return { name: 'saved.3mf', mimeType: 'application/octet-stream',
           buffer: Buffer.from(await z.generateAsync({ type: 'uint8array' })) };
}
/* Every kind of file the export dialog offers, each once. A kind is a button's data-ex;
   the dialog repeats some, one per piece. */
async function downloadEveryKind(page) {
  await page.click('#openExport');
  await page.waitForSelector('#exFiles [data-ex]', { timeout: 30000 });
  const kinds = [...new Set(await page.$$eval('#exFiles [data-ex]', (b) => b.map((x) => x.dataset.ex)))];
  expect(kinds.length, 'the export dialog offered nothing').toBeGreaterThan(0);
  const names = [];
  for (const k of kinds) {
    const btn = page.locator(`#exFiles [data-ex="${k}"]`).first();
    if (k !== 'project') { names.push(await download(page, () => btn.click())); continue; }
    names.push(await download(page, async () => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), btn.click()]);
      await chooser.setFiles(await savedProjectFixture());
    }));
  }
  await page.click('#exportClose');
  return names;
}

test.describe('the policy itself', () => {
  for (const p of PAGES) {
    test(`${p.out}: carries a policy that refuses a stray script and a stray request`, async ({ page }) => {
      const seen = await watch(page, [site.base, ...OFFSITE_OK]);
      await page.goto(site.base + p.out);
      const meta = await page.evaluate(() => {
        const m = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
        return m && { content: m.content,
                      prev: m.previousElementSibling && m.previousElementSibling.outerHTML };
      });
      expect(meta, `${p.out} has no Content-Security-Policy`).not.toBeNull();
      // first thing after the charset, so it is in force before anything that could run
      expect(meta.prev).toMatch(/^<meta charset=/i);
      for (const must of ["default-src 'none'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'"])
        expect(meta.content).toContain(must);
      expect(meta.content, 'scripts may not run from the page body or from strings')
        .not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);

      // what a bug that let markup through, or a careless change, would try
      const tried = await page.evaluate(() => {
        const out = {};
        const s = document.createElement('script');
        s.textContent = 'window.__ranInline = true';
        document.body.appendChild(s);
        out.inlineRan = !!window.__ranInline;
        /* Code made from a string. It has to be compiled after this function has returned:
           the driver lets code it runs itself compile strings, whatever the page says. */
        setTimeout('window.__ranString = true', 0);
        const a = document.createElement('a');
        a.setAttribute('onclick', 'window.__ranHandler = true');
        document.body.appendChild(a);
        a.click();
        out.handlerRan = !!window.__ranHandler;
        // another site's stylesheet, and a picture written into the page: neither is allowed
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = 'https://offsite.invalid/a.css';
        document.head.appendChild(css);
        new Image().src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
        return out;
      });
      // the string is compiled when its timer fires, and the browser says so when it refuses
      await expect.poll(async () => {
        await seen.collect();
        return seen.violations.some((v) => /^script-src /.test(v));
      }, { message: 'the string was neither run nor reported' }).toBe(true);
      tried.stringRan = await page.evaluate(() => !!window.__ranString);
      expect(tried, 'something the page should refuse ran').toEqual(
        { inlineRan: false, handlerRan: false, stringRan: false });
      /* Addresses that never resolve. The browser still lists a request it refuses, so what
         shows it was the policy and not the network is the reason it failed. */
      const asked = [];
      const failed = new Map();
      page.on('request', (r) => { if (/offsite\.invalid/.test(r.url())) asked.push(r.url()); });
      page.on('requestfailed', (r) => { if (/offsite\.invalid/.test(r.url())) failed.set(r.url(), r.failure().errorText); });
      const reached = await page.evaluate(() => Promise.all([
        fetch('https://offsite.invalid/beacon').then(() => true, () => false),
        new Promise((done) => { const i = new Image(); i.onload = i.onerror = () => done(true);
          i.src = 'https://offsite.invalid/pixel.gif'; }).then(() => 'asked'),
      ]));
      expect(reached[0], 'fetch to another site was not refused').toBe(false);
      await seen.collect();
      const dirs = seen.violations.map((v) => v.split(' ')[0]);
      for (const d of ['script-src-elem', 'script-src-attr', 'script-src', 'connect-src', 'img-src', 'style-src-elem'])
        expect(dirs, `no ${d} violation was reported`).toContain(d);
      expect(seen.violations.some((v) => /^img-src data/.test(v)), 'a data: picture was let in').toBe(true);
      for (const u of asked)
        await expect.poll(() => failed.get(u), { message: `${u} was not refused by the policy` }).toMatch(/csp/i);
    });
  }
});

test.describe('everything the tools do runs inside it', () => {
  test('Baseplates: edit, every download, the share link, a saved drawer', async ({ page }) => {
    const seen = await watch(page, [site.base, ...OFFSITE_OK]);
    await page.goto(site.base);
    await platesReady(page);
    await quiet(seen, 'load');

    // the helper waits for the build this edit starts, not for the "ready" of the one before it
    await H.setField(page, 'drawerW', '300');
    const names = await downloadEveryKind(page);
    expect(names.length).toBeGreaterThan(2);
    await quiet(seen, 'edit and downloads');

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await page.click('#shareBtn');
    await page.click('#drawersBtn');
    await page.fill('#drawersNewName', 'Kitchen <b>');
    await page.press('#drawersNewName', 'Enter');
    await expect(page.locator('#drawersMsg')).not.toHaveText('');
    await download(page, () => page.click('#drawersExport'));
    await page.click('#drawersClose');
    await quiet(seen, 'share link and saved drawer');
  });

  test('Bins: fill the drawer, every download', async ({ page }) => {
    const seen = await watch(page, [site.base, ...OFFSITE_OK]);
    await page.goto(site.base + 'bins/');
    await binsReady(page);
    await quiet(seen, 'load');
    await page.click('#fillRest');
    await expect.poll(() => page.evaluate(() => B().length)).toBeGreaterThan(0);
    const names = await downloadEveryKind(page);
    expect(names.length).toBeGreaterThan(2);
    const type = page.locator('#typeRows button[data-t]').first();
    if (await type.count()) await download(page, () => type.click());
    await quiet(seen, 'fill and downloads');
  });

  test('the guides: every page of them loads and reads', async ({ page }) => {
    const seen = await watch(page, [site.base, ...OFFSITE_OK]);
    const guides = PAGES.filter((p) => p.out.startsWith('guide/'));
    expect(guides.length).toBeGreaterThan(0);
    for (const g of guides) {
      await page.goto(site.base + g.out);
      await expect(page.locator('h1').first()).toBeVisible();
      await quiet(seen, g.out);
    }
  });

  test('offline: the service worker\'s copy of each tool runs under the same policy', async ({ page }) => {
    const seen = await watch(page, [site.base, ...OFFSITE_OK]);
    await page.goto(site.base);
    await platesReady(page);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller ||
      navigator.serviceWorker.ready.then((r) => !!r.active), null, { timeout: 30000 });
    // the worker takes the page over only after it has cached the site
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 });
    site.down = true;
    try {
      await page.reload();
      await platesReady(page);
      await page.goto(site.base + 'bins/');
      await binsReady(page);
    } finally { site.down = false; }
    await quiet(seen, 'offline copies');
  });

  for (const p of PAGES.filter((q) => q.uiPart)) {
    test(`${p.out}: opened from a file, nothing is refused`, async ({ page }) => {
      const seen = await watch(page, ['file:', ...OFFSITE_OK]);
      await page.goto(pathToFileURL(path.join(H.ROOT, p.out)).href);
      await (p.name === 'bins' ? binsReady(page) : platesReady(page));
      await page.waitForTimeout(500);
      await quiet(seen, p.out);
    });
  }
});
