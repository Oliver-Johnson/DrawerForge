#!/usr/bin/env node
/* Headless audit for bin geometry: manifold check, bounds, and STL output.
 * Usage: node test/bin-audit.js [outDir]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('../src/core.js');
const { buildBin, binVolume, binHeights, SPEC, REQUIRED_CORE, BIN_DEFAULTS, outlineAt, wallSplits, dividerPart,
        lidPart: lidPartOf, lipHeight: lipHeightOf, LIP_TABLE, holeSites, feetHolesOff,
        unpackBin, binFeet, dividersBuilt, binDividers, dividerPlates, plateLayout, shelfNote, floorPlan, NOTE_CLEAR,
        insertPlan, dividersWhy, railedLimit, HOLES_MAX, fingerSlotPlan, dividersCounted,
        countedAs } = require('../src/bins/bin.js');
// the label shelf as built, { top, depth, raised }, depth 0 for none: floorPlan's, which buildBin builds
const shelfAs = (c, iw, id, H) => floorPlan(c, iw, id, H).shelf || { top: H, depth: 0, raised: null };
const NOTE_TEXT = require('../src/bins/text.js');
const HERSHEY = require('../src/bins/font.js');
const { checkOrientation, orientationNote } = require('./orientation.js');

// the browser hand-assembles its own G; make sure core still exports everything
{
  const missing = REQUIRED_CORE.filter((f) => typeof G[f] !== 'function');
  if (missing.length) {
    console.error('core.js is missing: ' + missing.join(', '));
    process.exit(1);
  }
}

// half a cell along either axis, decided here rather than by asking the engine
const halfSize = (c) => !edgeSize(c) && (c.u % 1 !== 0 || c.v % 1 !== 0);
/* An edge bin (issue #16): one that stands on a baseplate's edge cell, the leftover past
   the whole cells, as wide as it is (edgeStrips in core.js). The engine takes its span in
   cells, a fraction, with the edge cell's width in millimetres beside it; `edge` builds
   that from the whole cells and the widths, so a case names what a person would. */
const edgeSize = (c) => c.edgeX > 0 || c.edgeY > 0;
const edge = (name, wx, ex, wy, ey, more) => Object.assign({ name, hUnits: 3 }, more || {},
  { u: wx + ex / 42, v: wy + ey / 42 }, ex ? { edgeX: ex } : {}, ey ? { edgeY: ey } : {});

const cellsExcept = (u, v, drop) => {
  const out = [];
  for (let x = 0; x < u; x++) for (let y = 0; y < v; y++)
    if (!drop.some((d) => d[0] === x && d[1] === y)) out.push([x, y]);
  return out;
};

/* The page's own fields, from its template. The sweeps run a field from its min to its
   max, so raising a cap there without the geometry to back it fails here rather than in
   somebody's slicer. */
const TEMPLATE = fs.readFileSync(path.join(__dirname, '..', 'src', 'bins', 'template.html'), 'utf8');
const fieldAttr = (id, a) => {
  const m = TEMPLATE.match(new RegExp(`id="${id}"[^>]*\\b${a}="([^"]+)"`));
  return m ? Number(m[1]) : NaN;
};

/* ---- holes in the feet: what they should be, written here rather than read from bin.js,
   so a change to the engine's numbers has to be a change to these as well ---- */
const HOLE = {
  off: 13,          // the spec's site, 13 mm from the cell centre on both axes
  fit: 0.2,         // a pocket is its magnet plus 0.2 across
  deeper: 0.4,      // and its thickness plus 0.4 deep: the spec's 2.4 for 6 x 2
  screwR: 1.5,      // M3, 3 mm across, ending 6 mm up
  screwTop: 6,
  layer: 0.2,       // the two bridging layers over a pocket under a screw
  floor: 1.85,      // the floor screws need: 0.6 over the hole's end
};
const BOTH = { magnets: true, screws: true, holesEvery: true };

/* The four sites of each cell, and whether each should be holed: in every cell, or only
   where the bin has an outer corner — where neither of the cell's neighbours along that
   corner's two edges is in the bin. */
function expectedSites(cfg) {
  const has = (x, y) => x >= 0 && y >= 0 && x < cfg.u && y < cfg.v &&
    (!cfg.cells || cfg.cells.some(([a, b]) => a === x && b === y));
  const out = [];
  for (let i = 0; i < cfg.u; i++)
    for (let j = 0; j < cfg.v; j++) {
      if (!has(i, j)) continue;
      for (const sx of [1, -1])
        for (const sy of [1, -1])
          out.push({ x: (i - (cfg.u - 1) / 2) * 42 + HOLE.off * sx,
                     y: (j - (cfg.v - 1) / 2) * 42 + HOLE.off * sy,
                     holed: !!(cfg.magnets || cfg.screws) &&
                            (!!cfg.holesEvery || (!has(i + sx, j) && !has(i, j + sy))) });
    }
  return out;
}

/* Every height at which a probe straight up from the bed at (x, y) meets the mesh,
   lowest first. Overlapping shells put internal faces in the list, so only the first one
   or two mean anything: the first surface above the bed is a hole's roof, and a point the
   bed covers starts at 0. Bucketed on a 2 mm grid, because whole drawers of sites get
   probed. */
function prober(polys) {
  const C = 2, cells = new Map();
  for (const t of G.polysToTriangles(polys)) {
    const xs = t.map((p) => p[0]), ys = t.map((p) => p[1]);
    for (let gx = Math.floor(Math.min(...xs) / C); gx <= Math.floor(Math.max(...xs) / C); gx++)
      for (let gy = Math.floor(Math.min(...ys) / C); gy <= Math.floor(Math.max(...ys) / C); gy++) {
        const k = gx + ',' + gy;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(t);
      }
  }
  return (x, y) => {
    const zs = [];
    for (const [a, b, c] of cells.get(Math.floor(x / C) + ',' + Math.floor(y / C)) || []) {
      const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (Math.abs(d) < 1e-12) continue;          // an upright face: the probe runs along it
      const l1 = ((b[0] - x) * (c[1] - y) - (c[0] - x) * (b[1] - y)) / d;
      const l2 = ((c[0] - x) * (a[1] - y) - (a[0] - x) * (c[1] - y)) / d;
      if (l1 < -1e-9 || l2 < -1e-9 || 1 - l1 - l2 < -1e-9) continue;
      zs.push(l1 * a[2] + l2 * b[2] + (1 - l1 - l2) * c[2]);
    }
    return zs.sort((p, q) => p - q).filter((z, i, s) => i === 0 || z - s[i - 1] > 1e-6);
  };
}

/* The holes have to be BUILT, not merely closed: a foot with every hole left solid is
   just as watertight and wound just as well. So every site of the bin is probed from the
   bed. Where a hole was asked for, the first surface is its roof — the pocket's for
   magnets alone, the screw's end where there is a screw — and the bed must not cover it.
   Where none was, the bed covers the site and nothing above it is a roof until the slab:
   an inner site of a corners-only bin is solid. On the first holed site the layers that
   bridge a pocket under a screw are probed one by one, and the pocket's own size. The
   pocket's polygon has a corner on each axis at the full radius, so it is open 0.02 mm
   inside that and solid 0.02 mm outside: a fit of 0.25 instead of 0.2 fails. Returns
   what is wrong. */
function holeFaults(r, cfg) {
  const at = prober(r.polys), out = [];
  const D = isFinite(cfg.magnetD) ? cfg.magnetD : 6, T = isFinite(cfg.magnetH) ? cfg.magnetH : 2;
  const rM = D / 2 + HOLE.fit / 2, depth = T + HOLE.deeper;
  const roof = cfg.screws ? HOLE.screwTop : depth;
  const sites = expectedSites(cfg), holed = sites.filter((s) => s.holed);
  const near = (z, want) => z !== undefined && Math.abs(z - want) < 1e-3;
  for (const s of sites) {
    const z = at(s.x, s.y);
    if (s.holed ? !near(z[0], roof) : !(near(z[0], 0) && z[1] >= SPEC.footH - 0.05 - 1e-6))
      out.push(`${s.holed ? 'hole' : 'solid site'} at ${s.x.toFixed(0)},${s.y.toFixed(0)} reads ` +
               z.slice(0, 2).map((v) => v.toFixed(2)).join(' then ') +
               (s.holed ? `, roof wanted at ${roof}` : ', wanted the bed and then nothing below the slab'));
  }
  const first = holed[0];
  if (first && cfg.magnets) {
    const probes = [[rM - 0.02, 0, depth, 'just inside the pocket'],
                    [rM + 0.02, 0, 0, 'just outside the pocket']];
    if (cfg.screws)
      probes.push([(HOLE.screwR + 0.9 * rM) / 2, 0, depth, 'beside the slot'],
                  [0, HOLE.screwR + 0.15, depth + HOLE.layer, 'in the slot, past the square'],
                  [HOLE.screwR - 0.1, HOLE.screwR - 0.1, depth + 2 * HOLE.layer, 'in the square, past the circle']);
    for (const [dx, dy, want, what] of probes) {
      const z = at(first.x + dx, first.y + dy)[0];
      if (!near(z, want)) out.push(`${what}: ${z === undefined ? 'nothing' : z.toFixed(2)}, wanted ${want.toFixed(2)}`);
    }
  }
  const nM = cfg.magnets ? holed.length : 0, nS = cfg.screws ? holed.length : 0;
  if (r.meta.magnets !== nM || r.meta.screws !== nS)
    out.push(`counts ${r.meta.magnets} magnets and ${r.meta.screws} screws, built ${nM} and ${nS}`);
  if (cfg.screws && r.meta.floorZ < SPEC.footH + HOLE.floor - 1e-9)
    out.push(`floor at ${r.meta.floorZ.toFixed(2)}, under the ${(SPEC.footH + HOLE.floor).toFixed(2)} screws need`);
  return out.join('; ');
}

const outDir = process.argv[2] || path.join(__dirname, '..', 'out');
fs.mkdirSync(outDir, { recursive: true });

/* Every character the font draws, written down here rather than read from it: the 94
   printable ASCII characters after the space, and the six past ASCII. In four notes of
   25, one line each on a 4x1x3. */
const ALL_GLYPHS = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
  .concat(['µ', 'Ω', '°', '±', '×', 'Ø']);
const NOTE_GLYPHS = [0, 1, 2, 3].map((k) => ALL_GLYPHS.slice(25 * k, 25 * k + 25).join(''));

const CASES = [
  { name: '1x1x3', u: 1, v: 1, hUnits: 3 },
  { name: '1x1x6', u: 1, v: 1, hUnits: 6 },
  { name: '2x1x3', u: 2, v: 1, hUnits: 3 },
  { name: '2x2x3', u: 2, v: 2, hUnits: 3 },
  { name: '3x2x4', u: 3, v: 2, hUnits: 4 },
  { name: '1x1x3-solid', u: 1, v: 1, hUnits: 3, solid: true },
  { name: '2x1x3-div', u: 2, v: 1, hUnits: 3, divX: 1 },
  { name: '3x2x5-div', u: 3, v: 2, hUnits: 5, divX: 2, divY: 1 },
  /* Removable dividers build rails instead of a wall across the cavity — four small
     prisms per divider, which is four more chances to leave a shell open. */
  { name: '2x2x3-railed', u: 2, v: 2, hUnits: 3, divX: 1, divRemovable: true },
  { name: '3x2x5-railed', u: 3, v: 2, hUnits: 5, divX: 2, divY: 1, divRemovable: true },
  { name: '1x1x1', u: 1, v: 1, hUnits: 1 },
  { name: '2x1x3-scoop', u: 2, v: 1, hUnits: 3, scoop: 8 },
  /* A scoop deeper than a lowered front wall is tall stood above it, past the height
     the bin quotes, its README and the bed check use: 14.45 mm built against 11.5 quoted
     here, and 17.95 against 15 below. It stops at the front wall's height now. Walls
     of part height stand up to a BLOAT under the quote (see binTop), so these may be
     that much under it, never over. */
  { name: '2x1x4-low-scoop', u: 2, v: 1, hUnits: 4, scoop: 8.5, under: 0.05,
    edges: { f: 0.25, b: 0.25, l: 0.25, r: 0.25 } },
  { name: '2x1x6-low-scoop', u: 2, v: 1, hUnits: 6, scoop: 12, under: 0.05,
    edges: { f: 0.25, b: 0.25, l: 0.25, r: 0.25 } },
  { name: '2x1x3-label', u: 2, v: 1, hUnits: 3, label: 12 },
  /* A thin wall under a scoop and a shelf. Both ran square into the side walls, and a
     wall under about 1.15 mm left their ends standing out through the rounded outer
     corners: 1.06 mm at 0.4, which the outline check below now catches. The lowered one
     is a 0.09 mm scoop, whose arc never rose a thousandth above the floor before it was
     welded flat. */
  { name: '1x1x3-wall0.4-scoop-label', u: 1, v: 1, hUnits: 3, wall: 0.4, scoop: 8, label: 12 },
  { name: '2x1x4-wall1-scoop-label', u: 2, v: 1, hUnits: 4, wall: 1, scoop: 8, label: 10 },
  { name: '0.5x1x3-wall0.4-scoop-label', u: 0.5, v: 1, hUnits: 3, wall: 0.4, scoop: 8, label: 10 },
  /* Dividers and rails packed up to a thin wall's corner stood out through it the same
     way: 0.36 mm for 32 dividers across a 1x1, 0.92 for 16 pairs of rails. Both ways at
     once, with a scoop and a shelf, is the four shells that meet at one corner. */
  { name: '1x1x3-wall0.4-div32', u: 1, v: 1, hUnits: 3, wall: 0.4, divX: 32 },
  { name: '1x1x3-wall0.4-rails16', u: 1, v: 1, hUnits: 3, wall: 0.4, divX: 16, divRemovable: true },
  { name: '1x1x3-wall0.4-rails-both', u: 1, v: 1, hUnits: 3, wall: 0.4, divX: 16, divY: 16,
    divRemovable: true, scoop: 8, label: 12 },
  /* A fixed divider with a face on the label shelf's front shared the shelf's top front
     edge, used four times: with its back there the two touched face to face. The first
     two were found by review; the third is the usual wall. The sweep further down finds
     every one in a range of walls and shelves. */
  { name: '1x1x3-wall0.6-div30-label12', u: 1, v: 1, hUnits: 3, wall: 0.6, divY: 30, label: 12 },
  { name: '1.5x2.5x3-wall0.4-div84-label12', u: 1.5, v: 2.5, hUnits: 3, wall: 0.4, divY: 84, label: 12 },
  { name: '1x1x3-div16-label4', u: 1, v: 1, hUnits: 3, divY: 16, label: 4 },
  { name: '1x1x1-wall0.4-low-scoop', u: 1, v: 1, hUnits: 1, wall: 0.4, scoop: 8, under: 0.05,
    edges: { f: 0.25, b: 0.25, l: 0.25, r: 0.25 }, magnets: true, screws: true, holesEvery: true },
  /* A shelf deeper than the cavity is tall: its 45 degree underside used to run down
     through the floor and out among the feet, 4 open edges from 8 mm on a 1-unit bin. */
  { name: '1x1x1-label12', u: 1, v: 1, hUnits: 1, label: 12 },
  { name: '2x1x2-label20', u: 2, v: 1, hUnits: 2, label: 20 },
  { name: '2x1x3-openfront', u: 2, v: 1, hUnits: 3, edges: { f: 0 } },
  { name: '2x2x2-tray', u: 2, v: 2, hUnits: 2, edges: { f: 0, b: 0, l: 0, r: 0 } },
  { name: '6x4x5-everything', u: 6, v: 4, hUnits: 5, divX: 2, divY: 1, scoop: 6, label: 10 },
  // carved footprints — the concave outlines the per-cell builder exists for
  { name: 'L-3x3', u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]) },
  { name: 'U-3x3', u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[1, 2]]) },
  { name: 'T-3x3', u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[0, 0], [2, 0]]) },
  { name: 'staircase-3x3', u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[1, 2], [2, 2], [2, 1]]) },
  { name: 'bigL-5x4', u: 5, v: 4, hUnits: 4, cells: cellsExcept(5, 4, [[3, 3], [4, 3], [4, 2]]) },
  /* Holes in the feet. Each of the three bodies — a rectangle's slab, a solid block, a
     carved shape's cell slabs — is split differently once screws reach up into it, so
     each gets one. The section further down builds every hole set on every shape and
     probes the holes; these are here so their STLs are written with the rest. */
  { name: '1x1x3-mag', u: 1, v: 1, hUnits: 3, magnets: true },
  { name: '2x2x3-mag-all', u: 2, v: 2, hUnits: 3, magnets: true, holesEvery: true },
  { name: '1x1x3-mag-scr', u: 1, v: 1, hUnits: 3, magnets: true, screws: true },
  { name: '3x2x4-mag-scr', u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, scoop: 8, label: 12,
    magnets: true, screws: true, holesEvery: true },
  { name: 'solid-mag-scr', u: 1, v: 1, hUnits: 3, solid: true, magnets: true, screws: true },
  { name: 'L-3x3-mag', u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]), magnets: true },
  { name: 'L-3x3-mag-scr', u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]),
    magnets: true, screws: true, holesEvery: true },
  /* Half-size bins: quarter feet under the same body, lip, dividers, scoop and label any
     bin gets, half a cell along either axis or both. The section on quarter feet further
     down probes the feet themselves; these are the shapes, and their STLs. */
  { name: '0.5x0.5x3', u: 0.5, v: 0.5, hUnits: 3 },
  { name: '0.5x0.5x1', u: 0.5, v: 0.5, hUnits: 1 },
  { name: '0.5x1x3', u: 0.5, v: 1, hUnits: 3 },
  { name: '1x0.5x3', u: 1, v: 0.5, hUnits: 3 },
  { name: '1.5x1x3', u: 1.5, v: 1, hUnits: 3 },
  { name: '1.5x1.5x3', u: 1.5, v: 1.5, hUnits: 3 },
  { name: '0.5x1x3-solid', u: 0.5, v: 1, hUnits: 3, solid: true },
  { name: '2.5x1x4-div', u: 2.5, v: 1, hUnits: 4, divX: 2 },
  { name: '0.5x2x6-railed', u: 0.5, v: 2, hUnits: 6, divY: 1, divRemovable: true },
  { name: '0.5x1x3-scoop-label', u: 0.5, v: 1, hUnits: 3, scoop: 8, label: 10 },
  { name: '1.5x1x3-scoop-label', u: 1.5, v: 1, hUnits: 3, scoop: 8, label: 10 },
  { name: '1.5x1x3-openfront', u: 1.5, v: 1, hUnits: 3, edges: { f: 0 } },
  { name: '3.5x2.5x5-everything', u: 3.5, v: 2.5, hUnits: 5, divX: 2, divY: 1, scoop: 6, label: 10 },
  /* Edge bins: the body any bin gets, on whole feet and an edge foot as wide as the edge
     cell it stands on, from the narrowest edge cell (half a cell) to a millimetre under a
     whole one, on the right, at the back, and in the corner where the two meet. The
     section on edge feet further down probes the feet themselves. */
  edge('e27x1x3', 0, 27, 1, 0),
  edge('e21x1x3', 0, 21, 1, 0),
  edge('e41x1x3', 0, 41, 1, 0),
  edge('1x e24x3', 1, 0, 0, 24),
  edge('e27x e24x3', 0, 27, 0, 24),
  edge('2+e27x1x4-div', 2, 27, 1, 0, { hUnits: 4, divX: 2, scoop: 8, label: 10 }),
  edge('1+e33x2+e22-every', 1, 33, 2, 22, { hUnits: 5, divX: 1, divY: 1, scoop: 6, label: 10 }),
  edge('e30x2x6-railed', 0, 30, 2, 0, { hUnits: 6, divY: 1, divRemovable: true }),
  edge('e36x1x3-solid', 0, 36, 1, 0, { solid: true }),
  edge('e25x1x3-openfront', 0, 25, 1, 0, { edges: { f: 0 } }),
  edge('e29x1x3-nolip', 0, 29, 1, 0, { lip: false }),
  // a raised note on an edge bin's shelf, probed with the other notes further down
  edge('e31x1x3-note', 0, 31, 1, 0, { label: 12, labelMode: 1, note: 'M3', fit: { lines: 1, cut: false } }),
  /* A bin's note raised on its label shelf: the shelf a millimetre lower and the letters
     standing on it, every stroke a pile of convex shells (text.js). On one line and on
     two, cut short, at both ends of the wall's range, on a half-size bin and over holes
     in the feet, and every glyph the font has in the four after those. `fit` is what the
     section on raised notes further down expects of each; it probes them all. */
  { name: '1x1x3-note', u: 1, v: 1, hUnits: 3, label: 12, labelMode: 1, note: 'M3 screws',
    fit: { lines: 1, cut: false } },
  { name: '2x1x2-note', u: 2, v: 1, hUnits: 2, label: 12, labelMode: 1, note: 'Drill bits 1-6 mm',
    fit: { lines: 1, cut: false } },
  { name: '4x1x3-note', u: 4, v: 1, hUnits: 3, label: 12, labelMode: 1, note: 'Assorted M3 M4 nuts, washers',
    fit: { lines: 1, cut: false } },
  { name: '1x1x3-note-2lines', u: 1, v: 1, hUnits: 3, label: 12, labelMode: 1, note: 'Resistors 10k to 100k',
    fit: { lines: 2, cut: false } },
  { name: '1x1x3-note-cut', u: 1, v: 1, hUnits: 3, label: 12, labelMode: 1, note: 'Assorted M3 M4 nuts, washers',
    fit: { cut: true } },
  { name: '1x1x3-note-wall0.4', u: 1, v: 1, hUnits: 3, wall: 0.4, label: 12, labelMode: 1, note: 'M3 screws',
    fit: { lines: 1, cut: false } },
  { name: '1x1x3-note-wall3', u: 1, v: 1, hUnits: 3, wall: 3, label: 12, labelMode: 1, note: 'M3 screws',
    fit: { lines: 1, cut: false } },
  /* A wall under about 1.15 mm builds the shelf over the cavity's rounded outline, a
     millimetre lower with letters on it as at any other wall. Across the thin range, with
     a note cut short so its letters run the band from end to end, and on a half cell. */
  { name: '1x1x3-note-wall0.8', u: 1, v: 1, hUnits: 3, wall: 0.8, label: 12, labelMode: 1, note: 'M3 screws',
    fit: { lines: 1, cut: false } },
  { name: '1x1x3-note-wall1', u: 1, v: 1, hUnits: 3, wall: 1, label: 12, labelMode: 1, note: 'M3 screws',
    fit: { lines: 1, cut: false } },
  { name: '1x1x3-note-wall0.4-cut', u: 1, v: 1, hUnits: 3, wall: 0.4, label: 12, labelMode: 1,
    note: 'Assorted M3 M4 nuts, washers', fit: { cut: true } },
  { name: '0.5x1x3-note-wall0.4', u: 0.5, v: 1, hUnits: 3, wall: 0.4, label: 12, labelMode: 1, note: 'M2',
    fit: { lines: 1, cut: false } },
  { name: '0.5x1x3-note', u: 0.5, v: 1, hUnits: 3, label: 12, labelMode: 1, note: 'M2',
    fit: { lines: 1, cut: false } },
  /* Dividers stand from the floor to H, through the shelf and anything on it, so the
     letters go in the widest space between them and keep 0.4 mm off each: a fixed one is
     a wall thick, a removable one the rails either side of the slot its plate slides
     down. Ones across the other way that cross the shelf split it front from back, and
     the letters take the deeper part. The section on raised notes holds every corner of
     every letter 0.4 clear of each divider's footprint, worked out from the bin's own
     numbers; a bin whose dividers leave no room for any of it is with the bins that
     print nothing. */
  { name: '1x1x3-note-div1', u: 1, v: 1, hUnits: 3, label: 12, divX: 1, labelMode: 1, note: 'M3 screws',
    fit: { lines: 2, cut: false } },
  { name: '3x1x3-note-div2', u: 3, v: 1, hUnits: 3, label: 12, divX: 2, labelMode: 1,
    note: 'Assorted M3 M4 nuts', fit: { lines: 2, cut: false } },
  { name: '1x1x3-note-wall0.4-div1', u: 1, v: 1, hUnits: 3, wall: 0.4, label: 12, divX: 1, labelMode: 1,
    note: 'M3 screws', fit: { lines: 2, cut: false } },
  { name: '2x1x3-note-rails1', u: 2, v: 1, hUnits: 3, label: 12, divX: 1, divRemovable: true,
    labelMode: 1, note: 'M3 screws', fit: { lines: 1, cut: false } },
  { name: '1x1x3-note-rails2', u: 1, v: 1, hUnits: 3, label: 12, divX: 2, divRemovable: true,
    labelMode: 1, note: 'M2 nuts', fit: { lines: 2, cut: true } },
  { name: '1x1x3-note-divY3', u: 1, v: 1, hUnits: 3, label: 12, divY: 3, labelMode: 1, note: 'M3 screws',
    fit: { lines: 1, cut: false } },
  { name: '2x2x4-note-div-both', u: 2, v: 2, hUnits: 4, label: 16, divX: 1, divY: 5, labelMode: 1,
    note: 'Fuses 5A, 10A', fit: { lines: 1, cut: false } },
  { name: '2x2x4-note-rails-both', u: 2, v: 2, hUnits: 4, label: 16, divX: 1, divY: 5, divRemovable: true,
    labelMode: 1, note: 'Fuses 5A, 10A', fit: { lines: 1, cut: false } },
  /* A removable divider asked for where none fits (a half cell with 5 mm walls and a 5 mm
     plate) is not built, so the note has the shelf to itself: it was fitted between
     dividers that are not there, and refused as if they were. */
  { name: '0.5x1x4-note-rails-none', u: 0.5, v: 1, hUnits: 4, wall: 5, label: 12, divX: 1, divRemovable: true,
    divT: 5, divClr: 1, labelMode: 1, note: 'M3 screws', fit: { lines: 2, cut: true } },
  /* Removable plates along stay in front of the label shelf (railedLimit): asked for 3
     on a 1 x 0.5 and 6 on a 1 x 1, these are built with one, and the note prints behind
     it, where the ones asked for would have cut the shelf too short for it. */
  { name: '1x0.5x6-note-rails-along', u: 1, v: 0.5, hUnits: 6, label: 12, divY: 3, divRemovable: true,
    labelMode: 1, note: 'M3 screws', fit: { lines: 1, cut: false } },
  { name: '1x1x6-note-rails-along6', u: 1, v: 1, hUnits: 6, label: 12, divY: 6, divRemovable: true,
    labelMode: 1, note: 'M3 screws', fit: { lines: 1, cut: false } },
  { name: '2x1x3-note-mag-scr', u: 2, v: 1, hUnits: 3, label: 12, labelMode: 1, note: 'Fuses 5A, 10A',
    magnets: true, screws: true, fit: { lines: 1, cut: false } },
  ...NOTE_GLYPHS.map((note, i) => ({ name: `4x1x3-glyphs-${i + 1}`, u: 4, v: 1, hUnits: 3, label: 12,
                                      labelMode: 1, note, fit: { lines: 1, cut: false } })),
  /* Holes across the floor for what goes in the bin (insert: 1 AA, 2 AAA, 3 18650, 4 1/4
     inch hex bits), one tile per hole (holeLayout). Every preset on the four footprints
     the spec counted, then beside a shelf and under a raised note, at both ends of the
     wall's range, on half-size bins, over holes in the feet, in a tray, cut to the room
     the bin has, typed deeper than automatic, at both ends of the clearance field, at
     both other smoothnesses, and a 6x4 to time. `holes` is how many the section on holes
     further down expects, from the spec's table and not from the engine; `depth` is
     written where it is not the automatic third of the item. */
  ...[['aa', 1, 4, [4, 8, 16, 28]], ['aaa', 2, 4, [9, 18, 36, 54]], ['18650', 3, 5, [1, 3, 9, 15]],
      ['hex', 4, 3, [16, 40, 80, 120]]].flatMap(([tag, insert, hUnits, counts]) =>
    [[1, 1], [2, 1], [2, 2], [3, 2]].map(([u, v], k) =>
      ({ name: `${u}x${v}x${hUnits}-${tag}`, u, v, hUnits, insert, holes: counts[k] }))),
  { name: '2x1x4-hex-label', u: 2, v: 1, hUnits: 4, insert: 4, label: 12, holes: 20 },
  { name: '2x1x4-hex-note', u: 2, v: 1, hUnits: 4, insert: 4, label: 12, labelMode: 1, note: 'Hex bits',
    fit: { lines: 1, cut: false }, holes: 20 },
  /* Asked for dividers and a scoop too, which holes leave off, so the letters have the
     whole shelf: one line each, where between those dividers both would take two. */
  { name: '2x1x4-hex-note-div', u: 2, v: 1, hUnits: 4, insert: 4, label: 12, labelMode: 1, divX: 2, divY: 1,
    scoop: 8, note: 'Hex bits 1/4 inch', fit: { lines: 1, cut: false }, holes: 20 },
  { name: '1x1x4-aa-note-div1', u: 1, v: 1, hUnits: 4, insert: 1, label: 12, labelMode: 1, divX: 1,
    note: 'AA cells', fit: { lines: 1, cut: false }, holes: 2 },
  { name: '1x1x4-hex-wall0.4', u: 1, v: 1, hUnits: 4, insert: 4, wall: 0.4, holes: 16 },
  { name: '1x1x4-hex-wall3', u: 1, v: 1, hUnits: 4, insert: 4, wall: 3, holes: 12 },
  { name: '0.5x1x3-hex', u: 0.5, v: 1, hUnits: 3, insert: 4, holes: 8 },
  { name: '1.5x1.5x3-aaa', u: 1.5, v: 1.5, hUnits: 3, insert: 2, holes: 16, depth: 14.5 },
  { name: '2x2x3-hex-feet', u: 2, v: 2, hUnits: 3, insert: 4, holes: 80, ...BOTH },
  { name: '2x1x3-hex-tray', u: 2, v: 1, hUnits: 3, insert: 4, edges: { f: 0, b: 0, l: 0, r: 0 }, holes: 40 },
  // 21 mm tall: the block stops 0.5 under the rim, 14.5 over the floor, short of 16.8
  { name: '1x1x3-aa-room', u: 1, v: 1, hUnits: 3, insert: 1, holes: 4, depth: 14.5 },
  { name: '1x1x5-hex-typed', u: 1, v: 1, hUnits: 5, insert: 4, insertDepth: 20, holes: 16, depth: 20 },
  { name: '1x1x4-aa-clr1', u: 1, v: 1, hUnits: 4, insert: 1, holeClr: 1, holes: 4 },
  { name: '1x1x3-hex-clr-0.3', u: 1, v: 1, hUnits: 3, insert: 4, holeClr: -0.3, holes: 16 },
  { name: '1x1x4-aa-smooth8', u: 1, v: 1, hUnits: 4, insert: 1, arcSegs: 8, holes: 4 },
  { name: '1x1x4-aa-smooth24', u: 1, v: 1, hUnits: 4, insert: 1, arcSegs: 24, holes: 4 },
  { name: '6x4x5-hex', u: 6, v: 4, hUnits: 5, insert: 4, holes: 558 },
  /* A tray past a hundred thousand polygons, which a spread into push() could not pass
     as arguments: it threw, and the page had no parts and no Checks. 23 x 30. */
  { name: '7x9x3-aaa', u: 7, v: 9, hUnits: 3, insert: 2, holes: 690, depth: 14.5 },
  /* Tiles whose corner a neighbour's ray landed on within a micron, so the two were one
     vertex and edges stood open (10, 10, 16 and 4 of them), or did at a weld of 5 to 10
     microns (36 and 14) where the same bins without holes weld clean. */
  { name: '1.5x1x4-aa-wall10', u: 1.5, v: 1, hUnits: 4, wall: 10, insert: 1, holes: 2 },
  { name: '1x1.5x4-aa-wall10', u: 1, v: 1.5, hUnits: 4, wall: 10, insert: 1, holes: 2 },
  { name: '3x3x6-18650-wall2.7', u: 3, v: 3, hUnits: 6, wall: 2.7, insert: 3, holes: 25 },
  { name: '3x4x3-18650-label', u: 3, v: 4, hUnits: 3, wall: 2.7, insert: 3, label: 12, holes: 35,
    depth: 13.3 },
  { name: '2x3x2-aa-low-feet', u: 2, v: 3, hUnits: 2, wall: 2, insert: 1, insertDepth: 1000, magnets: true,
    screws: true, edges: { f: 0.66, b: 1, l: 1, r: 0.5 }, holes: 28, depth: 6.85 },
  { name: '4x2.5x6-18650-wall0.4', u: 4, v: 2.5, hUnits: 6, wall: 0.4, insert: 3, magnets: true,
    holesEvery: true, holes: 32 },
  /* Hex bits in a thin-walled bin without a lip: 0.8 mm off the straight walls, a corner
     hole came 0.72 from the rounded corner. */
  { name: '2x4x6-hex-wall0.4-low', u: 2, v: 4, hUnits: 6, wall: 0.4, insert: 4,
    edges: { f: 0, b: 1, l: 0, r: 0.5 }, holes: 180 },
  /* Finger slots, a U-shaped dip in the top of a wall, one per compartment. At three
     heights and the tallest, on each wall, between dividers and rails, beside a scoop, a
     label shelf and a raised note, at both ends of the wall's range, on half-size bins,
     over holes in the feet and across the floor, and on a lowered and an open wall.
     `slots` is how many each wall should get, worked out here from the spec and not read
     from the engine; the section on finger slots further down measures every one. */
  { name: '1x1x2-slot-f', u: 1, v: 1, hUnits: 2, fingerSlots: { f: true }, slots: { f: 1 } },
  { name: '1x1x3-slot-f', u: 1, v: 1, hUnits: 3, fingerSlots: { f: true }, slots: { f: 1 } },
  { name: '1x1x6-slot-f', u: 1, v: 1, hUnits: 6, fingerSlots: { f: true }, slots: { f: 1 } },
  // half way down is past where the two sides meet: it stops there
  { name: '1x1x10-slot-f', u: 1, v: 1, hUnits: 10, fingerSlots: { f: true }, slots: { f: 1 } },
  { name: '2x1x3-slot-fb', u: 2, v: 1, hUnits: 3, fingerSlots: { f: true, b: true }, slots: { f: 1, b: 1 } },
  { name: '2x1x3-slot-lr', u: 2, v: 1, hUnits: 3, fingerSlots: { l: true, r: true }, slots: { l: 1, r: 1 } },
  // the back slot takes the shelf, so nothing keeps the side ones off it
  { name: '3x2x4-slot-all', u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, scoop: 8, label: 12,
    fingerSlots: { f: true, b: true, l: true, r: true }, slots: { f: 3, b: 3, l: 2, r: 2 } },
  { name: '3x2x4-slot-lr-label', u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, scoop: 8, label: 12,
    fingerSlots: { l: true, r: true }, slots: { l: 2, r: 2 } },
  { name: '3x2x4-slot-b-note', u: 3, v: 2, hUnits: 4, label: 12, labelMode: 1, note: 'M3 screws',
    fingerSlots: { b: true }, slots: { b: 1 }, noNote: 'slot' },
  { name: '3x2x5-slot-railed', u: 3, v: 2, hUnits: 5, divX: 2, divY: 1, divRemovable: true,
    fingerSlots: { f: true, b: true, l: true, r: true }, slots: { f: 3, b: 3, l: 2, r: 2 } },
  /* Compartments between the dividers as built: two removable ones asked for, but at a
     10 mm wall a half cell deep the plate would have no length (railedLimit's 'length'),
     so none is built and each wall has one compartment, and one slot. Fixed ones there
     would leave three, each too narrow for one. */
  { name: '1x0.5x4-slot-no-rails', u: 1, v: 0.5, hUnits: 4, wall: 10, divX: 2, divRemovable: true,
    fingerSlots: { f: true, b: true }, slots: { f: 1, b: 1 } },
  // a 12 mm scoop stands 6 mm over a 3-unit slot's bottom: the slot holds it under
  { name: '2x1x3-slot-scoop', u: 2, v: 1, hUnits: 3, scoop: 12, fingerSlots: { f: true }, slots: { f: 1 } },
  { name: '1x1x6-slot-scoop', u: 1, v: 1, hUnits: 6, scoop: 20, label: 12,
    fingerSlots: { f: true, l: true, r: true }, slots: { f: 1, l: 1, r: 1 } },
  { name: '2x1x3-slot-wall3', u: 2, v: 1, hUnits: 3, wall: 3, fingerSlots: { f: true, l: true },
    slots: { f: 1, l: 1 } },
  { name: '2x1x3-slot-wall0.4', u: 2, v: 1, hUnits: 3, wall: 0.4,
    fingerSlots: { f: true, b: true, l: true, r: true }, slots: { f: 1, b: 1, l: 1, r: 1 } },
  // a side half a cell long has a 13 mm straight: too short for one
  { name: '0.5x1x3-slot-all', u: 0.5, v: 1, hUnits: 3,
    fingerSlots: { f: true, b: true, l: true, r: true }, slots: { l: 1, r: 1 } },
  { name: '1.5x1x3-slot-all', u: 1.5, v: 1, hUnits: 3, scoop: 8, label: 10,
    fingerSlots: { f: true, b: true, l: true, r: true }, slots: { f: 1, b: 1, l: 1, r: 1 } },
  { name: '2x2x3-slot-mag-scr', u: 2, v: 2, hUnits: 3, ...BOTH, fingerSlots: { f: true, r: true },
    slots: { f: 1, r: 1 } },
  // a slot stops half a millimetre over the block the holes are in
  { name: '2x1x4-slot-hex', u: 2, v: 1, hUnits: 4, insert: 4, holes: 40, fingerSlots: { f: true, l: true },
    slots: { f: 1, l: 1 } },
  { name: '2x1x5-slot-aa-label', u: 2, v: 1, hUnits: 5, insert: 1, label: 12, holes: 4,
    fingerSlots: { f: true, l: true }, slots: { f: 1, l: 1 } },
  /* A back slot takes the label shelf, and the holes spread into its room: 4 AA cells,
     where keeping in front of a shelf that is not there left room for 2. */
  { name: '1x1x4-slot-b-aa-L12', u: 1, v: 1, hUnits: 4, insert: 1, label: 12, holes: 4,
    fingerSlots: { b: true }, slots: { b: 1 } },
  /* Spread into its room, the AAA cells' block stands 0.5 under the rim, too high for the
     slot, so they keep in front of where the shelf would be, which leaves room for none,
     and the page is told they gave way (holesGaveWay) rather than that the shelf took it,
     and why: too high for the slot in the back wall. */
  { name: '1x0.5x3-slot-b-aaa-L8', u: 1, v: 0.5, hUnits: 3, insert: 2, label: 8,
    fingerSlots: { b: true }, slots: { b: 1 }, gave: 'high:b' },
  /* Spread into its room, 2 AA cells would fit, but their block would stand too high for
     the slot in the lowered front wall. The holes take the shelf's room only where that
     costs no slot the shelf's layout builds: they keep in front of where the shelf would be,
     which leaves room for none, and both are built. */
  { name: '1x0.5x3-slot-fb-aa-L8', u: 1, v: 0.5, hUnits: 3, insert: 1, insertDepth: 8, label: 8,
    edges: { f: 0.5 }, fingerSlots: { f: true, b: true }, slots: { f: 1, b: 1 }, gave: 'high:f' },
  /* Spread into its room, the hex bits would come to 2009 holes, past the 2000 one bin is
     built with, which builds none: they keep in front of where the shelf would be, 1960 of
     them, and the slot builds over them. */
  { name: '9x8.5x3-slot-b-hex-L8', u: 9, v: 8.5, hUnits: 3, insert: 4, holeClr: -0.3, label: 8, holes: 1960,
    fingerSlots: { b: true }, slots: { b: 1 }, gave: 'many' },
  // on a thick wall the outer face is the wider: the inner one, where a finger goes, is to spec
  { name: '2x1x3-slot-wall5', u: 2, v: 1, hUnits: 3, wall: 5, fingerSlots: { f: true, l: true },
    slots: { f: 1, l: 1 } },
  // from the lowered wall's own top, off its ramps
  { name: '2x1x3-slot-low', u: 2, v: 1, hUnits: 3, edges: { f: 0.5 }, fingerSlots: { f: true, l: true },
    slots: { f: 1, l: 1 } },
  { name: '1x1x4-slot-low', u: 1, v: 1, hUnits: 4, edges: { f: 0.5, l: 0.75 },
    fingerSlots: { f: true, l: true, b: true }, slots: { f: 1, l: 1, b: 1 } },
  { name: '2x1x3-slot-open', u: 2, v: 1, hUnits: 3, edges: { f: 0 }, fingerSlots: { f: true, l: true },
    slots: { l: 1 } },
  /* On bins with removable plates that fit: the plates across cut to the scoop, which a
     front slot holds lower than they need it (a 2-unit bin, where they hold it lower than
     its height does: 3.62 under the slot, 6.60 for the plates, 7.25 for the height); plates
     both ways, which halve, with slots on the walls either way; plates along standing on
     the scoop under the slot (on 8 units a 20 mm slot's sides meet above half way, and
     the scoop it holds reaches the first plate along); and a back slot over the shelf
     the plates across are notched through, which the plates along no longer keep in front
     of: 6 of them, where 5 stand in front of a 12 mm shelf. The section on finger slots on
     removable bins measures each. */
  { name: '2x1x2-slot-f-plates', u: 2, v: 1, hUnits: 2, divX: 2, divRemovable: true, scoop: 10,
    fingerSlots: { f: true }, slots: { f: 3 } },
  { name: '3x2x4-slot-flr-plates', u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, divRemovable: true, scoop: 20,
    fingerSlots: { f: true, l: true, r: true }, slots: { f: 3, l: 2, r: 2 } },
  { name: '2x2x8-slot-flr-stand', u: 2, v: 2, hUnits: 8, divX: 1, divY: 3, divRemovable: true, scoop: 30,
    fingerSlots: { f: true, l: true, r: true }, slots: { f: 2, l: 4, r: 4 } },
  { name: '3x2x4-slot-b-plates-L12', u: 3, v: 2, hUnits: 4, divX: 2, divY: 6, divRemovable: true, scoop: 8, label: 12,
    fingerSlots: { b: true }, slots: { b: 3 } },
  /* The slot takes the lip, so the plates along are as many as fit with no notch to keep
     clear of its corners: 11, where the lip's rule allows 10 (#58-SF-A); and with a plate
     across as well, whose rails the two slots keep off. */
  { name: '1x1x3-slot-f-plates-32', u: 1, v: 1, hUnits: 3, wall: 0.4, divY: 32, divRemovable: true,
    fingerSlots: { f: true }, slots: { f: 1 } },
  { name: '2x1x3-slot-f-plates-1x32', u: 2, v: 1, hUnits: 3, wall: 0.4, divX: 1, divY: 32, divRemovable: true,
    fingerSlots: { f: true }, slots: { f: 2 } },
  /* Counted without the lip's rule, the bin keeps its lip for the holes, which are laid
     out clear of it (#58-SF-C). None fit in front of the shelf, and spread into its room
     they would stand too high for the back slot, so the slot is built, the shelf goes, and
     the plates along are as many as fit with none: 2 and 4. Counted as a bin with no lip at
     all, a row of AAA cells and one of hex bits fitted in front of the shelf, held the back
     wall too low for a slot, and kept 1 plate in front of a shelf that is not built. */
  { name: '1x0.5x2-slot-b-aaa-L8-note-plates', u: 1, v: 0.5, hUnits: 2, wall: 0.4, insert: 2, label: 8, labelMode: 1,
    note: 'AA cells', divY: 2, divRemovable: true, fingerSlots: { b: true }, slots: { b: 1 }, gave: 'high:b', noNote: 'slot' },
  { name: '2.5x0.5x2-slot-fbr-hex-L14-plates', u: 2.5, v: 0.5, hUnits: 2, scoop: 20, insert: 4, holeClr: 1, label: 14,
    divY: 8, divRemovable: true, fingerSlots: { f: true, b: true, r: true }, slots: { f: 1, b: 1 }, gave: 'high:fb' },
];

/* Removable plates with a note raised on the label shelf: plates across, along and both,
   with and without a scoop, the lip on, on 2- and 3-unit bins. The shelf is a millimetre
   lower with letters on it, and on the 2-unit bins a millimetre shallower too (7 mm where
   a plain one is 8), and the letters stand on it between the plates across, which pass
   it through notches. The plates are dropped in below with the rest; the letters are
   held clear of them with the other notes. */
const NOTE_PLATES = [];
for (const hUnits of [2, 3])
  for (const [u, v] of [[1, 1], [2, 1], [2, 2], [3, 2]])
    for (const scoop of [0, 8])
      for (const [divX, divY] of [[1, 0], [2, 0], [3, 0], [0, 1], [0, 2], [1, 1], [2, 1], [3, 2]])
        NOTE_PLATES.push([`${u}x${v}x${hUnits}${scoop ? ', scoop' : ''}, ${divX} across and ${divY} along`,
                          { u, v, hUnits, label: 12, scoop, divX, divY, divRemovable: true, labelMode: 1, note: 'M3' }]);

/* A removable bin's plates against a note raised on its label shelf (shelfNote's `s`),
   from the layout the bin is built from (plateLayout), so it is the notches as cut. The
   plates across pass the shelf through a notch each, which has to be there, through the
   lowered shelf, at the letters' own depth; every letter has to keep 0.4 mm off each
   notch, and off the plate's slot and the rails either side of it, which take in the
   plate and its notch. The same of the plates along, which stay in front of the shelf.
   `zf` is the floor's top: nothing in a notch stands above it. */
function plateNoteFaults(cfg, at, s, zf) {
  const BLOAT = 0.05, RAIL_T = 1.2, out = [];
  const L = plateLayout(cfg, dividersBuilt(cfg));
  if (!s.fit || !L.railed) return { out, notch: Infinity, rail: Infinity };
  const corners = NOTE_TEXT.noteShells(G, s.fit.segs, s.top, s.top + 0.6).flatMap((p) => p.verts);
  const ys = corners.map((p) => p[1]), yl = (Math.min(...ys) + Math.max(...ys)) / 2;
  const off = (v, lo, hi) => Math.max(lo - v, v - hi);      // over 0 outside lo..hi
  const W = L.slot + BLOAT / 2, R = L.slot + RAIL_T;
  let notch = Infinity, rail = Infinity;
  for (const p of L.pX) {
    if (L.printed) {
      const z = at(p, yl), top = z.length ? z[z.length - 1] : -Infinity;
      if (top > zf + 1e-6) out.push(`the shelf not notched at ${p.toFixed(2)}, ${top.toFixed(2)} high`);
      for (const [x] of corners) notch = Math.min(notch, off(x, p - W, p + W));
    }
    for (const [x] of corners) rail = Math.min(rail, off(x, p - R, p + R));
  }
  for (const q of L.pY) for (const [, y] of corners) rail = Math.min(rail, off(y, q - R, q + R));
  if (notch < 0.4 - 1e-6) out.push(`a letter ${notch < 0 ? `${(-notch).toFixed(2)} mm into` : `only ${notch.toFixed(2)} mm off`} a notch`);
  if (rail < 0.4 - 1e-6) out.push(`a letter ${rail < 0 ? `${(-rail).toFixed(2)} mm into` : `only ${rail.toFixed(2)} mm off`} a plate's rails`);
  return { out, notch, rail };
}

/* Every carved footprint builds one outer fillet per reflex corner, and every one of
 * them used to be inside out: a closed 212-triangle shell of -214.259 mm³. Watertight,
 * zero bad edges, and the total volume stayed positive because it was one shell among
 * forty in a pile of overlapping ones — which is exactly the gap the orientation check
 * exists to close. sweptSector traced the band as `outer` forward then `inner` reversed,
 * which is only anticlockwise while `outer` is the larger radius; the concave case
 * passes them the other way round. It now sorts them by radius before tracing. */
const orientQuarantine = (cs, r) => cs.orientQuarantine
  ? (r.ok ? '  ORIENTATION NOW CLEAN — take it out of quarantine' : `  known: ${cs.orientQuarantine}`)
  : '';

/* How far a bin stands out through its outline above the feet: the spec's, rounded
   corners and all, with the bin's extra clearance taken off every side, and each corner
   the chords it is built from rather than the arc they stand for. The bounding box
   cannot see a corner: the scoop's square ends stood 1.06 mm out through a 0.4 mm
   wall's corners with the box exactly right, and so did dividers and rails packed up to
   one. The arc could not see a poke under a chord's sagitta, 8 µm at the default 12
   segments and 18 µm at 8, nor anything standing out by less than the clearance. So a
   vertex is measured against each straight side and each chord, and the most it stands
   out past any of them is how far it is outside: exact where a side is nearest, a little
   short of it at a corner of the outline, and outside is outside either way.
   The clearance moves every side in and keeps the corners' centres, so their radius is
   the spec's less the clearance. That is the outline the feet are built to at their
   top, which the body overlaps by a BLOAT. The body's own corners keep the spec's radius
   about centres moved in, so they stand inside it, by 0.41 of the clearance on the
   diagonal, and measured against those the feet's overlap would stand out by as much.
   Carved shapes have outlines of their own and are left to the box. */
function outsideBy(r, cfg) {
  if (cfg.cells) return 0;
  const s = cfg.shrink || 0, n = cfg.arcSegs || 12, R = SPEC.r - s, seg = Math.PI / (2 * n);
  const ox = ((cfg.u - 1) * 42 + 41.5) / 2 - SPEC.r, oy = ((cfg.v - 1) * 42 + 41.5) / 2 - SPEC.r;
  const chords = [];
  for (let k = 0; k < n; k++) {
    const m = (k + 0.5) * seg, cx = Math.cos(m), cy = Math.sin(m);
    chords.push([cx, cy, ox * cx + oy * cy + R * Math.cos(seg / 2)]);
  }
  let out = 0;
  for (const p of r.polys) for (const v of p.verts) {
    if (v[2] <= 4.75 + 1e-6) continue;
    const x = Math.abs(v[0]), y = Math.abs(v[1]);
    let o = Math.max(x - ox - R, y - oy - R);
    for (const [cx, cy, h] of chords) o = Math.max(o, x * cx + y * cy - h);
    out = Math.max(out, o);
  }
  return out;
}

let bad = 0;
console.log('case            tris   W x D x H (mm)        zmin   zmax   mesh');
for (const cs of CASES) {
  let r;
  try {
    r = buildBin(G, cs);
  } catch (e) {
    console.log(`${cs.name.padEnd(14)} BUILD FAILED: ${e.message}`);
    bad++; continue;
  }
  const tris = G.polysToTriangles(r.polys);
  let zmin = Infinity, zmax = -Infinity, xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const p of r.polys) for (const v of p.verts) {
    zmin = Math.min(zmin, v[2]); zmax = Math.max(zmax, v[2]);
    xmin = Math.min(xmin, v[0]); xmax = Math.max(xmax, v[0]);
    ymin = Math.min(ymin, v[1]); ymax = Math.max(ymax, v[1]);
  }
  /* Bins ARE watertight and must stay so. An earlier build leaked 218 boundary
     edges because triangulateRing's ear clipper bailed out silently on a thin ring,
     and a slicer reported them as non-manifold. Every edge must now be shared by
     exactly two faces — boundary edges (used once) are holes, and anything used
     more than twice is two shells meeting on a plane instead of overlapping. */
  const man = G.checkManifold(r.polys);
  const pct = 100 * man.bad / man.edges;
  const ok = man.bad === 0;
  /* Watertight says nothing about which way a face points, and a bin is a pile of
     overlapping shells, so the sign of the total volume says nothing either. See
     orientation.js: per-shell volume, directed-edge balance and coplanar folds. */
  const ori = checkOrientation(r.polys);
  const dims = `${(xmax - xmin).toFixed(2)} x ${(ymax - ymin).toFixed(2)} x ${(zmax - zmin).toFixed(2)}`;

  // expected footprint straight from the spec, independent of the builder
  const expW = (cs.u - 1) * 42 + 41.5, expD = (cs.v - 1) * 42 + 41.5;
  /* A carved shape spans its bounding box to the same tolerance as a plain one now
     that its convex corners follow the spec arc. It used to need 0.2 mm of slack
     because square corners put it 1.55 mm outside the Gridfinity profile diagonally
     and 0.1 mm over on the flats. */
  const tol = 0.02;
  const wOk = Math.abs((xmax - xmin) - expW) < tol && Math.abs((ymax - ymin) - expD) < tol;
  // ...and inside the spec's outline, rounded corners and all: see outsideBy
  const out = outsideBy(r, cs);
  const oOk = out < 0.001;
  /* The stacking PITCH is always hUnits*7 — that is what a bin occupies in a stack.
     The real height can be less: a tray with every wall open is just its floor, so
     compare zmax against meta.totalH and check the pitch separately. */
  const hOk = zmax - r.meta.totalH < 0.02 && r.meta.totalH - zmax < (cs.under || 0.02) &&
              Math.abs(r.meta.H - cs.hUnits * 7) < 0.001 &&
              zmin > -0.001;

  console.log(`${cs.name.padEnd(14)} ${String(tris.length).padStart(6)}  ${dims.padEnd(20)} ` +
              `${zmin.toFixed(3).padStart(6)} ${zmax.toFixed(3).padStart(6)}  ` +
              `${ok ? 'watertight' : man.bad + ' BAD EDGES'}`.padStart(12) +
              `${wOk ? '' : '  FOOTPRINT MISMATCH exp ' + expW + 'x' + expD}` +
              `${oOk ? '' : '  OUTSIDE THE OUTLINE by ' + out.toFixed(3) + ' mm'}` +
              `${hOk ? '' : '  HEIGHT MISMATCH: zmax ' + zmax.toFixed(2) + ' vs totalH ' + r.meta.totalH.toFixed(2) + ', pitch ' + r.meta.H}`);
  /* A carved shape is still a bin: it takes a stacking lip like any other, so it
     must report one and stand the same height as the rectangle of the same units.
     Losing the lip silently would make anything carved unstackable. A half-size bin
     is held to the same: it stacks on a half-size bin as a bin sits on a plate. */
  let lipOk = true;
  // a finger slot takes the lip, as a lowered wall does: the section on them checks that
  if ((cs.cells || halfSize(cs)) && !cs.solid && !cs.edges && !cs.slots && cs.lip !== false) {
    const expTotal = cs.hUnits * 7 + 3.95;
    lipOk = r.meta.hasLip === true && Math.abs(r.meta.totalH - expTotal) < 0.001;
    if (!lipOk) console.log(`${''.padEnd(14)}  LIP MISSING: hasLip ${r.meta.hasLip}, ` +
      `totalH ${r.meta.totalH.toFixed(2)} vs ${expTotal.toFixed(2)}`);
  }
  if (!ori.ok || cs.orientQuarantine)
    console.log(`${''.padEnd(14)}  ${ori.shells} shells, ${ori.volume.toFixed(1)} mm3   ` +
                `${orientationNote(ori)}${orientQuarantine(cs, ori)}`);
  if (!ok || !wOk || !oOk || !hOk || !lipOk) bad++;
  if (cs.orientQuarantine ? ori.ok : !ori.ok) bad++;
  // a half-size bin's feet take no holes whatever its boxes say (the half-size section)
  if ((cs.magnets || cs.screws) && !halfSize(cs)) {
    const f = holeFaults(r, cs);
    if (f) { console.log(`${''.padEnd(14)}  HOLES WRONG: ${f}`); bad++; }
  }

  fs.writeFileSync(path.join(outDir, `bin-${cs.name}.stl`),
                   Buffer.from(G.stlBinary(r.polys, cs.name)));
}

/* cross-section audit: slice the real mesh and compare against the spec profile.
   maxAbs catches the flats; maxRad catches the corner arcs. Expected values come
   from the published spec, not from bin.js. */
function sectionExtents(polys, z) {
  const tris = G.polysToTriangles(polys);
  let maxAbs = 0, maxRad = 0, hits = 0;
  for (const t of tris) {
    for (let i = 0; i < 3; i++) {
      const a = t[i], b = t[(i + 1) % 3];
      if ((a[2] - z) * (b[2] - z) >= 0) continue;
      const s = (z - a[2]) / (b[2] - a[2]);
      const x = a[0] + s * (b[0] - a[0]), y = a[1] + s * (b[1] - a[1]);
      maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y));
      maxRad = Math.max(maxRad, Math.hypot(x, y));
      hits++;
    }
  }
  return { maxAbs, maxRad, hits };
}
/* A foot with holes in it is built from a dozen pieces rather than one sweep, and the
   pieces that carry its outside are the same rings clipped. So the holed foot is sliced
   too, against the spec and against the plain foot: holes are allowed to change what is
   inside the foot and nothing else, and the plain one is the measure of "nothing". */
const SLICES = [[0.4, 17.8 + 0.4], [1.5, 18.6], [2.5, 18.6], [3.5, 18.6 + 0.9], [4.6, 18.6 + 2.0]];
const plainSections = SLICES.map(([z]) => sectionExtents(buildBin(G, { u: 1, v: 1, hUnits: 3 }).polys, z));
for (const [what, holes] of [['', {}],
                             [' with magnet and screw holes', { magnets: true, screws: true }]]) {
  console.log(`\ncross-sections of the built 1x1x3 mesh${what} vs the published spec:`);
  console.log('   z    half-width  (exp)    corner reach  (exp)');
  const r = buildBin(G, Object.assign({ u: 1, v: 1, hUnits: 3 }, holes));
  const C = SPEC.centre;
  SLICES.forEach(([z, expHalf], k) => {
    const s = sectionExtents(r.polys, z);
    const expRad = C * Math.SQRT2 + (expHalf - C);
    const flatOk = Math.abs(s.maxAbs - expHalf) < 0.03;
    const radOk = Math.abs(s.maxRad - expRad) < 0.06;   // faceting slack
    const p = plainSections[k];
    const sameOk = Math.abs(s.maxAbs - p.maxAbs) < 1e-4 && Math.abs(s.maxRad - p.maxRad) < 1e-4;
    console.log(`  ${z.toFixed(2)}   ${s.maxAbs.toFixed(3)}   (${expHalf.toFixed(2)})   ` +
                `${s.maxRad.toFixed(3)}   (${expRad.toFixed(2)})  ` +
                `${flatOk && radOk ? (sameOk ? 'ok' : 'MOVED from the plain foot') : 'MISMATCH'}`);
    if (!(flatOk && radOk && sameOk)) bad++;
  });
}

/* Half-size bins stand on quarter feet, and the feet have to be BUILT that way, not
 * merely closed: a half-size bin on whole feet, or on one half foot per axis, is just as
 * watertight, and its footprint is set by the body, so the footprint check above would
 * pass it too. So the feet are read off the mesh.
 *
 * A quarter foot is the spec foot on a 21 mm pitch: 10.5 mm in from a whole foot on
 * every side at every level of the published profile, with the spec's corner radius
 * there. Its half-width is the spec's less 10.5, and its corner reaches the spec's
 * 17.00 arc centre less 10.5 along each axis, plus that radius. Every quarter of every
 * half-size case is sliced on its own at the heights the whole foot is, against those
 * numbers. Then each is probed from the bed: at its centre the bed has to cover it, and
 * on every line between two quarters nothing may come below the body, which starts at
 * the top of the feet. A whole foot, or a half foot along that line, covers it from 0.
 */
console.log('\nhalf-size bins stand on quarter feet, against the spec:');
{
  const Q = SPEC.pitch / 2, IN = Q / 2;         // a quarter's pitch, and how far in it is
  const C = SPEC.centre;
  const pointsAt = (tris, z) => {
    const out = [];
    for (const t of tris)
      for (let i = 0; i < 3; i++) {
        const a = t[i], b = t[(i + 1) % 3];
        if ((a[2] - z) * (b[2] - z) >= 0) continue;
        const s = (z - a[2]) / (b[2] - a[2]);
        out.push([a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])]);
      }
    return out;
  };
  // every centre along one axis, n halves of a cell across: from the size alone
  const centres = (n) => Array.from({ length: Math.round(n * 2) }, (_, i) => (i + 0.5) * Q - n * Q);
  for (const cs of CASES.filter(halfSize)) {
    const r = buildBin(G, cs), tris = G.polysToTriangles(r.polys), at = prober(r.polys);
    const xs = centres(cs.u), ys = centres(cs.v), faults = [];
    let worstFlat = 0, worstRad = 0;
    for (const [z, expHalf] of SLICES) {
      const pts = pointsAt(tris, z);
      const wantHalf = expHalf - IN, wantRad = (C - IN) * Math.SQRT2 + (expHalf - C);
      for (const fx of xs) for (const fy of ys) {
        let maxAbs = 0, maxRad = 0;
        for (const [x, y] of pts) {
          const dx = Math.abs(x - fx), dy = Math.abs(y - fy);
          if (dx >= IN || dy >= IN) continue;      // another quarter's
          maxAbs = Math.max(maxAbs, dx, dy);
          maxRad = Math.max(maxRad, Math.hypot(dx, dy));
        }
        worstFlat = Math.max(worstFlat, Math.abs(maxAbs - wantHalf));
        worstRad = Math.max(worstRad, Math.abs(maxRad - wantRad));
        if (Math.abs(maxAbs - wantHalf) >= 0.03 || Math.abs(maxRad - wantRad) >= 0.06)
          faults.push(`quarter at ${fx},${fy} sliced at ${z}: half-width ${maxAbs.toFixed(3)} for ` +
                      `${wantHalf.toFixed(2)}, corner ${maxRad.toFixed(3)} for ${wantRad.toFixed(2)}`);
      }
    }
    const first = (x, y) => { const z = at(x, y)[0]; return z === undefined ? Infinity : z; };
    for (const fx of xs) for (const fy of ys)
      if (Math.abs(first(fx, fy)) > 1e-6) faults.push(`the bed does not cover the quarter at ${fx},${fy}`);
    const seams = [];
    for (let i = 0; i + 1 < xs.length; i++) for (const fy of ys) seams.push([(xs[i] + xs[i + 1]) / 2, fy]);
    for (let j = 0; j + 1 < ys.length; j++) for (const fx of xs) seams.push([fx, (ys[j] + ys[j + 1]) / 2]);
    for (let i = 0; i + 1 < xs.length; i++) for (let j = 0; j + 1 < ys.length; j++)
      seams.push([(xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2]);
    for (const [x, y] of seams)
      if (first(x, y) < SPEC.footH - 0.1)
        faults.push(`a foot reaches over the line between quarters at ${x},${y} from ${first(x, y).toFixed(2)}`);
    console.log(`  ${cs.name.padEnd(22)} ` + (faults.length ? 'WRONG: ' + faults.slice(0, 4).join('; ')
      : `${xs.length * ys.length} quarter ${xs.length * ys.length === 1 ? 'foot' : 'feet, open between,'} ` +
        `within ${worstFlat.toFixed(3)} on the flats ` +
        `and ${worstRad.toFixed(3)} at the corners`));
    if (faults.length) bad++;
  }
}

/* Edge bins stand on edge feet, read off the mesh as quarter feet are above. An edge foot
 * is the spec foot with its straight sides along the edge's axis shortened by what the
 * edge cell is short of a whole one, half of it each side, keeping the spec's corner
 * radius at every level: its half-width that way is the spec's less (42 − e) / 2, the
 * other way the spec's own, and its corners reach the spec's radius past arc centres moved
 * in by as much. Where each foot stands is worked out here from the whole cells and the
 * edge widths alone: whole cells first from the bin's left (front), the edge cell last.
 * Then the bed probe: it covers every foot's centre, and between two feet nothing comes
 * below the body.
 */
console.log('\nedge bins stand on edge feet, against the spec:');
{
  const C = SPEC.centre, P = SPEC.pitch;
  const pointsAt = (tris, z) => {
    const out = [];
    for (const t of tris)
      for (let i = 0; i < 3; i++) {
        const a = t[i], b = t[(i + 1) % 3];
        if ((a[2] - z) * (b[2] - z) >= 0) continue;
        const s = (z - a[2]) / (b[2] - a[2]);
        out.push([a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])]);
      }
    return out;
  };
  // [centre, how far in, half the cell] for each foot along one axis
  const along = (u, e) => {
    const whole = Math.round(u - (e || 0) / P), span = whole * P + (e || 0), out = [];
    for (let i = 0; i < whole; i++) out.push([i * P + P / 2 - span / 2, 0, P / 2]);
    if (e) out.push([whole * P + e / 2 - span / 2, (P - e) / 2, e / 2]);
    return out;
  };
  for (const cs of CASES.filter(edgeSize)) {
    const r = buildBin(G, cs), tris = G.polysToTriangles(r.polys), at = prober(r.polys);
    const xs = along(cs.u, cs.edgeX), ys = along(cs.v, cs.edgeY), faults = [];
    let worstFlat = 0, worstRad = 0;
    for (const [z, expHalf] of SLICES) {
      const pts = pointsAt(tris, z);
      for (const [fx, inX, cellX] of xs) for (const [fy, inY, cellY] of ys) {
        let mx = 0, my = 0, maxRad = 0;
        const ax = C - inX, ay = C - inY;                 // the corner arcs' centres
        for (const [x, y] of pts) {
          const dx = Math.abs(x - fx), dy = Math.abs(y - fy);
          if (dx >= cellX || dy >= cellY) continue;      // another foot's
          mx = Math.max(mx, dx); my = Math.max(my, dy);
          if (dx > ax && dy > ay) maxRad = Math.max(maxRad, Math.hypot(dx - ax, dy - ay));
        }
        const wantX = expHalf - inX, wantY = expHalf - inY, wantRad = expHalf - C;
        const fl = Math.max(Math.abs(mx - wantX), Math.abs(my - wantY)), rd = Math.abs(maxRad - wantRad);
        worstFlat = Math.max(worstFlat, fl); worstRad = Math.max(worstRad, rd);
        if (fl >= 0.03 || rd >= 0.06)
          faults.push(`foot at ${fx.toFixed(2)},${fy.toFixed(2)} sliced at ${z}: half-widths ${mx.toFixed(3)} × ` +
                      `${my.toFixed(3)} for ${wantX.toFixed(2)} × ${wantY.toFixed(2)}, corner ${maxRad.toFixed(3)} for ${wantRad.toFixed(2)}`);
      }
    }
    const first = (x, y) => { const z = at(x, y)[0]; return z === undefined ? Infinity : z; };
    for (const [fx] of xs) for (const [fy] of ys)
      if (Math.abs(first(fx, fy)) > 1e-6) faults.push(`the bed does not cover the foot at ${fx},${fy}`);
    const seams = [];
    for (let i = 0; i + 1 < xs.length; i++) for (const [fy] of ys)
      seams.push([xs[i][0] + xs[i][2], fy]);
    for (let j = 0; j + 1 < ys.length; j++) for (const [fx] of xs)
      seams.push([fx, ys[j][0] + ys[j][2]]);
    for (const [x, y] of seams)
      if (first(x, y) < SPEC.footH - 0.1)
        faults.push(`a foot reaches over the line between feet at ${x},${y} from ${first(x, y).toFixed(2)}`);
    // and no holes in them, whatever it asks for: the plate's edge cells have none
    const holed = buildBin(G, Object.assign({}, cs, BOTH));
    if (Buffer.compare(Buffer.from(G.stlBinary(holed.polys, 'b')), Buffer.from(G.stlBinary(r.polys, 'b'))))
      faults.push('magnets and screws asked for changed the part');
    console.log(`  ${cs.name.padEnd(22)} ` + (faults.length ? 'WRONG: ' + faults.slice(0, 4).join('; ')
      : `${xs.length * ys.length} ${xs.length * ys.length === 1 ? 'foot' : 'feet, open between,'} ` +
        `within ${worstFlat.toFixed(3)} on the flats and ${worstRad.toFixed(3)} at the corners, no holes`));
    if (faults.length) bad++;
  }
}

/* An edge bin's span given as its whole count, with edgeX or edgeY beside it, is the same
   bin as its fraction: the count's last cell is the edge cell. Read as a fraction, a whole
   1 with a 21 mm edge (EDGE_MIN of a pitch) was 1 − 0.5, which rounds up, and the engine
   built a bin 62.5 mm wide on two feet; the Bins page's height panel asked it that way and
   said "no lip" of a 21 mm bin with a finger slot, which is printed with one (review B2).
   Every width from 21 to 41 mm, across, deep and both, by its STL, its feet and its
   heights. */
console.log('\nan edge bin given as a whole count is the bin its fraction is:');
{
  const P = SPEC.pitch, stl = (c) => Buffer.from(G.stlBinary(buildBin(G, c).polys, 'b')).toString('base64');
  const fails = [];
  let n = 0;
  for (let e = 21; e <= 41; e += 4) for (const [w, axes] of [[1, 'x'], [2, 'x'], [1, 'y'], [1, 'xy']]) {
    const base = { hUnits: 3, fingerSlots: { f: true } };
    const frac = Object.assign({}, base, { u: axes.includes('x') ? w - 1 + e / P : 1, v: axes.includes('y') ? w - 1 + e / P : 1 },
      axes.includes('x') ? { edgeX: e } : {}, axes.includes('y') ? { edgeY: e } : {});
    const whole = Object.assign({}, frac, { u: axes.includes('x') ? w : 1, v: axes.includes('y') ? w : 1 });
    const name = `${w}${axes} at ${e} mm`;
    n++;
    if (stl(whole) !== stl(frac)) fails.push(`${name}: a different part`);
    if (JSON.stringify(binFeet(whole)) !== JSON.stringify(binFeet(frac))) fails.push(`${name}: other feet`);
    if (JSON.stringify(binHeights(whole)) !== JSON.stringify(binHeights(frac))) fails.push(`${name}: other heights`);
  }
  console.log(fails.length ? '  WRONG: ' + fails.slice(0, 6).join('; ') : `  ${n} edge bins, one part each way`);
  if (fails.length) bad++;
}

/* A half-size bin builds no holes in its feet whatever it asks for: where one would meet
   the plate's magnet depends on where the bin sits on the half grid (feetHolesOff). The
   settings stay on the bin, and nothing about the part may change with them — not the
   mesh, not the counts the page reads, not the floor screws would raise, nor the divider
   plate that stands on it. And a mask, which counts whole cells, is ignored. */
console.log('\nhalf-size bins build no holes, and no carve');
{
  const stl = (cfg) => Buffer.from(G.stlBinary(buildBin(G, cfg).polys, 'b')).toString('base64');
  const SETS = [{ magnets: true }, { screws: true }, { magnets: true, screws: true }, BOTH];
  const fails = [];
  let n = 0;
  for (const base of [{ u: 0.5, v: 0.5, hUnits: 3 }, { u: 1.5, v: 1, hUnits: 3, divX: 1, divRemovable: true },
                      { u: 1, v: 2.5, hUnits: 2, solid: true }]) {
    const plain = stl(base), name = `${base.u}x${base.v}`;
    if (!feetHolesOff(base)) fails.push(`${name} gives no reason for having no holes`);
    for (const holes of SETS) {
      const cfg = Object.assign({}, base, holes), r = buildBin(G, cfg);
      const what = `${name} ${Object.keys(holes).join('+')}`;
      n++;
      if (stl(cfg) !== plain) fails.push(`${what} is not the bin without`);
      if (r.meta.magnets || r.meta.screws || holeSites(cfg).length)
        fails.push(`${what} counts ${r.meta.magnets} magnets, ${r.meta.screws} screws`);
      if (Math.abs(r.meta.floorZ - (SPEC.footH + BIN_DEFAULTS.floorT)) > 1e-9)
        fails.push(`${what} raised its floor to ${r.meta.floorZ.toFixed(2)}`);
      if (base.divRemovable && dividerPart(G, cfg, 'y').meta.tall !== dividerPart(G, base, 'y').meta.tall)
        fails.push(`${what} shortened its divider plate`);
    }
  }
  if (feetHolesOff({ u: 2, v: 1 })) fails.push('a whole bin is given a reason for no holes');
  const carved = { u: 1.5, v: 1, hUnits: 3, cells: [[0, 0]] };
  if (stl(carved) !== stl({ u: 1.5, v: 1, hUnits: 3 })) fails.push('a 1.5x1 with a mask came out carved');
  console.log('  ' + (fails.length ? 'WRONG: ' + fails.join('; ')
    : `${n} holed builds, each the bin without; no such reason on a whole bin; a mask ignored`));
  if (fails.length) bad++;
}

/* A size with no place on the grid builds as the half it is nearest, body and feet
   alike. Built as asked, a 1.25 wide bin was a 52 mm body on quarter feet spanning
   62.5 mm. The page and a link never hand the engine one, but nothing else stops a
   caller doing it. Each part and the feet the page counts are compared with the half's. */
console.log('\na size between halves builds as the nearest half');
{
  const stl = (polys) => Buffer.from(G.stlBinary(polys, 'b')).toString('base64');
  const fails = [];
  const PAIRS = [[{ u: 1.25, v: 1 }, { u: 1.5, v: 1 }], [{ u: 1, v: 2.3 }, { u: 1, v: 2.5 }],
                 [{ u: 0.2, v: 0.6 }, { u: 0.5, v: 0.5 }], [{ u: 2.1, v: 1.9 }, { u: 2, v: 2 }]];
  for (const [asked, near] of PAIRS) {
    const extra = { hUnits: 3, divX: 1, divRemovable: true };
    const a = Object.assign({}, asked, extra), b = Object.assign({}, near, extra);
    const what = `${asked.u}x${asked.v}`;
    const r = buildBin(G, a);
    if (stl(r.polys) !== stl(buildBin(G, b).polys)) fails.push(`${what} is not the ${near.u}x${near.v} bin`);
    const feet = binFeet(a), span = feet.length ? Math.max(...feet.map((f) => f.x)) -
      Math.min(...feet.map((f) => f.x)) + 2 * (SPEC.half - feet[0].inset - BIN_DEFAULTS.shrink) : 0;
    if (Math.abs(span - r.meta.W) > 0.01) fails.push(`${what} has feet ${span.toFixed(1)} mm across a ${r.meta.W.toFixed(1)} mm body`);
    if (JSON.stringify(feet) !== JSON.stringify(binFeet(b))) fails.push(`${what} counts other feet`);
    if (stl(dividerPart(G, a, 'y').polys) !== stl(dividerPart(G, b, 'y').polys)) fails.push(`${what} has another divider`);
    if (stl(lidPartOf(G, a).polys) !== stl(lidPartOf(G, b).polys)) fails.push(`${what} has another lid`);
  }
  console.log('  ' + (fails.length ? 'WRONG: ' + fails.join('; ')
    : `${PAIRS.length} sizes: bin, feet, divider and lid each the nearest half's`));
  if (fails.length) bad++;
}

/* Holes in the feet, every set on every shape that builds a foot or a slab differently.
 *
 * A holed foot is a dozen overlapping shells instead of one sweep, and with screws the
 * slab above it is split the same way, in each of the three bodies. Each build has to be
 * watertight, wound the right way and have its holes where holeFaults says. The number of
 * holes in "corners" is written out by hand for each shape rather than worked out: a
 * rectangle of any size has four outer corners, an L five, a U six. */
console.log('\nholes in the feet');
{
  const SETS = [
    ['magnets', { magnets: true }], ['magnets everywhere', { magnets: true, holesEvery: true }],
    ['screws', { screws: true }], ['screws everywhere', { screws: true, holesEvery: true }],
    ['both', { magnets: true, screws: true }], ['both everywhere', BOTH],
  ];
  const L2 = cellsExcept(2, 2, [[1, 1]]);
  const SHAPES = [
    ['1x1x1', { u: 1, v: 1, hUnits: 1 }, 4],
    ['1x1x3', { u: 1, v: 1, hUnits: 3 }, 4],
    ['2x2x3', { u: 2, v: 2, hUnits: 3 }, 4],
    ['3x2x4 everything', { u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, scoop: 8, label: 12 }, 4],
    ['2x2x3 railed', { u: 2, v: 2, hUnits: 3, divX: 1, divY: 1, divRemovable: true }, 4],
    ['2x1x3 half front', { u: 2, v: 1, hUnits: 3, edges: { f: 0.5 } }, 4],
    ['L-2x2', { u: 2, v: 2, hUnits: 3, cells: L2 }, 5],
    ['L-3x3', { u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]) }, 5],
    ['U-3x3', { u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[1, 2]]) }, 6],
    ['1x1x3 solid', { u: 1, v: 1, hUnits: 3, solid: true }, 4],
    ['L-2x2 solid', { u: 2, v: 2, hUnits: 3, solid: true, cells: L2 }, 5],
  ];
  const check = (cfg, want) => {
    let r;
    try { r = buildBin(G, cfg); } catch (e) { return 'build failed: ' + e.message; }
    const m = G.checkManifold(r.polys), ori = checkOrientation(r.polys);
    const n = cfg.magnets ? r.meta.magnets : r.meta.screws;
    return [m.bad ? `${m.bad} bad edges` : '', ori.ok ? '' : orientationNote(ori),
            n === want ? '' : `${n} holes where the bin has ${want}`, holeFaults(r, cfg)]
      .filter(Boolean).join(', ');
  };
  for (const [name, base, corners] of SHAPES) {
    const cells = base.cells ? base.cells.length : base.u * base.v, fails = [];
    for (const [set, holes] of SETS) {
      const f = check(Object.assign({}, base, holes), holes.holesEvery ? 4 * cells : corners);
      if (f) fails.push(`${set}: ${f}`);
    }
    console.log(`  ${name.padEnd(18)} ` + (fails.length ? 'FAILED with ' + fails.join('; ')
      : `${SETS.length} hole sets, all clean: ${corners} in the corners, ${4 * cells} in every cell`));
    if (fails.length) bad++;
  }

  const shape = (n) => SHAPES.find((x) => x[0] === n);
  /* The rings come from the smoothness setting and the sites do not, so the clipped bands
     meet the arcs at different vertices at each one. One shape for each body. */
  const SMOOTH = ['1x1x3', '2x1x3 half front', 'L-2x2', 'L-2x2 solid'].map(shape);
  const SMOOTH_SETS = SETS.filter(([n]) => ['magnets', 'screws everywhere', 'both everywhere'].includes(n));
  for (const arcSegs of [8, 24]) {
    const fails = [];
    for (const [name, base, corners] of SMOOTH)
      for (const [set, holes] of SMOOTH_SETS) {
        const cells = base.cells ? base.cells.length : base.u * base.v;
        const f = check(Object.assign({ arcSegs }, base, holes), holes.holesEvery ? 4 * cells : corners);
        if (f) fails.push(`${name} ${set}: ${f}`);
      }
    console.log(`  ${('smoothness ' + arcSegs).padEnd(18)} ` +
                (fails.length ? 'FAILED with ' + fails.join('; ') : `${SMOOTH.length * SMOOTH_SETS.length} builds, all clean`));
    if (fails.length) bad++;
  }

  /* Every magnet the fields take, from their min to their max. The pocket is probed for its
     size and depth each time, so a field that lets through a magnet the engine builds
     smaller fails here. The width sets the slot over the pocket and the thickness sets
     how high the bridges go, so each is swept the whole way at both ends of the other. */
  const dLo = fieldAttr('magnetD', 'min'), dHi = fieldAttr('magnetD', 'max');
  const hLo = fieldAttr('magnetH', 'min'), hHi = fieldAttr('magnetH', 'max');
  if (!(dLo > 0 && dHi > dLo && hLo > 0 && hHi > hLo)) {
    console.log(`  the magnet fields have no usable min/max (${dLo}..${dHi}, ${hLo}..${hHi})`);
    bad++;
  } else {
    const steps = (lo, hi) => {
      const out = [];
      for (let x = lo; x < hi - 1e-9; x += 0.5) out.push(+x.toFixed(2));
      return out.concat([hi]);
    };
    const sizes = steps(dLo, dHi).flatMap((d) => [[d, hLo], [d, hHi]])
      .concat(steps(hLo, hHi).flatMap((h) => [[dLo, h], [dHi, h]]))
      .filter(([d, h], i, a) => a.findIndex(([e, k]) => e === d && k === h) === i);
    const fails = [];
    let n = 0;
    /* Every size with screws, which is where the slot and the bridges are; magnets alone
       and a carved solid at the four extremes. */
    const ends = (d, h) => (d === dLo || d === dHi) && (h === hLo || h === hHi);
    for (const [magnetD, magnetH] of sizes)
      for (const [set, holes, name, base, corners] of [
        ['both', { magnets: true, screws: true }, ...shape('1x1x3')],
        ...(ends(magnetD, magnetH) ? [['magnets', { magnets: true }, ...shape('1x1x3')],
                                      ['both', { magnets: true, screws: true }, ...shape('L-2x2 solid')]] : [])]) {
        const f = check(Object.assign({ magnetD, magnetH }, base, holes), corners);
        n++;
        if (f) fails.push(`${magnetD} x ${magnetH} ${set} ${name}: ${f}`);
      }
    console.log(`  ${'magnet sizes'.padEnd(18)} ` + (fails.length ? 'FAILED at ' + fails.join('; ')
      : `${dLo}–${dHi} across, ${hLo}–${hHi} thick: ${n} builds, all clean`));
    if (fails.length) bad++;

    /* A link can carry any number, and the engine holds it to the fields' limits. A size
       past either limit builds exactly the bin at that limit, and a size that is not a
       finite number builds the 6 x 2. */
    const stl = (cfg) => Buffer.from(G.stlBinary(buildBin(G, Object.assign(
      { u: 1, v: 1, hUnits: 3, magnets: true, screws: true }, cfg)).polys, 'b')).toString('base64');
    const pairs = [[{ magnetD: dLo - 2 }, { magnetD: dLo }], [{ magnetD: 1e9 }, { magnetD: dHi }],
                   [{ magnetH: -1 }, { magnetH: hLo }], [{ magnetH: 50 }, { magnetH: hHi }],
                   [{ magnetD: NaN, magnetH: NaN }, { magnetD: 6, magnetH: 2 }],
                   [{ magnetD: 'abc', magnetH: Infinity }, { magnetD: 6, magnetH: 2 }],
                   [{}, { magnetD: 6, magnetH: 2 }]];
    const off = pairs.filter(([a, b]) => stl(a) !== stl(b))
      .map(([a]) => JSON.stringify(a, (k, v) => (typeof v === 'number' && !isFinite(v) ? String(v) : v)));
    console.log(`  ${'sizes out of range'.padEnd(18)} ` +
                (off.length ? 'NOT HELD to the limits: ' + off.join(', ') : `${pairs.length} sizes, each built at its limit`));
    if (off.length) bad++;
  }

  /* With neither box ticked the other hole settings must change nothing at all: every
     bin anyone has saved has them at their defaults, and none of them may move. */
  {
    const key = (cfg) => Buffer.from(G.stlBinary(buildBin(G, cfg).polys, 'b')).toString('base64');
    const same = ['1x1x3', 'L-3x3', '1x1x3 solid'].map(shape)
      .filter(([, base]) => key(base) !== key(Object.assign({ holesEvery: true, magnetD: 5, magnetH: 3 }, base)))
      .map(([n]) => n);
    console.log(`  ${'no holes ticked'.padEnd(18)} ` +
                (same.length ? 'CHANGED by the hole settings: ' + same.join(', ') : '3 bins, byte for byte the bin without'));
    if (same.length) bad++;
  }

  /* Screws raise the floor to 1.85 over the foot, and only screws: the plate that drops
     between removable dividers stands on that floor, so it shortens with it. */
  {
    const H = 3 * SPEC.unitH, rows = [];
    for (const [what, holes, floorT, want] of [
      ['magnets', { magnets: true }, 1.2, 1.2], ['screws', { screws: true }, 1.2, HOLE.floor],
      ['screws', { screws: true }, 0, HOLE.floor], ['screws', { screws: true }, 3, 3]]) {
      const cfg = Object.assign({ u: 2, v: 2, hUnits: 3, divX: 1, divRemovable: true, floorT }, holes);
      const fz = buildBin(G, cfg).meta.floorZ, plate = dividerPart(G, cfg, 'y').meta.tall;
      const wantPlate = H - (SPEC.footH + want) - BIN_DEFAULTS.divClr;
      const ok = Math.abs(fz - (SPEC.footH + want)) < 1e-9 && Math.abs(plate - wantPlate) < 1e-9;
      rows.push(ok ? '' : `${what} on ${floorT}: floor at ${fz.toFixed(2)}, plate ${plate.toFixed(2)} tall, ` +
                          `wanted ${(SPEC.footH + want).toFixed(2)} and ${wantPlate.toFixed(2)}`);
    }
    const fails = rows.filter(Boolean);
    console.log(`  ${'floor under screws'.padEnd(18)} ` +
                (fails.length ? 'WRONG: ' + fails.join('; ') : `${HOLE.floor} over the foot with screws, the asked floor without; divider plates to match`));
    if (fails.length) bad++;
  }
}

/* stacking: does a spec foot fit the lip? The lip's inner surface is defined by an
   inset from the bin's outer outline; the foot comes from the published spec. Both
   share corner-arc centre 17.00, so one number covers flats and corners alike. */
console.log('\nstacking clearance — spec foot inside the lip above it:');
console.log("   z'    lip inner   foot half   clearance");
{
  const { LIP_TABLE } = require('../src/bins/bin.js');
  const steps = LIP_TABLE || [[0, 2.70], [0.8, 1.90], [2.6, 1.90]];
  let worst = Infinity;
  for (const [z, t] of steps) {
    const lipInner = SPEC.half - t;
    let fh = SPEC.prof[SPEC.prof.length - 1][1];
    for (let k = 0; k < SPEC.prof.length - 1; k++) {
      const [z0, h0] = SPEC.prof[k], [z1, h1] = SPEC.prof[k + 1];
      if (z >= z0 && z <= z1) { fh = h0 + (h1 - h0) * (z1 > z0 ? (z - z0) / (z1 - z0) : 0); break; }
    }
    const clr = lipInner - fh;
    worst = Math.min(worst, clr);
    console.log(`  ${z.toFixed(2).padStart(4)}   ${lipInner.toFixed(2).padStart(9)}   ` +
                `${fh.toFixed(2).padStart(9)}   ${clr.toFixed(3).padStart(9)}` +
                `${Math.abs(clr - 0.25) < 0.001 ? '  ok' : '  OFF SPEC'}`);
    if (Math.abs(clr - 0.25) > 0.001) bad++;
  }
  console.log(`  uniform on flats and corners (both outlines share centre ${SPEC.centre.toFixed(2)})`);
}

/* independent check: the foot outline must share the spec corner-arc centre */
console.log('\nfoot corner-arc centre (must be 17.00 at every level):');
for (const [z, half] of SPEC.prof) {
  const r = half - SPEC.centre;
  console.log(`  z ${z.toFixed(2).padStart(5)}  half ${half.toFixed(2)}  r ${r.toFixed(2)}  centre ${(half - r).toFixed(2)}`);
}

/* Nothing was checking the OUTSIDE for overhangs, which is how the retired low-profile
   base shipped a 2.15 mm ledge starting in mid-air, and how the taper meant to fix it
   sat buried inside the body doing nothing across two commits. The styles that caused
   it are gone; the check stays, because it is the only thing here that reads the
   silhouette of the mesh that came out rather than the profile it was built from.
   Walk it and demand no sideways step wider than the height it rises over — that is
   45 degrees, the angle a printer holds without support. */
console.log('\nouter silhouette: no overhang steeper than 45 degrees');
{
  const STEP = 0.05;
  for (const hUnits of [1, 3]) {
    const r = buildBin(G, { u: 2, v: 1, hUnits });
    const tris = G.polysToTriangles(r.polys);
    const at = (z) => {
      let m = 0;
      for (const t of tris) {
        const lo = Math.min(t[0][2], t[1][2], t[2][2]);
        const hi = Math.max(t[0][2], t[1][2], t[2][2]);
        if (z < lo - 1e-9 || z > hi + 1e-9) continue;
        for (let i = 0; i < 3; i++) {
          const a = t[i], b = t[(i + 1) % 3];
          if ((a[2] - z) * (b[2] - z) > 0) continue;
          const s = Math.abs(b[2] - a[2]) < 1e-12 ? 0 : (z - a[2]) / (b[2] - a[2]);
          m = Math.max(m, Math.abs(a[1] + s * (b[1] - a[1])));
        }
      }
      return m;
    };
    let prev = null, worst = 0, where = 0;
    for (let z = STEP; z <= hUnits * 7; z += STEP) {
      const v = at(z);
      if (prev !== null && v - prev > worst) { worst = v - prev; where = z; }
      prev = v;
    }
    const ok = worst <= STEP + 1e-6;
    console.log(`  ${(hUnits + 'u').padEnd(13)} widest step ${worst.toFixed(3)} mm ` +
                `per ${STEP} mm of height, at z ${where.toFixed(2)}   ${ok ? 'ok' : 'OVERHANG'}`);
    if (!ok) bad++;
  }
}

/* Where a lowered wall meets a full-height one.
 *
 * A bin with a half-height front broke in the hand: the top of a side wall came away.
 * The lowered edge used to stop dead beside the full-height corner post, so the top edge
 * fell most of a centimetre across a tangent point — a square notch at the end of the
 * longest unsupported run of wall on the bin, and nearly all of a thin wall's stiffness
 * in bending comes from material at that edge. It now climbs over the first straight
 * segment instead.
 *
 * Measured off the mesh rather than off edgeHeights: the outline rule and the geometry
 * it produces are two different claims, and only the second one gets printed. The top of
 * the wall is read along the outer outline in order, and the steepest step between
 * neighbouring points has to stay clear of vertical. A cliff reads 90.
 */
console.log('\nwhere a lowered wall meets a full-height one');
{
  const seen = new Map();
  const LIMIT = 75;   // degrees from horizontal; the ramps measure 41-61, a step is 90
  const RAMP = [
    ['1x1 front at half', 1, 1, { f: 0.5 }],
    ['1x1 front open', 1, 1, { f: 0 }],
    ['3x1 front at half', 3, 1, { f: 0.5 }],
    ['2x2 front and left', 2, 2, { f: 0.5, l: 0.5 }],
    ['1x1 all full', 1, 1, null],
  ];
  for (const [label, u, v, edges] of RAMP) {
    const r = buildBin(G, Object.assign({}, BIN_DEFAULTS, { u, v, hUnits: 3, edges }));
    /* The same outline buildBin walls with, splits and all. Rebuilding it uniformly
       would sample straight over the ramp vertex and read the shallow average instead
       of the step that is actually there — a check that cannot see the defect. */
    const sp = wallSplits((u - 1) * SPEC.pitch / 2 + SPEC.half,
                          (v - 1) * SPEC.pitch / 2 + SPEC.half, SPEC.r);
    const prof = outlineAt(u, v, SPEC.half, 0, 6, sp).map(([x, y]) => {
      let z = -Infinity;
      for (const pl of r.polys) for (const w of pl.verts)
        if (Math.hypot(w[0] - x, w[1] - y) < 0.35 && w[2] > z) z = w[2];
      return [x, y, z];
    }).filter((q) => isFinite(q[2]));
    let worst = 0;
    for (let i = 0; i < prof.length; i++) {
      const a = prof[i], b = prof[(i + 1) % prof.length];
      const climb = Math.abs(a[2] - b[2]);
      if (climb < 0.2) continue;                       // flat runs carry no transition
      const run = Math.hypot(a[0] - b[0], a[1] - b[1]);
      worst = Math.max(worst, Math.atan2(climb, run) * 180 / Math.PI);
    }
    const ok = worst <= LIMIT;
    console.log(`  ${label.padEnd(20)}steepest top edge ${worst.toFixed(1).padStart(5)}°   ` +
                (ok ? 'ok' : 'CLIFF — a wall ending in a square notch is what broke'));
    if (!ok) bad++;
    seen.set(label, worst);
  }

  /* The angle must not depend on the footprint.
   *
   * The ramp was a quarter of the wall to begin with, which meant a wide bin got a long
   * shallow one — 26 degrees across a 3x5 against 60 across a 1x1 — and gave up a third
   * of an opening that had no strength problem to solve. It is a fixed 8.5 mm now, so
   * the same climb takes the same run whatever the bin's plan. The check above cannot
   * see that regression on its own: a shallower ramp passes a "not a cliff" test
   * comfortably. This is the assertion that fails if the rule goes back to a fraction.
   */
  const wide = [['1x1x5', 1, 1], ['3x1x5', 3, 1], ['3x5x5', 3, 5], ['5x5x5', 5, 5]];
  const angles = wide.map(([, u, v]) => {
    const r = buildBin(G, Object.assign({}, BIN_DEFAULTS, { u, v, hUnits: 5, edges: { f: 0.5 } }));
    const sp = wallSplits((u - 1) * SPEC.pitch / 2 + SPEC.half,
                          (v - 1) * SPEC.pitch / 2 + SPEC.half, SPEC.r);
    const prof = outlineAt(u, v, SPEC.half, 0, 6, sp).map(([x, y]) => {
      let z = -Infinity;
      for (const pl of r.polys) for (const w of pl.verts)
        if (Math.hypot(w[0] - x, w[1] - y) < 0.35 && w[2] > z) z = w[2];
      return [x, y, z];
    }).filter((q) => isFinite(q[2]));
    let worst = 0;
    for (let i = 0; i < prof.length; i++) {
      const a = prof[i], b = prof[(i + 1) % prof.length];
      const climb = Math.abs(a[2] - b[2]);
      if (climb < 0.2) continue;
      worst = Math.max(worst, Math.atan2(climb,
        Math.hypot(a[0] - b[0], a[1] - b[1])) * 180 / Math.PI);
    }
    return worst;
  });
  const spread = Math.max(...angles) - Math.min(...angles);
  console.log(`  ${'same angle at any width'.padEnd(24)}` +
    wide.map(([n], i) => `${n} ${angles[i].toFixed(1)}°`).join('  ') +
    `   ${spread <= 1 ? 'ok' : `SPREAD ${spread.toFixed(1)}° — the ramp is scaling with the bin again`}`);
  if (spread > 1) bad++;
}

/* Does a lid actually go into the lip it is made for?
 *
 * Nothing about the mesh can tell you. The first skirt was watertight, the right
 * footprint and the right height, and fouled the lip from 0.3 mm to 1.5 mm down by up
 * to 0.40 mm — it would have jammed near the top and never seated. It invented a taper
 * instead of following the lip's, which is the sort of mistake that only shows up in
 * the hand, on a print, after an hour.
 *
 * So this compares the two profiles directly: at every depth down the skirt, how much
 * narrower is the lid than the opening it goes into. Must be positive everywhere, and
 * should come out at the clearance, since the two surfaces are meant to be parallel.
 */
console.log('\na lid fits the lip it is made for');
{
  const lipMin = BIN_DEFAULTS.lipMin, lipH = lipHeightOf(lipMin), CLR = 0.2;
  // lip inner inset, as a function of depth below the rim
  const pts = LIP_TABLE.map(([h, i]) => [lipH - h, i]).concat([[0, lipMin]])
                       .sort((a, b) => a[0] - b[0]);
  const lipAt = (d) => {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [d0, i0] = pts[i], [d1, i1] = pts[i + 1];
      if (d >= d0 && d <= d1) return i0 + (i1 - i0) * ((d - d0) / ((d1 - d0) || 1));
    }
    return pts[pts.length - 1][1];
  };
  const RAMP = lipH - 2.6, IN_TOP = lipMin + CLR, IN_DEEP = 1.90 + CLR, SKIRT = 3.0;
  const lidAt = (d) => (d <= RAMP ? IN_TOP + (IN_DEEP - IN_TOP) * (d / RAMP) : IN_DEEP);
  let worst = Infinity, at = 0;
  for (let d = 0; d <= SKIRT + 1e-9; d += 0.05) {
    const gap = lidAt(d) - lipAt(d);
    if (gap < worst) { worst = gap; at = d; }
  }
  const ok = worst > 0.05;
  console.log(`  tightest clearance down the skirt      ` +
    (ok ? `${worst.toFixed(3)} mm at ${at.toFixed(2)} mm down`
        : `FOULS by ${(-worst).toFixed(3)} mm at ${at.toFixed(2)} mm down`));
  if (!ok) bad++;

  // and the skirt must stop before the lip's bottom taper, or it lands on the ramp
  const straightTo = lipH - 0.8;
  console.log(`  skirt stays in the lip's straight band  ` +
    (SKIRT <= straightTo ? `ok (${SKIRT} of ${straightTo.toFixed(2)} mm)`
                         : `TOO DEEP: ${SKIRT} past ${straightTo.toFixed(2)}`));
  if (SKIRT > straightTo) bad++;

  for (const [name, cfg] of [['every side', { u: 3, v: 5 }],
                             ['front left open', { u: 3, v: 5, lidSides: { f: false } }],
                             ['one cell', { u: 1, v: 1 }],
                             ['half a cell', { u: 0.5, v: 0.5 }],
                             ['1.5 x 0.5, front left open', { u: 1.5, v: 0.5, lidSides: { f: false } }]]) {
    const L = lidPartOf(G, cfg);
    const m = G.checkManifold(L.polys);
    const expW = (cfg.u - 1) * 42 + 41.5;
    const wOk = Math.abs(L.meta.W - expW) < 0.02;
    console.log(`  lid, ${name.padEnd(32)}${m.bad === 0 && wOk ? 'watertight, right footprint' :
      (m.bad ? m.bad + ' BAD EDGES' : `FOOTPRINT ${L.meta.W} vs ${expW}`)}`);
    if (m.bad || !wOk) bad++;
  }

  /* A lid with every skirt unticked is the plate alone. It was reported as plate plus
     skirt, 4.2 mm, to the packer and to the download list, for a 1.2 mm part. */
  const flat = lidPartOf(G, { u: 1, v: 1, lidSides: { f: false, b: false, l: false, r: false } });
  const fm = G.checkManifold(flat.polys);
  let fz = 0;
  for (const p of flat.polys) for (const w of p.verts) fz = Math.max(fz, w[2]);
  const flatOk = fm.bad === 0 && Math.abs(flat.meta.totalH - fz) < 0.001;
  console.log(`  lid, ${'no skirt at all'.padEnd(32)}` + (flatOk
    ? `watertight, ${flat.meta.totalH.toFixed(1)} mm as built`
    : `says ${flat.meta.totalH.toFixed(1)} mm tall, built ${fz.toFixed(1)} mm` + (fm.bad ? `, ${fm.bad} BAD EDGES` : '')));
  if (!flatOk) bad++;
}

/* Every wall the page will let you type, not just the 1.2 everyone uses.
 *
 * From 2.70 mm up — the inset of the stacking lip's base — a rectangular bin leaked:
 * 256 edges used four times to 3 mm, 72 plus coplanar folds beyond. The lip's
 * underside chamfer runs from the wall thickness out to that base, and at a wall that
 * thick it had zero height, so the lip's bottom cap lay on the wall's top face. At
 * exactly 2.70 the wall's top inner edge is the lip's base corner as well, which is
 * why burying the cap alone did not close it.
 *
 * At the thin end, a wall of 0 put the cavity's skin on the outer one — 64 open edges
 * and shells inside out — and 0.2 still left a carved shape 3; the engine now builds
 * anything under 0.4 at 0.4. The page accepts 0 because a shared link does.
 *
 * The range comes from the page's own field, so raising the cap there without the
 * geometry to back it fails here rather than in somebody's slicer. */
console.log('\nwalls across the whole range the page accepts');
{
  const lo = fieldAttr('wall', 'min'), hi = fieldAttr('wall', 'max');
  if (!(lo >= 0 && hi > lo)) {
    console.log(`  the wall field has no usable min/max (${lo}..${hi}) — the page would accept anything`);
    bad++;
  } else {
    const walls = [lo, 0.1, 0.2, 0.3, 0.4, 0.8, 1.2, 2, 2.6, 2.65, 2.69, 2.7, 2.71, 2.75, 3, 3.5, 4, 5, hi]
      .filter((w, i, a) => w >= lo && w <= hi && a.indexOf(w) === i);
    const SHAPES = [
      ['1x1x1', { u: 1, v: 1, hUnits: 1 }],
      ['1x1x3', { u: 1, v: 1, hUnits: 3 }],
      ['2x1x5', { u: 2, v: 1, hUnits: 5 }],
      ['3x2x4 everything', { u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, scoop: 8, label: 12 }],
      ['2x2x3 railed', { u: 2, v: 2, hUnits: 3, divX: 1, divY: 1, divRemovable: true }],
      ['2x1x3 open front', { u: 2, v: 1, hUnits: 3, edges: { f: 0.5 } }],
      ['L-3x3', { u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]) }],
      /* Half a cell is 20.5 mm across, so the thickest wall the field takes leaves a
         slot 0.5 mm wide inside it, with a scoop and a label shelf to fit in that. */
      ['0.5x0.5x3', { u: 0.5, v: 0.5, hUnits: 3 }],
      ['1.5x0.5x4 everything', { u: 1.5, v: 0.5, hUnits: 4, divX: 1, scoop: 8, label: 12 }],
      /* A wall past 6.2 mm reaches over the screw holes from inside, and a label shelf
         on one past 5 mm: both stand above the screw's end, which the probes check. The
         walls around the lip's base have nothing to do with the feet, so these take the
         ends of the range and the walls either side of those two. */
      ['1x1x3 holes', Object.assign({ u: 1, v: 1, hUnits: 3 }, BOTH), true],
      ['L-2x2 holes', { u: 2, v: 2, hUnits: 3, cells: cellsExcept(2, 2, [[1, 1]]), magnets: true, screws: true }, true],
      ['2x1x3 label holes', { u: 2, v: 1, hUnits: 3, label: 12, magnets: true, screws: true }, true],
      // finger slots move points along every straight of both wall rings
      ['2x1x3 finger slots', { u: 2, v: 1, hUnits: 3, fingerSlots: { f: true, b: true, l: true, r: true } }],
      ['3x2x4 slots, everything', { u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, scoop: 8, label: 12,
                                    fingerSlots: { f: true, l: true, r: true } }],
      ['1.5x1x4 slots, rails', { u: 1.5, v: 1, hUnits: 4, divX: 1, divRemovable: true, scoop: 8, label: 12,
                                 fingerSlots: { f: true, b: true, l: true, r: true } }],
    ];
    const holeWalls = [lo, 0.4, 1.2, 3, 4.9, 5.1, 6.1, 6.3, 8, hi]
      .filter((w, i, a) => w >= lo && w <= hi && a.indexOf(w) === i);
    for (const [name, base, holes] of SHAPES) {
      const fails = [], these = holes ? holeWalls : walls;
      for (const wall of these) {
        const r = buildBin(G, Object.assign({}, base, { wall }));
        const m = G.checkManifold(r.polys);
        const ori = checkOrientation(r.polys);
        let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
        for (const p of r.polys) for (const w of p.verts) {
          xmin = Math.min(xmin, w[0]); xmax = Math.max(xmax, w[0]);
          ymin = Math.min(ymin, w[1]); ymax = Math.max(ymax, w[1]);
        }
        const wOk = Math.abs(xmax - xmin - ((base.u - 1) * 42 + 41.5)) < 0.02 &&
                    Math.abs(ymax - ymin - ((base.v - 1) * 42 + 41.5)) < 0.02;
        const holes = base.magnets || base.screws ? holeFaults(r, base) : '';
        if (m.bad || !ori.ok || !wOk || holes)
          fails.push(`${wall}: ` + [m.bad ? `${m.bad} bad edges` : '', ori.ok ? '' : orientationNote(ori),
                                    wOk ? '' : `footprint ${(xmax - xmin).toFixed(2)}`, holes].filter(Boolean).join(', '));
      }
      console.log(`  ${name.padEnd(18)} ${these[0]}–${these[these.length - 1]} mm  ` +
                  (fails.length ? 'FAILED at ' + fails.join('; ') : `${these.length} walls, all clean`));
      if (fails.length) bad++;
    }
  }
}

/* The other limits the page and a shared link share: a floor as thick as the bin is
   tall, and as many dividers as fit across the inside. Each used to build broken at its
   edge, so each is built here at the edge of what is allowed. */
const cleanBuild = (cfg, r = buildBin(G, cfg)) => {
  const m = G.checkManifold(r.polys), ori = checkOrientation(r.polys);
  let zmax = -Infinity;
  for (const p of r.polys) for (const w of p.verts) zmax = Math.max(zmax, w[2]);
  const H = cfg.hUnits * SPEC.unitH;
  // nothing but the stacking lip may stand above the bin's own height
  const lipTop = H + (r.meta.hasLip ? r.meta.lipH : 0) + 0.001;
  const out = outsideBy(r, cfg);
  return [m.bad ? `${m.bad} bad edges` : '', ori.ok ? '' : orientationNote(ori),
          zmax > lipTop ? `${(zmax - lipTop).toFixed(2)} mm above the top` : '',
          out >= 0.001 ? `${out.toFixed(3)} mm outside the outline` : '',
          cfg.magnets || cfg.screws ? holeFaults(r, cfg) : '']
    .filter(Boolean).join(', ');
};
const sweepReport = (label, rows) => {
  const fails = rows.map(([name, cfg]) => { const f = cleanBuild(cfg); return f ? `${name}: ${f}` : ''; })
    .filter(Boolean);
  console.log(`  ${label.padEnd(34)} ` + (fails.length ? 'FAILED at ' + fails.join('; ') : `${rows.length} builds, all clean`));
  if (fails.length) bad++;
};
const L3 = cellsExcept(2, 2, [[1, 1]]);

console.log('\nfloors up to the bin\'s own height');
/* A carved bin's wall panels run from the floor up to the top; a floor past the top
   swept them downwards — inside out, folded, and standing above the lip. */
for (const hUnits of [1, 3, 6]) {
  const H = hUnits * SPEC.unitH, cavity = H - SPEC.footH;
  const floors = [0, cavity - 0.3, cavity - 0.1, cavity, cavity + 0.5, H].filter((f) => f >= 0);
  for (const [name, base] of [['rectangle', { u: 2, v: 1 }],
                              ['rectangle, dividers', { u: 2, v: 2, divX: 1, divY: 1 }],
                              ['rectangle, rails', { u: 2, v: 2, divX: 1, divRemovable: true }],
                              ['rectangle, scoop + label', { u: 2, v: 1, scoop: H, label: 42 }],
                              ['L-2x2', { u: 2, v: 2, cells: L3 }],
                              ['L-2x2, 3 mm walls', { u: 2, v: 2, cells: L3, wall: 3 }],
                              // a floor under 1.85 is built at 1.85 with screws
                              ['rectangle, holes', { u: 2, v: 1, magnets: true, screws: true }],
                              ['L-2x2, holes', { u: 2, v: 2, cells: L3, magnets: true, screws: true }],
                              ['half-size, scoop + label', { u: 1.5, v: 0.5, scoop: H, label: 42 }],
                              ['half-size, rails', { u: 0.5, v: 1.5, divY: 1, divRemovable: true }],
                              ['rectangle, finger slots', { u: 2, v: 1, scoop: H, label: 42,
                                                            fingerSlots: { f: true, b: true, l: true, r: true } }],
                              ['rectangle, side slots + label', { u: 2, v: 2, scoop: H, label: 12,
                                                                  fingerSlots: { l: true, r: true } }]])
    sweepReport(`${hUnits}u ${name}`, floors.map((floorT) =>
      [`floor ${floorT.toFixed(2)}`, Object.assign({ hUnits, floorT }, base)]));
}

console.log('\na carved bin\'s thinnest floors, at every smoothness');
/* A carved bin's wall panels start a BLOAT under its floor, so they fuse with the cell
   slabs. With a floor of 0.1 mm or less that start was exactly the top of the feet's
   overlap, footH + BLOAT, and at 8 segments the corner pieces of the walls (always 8
   chords) and the feet's corner arcs (8 at that smoothness) met there edge for edge: 32
   edges used four times on one cell of a 2x1, 40 on an L, 48 on a U. At 12 and 24 the
   two still lay face to face on that plane, only without an edge in common, which the
   edge count cannot see; so a thin floor must also put nothing on the plane that the
   standard floor does not, which leaves the feet's own tops. The smoothnesses are the
   page's own, from its menu, and the floors run from 0, which a link reaches whatever the
   field allows, and the field's minimum to past where the walls' start comes off the feet. */
{
  const menu = (TEMPLATE.match(/<select id="arcSegs">([\s\S]*?)<\/select>/) || [])[1] || '';
  const segs = [...menu.matchAll(/value="(\d+)"/g)].map((m) => +m[1]);
  const lo = fieldAttr('floorT', 'min');
  const floors = [0, lo, 0.01, 0.05, 0.1, 0.11, 0.12, 0.2].filter((f, i, a) => a.indexOf(f) === i);
  if (!segs.includes(8) || !(lo >= 0)) {
    console.log(`  the page's smoothness menu (${segs}) or floor minimum (${lo}) could not be read`);
    bad++;
  } else {
    const SHAPES = [
      ['one cell of a 2x1', { u: 2, v: 1, hUnits: 3, cells: [[0, 0]] }],
      ['L-3x3', { u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]) }],
      ['U-3x3', { u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[1, 2]]) }],
      // a carved square: convex corners only, no reflex ones
      ['2x2 carved from a 3x2', { u: 3, v: 2, hUnits: 3, cells: cellsExcept(3, 2, [[2, 0], [2, 1]]) }],
      ['L-2x2, 1 unit, 0.4 walls', { u: 2, v: 2, hUnits: 1, wall: 0.4, cells: L3 }],
      // magnets leave the floor where it is set; screws raise it to 1.85, so not those
      ['L-2x2, no lip, magnets', { u: 2, v: 2, hUnits: 3, cells: L3, lip: false, magnets: true, holesEvery: true }],
    ];
    for (const [name, base] of SHAPES)
      for (const arcSegs of segs)
        sweepReport(`${name} at ${arcSegs}`, floors.map((floorT) =>
          [`floor ${floorT}`, Object.assign({ arcSegs, floorT }, base)]));
    /* Every face lying on the plane of the feet's tops, or within 5 microns of it: the mesh
       check welds at a micron, so a wall started a hair off the plane is no better. The
       walls start 20 microns over it now. The standard floor must find the feet's tops
       there, or the plane is not where this thinks and the count proves nothing. */
    const capZ = SPEC.footH + 0.05;
    const onCap = (cfg) => buildBin(G, cfg).polys
      .filter((p) => p.verts.every((w) => Math.abs(w[2] - capZ) < 0.005)).length;
    const fails = [];
    let n = 0;
    for (const [name, base] of SHAPES.concat([['2x1 rectangle', { u: 2, v: 1, hUnits: 3 }]]))
      for (const arcSegs of segs) {
        const want = onCap(Object.assign({ arcSegs, floorT: 1.2 }, base));
        if (!want) fails.push(`${name} at ${arcSegs}: no faces on the feet's tops at floor 1.2`);
        for (const floorT of floors) {
          const got = onCap(Object.assign({ arcSegs, floorT }, base));
          if (got !== want) fails.push(`${name} at ${arcSegs}, floor ${floorT}: ${got} faces, ${want} at 1.2`);
          n++;
        }
      }
    console.log(`  ${'nothing more on the feet\'s tops'.padEnd(34)} ` +
                (fails.length ? `FAILED ${fails.length} times, at ` + fails.slice(0, 4).join('; ') +
                                (fails.length > 4 ? '; ...' : '')
                              : `${n} builds, the feet's own tops and nothing else`));
    if (fails.length) bad++;
  }
}

console.log('\nwhat stands on a rectangle\'s thinnest floors, at every smoothness');
/* A rectangle's fixed dividers, a removable one's rails, its scoop and the block of holes
   across its floor start a little under the floor, so they are buried in the slab. Under
   a floor of 0.1 mm or less that was the feet's caps, and they lay face to face with them:
   2 faces more on the plane for one fixed divider, 16 for a pair of removable ones, 704
   for a 2x1's AA holes. No edge was shared, so the edge count read clean. They reach a
   BLOAT into the walls as well, so they must keep off the plane the wall ring starts on
   too: a floor of 0.119 started them a micron under it, and the scoop over a thin wall's
   rounded corners started 5 microns over it under a floor of 0.1. So each plane is counted
   as the carved bins' caps are above: the caps against the same bin at 1.2 mm, and the
   ring's start against the same bin at 0.5, where the ring starts there and nothing else
   does. A floor of 0.12 is left out of the second count: a BLOAT under it is that plane,
   as it always was, and a bin built on such a floor is kept byte for byte. Each piece
   must still stand in the slab, too, so a line straight up through it is solid from the
   slab's bottom to a millimetre over the floor wherever the floor is thinner than 0.12. */
{
  const menu = (TEMPLATE.match(/<select id="arcSegs">([\s\S]*?)<\/select>/) || [])[1] || '';
  const segs = [...menu.matchAll(/value="(\d+)"/g)].map((m) => +m[1]);
  const lo = fieldAttr('floorT', 'min');
  const floors = [0, lo, 0.01, 0.05, 0.1, 0.11, 0.119, 0.12, 0.2].filter((f, i, a) => a.indexOf(f) === i);
  // each with lines through its pieces, from the inside's half width and depth
  const SHAPES = [
    ['2x1, a fixed divider', { u: 2, v: 1, divX: 1 }, () => [[0, 0.3171]]],
    ['1x1, 2 x 2 fixed', { u: 1, v: 1, divX: 2, divY: 2 }, (iw, id) => [[iw / 3, 10.3171], [10.3171, id / 3]]],
    ['1x1, 1 unit, 1 x 1 fixed', { u: 1, v: 1, hUnits: 1, divX: 1, divY: 1 }, () => [[0, 5.3171]]],
    ['2x2, 1 x 1 removable', { u: 2, v: 2, divX: 1, divY: 1, divRemovable: true },
     (iw, id) => [[1.65, 0.7 - id], [0.7 - iw, 1.65]]],
    // rails packed into the rounded corners, which are cut from the cavity's outline
    ['1x1, 0.4 walls, 10 x 10 removable', { u: 1, v: 1, wall: 0.4, divX: 10, divY: 10, divRemovable: true }, () => []],
    ['0.5x1.5, removable', { u: 0.5, v: 1.5, divY: 1, divRemovable: true }, (iw) => [[0.7 - iw, 1.65]]],
    ['2x1, square-ended scoop', { u: 2, v: 1, scoop: 10 }, (iw, id) => [[0.3171, 1 - id]]],
    ['2x1, 0.4 walls, rounded scoop', { u: 2, v: 1, scoop: 10, wall: 0.4 }, (iw, id) => [[0.3171, 1 - id]]],
    ['2x2, scoop, shelf, 2 x 1 fixed', { u: 2, v: 2, scoop: 8, label: 12, divX: 2, divY: 1 }, (iw, id) => [[0.3171, 1 - id]]],
    ['2x1, sides open, a fixed divider', { u: 2, v: 1, divY: 1, edges: { f: 1, b: 1, l: 0, r: 0 } }, () => [[0.3171, 0]]],
    ['2x1, AA holes', { u: 2, v: 1, insert: 1 }, (iw, id) => [[0.3171, 0.3 - id]]],
    ['1x1, 0.4 walls, no lip, hex bits', { u: 1, v: 1, wall: 0.4, lip: false, insert: 4 }, (iw, id) => [[0.3171, 0.3 - id]]],
  ];
  // how many shells hold each height on a line straight up through (x, y)
  const depthAt = (tris, x, y) => {
    const hits = [];
    for (const [a, b, c] of tris) {
      const d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (Math.abs(d) < 1e-12) continue;
      const l1 = ((b[0] - x) * (c[1] - y) - (c[0] - x) * (b[1] - y)) / d;
      const l2 = ((c[0] - x) * (a[1] - y) - (a[0] - x) * (c[1] - y)) / d;
      if (l1 < 0 || l2 < 0 || 1 - l1 - l2 < 0) continue;
      hits.push([l1 * a[2] + l2 * b[2] + (1 - l1 - l2) * c[2], d > 0 ? 1 : -1]);   // d > 0: looks up
    }
    return (z) => hits.reduce((s, [hz, sg]) => s + (hz > z ? sg : 0), 0);
  };
  // the faces lying on a plane, or within 5 microns of it: the mesh check welds at a micron
  const onPlane = (r, z) => r.polys.filter((p) => p.verts.every((w) => Math.abs(w[2] - z) < 0.005)).length;
  const capZ = SPEC.footH + 0.05, ringZ = SPEC.footH + 0.07;
  if (!segs.includes(8) || !(lo >= 0)) {
    console.log(`  the page's smoothness menu (${segs}) or floor minimum (${lo}) could not be read`);
    bad++;
  } else {
    const caps = [], rings = [], gaps = [];
    let n = 0;
    for (const [name, base, lines] of SHAPES)
      for (const arcSegs of segs) {
        const cfg = (floorT) => Object.assign({ hUnits: 3, arcSegs, floorT }, base);
        const wantCap = onPlane(buildBin(G, cfg(1.2)), capZ), wantRing = onPlane(buildBin(G, cfg(0.5)), ringZ);
        if (!wantCap) caps.push(`${name} at ${arcSegs}: no faces on the feet's tops at floor 1.2`);
        if (!wantRing) rings.push(`${name} at ${arcSegs}: no faces on the ring's start at floor 0.5`);
        const fails = [];
        for (const floorT of floors) {
          const c = cfg(floorT), r = buildBin(G, c), f = cleanBuild(c, r);
          if (f) fails.push(`floor ${floorT}: ${f}`);
          const cap = onPlane(r, capZ), ring = onPlane(r, ringZ);
          if (cap !== wantCap) caps.push(`${name} at ${arcSegs}, floor ${floorT}: ${cap} faces, ${wantCap} at 1.2`);
          if (floorT !== 0.12 && ring !== wantRing)
            rings.push(`${name} at ${arcSegs}, floor ${floorT}: ${ring} faces, ${wantRing} at 0.5`);
          if (floorT < 0.12) {
            const w = c.wall === undefined ? BIN_DEFAULTS.wall : c.wall;
            const tris = G.polysToTriangles(r.polys), top = SPEC.footH + Math.max(floorT, 0.1) + 1;
            for (const [x, y] of lines(((c.u - 1) * 42 + 41.5) / 2 - w, ((c.v - 1) * 42 + 41.5) / 2 - w)) {
              const at = depthAt(tris, x, y);
              let z = SPEC.footH - 0.045;
              while (z < top && at(z) > 0) z += 0.005;
              if (z < top) gaps.push(`${name} at ${arcSegs}, floor ${floorT}: nothing at ${z.toFixed(3)} over (${x.toFixed(2)}, ${y.toFixed(2)})`);
            }
          }
          n++;
        }
        console.log(`  ${(name + ' at ' + arcSegs).padEnd(40)} ` +
                    (fails.length ? 'FAILED at ' + fails.join('; ') : `${floors.length} builds, all clean`));
        if (fails.length) bad++;
      }
    for (const [label, fails, ok] of [['nothing more on the feet\'s tops', caps, 'the feet\'s own tops and nothing else'],
                                      ['nothing more on the ring\'s start', rings, 'the wall ring\'s own start and nothing else'],
                                      ['still standing in the slab', gaps, 'every line solid from the slab up']]) {
      console.log(`  ${label.padEnd(40)} ` +
                  (fails.length ? `FAILED ${fails.length} times, at ` + fails.slice(0, 4).join('; ') +
                                  (fails.length > 4 ? '; ...' : '')
                                : `${n} builds, ${ok}`));
      if (fails.length) bad++;
    }
  }
}

console.log('\nas many dividers as the fields allow');
/* The divider fields stop at what fits across the inside at one wall thickness, never
   counted thinner than 1.2 mm — the same rule the link uses. At exactly that many,
   some walls space the dividers exactly one divider apart (4.15 mm in a 1x1, 8.35 in a
   2x1) or the rails exactly one rail apart (0.95 mm, 0.9 in a 3x1), and neighbours
   touched face to face. A wall of 0 is counted for a 0 mm wall and built at 0.4, which
   packs the rails a hair closer than one apart. Those walls are swept along with a
   spread of ordinary ones, on half-size bins as well as whole. */
{
  const most = (n, wall) =>
    Math.max(0, Math.floor(((n - 1) * SPEC.pitch + 2 * SPEC.half - 2 * wall) / Math.max(wall, 1.2)) - 1);
  for (const n of [0.5, 1, 1.5, 2, 3]) {
    const walls = [0, 0.4, 0.9, 0.95, 1.2, 2, 4.15, 5, 8.35, 10];
    for (const divRemovable of [false, true])
      sweepReport(`${n}x1 ${divRemovable ? 'rails' : 'fixed'}`, walls.map((wall) =>
        [`wall ${wall} x${most(n, wall)}`, { u: n, v: 1, hUnits: 2, wall, divX: most(n, wall), divRemovable }]));
    sweepReport(`${n}x${n} both ways, rails`, [0, 0.4, 0.95, 1.2, 3].map((wall) =>
      [`wall ${wall} x${most(n, wall)}`, { u: n, v: n, hUnits: 2, wall, divX: most(n, wall), divY: most(n, wall), divRemovable: true }]));
  }
}

console.log('\nfixed dividers that come to the label shelf\'s front');
/* A fixed divider along the depth whose face lands on the label shelf's front shared the
   shelf's top front edge, used four times; one whose back lands there touched the shelf
   face to face. Which counts do that is arithmetic, worked out here from what the bin is
   meant to be rather than read from bin.js: dividers evenly spaced and one wall thick, and
   a shelf as deep as asked, which on a 6-unit bin it is up to 30 mm and 0.8 of the
   inside's half depth. So every wall from 0.4 to 5 mm, every whole-millimetre shelf and
   every count the field allows is tried on five depths, and what is built is each count
   with a face within a micron of the shelf's front, and on a 1-cell depth each one whose
   back stops short of it by a BLOAT or less too, which now runs on into the shelf. The
   count of those within a micron is printed and must not be zero, or the sweep would
   pass while building none of what it is for. */
{
  const most = (inside, wall) => Math.max(0, Math.floor(inside / Math.max(wall, 1.2)) - 1);
  const rows = [];
  let exact = 0;
  for (const v of [0.5, 1, 1.5, 2, 2.5])
    for (let w = 4; w <= 50; w++) {
      const wall = w / 10, inner = (v - 1) * SPEC.pitch / 2 + 20.75 - wall;
      for (let label = 1; label <= Math.min(30, 0.8 * inner); label++) {
        const front = inner - label;
        for (let n = 1; n <= most(2 * inner, wall); n++) {
          let on = false, near = false;
          for (let k = 1; k <= n; k++) {
            const p = -inner + 2 * inner * k / (n + 1);
            for (const f of [p - wall / 2, p + wall / 2]) on = on || Math.abs(f - front) < 0.001;
            near = near || (p + wall / 2 <= front && p + wall / 2 >= front - 0.05 - 1e-9);
          }
          if (on) exact++;
          if (on || (near && v === 1))
            rows.push([`${v} deep, wall ${wall}, ${label} mm shelf, ${n} along`,
                       { u: 0.5, v, hUnits: 6, wall, label, divY: n }]);
        }
      }
    }
  const fails = rows.map(([name, cfg]) => { const f = cleanBuild(cfg); return f ? `${name}: ${f}` : ''; })
    .filter(Boolean);
  console.log(`  ${`${exact} on its front, ${rows.length - exact} near it`.padEnd(34)} ` + (!exact
    ? 'NONE FOUND to build' : fails.length ? `FAILED ${fails.length} of ${rows.length}, ` +
      `among them ${fails.slice(0, 4).join('; ')}` : `${rows.length} builds, all clean`));
  if (!exact || fails.length) bad++;
}
/* Edges used other than twice once every vertex within `step` of another is one with it,
   as some tools that repair a mesh weld them: on a grid `step` across, moved `off` along
   each axis. */
const weldBad = (polys, step, off = 0) => {
  const key = (v) => v.map((x) => Math.round((x - off) / step)).join(',');
  const edges = new Map();
  for (const t of G.polysToTriangles(polys)) {
    const ks = t.map(key);
    if (ks[0] === ks[1] || ks[1] === ks[2] || ks[0] === ks[2]) continue;   // welded away
    for (let i = 0; i < 3; i++) {
      const a = ks[i], b = ks[(i + 1) % 3], k = a < b ? a + '|' + b : b + '|' + a;
      edges.set(k, (edges.get(k) || 0) + 1);
    }
  }
  let n = 0;
  for (const c of edges.values()) if (c !== 2) n++;
  return n;
};
/* Just off the shelf's front is as bad once a slicer welds what is close. A face 2 to 5
   µm from it was built as it was, clean at checkManifold's micron, but its corners and
   the shelf's became one at a weld of 5 or 10 µm and the edge was shared again. So the
   same sweep, taking each count with a face from a micron to 20 µm off the front, is
   welded at 5 µm and at 10 µm, and must still have every edge used twice. One in five of
   them is welded, 591, which takes a fifth of the time: with "on" held to WELD, 52 of those
   failed, and 241 of all 2954. */
{
  const most = (inside, wall) => Math.max(0, Math.floor(inside / Math.max(wall, 1.2)) - 1);
  const rows = [];
  for (const v of [0.5, 1, 1.5, 2, 2.5])
    for (let w = 4; w <= 50; w++) {
      const wall = w / 10, inner = (v - 1) * SPEC.pitch / 2 + 20.75 - wall;
      for (let label = 1; label <= Math.min(30, 0.8 * inner); label++) {
        const front = inner - label;
        for (let n = 1; n <= most(2 * inner, wall); n++) {
          let off = Infinity;
          for (let k = 1; k <= n; k++) {
            const p = -inner + 2 * inner * k / (n + 1);
            for (const f of [p - wall / 2, p + wall / 2]) off = Math.min(off, Math.abs(f - front));
          }
          if (off >= 0.001 && off < 0.02)
            rows.push([`${v} deep, wall ${wall}, ${label} mm shelf, ${n} along`, { u: 0.5, v, hUnits: 6, wall, label, divY: n }]);
        }
      }
    }
  const fails = [], some = rows.filter((_, i) => i % 5 === 0);
  for (const [name, cfg] of some) {
    const polys = buildBin(G, cfg).polys, b5 = weldBad(polys, 0.005), b10 = weldBad(polys, 0.01);
    if (b5 || b10) fails.push(`${name}: ${b5} edges at 5 µm, ${b10} at 10 µm`);
  }
  console.log(`  ${`${some.length} just off its front`.padEnd(34)} ` + (!some.length ? 'NONE FOUND to build'
    : fails.length ? `FAILED ${fails.length} welded, among them ${fails.slice(0, 3).join('; ')}`
    : 'welded at 5 and 10 µm, all clean'));
  if (!some.length || fails.length) bad++;
}
/* With a note raised on it the shelf stands a millimetre lower, and on a short bin it is
   shallower too: on a 2-unit bin it is 7 mm deep where a plain one is 8. So a fixed
   divider whose back comes to the raised shelf's front has to run on into that front,
   not the plain one's. Missing it leaves no shared edge, as the shelf's top is a
   millimetre under the divider's, so neither checkManifold nor a weld finds it: the
   divider stands flush against the shelf's front, or a slit of up to 10 x WELD short of
   it (a 1x1x2 with a 3.375 mm wall, a 10 mm shelf and 3 along stood flush; with a 3.36
   mm wall and a 7.5 mm shelf, 15 µm short). So the divider's back is measured where it
   is built, at the rim, against the front of the shelf shelfNote says the note is on,
   every 5 µm of wall on 2- and 3-unit bins, wherever the note still prints with the
   dividers in. Each one from flush to 20 µm short must reach a BLOAT into the shelf. The count of those flush and short is printed and must
   not be zero. */
{
  const WELD = 0.002, BLOAT = 0.05;
  const most = (inside, wall) => Math.max(0, Math.floor(inside / Math.max(wall, 1.2)) - 1);
  // the furthest back the bin reaches at its rim this near the shelf's front: the divider
  const builtBack = (cfg, from, front) => {
    const H = cfg.hUnits * SPEC.unitH;
    let back = -Infinity;
    for (const t of G.polysToTriangles(buildBin(G, cfg).polys))
      for (const [, y, z] of t)
        if (Math.abs(z - H) < 1e-6 && y >= from - 1e-6 && y <= front + 2 * BLOAT) back = Math.max(back, y);
    return back;
  };
  const rows = [
    ['1x1x2, wall 3.375, 10 mm shelf, 3 along', { u: 1, v: 1, hUnits: 2, wall: 3.375, label: 10, labelMode: 1, note: 'M3', divY: 3 }],
    ['1x1x2, wall 3.36, 7.5 mm shelf, 3 along', { u: 1, v: 1, hUnits: 2, wall: 3.36, label: 7.5, labelMode: 1, note: 'M3', divY: 3 }],
  ].map(([name, cfg]) => [name, cfg, null]);
  for (const v of [0.5, 1, 1.5, 2])
    for (const hUnits of [2, 3])
      for (const label of [7.5, 10, 15])
        for (let w = 80; w <= 1000; w++) {
          const wall = w / 200, inner = (v - 1) * SPEC.pitch / 2 + 20.75 - wall;
          const cfg = { u: 1, v, hUnits, wall, label, labelMode: 1, note: 'M3' };
          const note = shelfNote(cfg);
          if (!note.fit) continue;
          const front = inner - note.depth;
          for (let n = 1; n <= most(2 * inner, wall); n++) {
            if (2 * inner / (n + 1) - wall < 0.5) break;
            for (let k = 1; k <= n; k++) {
              const back = -inner + 2 * inner * k / (n + 1) + wall / 2;
              // only where the note still prints with them, on a shelf as deep
              const withDivs = Object.assign({}, cfg, { divY: n }), raised = shelfNote(withDivs);
              if (back >= front - 10 * WELD && back <= front + 1e-6 && raised.fit &&
                  Math.abs(raised.depth - note.depth) < 1e-9)
                rows.push([`${v} deep x${hUnits}, wall ${wall}, ${label} mm shelf, ${n} along`, withDivs, back]);
            }
          }
        }
  let flush = 0;
  const fails = [], some = rows.filter((r, i) => !r[2] || i % 3 === 0);
  for (const [name, cfg, at] of some) {
    const raised = shelfNote(cfg), inner = (cfg.v - 1) * SPEC.pitch / 2 + 20.75 - cfg.wall;
    const front = inner - raised.depth, from = at === null ? front - 10 * WELD : at;
    if (!raised.fit) { fails.push(`${name}: its note is not raised`); continue; }
    if (Math.abs(from - front) < 1e-6) flush++;
    const back = builtBack(cfg, from, front);
    if (!(back >= front + BLOAT - 1e-6))
      fails.push(`${name}: back ${back === -Infinity ? 'not found' : `${((back - front) * 1000).toFixed(1)} µm from`} the shelf's front`);
  }
  console.log(`  ${`${flush} flush, ${some.length - flush} short of a raised one`.padEnd(34)} ` +
    (some.length < 3 || !flush ? 'NONE FOUND to build' : fails.length
      ? `FAILED ${fails.length} of ${some.length}, among them ${fails.slice(0, 3).join('; ')}`
      : `${some.length} builds, each run into the shelf`));
  if (some.length < 3 || !flush || fails.length) bad++;
}

console.log('\nfixed dividers that fill the cavity from wall to wall');
/* Fixed dividers a wall thick and close enough run into each other and fill the cavity
   from side wall to side wall, one block. The divider fields and the link reader stop well
   short of that many, but Apply to all, Split to fit the bed and Fill the rest copy counts
   onto smaller bins as they are. Where the block's ends came a BLOAT into the walls, which
   is where the scoop, the label shelf and the other direction's dividers end, it shared
   their edges: 18 used four times on a 0.5x0.5 with a 5.9 mm wall and 2 each way, 2 with a
   scoop and a shelf. Where they stopped flush with the cavity's inner face, its bottom
   front edge was the square scoop's edge a BLOAT under the floor: a 1x0.5 with a 4.1 mm
   wall and 5 along it. Which counts do that is arithmetic, worked out here as the bin is
   meant to be: n dividers evenly spaced and one wall thick, the outermost face at -inner +
   2 inner / (n + 1) - wall / 2. So every wall from 0.4 to 10 mm, in tenths, is tried on
   four sizes with every count up to 60. Each count whose block ends within a micron of a
   BLOAT into the walls is built both ways, and each way alone with a scoop and a shelf;
   each that ends within a micron of the inner face is built along with a scoop, and both
   ways with a scoop and a shelf. The count of each is printed and must not be zero. Those
   from a micron to 20 µm off either plane are welded at 5 and 10 µm, as a slicer may weld,
   and must still have every edge used twice. Only on walls of 1.2 mm and up: a thinner
   wall has its boxes cut to the cavity's rounded corner (see "divider boxes cut to the
   cavity's rounded corner"), where the two directions' cuts stand 10 µm apart by design,
   and a 10 µm weld joins those whether the dividers fill the cavity or not. Then two
   flush blocks on a 1.136 mm wall, where running on into the wall would take them through
   the rounded corner, are built and welded the same way: they are left where they are, and
   were clean there, where cut to the corner they were not at 10 µm. */
{
  const BLOAT = 0.05;
  const rows = [], near = [], flush = [], flushNear = [];
  for (const s of [0.5, 1, 1.5, 2])
    for (let w = 4; w <= 100; w++) {
      const wall = w / 10, inner = (s - 1) * SPEC.pitch / 2 + 20.75 - wall;
      for (let n = 1; n <= 60; n++) {
        const face = -inner + 2 * inner / (n + 1) - wall / 2;
        const off = Math.abs(face + inner + BLOAT), offFlush = Math.abs(face + inner);
        const name = `${s} cells, wall ${wall}, ${n}`;
        const both = [`${name} both ways, scoop, shelf`, { u: s, v: s, hUnits: 3, wall, divX: n, divY: n, scoop: 5, label: 8 }];
        if (off < 0.001)
          rows.push([`${name} both ways`, { u: s, v: s, hUnits: 3, wall, divX: n, divY: n }],
                    [`${name} across, scoop, shelf`, { u: s, v: 1, hUnits: 3, wall, divX: n, scoop: 5, label: 8 }],
                    [`${name} along, scoop, shelf`, { u: 1, v: s, hUnits: 3, wall, divY: n, scoop: 5, label: 8 }]);
        else if (off < 0.02 && wall >= 1.2) near.push(both);
        if (offFlush < 0.001)
          flush.push([`${name} along, scoop`, { u: 1, v: s, hUnits: 3, wall, divY: n, scoop: 5 }], both);
        else if (offFlush < 0.02 && wall >= 1.2) flushNear.push(both);
      }
    }
  const kept = [
    ['3x2, wall 1.136, 212 across, scoop, shelf', { u: 3, v: 2, hUnits: 3, wall: 1.136, divX: 212, scoop: 5, label: 8 }],
    ['2x2 less 0.1, wall 1.136, 138 across, scoop, shelf',
      { u: 2, v: 2, shrink: 0.1, hUnits: 3, wall: 1.136, divX: 138, scoop: 5, label: 8 }]];
  const build = (list, per, label) => {
    const fails = list.map(([name, cfg]) => { const f = cleanBuild(cfg); return f ? `${name}: ${f}` : ''; })
      .filter(Boolean);
    console.log(`  ${`${list.length / per} ${label}`.padEnd(34)} ` + (!list.length ? 'NONE FOUND to build'
      : fails.length ? `FAILED ${fails.length} of ${list.length}, among them ${fails.slice(0, 3).join('; ')}`
      : `${list.length} builds, all clean`));
    return !list.length || fails.length;
  };
  const weld = (list, label) => {
    const welded = [];
    for (const [name, cfg] of list) {
      const polys = buildBin(G, cfg).polys, b5 = weldBad(polys, 0.005), b10 = weldBad(polys, 0.01);
      if (b5 || b10) welded.push(`${name}: ${b5} edges at 5 µm, ${b10} at 10 µm`);
    }
    console.log(`  ${`${list.length} ${label}`.padEnd(34)} ` + (!list.length ? 'NONE FOUND to build'
      : welded.length ? `FAILED ${welded.length} welded, among them ${welded.slice(0, 3).join('; ')}`
      : 'welded at 5 and 10 µm, all clean'));
    return !list.length || welded.length;
  };
  if (build(rows, 3, 'counts on it')) bad++;
  if (weld(near, 'just off it')) bad++;
  if (build(flush, 2, 'counts flush with the wall')) bad++;
  if (weld(flushNear, 'just off flush')) bad++;
  if (build(kept, 1, 'flush, left on a thin wall')) bad++;
  if (weld(kept, 'flush, left on a thin wall')) bad++;
  /* Two blocks whose ends stop half a BLOAT into the wall, because 2 BLOAT would take them
     out through the rounded corner: one a BLOAT in, one flush. Left where they were, they
     share 18 edges and 1. */
  const half = [
    ['1.5x1.5, wall 1.155, 113 both ways, scoop, shelf',
      { u: 1.5, v: 1.5, hUnits: 3, wall: 1.155, divX: 113, divY: 113, scoop: 5, label: 8 }],
    ['1x2, wall 1.16, 139 along, scoop, shelf', { u: 1, v: 2, hUnits: 3, wall: 1.16, divY: 139, scoop: 5, label: 8 }]];
  if (build(half, 1, 'half a BLOAT in, by the corner')) bad++;
  if (weld(half, 'half a BLOAT in, by the corner')) bad++;
}

console.log('\nremovable dividers both ways, at every count up to the most that fit');
/* Removable both ways, the end rails of the two directions end beside each other, each a
   rail's depth and the clearance out from its wall. Where the end spacing on both axes was
   a rail and that reach, half a plate, twice the clearance and 2.4 mm, the tip of the end
   divY rail came to the outer face of the end divX rail at that rail's own tip, and the
   two shared a vertical edge, used four times: a 1x1 with a 0 or 0.4 mm wall at 10 each
   way, a half-cell square with a 1 mm wall at 4, a 2x2 with a 2.9 mm wall at 20 and a 3x3
   with a 1.7 mm wall at 32, all at the usual plate and clearance. The both-ways rows of
   "as many dividers as the fields allow" build only the most the fields allow, which the
   limit holds to 11 each way on a 1x1, and so never built them. So those bins are built
   at every count up to the most that fit. Then, worked out here from what the bin is
   meant to be rather than read from bin.js, every size from a half-cell square to a 3x3,
   square or not, at every wall, plate and clearance the fields allow, takes the counts
   that put the end spacing on both axes within a micron of that reach and a rail, or of
   a rail's depth and a rail, where the tips stood when the rails reached only a rail's
   depth. Those that are built as asked are kept, and one in three of them is built. The
   count found is printed and must not be zero, or the sweep would pass while building
   none of what it is for. Last, as for the label shelf above, the counts that put it
   from a micron to 20 µm off, at the reach the rails have now, are welded at 5 and at
   10 µm, one in 250 of them: with the tips run on only within WELD of a face, 7 of those
   47 came apart so. */
{
  const rows = [];
  for (const [s, walls] of [[0.5, [0.4, 1, 2]], [1, [0, 0.4, 1, 1.7]], [2, [1, 1.7, 2.9]], [3, [0.4, 1.7, 2.9]]])
    for (const wall of walls) {
      const cfg = { u: s, v: s, hUnits: 2, wall, divRemovable: true };
      const top = dividersBuilt(Object.assign({ divX: 999, divY: 999 }, cfg));
      for (let k = 1; k <= Math.max(top.divX, top.divY); k++)
        rows.push([`${s}x${s} wall ${wall} x${k}`, Object.assign({ divX: k, divY: k }, cfg)]);
    }
  sweepReport('every count, the usual plate', rows);
}
{
  const field = (cells, wall) => Math.max(0, Math.floor(((cells - 1) * 42 + 41.5 - 2 * wall) / Math.max(wall, 1.2)) - 1);
  const sizes = [0.5, 1, 1.5, 2, 2.5, 3], rows = [], near = [];
  let found = 0, close = 0;
  for (const u of sizes) for (const v of sizes)
    for (let w = 0; w <= 100; w++) {
      const wall = w / 10, ix = (u - 1) * 21 + 20.75 - Math.max(0.4, wall), iy = (v - 1) * 21 + 20.75 - Math.max(0.4, wall);
      for (let t = 8; t <= 50; t += 2)
        for (let cl = 0; cl <= 100; cl += 5) {
          const divT = t / 10, divClr = cl / 100;
          for (const reach of new Set([1.2 + divClr, 1.2])) {
            const K = divT / 2 + divClr + 1.2 + reach;
            const nx = Math.round(2 * ix / K - 1), ny = Math.round(2 * iy / K - 1);
            if (nx < 1 || ny < 1 || nx > field(u, wall) || ny > field(v, wall)) continue;
            const off = Math.max(Math.abs(2 * ix / (nx + 1) - K), Math.abs(2 * iy / (ny + 1) - K));
            const on = off <= 0.001, by = !on && off < 0.02 && reach > 1.2 + divClr - 1e-9;
            if (!on && !by) continue;
            const cfg = { u, v, hUnits: 3, wall, divX: nx, divY: ny, divRemovable: true, divT, divClr };
            const built = dividersBuilt(cfg);
            if (built.divX !== nx || built.divY !== ny) continue;
            const name = `${u}x${v} wall ${wall}, ${divT} mm plate ${divClr} clear, ${nx}+${ny}`;
            if (on && found++ % 3 === 0) rows.push([name, cfg]);
            if (by && close++ % 250 === 0) near.push([name, cfg]);
          }
        }
    }
  const fails = rows.map(([name, cfg]) => { const f = cleanBuild(cfg); return f ? `${name}: ${f}` : ''; })
    .filter(Boolean);
  console.log(`  ${`${found} with both on a face`.padEnd(34)} ` + (!found
    ? 'NONE FOUND to build' : fails.length ? `FAILED ${fails.length} of ${rows.length}, ` +
      `among them ${fails.slice(0, 4).join('; ')}` : `${rows.length} builds, all clean`));
  const welds = [];
  for (const [name, cfg] of near) {
    const polys = buildBin(G, cfg).polys, b5 = weldBad(polys, 0.005), b10 = weldBad(polys, 0.01);
    if (b5 || b10) welds.push(`${name}: ${b5} edges at 5 µm, ${b10} at 10 µm`);
  }
  console.log(`  ${`${near.length} of ${close} just off one`.padEnd(34)} ` + (!near.length ? 'NONE FOUND to build'
    : welds.length ? `FAILED ${welds.length} welded, among them ${welds.slice(0, 3).join('; ')}`
    : 'welded at 5 and 10 µm, all clean'));
  if (!found || fails.length || !near.length || welds.length) bad++;
}

/* The lone divider keeps ten times WELD over the room it needs for the rails the other
   way, as well as room for them. Without the margin a half-cell square with a 4.65 mm
   wall, one each way at a 5 mm plate and 0.95 clearance, was built 1 + 1 with the tips of
   each one's rails flush on the other's slot face: a rail each way on one corner edge,
   used four times. With it, neither is built. A wall of 4.65 can be typed, or come in a
   link; on the field's 0.1 steps the margin never decides it, so nothing above builds it. */
{
  const cfg = { u: 0.5, v: 0.5, hUnits: 3, wall: 4.65, divX: 1, divY: 1, divRemovable: true, divT: 5, divClr: 0.95 };
  const built = dividersBuilt(cfg), b = G.checkManifold(buildBin(G, cfg).polys).bad;
  const ok = built.divX === 0 && built.divY === 0 && b === 0;
  console.log(`  ${'one each way at the margin'.padEnd(34)} ` + (ok ? 'none built, no bad edges'
    : `FAILED: built ${built.divX} + ${built.divY}, ${b} bad edges`));
  if (!ok) bad++;
}

console.log('\ndivider boxes cut to the cavity\'s rounded corner');
/* A divider or rail box that would stand out through a rounded corner is the cavity's
   outline cut to the box, and both of the faults that cut could make leave the mesh
   watertight. An outline vertex a micron or two inside a cut line made a sliver of the
   cap, 0.20 µm across at the thinnest; and a vertex on the cut line could be the one
   thinned away instead of the one beside it, leaving the side along the line leaning by
   up to 1.6 µm, where every side of a box is square to an axis. So every box's bottom cap
   is measured for its thinnest triangle, and every side standing from the bottom to the
   top for one that is nearly square to an axis without being so, over thin walls with
   dividers and rails both ways, at the three smoothnesses the page offers. The count of
   bins with a box cut to the outline is printed and must not be zero. */
{
  const most = (inside, wall) => Math.max(0, Math.floor(inside / Math.max(wall, 1.2)) - 1);
  const altitude = (t) => {
    const ab = [0, 1, 2].map((i) => t[1][i] - t[0][i]), ac = [0, 1, 2].map((i) => t[2][i] - t[0][i]);
    const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    return Math.hypot(...cr) / Math.max(len(t[0], t[1]), len(t[1], t[2]), len(t[2], t[0]));
  };
  let thin = Infinity, lean = 0, cutBins = 0, n = 0, thinAt = '', leanAt = '';
  for (const arcSegs of [8, 12, 24])
    for (const [u, v] of [[1, 1], [0.5, 1], [1.5, 1]])
      for (const wall of [0.4, 0.6, 0.8, 1])
        for (const divRemovable of [false, true])
          for (const share of [0.5, 0.75, 1]) {
            const nx = Math.max(1, Math.round(share * most((u - 1) * 42 + 41.5 - 2 * wall, wall)));
            const ny = Math.max(1, Math.round(share * most((v - 1) * 42 + 41.5 - 2 * wall, wall)));
            for (const [divX, divY] of [[nx, 0], [0, ny]]) {
              const cfg = { u, v, hUnits: 3, wall, divX, divY, divRemovable, arcSegs }, what = JSON.stringify(cfg);
              const r = buildBin(G, cfg), zb = r.meta.floorZ - 0.05, H = 3 * SPEC.unitH;   // boxes start a BLOAT down
              let anyCut = false;
              n++;
              for (const p of r.polys) {
                const w = p.verts;
                if (w.length === 3 && w.every((q) => Math.abs(q[2] - zb) < 1e-9)) {
                  const a = altitude(w);
                  if (a < thin) { thin = a; thinAt = what; }
                }
                if (w.length === 4 && Math.abs(w[0][2] - zb) < 1e-9 && Math.abs(w[2][2] - H) < 1e-9) {
                  const dx = Math.abs(w[1][0] - w[0][0]), dy = Math.abs(w[1][1] - w[0][1]);
                  if (dx > 0 && dy > 0) anyCut = true;            // a side along the outline
                  const off = Math.min(dx, dy);
                  if (off > 0 && off < 1e-3 * Math.max(dx, dy) && off > lean) { lean = off; leanAt = what; }
                }
              }
              if (anyCut) cutBins++;
            }
          }
  const ok = cutBins > 0 && thin >= 1e-3 && lean === 0;
  console.log(`  ${n} bins, ${cutBins} with a box cut to the outline: ` + (!cutBins ? 'NONE CUT, so nothing was measured'
    : `thinnest cap triangle ${(thin * 1000).toFixed(2)} µm${thin < 1e-3 ? ` (UNDER 1 µm: ${thinAt})` : ''}, ` +
      (lean ? `a side LEANING by ${(lean * 1000).toFixed(3)} µm: ${leanAt}` : 'no side leaning')));
  if (!ok) bad++;
}

console.log('\nthe outline at other smoothnesses and with extra clearance');
/* outsideBy measures against the corners' chords at the bin's own smoothness and inside
   its extra clearance, so it is held to seeing what the arc could not: a vertex on the
   true arc halfway along a chord, and one standing out of the clearance but not the
   spec. Then bins with everything that reaches a corner are built at both ends of the
   smoothness the engine takes and with clearance, and must stand inside it. */
{
  const at = (x, y) => ({ polys: [{ verts: [[x, y, 10]] }] });
  const C = SPEC.centre, sees = [];
  for (const arcSegs of [8, 12]) {
    const a = Math.PI / (4 * arcSegs), sag = SPEC.r * (1 - Math.cos(a));
    const o = outsideBy(at(C + SPEC.r * Math.cos(a), C + SPEC.r * Math.sin(a)), { u: 1, v: 1, arcSegs });
    sees.push([`under a chord at ${arcSegs}`, o, sag]);
  }
  sees.push(['0.2 mm into a 0.3 mm clearance', outsideBy(at(SPEC.half - 0.1, 0), { u: 1, v: 1, shrink: 0.3 }), 0.2]);
  const blind = sees.filter(([, o, want]) => Math.abs(o - want) > 1e-9);
  console.log('  ' + sees.map(([what, o]) => `${what}: ${(o * 1000).toFixed(1)} µm out`).join('; '));
  if (blind.length) { console.log(`  outsideBy MISSED ${blind.map(([w]) => w).join(', ')}`); bad++; }
  const most = (inside, wall) => Math.max(0, Math.floor(inside / Math.max(wall, 1.2)) - 1);
  const rows = [];
  for (const [u, v] of [[1.5, 1], [0.5, 1]])
    for (const arcSegs of [4, 8, 24, 48])
      for (const shrink of [0.25, 0.5])
        for (const divRemovable of [false, true]) {
          const wall = 0.4, divX = most((u - 1) * 42 + 41.5 - 2 * wall, wall), divY = most((v - 1) * 42 + 41.5 - 2 * wall, wall);
          rows.push([`${u}x${v} at ${arcSegs}, ${shrink} clear${divRemovable ? ', rails' : ''}`,
                     { u, v, hUnits: 3, wall, arcSegs, shrink, divX, divY, divRemovable, scoop: 8, label: 10 }]);
        }
  sweepReport('packed, scoop and label', rows);
}

console.log('\nremovable dividers: every plate goes into its slot');
/* A removable divider is a slot between two rails on each wall it runs between, and the
   plate dividerPart makes, dropped into it from above. It goes in only if nothing stands
   in its way, all the way down. Spaced closer than a slot and a rail apart, a neighbour's
   rail stands in the slot and takes from its clearance: the fields allowed 31 on a 1x1,
   and at 11 a plate went in with 0.208 mm of clearance where 0.25 was asked for, at 12 not
   at all. With a thin plate and little clearance the end plates' corners stood in the
   cavity's rounded corners, up to 0.26 mm into the wall at a 0.8 mm plate and 0.1
   clearance. And three things stood over every plate whatever the spacing: the stacking
   lip's chamfer over its ends, about a millimetre at the usual wall; the scoop where a
   plate across met the floor at the front, and the label shelf over its top at the back;
   and, with removable dividers both ways, the plates of the other direction.

   So each plate a bin is built for must have some length: where the clearance at its
   ends took the whole cavity, a 1x0.5 with a 9.5 mm wall and 1 mm clearance listed a
   plate -0.5 mm long. Then it is taken as dividerPart makes it, outline and all, and
   moved straight down into its slot from above the top of the bin, lip included: the
   space it passes through on the way, everything above its bottom edge across its span
   and its thickness, must keep clear of every triangle of the bin, to a micron, and stay
   inside the cavity's rectangle, as a plate wholly inside a wall meets no triangle. The
   plates across go in first; the plates along come down over them, so they must keep
   clear of the plates across as well, standing in their slots. Each distinct plate is
   watertight, wound outwards, and as big as its outline times its thickness, which is
   what ties the outline swept here to the plate that is printed.

   The slot itself, the room the plate has to move by the clearance either way, must be
   clear of the walls of the bin with no dividers, lip, scoop or shelf, and, moved down
   the same way as its plate, of every triangle of the bin as built: its rails, and the
   notches in the lip and the shelf, which are cut a little wider than the slot. Held
   only to having the plate's corner inside the cavity, the end ones kept 0.0014 mm of
   the 0.1 mm clearance asked at their corners on a 2x1 with a 1.2 mm wall, a 0.8 mm plate
   and 35 across. Held only to room for its own rails, a lone divider had the rails the
   other way 0.45 mm into each side of its 1 mm clearance on a half-cell bin with a 5 mm
   wall and a 5 mm plate, which only a bin with dividers both ways shows.

   Then each face of its slot, at each end of the plate, must have a rail standing from
   the floor to the rim along a full rail's depth of that end: the rails reached only a
   rail's depth from the wall while the plate stops the clearance short of it, so at 1 mm
   clearance a plate end sat 0.2 mm in its rails and could twist out. Each end is measured
   on its own: measured from the middle out, the far wall's rail counted for the near end,
   and a bin with rails on one wall only passed most of the rows.

   Asked for as many as the fields allow, a bin with no lip, scoop or shelf is built with
   as many as fit, and one more would not. One more is set out the same way in the same
   bin with no dividers, and fits if its plates have length, its slots and the rails that
   would hold them, a rail thick across and a rail's depth along, are clear of the walls
   and the floor, no two stand closer than a slot and a rail, and no slot stands where the
   rails the other way would: a rail's depth and the clearance from each end wall, and ten
   times WELD (0.02 mm) more so that their tips are not flush with its face. The limit for
   one way cannot know whether there will be any the other way, so it keeps clear of them
   either way. That only ever decides a lone divider, which has no neighbour, so what
   decides it is room for those rails: the limit once asked it for a neighbour's spacing,
   and built none on a half-cell bin with a 3 mm wall at a 5 mm plate, where one fits.
   Some of the rows below are just that. That is done at both ends of the plate and the
   clearance the page takes, and at its three smoothnesses, which set the corners' chords,
   and then with dividers both ways on half cells with thick walls and on whole cells
   with thin ones. Then lip, scoop and shelf each on and off, with dividers one way and
   both ways. There what the lip, the shelf and the other direction leave room for decides
   the count as well, and the Checks say which, so one more is not tried in them. */
{
  const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const triBox = (c, h, t) => {
    const v = t.map((p) => [p[0] - c[0], p[1] - c[1], p[2] - c[2]]);
    for (let a = 0; a < 3; a++)
      if (Math.min(v[0][a], v[1][a], v[2][a]) > h[a] || Math.max(v[0][a], v[1][a], v[2][a]) < -h[a]) return false;
    const apart = (ax) => {
      if (!ax[0] && !ax[1] && !ax[2]) return false;
      const p = v.map((q) => q[0] * ax[0] + q[1] * ax[1] + q[2] * ax[2]);
      const r = h[0] * Math.abs(ax[0]) + h[1] * Math.abs(ax[1]) + h[2] * Math.abs(ax[2]);
      return Math.min(...p) > r || Math.max(...p) < -r;
    };
    const e = [sub(v[1], v[0]), sub(v[2], v[1]), sub(v[0], v[2])];
    for (const ed of e) for (const u of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) if (apart(cross(u, ed))) return false;
    return !apart(cross(e[0], e[1]));
  };
  const trisOf = (polys) => G.polysToTriangles(polys).map((t) => ({ t,
    lo: [0, 1, 2].map((a) => Math.min(t[0][a], t[1][a], t[2][a])),
    hi: [0, 1, 2].map((a) => Math.max(t[0][a], t[1][a], t[2][a])) }));
  const near = (tris, lo, hi) => tris.filter(({ lo: a, hi: b }) =>
    a[0] <= hi[0] && b[0] >= lo[0] && a[1] <= hi[1] && b[1] >= lo[1] && a[2] <= hi[2] && b[2] >= lo[2]);
  // whether any triangle reaches into the box lo..hi
  const blocked = (tris, lo, hi) => {
    const c = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2), h = [0, 1, 2].map((a) => (hi[a] - lo[a]) / 2);
    return near(tris, lo, hi).some(({ t }) => triBox(c, h, t));
  };
  const most = (inside, wall) => Math.max(0, Math.floor(inside / Math.max(wall, 1.2)) - 1);
  const RAIL_T = 1.2, RAIL_D = 1.2, E = 1e-6;
  /* A convex solid, given by its corners, the normals of its faces and the directions of
     its edges, against a triangle, by separating axes. Touching is apart, and so is
     overlapping by under E along any axis: a plate may stand on the floor, and with no
     clearance against its rails and the walls at its ends. */
  const meets = (P, t) => {
    const te = [sub(t[1], t[0]), sub(t[2], t[1]), sub(t[0], t[2])];
    const axes = P.normals.concat([cross(te[0], te[1])]);
    for (const d of P.dirs) for (const e of te) axes.push(cross(d, e));
    for (const ax of axes) {
      const l = Math.hypot(ax[0], ax[1], ax[2]);
      if (l < 1e-12) continue;
      let p0 = Infinity, p1 = -Infinity, q0 = Infinity, q1 = -Infinity;
      for (const v of P.verts) { const s = dot(v, ax) / l; p0 = Math.min(p0, s); p1 = Math.max(p1, s); }
      for (const v of t) { const s = dot(v, ax) / l; q0 = Math.min(q0, s); q1 = Math.max(q1, s); }
      if (p1 <= q0 + E || q1 <= p0 + E) return false;
    }
    return true;
  };
  /* Triangles bucketed on a 2 mm grid in plan, so a plate's sweep is tested against the
     few under its own footprint rather than every one in the bin. */
  const indexOf = (tris) => {
    const C = 2, cells = new Map();
    tris.forEach((tr, i) => {
      for (let gx = Math.floor(tr.lo[0] / C); gx <= Math.floor(tr.hi[0] / C); gx++)
        for (let gy = Math.floor(tr.lo[1] / C); gy <= Math.floor(tr.hi[1] / C); gy++) {
          const k = gx * 100003 + gy;
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k).push(i);
        }
    });
    return (lo, hi) => {
      const seen = new Set(), out = [];
      for (let gx = Math.floor(lo[0] / C); gx <= Math.floor(hi[0] / C); gx++)
        for (let gy = Math.floor(lo[1] / C); gy <= Math.floor(hi[1] / C); gy++)
          for (const i of cells.get(gx * 100003 + gy) || []) if (!seen.has(i)) { seen.add(i); out.push(tris[i]); }
      return near(out, lo, hi);
    };
  };
  const hits = (index, P) => index(P.lo, P.hi).find(({ t }) => meets(P, t));
  /* The space a plate passes through coming straight down to its seat: everything above
     its bottom edge, up to Z, across its thickness w0..w1. Convex pieces, one over each
     piece of the bottom edge that runs along the plate. `frame` takes a point along the
     plate, up it and through it to the bin's x, y and z. */
  const swept = (bottom, w0, w1, Z, frame) => {
    const out = [];
    for (let i = 1; i < bottom.length; i++) {
      const [ua, za] = bottom[i - 1], [ub, zb] = bottom[i];
      if (ub <= ua) continue;
      const verts = [];
      for (const w of [w0, w1]) for (const [u, z] of [[ua, za], [ub, zb], [ub, Z], [ua, Z]]) verts.push(frame(u, z, w));
      const o = frame(0, 0, 0), dir = (u, z, w) => sub(frame(u, z, w), o);
      const W = dir(0, 0, 1), U = dir(1, 0, 0), Up = dir(0, 1, 0), slope = dir(ub - ua, zb - za, 0);
      out.push({ verts, normals: [W, U, Up, cross(slope, W)], dirs: [W, U, Up, slope],
                 lo: [0, 1, 2].map((a) => Math.min(...verts.map((v) => v[a])) + E),
                 hi: [0, 1, 2].map((a) => Math.max(...verts.map((v) => v[a])) - E) });
    }
    return out;
  };
  // the bottom edge of an anticlockwise outline that starts at its lower end: up to the far end
  const bottomOf = (ol) => {
    const top = Math.max(...ol.map((p) => p[0]));
    return ol.slice(0, ol.findIndex((p) => p[0] === top) + 1);
  };
  const outlineOf = (m, zf) => m.outline ||
    [[-m.span / 2, zf], [m.span / 2, zf], [m.span / 2, zf + m.tall], [-m.span / 2, zf + m.tall]];
  /* Each distinct plate: closed, wound outwards, and its outline times its thickness. The
     plain one is the rectangle it always was. */
  const meshSeen = new Map();
  const meshFault = (d) => {
    const key = JSON.stringify([d.meta.outline || [d.meta.span, d.meta.tall], d.meta.t]);
    if (meshSeen.has(key)) return meshSeen.get(key);
    const m = G.checkManifold(d.polys), ori = checkOrientation(d.polys);
    const area = d.meta.outline ? Math.abs(G.polyArea2D(d.meta.outline)) : d.meta.span * d.meta.tall;
    const f = [m.bad ? `${m.bad} bad edges` : '', ori.ok ? '' : orientationNote(ori),
               Math.abs(ori.volume - area * d.meta.t) > 1e-6 * area * d.meta.t
                 ? `${ori.volume.toFixed(3)} mm3, its outline ${(area * d.meta.t).toFixed(3)}` : '']
      .filter(Boolean).join(', ');
    meshSeen.set(key, f);
    return f;
  };
  const innerOf = (c, ax) => (ax ? (c.v - 1) * 21 + 20.75 : (c.u - 1) * 21 + 20.75) - Math.max(0.4, c.wall);
  const bare = new Map();
  /* The plates of n dividers along axis ax (0: the ones across, at a fixed x), as boxes
     each with where its slot's faces are. A plate may touch the floor it stands on and,
     with no clearance, the walls at its ends, so it is a micron short of both; through
     its thickness it is grown by `grow`, a micron either way. */
  const platesOf = (c, r, n, ax, grow) => {
    const inner = innerOf(c, ax);
    const d = dividerPart(G, c, ax ? 'x' : 'y').meta, floor = r.meta.floorZ + 0.05;
    const out = [];
    for (let k = 1; k <= n; k++) {
      const p = -inner + (2 * inner) * k / (n + 1);
      const lo = [0, 0, floor + E], hi = [0, 0, floor + d.tall - E];
      lo[ax] = p - d.t / 2 - grow; hi[ax] = p + d.t / 2 + grow;
      lo[1 - ax] = -d.span / 2 + E; hi[1 - ax] = d.span / 2 - E;
      out.push({ k, p, lo, hi, end: d.span / 2, faces: [p - d.slot / 2, p + d.slot / 2] });
    }
    return out;
  };
  /* Where a plate's rails must stand to hold it, a micron inside: a rail thick out from
     each face of its slot, and a rail's depth back from each end of the plate, floor to
     rim. Or the plate's whole half, when that is shorter than a rail's depth. */
  // the slot a plate stands in, from face to face, grown by `grow` across it
  const slotOf = (pl, ax, grow) => {
    const lo = pl.lo.slice(), hi = pl.hi.slice();
    lo[ax] = pl.faces[0] - grow; hi[ax] = pl.faces[1] + grow;
    return { lo, hi };
  };
  const railsOf = (pl, ax, H) => {
    const out = [], along = Math.min(RAIL_D, pl.end);
    for (const [a, b] of [[pl.faces[0] - RAIL_T, pl.faces[0]], [pl.faces[1], pl.faces[1] + RAIL_T]])
      for (const [c, d] of [[-pl.end, -pl.end + along], [pl.end - along, pl.end]]) {
        const lo = [0, 0, pl.lo[2]], hi = [0, 0, H - E];
        lo[ax] = a + E; hi[ax] = b - E; lo[1 - ax] = c + E; hi[1 - ax] = d - E;
        out.push({ lo, hi });
      }
    return out;
  };
  let least = Infinity, lone = 0, short = 0;
  const faults = (cfg, oneMore) => {
    const c = Object.assign({}, BIN_DEFAULTS, cfg), H = c.hUnits * SPEC.unitH;
    const r = buildBin(G, cfg), tris = trisOf(r.polys), binAt = indexOf(tris), built = dividersBuilt(cfg), out = [];
    /* The bin with no dividers, and no lip, scoop or shelf either, which stand over a
       slot only where it is notched or its plate cut: its walls and floor alone. The rows
       that share one come together, so only the last few are kept: kept for every row,
       they held gigabytes. Nor holes: a bin with plates is built with none, and asked for
       them with no lip either, it can have a block across its floor that this one has
       not. */
    const bareKey = JSON.stringify(Object.assign({}, cfg, { divX: 0, divY: 0, divRemovable: false, lip: false, scoop: 0, label: 0,
      insert: 0 }));
    if (!bare.has(bareKey)) {
      if (bare.size >= 8) bare.delete(bare.keys().next().value);
      bare.set(bareKey, trisOf(buildBin(G, JSON.parse(bareKey)).polys));
    }
    /* Clear of every triangle, and inside the cavity's rectangle: a box wholly inside a
       wall meets no triangle either. */
    const room = [innerOf(c, 0), innerOf(c, 1)];
    const inside = (box) => [0, 1].every((a) => box.lo[a] >= -room[a] && box.hi[a] <= room[a]);
    const clear = (box) => inside(box) && !blocked(bare.get(bareKey), box.lo, box.hi);
    let Z = -Infinity;
    for (const p of r.polys) for (const v of p.verts) Z = Math.max(Z, v[2]);
    Z += 1;
    const zf = r.meta.floorZ + 0.05, lay = plateLayout(cfg, built);
    const seated = [];            // the plates across, standing in their slots
    let seatedAt = null, plates = 0;
    for (const [key, ax] of [['divX', 0], ['divY', 1]]) {
      const n = built[key], inner = innerOf(c, ax), pitch = c.divT + 2 * c.divClr + RAIL_T;
      if (n > (c[key] || 0)) out.push(`${n} ${key} built of ${c[key]} asked`);
      if (n === 1 && inner < pitch) lone++;
      // rail faces standing on the plane ax = x, as [x, from, to] along the other axis
      const faces = [];
      for (const p of r.polys) {
        const w = p.verts, x = w[0][ax];
        if (!w.every((q) => Math.abs(q[ax] - x) < 1e-9)) continue;
        const zs = w.map((q) => q[2]), as = w.map((q) => q[1 - ax]);
        if (Math.min(...zs) <= zf + E && Math.max(...zs) >= H - E)
          faces.push([x, Math.min(...as), Math.max(...as)]);
      }
      const frame = ax ? (u, z, w) => [u, w, z] : (u, z, w) => [w, u, z];
      for (const pl of platesOf(c, r, n, ax, -E)) {
        const d = dividerPart(G, cfg, ax ? 'x' : 'y', pl.k), m = d.meta, what = `${key} plate ${pl.k} of ${n}`;
        if (m.tall < 1) continue;            // the page lists no plate this short
        plates++;
        if (pl.end < RAIL_D) short++;
        if (!(2 * pl.end >= 1 - 1e-9)) { out.push(`${what} has a length of ${(2 * pl.end).toFixed(2)} mm, under 1 mm`); continue; }
        if (m.at !== undefined && Math.abs(m.at - pl.p) > 1e-9) { out.push(`${what} made for ${m.at.toFixed(3)}, stands at ${pl.p.toFixed(3)}`); continue; }
        const mf = meshFault(d);
        if (mf) { out.push(`${what}: ${mf}`); continue; }
        if (!inside(pl)) { out.push(`${what} blocked, into a wall`); continue; }
        // its room to move by the clearance either way: clear of the walls, then of every rail
        if (!clear(slotOf(pl, ax, -E))) { out.push(`${what} has its slot in a corner`); continue; }
        /* The plate, and its slot face to face, each moved down from above the bin to the
           seat. A plate along over the scoop stands on it at its front face, and moved
           forward by its clearance would stand that much higher up the scoop's slope: its
           slot comes down to the scoop at the slot's front face, which is not in its way. */
        const bottom = bottomOf(outlineOf(m, zf));
        const P = swept(bottom, pl.p - m.t / 2, pl.p + m.t / 2, Z, frame);
        const rise = ax && lay.r ? lay.S(pl.faces[0]) : -Infinity;
        const S = swept(bottom.map(([u, z]) => [u, Math.max(z, rise)]), pl.faces[0], pl.faces[1], Z, frame);
        if (ax && !seatedAt) seatedAt = indexOf(seated);
        const where = (pc) => pc.lo.map((x, a) => ((x + pc.hi[a]) / 2).toFixed(1)).join(', ');
        const bin = P.find((pc) => hits(binAt, pc));
        if (bin) { out.push(`${what} blocked going in, near ${where(bin)}`); continue; }
        const room = S.find((pc) => hits(binAt, pc));
        if (room) { out.push(`${what} has the bin in its clearance going in, near ${where(room)}`); continue; }
        const plate = ax && P.find((pc) => hits(seatedAt, pc));
        if (plate) { out.push(`${what} meets a plate across going in, near ${where(plate)}`); continue; }
        // each face of the slot, at each end on its own: from the middle to that end
        const need = Math.min(RAIL_D, pl.end) - 1e-6;
        for (const x of pl.faces) for (const s of [-1, 1]) {
          const hold = Math.max(0, ...faces.filter((f) => Math.abs(f[0] - x) < 1e-7)
            .map(([, a, b]) => (s > 0 ? Math.min(b, pl.end) - Math.max(a, 0) : Math.min(b, 0) - Math.max(a, -pl.end))));
          if (pl.end >= RAIL_D) least = Math.min(least, hold);
          if (hold < need) { out.push(`${what} held ${hold.toFixed(2)} mm at one end`); break; }
        }
        if (!ax) {
          const zc = m.zc !== undefined ? m.zc : zf + m.tall / 2;
          seated.push(...trisOf(d.polys.map((q) => ({ verts: q.verts.map(([x, y, z]) => frame(x, y + zc, pl.p - m.t / 2 + z)) }))));
        }
      }
      /* one more: crowded by a neighbour, its slots or their rails into a wall of the bare
         bin, a slot where the rails the other way would stand, or a plate under 1 mm long */
      if (oneMore && n < (c[key] || 0)) {
        const k = n + 1, crowded = k > 1 && 2 * inner / (k + 1) < pitch - 1e-9;
        const reach = RAIL_D + c.divClr + 0.02;
        if (!crowded && platesOf(c, r, k, ax, E).every((pl) => 2 * pl.end >= 1 - 1e-9 && clear(slotOf(pl, ax, E)) &&
            railsOf(pl, ax, H).every(clear) && pl.faces[0] >= -inner + reach - 1e-9 && pl.faces[1] <= inner - reach + 1e-9))
          out.push(`${key}: ${k} would have fit, ${n} built`);
      }
    }
    return { out, plates, r };
  };
  const kindOf = (t) => (/^the bin:/.test(t) ? 'the bin'
    : (t.match(/\b(length|blocked|corner|clearance|meets a plate across|held|would have fit|asked|made for)\b/) || ['', 'the plate'])[1]);
  /* A row may ask for the whole bin to be checked too, watertight and wound: see
     cleanBuild. A lone divider is only looked for where one more is tried. */
  const report = (label, rows, oneMore) => {
    let plates = 0;
    least = Infinity; lone = 0; short = 0;
    const fails = [], kinds = {};
    for (const [name, cfg, clean] of rows) {
      const f = faults(cfg, oneMore);
      plates += f.plates;
      const mesh = clean ? cleanBuild(cfg, f.r) : '';
      if (mesh) f.out.unshift(`the bin: ${mesh}`);
      if (f.out.length) fails.push(`${name}: ${f.out[0]}${f.out.length > 1 ? ` and ${f.out.length - 1} more` : ''}`);
      for (const k of new Set(f.out.map(kindOf))) kinds[k] = (kinds[k] || 0) + 1;
    }
    console.log(`  ${label}: ${rows.length} bins, ${plates} plates` +
      `${oneMore ? `, ${lone} with one divider where two would not go` : ''}: ` + (fails.length
      ? `${fails.length} FAILED (${Object.entries(kinds).map(([k, n]) => `${k} in ${n}`).join(', ')}), ` +
        `${fails.slice(0, 4).join('; ')}${fails.length > 4 ? ` and ${fails.length - 4} more` : ''}`
      : oneMore && !lone ? 'NONE with a lone divider, so that was not tried'
      : `every one in its slot, each end held ${least.toFixed(2)} mm or more` +
        `${short ? `, or along its whole half in the ${short} shorter than two rails' depth` : ''}`));
    if (fails.length || (oneMore && !lone)) bad++;
  };
  const rows = [];
  const pairs = [[1.6, 0.25], [0.8, 0], [0.8, 0.1], [0.8, 1], [5, 0], [5, 1]];
  const label = (u, v, wall, n, key, divT, divClr, arcSegs) => `${u}x${v} wall ${wall}, ${n} ` +
    `${key === 'divX' ? 'across' : 'along'}${divT === 1.6 && divClr === 0.25 ? '' : `, ${divT} mm plate ${divClr} clear`}` +
    `${arcSegs === 12 ? '' : ` at ${arcSegs}`}`;
  for (const [divT, divClr] of pairs)
    for (const arcSegs of [8, 12, 24])
      for (const [a, b] of [[0.5, 1], [1, 1], [1.5, 1], [2, 1], [3, 1]])
        for (const wall of [0.4, 0.8, 1.2, 2, 3.5, 5])
          for (const key of ['divX', 'divY']) {
            const top = most((a - 1) * 42 + 41.5 - 2 * wall, wall);
            const [u, v] = key === 'divX' ? [a, b] : [b, a];
            for (const n of new Set([top, Math.ceil(top / 2)])) if (n)
              rows.push([label(u, v, wall, n, key, divT, divClr, arcSegs),
                         { u, v, hUnits: 3, wall, divRemovable: true, lip: false, divT, divClr, arcSegs, [key]: n }]);
          }
  /* Half a cell across with thick walls: room for one divider and its rails, or for none;
     and the plates spanning that half cell, as short as the rails are deep or shorter,
     where the rails from its two walls meet and are one rib across. */
  for (const [divT, divClr] of pairs)
    for (const wall of [2.5, 3, 4, 5, 6, 7, 8, 9, 9.5, 10])
      for (const key of ['divX', 'divY'])
        for (const [a, b] of [[0.5, 1], [2, 0.5]]) {
          const top = most((a - 1) * 42 + 41.5 - 2 * wall, wall), [u, v] = key === 'divX' ? [a, b] : [b, a];
          for (const n of new Set([1, top])) if (n)
            rows.push([label(u, v, wall, n, key, divT, divClr, 12),
                       { u, v, hUnits: 3, wall, divRemovable: true, lip: false, divT, divClr, arcSegs: 12, [key]: n }]);
        }
  /* A plate under a millimetre long is no plate, as one under a millimetre tall is not
     listed: a 1 x 0.5 with a 9.9 mm wall at 0.3 mm clearance listed one 0.1 mm long. None
     is built, nor rails for it, where the clearance leaves it under 1 mm, and one is where
     it leaves 1 mm or more: walls either side of that, at the usual clearance and at 0.3,
     each way. */
  for (const divClr of [0.25, 0.3])
    for (const wall of [9.4, 9.5, 9.6, 9.7, 9.8, 9.9])
      for (const key of ['divX', 'divY']) {
        const [u, v] = key === 'divX' ? [1, 0.5] : [0.5, 1];
        rows.push([label(u, v, wall, 1, key, 1.6, divClr, 12),
                   { u, v, hUnits: 3, wall, divRemovable: true, lip: false, divT: 1.6, divClr, arcSegs: 12, [key]: 1 }]);
      }
  /* Both ways at once: the rails the other way stand along each end wall, a rail's depth
     and the clearance out from it, and must keep out of every slot. On a half cell with a
     thick wall the one divider there is room for stands near them; on whole cells with
     thin walls the end ones of both ways crowd the same corners. */
  const both = (u, v, wall, nx, ny, divT, divClr) => rows.push([`${u}x${v} wall ${wall}, ${nx} across and ${ny} along` +
    `${divT === 1.6 && divClr === 0.25 ? '' : `, ${divT} mm plate ${divClr} clear`}`,
    { u, v, hUnits: 3, wall, divRemovable: true, lip: false, divT, divClr, arcSegs: 12, divX: nx, divY: ny }]);
  for (const [divT, divClr] of pairs) {
    for (const wall of [2.5, 3, 4, 5, 5.5, 6, 7, 7.5, 8, 8.5, 9])
      for (const [u, v] of [[0.5, 1], [1, 0.5], [0.5, 0.5]]) {
        const tx = most((u - 1) * 42 + 41.5 - 2 * wall, wall), ty = most((v - 1) * 42 + 41.5 - 2 * wall, wall);
        for (const nn of new Set([[1, ty], [tx, 1], [tx, ty]].filter(([x, y]) => x && y).map(String)))
          both(u, v, wall, ...nn.split(',').map(Number), divT, divClr);
      }
    for (const wall of [0.4, 1.2, 2])
      for (const [u, v] of [[1, 1], [2, 1]])
        both(u, v, wall, most((u - 1) * 42 + 41.5 - 2 * wall, wall), most((v - 1) * 42 + 41.5 - 2 * wall, wall), divT, divClr);
  }
  report('no lip, scoop or shelf, one way and both', rows, true);
  /* Lip, scoop and shelf each on and off, with plates one way and both ways, as many as
     the fields allow and half that, at walls either side of the lip's base, where it stops
     overhanging. The bins with the most notches in the lip are checked whole as well,
     watertight and wound, and the notched lip again below at every smoothness. */
  const rows2 = [];
  const feats = [];
  for (const lip of [true, false]) for (const scoop of [0, 8]) for (const label of [0, 12])
    feats.push([{ lip, scoop, label }, [lip ? 'lip' : '', scoop ? 'scoop' : '', label ? 'shelf' : ''].filter(Boolean).join('+') || 'bare']);
  for (const [divT, divClr] of [[1.6, 0.25], [0.8, 0], [5, 1]])
    for (const [u, v, arcSegs] of [[1, 1, 12], [2, 1, 12], [1, 2, 12], [0.5, 1.5, 12], [1, 1, 8], [1.5, 1, 24]])
      for (const wall of [0.4, 1.2, 2.65, 3])
        for (const [f, fname] of feats)
          for (const keys of [['divX'], ['divY'], ['divX', 'divY']]) {
            const top = { divX: most((u - 1) * 42 + 41.5 - 2 * wall, wall), divY: most((v - 1) * 42 + 41.5 - 2 * wall, wall) };
            for (const half of [false, true]) {
              const ns = {};
              for (const k of keys) ns[k] = half ? Math.ceil(top[k] / 2) : top[k];
              rows2.push([`${u}x${v} wall ${wall}, ${fname}, ${keys.map((k) => `${ns[k]} ${k === 'divX' ? 'across' : 'along'}`).join(' and ')}` +
                          `${divT === 1.6 && divClr === 0.25 ? '' : `, ${divT} mm plate ${divClr} clear`}` +
                          `${arcSegs === 12 ? '' : ` at ${arcSegs}`}`,
                          Object.assign({ u, v, hUnits: 3, wall, divRemovable: true, divT, divClr, arcSegs }, f, ns),
                          f.lip && !half && keys.length === 2]);
            }
          }
  /* A scoop as big as the bin allows on a short bin, which holds it down so the plates
     across keep a millimetre of end in their front rails; a thick floor; a lowered wall,
     which takes the lip off; and screw holes, which raise the floor. */
  for (const [divT, divClr] of [[1.6, 0.25], [0.8, 1]])
    for (const extra of [{ hUnits: 2, scoop: 20 }, { hUnits: 2, scoop: 20, label: 6 }, { hUnits: 6, scoop: 30, label: 20 },
                         { hUnits: 3, floorT: 6, scoop: 20 }, { hUnits: 3, edges: { f: 0.5 }, scoop: 8, label: 12 },
                         { hUnits: 4, magnets: true, screws: true, scoop: 10, label: 12 }])
      rows2.push([`2x2 ${JSON.stringify(extra)}${divT === 1.6 ? '' : `, ${divT} mm plate ${divClr} clear`}`,
                  Object.assign({ u: 2, v: 2, wall: 1.2, divRemovable: true, divT, divClr, divX: 3, divY: 3 }, extra), true]);
  report('lip, scoop and shelf on and off, both ways', rows2, false);
  /* The notched lip is cut through each corner's chords at every level, so it is built at
     the smoothnesses the engine takes as well as the page's three, at walls up to the
     lip's base, with as many plates both ways as fit: where the notches come closest to
     the corners, and to each other round them. */
  const rows3 = [];
  for (const [divT, divClr] of [[1.6, 0.25], [0.8, 0.1], [5, 1]])
    for (const [u, v] of [[1, 1], [1.5, 2.5]])
      for (const wall of [0.4, 0.8, 1.2, 1.6, 2, 2.4, 2.65])
        for (const arcSegs of [4, 8, 24, 48]) {
          const divX = most((u - 1) * 42 + 41.5 - 2 * wall, wall), divY = most((v - 1) * 42 + 41.5 - 2 * wall, wall);
          rows3.push([`${u}x${v} wall ${wall} at ${arcSegs}, ${divT} mm plate ${divClr} clear`,
                      { u, v, hUnits: 3, wall, arcSegs, divRemovable: true, divT, divClr, divX, divY }, true]);
        }
  report('the notched lip at every smoothness', rows3, false);
  /* With a note raised on the shelf (NOTE_PLATES): the plates across still drop in through
     their notches in the lowered shelf, past the letters, and the plates along in front of
     it. Each bin is checked whole as well, watertight and wound. */
  report('a note raised on the shelf, lip on', NOTE_PLATES.map(([name, cfg]) => [name, cfg, true]), false);
  /* With finger slots (CASES): no lip, and under a front slot the scoop held lower than the
     plates need, which the plates across are cut to and the plates along stand on. */
  report('finger slots, no lip and the scoop held', CASES.filter((c) => c.slots && c.divRemovable)
    .map((c) => [c.name, c, true]), false);
}

/* Plates that go in are no proof on their own: a bin with no lip, no scoop and no shelf
   takes any plate. So the bins are probed from above. In every notch nothing stands
   above the rim, and between the notches, and round each corner, the lip still stands
   to its top; in every notch in the label shelf nothing stands above the floor, and
   between them the shelf does, to the rim. Then the plates: a plate across follows the
   scoop, no more than twice its clearance above it where the scoop is shallow enough to
   measure, rather than being cut short; a plate along over the scoop stands on it; and
   where plates cross, each keeps a millimetre of itself, and the two halve the height
   they share. */
console.log('\nremovable dividers: the notches, the cut and the halving slots are built');
{
  const SET = [
    ['1x1x3, 3 across and 2 along, scoop and shelf', { u: 1, v: 1, hUnits: 3, divX: 3, divY: 2, scoop: 8, label: 12 }],
    ['2x2x3, 1 each way', { u: 2, v: 2, hUnits: 3, divX: 1, divY: 1 }],
    ['1x1x3, 10 each way', { u: 1, v: 1, hUnits: 3, divX: 10, divY: 10 }],
    ['1x1x3 wall 0.4, 12 each way, 0.8 mm plate 0.1 clear', { u: 1, v: 1, hUnits: 3, wall: 0.4, divT: 0.8, divClr: 0.1, divX: 12, divY: 12 }],
    ['1.5x1x4 at 24, 2 across and 1 along, scoop and shelf', { u: 1.5, v: 1, hUnits: 4, arcSegs: 24, divX: 2, divY: 1, scoop: 10, label: 10 }],
    ['2x1x3, 4 across and 3 along, 5 mm plate 1 clear, scoop', { u: 2, v: 1, hUnits: 3, divT: 5, divClr: 1, divX: 4, divY: 3, scoop: 12 }],
    ['1x2x6, 2 across and 5 along, 0.8 mm plate, no clearance', { u: 1, v: 2, hUnits: 6, divT: 0.8, divClr: 0, divX: 2, divY: 5, scoop: 15, label: 14 }],
    // the shelf a millimetre lower with a note raised on it, and on 2 units shallower too
    ['2x1x3, 2 across and 1 along, scoop, a note raised', { u: 2, v: 1, hUnits: 3, divX: 2, divY: 1, scoop: 8, label: 12, labelMode: 1, note: 'M3' }],
    ['2x2x2, 3 across, a note raised on a shallower shelf', { u: 2, v: 2, hUnits: 2, divX: 3, label: 12, labelMode: 1, note: 'M3' }],
  ];
  const fails = [];
  let probes = 0, corners = 0;
  for (const [name, base] of SET) {
    const cfg = Object.assign({ divRemovable: true }, base), c = Object.assign({}, BIN_DEFAULTS, cfg);
    const r = buildBin(G, cfg), at = prober(r.polys), built = dividersBuilt(cfg), out = [];
    const H = c.hUnits * SPEC.unitH, top = H + lipHeightOf(c.lipMin), zf = r.meta.floorZ + 0.05;
    const hwO = (c.u - 1) * 21 + 20.75, hdO = (c.v - 1) * 21 + 20.75, iw = hwO - c.wall, id = hdO - c.wall;
    const cx = hwO - SPEC.r, cy = hdO - SPEC.r, t = c.divT, clr = c.divClr, slot = t / 2 + clr;
    const pos = (n, inner) => Array.from({ length: n }, (_, k) => -inner + (2 * inner) * (k + 1) / (n + 1));
    const pX = pos(built.divX, iw), pY = pos(built.divY, id);
    const highest = (x, y) => { probes++; const z = at(x, y); return z.length ? z[z.length - 1] : -Infinity; };
    /* Halfway along each stretch between notches a slot and a BLOAT wide, and between the
       end ones and where the side turns the corner, if there is any stretch there. */
    const mids = (ps, end, w) => {
      const a = [-end].concat(...ps.map((p) => [p - w, p + w]), [end]), out = [];
      for (let i = 0; i + 1 < a.length; i += 2) if (a[i + 1] - a[i] > 0.2) out.push((a[i] + a[i + 1]) / 2);
      return out;
    };
    // the lip: notched at every slot, standing between them, on all four sides
    for (const [ps, end, side] of [[pX, cx, (x, s) => [x, s * (hdO - 0.3)]], [pY, cy, (y, s) => [s * (hwO - 0.3), y]]])
      for (const s of [-1, 1]) {
        for (const p of ps) { const z = highest(...side(p, s)); if (z > H + 1e-6) out.push(`lip at ${side(p, s).map((v) => v.toFixed(1))} not notched: ${z.toFixed(2)}`); }
        for (const m of mids(ps, end, slot + 0.05)) { const z = highest(...side(m, s)); if (Math.abs(z - top) > 1e-6) out.push(`no lip between notches at ${side(m, s).map((v) => v.toFixed(1))}: ${z.toFixed(2)}`); }
      }
    for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
      const z = highest(sx * (cx + 3.45 * Math.SQRT1_2), sy * (cy + 3.45 * Math.SQRT1_2));
      if (Math.abs(z - top) < 1e-6) corners++;
      else out.push(`no lip at the ${sy > 0 ? 'back' : 'front'} ${sx > 0 ? 'right' : 'left'} corner`);
    }
    /* the shelf as built (floorPlan): notched at every slot across, standing between them
       to its top, H or a millimetre lower with a note raised on it, measured at its front,
       which the letters keep clear of */
    const sh = shelfAs(c, iw, id, H), d = sh.depth;
    if (c.labelMode && !sh.raised) out.push(`no note raised on the shelf`);
    if (d > 0.05 && pX.length) {
      for (const p of pX) { const z = highest(p, id - d / 2); if (z > zf + 1e-6) out.push(`shelf at ${p.toFixed(1)} not notched: ${z.toFixed(2)}`); }
      for (const m of mids(pX, iw, slot + 0.025)) { const z = highest(m, id - d + 0.3); if (Math.abs(z - sh.top) > 1e-6) out.push(`no shelf at ${m.toFixed(1)}: ${z.toFixed(2)}`); }
    }
    // the plates across follow the scoop; the plates along stand on it
    const chainAt = (ol, u) => {
      const b = ol.slice(0, ol.findIndex((p) => p[0] === Math.max(...ol.map((q) => q[0]))) + 1);
      for (let i = 1; i < b.length; i++) if (b[i][0] > b[i - 1][0] && u >= b[i - 1][0] && u <= b[i][0])
        return b[i - 1][1] + (b[i][1] - b[i - 1][1]) * (u - b[i - 1][0]) / (b[i][0] - b[i - 1][0]);
      return NaN;
    };
    // a plain plate is the rectangle it always was, standing on the floor
    const withOutline = (m) => Object.assign({ outline: [[-m.span / 2, zf], [m.span / 2, zf], [m.span / 2, zf + m.tall], [-m.span / 2, zf + m.tall]] }, m);
    const across = pX.map((p, k) => withOutline(dividerPart(G, cfg, 'y', k + 1).meta));
    const along = pY.map((q, k) => withOutline(dividerPart(G, cfg, 'x', k + 1).meta));
    if (c.scoop && pX.length) {
      let measured = 0;
      for (let u = -id + clr + 0.5; u < 0; u += 0.25) {
        const s = highest(pX[0], u);
        if (s < zf + 0.2 || s > H - 1) continue;
        const z0 = highest(pX[0], u - 0.1);
        if (Math.abs(s - z0) > 0.1) continue;          // steeper than 45 degrees: not measured
        measured++;
        const gap = chainAt(across[0].outline, u) - s;
        if (!(gap >= -1e-6 && gap <= 2 * clr + 0.1)) { out.push(`plate across ${gap.toFixed(3)} mm above the scoop at y ${u.toFixed(2)}`); break; }
      }
      if (!measured) out.push('no scoop under the plates across to measure');
    }
    along.forEach((m, k) => {
      const s = highest(0, pY[k] - t / 2 + 1e-4), zb = Math.min(...m.outline.map((p) => p[1]));
      if (s > zf + 1e-6 && !(zb >= s - 1e-6 && zb - s < 0.01)) out.push(`plate along ${k + 1} stands at ${zb.toFixed(3)}, the scoop under it at ${s.toFixed(3)}`);
    });
    // where they cross: each keeps a millimetre, and they share the height between them
    if (pX.length && pY.length) {
      const ztop = zf + dividerPart(G, Object.assign({}, cfg, { divY: 0 }), 'x').meta.tall;
      along.forEach((m, k) => {
        const q = pY[k], ol = across[0].outline, olY = m.outline;
        // the bottom of the slot from the top: the lowest of the outline there that is not its bottom edge
        const cut = Math.min(...ol.filter((p) => p[0] >= q - slot - 1e-9 && p[0] <= q + slot + 1e-9 &&
                                                 p[1] > chainAt(ol, p[0]) + 1e-9).map((p) => p[1]));
        const lift = Math.max(...olY.filter((p) => p[0] >= pX[0] - slot - 1e-9 && p[0] <= pX[0] + slot + 1e-9).map((p) => p[1]));
        const keepX = cut - chainAt(ol, q - slot), keepY = ztop - lift;
        if (!isFinite(cut) || !isFinite(lift)) out.push(`crossing ${k + 1} has no ${isFinite(cut) ? '' : 'slot from the top'}${isFinite(cut) || isFinite(lift) ? '' : ' or '}${isFinite(lift) ? '' : 'slot from the bottom'}`);
        else if (keepX < 1 - 1e-6 || keepY < 1 - 1e-6) out.push(`crossing ${k + 1} keeps ${keepX.toFixed(2)} and ${keepY.toFixed(2)} mm`);
        else if (Math.abs(lift - cut - 2 * clr) > 1e-6) out.push(`crossing ${k + 1} slots ${(lift - cut).toFixed(3)} mm apart, not twice the clearance`);
      });
    }
    if (out.length) fails.push(`${name}: ${out[0]}${out.length > 1 ? ` and ${out.length - 1} more` : ''}`);
  }
  console.log('  ' + (fails.length ? `${fails.length} FAILED: ${fails.join('; ')}`
    : `${SET.length} bins, ${probes} probes: notched at every slot, the lip and shelf standing between, ${corners} of ${4 * SET.length} corners whole; plates cut to the scoop and halved where they cross`));
  if (fails.length) bad++;
}

console.log('\nremovable dividers: the plates a bin lists, and why it has fewer');
{
  /* No plates for a bin with no rails to hold them, as buildBin builds none: the engine's
     dividerPlates listed plain ones for a carved or solid bin asking for removable
     dividers, and for one with fixed dividers, which only the page kept out. */
  const carved = [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2]];
  const NONE = [
    ['carved', { u: 3, v: 3, hUnits: 3, divX: 1, divY: 1, divRemovable: true, cells: carved }],
    ['solid', { u: 1, v: 1, hUnits: 3, divX: 2, divRemovable: true, solid: true }],
    ['floor to the rim', { u: 1, v: 1, hUnits: 2, divX: 2, divRemovable: true, floorT: 20 }],
    ['fixed dividers', { u: 1, v: 1, hUnits: 3, divX: 2, divY: 1 }],
  ];
  const listed = NONE.map(([name, c]) => [name, dividerPlates(G, c).reduce((n, p) => n + p.qty, 0)]).filter(([, n]) => n);
  const kept = [{ u: 1, v: 1, hUnits: 3, divX: 2, divRemovable: true }, { u: 0.5, v: 1, hUnits: 3, divY: 1, divRemovable: true, cells: [[0, 0]] }]
    .map((c) => dividerPlates(G, c).reduce((n, p) => n + p.qty, 0));
  console.log(`  ${'no rails, no plates'.padEnd(22)} ` + (listed.length || kept.some((n) => !n)
    ? 'FAILED: ' + listed.map(([name, n]) => `${name} lists ${n}`).concat(kept.some((n) => !n) ? ['a bin with rails lists none'] : []).join('; ')
    : `${NONE.length} bins (${NONE.map(([name]) => name).join(', ')}) list none; with rails, ${kept.join(' and ')}`));
  if (listed.length || kept.some((n) => !n)) bad++;

  /* Nor a reason it has fewer than it asks for (dividersWhy): a bin with no rails at all
     has none whatever it asks for, not too few. The carved, solid and filled ones were
     each given 'lipCorners', and one with holes across its floor 'slots' both ways, which
     only the page's own check kept out of Checks. A half-size bin rails, and says why. */
  const RAILLESS = NONE.slice(0, 3).concat([['holes across the floor', { u: 1, v: 1, hUnits: 3, divX: 31, divY: 31, divRemovable: true, insert: 1 }]]);
  const given = RAILLESS.map(([name, c]) => [name, dividersWhy(c)]).filter(([, w]) => w.divX !== null || w.divY !== null);
  const half = dividersWhy({ u: 0.5, v: 1, hUnits: 3, divY: 12, divRemovable: true, cells: [[0, 0]] }).divY;
  console.log(`  ${'no rails, no reason'.padEnd(22)} ` + (given.length || half !== 'slots'
    ? 'FAILED: ' + given.map(([name, w]) => `${name} says ${[w.divX, w.divY].filter((r) => r !== null).join(' and ')}`)
      .concat(half !== 'slots' ? [`a half-size bin asking for 12 along says ${half}`] : []).join('; ')
    : `${RAILLESS.length} bins (${RAILLESS.map(([name]) => name).join(', ')}) give none; a half-size one, 'slots'`));
  if (given.length || half !== 'slots') bad++;

  /* Below what the rails allow, a bin is built with fewer along where one more would keep
     too little plate where they cross or stand on the scoop, or notch the lip too close to
     its corners (dividersBuilt), and Checks names what stops one more (dividersWhy): both,
     where both would. It was asked of as many as the rails allow, and named the plates'
     keep wherever both went wrong there. */
  const wrong = [], tally = { cross: 0, lipCorners: 0, crossCorners: 0 };
  let n = 0, both = 0;
  for (const [u, v] of [[1, 1], [0.5, 0.5], [1, 0.5], [2, 1]]) for (const wall of [0.4, 0.6, 2])
    for (const hUnits of [1, 2]) for (const floorT of [0.7, 1.2]) for (const scoop of [0, 10]) for (const label of [0, 8])
      for (const [divT, divClr] of [[1.6, 0.25], [0.8, 0.4], [0.8, 0.1]]) for (const divX of [1, 8, 14]) for (const divY of [1, 5, 10, 20]) {
        const c = Object.assign({}, BIN_DEFAULTS, { u, v, wall, hUnits, floorT, scoop, label, divT, divClr, divX, divY, divRemovable: true });
        const built = dividersBuilt(c), top = Math.min(divY, railedLimit(c, 'y').most);
        if (built.divY >= top) continue;
        n++;
        const at = (k) => plateLayout(c, Object.assign({}, built, { divY: k }));
        const P = at(built.divY + 1), T = at(top);
        const want = !P.fitsY && !P.corners ? 'crossCorners' : !P.fitsY ? 'cross' : 'lipCorners';
        const got = dividersWhy(c).divY;
        if (got !== want) wrong.push(`${u}x${v}x${hUnits} wall ${wall}, ${divX} across and ${divY} along: ${got}, where one more is ${want}`);
        else tally[want]++;
        if (!T.fitsY && !T.corners) both++;
      }
  console.log(`  ${'what stops one more'.padEnd(22)} ` + (wrong.length ? `${wrong.length} FAILED: ${wrong.slice(0, 4).join('; ')}`
    : `${n} bins built with fewer along than the rails allow: ${tally.cross} by the plates' keep, ${tally.lipCorners} by the lip's corners, ` +
      `${tally.crossCorners} by both; ${both} with both wrong at the count the rails allow`));
  if (wrong.length) bad++;
}

/* The label shelf's underside runs down at 45 degrees, so the deeper the shelf the
   lower its foot, and one deeper than the bin is tall came out through the floor among
   the feet. The limit that stopped it held the foot 0.2 above the floor, and that cut
   shelves which had always built cleanly: a 14 mm label on a 1x1x3 came out 13.65, a
   7 mm one on a 2x1x2 6.65. The foot may run into the floor slab, which is solid; it
   must not leave it, and the slab ends at the top of the base. Measured off the mesh:
   the shelf is whatever adding the label adds. */
console.log('\nlabel shelves as deep as the bin\'s height allows');
{
  const key = (p) => p.verts.map((w) => w.map((x) => x.toFixed(4)).join(',')).join(' ');
  const shelfOf = (cfg) => {
    const without = new Set(buildBin(G, Object.assign({}, cfg, { label: 0 })).polys.map(key));
    let ymin = Infinity, zmin = Infinity;
    for (const p of buildBin(G, cfg).polys) if (!without.has(key(p)))
      for (const w of p.verts) { ymin = Math.min(ymin, w[1]); zmin = Math.min(zmin, w[2]); }
    if (!isFinite(zmin)) return { depth: 0, foot: NaN };          // no shelf built at all
    const inner = (cfg.v - 1) * SPEC.pitch / 2 + SPEC.half - (cfg.wall || BIN_DEFAULTS.wall);
    return { depth: inner - ymin, foot: zmin };
  };
  // [name, bin, what the shelf must be: its depth, or null for "as deep as the height allows"]
  const SHELVES = [
    ['1x1x3, 14 mm', { u: 1, v: 1, hUnits: 3, label: 14 }, 14],
    ['2x1x2, 7 mm', { u: 2, v: 1, hUnits: 2, label: 7 }, 7],
    ['2x1x3, 12 mm on a 3 mm floor', { u: 2, v: 1, hUnits: 3, floorT: 3, label: 12 }, 12],
    // the deepest a whole-millimetre shelf on whole units reaches: its foot on the base
    ['1x2x3, 15 mm', { u: 1, v: 2, hUnits: 3, label: 15 }, 15],
    ['1x1x3, 16 mm', { u: 1, v: 1, hUnits: 3, label: 16 }, null],
    ['1x1x1, 12 mm', { u: 1, v: 1, hUnits: 1, label: 12 }, null],
    ['2x1x2, 20 mm on a 3 mm floor', { u: 2, v: 1, hUnits: 2, floorT: 3, label: 20 }, null],
  ];
  for (const [name, cfg, want] of SHELVES) {
    const s = shelfOf(cfg);
    const ok = want !== null ? Math.abs(s.depth - want) < 1e-6
      : s.foot >= SPEC.footH && s.foot <= SPEC.footH + 0.1;
    console.log(`  ${name.padEnd(30)} ${s.depth.toFixed(2).padStart(5)} mm deep, foot at ` +
                `${s.foot.toFixed(2).padStart(4)}   ` + (ok ? 'ok'
                  : want !== null ? `CUT SHORT of ${want} mm`
                  : !s.depth ? 'NO SHELF where one fits'
                  : s.foot < SPEC.footH ? 'BELOW THE BASE, among the feet' : 'HELD UP off the base'));
    if (!ok) bad++;
  }
  const FLOORS = [0, 0.6, 1.05, 1.1, 1.2, 3];
  /* With screws the shelf's foot stands on the screw's end instead, and every floor under
     1.85 builds at 1.85, so two floors cover them. */
  for (const [name, base, floors] of [['1x1x3 at its limit', { u: 1, v: 1, hUnits: 3 }, FLOORS],
                                      ['2x2x2 at its limit', { u: 2, v: 2, hUnits: 2 }, FLOORS],
                                      ['1x1x3 holes, at its limit', Object.assign({ u: 1, v: 1, hUnits: 3 }, BOTH), [0, 3]]]) {
    const rows = [], H = base.hUnits * SPEC.unitH;
    // a wall of 1.148 puts the shelf's back corners on vertices of the foot's and wall's arcs
    for (const floorT of floors) for (const wall of [0.4, 1.148, 1.2, 2])
      for (const label of [H - 7, H - 6, H - 5, 42])
        rows.push([`floor ${floorT} wall ${wall} label ${label}`, Object.assign({ floorT, wall, label }, base)]);
    sweepReport(name, rows);
  }
}

/* Links from before half sizes have to build the bytes they always did.
 *
 * Half sizes went into the very code every bin goes through — the feet, what counts as
 * a full rectangle, how a link's sizes and positions are read — and a whole bin was to
 * come out of it unchanged, byte for byte, so that a link or a saved drawer from before
 * makes the same files and a bin already printed still matches its file. Nothing else
 * here would notice a whole bin that moved by a micron and stayed watertight.
 *
 * Each row is a link of one bin as the page wrote it before half sizes, and the first 16
 * hex digits of the SHA-256 of its STL as that engine built it, at the page's default
 * settings. Read through unpackBin, so the link is checked along with the geometry.
 * A change that MEANS to alter whole bins will fail here: check that it should, then put
 * in the digests this prints, and say so in the commit. One did: the 2x2x3 with removable
 * dividers has rails reaching the clearance deeper, so that each end of its plates sits a
 * full rail's depth in them (reach in buildBin), and nothing else in it changed. Then the
 * same bin again: its stacking lip has a notch at each slot, so that its plates drop in
 * past the lip's chamfer (lipNotched in buildBin), and nothing else in it changed. */
console.log('\nlinks from before half sizes build the same bytes');
{
  const crypto = require('crypto');
  const OLD = [
    ['1x1x3', '0-0-1-1-3-1.2-1.2-0-0-0-1-1-1-1-0-0-0-0-0-0-15-0', 'a6b5ca988bcf9ec4'],
    ['1x1x1', '4-1-1-1-1-1.2-1.2-0-0-0-1-1-1-1-0-0-0-0-0-0-15-0', '055b9aa96e86b515'],
    ['3x2x5, dividers, scoop and label', '1-2-3-2-5-1.2-1.2-2-1-0-1-1-1-1-6-10-0-0-0-0-15-0', '66c515b3c3ab2fcc'],
    /* was 857e407d5b6d51d2 on main, then 7b838b800b92ce03 with the deeper rails; now its lip
       has a notch at each slot as well, so each plate drops in past it */
    ['2x2x3, removable dividers', '0-0-2-2-3-1.2-1.2-1-1-0-1-1-1-1-0-0-0-0-1-0-15-0', '576daddcf6ccc8e5'],
    ['2x1x3, front at half, left at a quarter', '0-0-2-1-3-1.2-1.2-0-0-0-0.5-1-0.25-1-0-0-0-0-0-0-15-0', '1838902a9b3e1fda'],
    ['2x2x2 tray', '0-0-2-2-2-1.2-1.2-0-0-0-0-0-0-0-0-0-0-0-0-0-15-0', '16583a72aa4bdfc9'],
    ['1x1x3 solid', '0-0-1-1-3-1.2-1.2-0-0-1-1-1-1-1-0-0-0-0-0-0-15-0', 'c6e857cede8b8d80'],
    ['L-3x3', '0-0-3-3-3-1.2-1.2-0-0-0-1-1-1-1-0-0-111111110-0-0-0-15-0', 'ea2255a79030ae95'],
    ['U-3x3', '0-0-3-3-3-1.2-1.2-0-0-0-1-1-1-1-0-0-111110111-0-0-0-15-0', 'a59a28b55e03af19'],
    ['3x2x4, magnets and screws in every cell', '0-0-3-2-4-1.2-1.2-2-1-0-1-1-1-1-8-12-0-0-0-0-15-7', 'f17b747e3c0e9cea'],
    ['L-3x3, magnets in the corners', '0-0-3-3-3-1.2-1.2-0-0-0-1-1-1-1-0-0-111111110-0-0-0-15-1', 'ad9b58c05deaba4d'],
    ['2x1x4 with a lid, 21 fields', '0-0-2-1-4-0.85-2.35-0-0-0-1-1-1-1-0-0-0-0-0-1-14', 'a7bc7318f00e19f5'],
  ];
  const moved = OLD.map(([name, link, want]) => {
    const got = crypto.createHash('sha256')
      .update(Buffer.from(G.stlBinary(buildBin(G, unpackBin(link)).polys, 'b'))).digest('hex').slice(0, 16);
    return got === want ? '' : `${name} (${link}) now ${got}, was ${want}`;
  }).filter(Boolean);
  console.log('  ' + (moved.length ? 'CHANGED: ' + moved.join('; ')
    : `${OLD.length} links, each the same STL to the byte`));
  if (moved.length) bad++;
}

/* A note raised on the label shelf (labelMode 1, text.js).
 *
 * Built, not merely closed: a bin with no letters on it is just as watertight. So every
 * case above with a note is probed. Straight down through a point of a stroke, the first
 * thing met is the top of the letters, at H - 0.4; through the strip the letters keep
 * clear at the shelf's front, it is the shelf, at H - 1.0, a millimetre lower than a
 * shelf with nothing on it. shelfNote is what the page says about the letters, so it
 * has to agree with what was built: how many lines, and whether it was cut short.
 *
 * And every letter stands on the shelf, all of it: under each corner of every stroke's
 * outline is the shelf's top. On a thin wall the shelf is the cavity's rounded outline
 * rather than a prism square to the side walls, and a letter out past it would stand on
 * nothing in the corner; the outline check above sees only the outside. */
console.log('\nnotes raised on the label shelf');
{
  for (const cs of CASES.filter((c) => c.labelMode === 1)) {
    const r = buildBin(G, cs), at = prober(r.polys), s = shelfNote(cs), faults = [];
    let divClear = Infinity, notchClear = Infinity;
    const H = cs.hUnits * SPEC.unitH;
    const id = (cs.v - 1) * SPEC.pitch / 2 + SPEC.half - (cs.wall || BIN_DEFAULTS.wall);
    if (cs.noNote) {
      /* A finger slot in the back wall takes the shelf's place, and the letters with it:
         nothing stands at the back but the floor, and the page is told why. */
      const back = at(0, id - 3).pop();
      if (s.fit || s.why !== cs.noNote) faults.push(`shelfNote says ${s.fit ? 'letters' : s.why}, not ${cs.noNote}`);
      if (!(back < H / 2)) faults.push(`something at the back stands ${back.toFixed(2)} high`);
    } else if (!s.fit) faults.push(`NO LETTERS (${s.why})`);
    else {
      // the shelf through the strip in front of the letters, beside one: clear of dividers
      const [x, y] = s.fit.segs[0][0];
      const top = at(x, y).pop(), shelf = at(x, id - s.depth + 0.3).pop();
      if (Math.abs(top - (H - NOTE_CLEAR)) > 1e-6)
        faults.push(`a letter's top at ${top.toFixed(3)}, not H - 0.4 = ${(H - 0.4).toFixed(2)}`);
      if (Math.abs(shelf - (H - 1.0)) > 1e-6)
        faults.push(`the shelf's top at ${shelf.toFixed(3)}, not H - 1.0 = ${(H - 1).toFixed(2)}`);
      // the letters as buildBin makes them, but for how high: only where they stand counts
      const corners = NOTE_TEXT.noteShells(G, s.fit.segs, s.top, H - NOTE_CLEAR)
        .flatMap((p) => p.verts);
      const off = corners.filter(([x, y]) => !at(x, y).some((z) => Math.abs(z - s.top) < 1e-6));
      if (off.length)
        faults.push(`${off.length} of ${corners.length} letter corners not over the shelf, ` +
                    `as at ${off[0][0].toFixed(2)}, ${off[0][1].toFixed(2)}`);
      /* ...and 0.4 clear of every divider: a fixed one a wall thick, a removable one 1.2
         mm of rail each side of a slot as wide as the plate and its clearance, which is
         where the plate goes down too. Measured from the bin's numbers, centre lines
         evenly across the cavity, not from what built it. A bin that has holes has no
         dividers (the section on holes below), so it has none to keep clear of. */
      const wall = cs.wall !== undefined ? cs.wall : BIN_DEFAULTS.wall;
      const iw = (cs.u - 1) * SPEC.pitch / 2 + SPEC.half - wall;
      const dT = cs.divT !== undefined ? cs.divT : BIN_DEFAULTS.divT;
      const dC = cs.divClr !== undefined ? cs.divClr : BIN_DEFAULTS.divClr;
      const half = cs.divRemovable ? dT / 2 + dC + 1.2 : wall / 2;
      // the dividers as built: removable ones no more than fit, and none with holes
      const built = r.meta.holes ? { divX: 0, divY: 0 } : dividersBuilt(cs);
      const offDiv = (n, inner, v) => {
        let d = Infinity;
        for (let k = 1; k <= n; k++) d = Math.min(d, Math.abs(v - (-inner + 2 * inner * k / (n + 1))) - half);
        return d;
      };
      divClear = Infinity;
      for (const [cx, cy] of corners)
        divClear = Math.min(divClear, offDiv(built.divX, iw, cx), offDiv(built.divY, id, cy));
      if (divClear < 0.4 - 1e-6)
        faults.push(divClear < 0 ? `a letter ${(-divClear).toFixed(2)} mm into a divider's footprint`
          : `a letter only ${divClear.toFixed(2)} mm off a divider`);
      // ...and of the notches removable plates across pass the shelf through
      if (cs.divRemovable) {
        const pn = plateNoteFaults(cs, at, s, r.meta.floorZ + 0.05);
        faults.push(...pn.out);
        notchClear = pn.notch;
      }
      if (cs.fit.lines && s.fit.lines.length !== cs.fit.lines)
        faults.push(`${s.fit.lines.length} lines, not ${cs.fit.lines}`);
      if (s.fit.cut !== cs.fit.cut) faults.push(cs.fit.cut ? 'NOT CUT short' : 'CUT short');
      // uncut, every character of the note is on the shelf
      if (!s.fit.cut && s.fit.lines.join(' ') !== cs.note) faults.push(`printed "${s.fit.lines.join(' / ')}"`);
      if (!s.fit.cut && s.fit.cap < NOTE_TEXT.NOTE_SPEC.capMin) faults.push(`only ${s.fit.cap.toFixed(2)} mm tall`);
    }
    console.log(`  ${cs.name.padEnd(22)} ${s.fit ? (s.fit.cap.toFixed(2) + ' mm, ' + s.fit.lines.length +
      (s.fit.lines.length > 1 ? ' lines' : ' line') + (s.fit.cut ? ', cut' : '')).padEnd(20) : ''.padEnd(20)} ` +
      (faults.length ? faults.join('; ') : cs.noNote ? `no shelf and no letters: ${cs.noNote}`
        : 'letters at H - 0.4 on a shelf at H - 1.0' +
          (isFinite(divClear) ? `, ${divClear.toFixed(2)} off the nearest divider` : '') +
          (isFinite(notchClear) ? `, ${notchClear.toFixed(2)} off the nearest notch` : '')));
    if (faults.length) bad++;
  }

  /* The removable plates with a note raised (NOTE_PLATES), which the plate section drops
     in: the letters on the lowered shelf, every corner over it, its top a millimetre down
     at its front, and clear of every notch, slot, plate and rail. Most of them print it. */
  {
    const fails = [];
    let printed = 0, nearNotch = Infinity, nearRail = Infinity;
    for (const [name, cfg] of NOTE_PLATES) {
      const s = shelfNote(cfg);
      if (!s.fit) continue;
      printed++;
      const r = buildBin(G, cfg), at = prober(r.polys), H = cfg.hUnits * SPEC.unitH, out = [];
      const id = (cfg.v - 1) * SPEC.pitch / 2 + SPEC.half - BIN_DEFAULTS.wall;
      const corners = NOTE_TEXT.noteShells(G, s.fit.segs, s.top, H - NOTE_CLEAR).flatMap((p) => p.verts);
      const off = corners.filter(([x, y]) => !at(x, y).some((z) => Math.abs(z - s.top) < 1e-6));
      if (off.length) out.push(`${off.length} of ${corners.length} letter corners not over the shelf`);
      const front = at(corners[0][0], id - s.depth + 0.3).pop();
      if (Math.abs(front - (H - 1.0)) > 1e-6) out.push(`the shelf's top at ${front.toFixed(3)}, not H - 1.0`);
      const pn = plateNoteFaults(cfg, at, s, r.meta.floorZ + 0.05);
      out.push(...pn.out);
      nearNotch = Math.min(nearNotch, pn.notch); nearRail = Math.min(nearRail, pn.rail);
      if (out.length) fails.push(`${name}: ${out.join(', ')}`);
    }
    console.log(`  ${'removable plates'.padEnd(22)} ` + (fails.length ? `${fails.length} FAILED: ${fails.slice(0, 4).join('; ')}`
      : printed < NOTE_PLATES.length / 2 ? `ONLY ${printed} of ${NOTE_PLATES.length} print their note`
      : `${printed} of ${NOTE_PLATES.length} print their note, on the lowered shelf, ` +
        `${nearNotch.toFixed(2)} mm or more off every notch and ${nearRail.toFixed(2)} off every plate's rails`));
    if (fails.length || printed < NOTE_PLATES.length / 2) bad++;
  }

  /* Removable plates along stay in front of the label shelf as built (floorPlan), which
     with a note raised on a short bin is up to a millimetre shallower than the plain one:
     every one of them in front of it, and as many as stand there, which is what the same
     bin takes asked for a shelf that deep. Counted against the plain shelf, a 1x2x2 with
     a 2 mm wall and an 8 mm shelf, built 7 mm deep under its note, took 7 along where 8
     stand in front of it with the note printing. Never fewer than with no note, and where
     the note does not print, the shelf is the plain one, and they are in front of that. */
  {
    const fails = [];
    let n = 0, printed = 0, lowered = 0, more = 0;
    for (const [u, v] of [[1, 1], [1, 2], [2, 2], [1.5, 1.5], [2, 1], [3, 2]])
      for (const hUnits of [2, 3])
        for (const wall of [0.8, 1.2, 2])
          for (const label of [8, 10, 12, 14])
            for (const scoop of [0, 8])
              for (const divX of [0, 1, 2]) {
                const cfg = { u, v, hUnits, wall, label, scoop, divX, divY: 99, divRemovable: true, labelMode: 1, note: 'M3' };
                n++;
                if (shelfNote(cfg).fit) printed++;
                const c = Object.assign({}, BIN_DEFAULTS, cfg), H = hUnits * SPEC.unitH;
                const iw = (u - 1) * SPEC.pitch / 2 + SPEC.half - wall, id = (v - 1) * SPEC.pitch / 2 + SPEC.half - wall;
                const sh = shelfAs(c, iw, id, H), plain = shelfAs(Object.assign({}, c, { labelMode: 0 }), iw, id, H);
                const built = dividersBuilt(cfg), L = plateLayout(cfg, built), name = `${u}x${v}x${hUnits} wall ${wall}, ` +
                  `${label} mm shelf${scoop ? ', scoop' : ''}, ${divX} across`, out = [];
                const under = L.pY.filter((q) => q + L.slot + 0.05 > id - sh.depth + 1e-9).length;
                if (under) out.push(`${under} along under the shelf`);
                const bare = dividersBuilt(Object.assign({}, cfg, { labelMode: 0 })).divY;
                if (built.divY < bare) out.push(`${built.divY} along, ${bare} with no note`);
                if (sh.depth < plain.depth - 1e-9) {
                  lowered++;
                  if (built.divY > bare) more++;
                  const same = Object.assign({}, cfg, { label: sh.depth }), k = dividersBuilt(same).divY;
                  if (shelfNote(same).fit && k !== built.divY) out.push(`${built.divY} along, ${k} on a shelf asked ${sh.depth.toFixed(2)} deep`);
                }
                if (out.length) fails.push(`${name}: ${out.join(', ')}`);
              }
    console.log(`  ${'plates along'.padEnd(22)} ` + (fails.length ? `${fails.length} FAILED: ${fails.slice(0, 4).join('; ')}`
      : `${n} bins asking for every plate along, ${printed} printing the note: all in front of the shelf as built; ` +
        `${lowered} on a shallower one, ${more} of them with more along than with no note, as many as a shelf asked that deep`));
    if (fails.length || !more) bad++;
  }

  /* Each glyph alone, so a fault is pinned to the character that has it: watertight,
     oriented, and every shell whole. A shell is one extrudePoly of a convex outline,
     and earTriangulate gives up on a polygon silently, so each of its two caps has to be
     the n - 2 triangles a convex n-gon is: one short is a hole a closed check may not see
     if a neighbouring shell happens to cover it. */
  const band = { x0: -18, x1: 18, y0: 8, y1: 18 };
  const fails = [];
  let shells = 0;
  for (const ch of ALL_GLYPHS) {
    const calls = [];
    const rec = Object.assign({}, G, { extrudePoly: (pts, z0, z1) => {
      const p = G.extrudePoly(pts, z0, z1);
      calls.push({ n: pts.length, z1, polys: p });
      return p;
    } });
    const polys = NOTE_TEXT.noteShells(rec, NOTE_TEXT.noteFit(ch, band).segs, 10, 10.6);
    const m = G.checkManifold(polys), o = checkOrientation(polys);
    const torn = calls.filter((c) => {
      const caps = c.polys.filter((p) => p.verts.length === 3);
      const up = caps.filter((p) => p.verts.every((w) => w[2] === c.z1)).length;
      return up !== c.n - 2 || caps.length - up !== c.n - 2 || c.polys.length - caps.length !== c.n;
    });
    shells += calls.length;
    if (!calls.length || m.bad || !o.ok || torn.length)
      fails.push(`${JSON.stringify(ch)}: ${calls.length} shells, ${m.bad} bad edges, ${orientationNote(o)}` +
                 (torn.length ? `, ${torn.length} with a cap short` : ''));
  }
  console.log(`  every glyph alone      ` + (fails.length ? 'FAILED: ' + fails.join('; ')
    : `${ALL_GLYPHS.length} glyphs, ${shells} shells, each watertight, oriented, every cap n - 2 triangles`));
  if (fails.length) bad++;

  /* ...and still so once welded on a grid 10 µm across, as some tools that repair a mesh
     do: every vertex put on the grid, and the ones in one cell of it made one. Each shell
     is closed on its own, so an edge used other than twice after that is two shells with
     corners in one cell. Moved 5 µm, "Fuses 5A, 10A" on a 2x1x2 with a 10 mm shelf did it
     with two discs whose corners were 8 µm apart, and the 0.004 mm a stroke's end moved
     a lane and the 0.003 mm a shell's bottom did were no defence. In the sweep below 321
     of the 720 notes did it at one of the four offsets or another, and all 720 had two
     shells with corners under 20 µm apart. So each note of a sweep over notes, shelves,
     walls and widths is welded on a 10 µm grid at four offsets, and every edge has to be
     used twice; and no two shells may have corners closer than 20 µm in x and in y both,
     the NOTE_APART noteShells keeps wherever a move allows it, as it does for all of
     these. Every shell's top is at one height, so x and y are all that keep two apart,
     and two corners 10 µm apart in either are never in one cell of a 10 µm grid, at any
     offset. A coarser weld is another matter: Cura melds vertices within 30 µm, and
     there 667 of these notes still have two shells sharing an edge (main: all 720), which
     Cura copes with on its own. The bin it was found on is welded whole as well. */
  // the nearest two corners of different shells, the more of x and y, by squares 0.02 across
  const nearestApart = (rings) => {
    const grid = new Map(), A = 0.02;
    let close = Infinity;
    rings.forEach((ring, i) => {
      for (const [x, y] of ring) {
        const cx = Math.floor(x / A), cy = Math.floor(y / A);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
          for (const [j, qx, qy] of grid.get(`${cx + dx},${cy + dy}`) || [])
            if (j !== i) close = Math.min(close, Math.max(Math.abs(x - qx), Math.abs(y - qy)));
      }
      for (const [x, y] of ring) {
        const k = `${Math.floor(x / A)},${Math.floor(y / A)}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push([i, x, y]);
      }
    });
    return close;
  };
  {
    const APART = 0.02, offs = [0, 0.0025, 0.005, 0.0075];
    const notes = ['M3 screws', 'Fuses 5A, 10A', 'Drill bits 1-6 mm', 'Assorted M3 M4 nuts, washers',
                   'Resistors 10k to 100k', 'M2', 'Zip ties', 'Hex bits 1/4 inch', ...NOTE_GLYPHS];
    const welded = [], near = [];
    let tried = 0, printed = 0, nearest = Infinity;
    for (const note of notes) for (const label of [7.5, 10, 12, 15]) for (const wall of [0.8, 1.2, 2])
      for (const [u, v, hUnits] of [[1, 1, 3], [2, 1, 2], [3, 1, 3], [4, 1, 3], [1.5, 1, 4]]) {
        const cfg = { u, v, hUnits, wall, label, labelMode: 1, note }, s = shelfNote(cfg);
        tried++;
        if (!s.fit) continue;
        printed++;
        const name = `${u}x${v}x${hUnits} wall ${wall}, ${label} mm shelf, "${note}"`;
        const rings = [];
        const rec = Object.assign({}, G, { extrudePoly: (pts, z0, z1) => {
          rings.push(pts);
          return G.extrudePoly(pts, z0, z1);
        } });
        const polys = NOTE_TEXT.noteShells(rec, s.fit.segs, s.top - 0.05, hUnits * SPEC.unitH - NOTE_CLEAR);
        const counts = offs.map((o) => weldBad(polys, 0.01, o));
        if (counts.some(Boolean)) welded.push(`${name}: ${counts.join('/')}`);
        const close = nearestApart(rings);
        nearest = Math.min(nearest, close);
        if (close < APART) near.push(`${name}: ${(close * 1000).toFixed(1)} µm`);
      }
    const found = { u: 2, v: 1, hUnits: 2, wall: 1.2, label: 10, labelMode: 1, note: 'Fuses 5A, 10A' };
    const whole = offs.map((o) => weldBad(buildBin(G, found).polys, 0.01, o));
    const fault = whole.some(Boolean) || welded.length || near.length;
    console.log(`  welded at 10 µm        ` + (fault
      ? `FAILED: the 2x1x2 it was found on ${whole.join('/')} edges used other than twice (offsets 0/2.5/5/7.5 µm); ` +
        `${welded.length} of ${printed} notes weld one, among them ${welded.slice(0, 3).join('; ')}; ` +
        `${near.length} have two shells' corners under 20 µm apart, among them ${near.slice(0, 3).join('; ')}`
      : `${printed} of ${tried} notes print, each clean at 0, 2.5, 5 and 7.5 µm, and the 2x1x2 it was found on ` +
        `whole; no two shells' corners nearer than ${(nearest * 1000).toFixed(1)} µm`));
    if (fault || printed < tried / 2) bad++;
  }

  /* ...and notes nobody picked, the same ones every run (a fixed seed): any of the
     font's characters, up to 28 of them, on shelves 6 to 26 mm deep, walls 0.4 to 2 mm
     and bins of every width. Now and then no move a stroke's end may make clears the
     corners laid before it, and noteShells then keeps the one with the most room, which
     nothing holds to NOTE_APART. Kept where it started instead, it left 4 of these with
     two shells' corners under 15 µm apart, two of them 3.5 µm. They are held to 15 µm,
     a figure of this audit's own, as noteShells holds that fallback to none: more than
     the 10 µm that keeps a 10 µm grid from joining two at any offset, and than the
     14.2 µm a 10 µm cell spans turned any way. */
  {
    const HELD = 0.015, DRAWN = 6000;
    let seed = 62;
    const rnd = () => {                        // mulberry32
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const near = [];
    let printed = 0, short = 0, nearest = Infinity;
    for (let i = 0; i < DRAWN; i++) {
      let note = '';
      for (let k = 1 + Math.floor(rnd() * 28); k > 0; k--) note += rnd() < 0.12 ? ' ' : pick(ALL_GLYPHS);
      const cfg = { u: pick([1, 1.5, 2, 3, 4, 5]), v: pick([0.5, 1, 1.5, 2]), hUnits: pick([2, 3, 4, 6]),
                    wall: pick([0.4, 0.8, 1.2, 2]), label: Math.round((6 + rnd() * 20) * 10) / 10, labelMode: 1, note };
      const s = shelfNote(cfg);
      if (!s.fit) continue;
      printed++;
      const rings = [];
      NOTE_TEXT.noteShells(Object.assign({}, G, { extrudePoly: (pts) => { rings.push(pts); return []; } }),
                           s.fit.segs, 0, 1);
      const close = nearestApart(rings);
      nearest = Math.min(nearest, close);
      if (close < 0.02) short++;
      if (close < HELD) near.push(`${(close * 1000).toFixed(2)} µm, ${JSON.stringify(cfg)}`);
    }
    console.log(`  ${'random notes'.padEnd(22)} ` + (near.length || printed < DRAWN / 2
      ? `FAILED: ${near.length} of ${printed} have two shells' corners under 15 µm apart, among them ${near.slice(0, 3).join('; ')}`
      : `${printed} of ${DRAWN} print (seed 62), no two shells' corners nearer than ${(nearest * 1000).toFixed(1)} µm; ` +
        `${short} with no move that keeps them 20 µm apart`));
    if (near.length || printed < DRAWN / 2) bad++;
  }

  /* The font's data goes into the page inside a script tag, where a less-than sign and a
     slash together could end the script. None of it may hold one, and the file may not
     either. And the four notes above have to be every glyph the font draws, or "every
     glyph" is not. */
  const strings = HERSHEY.ascii.concat(Object.values(HERSHEY.more));
  const fontFile = fs.readFileSync(path.join(__dirname, '..', 'src', 'bins', 'font.js'), 'utf8');
  const dataOk = strings.every((t) => /^[ B-b]+$/.test(t)) && !fontFile.includes('</') &&
    HERSHEY.ascii.length === 95 && Object.keys(HERSHEY.more).length === 6;
  const drawn = ALL_GLYPHS.filter((ch) => NOTE_TEXT.noteGlyph(ch));
  const covered = drawn.length === ALL_GLYPHS.length &&
    Object.keys(HERSHEY.more).every((ch) => ALL_GLYPHS.includes(ch));
  console.log(`  the font's data        ${dataOk ? 'spaces and B to b only, no </ anywhere in font.js' : 'UNSAFE IN A SCRIPT TAG, or not 95 + 6 glyphs'}` +
              `${covered ? '' : '; NOT EVERY GLYPH IS IN THE NOTES ABOVE'}`);
  if (!dataOk || !covered) bad++;

  /* Opt-in, and only when there are letters to print: every other bin is built to the
     byte as it was, whatever its note says. Each row is a bin that has to come out the
     same as the bin beside it without labelMode or note, and the reason shelfNote gives
     the page for printing nothing. */
  const crypto = require('crypto');
  const digest = (cfg) => crypto.createHash('sha256')
    .update(Buffer.from(G.stlBinary(buildBin(G, cfg).polys, 'b'))).digest('hex');
  const one = { u: 1, v: 1, hUnits: 3, label: 12 };
  const SAME = [
    ['not asked for', one, { labelMode: 0, note: 'M3 screws' }, 'off'],
    ['an empty note', one, { labelMode: 1, note: '' }, 'empty'],
    ['spaces only', one, { labelMode: 1, note: '   ' }, 'empty'],
    ['nothing in it prints', one, { labelMode: 1, note: '\u{1F642}é' }, 'empty'],
    ['a 1-unit bin, too shallow', Object.assign({}, one, { hUnits: 1 }), { labelMode: 1, note: 'M3' }, 'shallow'],
    ['no shelf asked for', Object.assign({}, one, { label: 0 }), { labelMode: 1, note: 'M3' }, 'noshelf'],
    ['back wall lowered', Object.assign({}, one, { edges: { b: 0.5 } }), { labelMode: 1, note: 'M3' }, 'back'],
    ['solid', Object.assign({}, one, { solid: true }), { labelMode: 1, note: 'M3' }, 'solid'],
    ['carved', { u: 3, v: 3, hUnits: 3, label: 12, cells: cellsExcept(3, 3, [[2, 2]]) },
     { labelMode: 1, note: 'M3' }, 'carved'],
    // 4.9 mm between centre lines: no space between them takes even "..." at 3 mm
    ['dividers too close for any of it', Object.assign({}, one, { divX: 7 }),
     { labelMode: 1, note: 'M3 screws' }, 'dividers'],
    ['removable ones too close', Object.assign({}, one, { divX: 4, divRemovable: true }),
     { labelMode: 1, note: 'M3 screws' }, 'dividers'],
    // a half cell with 8 mm walls is 4 mm across inside: its letters were 0.5 mm tall
    ['walls too thick for any of it', Object.assign({}, one, { u: 0.5, wall: 8 }),
     { labelMode: 1, note: 'M3 screws' }, 'narrow'],
    // ...and with 7 mm walls only "M / ..." went in, which is not a note
    ['walls leaving room for one letter', Object.assign({}, one, { u: 0.5, wall: 7 }),
     { labelMode: 1, note: 'M3 screws' }, 'narrow'],
    ['dividers leaving room for one letter', Object.assign({}, one, { divX: 4 }),
     { labelMode: 1, note: 'M3 screws' }, 'dividers'],
    /* Dividers along the bin cross the shelf and cut its depth short. Letters sized to
       what was left came out 1.05 mm tall here, -0.25 mm (mirrored, outside the lip's
       opening) with removable ones, and 0.46 mm on the 1x1. */
    ['dividers along cutting the shelf short', { u: 1, v: 0.5, hUnits: 6, label: 12, divY: 3 },
     { labelMode: 1, note: 'M3 screws' }, 'dividers along'],
    /* Removable plates along stay in front of the shelf, which they could not drop in
       under (railedLimit), so they cut it short only where the rails of the last one, and
       the clearance the letters keep off them, reach over a shelf as shallow as letters
       take. The two that cut it short before, 3 along on a 1 x 0.5 and 6 on a 1 x 1, both
       six units tall with a 12 mm shelf, are built with one in front of it and print
       their notes (with the cases above). */
    ['removable ones along, past nothing', { u: 1, v: 1, hUnits: 3, label: 6, divY: 4, divRemovable: true },
     { labelMode: 1, note: 'M3 screws' }, 'dividers along'],
    ['six removable ones along', { u: 1, v: 1, hUnits: 2, label: 6, divY: 6, divRemovable: true },
     { labelMode: 1, note: 'M3 screws' }, 'dividers along'],
    /* ...and only those along, where they are what is in the way: here the space between
       the ones across takes no note at the shelf's whole depth either, and the hint sent
       people to the ones along. With walls 7 mm thick it is the walls. */
    ['ones across in the way, ones along as well',
     { u: 1, v: 0.5, hUnits: 3, label: 8, divX: 1, divY: 1, divRemovable: true },
     { labelMode: 1, note: 'M3 screws' }, 'dividers'],
    ['walls in the way, dividers along as well', { u: 0.5, v: 1, hUnits: 3, label: 12, wall: 7, divY: 3 },
     { labelMode: 1, note: 'M3 screws' }, 'narrow'],
  ];
  const moved = SAME.map(([name, cfg, extra, why]) => {
    const withIt = Object.assign({}, cfg, extra), say = shelfNote(withIt);
    const got = say.why + (say.along ? ' along' : '');
    if (digest(cfg) !== digest(withIt)) return `${name}: BUILT DIFFERENTLY`;
    return got === why ? '' : `${name}: shelfNote says ${got}, not ${why}`;
  }).filter(Boolean);
  console.log(`  bins with nothing to print ` + (moved.length ? 'FAILED: ' + moved.join('; ')
    : `${SAME.length} kinds, each the same STL to the byte, and the page told why`));
  if (moved.length) bad++;

  /* What the dividers leave has to be a note, over the bins people make most: letters at
     least 3 mm tall wherever dividers along the bin cut the shelf short (only a shelf
     shallow by itself prints smaller, and then no smaller than it alone would), and no
     cut that keeps fewer than three characters or a line of nothing but "...". Squeezed
     by dividers along, 78 of the first 252 printed under 3 mm and passed as readable, 15
     at nothing or under it; across, 44 of 448 printed "M / ..." or the like. */
  const S = NOTE_TEXT.NOTE_SPEC, squeezed = [];
  let tried = 0, printed = 0;
  const kept = (lines) => lines.join(' ').replace(/\.\.\.$/, '').replace(/\s/g, '').length;
  for (const [u, v] of [[1, 1], [2, 1], [1, 2], [2, 2], [3, 1], [1, 0.5], [2, 0.5], [0.5, 1]])
    for (const label of [8, 12, 15]) for (const divRemovable of [false, true])
      for (const note of ['M3 screws', 'M2', 'Drill bits 1-6 mm']) {
        const base = { u, v, hUnits: 6, label, labelMode: 1, note, divRemovable };
        const alone = shelfNote(base);
        for (const [k, n] of [['divY', 1], ['divY', 2], ['divY', 3], ['divY', 4], ['divY', 5], ['divY', 6],
                              ['divX', 1], ['divX', 2], ['divX', 3], ['divX', 4], ['divX', 5], ['divX', 6]]) {
          const s = shelfNote(Object.assign({}, base, { [k]: n })), at = `${u}x${v} label ${label} ${k} ${n}` +
            `${divRemovable ? ' removable' : ''} "${note}"`;
          tried++;
          // nothing printed: the dividers along are named exactly when the note fits without them
          if (!s.fit && k === 'divY' && !!s.along !== !!alone.fit)
            squeezed.push(`${at}: says ${s.why}${s.along ? ' along' : ''}, and without them it ${alone.fit ? 'prints' : 'says ' + alone.why}`);
          if (!s.fit) continue;
          printed++;
          if (!(s.fit.cap > 0)) squeezed.push(`${at}: ${s.fit.cap.toFixed(2)} mm`);
          else if (s.fit.cap < S.capMin - 1e-9 && !(alone.fit && s.fit.cap >= alone.fit.cap - 1e-9))
            squeezed.push(`${at}: ${s.fit.cap.toFixed(2)} mm, under what the shelf alone gives`);
          // nor a word broken over two lines and then cut ("As / s...")
          const broken = s.fit.lines.length > 1 && !/\s/.test(note.slice(0, s.fit.lines[0].length + 1));
          if (s.fit.cut && (kept(s.fit.lines) < Math.min(3, note.replace(/\s/g, '').length) ||
                            s.fit.lines.includes('...') || broken))
            squeezed.push(`${at}: prints "${s.fit.lines.join(' / ')}"`);
        }
      }
  console.log(`  between dividers         ` + (squeezed.length ? `${squeezed.length} FAILED: ` +
    squeezed.slice(0, 6).join('; ') : `${printed} of ${tried} everyday bins print their note, each one readable`));
  if (squeezed.length) bad++;
}

/* What a bin weighs (binVolume), which the page weighs, prices and times every bin by.
 *
 * It is worked out from the numbers buildBin builds from, so it has to come to the
 * plastic buildBin's mesh encloses (enclosedVolume: the shells' union, each overlap
 * once). It did not. The page summed its own idea of a bin: no scoop and no label shelf
 * on any bin, fixed dividers on a carved shape that buildBin builds without them, a
 * carved shape's slab and walls over its whole bounding box, the stacking lip in
 * proportion to the bin's area rather than its perimeter, and the holes in the feet
 * left in. Against what the mesh encloses, a 2x2x3 with an 8 mm scoop and a 12 mm shelf
 * came to 0.890 of it, a 2.5x0.5x3 with them 0.746, a 0.5x0.5x3 plain 0.927 (its lip
 * weighed as 297 mm³ where it is 555), and an L of three cells with fixed dividers
 * 1.246. Over 3157 bins, whole, half and carved, walls 0.4 to 10 mm, with and without
 * all of those, holes across the floor and edges lowered and open among them, it ranged
 * from 0.483 to 1.555; it ranges from 0.995 to 1.005 now, the carved ones 1.000, and 800
 * more drawn as the 40 below are from 0.998 to 1.001. */
console.log('\nwhat a bin weighs is the plastic it is built of');
{
  const { enclosedVolume } = require('./enclosed-volume.js');
  /* A carved shape is weighed to its corners now, inside and out, so it is held closer:
     its walls are the most of it, and a few tenths of a percent off there is all of
     the shape's corners counted wrong (a plus with 6.5 mm walls was 1.010). */
  const TOL = 0.015, CARVED_TOL = 0.003, tolOf = (c) => (c.cells ? CARVED_TOL : TOL);
  const LIP_TOL = 0.001;   // the carved rows a unit tall, which weigh the lip's corners (below)
  const L3 = [[0, 0], [1, 0], [0, 1]], U5 = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1]];
  const PLUS = [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]];
  const NOTE = { labelMode: 1, note: 'M3 screws' };
  const SLOTS4 = { f: true, b: true, l: true, r: true };
  const CASES = [
    ['2x2x3, 8 mm scoop, 12 mm shelf', { u: 2, v: 2, hUnits: 3, scoop: 8, label: 12 }],
    ['3x2x6, scoop, shelf, fixed dividers', { u: 3, v: 2, hUnits: 6, scoop: 8, label: 12, divX: 2, divY: 1 }],
    ['carved L, asking for fixed dividers', { u: 2, v: 2, hUnits: 3, cells: L3, divX: 2, divY: 1 }],
    ['carved U, asking for removable ones', { u: 3, v: 2, hUnits: 3, cells: U5, divX: 2, divY: 1, divRemovable: true }],
    ['0.5x0.5x3', { u: 0.5, v: 0.5, hUnits: 3 }],
    ['2.5x0.5x3, scoop and shelf', { u: 2.5, v: 0.5, hUnits: 3, scoop: 8, label: 12 }],
    ['1.5x1x3, note raised on its shelf', { u: 1.5, v: 1, hUnits: 3, label: 12, ...NOTE }],
    ['1x1x3, magnets and screws', { u: 1, v: 1, hUnits: 3, magnets: true, screws: true }],
    ['3x2x3, front at half, scoop, shelf', { u: 3, v: 2, hUnits: 3, scoop: 8, label: 12, edges: { f: 0.5, b: 1, l: 1, r: 1 } }],
    ['2x1x6, removable 3 across, 2 along', { u: 2, v: 1, hUnits: 6, divX: 3, divY: 2, divRemovable: true, scoop: 8, label: 12, ...NOTE }],
    ['1x1x3, 0.4 mm walls, 5 x 3 removable', { u: 1, v: 1, hUnits: 3, wall: 0.4, divX: 5, divY: 3, divRemovable: true }],
    ['3x2x6, 5 mm walls', { u: 3, v: 2, hUnits: 6, wall: 5 }],
    ['2x2x3 solid, asking for dividers', { u: 2, v: 2, hUnits: 3, solid: true, divX: 2, divY: 1 }],
    ['1x1x1, its floor filling it, asking too', { u: 1, v: 1, hUnits: 1, floorT: 3, divX: 2, divRemovable: true }],
    ['1x1x3, AAA holes under a 12 mm shelf', { u: 1, v: 1, hUnits: 3, insert: 2, label: 12 }],
    ['2x2x6, 18650 holes, scoop, dividers', { u: 2, v: 2, hUnits: 6, insert: 3, scoop: 8, divX: 2, divY: 1 }],
    ['carved L, walls lowered, asking too', { u: 2, v: 2, hUnits: 6, cells: L3, divX: 2, divY: 1,
                                              edges: { f: 0.25, b: 0.25, l: 0.25, r: 0.25 } }],
    /* Walls past 3.35 mm, lowered: the cavity's corner stops shrinking at 0.4 mm there,
       so each straight wall is a trapezoid, longer outside than in. Weighed as long
       inside as out, the first was 0.896 of its plastic. */
    ['1x1x12, 10 mm walls, open front and back', { u: 1, v: 1, hUnits: 12, wall: 10, edges: { f: 0, b: 0, l: 1, r: 1 } }],
    ['1x1x6, 6.5 mm walls, open front', { u: 1, v: 1, hUnits: 6, wall: 6.5, edges: { f: 0, b: 1, l: 1, r: 1 } }],
    ['2x1x6, 5 mm walls, open front and back', { u: 2, v: 1, hUnits: 6, wall: 5, edges: { f: 0, b: 0, l: 1, r: 1 } }],
    ['3x2x3, 7.5 mm walls, front half, scoop', { u: 3, v: 2, hUnits: 3, wall: 7.5, scoop: 8, edges: { f: 0.5, b: 1, l: 1, r: 1 } }],
    /* Rails in the lip's chamfer: the most of them, on the thinnest wall, where the
       chamfer is deepest. Counted in the lip and in the rails, this was 1.015. */
    ['1x1x2, 0.4 mm walls, 9 x 9 removable', { u: 1, v: 1, hUnits: 2, wall: 0.4, divX: 9, divY: 9, divRemovable: true,
                                               divT: 0.8, divClr: 0 }],
    /* Rails where the walls are open: they stand in the air past the cavity, to the
       wall's outside, where nothing else is. Left out, this was 0.980. */
    ['1x1x12, walls open, 10 x 10 removable', { u: 1, v: 1, hUnits: 12, divX: 10, divY: 10, divRemovable: true,
                                                edges: { f: 0, b: 0, l: 0, r: 0 } }],
    /* A removable bin's plates go in past its lip and its label shelf, through a notch in
       each at every slot, and with plates across, its scoop is held low enough that their
       front ends still stand in their rails (plateLayout): plates both ways, the lip
       notched front, back and sides, the shelf cut, and on the two 2-unit bins the scoop
       6.6 mm, where with no plates across it would be 7.25. With the lip and the shelf
       weighed whole, these were 1.032, 1.012 and 1.009. */
    ['1x1x6, 6 x 6 removable, scoop and shelf', { u: 1, v: 1, hUnits: 6, divX: 6, divY: 6, divRemovable: true,
                                                  divT: 0.8, divClr: 0.1, scoop: 8, label: 12 }],
    ['1x1x2, 2 x 2 removable, scoop held low', { u: 1, v: 1, hUnits: 2, divX: 2, divY: 2, divRemovable: true, scoop: 12 }],
    ['2x2x2, 3 x 1 removable, scoop low, shelf', { u: 2, v: 2, hUnits: 2, divX: 3, divY: 1, divRemovable: true,
                                                   scoop: 12, label: 8 }],
    /* A carved shape's reflex corners, where its walls turn round a notch: carvedBody
       builds each from pieces that overlap, rounded on the cavity's side, and the
       thicker the walls the more that differs from two walls running square into each
       other. Counted as those, these were 1.017 and 1.010. */
    ['carved plus, 10 mm walls, 15 units', { u: 3, v: 3, hUnits: 15, wall: 10, cells: PLUS }],
    ['carved plus, 6.5 mm walls, 15 units', { u: 3, v: 3, hUnits: 15, wall: 6.5, cells: PLUS }],
    /* ...and up the lip and its chamfer, where they are as thick as the lip is there, not
       as the wall: on a bin 15 units tall the lip is too little of it to show a corner
       counted wrong, so these are a unit tall. With every corner taken at the wall's
       thickness the whole way up, these were 0.9935 and 0.9929, and with only the lip's
       upright part so (its 1.9 mm stretch), 0.9970 and 0.9967, the second having no floor
       over its feet. Against 0.3% that let the first through and caught the second by
       0.03 points, and no other shape tried showed it more (a staircase, a T, a Z, a plus
       of nine cells), nor holes in the plus's feet much (0.9966). So these are held to
       LIP_TOL: they are 0.9999 as built, and the upright slip is 0.2 points past it. */
    ['carved plus, 10 mm walls, 1 unit', { u: 3, v: 3, hUnits: 1, wall: 10, cells: PLUS }, LIP_TOL],
    ['carved plus, 10 mm, 1 unit, floor 0',{ u: 3, v: 3, hUnits: 1, wall: 10, floorT: 0, cells: PLUS }, LIP_TOL],
    /* Finger slots (fingerSlots): no lip, and so no notches in one, the dips out of the
       walls, a back slot's shelf left off with its notches and its raised note, and with
       holes asked for those laid out for the shelf it takes away (the 1x1x4's spread into
       its room, the 1x0.5x3's kept clear, which leaves room for none), a front one's scoop
       held under it, on walls of 5, 6.5 and 10 mm, lowered walls, a half-size bin, and
       removable plates (#57: the scoop under both caps, the slots off the rails). Weighed
       as the bin without them, the trial merge of this with them came to 1.093 to 1.336. */
    ['1x1x3, a front slot', { u: 1, v: 1, hUnits: 3, fingerSlots: { f: true } }],
    ['1x1x3, front slot over an 8 mm scoop', { u: 1, v: 1, hUnits: 3, scoop: 8, fingerSlots: { f: true } }],
    ['2x1x3, back slot, 12 mm shelf and note', { u: 2, v: 1, hUnits: 3, label: 12, ...NOTE, fingerSlots: { b: true } }],
    ['1x1x4, back slot over AA holes, shelf', { u: 1, v: 1, hUnits: 4, insert: 1, label: 12, fingerSlots: { b: true } }],
    ['1x0.5x3, back slot, AAA kept clear', { u: 1, v: 0.5, hUnits: 3, insert: 2, label: 8, fingerSlots: { b: true } }],
    ['3x2x4, side slots, scoop and shelf', { u: 3, v: 2, hUnits: 4, scoop: 15, label: 12, fingerSlots: { l: true, r: true } }],
    ['3x2x4, a slot in all four walls', { u: 3, v: 2, hUnits: 4, fingerSlots: SLOTS4 }],
    ['2x1x6, 5 mm walls, front and back slots', { u: 2, v: 1, hUnits: 6, wall: 5, fingerSlots: { f: true, b: true } }],
    ['2x2x6, 10 mm walls, all four slots', { u: 2, v: 2, hUnits: 6, wall: 10, fingerSlots: SLOTS4 }],
    ['3x2x4, front at half, front and left', { u: 3, v: 2, hUnits: 4, scoop: 8, edges: { f: 0.5, b: 1, l: 1, r: 1 },
                                               fingerSlots: { f: true, l: true } }],
    ['2x2x6, walls at 0.66, all four, divided', { u: 2, v: 2, hUnits: 6, divX: 1, divY: 1,
                                                 edges: { f: 0.66, b: 0.66, l: 0.66, r: 0.66 }, fingerSlots: SLOTS4 }],
    ['2x1x6, 6.5 mm walls, back at half', { u: 2, v: 1, hUnits: 6, wall: 6.5, label: 12, edges: { f: 1, b: 0.5, l: 1, r: 1 },
                                            fingerSlots: { f: true, b: true } }],
    ['1.5x1x3, half size, front and back', { u: 1.5, v: 1, hUnits: 3, scoop: 8, label: 12, fingerSlots: { f: true, b: true } }],
    ['2x1x2, 2 removable, front slot, scoop', { u: 2, v: 1, hUnits: 2, divX: 2, divRemovable: true, scoop: 10,
                                                fingerSlots: { f: true } }],
    ['3x2x4, 2 x 1 removable, slots f, l, r', { u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, divRemovable: true, scoop: 20,
                                                fingerSlots: { f: true, l: true, r: true } }],
    ['3x2x4, 2 x 6 removable, back slot, L12', { u: 3, v: 2, hUnits: 4, divX: 2, divY: 6, divRemovable: true, scoop: 8,
                                                 label: 12, fingerSlots: { b: true } }],
    /* No stacking lip (lip false): the walls stop at their height, and a removable bin's
       plates go in past no lip and need no notch in it. Weighed with a lip they have not
       got, these would come to 1.02 to 1.1. */
    ['2x2x3, no lip, scoop and shelf', { u: 2, v: 2, hUnits: 3, scoop: 8, label: 12, lip: false }],
    ['carved U, no lip, fixed dividers', { u: 3, v: 2, hUnits: 3, cells: U5, divX: 2, divY: 1, lip: false }],
    ['1.5x1x3, no lip, note on its shelf', { u: 1.5, v: 1, hUnits: 3, label: 12, ...NOTE, lip: false }],
    ['1x1x3, no lip, magnets and screws', { u: 1, v: 1, hUnits: 3, magnets: true, screws: true, lip: false }],
    ['2x1x6, no lip, removable 3 x 2, scoop', { u: 2, v: 1, hUnits: 6, divX: 3, divY: 2, divRemovable: true, scoop: 8,
                                                label: 12, ...NOTE, lip: false }],
    ['1x1x2, no lip, 0.4 mm walls, 9 x 9 removable', { u: 1, v: 1, hUnits: 2, wall: 0.4, divX: 9, divY: 9,
                                                       divRemovable: true, divT: 0.8, divClr: 0, lip: false }],
    ['1x1x4, no lip, AA holes under a shelf', { u: 1, v: 1, hUnits: 4, insert: 1, label: 12, lip: false }],
    ['2x2x6, no lip, 10 mm walls', { u: 2, v: 2, hUnits: 6, wall: 10, lip: false }],
    ['1x1x3, no lip, a front slot', { u: 1, v: 1, hUnits: 3, fingerSlots: { f: true }, lip: false }],
  ];
  const off = [], meshes = new Map();
  for (const [name, cfg, tol = tolOf(cfg)] of CASES) {
    const est = binVolume(cfg, 0.15).raw, mesh = enclosedVolume(buildBin(G, cfg).polys);
    const ratio = est / mesh, out = Math.abs(ratio - 1) > tol;
    meshes.set(name, mesh);
    console.log(`  ${name.padEnd(40)} ${(est / 1000).toFixed(2).padStart(6)} of ${(mesh / 1000).toFixed(2).padStart(6)} cm³` +
                `  ${ratio.toFixed(3)}${out ? '  OFF' : ''}`);
    if (out) off.push(name);
  }
  /* And what the slots take off the weight is what they take off the plastic: each slotted
     row against the same bin with none (its twin), the weight's drop within 1% of the
     mesh's, or 5 mm³ (what enclosedVolume measures to here). The 2x1x3's twin has its note
     raised, whose letters the weight leaves out (binVolume), 61 mm³ of them; the rest
     agree to 15 mm³. And no row passes by being too coarse to tell: each would be OFF, by
     its ratio or by its drop, with the slots' own term left out or taken twice, which is
     the dips (fingerSlots' area times the wall) and the lip the twin has. Every row is
     built with the slots it asks for. */
  const slotOff = [], blind = [], unbuilt = [];
  for (const [name, cfg] of CASES.filter(([, c]) => c.fingerSlots)) {
    const p = fingerSlotPlan(cfg), twin = Object.assign({}, cfg, { fingerSlots: {} });
    const asked = Object.keys(cfg.fingerSlots).filter((k) => cfg.fingerSlots[k]).sort().join('');
    if (p.built.split('').sort().join('') !== asked) unbuilt.push(`${name} (${p.built || 'none'} of ${asked})`);
    const est = binVolume(cfg, 0.15).raw, mesh = meshes.get(name);
    const estT = binVolume(twin, 0.15), meshT = enclosedVolume(buildBin(G, twin).polys), dM = meshT - mesh;
    const term = p.area * (cfg.wall || BIN_DEFAULTS.wall) + estT.parts.lip;
    const holds = (e) => Math.abs(e / mesh - 1) <= TOL && Math.abs((estT.raw - e) - dM) <= Math.max(0.01 * Math.abs(dM), 5);
    console.log(`  ${name.padEnd(40)} takes ${((estT.raw - est) / 1000).toFixed(3)} of ${(dM / 1000).toFixed(3)} cm³ off; ` +
                `left out ${((est + term) / mesh).toFixed(3)}, twice ${((est - term) / mesh).toFixed(3)}` +
                `${holds(est) ? '' : '  OFF'}${holds(est + term) || holds(est - term) ? '  BLIND' : ''}`);
    if (!holds(est)) slotOff.push(name);
    if (holds(est + term) || holds(est - term)) blind.push(name);
  }
  console.log(`  finger slots: ` + (slotOff.length || blind.length || unbuilt.length
    ? [slotOff.length ? `OFF: ${slotOff.join('; ')}` : '', blind.length ? `BLIND to the term: ${blind.join('; ')}` : '',
       unbuilt.length ? `NOT BUILT: ${unbuilt.join('; ')}` : ''].filter(Boolean).join('; ')
    : 'each takes off what its mesh loses, and each would show the term left out or taken twice'));
  if (slotOff.length) bad++;
  if (blind.length) bad++;
  if (unbuilt.length) bad++;
  /* And bins drawn at random, the same ones every run (a fixed seed): whole, half and
     carved, walls 0.4 to 10 mm, edges lowered and open, a scoop, a label shelf with and
     without its note raised, fixed and removable dividers at any plate and clearance,
     holes in the feet and across the floor, thick floors, no lip. The dividers are held
     to what fits, as a link holds them (unpackBin): more than that are thicker together
     than the cavity is deep, which neither the fields nor a link can ask for. Each new
     term in binVolume, or each change to how buildBin builds a part, meets a few dozen
     bins here that nobody picked for it. Among the shapes is a plus, with a reflex
     corner on each side, and half of them have walls past 3.35 mm, where a corner
     counted wrong shows. */
  const seeded = (seed) => () => {               // mulberry32
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const SEED = 56, DRAWN = 40, rnd = seeded(SEED);
  const pick = (list) => list[Math.floor(rnd() * list.length)], chance = (p) => rnd() < p;
  const SHAPES = [{ u: 0.5, v: 0.5 }, { u: 1, v: 0.5 }, { u: 1, v: 1 }, { u: 1.5, v: 1 }, { u: 2, v: 1 },
                  { u: 1, v: 1.5 }, { u: 2, v: 2, cells: L3 }, { u: 3, v: 3, cells: PLUS }];
  const drawn = [];
  let lo = Infinity, hi = 0;
  for (let i = 0; i < DRAWN; i++) {
    const c = { ...pick(SHAPES), hUnits: 1 + Math.floor(rnd() * 6) };
    c.wall = Math.round((chance(0.5) ? 0.4 + rnd() * 2.95 : 3.35 + rnd() * 6.65) * 10) / 10;
    if (chance(0.4)) c.edges = { f: pick([0, 0.25, 0.5, 0.66, 1]), b: pick([0, 0.5, 0.66, 1, 1]),
                                 l: pick([0.25, 0.5, 1, 1]), r: pick([0, 0.66, 1, 1]) };
    if (chance(0.4)) c.scoop = pick([4, 8, 12, 15]);
    if (chance(0.4)) { c.label = pick([6, 12, 20]); if (chance(0.5)) Object.assign(c, NOTE); }
    if (chance(0.5)) {
      const held = unpackBin(`0-0-${c.u}-${c.v}-${c.hUnits}-${c.wall}-1.2-${Math.floor(rnd() * 5)}-${Math.floor(rnd() * 4)}`);
      Object.assign(c, { divX: held.divX, divY: held.divY });
      if (chance(0.5)) Object.assign(c, { divRemovable: true, divT: pick([0.8, 1.2, 1.6, 2.4]), divClr: pick([0, 0.15, 0.25, 0.5]) });
    }
    if (chance(0.2)) Object.assign(c, { magnets: true, screws: chance(0.5) });
    if (chance(0.2)) c.insert = 1 + Math.floor(rnd() * 4);
    if (chance(0.1)) c.floorT = pick([2, 3, 6]);
    if (chance(0.1)) c.lip = false;
    const ratio = binVolume(c, 0.15).raw / enclosedVolume(buildBin(G, Object.assign({}, c)).polys);
    lo = Math.min(lo, ratio); hi = Math.max(hi, ratio);
    if (Math.abs(ratio - 1) > tolOf(c)) drawn.push(`${ratio.toFixed(3)} ${JSON.stringify(c)}`);
  }
  console.log(`  ${DRAWN} drawn at random (seed ${SEED}), from ${lo.toFixed(3)} to ${hi.toFixed(3)}` +
              (drawn.length ? `: ${drawn.length} OFF: ${drawn.join('; ')}` : ''));
  if (drawn.length) bad++;
  /* And what buildBin leaves off is not weighed, nor counted anywhere: a carved shape, or a
     bin built as one block, solid or with a floor that fills it (builtSolid), asking for
     dividers is built with none (dividersBuilt), which the page's rows, names, README and
     Checks go by. Nor does it stand any taller for them: the height it is quoted at, and
     checked against the bed and the stack by, is the one it has without them, which for
     all three is its full height, its walls standing to it whatever the edges say. */
  const oneBlock = (c) => c.solid || SPEC.footH + (c.floorT || 0) >= c.hUnits * SPEC.unitH - 0.2;
  const shaped = CASES.filter(([, c]) => c.cells || oneBlock(c));
  const none = shaped
    .filter(([, c]) => dividersBuilt(c).divX || dividersBuilt(c).divY || binVolume(c).parts.dividers);
  const taller = shaped.filter(([, c]) => {
    const asked = binHeights(c), plain = binHeights(Object.assign({}, c, { divX: 0, divY: 0 }));
    return asked.top !== plain.top || asked.inside !== plain.inside || asked.top !== c.hUnits * SPEC.unitH;
  });
  console.log(`  within ${TOL * 100}% of what the mesh encloses, a carved shape ${CARVED_TOL * 100}%, up its lip ${LIP_TOL * 100}%: ` +
              (off.length ? `${off.length} OFF: ${off.join('; ')}` : `all ${CASES.length}`));
  console.log(`  carved and one-block bins built with no dividers: ` +
              (none.length ? 'COUNTED: ' + none.map(([n]) => n).join('; ') : 'none counted'));
  console.log(`  and standing as tall as without them: ` +
              (taller.length ? 'TALLER: ' + taller.map(([n]) => n).join('; ') : `all ${shaped.length}, at their full height`));
  if (off.length) bad++;
  if (none.length) bad++;
  if (taller.length) bad++;
}

/* Holes across the floor (insert, holeLayout in bin.js).
 *
 * Built, not merely closed: a block with no holes in it, or no block, is just as
 * watertight. So every case above with holes is probed from above. Straight down through
 * the centre of every hole the first thing met is the bin's floor; through the block
 * beside a hole it is the block's top, the floor plus the depth. Around the first hole,
 * just inside its nominal width is the floor on every side, so no hole is tighter than it
 * says, and just outside the corners of its facets is the block, so none is looser than
 * its polygon. The hole's width and the item's length are written here from the spec,
 * not read from INSERTS.
 *
 * The layout is checked against the rules it was made by, measured from the spec's
 * outline: webs of 1.2 mm at least, every hole inside the lip's opening with a quarter of
 * a millimetre to spare (2.70 from the outside), or 0.8 from the wall without a lip, and
 * in front of a label shelf by 0.8. With a shelf the block runs on under it to the back
 * wall and stops below it: under the middle of the shelf there is block, and the highest
 * thing is still the shelf. */
console.log('\nholes across the floor');
/* Edges not used exactly twice once every vertex within `tol` of another is one vertex,
   as a slicer welds them: a grid of cells `tol` across, each vertex joined to any within
   tol of it in its own cell or the 26 around it. */
function weldOpen(polys, tol) {
  const verts = [], ids = new Map(), cell = new Map();
  const tris = G.polysToTriangles(polys).map((t) => t.map((v) => {
    const k = v.join(',');
    if (!ids.has(k)) { ids.set(k, verts.length); verts.push(v); }
    return ids.get(k);
  }));
  const up = verts.map((_, i) => i);
  const find = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  const at = (v) => v.map((x) => Math.floor(x / tol));
  verts.forEach((v, i) => {
    const k = at(v).join(',');
    if (!cell.has(k)) cell.set(k, []);
    cell.get(k).push(i);
  });
  verts.forEach((v, i) => {
    const [cx, cy, cz] = at(v);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++)
      for (const j of cell.get(`${cx + dx},${cy + dy},${cz + dz}`) || []) {
        if (j <= i) continue;
        const w = verts[j];
        if (Math.abs(v[0] - w[0]) <= tol && Math.abs(v[1] - w[1]) <= tol && Math.abs(v[2] - w[2]) <= tol) {
          const a = find(i), b = find(j);
          if (a !== b) up[a] = b;
        }
      }
  });
  const E = new Map();
  for (const t of tris) {
    const f = t.map(find);
    if (f[0] === f[1] || f[1] === f[2] || f[0] === f[2]) continue;
    for (let i = 0; i < 3; i++) {
      const a = f[i], b = f[(i + 1) % 3], k = a < b ? a + '|' + b : b + '|' + a;
      E.set(k, (E.get(k) || 0) + 1);
    }
  }
  let open = 0;
  for (const n of E.values()) if (n !== 2) open++;
  return open;
}
{
  const ITEM = { 1: { across: 15.0, len: 50.5 }, 2: { across: 11.0, len: 44.5 },
                 3: { across: 19.0, len: 65.5 }, 4: { across: 6.65, len: 25, hex: true } };
  const near = (z, want) => z !== undefined && Math.abs(z - want) < 1e-6;
  for (const cs of CASES.filter((c) => c.insert && c.holes)) {
    const t0 = Date.now();
    const r = buildBin(G, cs);
    const ms = Date.now() - t0;
    const h = insertPlan(cs), at = prober(r.polys), faults = [];
    const it = ITEM[cs.insert], across = it.across + (cs.holeClr || 0);
    const H = cs.hUnits * SPEC.unitH, wall = cs.wall === undefined ? BIN_DEFAULTS.wall : cs.wall;
    const floorT = cs.screws ? Math.max(BIN_DEFAULTS.floorT, HOLE.floor) : BIN_DEFAULTS.floorT;
    const floor = SPEC.footH + floorT + 0.05;                 // the slab runs a BLOAT past floorZ
    const depth = cs.depth !== undefined ? cs.depth : Math.max(5, it.len / 3);
    // the polygon's corners: a hex's across its flats over cos 30, a round one's over cos 5
    const corner = it.hex ? across / Math.sqrt(3) : across / 2 / Math.cos(Math.PI / 36);
    const bx = it.hex ? across : 2 * corner, by = 2 * corner;
    if (r.meta.holes !== cs.holes || !h.n || h.n !== cs.holes)
      faults.push(`${r.meta.holes} holes built, ${h.n} said, ${cs.holes} wanted`);
    else {
      if (!near(h.depth, depth)) faults.push(`${h.depth.toFixed(2)} deep, not ${depth.toFixed(2)}`);
      let floors = 0;
      for (const x of h.xs) for (const y of h.ys) if (near(at(x, y).pop(), floor)) floors++;
      if (floors !== h.n) faults.push(`${h.n - floors} hole centres not down to the floor at ${floor.toFixed(2)}`);
      const [x0, y0] = [h.xs[0], h.ys[0]];
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4 + 0.1, c = Math.cos(a), s = Math.sin(a);
        const inZ = at(x0 + (across / 2 - 0.02) * c, y0 + (across / 2 - 0.02) * s).pop();
        // the highest surface up to the block's top: by a wall the lip leans in over it
        const outZ = at(x0 + (corner + 0.02) * c, y0 + (corner + 0.02) * s)
          .filter((z) => z < floor + depth + 0.5).pop();
        if (!near(inZ, floor)) { faults.push(`inside the first hole at ${k * 45} degrees, ${inZ && inZ.toFixed(2)}`); break; }
        if (!near(outZ, floor + depth)) { faults.push(`beside the first hole at ${k * 45} degrees, ${outZ && outZ.toFixed(2)}, not the block's top at ${(floor + depth).toFixed(2)}`); break; }
      }
      // the layout's rules, from the spec's outline
      const hw = (cs.u - 1) * 21 + 20.75, hd = (cs.v - 1) * 21 + 20.75;
      const lip = !cs.edges, Wl = Math.max(0.4, wall);
      const side = lip ? Math.max(0.8, 2.70 + 0.25 - Wl) : 0.8;
      // a finger slot in the back wall takes the shelf away
      const shelved = cs.label && !(cs.slots && cs.slots.b), shelf = shelved ? shelfNote(cs) : null;
      const webs = [];
      for (let i = 1; i < h.xs.length; i++) webs.push(h.xs[i] - h.xs[i - 1] - bx);
      for (let j = 1; j < h.ys.length; j++) webs.push(h.ys[j] - h.ys[j - 1] - by);
      if (webs.length && Math.min(...webs) < 1.2 - 1e-9) faults.push(`a web of ${Math.min(...webs).toFixed(2)} mm`);
      const reachX = Math.max(...h.xs.map(Math.abs)) + bx / 2, front = -Math.min(...h.ys) + by / 2;
      const backY = Math.max(...h.ys) + by / 2;
      if (reachX > hw - Wl - side + 1e-9 || front > hd - Wl - side + 1e-9)
        faults.push(`a hole reaches ${(hw - reachX).toFixed(2)} / ${(hd - front).toFixed(2)} from the outside, past the ${(Wl + side).toFixed(2)} kept`);
      /* ...and the corners are rounded, the cavity's on an arc of 3.75 less the wall and
         the lip's opening on one of 1.05, so every corner of every hole is measured to
         those outlines as well: 0.8 from the cavity's, and with a lip 0.25 inside its
         opening. Without a lip, hex bits came 0.72 from a 0.4 mm wall's corner. */
      const rrIn = (x, y, a, b, r) => {
        const ax = Math.abs(x), ay = Math.abs(y);
        return ax > a - r && ay > b - r ? r - Math.hypot(ax - (a - r), ay - (b - r)) : Math.min(a - ax, b - ay);
      };
      const ring = it.hex ? [0, 1, 2, 3, 4, 5].map((k) => Math.PI / 2 + k * Math.PI / 3)
        : Array.from({ length: 36 }, (_, k) => 2 * Math.PI * k / 36);
      let toWall = Infinity, toLip = Infinity;
      for (const x of h.xs) for (const y of h.ys) for (const a of ring) {
        const px = x + corner * Math.cos(a), py = y + corner * Math.sin(a);
        toWall = Math.min(toWall, rrIn(px, py, hw - Wl, hd - Wl, Math.max(0.4, 3.75 - Wl)));
        toLip = Math.min(toLip, rrIn(px, py, hw - 2.70, hd - 2.70, 1.05));
      }
      if (toWall < 0.8 - 1e-9) faults.push(`a hole ${toWall.toFixed(3)} from the cavity's outline`);
      if (lip && toLip < 0.25 - 1e-9) faults.push(`a hole ${toLip.toFixed(3)} inside the lip's opening`);
      /* Welded at 10 microns, it closes as the bin without holes does: two tiles whose
         points are a micron apart are one vertex to a slicer, and that left edges open
         that checkManifold, which rounds to a micron, could miss. */
      const open = weldOpen(r.polys, 0.01), was = weldOpen(buildBin(G, Object.assign({}, cs, { insert: 0 })).polys, 0.01);
      if (open > was) faults.push(`${open} edges open welded at 10 microns, where the bin without holes has ${was}`);
      // the shelf as built: noteOnShelf's depth with a note, else as asked (12 fits all of these)
      const sd = shelf && shelf.depth ? shelf.depth : cs.label;
      // given way to a back slot, they keep clear of where it would be, as if it were there
      if ((shelved || cs.gave) && backY > hd - Wl - sd - 0.8 + 1e-9)
        faults.push(`a hole reaches under ${shelved ? 'the shelf' : 'where the shelf would be'}, to ${backY.toFixed(2)}`);
      if (shelved) {
        const top = shelf && shelf.fit ? H - 1.0 : H;
        const under = at(0, hd - Wl - sd / 2);
        if (!under.some((z) => near(z, floor + depth))) faults.push('no block under the shelf');
        if (!near(under[under.length - 1], top)) faults.push(`the block comes through the shelf: ${under[under.length - 1].toFixed(2)}`);
      } else if (backY > hd - Wl - side + 1e-9) faults.push(`a hole reaches ${(hd - backY).toFixed(2)} from the back`);
    }
    console.log(`  ${cs.name.padEnd(20)} ` + (faults.length ? 'WRONG: ' + faults.join('; ')
      : `${String(h.n).padStart(3)} holes ${across.toFixed(2)} across, ${h.depth.toFixed(2)} deep, ` +
        `${h.xs.length} x ${h.ys.length}` + (h.n > 200 ? `, built in ${ms} ms` : '')));
    if (faults.length) bad++;
  }

  /* No dividers and no scoop where there are holes: the holes take the floor. A bin asked
     for both is the same part as the bin with neither. */
  const stl = (cfg) => Buffer.from(G.stlBinary(buildBin(G, cfg).polys, 'b')).toString('base64');
  const holed = { u: 2, v: 2, hUnits: 3, insert: 4 };
  const extras = [{ divX: 2, divY: 1, scoop: 8 }, { divX: 1, divY: 1, divRemovable: true }];
  const kept = extras.filter((e) => stl(Object.assign({}, holed, e)) !== stl(holed)).map((e) => JSON.stringify(e));
  console.log(`  ${'dividers and scoop'.padEnd(20)} ` + (kept.length ? 'BUILT beside holes: ' + kept.join(', ')
    : `${extras.length} kinds left off, each the same STL as the bin without`));
  if (kept.length) bad++;
  /* ...and removable ones both ways on a bin with its lip, a scoop and a shelf, with and
     without a note raised on it, whose plates would notch the lip and the shelf, cut the
     scoop and halve where they cross: none of that, and no plates (binDividers). */
  const removable = { divX: 2, divY: 2, divRemovable: true, scoop: 8 };
  const shelved = [Object.assign({}, holed, { label: 12 }), Object.assign({}, holed, { label: 12, labelMode: 1, note: 'Bits' }),
                   Object.assign({}, holed, { insert: 2, hUnits: 4, label: 10 })];
  const notched = shelved.map((b) => {
    const asked = Object.assign({}, b, removable), out = [];
    if (stl(asked) !== stl(b)) out.push('built differently');
    const d = binDividers(asked), plates = dividerPlates(G, asked).length;
    if (d.divX || d.divY) out.push(`${d.divX} + ${d.divY} dividers`);
    if (plates) out.push(`${plates} plates`);
    if (!buildBin(G, asked).meta.holes) out.push('no holes');
    return out.length ? `${JSON.stringify(b)}: ${out.join(', ')}` : '';
  }).filter(Boolean);
  console.log(`  ${'removable dividers'.padEnd(20)} ` + (notched.length ? 'FAILED: ' + notched.join('; ')
    : `${shelved.length} bins with the lip, a scoop and a shelf, asking for 2 each way: no notches, no rails, no plates`));
  if (notched.length) bad++;

  /* Opt-in, and only when there are holes to build: every other bin is built to the byte
     as it was, whatever its hole settings say. Each row is a bin that has to come out the
     same as without them, and the reason insertPlan gives the page for building none. */
  const one = { u: 1, v: 1, hUnits: 3 };
  const SAME = [
    ['none asked for', { u: 2, v: 1, hUnits: 3, label: 12, scoop: 8, divX: 1 },
     { insert: 0, insertDepth: 12, holeClr: 0.5 }, 'off'],
    ['not a preset', one, { insert: 9 }, 'off'],
    ['not a number', one, { insert: 'AA' }, 'off'],
    ['carved', { u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]) }, { insert: 1 }, 'carved'],
    ['solid', Object.assign({}, one, { solid: true }), { insert: 4 }, 'solid'],
    ['a 1-unit bin, too short', Object.assign({}, one, { hUnits: 1 }), { insert: 4 }, 'short'],
    ['18650s in half a cell', { u: 0.5, v: 0.5, hUnits: 6 }, { insert: 3 }, 'none'],
    // 2392 of them, past the most one bin is built with (HOLES_MAX)
    ['hex bits on a 10x10', { u: 10, v: 10, hUnits: 3 }, { insert: 4 }, 'many'],
    // none fit, so the dividers are built after all and the note goes between them
    ['18650s, a note between dividers', { u: 0.5, v: 1, hUnits: 3, label: 12, labelMode: 1, divY: 3, note: 'M2' },
     { insert: 3 }, 'none'],
  ];
  const moved = SAME.map(([name, cfg, extra, why]) => {
    const withIt = Object.assign({}, cfg, extra), got = insertPlan(withIt).why;
    if (stl(cfg) !== stl(withIt)) return `${name}: BUILT DIFFERENTLY`;
    if (buildBin(G, withIt).meta.holes) return `${name}: counts holes`;
    if (JSON.stringify(shelfNote(cfg)) !== JSON.stringify(shelfNote(withIt))) return `${name}: its note told differently`;
    return got === why ? '' : `${name}: insertPlan says ${got}, not ${why}`;
  }).filter(Boolean);
  console.log(`  ${'bins with no holes'.padEnd(20)} ` + (moved.length ? 'FAILED: ' + moved.join('; ')
    : `${SAME.length} kinds, each the same STL to the byte, and the page told why`));
  if (moved.length) bad++;

  /* The most holes one bin is built with, at the boundary: exactly HOLES_MAX are laid
     out, and one more is refused ('many'), where the row above only tries 2392. Asked of
     insertPlan alone: the 2000 AAA holes are 1.07 million triangles to build. */
  const EDGE = [
    ['AAA on an 11.5x14.5, 40 x 50', { u: 11.5, v: 14.5, hUnits: 6, insert: 2, holeClr: -0.3 }, '', HOLES_MAX],
    ['hex bits on a 4.5x18, 5 mm walls', { u: 4.5, v: 18, hUnits: 6, wall: 5, insert: 4, holeClr: -0.3 },
     'many', HOLES_MAX + 1],
  ];
  const off = EDGE.map(([name, cfg, why, n]) => {
    const h = insertPlan(cfg), got = why ? h.count : h.n;
    return h.why === why && got === n ? '' : `${name}: ${h.why || 'built'}, ${got} holes`;
  }).filter(Boolean);
  console.log(`  ${'the most holes'.padEnd(20)} ` + (off.length ? 'WRONG: ' + off.join('; ')
    : `${HOLES_MAX} laid out, ${HOLES_MAX + 1} refused`));
  if (off.length) bad++;

  /* Links from before holes, built by the engine before them: the same bytes. A shelf, a
     raised note and the dividers and scoop are what the holes' code goes past on its way,
     so those are the rows. Notes ride in bnotes, so the two that print one are given it.
     The removable dividers' row is as the table of links from before the feet holes has
     it: 857e407d on main, 7b838b80 once its rails reached the clearance further (#50),
     and 576daddc since its lip is notched where its plates go in. The 1x1x3's note was
     e43cbc54 until its letters' shells were laid with each one's corners 0.02 mm clear,
     in x or in y, of the corners of those before it wherever a move allows that
     (noteShells, NOTE_APART), and d3caaa09 since: some of its strokes stop up to
     a few hundredths of a millimetre elsewhere, and nothing else in it changed. The 2x1x2
     over screws prints no note (its shelf is too shallow), so it is the same bytes. */
  const crypto = require('crypto');
  const BEFORE = [
    ['2x1x4, label shelf 12', '0-0-2-1-4-1.2-1.2-0-0-0-1-1-1-1-0-12-0-0-0-0-15', {}, '314a909d03d54277'],
    ['1x1x3, note raised', '0-0-1-1-3-1.2-1.2-0-0-0-1-1-1-1-0-12-0-0-0-0-15-0-1', { note: 'M3 screws' }, 'd3caaa093f004e13'],
    ['3x2x5, dividers, scoop, label, magnets', '0-0-3-2-5-1.2-1.2-2-1-0-1-1-1-1-8-12-0-0-0-0-15-1', {}, '378b909714f22d86'],
    ['2x2x3, removable dividers', '0-0-2-2-3-1.2-1.2-1-1-0-1-1-1-1-0-0-0-0-1-0-15', {}, '576daddcf6ccc8e5'],
    ['1.5x1x3, scoop and label', '0-0-1.5-1-3-1.2-1.2-0-0-0-1-1-1-1-8-10-0-0-0-0-15', {}, '4a2046d7ad5c3eae'],
    ['2x1x3 tray, open front', '0-0-2-1-3-1.2-1.2-0-0-0-0-1-1-1-0-0-0-0-0-0-15', {}, '0c8a28868cae2148'],
    ['2x1x2, note raised over screws', '0-0-2-1-2-1.2-1.2-0-0-0-1-1-1-1-0-12-0-0-0-0-15-2-1', { note: 'Fuses 5A' }, 'fadd35485043a028'],
  ];
  const changed = BEFORE.map(([name, link, extra, want]) => {
    const got = crypto.createHash('sha256').update(Buffer.from(G.stlBinary(
      buildBin(G, Object.assign(unpackBin(link), extra)).polys, 'b'))).digest('hex').slice(0, 16);
    return got === want ? '' : `${name} (${link}) now ${got}, was ${want}`;
  }).filter(Boolean);
  console.log(`  ${'links from before'.padEnd(20)} ` + (changed.length ? 'CHANGED: ' + changed.join('; ')
    : `${BEFORE.length} links, each the same STL to the byte`));
  if (changed.length) bad++;
}

/* Finger slots: a U-shaped dip in the top of a wall, one per compartment.
 *
 * Built, not merely closed: a bin whose slots were left out is just as watertight. So the
 * top of every wall asked for one is read off the mesh, on both its faces, and every dip
 * in its inner face, where a finger goes in, measured against the spec, written here:
 * 20 mm across the top or the room the
 * compartment has, never under 13; sides at 70 degrees; two 4 mm rounded corners at the
 * bottom; the bottom half way down the wall's own height above the floor, or where the
 * two corners meet if that is higher, or half a millimetre over the block of holes across
 * the floor if that is higher still. A wall's top edge as a whole is held to the 75
 * degrees every wall's is (see where a lowered wall meets a full-height one), and the
 * stacking lip has to be gone, since a lip over a dip has nothing under it. The outer face
 * takes the same fractions of its straight, which is the longer on a wall over 3.35 mm,
 * where the cavity's corners stop getting smaller, so there each dip is wider by the two
 * straights' ratio, about the same middle, to the same bottom.
 *
 * Nothing inside may stand in a slot: along each one, just inside the wall, the highest
 * thing is no higher than the top of the wall there. That is what keeps a slot off the
 * dividers and rails, the scoop, the label shelf and the block of holes. */
console.log('\nfinger slots');
{
  const F = { top: 20, angle: 70, round: 4, share: 0.5, least: 13, clear: 0.5 };
  const tan = (d) => Math.tan(d * Math.PI / 180);
  const deepest = (a) => (a - F.round * tan(F.angle / 2)) * tan(F.angle);
  const measured = new Map();      // each case's slots on each wall's inner face, as measured
  for (const cs of CASES.filter((c) => c.slots)) {
    const r = buildBin(G, cs), at = prober(r.polys), faults = [];
    const seen = {};
    measured.set(cs, seen);
    const H = cs.hUnits * SPEC.unitH;
    const wall = Math.max(0.4, cs.wall === undefined ? BIN_DEFAULTS.wall : cs.wall);
    const floorT = cs.screws ? Math.max(BIN_DEFAULTS.floorT, HOLE.floor) : BIN_DEFAULTS.floorT;
    const floorZ = SPEC.footH + floorT;
    const hw = (cs.u - 1) * 21 + 20.75, hd = (cs.v - 1) * 21 + 20.75;
    let zmax = -Infinity;
    for (const p of r.polys) for (const w of p.verts) zmax = Math.max(zmax, w[2]);
    if (r.meta.hasLip || r.meta.lipH || zmax > H + 1e-6) faults.push(`a lip: ${zmax.toFixed(2)} tall`);
    const want = Object.entries(cs.slots);
    const n = want.reduce((s, [, k]) => s + k, 0);
    if (r.meta.fingers !== n) faults.push(`${r.meta.fingers} slots built, ${n} wanted`);
    /* The holes the page is told of are the ones built, and with a back slot over a
       shelf, whether they gave way to it, and why: 'many' when spread into its room they
       would come to more than one bin is built with, 'high' and the walls whose slots they
       would stand too high for. */
    const plan = fingerSlotPlan(cs), told = cs.insert ? insertPlan(cs).n || 0 : 0;
    if ((r.meta.holes || 0) !== (cs.holes || 0) || told !== (cs.holes || 0))
      faults.push(`${r.meta.holes || 0} holes built, ${told} said, ${cs.holes || 0} wanted`);
    if (plan.shelfOff !== !!(cs.label && cs.slots.b)) faults.push(`shelfOff ${plan.shelfOff}`);
    const g = plan.holesGaveWay, gave = g ? g.why + (g.walls ? ':' + g.walls : '') : false;
    if (gave !== (cs.gave || false)) faults.push(`holesGaveWay ${gave}, not ${cs.gave || false}`);
    let worstSide = 0, narrowest = Infinity, widest = 0, bottoms = [];
    for (const side of ['f', 'b', 'l', 'r']) {
      const e = cs.edges && cs.edges[side] !== undefined ? cs.edges[side] : 1;
      const T = floorZ + e * (H - floorZ);
      /* The top of the wall along each face, the highest point at each place along it, read
         off the ribbon across the wall's top: its faces are the only ones with a corner on
         each face, so a divider, the scoop or the shelf against the inner face is not taken
         for the wall. */
      const across = side === 'f' || side === 'b', sign = side === 'f' || side === 'l' ? -1 : 1;
      const outerAt = sign * (across ? hd : hw), innerAt = outerAt - sign * wall;
      const on = (w, f) => Math.abs(w[across ? 1 : 0] - f) < 1e-4;
      const ribbon = r.polys.filter((p) => p.verts.some((w) => on(w, outerAt)) && p.verts.some((w) => on(w, innerAt)));
      const topAlong = (f) => {
        const tops = new Map();
        for (const p of ribbon) for (const w of p.verts) {
          if (!on(w, f) || w[2] < floorZ + 0.5) continue;
          const k = (across ? w[0] : w[1]).toFixed(4);
          tops.set(k, Math.max(tops.get(k) ?? -Infinity, w[2]));
        }
        return [...tops].map(([k, z]) => [+k, z]).sort((a, b) => a[0] - b[0]);
      };
      const outer = topAlong(outerAt), prof = topAlong(innerAt);
      const edgeAt = (x) => {
        for (let i = 1; i < prof.length; i++)
          if (x <= prof[i][0]) return prof[i - 1][1] + (prof[i][1] - prof[i - 1][1]) *
            (x - prof[i - 1][0]) / (prof[i][0] - prof[i - 1][0]);
        return prof[prof.length - 1][1];
      };
      // the whole top edge, ramps and all, on both faces
      const steepest = (pr) => {
        let steep = 0;
        for (let i = 1; i < pr.length; i++) {
          const climb = Math.abs(pr[i][1] - pr[i - 1][1]);
          if (climb >= 0.2) steep = Math.max(steep, Math.atan2(climb, pr[i][0] - pr[i - 1][0]) * 180 / Math.PI);
        }
        return steep;
      };
      for (const [f, pr] of [['inner', prof], ['outer', outer]])
        if (steepest(pr) > 75) faults.push(`${side}: a cliff of ${steepest(pr).toFixed(1)} degrees on the ${f} face`);
      // each run below the wall's own top is a slot, from the top corner before it to the one after
      const dipsOf = (pr) => {
        const dips = [];
        for (let i = 0; i < pr.length; i++) {
          if (!(pr[i][1] < T - 1e-6)) continue;
          let j = i;
          while (j + 1 < pr.length && pr[j + 1][1] < T - 1e-6) j++;
          if (i === 0 || j + 1 === pr.length) return [];      // no top corner: not a slot
          dips.push({ x0: pr[i - 1][0], x1: pr[j + 1][0], run: pr.slice(i - 1, j + 2) });
          i = j;
        }
        return dips;
      };
      const dips = dipsOf(prof), outs = dipsOf(outer);
      seen[side] = dips.map((d) => ({ x0: d.x0, x1: d.x1, bottom: Math.min(...d.run.map(([, z]) => z)) }));
      if (dips.length !== (cs.slots[side] || 0) || outs.length !== dips.length) {
        faults.push(`${side}: ${dips.length} slots inside, ${outs.length} outside, ${cs.slots[side] || 0} wanted`);
        continue;
      }
      // the two straights, end to end along each face: the outer is the longer on a thick wall
      const stretch = (outer[outer.length - 1][0] - outer[0][0]) / (prof[prof.length - 1][0] - prof[0][0]);
      for (const [i, d] of dips.entries()) {
        const w = d.x1 - d.x0, mid = (d.x0 + d.x1) / 2;
        const bottom = Math.min(...d.run.map(([, z]) => z));
        let sides = 0;
        for (let i = 1; i < d.run.length; i++) {
          const climb = Math.abs(d.run[i][1] - d.run[i - 1][1]);
          if (climb >= 0.2) sides = Math.max(sides, Math.atan2(climb, d.run[i][0] - d.run[i - 1][0]) * 180 / Math.PI);
        }
        // just inside the wall, at the slot's middle and along it
        const inside = (x) => {
          const q = across ? [x, side === 'f' ? -hd + wall + 0.3 : hd - wall - 0.3]
                           : [side === 'l' ? -hw + wall + 0.3 : hw - wall - 0.3, x];
          const zs = at(q[0], q[1]);
          return zs.length ? zs[zs.length - 1] : -Infinity;
        };
        const block = cs.insert ? inside(mid) + F.clear : -Infinity;
        const expect = Math.max(T - Math.min(F.share * (T - floorZ), deepest(w / 2)), block);
        if (w > F.top + 1e-6 || w < F.least - 1e-6) faults.push(`${side}: ${w.toFixed(2)} across`);
        if (Math.abs(sides - F.angle) > 0.5) faults.push(`${side}: sides at ${sides.toFixed(1)} degrees`);
        if (Math.abs(bottom - expect) > 1e-3)
          faults.push(`${side}: bottom at ${bottom.toFixed(3)}, not ${expect.toFixed(3)}`);
        const o = outs[i], ow = o.x1 - o.x0;
        if (Math.abs(ow - w * stretch) > 1e-3 || Math.abs((o.x0 + o.x1) / 2 - mid * stretch) > 1e-3 ||
            Math.abs(Math.min(...o.run.map(([, z]) => z)) - bottom) > 1e-6)
          faults.push(`${side}: ${ow.toFixed(2)} across outside, not ${(w * stretch).toFixed(2)}`);
        for (let x = d.x0 + 0.5; x <= d.x1 - 0.5; x += 0.5) {
          const z = inside(x), edge = edgeAt(x) - (cs.insert ? F.clear : 0);
          if (z > edge + 1e-3) { faults.push(`${side}: at ${x.toFixed(1)} something inside stands ${(z - edge).toFixed(2)} into the slot`); break; }
        }
        // with nothing to keep it off-centre, in the middle of the wall
        if (!cs.divX && !cs.divY && !cs.label && !cs.scoop && !cs.edges && Math.abs(mid) > 1e-3)
          faults.push(`${side}: ${mid.toFixed(2)} off the middle`);
        widest = Math.max(widest, ow);
        worstSide = Math.max(worstSide, sides);
        narrowest = Math.min(narrowest, w);
        bottoms.push(bottom);
      }
    }
    console.log(`  ${cs.name.padEnd(22)} ` + (faults.length ? 'WRONG: ' + faults.slice(0, 4).join('; ')
      : `${String(n).padStart(2)} ${n > 1 ? 'slots' : 'slot '} ${narrowest.toFixed(2)}+ across` +
        `${widest > narrowest + 1e-3 && cs.wall > 3.35 ? ` (to ${widest.toFixed(2)} outside)` : ''}, sides ` +
        `${worstSide.toFixed(1)}°, bottom ${Math.min(...bottoms).toFixed(2)}${bottoms.some((b) => b !== bottoms[0]) ? ' to ' + Math.max(...bottoms).toFixed(2) : ''}, no lip`));
    if (faults.length) bad++;
  }

  /* On a bin with removable plates. Each slot keeps a millimetre off the rails either side
     of it, so off the gap between them a plate stands in, as it keeps off a divider. The
     scoop is held to the smaller of two caps, read off the mesh at the front wall and
     worked out here from the slots as measured: nine tenths of the way up to the bottom of
     the lowest slot in the front wall, and what keeps each plate across a millimetre of its
     front end in its rails (its top, the clearance under the rim, less that millimetre and
     the clearance over the scoop). The plates across are cut to the scoop as built, no
     more than twice their clearance above it, and a plate along over it stands on it.
     Where plates cross, each keeps a millimetre, and the two halve the height they share. No
     lip, so no notches in one, and as many plates as fit with none; and a back slot leaves
     no shelf, so none in that either,
     and the plates along are as many as with no shelf asked for, the plain count past the
     5 that keep in front of one. */
  for (const cs of CASES.filter((c) => c.slots && c.divRemovable)) {
    const r = buildBin(G, cs), at = prober(r.polys), faults = [], seen = measured.get(cs);
    const c = Object.assign({}, BIN_DEFAULTS, cs), H = c.hUnits * SPEC.unitH, zf = r.meta.floorZ + 0.05;
    const floorZ = r.meta.floorZ, wall = Math.max(0.4, c.wall), t = c.divT, clr = c.divClr, slot = t / 2 + clr;
    const hwO = (c.u - 1) * 21 + 20.75, hdO = (c.v - 1) * 21 + 20.75, iw = hwO - wall, id = hdO - wall;
    const built = dividersBuilt(cs), RAIL_T = 1.2;
    const pos = (n, inner) => Array.from({ length: n }, (_, k) => -inner + (2 * inner) * (k + 1) / (n + 1));
    const pX = pos(built.divX, iw), pY = pos(built.divY, id);
    const highest = (x, y) => { const z = at(x, y); return z.length ? z[z.length - 1] : -Infinity; };
    // a millimetre off every rail: the plates across have theirs on the front and back walls
    let keep = Infinity;
    for (const [side, ps] of [['f', pX], ['b', pX], ['l', pY], ['r', pY]])
      for (const d of seen[side] || []) for (const p of ps)
        keep = Math.min(keep, Math.max(p - slot - RAIL_T - d.x1, d.x0 - (p + slot + RAIL_T)));
    if (keep < 1 - 1e-6) faults.push(`a slot ${keep.toFixed(3)} mm off a rail`);
    // the scoop: the smaller cap, under the slot
    let scoop = '';
    if (c.scoop) {
      const front = (seen.f || []).map((d) => d.bottom);
      const caps = { asked: c.scoop, depth: 0.9 * id, height: 0.9 * (H - floorZ),
                     slot: front.length ? 0.9 * (Math.min(...front) - floorZ) : Infinity,
                     plates: pX.length ? (H - clr + 0.05) - 1 - clr - floorZ : Infinity };
      const want = Math.min(...Object.values(caps)), by = Object.keys(caps).find((k) => caps[k] === want);
      const xs = [-iw].concat(pX, [iw]), x = (xs[0] + xs[1]) / 2;
      const got = highest(x, -id + 1e-4) - floorZ;
      if (Math.abs(got - want) > 5e-3) faults.push(`the scoop ${got.toFixed(3)} tall, not ${want.toFixed(3)} (${by})`);
      if (front.length && floorZ + got > Math.min(...front) + 1e-6) faults.push('the scoop above the slot');
      scoop = `scoop ${got.toFixed(2)} (${by}${by === 'slot' && isFinite(caps.plates) ? `; the plates' ${caps.plates.toFixed(2)}` : ''}), `;
    }
    // the plates across cut to it; the plates along stand on it
    const withOutline = (m) => Object.assign({ outline: [[-m.span / 2, zf], [m.span / 2, zf], [m.span / 2, zf + m.tall], [-m.span / 2, zf + m.tall]] }, m);
    const chainAt = (ol, u) => {
      const b = ol.slice(0, ol.findIndex((q) => q[0] === Math.max(...ol.map((w) => w[0]))) + 1);
      for (let i = 1; i < b.length; i++) if (b[i][0] > b[i - 1][0] && u >= b[i - 1][0] && u <= b[i][0])
        return b[i - 1][1] + (b[i][1] - b[i - 1][1]) * (u - b[i - 1][0]) / (b[i][0] - b[i - 1][0]);
      return NaN;
    };
    if (c.scoop && pX.length) {
      const ol = withOutline(dividerPart(G, cs, 'y', 1).meta).outline;
      let probed = 0;
      for (let u = -id + clr + 0.5; u < 0; u += 0.25) {
        const z = highest(pX[0], u);
        if (z < zf + 0.2 || z > H - 1 || Math.abs(z - highest(pX[0], u - 0.1)) > 0.1) continue;
        probed++;
        const gap = chainAt(ol, u) - z;
        if (!(gap >= -1e-6 && gap <= 2 * clr + 0.1)) { faults.push(`a plate across ${gap.toFixed(3)} mm above the scoop at y ${u.toFixed(2)}`); break; }
      }
      if (!probed) faults.push('no scoop under the plates across to measure');
    }
    let standing = 0, halved = 0;
    const acrossOl = pX.length ? withOutline(dividerPart(G, cs, 'y', 1).meta).outline : null;
    const ztop = zf + dividerPart(G, Object.assign({}, cs, { divY: 0 }), 'x').meta.tall;
    pY.forEach((q, k) => {
      const olY = withOutline(dividerPart(G, cs, 'x', k + 1).meta).outline;
      const z = highest(0, q - t / 2 + 1e-4), zb = Math.min(...olY.map((w) => w[1]));
      if (z > zf + 1e-6) {
        standing++;
        if (!(zb >= z - 1e-6 && zb - z < 0.01)) faults.push(`plate along ${k + 1} stands at ${zb.toFixed(3)}, the scoop under it at ${z.toFixed(3)}`);
      }
      // where it crosses the plates across: each keeps a millimetre, and they halve the height they share
      if (!acrossOl) return;
      const cut = Math.min(...acrossOl.filter((w) => w[0] >= q - slot - 1e-9 && w[0] <= q + slot + 1e-9 &&
                                                   w[1] > chainAt(acrossOl, w[0]) + 1e-9).map((w) => w[1]));
      const lift = Math.max(...olY.filter((w) => w[0] >= pX[0] - slot - 1e-9 && w[0] <= pX[0] + slot + 1e-9).map((w) => w[1]));
      const keepX = cut - chainAt(acrossOl, q - slot), keepY = ztop - lift;
      if (!isFinite(cut) || !isFinite(lift)) faults.push(`crossing ${k + 1} not halved`);
      else if (keepX < 1 - 1e-6 || keepY < 1 - 1e-6) faults.push(`crossing ${k + 1} keeps ${keepX.toFixed(2)} and ${keepY.toFixed(2)} mm`);
      else if (Math.abs(lift - cut - 2 * clr) > 1e-6) faults.push(`crossing ${k + 1} slots ${(lift - cut).toFixed(3)} mm apart`);
      else halved++;
    });
    // no lip to notch, and with a back slot no shelf: nothing over the floor at the back
    let zmax = -Infinity;
    for (const pl of r.polys) for (const w of pl.verts) zmax = Math.max(zmax, w[2]);
    if (zmax > H + 1e-6) faults.push(`something ${(zmax - H).toFixed(2)} over the rim`);
    if (c.label && seen.b && seen.b.length && built.divY !== dividersBuilt(Object.assign({}, cs, { label: 0 })).divY)
      faults.push(`${built.divY} plates along, kept in front of a shelf that is not built`);
    const shelved = c.label && seen.b && seen.b.length ? dividersBuilt(Object.assign({}, cs, { fingerSlots: null })).divY : NaN;
    if (shelved >= built.divY) faults.push(`fixture: ${shelved} plates along in front of the shelf, no fewer`);
    /* No lip, so counted as the bin with none, and Checks puts the count down to something
       it has: never to the lip's notches. With its lip, the same bin is counted by their
       rule. The rows asking for holes build none, as their holes give way to the back slot
       (and on the 2.5 x 0.5 to the front one too), so each is the bin with no lip and no
       holes as well. Counted as asking for holes with no lip, as before #58-SF-C was fixed,
       such a bin laid them out with more room than it gives them: a row fitted, held the
       back wall too low for a slot and kept a plate in front of a shelf that is not built.
       Held to itself counted without the lip's rule (lipTaken), these two rows were held to
       what dividersBuilt asks of itself, and could not fail. */
    const lipless = dividersBuilt(Object.assign({}, cs, { lip: false, insert: 0 }));
    if (built.divX !== lipless.divX || built.divY !== lipless.divY)
      faults.push(`${built.divX} across and ${built.divY} along, where ${lipless.divX} and ${lipless.divY} fit with no lip`);
    const why = dividersWhy(cs);
    if (Object.values(why).some((w) => /lip|Corners/.test(w || ''))) faults.push(`Checks gives ${JSON.stringify(why)}`);
    const lipped = dividersBuilt(Object.assign({}, cs, { fingerSlots: null }));
    const byLip = c.label && seen.b && seen.b.length ? '' : ['divX', 'divY'].filter((k) => lipped[k] < built[k])
      .map((k) => `${built[k]} ${k === 'divX' ? 'across' : 'along'} (${lipped[k]} with its lip)`).join(' and ');
    if (c.label && seen.b && seen.b.length)
      // the middle of each compartment, and each plate's slot, where the shelf was notched
      for (const x of [-iw].concat(pX).map((a, k, xs) => (a + (k + 1 < xs.length ? xs[k + 1] : iw)) / 2).concat(pX))
        if (highest(x, id - 0.3) > zf + 1e-6) { faults.push(`a shelf at x ${x.toFixed(2)}`); break; }
    console.log(`  ${cs.name.padEnd(22)} ` + (faults.length ? 'WRONG: ' + faults.slice(0, 4).join('; ')
      : `${scoop}${isFinite(keep) ? `slots ${keep.toFixed(2)}+ off the rails` : 'no rails on a wall with a slot'}, ` +
        `${pX.length && c.scoop ? 'plates across cut to the scoop, ' : ''}` +
        `${standing ? `${standing} along standing on it, ` : ''}${halved ? `${halved} crossing${halved > 1 ? 's' : ''} halved, ` : ''}no lip${c.label ? `, no shelf and ${built.divY} along (${shelved} with it)` : ''}` +
        `${byLip ? `, so ${byLip}` : ''}`));
    if (faults.length) bad++;
  }

  /* A bin counted without its lip, as one with a slot built in it is (countedAs), is built
     with that count, never the one its lip would allow: the lip only stops plates standing
     a few millimetres apart, where the walls they meet have no room for a slot either way,
     so a slot built between the plates the lip allows is built between the ones without
     it, and dividersBuilt builds those. Checks had a reason of its own for a bin that broke
     this, 'slot', which no bin reached, and which is gone; were one to break it, Checks
     would put its plates down to the lip it does not have, and so this asks that too. Thin
     walls and thin plates, where the lip binds, both counts at what fits without it, one
     of them at less, one of them at one more, and 40 each way: Checks gives a reason only
     for a count put down, so without the counts past what fits, a reason asked of the
     wrong bin passed here. Slots on one wall, two and all four, plain and with a scoop and
     a note raised on a shelf; and a hundred or more where the lip would hold the plates,
     or the grid has stopped aiming at it. */
  {
    let n = 0, marked = 0, bound = 0;
    const off = [];
    for (const u of [0.5, 1, 2]) for (const v of [0.5, 1, 2]) for (const wall of [0.4, 0.8, 1.2])
      for (const [divT, divClr] of [[0.8, 0], [0.8, 0.25], [1.2, 0.1]]) for (const s of ['f', 'l', 'fl', 'fblr'])
        for (const extra of [{}, { scoop: 20, label: 8, labelMode: 1, note: '1' }]) {
          const base = Object.assign({ u, v, hUnits: 3, wall, divT, divClr, divRemovable: true,
                                       fingerSlots: Object.fromEntries([...s].map((k) => [k, true])) }, extra);
          const fit = (axis) => railedLimit(Object.assign({ lipTaken: true }, base), axis).most;
          const fx = fit('x'), fy = fit('y');
          for (const [divX, divY] of [[fx, fy], [fx, 1], [1, fy], [fx, 0], [0, fy], [fx + 1, 0], [0, fy + 1], [40, 40]]) {
            const cfg = Object.assign({}, base, { divX, divY }), by = countedAs(cfg);
            n++;
            if (!by.lipTaken) continue;
            marked++;
            const lipped = dividersCounted(Object.assign({}, by, { lipTaken: false })), want = dividersCounted(by);
            if (lipped.divX !== want.divX || lipped.divY !== want.divY) bound++;
            const built = dividersBuilt(cfg), why = dividersWhy(cfg);
            if (built.divX !== want.divX || built.divY !== want.divY)
              off.push(`${JSON.stringify(cfg)} built with ${built.divX} and ${built.divY}, not ${want.divX} and ${want.divY}`);
            else if (Object.values(why).some((w) => /lip|Corners/.test(w || '')))
              off.push(`${JSON.stringify(cfg)}: Checks gives ${JSON.stringify(why)}`);
          }
        }
    console.log(`  ${'counted with no lip'.padEnd(22)} ` + (off.length ? `WRONG in ${off.length}: ` + off.slice(0, 3).join('; ')
      : `${marked} of ${n} bins counted without their lip, ${bound} where the lip would hold their plates: ` +
        'each built with that count, and none put down to the lip'));
    if (off.length || bound < 100) bad++;
  }

  /* Opt-in, and only where one can be built: every other bin is built to the byte as it
     was, whatever its slot settings say, and its plates are counted as they were. Each row
     is a bin that has to come out the same as without them, and the reason fingerSlotPlan
     gives the page for building none. */
  const stl = (cfg) => Buffer.from(G.stlBinary(buildBin(G, cfg).polys, 'b')).toString('base64');
  const one = { u: 1, v: 1, hUnits: 3 }, front = { fingerSlots: { f: true } };
  const SAME = [
    ['none asked for', { u: 3, v: 2, hUnits: 4, divX: 2, divY: 1, scoop: 8, label: 12 },
     { fingerSlots: { f: false, b: false, l: false, r: false } }, null],
    ['a 1-unit bin, too shallow', Object.assign({}, one, { hUnits: 1 }), front, 'low'],
    ['a quarter-height front', Object.assign({}, one, { edges: { f: 0.25 } }), front, 'low'],
    ['an open front', Object.assign({}, one, { edges: { f: 0 } }), front, 'open'],
    ['four compartments in a 1x1', Object.assign({}, one, { divX: 3 }), front, 'narrow'],
    ['half a cell square', { u: 0.5, v: 0.5, hUnits: 3 }, { fingerSlots: { f: true, b: true, l: true, r: true } }, 'narrow'],
    ['carved', { u: 3, v: 3, hUnits: 3, cells: cellsExcept(3, 3, [[2, 2]]) }, front, 'carved'],
    ['solid', Object.assign({}, one, { solid: true }), front, 'solid'],
    ['AA cells in a 1x1x3', Object.assign({}, one, { insert: 1 }), front, 'holes'],
    /* Holes that leave no room for a slot front or back: the plates along it asks for (and
       is built without, as the holes divide it) are counted as without slots, in front of
       its shelf and on its scoop. Counted as if the slots were built, they came to 10, not
       3, and stood on a scoop held to 3.62 mm, not 7.25. */
    ['AA cells, a shelf and plates along in a 1x1x2', { u: 1, v: 1, hUnits: 2, insert: 1, label: 12, scoop: 8, divY: 12,
      divRemovable: true }, { fingerSlots: { f: true, b: true } }, 'holes'],
  ];
  // and the plates counted, which the field for them is held to, though none are built
  const counted = (cfg) => JSON.stringify([railedLimit(cfg, 'y'), dividersBuilt(cfg), plateLayout(cfg, dividersBuilt(cfg)).r]);
  const moved = SAME.map(([name, cfg, extra, why]) => {
    const withIt = Object.assign({}, cfg, extra), plan = fingerSlotPlan(withIt);
    if (stl(cfg) !== stl(withIt)) return `${name}: BUILT DIFFERENTLY`;
    if (counted(cfg) !== counted(withIt)) return `${name}: counts its plates ${counted(withIt)}, not ${counted(cfg)}`;
    if (buildBin(G, withIt).meta.fingers || plan.n) return `${name}: counts slots`;
    const got = Object.values(plan.sides).map((s) => s.why);
    return why === null ? (got.length ? `${name}: says ${got}` : '')
      : got.length && got.every((g) => g === why) ? '' : `${name}: fingerSlotPlan says ${got}, not ${why}`;
  }).filter(Boolean);
  console.log(`  ${'bins with no slots'.padEnd(22)} ` + (moved.length ? 'FAILED: ' + moved.join('; ')
    : `${SAME.length} kinds, each the same STL to the byte and the same plates counted, and the page told why`));
  if (moved.length) bad++;
}

/* No stacking lip (lip: false): the same bin with a plain top edge. The page's tick box
   sets exactly this, so it has to be everything the box promises: a mesh that is closed
   and wound right, with the walls at their full height and nothing above them, on the
   same base, so that it sits in the grid and in anyone's baseplate. A lip that was only
   hidden would leave the mesh taller than its quoted height, and a base that moved would
   not seat. The bin with the lip is the control for every row. */
console.log('\nno stacking lip: a plain top edge at full height');
{
  const L3 = [[0, 0], [1, 0], [0, 1]], U5 = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1]];
  const NOTE = { labelMode: 1, note: 'M3 screws' };
  const ROWS = [
    ['1x1x1', { u: 1, v: 1, hUnits: 1 }],
    ['1x1x3', { u: 1, v: 1, hUnits: 3 }],
    ['1x1x6', { u: 1, v: 1, hUnits: 6 }],
    ['2x1x3', { u: 2, v: 1, hUnits: 3 }],
    ['2x2x3, scoop and shelf', { u: 2, v: 2, hUnits: 3, scoop: 8, label: 12 }],
    ['3x2x6, fixed dividers', { u: 3, v: 2, hUnits: 6, divX: 2, divY: 1 }],
    ['0.5x0.5x3', { u: 0.5, v: 0.5, hUnits: 3 }],
    ['1.5x1x3, scoop and shelf', { u: 1.5, v: 1, hUnits: 3, scoop: 8, label: 12 }],
    ['carved L', { u: 2, v: 2, hUnits: 3, cells: L3 }],
    ['carved U, dividers asked', { u: 3, v: 2, hUnits: 3, cells: U5, divX: 2, divY: 1 }],
    ['2x1x3, a note raised on the shelf', { u: 2, v: 1, hUnits: 3, label: 12, ...NOTE }],
    ['2x1x3, magnets and screws', { u: 2, v: 1, hUnits: 3, magnets: true, screws: true, holesEvery: true }],
    ['1x1x3, removable 2 across, 1 along', { u: 1, v: 1, hUnits: 3, divX: 2, divY: 1, divRemovable: true }],
    ['3x2x4, removable both ways, scoop, shelf', { u: 3, v: 2, hUnits: 4, divX: 3, divY: 2, divRemovable: true, scoop: 8, label: 12 }],
    ['1x1x4, AA holes under a shelf', { u: 1, v: 1, hUnits: 4, insert: 1, label: 12 }],
    ['1x1x3, 0.4 mm walls', { u: 1, v: 1, hUnits: 3, wall: 0.4 }],
    ['2x2x6, 10 mm walls', { u: 2, v: 2, hUnits: 6, wall: 10 }],
  ];
  const range = (r) => {
    let zmax = -Infinity;
    for (const p of r.polys) for (const v of p.verts) zmax = Math.max(zmax, v[2]);
    return zmax;
  };
  const faults = [];
  let n = 0;
  for (const [name, cfg] of ROWS) {
    const lipped = buildBin(G, cfg), plain = buildBin(G, Object.assign({}, cfg, { lip: false }));
    const H = cfg.hUnits * SPEC.unitH, top = range(plain), was = range(lipped), bad1 = [];
    const man = G.checkManifold(plain.polys), ori = checkOrientation(plain.polys);
    if (man.bad) bad1.push(`${man.bad} bad edges`);
    if (!ori.ok) bad1.push(`orientation: ${orientationNote(ori)}`);
    if (plain.meta.hasLip !== false || plain.meta.lipH) bad1.push(`reports a lip (${plain.meta.hasLip}, ${plain.meta.lipH})`);
    if (Math.abs(plain.meta.totalH - H) > 0.001 || Math.abs(plain.meta.H - H) > 0.001) bad1.push(`totalH ${plain.meta.totalH}, pitch ${plain.meta.H}, not ${H}`);
    if (Math.abs(top - H) > 0.02) bad1.push(`stands ${top.toFixed(3)} mm, not the ${H} mm of its walls`);
    // the control: the same bin with its lip stands a lip higher, so the row cannot pass vacuously
    if (!lipped.meta.hasLip || Math.abs(was - (H + lipHeightOf(BIN_DEFAULTS.lipMin))) > 0.02)
      bad1.push(`the control: with a lip it stands ${was.toFixed(3)} mm, hasLip ${lipped.meta.hasLip}`);
    /* The same outside up to the top of the walls: the foot, sliced at the heights the
       cross-section audit reads, and then the top of the wall, the farthest any vertex
       in its last 4 mm stands from the centre (a wall is a few long faces, so a slice
       through one can meet no edge at all). */
    const zs = [0.4, 1.5, 2.5, 3.5, 4.6].filter((z) => z < H);
    for (const z of zs) {
      const a = sectionExtents(plain.polys, z), b = sectionExtents(lipped.polys, z);
      if (Math.abs(a.maxAbs - b.maxAbs) > 1e-4 || Math.abs(a.maxRad - b.maxRad) > 1e-4)
        bad1.push(`the outside moved at z ${z.toFixed(2)}: ${a.maxAbs.toFixed(3)}/${a.maxRad.toFixed(3)} against ${b.maxAbs.toFixed(3)}/${b.maxRad.toFixed(3)}`);
    }
    const band = (r, lo, hi) => {
      let abs = 0, rad = 0, hits = 0;
      for (const p of r.polys) for (const v of p.verts) {
        if (v[2] < lo - 1e-6 || v[2] > hi + 1e-6) continue;
        abs = Math.max(abs, Math.abs(v[0]), Math.abs(v[1])); rad = Math.max(rad, Math.hypot(v[0], v[1])); hits++;
      }
      return { abs, rad, hits };
    };
    if (H > 6) {
      const a = band(plain, H - 4, H), b = band(lipped, H - 4, H);
      if (!a.hits || !b.hits || Math.abs(a.abs - b.abs) > 1e-4 || Math.abs(a.rad - b.rad) > 1e-4)
        bad1.push(`the top of the wall moved: ${a.abs.toFixed(3)}/${a.rad.toFixed(3)} (${a.hits}) against ${b.abs.toFixed(3)}/${b.rad.toFixed(3)} (${b.hits})`);
    }
    const out = outsideBy(plain, Object.assign({}, cfg, { lip: false }));
    if (out > 0.001) bad1.push(`outside the outline by ${out.toFixed(3)} mm`);
    const W = (cfg.u - 1) * 42 + 41.5, D = (cfg.v - 1) * 42 + 41.5;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of plain.polys) for (const v of p.verts) {
      x0 = Math.min(x0, v[0]); x1 = Math.max(x1, v[0]); y0 = Math.min(y0, v[1]); y1 = Math.max(y1, v[1]);
    }
    if (Math.abs((x1 - x0) - W) > 0.02 || Math.abs((y1 - y0) - D) > 0.02) bad1.push(`footprint ${(x1 - x0).toFixed(2)} x ${(y1 - y0).toFixed(2)}`);
    // holes asked for are built as they are with a lip
    if (cfg.magnets || cfg.screws) {
      const f = holeFaults(plain, Object.assign({}, cfg, { lip: false }));
      if (f) bad1.push(`holes: ${f}`);
    }
    console.log(`  ${name.padEnd(42)} ${bad1.length ? 'FAILED — ' + bad1.join('; ') : `watertight, ${H} mm, no lip`}`);
    if (bad1.length) faults.push(name);
    n++;
  }
  /* A removable bin's lip has notches for its plates and its corners to keep: with no lip
     there is no notch and no corner to keep, so the plates are counted as for a slotted
     bin, which has none either, and the page's limit for them is what is built. */
  const counts = [];
  for (const [u, v, w] of [[1, 1, 1.2], [1, 2, 1.2], [2, 2, 1.2], [1, 1, 0.4], [2, 1, 3]]) {
    const cfg = { u, v, hUnits: 3, wall: w, divRemovable: true, divX: 40, divY: 40, lip: false };
    const built = dividersBuilt(cfg), most = [railedLimit(cfg, 'x'), railedLimit(cfg, 'y')];
    const twin = dividersBuilt(Object.assign({}, cfg, { lip: true }));
    if (countedAs(cfg).lipTaken) counts.push(`${u}x${v}: marked as slotted`);
    if (built.divX > most[0] || built.divY > most[1]) counts.push(`${u}x${v}: builds ${built.divX} x ${built.divY}, the limits ${most}`);
    if (built.divX < twin.divX || built.divY < twin.divY) counts.push(`${u}x${v}: ${built.divX} x ${built.divY} plates, fewer than the ${twin.divX} x ${twin.divY} the lip allows`);
  }
  console.log(`  ${'removable plates, counted without a lip'.padEnd(42)} ${counts.length ? 'FAILED — ' + counts.join('; ') : 'never fewer than with one, and within the limits'}`);
  if (counts.length) faults.push('plate counts');
  if (faults.length) bad++;
  console.log(`  ${n} bins built without a lip and with, each ${faults.length ? 'FAILED: ' + faults.join('; ') : 'closed, wound, at full height on the same base'}`);
}

/* The light base (lightBase, lightCup in bin.js, #21): every foot a hollow cup that opens
   into the bin, through a collar built per foot from tiles.
 *
 * What has to hold, on every kind of bin it is built on:
 *   - closed and wound, as every bin (checkManifold, checkOrientation: per-shell volume,
 *     directed edges, coplanar folds);
 *   - the outside of the feet is the plain foot's, TRIANGLE FOR TRIANGLE: every triangle of
 *     the same bin on the solid base that lies under the feet's top (bar the slab's bottom,
 *     which the light base has none of) is in the light bin's mesh, to the bit;
 *   - nothing stands out through the outline above the feet (outsideBy), and the bin is
 *     the size and the height it was;
 *   - the outside from the slab's old bottom (4.70) to the floor is the plain bin's too,
 *     between the feet and over them: lines run across the bin at heights from 4.705 up to
 *     the floor, along every row and column of feet and between them, meet the mesh first
 *     and last where they meet the plain bin's; and just inside the outline between two
 *     feet, the first thing met from the bed up is the wall ring's start, at 4.70 as the
 *     plain bin's slab;
 *   - it is hollow: straight up from the bed at every foot's centre the mesh is met at the
 *     bed and at the cup's floor, 1.0 mm up, and at nothing else up to the floor's top, and
 *     between two feet at the collar, from its tiles' start (4.72: 0.02 mm over the wall
 *     ring's, which they reach into) to the floor's top;
 *   - its walls are no thinner than the two lines of a 0.4 mm nozzle the page asks of
 *     every wall (0.8), and within a hundredth of 1.0 mm: measured on the mesh, from points
 *     on every inner face of the corner foot under the slab's old bottom (its corners, its
 *     edges' middles, its middle) to the plain foot's outer faces. The inside is the outside
 *     moved in by t about the same corner centres, so on the corners an inner point stands
 *     t from the outer arc, and a little less from the outer chord beside it: r(1 - cos) of
 *     half a chord's angle, 0.003 mm where the foot's corner is 1.6 mm round at 12
 *     segments, 0.008 at 8;
 *   - it weighs what it is built of, and the light base takes off what the mesh loses;
 *     and so does every bin of a grid of label shelves over floors from 1.2 to 6 mm, whose
 *     underside comes down into the back row's pockets (shelfInPockets in bin.js).
 * The cup's floor and wall, 1.0 mm each, and the heights the wall ring and the tiles start
 * at, are written here rather than read from bin.js, so a change there cannot carry the
 * check along with it.
 * And a bin set to Light that something keeps solid (lightWhy) is the solid bin, to the
 * byte, for the reason expected. */
console.log('\nthe light base: hollow feet that open into the bin');
{
  const { lightWhy, lightCup } = require('../src/bins/bin.js');
  const { enclosedVolume } = require('./enclosed-volume.js');
  const BL = 0.05;
  const CUP_FLOOR = 1.0, CUP_T = 1.0;          // five 0.2 mm layers; past two 0.4 mm lines
  const RING_FROM = 4.70, TILES_FROM = 4.72;    // the wall ring's start, and the tiles' over it
  /* The outside, crossways: the mesh turned so that x (or y) is up, and probed, gives
     every crossing of a line across the bin at that y (or x) and height. The first and
     the last are the outside's. */
  const across = (polys, axis) => prober(polys.map((p) => ({ verts: p.verts.map((v) =>
    axis === 'x' ? [v[1], v[2], v[0]] : [v[0], v[2], v[1]]) })));
  const triKey = (t) => t.map((p) => p.join(',')).join('|');
  // the closest point of triangle abc to p (Ericson, Real-Time Collision Detection, 5.1.5)
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const add = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
  const closest = (p, a, b, c) => {
    const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
    const d1 = dot(ab, ap), d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return a;
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return b;
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, ab, d1 / (d1 - d3));
    const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return c;
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, ac, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
    const den = 1 / (va + vb + vc);
    return add(add(a, ab, vb * den), ac, vc * den);
  };
  const dist = (p, t) => { const q = closest(p, t[0], t[1], t[2]); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
  const footTop = SPEC.footH + BL;
  /* The thinnest the cup's wall is: from points on its inner faces, those of the light
     bin's triangles under the feet's top that are not the plain foot's, about the first
     foot, to the plain foot's outer faces there. */
  const thinnest = (light, plainTris, foot, inset) => {
    const near = (t) => t.every((q) => Math.abs(q[0] - foot.x) < 21.5 - inset && Math.abs(q[1] - foot.y) < 21.5 - inset);
    // the plain foot's outer faces: its sweep, not its caps, nor anything of the body
    const flat = (t, z) => t.every((q) => Math.abs(q[2] - z) < 1e-9);
    const outer = plainTris.filter((t) => near(t) && t.every((q) => q[2] <= footTop + 1e-9) &&
      !flat(t, 0) && !flat(t, footTop) && !flat(t, SPEC.footH - BL));
    const plainSet = new Set(plainTris.map(triKey));
    const inner = G.polysToTriangles(light.polys).filter((t) => near(t) && !plainSet.has(triKey(t)) &&
      t.every((q) => q[2] < SPEC.footH - BL - 1e-6) && t.some((q) => q[2] > 1e-6));
    let least = Infinity;
    for (const t of inner) {
      const pts = t.concat([[0, 1], [1, 2], [2, 0]].map(([i, j]) => t[i].map((w, k) => (w + t[j][k]) / 2)),
                           [t[0].map((w, k) => (w + t[1][k] + t[2][k]) / 3)]);
      for (const p of pts) for (const o of outer) least = Math.min(least, dist(p, o));
    }
    return { least, faces: inner.length };
  };
  const ROWS = [
    // built on it, with each thing that leaves the floor to it
    ['1x1x3', { u: 1, v: 1, hUnits: 3 }],
    ['2x1x3', { u: 2, v: 1, hUnits: 3 }],
    ['3x2x4', { u: 3, v: 2, hUnits: 4 }],
    ['4x3x6', { u: 4, v: 3, hUnits: 6 }],
    ['1x1x1', { u: 1, v: 1, hUnits: 1 }],
    ['0.5x0.5x3, quarter feet', { u: 0.5, v: 0.5, hUnits: 3 }],
    ['1.5x2.5x3, quarter feet', { u: 1.5, v: 2.5, hUnits: 3 }],
    ['2.5x0.5x3, quarter feet', { u: 2.5, v: 0.5, hUnits: 3 }],
    ['1x1x3, 0.4 mm walls', { u: 1, v: 1, hUnits: 3, wall: 0.4 }],
    ['2x2x3, 3 mm walls', { u: 2, v: 2, hUnits: 3, wall: 3 }],
    ['2x1x4, 5 mm walls', { u: 2, v: 1, hUnits: 4, wall: 5 }],
    ['1x1x6, 10 mm walls', { u: 1, v: 1, hUnits: 6, wall: 10 }],
    ['0.5x1x3, 5 mm walls, quarter feet', { u: 0.5, v: 1, hUnits: 3, wall: 5 }],
    ['2x2x3, floor 0', { u: 2, v: 2, hUnits: 3, floorT: 0 }],
    ['2x1x3, floor 0.1', { u: 2, v: 1, hUnits: 3, floorT: 0.1 }],
    ['1x1x4, floor 6', { u: 1, v: 1, hUnits: 4, floorT: 6 }],
    ['2x1x3, 12 mm label shelf', { u: 2, v: 1, hUnits: 3, label: 12 }],
    // a shelf whose underside comes down past the floor's top, into the back row's pockets
    ['2x1x2, floor 4, 8 mm label shelf', { u: 2, v: 1, hUnits: 2, floorT: 4, label: 8 }],
    ['1x1x1, 12 mm label shelf', { u: 1, v: 1, hUnits: 1, label: 12 }],
    ['1x1x2, 0.8 mm walls, floor 3, note on a 20 mm shelf', { u: 1, v: 1, hUnits: 2, wall: 0.8, floorT: 3, label: 20, labelMode: 1, note: 'M3' }],
    ['1.5x1x3, note raised on its shelf', { u: 1.5, v: 1, hUnits: 3, label: 12, labelMode: 1, note: 'M3 screws' }],
    ['2x1x4, finger slots front and back', { u: 2, v: 1, hUnits: 4, fingerSlots: { f: true, b: true } }],
    ['3x2x4, a finger slot in all four walls', { u: 3, v: 2, hUnits: 4, fingerSlots: { f: true, b: true, l: true, r: true } }],
    ['2x1x4, back slot over a 12 mm shelf', { u: 2, v: 1, hUnits: 4, label: 12, fingerSlots: { b: true } }],
    ['3x2x4, front half, sides low', { u: 3, v: 2, hUnits: 4, edges: { f: 0.5, b: 1, l: 0.25, r: 0.25 } }],
    ['2x1x3, a tray, every wall open', { u: 2, v: 1, hUnits: 3, edges: { f: 0, b: 0, l: 0, r: 0 } }],
    ['2x2x3, no stacking lip', { u: 2, v: 2, hUnits: 3, lip: false }],
    ['1x1x3, a lid asked for', { u: 1, v: 1, hUnits: 3, lid: true }],
    ['2x1x3, smoothness 8', { u: 2, v: 1, hUnits: 3, arcSegs: 8 }],
    ['2x2x3, smoothness 24', { u: 2, v: 2, hUnits: 3, arcSegs: 24 }],
    ['2x2x3, 0.3 mm extra clearance', { u: 2, v: 2, hUnits: 3, shrink: 0.3 }],
    ['1x1x3, 0.4 mm walls, 0.5 clearance, 24', { u: 1, v: 1, hUnits: 3, wall: 0.4, shrink: 0.5, arcSegs: 24 }],
    // asking for what it does not get leaves the floor to it all the same
    ['0.5x1x3, magnets asked (half size: none)', { u: 0.5, v: 1, hUnits: 3, magnets: true, screws: true }],
    ['1x1x3, scoop asked, front open', { u: 1, v: 1, hUnits: 3, scoop: 8, edges: { f: 0, b: 1, l: 1, r: 1 } }],
    ['1x1x3, dividers asked, floor fills it', { u: 1, v: 1, hUnits: 1, floorT: 3, divX: 2 }, 'solid'],
    // kept on the solid base, for the reason expected, as the solid bin to the byte
    ['2x1x3, a fixed divider', { u: 2, v: 1, hUnits: 3, divX: 1 }, 'dividers'],
    ['2x2x3, removable 1 x 1', { u: 2, v: 2, hUnits: 3, divX: 1, divY: 1, divRemovable: true }, 'rails'],
    ['2x1x3, an 8 mm scoop', { u: 2, v: 1, hUnits: 3, scoop: 8 }, 'scoop'],
    ['1x1x3, magnet holes', { u: 1, v: 1, hUnits: 3, magnets: true }, 'feet'],
    ['2x1x3, screw holes', { u: 2, v: 1, hUnits: 3, screws: true }, 'feet'],
    ['1x1x4, AA holes across the floor', { u: 1, v: 1, hUnits: 4, insert: 1 }, 'insert'],
    ['carved L', { u: 2, v: 2, hUnits: 3, cells: [[0, 0], [1, 0], [0, 1]] }, 'carved'],
    ['1x1x3, solid', { u: 1, v: 1, hUnits: 3, solid: true }, 'solid'],
    ['0.5x0.5x3, 10 mm walls', { u: 0.5, v: 0.5, hUnits: 3, wall: 10 }, 'wall'],
    /* An edge bin (#16) stands on edge feet, narrowed on one axis, and every cup is square:
       kept on the solid base, whatever else it has, so it is the solid edge bin to the byte.
       Built with the whole foot's cup instead, its inside came out through the edge foot's
       shortened sides (wound wrong, weighed at a quarter of its plastic). */
    ['39 mm edge bin, 1 deep', { u: 39 / 42, v: 1, hUnits: 3, edgeX: 39 }, 'edge'],
    ['1+21mm x 1, the narrowest edge', { u: 1 + 21 / 42, v: 1, hUnits: 3, edgeX: 21 }, 'edge'],
    ['2 x 1+31mm x 4, an edge row', { u: 2, v: 1 + 31 / 42, hUnits: 4, edgeY: 31 }, 'edge'],
    ['39mm x 31mm, the corner edge cell', { u: 39 / 42, v: 31 / 42, hUnits: 3, edgeX: 39, edgeY: 31 }, 'edge'],
    ['21 mm given as a whole count', { u: 1, v: 1, hUnits: 3, edgeX: 21 }, 'edge'],
    ['1+33mm x 1, a scoop, magnets asked, no lip', { u: 1 + 33 / 42, v: 1, hUnits: 3, edgeX: 33, scoop: 8,
      magnets: true, lip: false }, 'edge'],
  ];
  const faults = [];
  let built = 0, kept = 0, thinMin = Infinity, ratioLo = Infinity, ratioHi = 0;
  for (const [name, base, why = ''] of ROWS) {
    const cfg = Object.assign({ lightBase: true }, base), bad1 = [];
    const light = buildBin(G, cfg), plain = buildBin(G, base);
    const got = lightWhy(cfg);
    if (got !== why) bad1.push(`kept solid for '${got}', expected '${why}'`);
    if (!!light.meta.light !== !why) bad1.push(`meta.light ${light.meta.light}`);
    const man = G.checkManifold(light.polys), ori = checkOrientation(light.polys);
    if (man.bad) bad1.push(`${man.bad} bad edges`);
    if (!ori.ok) bad1.push(orientationNote(ori));
    if (why) {
      const same = Buffer.compare(Buffer.from(G.stlBinary(light.polys, 'b')), Buffer.from(G.stlBinary(plain.polys, 'b'))) === 0;
      if (!same) bad1.push('not the solid bin to the byte');
      const wv = binVolume(cfg, 0.15), pv = binVolume(base, 0.15);
      if (wv.raw !== pv.raw || wv.filament !== pv.filament) bad1.push('not weighed as the solid bin');
      kept++;
      console.log(`  ${name.padEnd(42)} ${bad1.length ? 'FAILED — ' + bad1.join('; ') : `kept solid (${why}), the solid bin to the byte`}`);
      if (bad1.length) faults.push(name);
      continue;
    }
    built++;
    // the outside of the feet, triangle for triangle
    const lightSet = new Set(G.polysToTriangles(light.polys).map(triKey));
    const plainTris = G.polysToTriangles(plain.polys);
    const under = plainTris.filter((t) => t.every((q) => q[2] <= SPEC.footH + 1e-9) &&
      !t.every((q) => Math.abs(q[2] - (SPEC.footH - BL)) < 1e-9));
    const missing = under.filter((t) => !lightSet.has(triKey(t))).length;
    if (!under.length || missing) bad1.push(`${missing} of the plain feet's ${under.length} outer triangles missing`);
    // the size, the height and the outline above the feet
    const dims = (r) => { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const p of r.polys) for (const v of p.verts) { x0 = Math.min(x0, v[0]); x1 = Math.max(x1, v[0]);
        y0 = Math.min(y0, v[1]); y1 = Math.max(y1, v[1]); z0 = Math.min(z0, v[2]); z1 = Math.max(z1, v[2]); }
      return [x1 - x0, y1 - y0, z0, z1].map((w) => w.toFixed(4)).join(); };
    if (dims(light) !== dims(plain)) bad1.push(`size ${dims(light)} against ${dims(plain)}`);
    if (light.meta.totalH !== plain.meta.totalH || light.meta.floorZ !== plain.meta.floorZ)
      bad1.push(`heights ${light.meta.totalH}/${light.meta.floorZ} against ${plain.meta.totalH}/${plain.meta.floorZ}`);
    const out = outsideBy(light, cfg);
    if (out > 0.001) bad1.push(`outside the outline by ${out.toFixed(3)} mm`);
    // hollow: the bed and the cup's floor at every foot's centre, and nothing else below the top
    const at = prober(light.polys), feet = binFeet(cfg), floorTopZ = light.meta.floorZ + BL;
    for (const f of feet) {
      // up to the floor's top: over it a label shelf may stand, and its letters
      const z = at(f.x + 0.0137, f.y + 0.0219).filter((w) => w < floorTopZ + 0.01);
      if (z.length !== 2 || Math.abs(z[0]) > 1e-6 || Math.abs(z[1] - CUP_FLOOR) > 1e-6) {
        bad1.push(`foot at ${f.x},${f.y} reads ${z.map((w) => w.toFixed(3)).join(', ')}, wanted 0 and ${CUP_FLOOR}`);
        break;
      }
    }
    // ...and the collar between two feet, where there are two side by side
    const pair = feet.find((f) => feet.some((g) => Math.abs(g.x - f.x - 42 + 2 * f.inset) < 1e-6 && g.y === f.y));
    if (pair) {
      const z = at(pair.x + 21 - pair.inset + 0.0137, pair.y + 0.0219).filter((w) => w < floorTopZ + 0.01);
      if (z.length !== 2 || Math.abs(z[0] - TILES_FROM) > 1e-6 || Math.abs(z[1] - floorTopZ) > 1e-6)
        bad1.push(`between feet reads ${z.map((w) => w.toFixed(3)).join(', ')}, wanted ${TILES_FROM} and ${floorTopZ.toFixed(3)}`);
      // ...and just inside the outline there, where the wall ring is: from the bed up, its start first
      const yO = Math.max(...feet.map((f) => f.y)) + 21 - pair.inset - (cfg.shrink || 0) - 0.25 - 0.1;
      const zO = at(pair.x + 21 - pair.inset + 0.0137, yO)[0], zP = prober(plain.polys)(pair.x + 21 - pair.inset + 0.0137, yO)[0];
      if (!(Math.abs(zO - RING_FROM) < 1e-6 && Math.abs(zO - zP) < 1e-6))
        bad1.push(`just inside the outline between feet the first face is at ${zO}, wanted ${RING_FROM} as the plain bin's ${zP}`);
    }
    /* The outside from the wall ring's start to the floor, crossways: along every row and
       column of feet, and between each two, at heights from just over 4.70 to just under the
       floor (an open wall's top is the floor, where a light bin's rim stands 0.05 under its
       collar's top), the first and the last crossing are the plain bin's. */
    {
      const zs = [4.705, 4.715, 4.73, 4.76, 4.79, 4.81, 4.83, (4.85 + light.meta.floorZ) / 2, light.meta.floorZ - 0.005]
        .filter((z) => z > RING_FROM && z < light.meta.floorZ - 0.001);
      const lines = (vals) => { const u = [...new Set(vals)].sort((a, b) => a - b);
        return u.concat(u.slice(1).map((w, k) => (w + u[k]) / 2)).map((w) => w + 0.0137); };
      let off = 0, where = '';
      for (const [axis, at2] of [['x', lines(feet.map((f) => f.y))], ['y', lines(feet.map((f) => f.x))]]) {
        const pl = across(light.polys, axis), pp = across(plain.polys, axis);
        for (const w of at2) for (const z of zs) {
          const a = pl(w, z), b = pp(w, z);
          const d = !a.length || !b.length ? Infinity : Math.max(Math.abs(a[0] - b[0]), Math.abs(a[a.length - 1] - b[b.length - 1]));
          if (d > off) { off = d; where = `${axis === 'x' ? 'y' : 'x'} ${w.toFixed(2)}, z ${z.toFixed(3)}`; }
        }
      }
      if (off > 1e-6) bad1.push(`the outside between 4.70 and the floor is not the plain bin's: ${off} mm off at ${where}`);
    }
    // the thinnest wall, on the corner foot
    const t = thinnest(light, plainTris, feet[0], feet[0].inset);
    const cup = lightCup(cfg);
    thinMin = Math.min(thinMin, t.least);
    if (!t.faces || t.least < Math.max(0.8, CUP_T - 0.01)) bad1.push(`a wall ${t.least.toFixed(3)} mm thin (${t.faces} inner faces)`);
    // the weight is the plastic, and the light base takes off what the mesh loses
    const mesh = enclosedVolume(light.polys), meshP = enclosedVolume(plain.polys);
    const est = binVolume(cfg, 0.15).raw, estP = binVolume(base, 0.15).raw;
    const ratio = est / mesh;
    ratioLo = Math.min(ratioLo, ratio); ratioHi = Math.max(ratioHi, ratio);
    if (Math.abs(ratio - 1) > 0.015) bad1.push(`weighs ${ratio.toFixed(4)} of its mesh`);
    if (Math.abs((estP - est) - (meshP - mesh)) > Math.max(0.01 * (meshP - mesh), 5))
      bad1.push(`takes ${(estP - est).toFixed(0)} mm³ off where the mesh loses ${(meshP - mesh).toFixed(0)}`);
    console.log(`  ${name.padEnd(42)} ${bad1.length ? 'FAILED — ' + bad1.join('; ')
      : `hollow, cup ${cup.t.toFixed(2)} (walls >= ${t.least.toFixed(3)}), ${((meshP - mesh) / 1000).toFixed(2)} cm³ less, weighed ${ratio.toFixed(4)}`}`);
    if (bad1.length) faults.push(name);
    fs.writeFileSync(path.join(outDir, `bin-light-${name.replace(/[^a-z0-9.]+/gi, '-').replace(/-+$/, '')}.stl`),
                     Buffer.from(G.stlBinary(light.polys, name)));
  }
  console.log(`  ${built} built light, ${kept} kept solid: ` + (faults.length ? `FAILED: ${faults.join('; ')}`
    : `every one closed and wound, the feet's outside the plain one's, walls at least ${thinMin.toFixed(3)} mm, ` +
      `weighed ${ratioLo.toFixed(4)} to ${ratioHi.toFixed(4)} of the mesh`));
  if (faults.length) bad++;
  /* The label shelf's underside comes down at 45 degrees to the feet's top (shelfFoot),
     past the floor's top wherever the shelf is deeper than the bin is tall over its floor,
     and on the light base that is into the back row's pockets. Weighed over a grid of
     heights, floors and shelves, on whole and half-size bins: every one built light within
     1.5% of its mesh, as every bin above. */
  {
    let n = 0, lo = Infinity, hi = 0;
    const off = [];
    for (const [u, v] of [[1, 1], [2, 1], [1.5, 0.5]]) for (const hUnits of [1, 2, 3])
      for (const floorT of [1.2, 2, 3, 4, 6]) for (const label of [8, 12, 20]) {
        const cfg = { u, v, hUnits, floorT, label, lightBase: true };
        if (lightWhy(cfg)) continue;
        const r = binVolume(cfg, 0.15).raw / enclosedVolume(buildBin(G, cfg).polys);
        n++; lo = Math.min(lo, r); hi = Math.max(hi, r);
        if (Math.abs(r - 1) > 0.015) off.push(`${u}x${v}x${hUnits} floor ${floorT} shelf ${label}: ${r.toFixed(4)}`);
      }
    console.log(`  label shelves over the pockets: ${n} built light, ` + (off.length ? `FAILED — ${off.length} off by over 1.5%: ${off.join('; ')}`
      : `weighed ${lo.toFixed(4)} to ${hi.toFixed(4)} of the mesh`));
    if (off.length || n < 100) bad++;
  }
}

console.log(bad ? `\n${bad} case(s) FAILED` : '\nall cases clean');
process.exit(bad ? 1 : 0);
