# Contributing

Thanks for looking. Issues and pull requests are both welcome, and so is simply
telling me something printed badly — that is harder to find out than it sounds.

## Licence of what you contribute

Drawerforge is [AGPL-3.0-or-later](LICENSE) with the additional terms in [NOTICE](NOTICE).
A pull request is offered under those same terms — the licence you received the code under
is the licence your change is accepted under, and you keep the copyright in it. Only send
code you have the right to license that way.

## The one thing that will trip you up

**`index.html`, `bins/index.html` and every page under `guide/` are generated, and so are
`sw.js` and `manifest.webmanifest`. Do not edit them.**

Each page is one self-contained file with no third-party requests, which is what makes
the tools work offline and load instantly. That file is built by splicing the sources
in `src/` into a template:

```bash
node build.js
```

Edit the files in `src/`, run the build, and commit **both** the source and the
regenerated page. `node build.js --check` fails if they are out of step, and CI runs
it, so a change to only one of them will not merge.

**A merge conflict in a generated file is never resolved by hand: take either side and
run `node build.js`.** `sw.js` is the one you will meet. It carries a hash of every page,
so two branches that change different pages both change it, and the only right version
is the one the build writes from the merged sources. For the same reason, a branch that
changes a page needs the current main merged in and rebuilt before it merges, or main
ends up with a `sw.js` that names the wrong hash.

## What a page may do

Each page carries a Content-Security-Policy, written by the build (`tools/csp.js`), that
tells the browser to run only the page's own scripts and to make no request of its own.
You will meet it in three ways:

- **A new inline script needs nothing from you.** The policy names each script by a hash of
  its text, and the build works the hash out again every time. Edit code freely.
- **An inline handler does not work, so the build refuses one.** Write
  `button.addEventListener('click', …)`, not `<button onclick="…">`, and not a
  `javascript:` link, in a template or in markup a script writes.
- **Reaching another site fails the build** (`tools/offsite.js`), and if something slips
  past it the browser refuses the request when it is made. A new feature that really needs
  one (a font, an image, a request) is a decision for the policy's comment in
  `tools/csp.js` and for the privacy line on every page, not a loosened directive.

`vendor/` is pinned by full hash in `test/vendor-check.js`; replacing a library is a change
to that file and to `vendor/README.md` in the same commit.

## Running the checks

```bash
npm ci && npx playwright install chromium
```

Then:

```bash
npm run test:all
```

While you work, `npm run test:fast` runs just the node checks that take seconds (no geometry
audits, no browser). On GitHub the checks run side by side, with the UI suite dealt out over five
runners (`test/ci-shard.js`), where `test:all` on one machine takes most of an hour.

That covers:

| check | what it proves |
|---|---|
| `build.js --check` | pages match `src/`, scripts parse, every `$('id')` exists, no unreachable `display:none` element, no script, stylesheet, image or frame from another site |
| `test/ci-config.js` | the CI workflow keeps its rules: every action pinned to a commit, a read-only token, a timeout on every job, the two job names the ruleset on main requires and what they do, a push to main never cancelled, no UI shard dropped or left empty, nothing that lets a failure count as a pass, and the same checks as `npm test` |
| `test/bin-audit.js` | bin geometry against the published spec, and **every mesh watertight** |
| `test/plate-audit.js` | the same, for baseplates: every piece of every representative plate configuration, plus the minimum CSG cases and the rim cap tiling |
| `test/fit-check.js` | a spec bin fits the socket the baseplate ships |
| `test/stack-check.js` | a bin seats in the one below it with the spec's 0.25 mm at **every** height up the lip, not merely somewhere positive — the foot comes from the published spec and the lip from an inset of the bin outline, so the two are maintained in different places and can drift apart while both still look right |
| `test/hash-roundtrip.js` | a layout survives the URL round trip byte for byte |
| `test/plate-files.js` | a 3MF stays well-formed whatever characters a part's name holds, and the name comes back out as it went in, less the control characters XML has no way to carry; and the 3MF transform turns a part about its origin before moving it, the convention the print plates are placed by |
| `test/drawers-file.js` | a saved drawer survives the design file round trip byte for byte, and a malformed or hostile file is refused with a reason rather than half-read |
| `test/seo-check.js` | structured data parses and matches the visible prose; the link-preview image and icons exist at the size and path every page's tags claim |
| `test/guide-facts.js` | the numbers the guides quote, recomputed from `core.js` and the bin spec — every row of the drawer-size and printer tables, and each worked example in the prose — and that the split guide and both tools list the same printers on the same beds as `tools/printers.js` |
| `test/indexnow-check.js` | the IndexNow key file is one self-consistent file at the site root that `robots.txt` leaves fetchable, and the URLs a change would submit are exactly the sitemap's, on the host the key authorises |
| `test/app-check.js` | the web manifest has what a browser needs to offer an install, each icon is the size the manifest claims, and the service worker caches exactly the pages in `tools/manifest.js` and everything they load |
| `test/csp-check.js` | every page carries a Content-Security-Policy that names each of its inline scripts by hash, allows nothing it does not need, and a page with a script changed, a handler added or a directive loosened is refused |
| `test/offsite-check.js` | the build's check for a page asking another site for anything finds each of the ways a page can, and leaves alone what asks nothing |
| `test/vendor-check.js` | three.js and JSZip in `vendor/` are exactly the pinned bytes (full SHA-256), and no third file is there |
| `test/build-checks.js` | `build.js` stops, and says why, on a script that does not parse, an unknown id, a hidden element nothing shows, an off-site address or an inline handler |
| `test/ui/` | Playwright: place, carve, merge, resize, share, open offline; `csp.spec.js` runs both tools and every download under the policy |
| `test/ci-sim.js` | what CI will see, spliced from git's stored bytes rather than your working tree — so a page you rebuilt but never staged fails here, as it would on CI |

## Line endings

Every text file is checked out **LF, on every platform**, Windows included, and
`.gitattributes` enforces it. Leave it alone: `--check` compares the generated pages byte
for byte, parts of them (the FAQ markup, the sitemap rows) are emitted as LF rather than
copied from a source file, and a CRLF checkout makes untouched pages report as stale.
Setting `core.autocrlf` to fight this brings those false failures back.

If a clone predates this and `--check` fails on pages you have not touched, run
`node build.js` and then `git add --renormalize .`. Neither changes any content.

## How long the checks take

`npm run test:all` takes about 55 minutes on one laptop: `test/bin-audit.js` about 12,
`test/plate-audit.js` about 7, the browser tests about 33, and everything else under a minute.
(Those were measured with other work running; an idle machine is quicker. GitHub deals the
browser tests out over several runners, so a pull request's checks finish in a fraction of
that.) You do not need all of it while you work. The quick loop is:

```bash
node build.js && npm run test:fast && npm run test:ui -- test/ui/bins.spec.js
```

with whichever browser spec covers the page you changed. Run `node test/bin-audit.js` when
you have changed `src/bins/bin.js`, `text.js` or `font.js`, and both audits when you have
changed `src/core.js`, which the bins are built with as well. A pull request runs all of
it either way.

## Taking the service worker out

`sw.js` keeps a copy of the whole site in every visitor's browser. If that ever has to
stop — it is serving something it must not, or a browser turns out to have a bug with
it — **do not delete `sw.js`.** A browser that asks for it and gets a 404 keeps the
worker it already has, and that worker goes on answering from its cache whenever the
connection drops. Replace it with a worker that removes itself:

1. Delete the block at the end of `src/shared-ui/chrome.js` that registers the worker,
   so no page installs it again.
2. Replace everything in `src/sw.js` below the licence header with this. `build.js`
   still fills in the two markers; nothing reads them.

   ```js
   'use strict';
   const VERSION = /*__VERSION__*/'';
   const FILES = /*__FILES__*/[];

   self.addEventListener('install', () => self.skipWaiting());
   self.addEventListener('activate', (e) => {
     const prefix = 'drawerforge ' + self.registration.scope + ' ';
     e.waitUntil(caches.keys()
       .then((keys) => Promise.all(keys.filter((k) => k.startsWith(prefix)).map((k) => caches.delete(k))))
       .then(() => self.registration.unregister()));
   });
   ```

3. Run `node build.js`, take out `test/ui/offline.spec.js`, which tests the worker that
   is going, and merge.

A browser with the old worker asks for `sw.js` again whenever one of the pages is
opened, so a visitor's next visit installs this one. It deletes the caches — only the
ones with the worker's own prefix, for the reason in `src/sw.js` — and unregisters, and
from the visit after that every page comes straight from the server, as if there had
never been a worker. It has no fetch handler, so it answers nothing in between. Leave it
in place for good: someone who comes back in a year still has the old worker, and this
is what takes it away.

## Geometry, before you change any of it

Read [`docs/ENGINE.md`](docs/ENGINE.md) first. It is short, and it is a list of things
that have already broken this mesh once. The two that catch people:

- **Never cut near a conical surface.** The CSG is hand-rolled and BSP-based; it will
  produce a mesh that looks fine and slices wrong. Build overlapping closed shells
  instead of subtracting.
- **`earTriangulate` fails silently.** It returns a partial triangulation rather than
  throwing. That shipped bins with 218 boundary edges and a slicer rejected them as
  non-manifold. If you add a surface, the audit must show `watertight` — a low
  proportion of bad edges is not "close enough", it is a hole.

`test/bin-audit.js` is the arbiter. If it does not say `all cases clean`, the change
is not finished, whatever the preview looks like.

## Scope

The tools implement the published Gridfinity standard, so output has to stay
compatible with anyone else's baseplates and bins. Changes to the 42 mm pitch, the
7 mm height unit or the foot profile are out of scope.

Everything runs locally in the browser. There is no server, no account and no
analytics, and that is a deliberate constraint rather than an unfinished state.

## Style

Match the surrounding code. Comments explain *why* — particularly why something is
done the awkward way — because most of the awkward code here is awkward for a reason
that cost time to find.
