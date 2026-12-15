/* Shared driving for the bins page.
 *
 * Every one of these helpers exists because the map is an SVG with a viewBox and
 * preserveAspectRatio, so its internal coordinates are NOT its CSS pixels: the
 * element letterboxes, and measuring across getBoundingClientRect once produced a
 * ~190 px dead margin and a pointer offset that felt like the map was ignoring
 * clicks. getScreenCTM is the only mapping that accounts for it.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const BINS_URL = pathToFileURL(path.join(ROOT, 'bins', 'index.html')).href;
const PLATES_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const CELL = 40;   // the map's own viewBox units per grid cell

/* A test that opens a link goes through about:blank, so the link is a real load of the
   page rather than a hash change. That blank page now and then asks for the favicon of
   the page it replaced, and Chrome says in the console that it could not: from file://
   it may not load it, and from the test server its origin is null and the server is on
   loopback, so the request is blocked and the failed load said too. Those lines are the
   hop's, not the page's, and only those are let go. */
function blankFavicon(m) {
  const t = m.text();
  if (/^Not allowed to load local resource: file:\S*\/favicon\.svg$/.test(t)) return true;
  if (/^Access to resource at '[^']*\/favicon\.svg' from origin 'null' has been blocked by CORS /
    .test(t)) return true;
  return t === 'Failed to load resource: net::ERR_FAILED' &&
    /\/favicon\.svg$/.test((m.location() || {}).url || '');
}

// `url` for the page served elsewhere than from disk, as by serveRoot below
async function openBins(page, url = BINS_URL) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !blankFavicon(m)) errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => !!document.getElementById('fillmap'));
  await page.waitForTimeout(200);
  return errors;
}

/* The baseplates page builds its pieces asynchronously and on a timer, so there is a
   window after load in which the piece table, the print plan and the export dialog are
   all still empty. Waiting for the table to say "ready" is waiting for the real thing
   rather than for a duration that happens to be long enough on this machine. */
async function openPlates(page, url = PLATES_URL) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !blankFavicon(m)) errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => {
    const t = document.getElementById('pieceTail');
    return t && /ready/.test(t.textContent);
  }, null, { timeout: 20000 });
  return errors;
}

/* Both tools save the layout to localStorage behind a 400 ms debounce and, on a load
   that finds one, show the #restored banner. A test that opens the page a second time
   therefore gets one of two different pages depending on whether that timer beat the
   navigation — which is a coin toss, and has already been flaky in on-screen.spec.js:
   the banner is ~88 px tall and pushes the map down the phone viewport.

   This makes the second arrival a genuinely fresh one. It clears the key before any
   page script runs on EVERY subsequent navigation, rather than deleting it once and
   hoping the outgoing page's timer does not fire in the gap. Opt-in on purpose:
   persist.spec.js exists to drive the restore, so the helpers must not clear it for
   everybody. */
const SAVE_KEYS = ['drawerforge:bins:v1', 'drawerforge:plates:v1'];
async function forgetSaved(page) {
  await page.addInitScript((keys) => {
    for (const k of keys) { try { localStorage.removeItem(k); } catch (err) { /* private mode */ } }
  }, SAVE_KEYS);
}

/* Scroll the map to the middle of the viewport, and wait until it stops moving.
   page.mouse works in viewport coordinates, and the map sits well down a long page —
   measuring before scrolling gives coordinates that are off-screen, so the drag lands
   nowhere and the test sees an empty drawer rather than the bug it was written for.
   Until it stops, because the first scroll can be cut short at the foot of the page and
   the page grows once it has scrolled, so a second one goes further: a drag measured
   after one and pressed after the other started half a cell off — below the map
   entirely, for the front row. */
async function mapInView(page) {
  for (let i = 0, top = NaN; i < 4; i++) {
    const now = await page.evaluate(() => {
      const map = document.getElementById('fillmap');
      map.scrollIntoView({ block: 'center' });
      return map.getBoundingClientRect().top;
    });
    await page.waitForTimeout(80);
    if (now === top) break;
    top = now;
  }
}

/* Viewport coordinates of the centre of grid cell (gx, gy). Front of the drawer is
   the bottom of the map, so grid y counts up from there while SVG y counts down. */
async function cellPoint(page, gx, gy) {
  await mapInView(page);
  return page.evaluate(({ gx, gy, CELL }) => {
    const svg = document.getElementById('fillmap');
    const ny = svg.getAttribute('viewBox').split(' ').map(Number)[3] / CELL;
    const p = svg.createSVGPoint();
    p.x = (gx + 0.5) * CELL;
    p.y = (ny - 1 - gy + 0.5) * CELL;
    const q = p.matrixTransform(svg.getScreenCTM());
    return { x: q.x, y: q.y };
  }, { gx, gy, CELL });
}

async function dragCells(page, from, to) {
  const a = await cellPoint(page, from[0], from[1]);
  const b = await cellPoint(page, to[0], to[1]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(150);
}

/* page.mouse.click takes no `modifiers` option -- that only exists on locator and
   page click. Passing one there is accepted and ignored, so an alt-click silently
   became a plain click and the test failed against working code. Hold the key. */
async function clickCell(page, gx, gy, modifiers = []) {
  const p = await cellPoint(page, gx, gy);
  for (const m of modifiers) await page.keyboard.down(m);
  try {
    await page.mouse.click(p.x, p.y);
  } finally {
    for (const m of [...modifiers].reverse()) await page.keyboard.up(m);
  }
  await page.waitForTimeout(150);
}

/* The layout, read out of the page's own model rather than scraped from the DOM —
   the DOM is what we are testing, so it cannot also be the source of truth. */
async function bins(page) {
  return page.evaluate(() => B().map((b) => ({
    x: b.x, y: b.y, u: b.u, v: b.v, hUnits: b.hUnits,
    cells: binCells(b).map((c) => c.join(',')).sort(),
    carved: isCarved(b),
    outsideBox: (b.cells || []).filter(([x, y]) => x >= b.u || y >= b.v || x < 0 || y < 0).length,
  })));
}

const setField = async (page, id, value) => {
  await page.evaluate(({ id, value }) => {
    const e = document.getElementById(id);
    e.value = value;
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  }, { id, value: String(value) });
  await page.waitForTimeout(250);
};

/* The baseplates page starts a rebuild 260 ms after the last change (scheduleBuild in
   src/ui.js), and until it starts, the piece table still says "4 ready" about the design
   from before the change, and printPlan still holds that design's plan. So a wait for
   "ready" straight after a change finds the old build and goes on. setField's 250 ms was
   a guess at that 260: it is 10 ms short of it, and any load on the machine moves the
   rebuild further out, so a test that read the label, the print plan or the key count
   then read them half way through the rebuild (a11y.spec.js, keys.spec.js).

   `rebuilt` waits for the build the change itself causes. buildToken is the page's own
   count of builds started, so a count above the one read before the change is a build
   begun after it; and a finished one has printPlan set again and the tail back at "ready".
   For a change that leaves the page unable to build (a drawer past the cap, a field
   emptied), pass { refused: true }: the wait is then for the build to have started AND
   stopped at the checks. The tail says "not building" from the change itself, so what
   shows the build has stopped is the status line, which only that early return writes
   and any build that goes on overwrites at once with "building A1…". { timeout } is in
   ms, 40 s unless given.

   Wrap ONE change, with the page at rest before it (the last thing before it was a load
   that has said "ready", or another `rebuilt`): a debounce still running from an earlier
   change can start its build between the count being read and the change being made, and
   the wait would then end on that build. For several fields that change together there
   is `setFields`, which makes them all in one go, and takes the same options. A change
   that starts no build never gets there, so do not wait on one this way. */
const rebuiltSince = (page, before, { timeout = 40000, refused = false } = {}) =>
  page.waitForFunction(({ t, refused }) => buildToken > t && (refused
    ? /not building/.test(document.getElementById('pieceTail').textContent) &&
      document.getElementById('status').textContent === 'resolve the errors above to generate'
    : printPlan !== null && /ready/.test(document.getElementById('pieceTail').textContent)),
  { t: before, refused }, { timeout });

async function rebuilt(page, change, opts) {
  const before = await page.evaluate(() => buildToken);
  await change();
  await rebuiltSince(page, before, opts);
}

/* Fields set one after another in a single script, as setField sets one, with the build
   count read in the same breath, so that no build can start between two of them and
   leave the wait on a design the next field then changed. Waits for the rebuild. */
async function setFields(page, fields, opts) {
  const before = await page.evaluate((fields) => {
    const t = buildToken;
    for (const [id, value] of Object.entries(fields)) {
      const e = document.getElementById(id);
      e.value = String(value);
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return t;
  }, fields);
  await rebuiltSince(page, before, opts);
}

/* The site's own files over HTTP, for tests that go from one page to the other the way
   a visitor does. The header links point at directories ("bins/", "../"), which a
   file:// URL does not resolve to their index.html, and what one page stores for the
   next is only dependable on a real origin: from file:// pages the CI browser has now
   and then opened the second page with the first page's localStorage write missing,
   through reloads. The server listens on a port the system picks, so there is no port
   to collide on. Resolves to { base, close }, and some switches for the offline cases:

     down    set true and every request is cut off unanswered, as a dropped connection
             is, until it is set false again
     cut     [ '/path' ] cut off unanswered in the same way, and only those, as a
             connection that drops while a page is loading
     files   { '/path': text } served in place of the file on disk, to stand in for a
             deploy that has changed it
     maxAge  seconds; set it and every answer says the browser may keep it that long and
             carries an ETag, and a request that sends the ETag back is answered 304 with
             no body — what GitHub Pages does, with 600. Unset, nothing is cacheable.
             The ETag here is a hash of what is sent, so a file a test leaves alone
             keeps its ETag across a stand-in deploy. GitHub Pages' is the deploy's time
             and the file's size, which every deploy changes, so there a 304 only ever
             answers a file asked for twice within one deploy.
     log     every request answered, as { path, ifNoneMatch, status }

   The manifest's type is the one GitHub Pages sends for .webmanifest. */
async function serveRoot() {
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
                  '.svg': 'image/svg+xml', '.png': 'image/png',
                  '.webmanifest': 'application/manifest+json' };
  const site = { down: false, cut: [], files: {}, maxAge: 0, log: [] };
  const server = http.createServer((req, res) => {
    if (site.down) { req.socket.destroy(); return; }
    const asked = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (site.cut.includes(asked)) { req.socket.destroy(); return; }
    const p = asked.endsWith('/') ? asked + 'index.html' : asked;
    const ifNoneMatch = req.headers['if-none-match'] || null;
    const answer = (status, body) => {
      const head = status === 200 ? { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' } : {};
      if (status === 200 && site.maxAge) {
        head['cache-control'] = `max-age=${site.maxAge}`;
        head.etag = '"' + crypto.createHash('sha1').update(body).digest('hex') + '"';
        if (ifNoneMatch === head.etag) { status = 304; body = undefined; }
      }
      site.log.push({ path: asked, ifNoneMatch, status });
      res.writeHead(status, head);
      res.end(body);
    };
    if (Object.prototype.hasOwnProperty.call(site.files, asked)) { answer(200, site.files[asked]); return; }
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT + path.sep)) { answer(403); return; }
    fs.readFile(f, (err, buf) => answer(err ? 404 : 200, err ? undefined : buf));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  site.base = `http://127.0.0.1:${server.address().port}/`;
  /* close() alone waits for every open socket to end, and Chromium opens sockets it may
     never send a request on (a preconnect): Node then waits on one for minutes and the
     test runs out of time in its own teardown (estimate.spec.js:270 on a CI shard). Drop
     them all: by teardown nothing here is still being served. */
  site.close = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  return site;
}

module.exports = { openBins, openPlates, blankFavicon, mapInView, cellPoint, dragCells, clickCell, bins, setField,
                   rebuilt, setFields,
                   forgetSaved, serveRoot, SAVE_KEYS, BINS_URL, PLATES_URL, CELL, ROOT };
