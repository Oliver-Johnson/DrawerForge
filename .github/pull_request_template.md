<!-- Thanks for the patch. Please skim CONTRIBUTING.md if you have not already. -->

## What this changes

<!-- and why -->

## Checks

- [ ] I edited the sources in `src/`, not the generated `index.html` / `bins/index.html`
- [ ] I ran `node build.js` and committed the regenerated pages alongside the sources
- [ ] `npm run test:all` passes (about 55 minutes on a laptop; CONTRIBUTING.md has the quick loop, and CI runs it all)

## If this touches geometry

- [ ] Bins: `node test/bin-audit.js` reports **`all cases clean`** — every mesh watertight
- [ ] Bins: `node test/stack-check.js` passes — a bin still seats in the one below it with the spec's
      0.25 mm at every height up the lip
- [ ] Baseplates: `node test/plate-audit.js` reports **`all plates watertight`** — and no case
      has picked up bad edges that were not already named as known
- [ ] I added a case covering the new shape

<!-- A screenshot of the preview is welcome, but it is not evidence: a mesh with holes
     renders perfectly and still fails in a slicer. The audit is the evidence. -->
