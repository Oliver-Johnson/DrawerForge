#!/usr/bin/env node
/* The STEP files for CAD (#25), read back without a CAD kernel.
 *
 * stepFile in src/core.js turns a part's mesh into a boundary representation: points,
 * edges and faces shared, flat regions merged into one face each, and the engines'
 * overlapping shells unioned into one solid where that can be done soundly. A kernel
 * (OpenCascade, through replicad's wasm build) read every file in the table on #25 back
 * as valid closed solids, but it is 23 MB and has no place in this repository. So this
 * file asks the text itself what a kernel would ask of it:
 *
 *   - it is ISO 10303-21: a header, a data section, every entity one well-formed line,
 *     every #reference defined, every name properly quoted;
 *   - each shell is closed: every edge used by exactly two faces, once each way, and
 *     V - E + F - (inner loops) = 2 - 2 x genus, even and at most 2;
 *   - every point of a face lies on that face's plane;
 *   - flat regions are merged: no edge has the same plane on both sides, and there are
 *     far fewer faces than the mesh has triangles;
 *   - the volume the file encloses is the volume of the mesh as a slicer prints it: the
 *     sum of its shells where they went out unmerged, and where they were unioned, the
 *     union, measured independently by vertical rays on a grid.
 *
 * Nothing open is written, so an open mesh must throw rather than produce a file.
 */
'use strict';
const G = require('../src/core.js');
const B = require('../src/bins/bin.js');

let fails = 0;
const check = (ok, what) => { if (!ok) { fails++; console.log('  FAIL ' + what); } return ok; };

/* ---- the file, as text -------------------------------------------------- */
function parse(text, what) {
  const lines = text.split('\n');
  check(lines[0] === 'ISO-10303-21;', `${what}: does not start with ISO-10303-21;`);
  check(text.endsWith('END-ISO-10303-21;\n'), `${what}: does not end with END-ISO-10303-21;`);
  const h = lines.indexOf('HEADER;'), d = lines.indexOf('DATA;'), e = lines.lastIndexOf('ENDSEC;');
  check(h === 1 && d > h && e > d, `${what}: sections out of order`);
  check(/FILE_SCHEMA\(\('AUTOMOTIVE_DESIGN \{ 1 0 10303 214 1 1 1 1 \}'\)\);/.test(text), `${what}: not AP214`);
  const ent = new Map();
  for (const l of lines.slice(d + 1, e)) {
    const m = /^#(\d+)=(.*);$/.exec(l);
    if (!check(m, `${what}: not an entity line: ${l.slice(0, 80)}`)) continue;
    check(!ent.has(+m[1]), `${what}: #${m[1]} defined twice`);
    // quotes paired (a doubled one is an apostrophe), brackets balanced outside them
    const body = m[2].replace(/'(?:[^']|'')*'/g, "''");
    check(!body.includes("'''") && (body.match(/'/g) || []).length % 2 === 0, `${what}: #${m[1]} quotes`);
    let depth = 0, ok = true;
    for (const c of body) { if (c === '(') depth++; if (c === ')') depth--; if (depth < 0) ok = false; }
    check(ok && depth === 0, `${what}: #${m[1]} brackets`);
    ent.set(+m[1], m[2]);
  }
  for (const [id, body] of ent)
    for (const r of body.replace(/'(?:[^']|'')*'/g, "''").match(/#\d+/g) || [])
      check(ent.has(+r.slice(1)), `${what}: #${id} refers to #${r.slice(1)}, which is not defined`);
  // units: millimetres, named once and listed by the context; and the 1e-5 mm uncertainty
  const mmId = [...ent].filter(([, b]) => b === '(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))').map(([i]) => i);
  check(mmId.length === 1, `${what}: not exactly one millimetre unit (SI_UNIT(.MILLI.,.METRE.))`);
  check(mmId.length === 1 && new RegExp(`GLOBAL_UNIT_ASSIGNED_CONTEXT\\(\\(#${mmId[0]},`).test(text), `${what}: the unit context does not list the millimetre`);
  check(mmId.length === 1 && text.includes(`LENGTH_MEASURE(1.E-05),#${mmId[0]},`), `${what}: the uncertainty is not LENGTH_MEASURE(1.E-05) in millimetres`);
  return ent;
}
const refs = (s) => (s.match(/#\d+/g) || []).map((r) => +r.slice(1));
const nums = (s) => s.match(/-?\d+\.\d*(?:E[-+]?\d+)?/g).map(Number);
const args = (body) => body.slice(body.indexOf('(') + 1, -1);

/* ---- the solids, as a kernel would see them ----------------------------- */
function solidsOf(ent, what, lim = { coplanar: 0, folds: 0 }, seen = { coplanar: 0, folds: 0 }) {
  const kind = (id) => (/^[A-Z_0-9]+/.exec(ent.get(id)) || [''])[0];   // a complex entity is '('
  const point = (id) => nums(args(ent.get(id)).replace(/^'[^']*',/, ''));
  const vertex = (id) => { check(kind(id) === 'VERTEX_POINT', `${what}: #${id} is not a vertex`); return refs(ent.get(id))[0]; };
  const out = [];
  for (const [id, body] of ent) {
    const k = kind(id);
    if (k !== 'MANIFOLD_SOLID_BREP' && k !== 'BREP_WITH_VOIDS') continue;
    const r = refs(body);
    const shells = [{ id: r[0], flip: false }];
    for (const o of r.slice(1)) {
      check(kind(o) === 'ORIENTED_CLOSED_SHELL' && /\.F\.\)$/.test(ent.get(o)), `${what}: a void is not reversed`);
      shells.push({ id: refs(ent.get(o))[0], flip: true });
    }
    let volume = 0;
    const sh = shells.map(({ id: s, flip }) => {
      check(kind(s) === 'CLOSED_SHELL', `${what}: #${s} is not a closed shell`);
      const faces = refs(ent.get(s)).map((f) => {
        check(kind(f) === 'ADVANCED_FACE' && /,\.T\.\)$/.test(ent.get(f)), `${what}: #${f} is not a face`);
        const fr = refs(ent.get(f)), plane = fr[fr.length - 1];
        check(kind(plane) === 'PLANE', `${what}: #${f} is not on a plane`);
        const ax = refs(ent.get(plane))[0], [loc, axis] = refs(ent.get(ax));
        const n = point(axis), p0 = point(loc);
        const loops = fr.slice(0, -1).map((b, bi) => {
          check(kind(b) === (bi ? 'FACE_BOUND' : 'FACE_OUTER_BOUND'), `${what}: #${b} bound kind`);
          return refs(ent.get(refs(ent.get(b))[0])).map((oe) => {
            const ec = refs(ent.get(oe))[0], fwd = /\.T\.\)$/.test(ent.get(oe));
            check(kind(ec) === 'EDGE_CURVE', `${what}: #${oe} is not an oriented edge`);
            const [v1, v2, line] = refs(ent.get(ec));
            check(kind(line) === 'LINE', `${what}: #${ec} is not a line`);
            const a = vertex(v1), b = vertex(v2);
            return { ec, from: fwd ? a : b, to: fwd ? b : a };
          });
        });
        return { id: f, n, p0, loops };
      });
      // every loop runs end to end; every edge used twice, once each way
      const use = new Map(), pts = new Set();
      let nLoops = 0;
      for (const f of faces) for (const L of f.loops) {
        nLoops++;
        L.forEach((e, i) => {
          check(e.to === L[(i + 1) % L.length].from, `${what}: a loop of #${f.id} is broken`);
          pts.add(e.from);
          const u = use.get(e.ec) || [];
          u.push({ f: f.id, dir: e.from });
          use.set(e.ec, u);
        });
      }
      for (const [ec, u] of use)
        check(u.length === 2 && u[0].dir !== u[1].dir && u[0].f !== u[1].f,
              `${what}: edge #${ec} is used ${u.length} times${u.length === 2 ? ', the same way' : ''}`);
      const chi = pts.size - use.size + faces.length - (nLoops - faces.length);
      check(chi % 2 === 0 && chi <= 2, `${what}: Euler characteristic ${chi}`);
      // every point on its face's plane, and no edge with one plane on both sides
      for (const f of faces) {
        const d0 = f.n[0] * f.p0[0] + f.n[1] * f.p0[1] + f.n[2] * f.p0[2];
        for (const L of f.loops) for (const e of L) {
          const q = point(e.from);
          check(Math.abs(f.n[0] * q[0] + f.n[1] * q[1] + f.n[2] * q[2] - d0) < 1e-5, `${what}: a point is off the plane of #${f.id}`);
        }
        f.d = d0;
      }
      const byId = new Map(faces.map((f) => [f.id, f]));
      let coplanar = 0, folds = 0;
      for (const u of use.values()) {
        const a = byId.get(u[0].f), b = byId.get(u[1].f), dot = a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2];
        if (dot > 1 - 1e-12 && Math.abs(a.d - b.d) < 1e-6) coplanar++;
        // two faces back to back on one plane: a folded sliver
        if (dot < -1 + 1e-9 && Math.abs(a.d + b.d) < 1e-6) folds++;
      }
      check(coplanar <= lim.coplanar, `${what}: ${coplanar} edges have the same plane on both sides (unmerged; ${lim.coplanar} allowed)`);
      check(folds <= lim.folds, `${what}: ${folds} edges fold one face back onto another (${lim.folds} allowed)`);
      seen.coplanar += coplanar; seen.folds += folds;
      // the volume the shell encloses: each face's loops by Newell, times its plane's offset
      let v = 0;
      for (const f of faces) {
        let ax = 0;
        for (const L of f.loops) {
          const m = [0, 0, 0];
          for (const e of L) {
            const a = point(e.from), b = point(e.to);
            m[0] += (a[1] - b[1]) * (a[2] + b[2]); m[1] += (a[2] - b[2]) * (a[0] + b[0]); m[2] += (a[0] - b[0]) * (a[1] + b[1]);
          }
          ax += (m[0] * f.n[0] + m[1] * f.n[1] + m[2] * f.n[2]) / 2;
        }
        v += f.d * ax / 3;
      }
      volume += flip ? -v : v;
      return { faces: faces.length, volume: v, flip };
    });
    check(sh[0].volume > 0, `${what}: the outside of a solid encloses no volume`);
    for (const s of sh.slice(1)) check(s.volume > 0, `${what}: a void, read reversed, encloses no volume`);
    out.push({ faces: sh.reduce((a, s) => a + s.faces, 0), volume, shells: sh.length });
  }
  return out;
}

/* The volume a slicer prints from overlapping closed shells, their union, by vertical rays:
   at each point of a grid, the crossings of every triangle, entering through a face seen
   from below and leaving through one seen from above, inside wherever any shell has been
   entered more often than left. Nothing here shares code with the union in core.js. */
function rayVolume(polys, h) {
  const tris = G.polysToTriangles(polys);
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const t of tris) for (const v of t)
    for (let k = 0; k < 2; k++) { lo[k] = Math.min(lo[k], v[k]); hi[k] = Math.max(hi[k], v[k]); }
  const off = 0.3183098861837907 * h, ny = Math.ceil((hi[1] - lo[1]) / h) + 1, nx = Math.ceil((hi[0] - lo[0]) / h) + 1;
  const rays = new Map();
  for (const [a, b, c] of tris) {
    const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(nz) < 1e-14) continue;
    const i0 = Math.max(0, Math.ceil((Math.min(a[0], b[0], c[0]) - lo[0] - off) / h));
    const i1 = Math.min(nx - 1, Math.floor((Math.max(a[0], b[0], c[0]) - lo[0] - off) / h));
    const j0 = Math.max(0, Math.ceil((Math.min(a[1], b[1], c[1]) - lo[1] - off) / h));
    const j1 = Math.min(ny - 1, Math.floor((Math.max(a[1], b[1], c[1]) - lo[1] - off) / h));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const x = lo[0] + off + i * h, y = lo[1] + off + j * h;
      const w0 = ((b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x)) / nz;
      const w1 = ((c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x)) / nz;
      if (w0 < 0 || w1 < 0 || w0 + w1 > 1) continue;
      const k = i * ny + j;
      if (!rays.has(k)) rays.set(k, []);
      rays.get(k).push([w0 * a[2] + w1 * b[2] + (1 - w0 - w1) * c[2], nz < 0 ? 1 : -1]);
    }
  }
  let vol = 0;
  for (const l of rays.values()) {
    l.sort((p, q) => p[0] - q[0]);
    let w = 0, from = 0;
    for (const [z, s] of l) {
      const was = w; w += s;
      if (was <= 0 && w > 0) from = z; else if (was > 0 && w <= 0) vol += z - from;
    }
  }
  return vol * h * h;
}
// the shells' volumes added up: what the file holds if they go out one solid each
const shellSum = (polys) => G.polysToTriangles(polys).reduce((a, t) =>
  a + (t[0][0] * (t[1][1] * t[2][2] - t[1][2] * t[2][1]) - t[0][1] * (t[1][0] * t[2][2] - t[1][2] * t[2][0]) +
       t[0][2] * (t[1][0] * t[2][1] - t[1][1] * t[2][0])) / 6, 0);

/* ---- the parts --------------------------------------------------------- */
const bin = (cfg) => () => B.buildBin(G, Object.assign({ arcSegs: 12 }, cfg)).polys;
const plate = (cfg) => () => {
  const c = Object.assign({}, G.DEFAULTS, cfg), L = G.computeLayout(c);
  const r = G.buildPiece(c, L, L.pieces[0]);
  return r.polys || r;
};
const ONE = { marginMode: 'custom', mLeft: 0, mRight: 0, mFront: 0, mBack: 0 };
/* `one`: must come out as a single solid. `voids`: as one, with voids in it. `bodies`: the
   union is not used (raised letters, which the union cannot yet mend), and the file is
   one solid for each of the engine's shells. Each line is something measured; a change
   that makes a part worse fails here, and one that makes it better has to say so. */
const PARTS = [
  { name: 'bin 1x1x3', make: bin({ u: 1, v: 1, hUnits: 3 }), one: true, ray: 0.08 },
  { name: 'bin 2x1x3 dividers', make: bin({ u: 2, v: 1, hUnits: 3, divX: 1 }), one: true },
  { name: 'bin 2x1x3 scoop, label shelf', make: bin({ u: 2, v: 1, hUnits: 3, scoop: 8, label: 12 }), one: true },
  { name: 'bin 1x1x3 magnets and screws', make: bin({ u: 1, v: 1, hUnits: 3, magnets: true, screws: true, holesEvery: true }), one: true },
  { name: 'bin 1.5x1x3 half size', make: bin({ u: 1.5, v: 1, hUnits: 3 }), one: true },
  { name: 'bin L of 3 cells', make: bin({ u: 2, v: 2, hUnits: 3, cells: [[0, 0], [1, 0], [0, 1]] }), one: true, voids: true },
  { name: 'bin 1x1x3 raised note', make: bin({ u: 1, v: 1, hUnits: 3, note: 'M3', labelMode: 1, label: 12 }), bodies: true },
  { name: 'plate 2x2', make: plate(Object.assign({ drawerW: 84, drawerD: 84 }, ONE)), one: true, ray: 0.1 },
  { name: 'plate 2x2 magnets', make: plate(Object.assign({ drawerW: 84, drawerD: 84, magnets: true }, ONE)), one: true },
  { name: 'plate dovetail piece', make: plate({ drawerW: 300, drawerD: 300, bedW: 180, bedD: 180 }), one: true },
  { name: 'plate half cells', make: plate({ drawerW: 107, drawerD: 108, marginMode: 'half', strips: [1, 1] }), one: true },
  // a pinch point (4 AA holes at 8 segments): two fans meet at a point, and stepFans gives each its own
  { name: 'bin 1x1x4 AA holes, 8 segments (fans)', make: bin({ u: 1, v: 1, hUnits: 4, insert: 1, arcSegs: 8, holes: 4 }), one: true },
  // the light base (feat-21): every foot a hollow cup open into the cavity, not an open shell
  { name: 'bin 1x1x3 light base', make: bin({ u: 1, v: 1, hUnits: 3, lightBase: true }), one: true },
  /* Folded slivers (issue #130): the union leaves triangles of about 1e-4 mm² back to back
     with their neighbours on one plane, caps over spots the cups' shared underside covers
     twice here, and triangles the weld turned over on the edge plate's top and bottom.
     stepMerged takes them into their plane's face, so each plane is one face, nothing folds,
     and the volume is unchanged (4,940 faces here and 4,371 on the plate before). */
  { name: 'bin 2x2x3 light base', make: bin({ u: 2, v: 2, hUnits: 3, lightBase: true }), one: true, ray: 0.1 },
  { name: 'plate edge cells 21/41, r 4.88', make: plate({ drawerW: 105, drawerD: 125.9, marginMode: 'edge', outerRadius: 4.88 }), one: true, ray: 0.1 },
  // the union can give up (a gap): then one solid per shell, every one closed, never an open shell
  { name: 'bin 2x1x3 light base', make: bin({ u: 2, v: 1, hUnits: 3, lightBase: true }), anyShells: true },
  { name: 'plate bosses that abut', make: plate(Object.assign({ drawerW: 84, drawerD: 84, magnets: true, baseMode: 'bosses' }, ONE)), one: true },
];

console.log('part                              tris  faces  solids  file KB   volume (mm3)');
for (const p of PARTS) {
  const polys = p.make();
  let r;
  try { r = G.stepFile(p.name, polys); } catch (e) { check(false, `${p.name}: ${e.message}`); continue; }
  const ent = parse(r.text, p.name);
  const seen = { coplanar: 0, folds: 0 };
  const solids = solidsOf(ent, p.name, p.lim || { coplanar: 0, folds: 0 }, seen);
  const tris = G.polysToTriangles(polys).length;
  const vol = solids.reduce((a, s) => a + s.volume, 0);
  console.log(`${p.name.padEnd(32)} ${String(tris).padStart(6)} ${String(r.faces).padStart(6)} ${String(solids.length).padStart(7)}` +
              ` ${String(Math.round(r.text.length / 1024)).padStart(8)}   ${vol.toFixed(1)}`);
  check(solids.length === r.solids, `${p.name}: ${solids.length} solids in the file, ${r.solids} reported`);
  if (p.lim) console.log(`${''.padEnd(32)} held to its measured limit: ${r.faces} faces (${p.lim.faces} allowed), ${seen.coplanar} unmerged edges, ${seen.folds} folds`);
  check(p.lim ? r.faces <= p.lim.faces : r.faces < tris / 2, `${p.name}: ${r.faces} faces from ${tris} triangles: the flat regions were not merged`);
  if (p.one) {
    check(r.fused && solids.length === 1, `${p.name}: ${solids.length} solids, not one (${r.why || 'fused'})`);
    check(!!p.voids === solids.some((s) => s.shells > 1), `${p.name}: voids ${p.voids ? 'expected' : 'not expected'}`);
  }
  if (p.anyShells) check(solids.length === r.solids && solids.length >= 1 && (r.fused || Math.abs(vol - shellSum(polys)) < 1e-6 * vol), `${p.name}: ${solids.length} solids, ${vol.toFixed(1)} mm3`);
  if (p.bodies) {
    check(!r.fused && solids.length === r.shells, `${p.name}: now ${solids.length} solids: if the union holds, move it to "one"`);
    check(Math.abs(vol - shellSum(polys)) < 1e-6 * vol, `${p.name}: ${vol} mm3 is not the sum of its shells`);
  }
  if (p.ray) {
    const ray = rayVolume(polys, p.ray), sum = shellSum(polys);
    check(Math.abs(vol - ray) < 0.004 * ray, `${p.name}: ${vol.toFixed(1)} mm3 in the file, ${ray.toFixed(1)} by rays`);
    check(sum - vol > 0.01 * vol, `${p.name}: the union is no smaller than its shells added up (${sum.toFixed(1)})`);
  }
}

/* ---- names, numbers, and what must not be written ------------------------ */
{
  const box = (x0, x1) => G.extrudePoly([[x0, 0], [x1, 0], [x1, 10], [x0, 10]], 0, 10);
  const r = G.stepFile("Dan's bin é \\ 😀", box(0, 10));
  check(r.text.includes("PRODUCT('Dan''s bin \\X2\\00E9\\X0\\ \\\\ \\X4\\0001F600\\X0\\'"), 'a name is not encoded as ISO 10303-21 has it');
  const s = solidsOf(parse(r.text, 'a box'), 'a box');
  check(s.length === 1 && s[0].faces === 6 && Math.abs(s[0].volume - 1000) < 1e-6, 'a box is not one solid of six faces and 1000 mm3');
  // a REAL has its point, and a zero is never written -0
  const reals = r.text.split('\n').filter((l) => /=(CARTESIAN_POINT|DIRECTION|VECTOR)\(/.test(l))
    .flatMap((l) => l.replace(/#\d+/g, '').replace(/'[^']*'/g, '').match(/-?[\d.]+(?:E[-+]?\d+)?/g));
  check(reals.length > 0 && reals.every((x) => x.includes('.') && !/^-0\.0*$/.test(x)), 'a REAL written without its point, or as -0');
  // two boxes overlapping: one solid of the union's volume, with its six faces whole
  const u = G.stepFile('two', box(0, 10).concat(box(5, 15)));
  const us = solidsOf(parse(u.text, 'two boxes'), 'two boxes');
  check(u.fused && us.length === 1 && us[0].faces === 6 && Math.abs(us[0].volume - 1500) < 1e-6,
        `two overlapping boxes: ${us.length} solids, ${us[0] && us[0].faces} faces, ${us[0] && us[0].volume} mm3`);
  // straightened: the points on the long edges where the second box began are gone
  const cnt = (t, n) => (t.match(new RegExp(`=${n}\\(`, 'g')) || []).length;
  check(cnt(u.text, 'VERTEX_POINT') === 8 && cnt(u.text, 'EDGE_CURVE') === 12,
        `two overlapping boxes: ${cnt(u.text, 'VERTEX_POINT')} vertices, ${cnt(u.text, 'EDGE_CURVE')} edges, not 8 and 12`);
  // apart, two solids
  const a = G.stepFile('apart', box(0, 10).concat(box(20, 30)));
  check(a.solids === 2 && a.fused, 'two boxes apart are not two solids');
  // an open mesh has no solid: it throws, rather than writing an open shell
  let threw = false;
  try { G.stepFile('open', box(0, 10).slice(1)); } catch (e) { threw = true; }
  check(threw, 'an open mesh was written');
}

console.log(fails ? `\n${fails} STEP check(s) failed` : '\nall STEP checks pass');
process.exit(fails ? 1 : 0);
