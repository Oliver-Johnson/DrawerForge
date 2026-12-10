# Vendored libraries

Third-party code, committed rather than fetched from a CDN. Both files are the
official minified builds, unmodified, with their licence banners intact.

| File | Version | Licence | Upstream |
|---|---|---|---|
| `three.min.js` | r128 | MIT — © 2010‑2021 Three.js Authors | https://threejs.org |
| `jszip.min.js` | 3.10.1 | MIT or GPLv3 — © 2009‑2016 Stuart Knightley | https://stuk.github.io/jszip/ |

```
three.min.js   603445 bytes   sha256 9274bbcec8d96168626c732b5d31c775aa8cfb7eaa0599bec0c175908a2c1ce2
jszip.min.js    97630 bytes   sha256 acc7e41455a80765b5fd9c7ee1b8078a6d160bbbca455aeae854de65c947d59e
```

These are the same bytes the npm packages `three@0.128.0` and `jszip@3.10.1` publish
(`dist/jszip.min.js`, and `build/three.min.js`), so anyone can fetch either and compare.
`test/vendor-check.js` holds the same numbers and fails if a byte of either file changes,
if a file is added or taken away, or if a page loads a script from here that is not one of
the two.

## Font data kept outside this folder

The bins page prints a bin's note on its label shelf in the Hershey Simplex fonts.
The glyphs are not a library and are spliced into the page with its own code, so they
live in `src/bins/font.js` rather than here, but they are third-party data all the
same and keep their own terms, which allow any use and ask for these acknowledgements
to be distributed with the data:

- The Hershey Fonts were originally created by Dr. A. V. Hershey while working at the
  U. S. National Bureau of Standards.
- The format of the Font data in this distribution was originally created by
  James Hurt, Cognition, Inc., 900 Technology Park Drive, Billerica, MA 01821
  (mit-eddie!ci-dandelion!hurt)

| Data | From | Terms |
|---|---|---|
| Printable ASCII | `futural.jhf`, Simplex Roman | Hershey fonts licence, above |
| µ Ω ° | `greeks.jhf` glyphs 638, 550, 718 | Hershey fonts licence, above |
| ± × Ø | drawn for Drawerforge in the same format | AGPL-3.0-or-later |

Both files are from the hershey-fonts distribution packaged by Kamal Mostafa,
https://github.com/kamalmostafa/hershey-fonts. Each glyph is kept exactly as the
distribution writes it, in Hurt's format; the terms forbid only conversion into the
format the U.S. NTIS distributed. See `NOTICE` and the comment at the top of the file.

## Why they are here rather than on a CDN

Every page states that nothing is uploaded and nothing is tracked. That was true of
our own code and not quite true of the page, because two requests to `cdnjs.cloudflare.com`
fired on load and a third party saw every visitor's IP address. Serving them ourselves
closes that gap, and means the tools keep working on a network that blocks the CDN or
on a day the CDN is down.

It is a genuine trade rather than a free win. GitHub Pages sends
`Cache-Control: max-age=600` on everything and that cannot be configured, where cdnjs
sends a year with `immutable`. So a visitor returning after ten minutes re-fetches
about 172 KB gzipped that the CDN would have served from cache. Against that: the
first visit is faster, because there is no second origin to resolve and shake hands
with, and browser cache partitioning means the CDN copy was never shared with other
sites anyway.

Most people use this to lay out a drawer once, so first visits dominate.

## Updating

Replace the file, update the version, size and hash above **and the same numbers in
`test/vendor-check.js`**, and check the licence banner survived minification. `build.js` fails if any page references an external
script or stylesheet, so a CDN URL cannot creep back in unnoticed.

Only 16 `THREE.*` symbols are used, so most of three.js is dead weight — but removing
it needs a bundler, and this project has no build step beyond splicing text together.
Not worth the machinery.
