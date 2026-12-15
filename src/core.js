
/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Drawerforge — https://drawerforge.co.uk — Copyright (C) 2026 Oliver Johnson
 * GNU AGPL v3 or later, with additional terms under section 7: see LICENSE and NOTICE.
 * Additional permission: the files this program generates — STL, 3MF, STEP, ZIP — are not
 * covered by this licence. The models you make with it are yours. */
/* Drawerforge — Gridfinity geometry core.
   Self-contained CSG (BSP) + gridfinity builders + binary STL writer.
   Runs in browser and Node (module.exports guard at bottom). */
'use strict';

const EPS = 1e-5;

// ---------- vectors ----------
const V = {
  sub: (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]],
  add: (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]],
  scale: (a, s) => [a[0]*s, a[1]*s, a[2]*s],
  dot: (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2],
  cross: (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  unit: (a) => { const l = V.len(a); return [a[0]/l, a[1]/l, a[2]/l]; },
  lerp: (a, b, t) => [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t],
};

// ---------- polygon / plane ----------
function planeFromPoints(a, b, c) {
  const n = V.unit(V.cross(V.sub(b, a), V.sub(c, a)));
  return { n, w: V.dot(n, a) };
}
function makePoly(verts) {
  // pick 3 well-spread verts for a stable plane
  let plane = null;
  for (let i = 2; i < verts.length; i++) {
    const n = V.cross(V.sub(verts[1], verts[0]), V.sub(verts[i], verts[0]));
    if (V.len(n) > 1e-9) { plane = planeFromPoints(verts[0], verts[1], verts[i]); break; }
  }
  if (!plane) return null;
  return { verts, plane };
}
function flipPoly(p) {
  return { verts: p.verts.slice().reverse(), plane: { n: V.scale(p.plane.n, -1), w: -p.plane.w } };
}

// ---------- BSP ----------
const COPLANAR = 0, FRONT = 1, BACK = 2, SPANNING = 3;
function splitPolygon(plane, poly, coplanarFront, coplanarBack, front, back) {
  /* A polygon that carries this exact plane is coplanar with it, whatever its vertices
     say. Classifying by vertex distance alone is what let `build` fail to terminate: it
     takes a splitting plane from one of the polygons it is about to sort, and if that
     polygon's own vertices have drifted off it by more than EPS — a repaired mesh can be
     a micron out — then nothing lands in the node, every polygon goes to the same child,
     and the child repeats the choice forever. Growing a tree until the heap runs out is
     an alarming way to find that out. */
  const pn = poly.plane;
  const dn = pn.n[0]*plane.n[0] + pn.n[1]*plane.n[1] + pn.n[2]*plane.n[2];
  if (dn > 1 - 1e-9 && Math.abs(pn.w - plane.w) < 1e-9) { coplanarFront.push(poly); return; }
  if (dn < -1 + 1e-9 && Math.abs(pn.w + plane.w) < 1e-9) { coplanarBack.push(poly); return; }
  let polyType = 0;
  const types = [];
  for (const v of poly.verts) {
    const t = V.dot(plane.n, v) - plane.w;
    const type = (t < -EPS) ? BACK : (t > EPS) ? FRONT : COPLANAR;
    polyType |= type; types.push(type);
  }
  switch (polyType) {
    case COPLANAR:
      (V.dot(plane.n, poly.plane.n) > 0 ? coplanarFront : coplanarBack).push(poly); break;
    case FRONT: front.push(poly); break;
    case BACK: back.push(poly); break;
    case SPANNING: {
      const f = [], b = [];
      const n = poly.verts.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ti = types[i], tj = types[j];
        const vi = poly.verts[i], vj = poly.verts[j];
        if (ti !== BACK) f.push(vi);
        if (ti !== FRONT) b.push(vi);
        if ((ti | tj) === SPANNING) {
          const t = (plane.w - V.dot(plane.n, vi)) / V.dot(plane.n, V.sub(vj, vi));
          const v = V.lerp(vi, vj, t);
          f.push(v); b.push(v);
        }
      }
      if (f.length >= 3) { const p = makePoly(f); if (p) { p.plane = poly.plane; front.push(p); } }
      if (b.length >= 3) { const p = makePoly(b); if (p) { p.plane = poly.plane; back.push(p); } }
      break;
    }
  }
}
/* Named BspNode, not Node, and the prefix is load-bearing rather than decorative. This
   file is SPLICED into the page, so a bare `class Node` at top level shadows the DOM's
   Node for every script that follows it — `Node.DOCUMENT_POSITION_PRECEDING` reads
   undefined on both tools, and an assertion comparing against undefined passes while
   measuring nothing. That is what it did in test/ui/a11y.spec.js, which now says
   window.Node to route around it. Nothing here needs the name. */
class BspNode {
  constructor(polys) { this.plane = null; this.front = null; this.back = null; this.polys = []; if (polys) this.build(polys); }
  invert() {
    const stack = [this];
    while (stack.length) {
      const nd = stack.pop();
      for (let i = 0; i < nd.polys.length; i++) nd.polys[i] = flipPoly(nd.polys[i]);
      if (nd.plane) nd.plane = { n: V.scale(nd.plane.n, -1), w: -nd.plane.w };
      const t = nd.front; nd.front = nd.back; nd.back = t;
      if (nd.front) stack.push(nd.front);
      if (nd.back) stack.push(nd.back);
    }
  }
  clipPolygons(polys) {
    // iterative: worklist of (node, polys)
    let out = [];
    const stack = [[this, polys]];
    while (stack.length) {
      const [nd, ps] = stack.pop();
      if (!nd.plane) { out = out.concat(ps); continue; }
      const front = [], back = [];
      for (const p of ps) splitPolygon(nd.plane, p, front, back, front, back);
      if (nd.front) { if (front.length) stack.push([nd.front, front]); }
      else out = out.concat(front);
      if (nd.back && back.length) stack.push([nd.back, back]);
      // no back child => back polys are inside: dropped
    }
    return out;
  }
  clipTo(bsp) {
    const stack = [this];
    while (stack.length) {
      const nd = stack.pop();
      nd.polys = bsp.clipPolygons(nd.polys);
      if (nd.front) stack.push(nd.front);
      if (nd.back) stack.push(nd.back);
    }
  }
  allPolygons() {
    let ps = [];
    const stack = [this];
    while (stack.length) {
      const nd = stack.pop();
      ps = ps.concat(nd.polys);
      if (nd.front) stack.push(nd.front);
      if (nd.back) stack.push(nd.back);
    }
    return ps;
  }
  build(polys) {
    const stack = [[this, polys]];
    while (stack.length) {
      const [nd, ps] = stack.pop();
      if (!ps.length) continue;
      if (!nd.plane) {
        const mid = ps[ps.length >> 1];
        nd.plane = { n: mid.plane.n.slice(), w: mid.plane.w };
      }
      const front = [], back = [];
      for (const p of ps) splitPolygon(nd.plane, p, nd.polys, nd.polys, front, back);
      if (front.length) { if (!nd.front) nd.front = new BspNode(); stack.push([nd.front, front]); }
      if (back.length) { if (!nd.back) nd.back = new BspNode(); stack.push([nd.back, back]); }
    }
  }
}
/* ---------- repairing what a BSP subtraction leaves behind ----------
 *
 * csgSubtract was "lossy whatever it was handed": a watertight box minus a watertight
 * prism came back with boundary edges for an interior hole, a blind pocket, an edge
 * notch and a corner bite alike. None of that was material going missing. The surface
 * was closed all along; its CONNECTIVITY was not, in two separate ways, and both have
 * to be repaired before the mesh will satisfy a slicer.
 *
 * 1. T-junctions. A split plane cuts every polygon it crosses in two, but a polygon it
 *    merely grazes along an edge passes through whole. The long edge then faces two
 *    short ones with a vertex sitting in its middle, and the manifold check counts three
 *    edges used once each where the mesh is in fact sealed. It cannot be fixed during
 *    the splits — the two sides are cut at unrelated depths of the tree and neither
 *    knows about the other — so it is a pass over the finished soup.
 *
 * 2. Micron slivers. Where two cutter planes cross a face at a shallow angle they carve
 *    the same corner twice, a couple of microns apart, and the polygon between the two
 *    cuts has no thickness worth the name. Merging its ends is not a fudge to satisfy
 *    the audit: at that size the two vertices are one point in every representation
 *    downstream, and an STL stores float32.
 *
 * Both repairs want the same thing first — every vertex reduced to an integer id — so
 * they share one pass. That is not tidiness: string-keyed maps over every vertex and
 * every edge, rebuilt for each of the 126 subtractions a screwed plate performs, cost
 * more than the whole CSG they were repairing.
 *
 * This function is the fix, not decoration. Disable it and the four minimum CSG cases in
 * plate-audit.js all fail, magnets go to 3207 bad edges and screws to 8389. Everything
 * else in this file's CSG changes is an optimisation sitting on top of it.
 */
/* Two points this close are one point. Chosen by measurement rather than by argument:
   across a sweep of connectors, mounting options and smoothnesses, 1e-3 left six
   configurations leaking at the arcSegs the tool actually ships (6 — it is not a UI
   control), including both magnet-from-above options; 2e-3 leaves none. It is a trade
   and not a free win: at arcSegs 8 and 16, which nothing can currently select, two
   configurations go the other way, and volumes move by up to 0.1 mm3 on a 54000 mm3
   plate. An earlier version of this comment called 1e-3 principled because it matched
   checkManifold's rounding. That is a consistency argument with the measuring
   instrument, not a correctness one, and it was choosing the worse number. */
const VTOL = 2e-3;

/* The faces healCsgSeams fanned from their average, each on the triangles it fanned it
   into (`fan`), so that a cut can be taken again on a solid with those faces whole
   (unfanned). Every repair keeps it, for a retry that is wanted about once in a hundred
   designs, so it has to cost next to nothing: a WeakMap beside the polygons made every
   plate build about 10% slower, and a field on the triangle is within the noise
   (docs/ENGINE.md). Nothing copies a polygon but by naming its verts and plane, so only
   the triangles a repair handed back, as it handed them back, carry one.
 *
   Why a cut would want them whole. A face a couple of microns wide, left where a plane
   crossed a facet just past VTOL from its corner, is fanned from its average, and every
   spoke of the fan runs within a couple of microns of the face's sides. A later cut whose
   plane crosses the fan near that average crosses two spokes about a micron apart, the
   weld makes one point of the crossings and the face's corner beside them, and a triangle
   of the fan turns over: a fold that every nudge in x and y leaves, since a horizontal
   plane does not move with them (#95: a screw's counterbore flat 2.6 microns from a
   boss's arc corner, under a wall key's recess ceiling at 45.3 mm; a puzzle key's lobe
   3.1 microns from the socket's corner facet, under the rim's box (#83) at 39.13 mm).
   Whole, the face is a strip the plane crosses on its two long sides, 2.6 or 3.1 microns
   apart, and nothing is welded.
 *
   But a face put back whole is the face that was fanned because it has a straight run,
   and the cut taken again leaves most of them untouched. A face the cut does not touch,
   and a piece of one it splits, comes out of healCsgSeams as clean, whole, and
   polysToTriangles fans it from its first corner, where the straight run makes triangles
   with no area ("back to polygons" in healCsgSeams says why). float32 gives those a
   direction, so the file a user downloads read back with folds where the mesh had none:
   132, 73 and 95 at #89's 39.5 and 42.5 mm and #95's 45.3 mm, against none on main. So
   each face put back whole gets a plane of its own, in WHOLE, and every split carries it
   to the pieces (splitPolygon); healCsgSeams counts any face on such a plane as mended,
   and lays it out as it lays out any other: an untouched face fanned from its average
   again, the same triangles it had, and a piece of one fanned or laid out by the rules
   there. */
const WHOLE = new WeakSet();
let wholeMade = false;   // nothing is in WHOLE yet: the weld need not ask (see healCsgSeams)
// a solid with every face its repair fanned put back as the one face, where all its
// triangles are still there as they were handed back, each on a plane of its own (WHOLE)
function unfanned(polys) {
  const have = new Map();
  for (const p of polys) {
    const f = p.fan;
    if (f) have.set(f, (have.get(f) || 0) + 1);
  }
  if (!have.size) return polys;
  const out = [], done = new Set();
  for (const p of polys) {
    const f = p.fan;
    if (!f || have.get(f) !== f.n) out.push(p);
    else if (!done.has(f)) {
      done.add(f);
      const plane = { n: f.plane.n, w: f.plane.w };
      WHOLE.add(plane); wholeMade = true;
      out.push({ verts: f.verts, plane });
    }
  }
  return out;
}
/* A solid with every face whose corners stand further off its plane than the weld reaches
   (VTOL) given the plane through its corners instead (Newell's normal, through their
   average), where that plane is within a few degrees of the one it had. healCsgSeams lets
   a mended face keep its parent's plane while the weld moves its corners (see BspNode),
   and a later cut reads the two apart: it splits the face where its corners put it, and
   clips its own walls where the face's plane says it is, so the seam between them can
   open where they stand more than VTOL apart. For a last cut that comes out open (see
   buildPiece's rim box). */
function replaned(polys) {
  let moved = false;
  const out = polys.map((p) => {
    const vs = p.verts, { n, w } = p.plane;
    if (!vs.some((v) => Math.abs(V.dot(n, v) - w) > VTOL)) return p;
    const m = [0, 0, 0], c = [0, 0, 0];
    for (let i = 0; i < vs.length; i++) {
      const a = vs[i], b = vs[(i + 1) % vs.length];
      m[0] += (a[1] - b[1]) * (a[2] + b[2]); m[1] += (a[2] - b[2]) * (a[0] + b[0]); m[2] += (a[0] - b[0]) * (a[1] + b[1]);
      c[0] += a[0] / vs.length; c[1] += a[1] / vs.length; c[2] += a[2] / vs.length;
    }
    const l = V.len(m);
    if (l < 1e-9 || V.dot(m, n) < 0.99 * l) return p;
    moved = true;
    const u = V.scale(m, 1 / l);
    return { verts: vs, plane: { n: u, w: V.dot(u, c) } };
  });
  return moved ? out : polys;
}
/* Coplanar folds, as test/orientation.js counts them: an edge, its ends to a thousandth,
   used by exactly two triangles that lie back to back. For a last cut to ask of itself
   whether the piece would keep one (see refold in buildPiece). With `written`, of the
   triangles as stlBinary writes them, every corner in float32: what a slicer reads. */
function foldsIn(polys, written) {
  const key = (v) => Math.round(v[0] * 1000) + ',' + Math.round(v[1] * 1000) + ',' + Math.round(v[2] * 1000);
  const f32 = (v) => [Math.fround(v[0]), Math.fround(v[1]), Math.fround(v[2])];
  const at = new Map();
  for (const p of polys) {
    const vs = written ? p.verts.map(f32) : p.verts;
    for (let i = 2; i < vs.length; i++) {
      const t = [vs[0], vs[i - 1], vs[i]];
      const x = V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0])), l = Math.sqrt(V.dot(x, x));
      const u = l < 1e-12 ? null : V.scale(x, 1 / l);
      for (let e = 0; e < 3; e++) {
        const a = key(t[e]), b = key(t[(e + 1) % 3]), k = a < b ? a + '|' + b : b + '|' + a;
        const l2 = at.get(k);
        if (l2) l2.push(u); else at.set(k, [u]);
      }
    }
  }
  let n = 0;
  for (const l of at.values()) if (l.length === 2 && l[0] && l[1] && V.dot(l[0], l[1]) < -0.999999) n++;
  return n;
}
/* The triangles polysToTriangles makes with no area to speak of (healCsgSeams' sound
   test, 1e-9): a face with a straight run fanned from a corner on it. "Back to polygons"
   in healCsgSeams keeps them out of what it hands back; a last cut taken again (refold)
   asks it of itself too. */
function flatIn(polys) {
  let n = 0;
  for (const p of polys) {
    const vs = p.verts;
    for (let i = 2; i < vs.length; i++)
      if (V.len(V.cross(V.sub(vs[i - 1], vs[0]), V.sub(vs[i], vs[0]))) < 1e-9) n++;
  }
  return n;
}

function healCsgSeams(polys, again) {
  if (!polys.length) return polys;

  /* ---- one vertex table for the whole soup, bucketed as it is built ----
   * Buckets are VTOL cubes, hashed to a 32-bit integer rather than keyed by a string of
   * the three cell coordinates. Two cells can land in one bucket, which costs nothing:
   * every use of a bucket compares coordinates anyway. Every use of a STRING, on the
   * other hand, cost most of the time this whole repair takes. */
  const hash = (cx, cy, cz) => ((cx * 73856093) ^ (cy * 19349663) ^ (cz * 83492791)) | 0;
  const verts = [], buckets = new Map();
  const idOf = (v) => {
    const cx = Math.floor(v[0]/VTOL), cy = Math.floor(v[1]/VTOL), cz = Math.floor(v[2]/VTOL);
    const k = hash(cx, cy, cz);
    let b = buckets.get(k);
    if (!b) { b = []; buckets.set(k, b); }
    for (const i of b) {
      const w = verts[i];
      if (w[0] === v[0] && w[1] === v[1] && w[2] === v[2]) return i;
    }
    b.push(verts.length); verts.push(v);
    return verts.length - 1;
  };
  let faces = polys.map((p) => p.verts.map(idOf));
  let planes = polys.map((p) => p.plane);

  /* Edges are keyed by one number rather than a string of two, which ids make possible
     and which the profile insisted on. Ids beyond 2^26 would collide; a soup that large
     would have exhausted memory long before, and this says so if it ever does not. */
  const EKEY = 1 << 26;
  if (verts.length >= EKEY) throw new Error(`healCsgSeams: ${verts.length} vertices overflows the edge key`);

  /* A face may be dropped only if every undirected edge in it appears an EVEN number of
     times. Then removing it cannot change any edge's parity, and a closed cycle that
     retraces every one of its edges encloses no area either, so the volume is untouched.
     A real polygon uses each edge once and can never qualify. This is the whole test for
     "this face is not really there", and it is arithmetic rather than a judgement call —
     which matters, because the two places it is needed throw up quite different-looking
     degeneracies and an ad-hoc check for one of them missed the other. */
  const retraced = (f) => {
    const seen = new Map();
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      const k = a < b ? a * EKEY + b : b * EKEY + a;
      seen.set(k, (seen.get(k) || 0) + 1);
    }
    for (const c of seen.values()) if (c % 2) return false;
    return true;
  };

  /* ---- collapse the slivers ----
   * Grouping has to be by DISTANCE and not by a rounding grid: rounding puts 52.0611 and
   * 52.0618 either side of a cell wall and leaves the sliver between them intact, which
   * was the last handful of bad edges on a screwed plate. The bound is deliberately the
   * one checkManifold rounds by, so any two vertices this leaves distinct are still
   * distinct there too — the two never disagree about what is one point. */
  const parent = verts.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  verts.forEach((v, i) => {
    const cx = Math.floor(v[0]/VTOL), cy = Math.floor(v[1]/VTOL), cz = Math.floor(v[2]/VTOL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const b = buckets.get(hash(cx+dx, cy+dy, cz+dz));
      if (!b) continue;
      for (const j of b) {
        if (j <= i) continue;
        const w = verts[j];
        if (Math.abs(v[0]-w[0]) > VTOL || Math.abs(v[1]-w[1]) > VTOL || Math.abs(v[2]-w[2]) > VTOL) continue;
        const ra = find(i), rb = find(j);
        if (ra !== rb) parent[ra] = rb;
      }
    }
  });

  /* Move every vertex onto its group's representative. A polygon whose corners have
     merged loses the collapsed corner; one left with fewer than three, or one that has
     folded onto itself like A-B-A-D, goes entirely. */
  const dirty = [];
  {
    const nf = [], np = [];
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi], keep = [];
      let moved = false;
      for (let i = 0; i < f.length; i++) {
        const a = find(f[i]), b = find(f[(i + 1) % f.length]);
        if (a !== f[i]) moved = true;
        if (a !== b) keep.push(a);
      }
      if (keep.length < 3 || retraced(keep)) continue;
      nf.push(keep); np.push(planes[fi]); dirty.push(moved || keep.length !== f.length || (wholeMade && WHOLE.has(planes[fi])));
    }
    faces = nf; planes = np;
  }

  /* ---- put the missing vertices back into the long edges ----
   * A subdivided edge leaves BOTH sides under-used: the long edge is used once, and so
   * is each half. That prunes the work at both ends — only edges already counted wrong
   * can need a vertex, and only the endpoints of those edges can be the vertex they
   * need. On a screwed plate that is a few hundred edges against a few hundred points
   * instead of a hundred thousand against a hundred thousand.
   *
   * Inserting can expose a further T-junction on a longer edge, hence the loop. Two
   * passes is the most anything here has needed; the cap is headroom, and it THROWS if
   * it is ever reached with work still to do (after the one more go described where it
   * is reached) rather than quietly returning a mesh with holes in it. Silent partial
   * success is the failure this project keeps rediscovering — earTriangulate does it,
   * and it shipped bins with 218 boundary edges.
   *
   * The distance tolerance is VTOL and not something tighter: the collapse above may
   * just have moved a vertex that far, and a weld that cannot reach it would leave the
   * T-junction it was meant to close. */
  const PASSES = 6;
  let pass = 0, put = [];   // the points this pass put into edges, and the edges' ends
  for (; pass < PASSES; pass++) {
    put = [];
    /* Count polygon edges, not triangle edges — a fan's diagonals always pair up inside
       the fan, so the two counts differ only by matched pairs. */
    const use = new Map();
    for (const f of faces)
      for (let i = 0; i < f.length; i++) {
        const a = f[i], b = f[(i + 1) % f.length];
        const k = a < b ? a * EKEY + b : b * EKEY + a;
        use.set(k, (use.get(k) || 0) + 1);
      }
    const cand = new Set(), suspect = new Set();
    for (const [k, c] of use) {
      if (c === 2) continue;
      suspect.add(k);
      cand.add(Math.floor(k / EKEY)); cand.add(k % EKEY);
    }
    if (!cand.size) break;
    /* Sorted on x, so an edge only looks at the candidates inside its own x span. Even
       a few hundred against a few hundred is 30 million projections on a screwed plate
       when every edge sees every point; the window and the box test take it to a few
       hundred thousand. */
    const pts = [...cand].sort((p, q) => verts[p][0] - verts[q][0]);
    const px = pts.map((i) => verts[i][0]);
    const from = (x) => {
      let lo = 0, hi = px.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (px[m] < x) lo = m + 1; else hi = m; }
      return lo;
    };

    let changed = false;
    for (let fi = 0; fi < faces.length; fi++) {
      const f = faces[fi], grown = [];
      let touched = false;
      for (let i = 0; i < f.length; i++) {
        const ia = f[i], ib = f[(i + 1) % f.length];
        grown.push(ia);
        if (!suspect.has(ia < ib ? ia * EKEY + ib : ib * EKEY + ia)) continue;
        const a = verts[ia], b = verts[ib];
        const dx = b[0]-a[0], dy = b[1]-a[1], dz = b[2]-a[2];
        const L2 = dx*dx + dy*dy + dz*dz;
        if (L2 < 1e-12) continue;
        const xhi = (dx > 0 ? b[0] : a[0]) + VTOL;
        const ylo = (dy > 0 ? a[1] : b[1]) - VTOL, yhi = (dy > 0 ? b[1] : a[1]) + VTOL;
        const zlo = (dz > 0 ? a[2] : b[2]) - VTOL, zhi = (dz > 0 ? b[2] : a[2]) + VTOL;
        const hits = [];
        for (let s = from((dx > 0 ? a[0] : b[0]) - VTOL); s < px.length && px[s] <= xhi; s++) {
          const q = pts[s];
          if (q === ia || q === ib) continue;
          const p = verts[q];
          if (p[1] < ylo || p[1] > yhi || p[2] < zlo || p[2] > zhi) continue;
          const ux = p[0]-a[0], uy = p[1]-a[1], uz = p[2]-a[2];
          const t = (ux*dx + uy*dy + uz*dz) / L2;
          if (t <= 0 || t >= 1) continue;
          const ox = ux - dx*t, oy = uy - dy*t, oz = uz - dz*t;
          if (ox*ox + oy*oy + oz*oz > VTOL * VTOL) continue;
          hits.push([t, q]);
        }
        if (!hits.length) continue;
        hits.sort((x, y) => x[0] - y[0]);
        for (const [, q] of hits) { grown.push(q); put.push(q); }
        put.push(ia, ib);
        touched = true;
      }
      if (!touched) continue;
      faces[fi] = grown; dirty[fi] = true; changed = true;
    }
    if (!changed) break;
  }
  /* Out of passes with the same few points still going into each other's edges. Three cut
     lines that cross a face within a couple of microns of one point leave a triangle a
     couple of microns on a side there. Each corner is just over VTOL from the other two,
     so the collapse keeps all three, and each is within VTOL of the line through the other
     two, so this loop puts one corner into the edge between the others, then a second
     corner back into the edge that made, and so on for as many passes as it is given.
     That was #76, a dovetail plate at 39.07 mm with a 2.34 mm counterbore: two facets of
     the socket's sloped wall at the cell's corner, carried down from 5.3 mm by the cell's
     tree, cross the counterbore's ceiling 2 microns from an edge of the ceiling's own, and
     40 passes do not settle it any more than 6 do.

     At that size the three corners are one point, and the collapse would have said so
     had they been a hair closer: it already makes one point of two that are each within
     VTOL of a third, up to two VTOL apart. So the points the last pass was still putting
     in, and the ends of the edges it put them in, that lie within two VTOL of each other
     become one; every vertex of the input that collapsed onto one of them goes with it;
     and the repair runs once more from the start. Only here: a soup that settles inside
     the passes never comes this way and is repaired exactly as before. That is nearly
     every soup, but not every one. None of 1,100 random plates of every joint and mount
     ran out; the turned cutters of a cell cut again do on a few engine-only cells (see
     the fastener cut in buildPiece), and so does a jigsaw plate at 41.24 mm with magnets
     from above and a 3.126 mm counterbore, on the first cut of both its pieces, with
     main's 7.504 mm head over a 3 mm shank (the bores 7.504 cos(π/14) and 3 cos(π/12) here,
     where a bore's flats stand on its size) cut apart from the magnet's pocket. Here that
     head is cut as the pocket (MOUNT_BORE.head.snap) and the plate builds whole; the audit
     cuts it apart again to reach this guard.

     The second run is kept only if it comes out closed, and that jigsaw plate is why.
     The merge lets its repair settle, but open, and returned that was 55 bad edges on
     each piece with Download on, where before the same pieces failed to build and the
     page said so; with a 2.264 mm magnet the cut was open by four edges and the piece
     came out closed but folded. So a second run that does not settle throws, as does one
     that settles open, or one with nothing close enough to merge. Faces it turned over
     are no reason to throw: #76 with an 8.3 mm head turns six and builds watertight,
     every shell facing outwards. */
  if (pass === PASSES) {
    if (!again) {
      const ids = [...new Set(put)], up = new Map(ids.map((i) => [i, i]));
      const top = (i) => { while (up.get(i) !== i) i = up.get(i); return i; };
      for (let x = 0; x < ids.length; x++)
        for (let y = x + 1; y < ids.length; y++) {
          const v = verts[ids[x]], w = verts[ids[y]];
          if (Math.hypot(v[0] - w[0], v[1] - w[1], v[2] - w[2]) > 2 * VTOL) continue;
          const ra = top(ids[x]), rb = top(ids[y]);
          if (ra !== rb) up.set(ra, rb);
        }
      const size = new Map();
      for (const i of ids) size.set(top(i), (size.get(top(i)) || 0) + 1);
      const onto = new Map();   // an input vertex's id -> where it goes
      for (let i = 0; i < verts.length; i++) {
        const r = find(i);
        if (up.has(r) && size.get(top(r)) > 1 && top(r) !== i) onto.set(i, verts[top(r)]);
      }
      if (onto.size) {
        const res = healCsgSeams(polys.map((p) => ({ verts: p.verts.map((v) => onto.get(idOf(v)) || v),
                                                     plane: p.plane })), true);
        if (!res.open) return res;   // open, it fails as it did before the merge
      }
    }
    throw new Error('healCsgSeams: T-junctions still appearing after ' + PASSES + ' passes');
  }

  /* Welding creates the other kind of fold. A sliver triangle D-C-B whose corners are
     nearly collinear really does have its third corner sitting on the opposite edge, so
     the insertion test above says yes and the face becomes D-C-B-C: out to a point and
     straight back, drawn as two triangles of opposite winding that an edge count cannot
     tell from real surface. That was csgUnion's last six bad edges. Refusing the
     insertion instead is wrong — it leaves a genuine T-junction elsewhere on the same
     face and the volume drifts by 1.2e-5. Dropping the face is exactly right. */

  /* The fold does not have to swallow the whole face, and the version that does not is
     the harder one to see. A face that is real surface for most of its perimeter can
     still carry a SPUR — ...P, B, C, B, Q... — where the insertion sent it out to C and
     straight back. Every edge of a spur is used twice within the one face, so the edge
     count reads clean and `retraced` says no, because the face's real edges are still
     odd. It only surfaces later: the centroid fan turns B-C and C-B into two triangles
     on the same three points facing opposite ways, and those show up as an edge used
     four times. That is where the puzzle notch's last leaks came from — its cavity
     ceiling runs under the socket's corner arc, whose facet planes are near-tangent to
     one another, so a's tree dices the ceiling into slivers a few microns wide and the
     weld folds a couple of them.

     Unwinding the spur is arithmetic rather than judgement, the same as `retraced`:
     dropping C removes the undirected edge B-C exactly twice, so no edge's parity moves
     and a genuine hole is still reported as one, and a path that goes out and back
     encloses no area, so the volume is untouched. */
  const unspur = (f) => {
    let g = f;
    for (;;) {
      const keep = [];
      for (let i = 0; i < g.length; i++)
        if (g[(i - 1 + g.length) % g.length] !== g[(i + 1) % g.length]) keep.push(g[i]);
      if (keep.length === g.length) return g;
      // a spur's two flanks now sit side by side; the duplicate goes with them
      const dedup = [];
      for (let i = 0; i < keep.length; i++)
        if (keep[i] !== keep[(i + 1) % keep.length]) dedup.push(keep[i]);
      if (dedup.length < 3) return dedup;
      g = dedup;
    }
  };
  {
    const kept = [], kp = [], kd = [];
    for (let fi = 0; fi < faces.length; fi++) {
      const f = unspur(faces[fi]);
      if (f.length < 3 || retraced(f)) continue;
      kept.push(f); kp.push(planes[fi]); kd.push(dirty[fi] || f.length !== faces[fi].length);
    }
    faces = kept; planes = kp; dirty.length = 0; dirty.push(...kd);
  }

  /* ---- back to polygons ----
   * A repaired polygon has vertices sitting mid-edge, so the triangle fan
   * polysToTriangles builds from verts[0] can start on a straight run and emit a
   * zero-area triangle with a NaN normal. Fanning from the vertex average instead
   * cannot: these polygons are all convex (BSP splitting preserves convexity, and every
   * input here is convex), so the average is strictly interior. Every boundary edge is
   * still used exactly once and every spoke exactly twice, which is the whole point.
   * The sub-triangles inherit the parent plane rather than deriving one from three
   * nearly-collinear points.
   *
   * Not a face that is nothing but a straight run, though: three corners on one line,
   * left where a weld closed a T-junction. It has no inside for the average to be in,
   * and the average lands on the line a fraction of a micron from a corner, where
   * checkManifold's thousandths read the spokes as the face's own edges a second time.
   * That was a puzzle key in the wall at 42 mm with magnets: four edges used four times
   * where the housing's ceiling meets the side of a cell. Such a face goes out as it is;
   * whatever fans it, every edge it has is still used once. (Fanned, it has no area, and
   * float32 gives its triangles a direction; the finished piece hands its corners to the
   * polygon across its straight side for the file: layFinished.)
   *
   * Convex is not quite what a weld leaves, though. Moving a vertex a thousandth or two
   * onto its group can put it just across the line of its neighbours: a dent too small
   * to see. Fanned as above, from its first corner or, when it is flat, from its average,
   * such a face can lay a sliver back to back with itself, which a slicer sees as a
   * coplanar fold (a mounting pocket's side extended across a bottom face full of seam
   * vertices; a puzzle notch's ceiling; the side of a puzzle tab at 18 mm, where a corner
   * sits a few microns in from its neighbours). So a mended face whose plain fan lays a
   * triangle within 8 degrees of back to back with the face is laid out again, from the
   * first of these that is sound: each of its corners in turn, then ears cut in its own
   * plane by earTriangulate (a dent between two straight runs, in the bottom face beside a
   * screw hole, leaves no corner that sees all of it). Sound means every triangle has
   * area, keeps the face's own winding and lies within 60 degrees of the face, and no
   * diagonal between two corners is already an edge of another face, which would then be
   * used four times. A face with nothing sound goes out as it was (a sliver the weld
   * turned right over faces the wrong way however it is laid out).
   *
   * Nothing else is touched. A sliver that only leans, or stands on edge, can turn back by
   * the sign of its normal without lying back to back with anything, and laying those out
   * again made pieces worse: a corner's fan stood triangles in the plane of an H-clip's
   * wall, where they folded against it; ears re-wound a sliver the weld had turned over,
   * against its neighbours; a corner's diagonal was an edge another face already had. Each
   * face laid out differently here is cut again by whatever comes next, and laying out more
   * of them, even soundly, still opened a hole downstream in one piece only the engine
   * reaches. One that stands on edge and does fold, against the face beside it, is laid
   * out on the finished piece instead, where nothing cuts it again (unfoldFinished). Nor
   * is the face's own average tried: where the plates come from the page it lays out
   * nothing a corner does not, and where only the engine reaches it traded folds for open
   * edges on two pieces, which nothing else here does. A face whose plain fan lies right
   * is laid out exactly as before, and so is every plate with no such face. */
  const use = new Map();
  for (const f of faces)
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length];
      const k = a < b ? a * EKEY + b : b * EKEY + a;
      use.set(k, (use.get(k) || 0) + 1);
    }
  // triangles as corner indices into the face; sound as above
  const sound = (f, vs, tris, nn) => {
    const n = f.length;
    for (const t of tris) {
      const p = t.map((i) => vs[i]);
      const x = V.cross(V.sub(p[1], p[0]), V.sub(p[2], p[0])), l = Math.sqrt(V.dot(x, x));
      if (l < 1e-9 || V.dot(x, nn) < 0.5 * l) return false;
      for (let e = 0; e < 3; e++) {
        const i = t[e], j = t[(e + 1) % 3];
        if ((i + 1) % n === j || (j + 1) % n === i) continue;
        const a = f[i], b = f[j];
        if (use.has(a < b ? a * EKEY + b : b * EKEY + a)) return false;
      }
    }
    return true;
  };
  // the face laid out again as above: polygons to push, or null for nothing sound
  const relay = (f, vs, nn) => {
    const n = f.length;
    for (let k = 0; k < n; k++) {
      const t = [];
      for (let i = 2; i < n; i++) t.push([k, (k + i - 1) % n, (k + i) % n]);
      if (sound(f, vs, t, nn)) return [k ? vs.slice(k).concat(vs.slice(0, k)) : vs];
    }
    const m = nn.map(Math.abs);
    const ax = m[0] > m[1] ? (m[0] > m[2] ? 0 : 2) : (m[1] > m[2] ? 1 : 2);
    const proj = vs.map((v, i) => [v[(ax + 1) % 3], v[(ax + 2) % 3], i]);
    const { pts, tris } = earTriangulate(proj);
    if (tris.length !== n - 2) return null;
    // earTriangulate turns them anticlockwise in the projection; the face's own way round
    const back = polyArea2D(proj) < 0;
    const t = tris.map((e) => (back ? [e[0], e[2], e[1]] : e).map((j) => pts[j][2]));
    return sound(f, vs, t, nn) ? t.map((e) => e.map((i) => vs[i])) : null;
  };
  const out = [], mended = [];   // mended: what a mended face went out as, by vertex id
  let turned = 0;
  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi], n = f.length, vs = f.map((i) => verts[i]);
    // flat: a straight run somewhere; line: nothing but (see "back to polygons" above)
    let flat = false, line = !!dirty[fi];
    if (dirty[fi])
      for (let i = 0; i < n; i++) {
        const u = V.sub(vs[(i + 1) % n], vs[i]);
        const w = V.sub(vs[(i + 2) % n], vs[(i + 1) % n]);
        const c = V.cross(u, w);
        if (V.dot(c, c) < 1e-18) flat = true; else line = false;
      }
    const c = [0, 0, 0];
    if (flat) for (const v of vs) { c[0] += v[0]/n; c[1] += v[1]/n; c[2] += v[2]/n; }
    /* Nothing but a straight run to checkManifold, too: a face whose average lands in the
       same thousandth as one of its corners, which is what a line face does and what the
       rule above is for, though its corners stand a hair off one line. Fanned, the spoke to
       that corner is an edge from a point to itself, and the spokes either side of it are
       the face's own sides a second time. A wall bowtie put in from above at 37.5 mm with a
       7.8 mm magnet (#89): where the socket's cone crosses the cup's wall, the weld left a
       sliver of four corners within a micron of one line, its average 0.58 microns from
       one of them, and the piece had two edges used four times and one wound the same way
       twice. Fanned so, a face always leaves an edge from a point to itself in what this
       repair hands back, so only a face that would have done that goes out as it is now
       (a later cut could weld it away; the sweep in docs/ENGINE.md found none that did).
         As it is, though, polysToTriangles fans it from its first corner, and where that
       corner is on the straight run the fan has triangles with no area: nothing to the
       mesh's counts, but float32 gives each a direction, and the file reads back folded. A
       face like this is not a line, only near one, and its corners off the run have a fan
       with area. A 6 x 2 magnet from beneath over a 3 mm hole with a 3.909 mm head 2.598
       deep, at 42 mm with corner pockets (#95, its cutter unioned again; see
       fastenerCutter): the counterbore's walls, 2 microns tall under the boss's top, each
       came out a face of nine corners, seven on the top's line, and its file read back
       with 45 folds. So the face goes out from the first corner whose fan is sound, as
       "back to polygons" above says, with no diagonal between two corners in one
       thousandth; from its first, as before, where none is. That design is the engine's
       only: over corner pockets the page caps a head's depth at 2.4 (mountLimits). No
       design the page takes is known to need this, but it keeps the rule above from
       writing a triangle with no area unless no corner has a sound fan, and it costs
       nothing where the rule does not fire (docs/ENGINE.md; the audit holds the engine's
       design to it). */
    let onCorner = false;
    if (flat && !line) {
      const x = Math.round(c[0] * 1000), y = Math.round(c[1] * 1000), z = Math.round(c[2] * 1000);
      if (vs.some((v) => Math.round(v[0] * 1000) === x && Math.round(v[1] * 1000) === y &&
                         Math.round(v[2] * 1000) === z)) line = onCorner = true;
    }
    // does the plain fan lay a triangle back to back with the face?
    const folds = () => {
      const nn = planes[fi].n;
      for (let i = flat ? 0 : 1; i < (flat ? n : n - 1); i++) {
        const a = flat ? c : vs[0], b = vs[i], d = vs[(i + 1) % n];
        const x = V.cross(V.sub(b, a), V.sub(d, a)), l = Math.sqrt(V.dot(x, x));
        if (l > 1e-12 && V.dot(x, nn) / l < -0.99) return true;
      }
      return false;
    };
    /* or lay two of its triangles back to back with each other? A sliver of a sloping face
       the weld has pressed flat into a wall does that while neither triangle is anywhere
       near the face's own plane. Only counted, for buildPiece to cut again (cutAgain). */
    const twists = () => {
      let prev = null;
      for (let i = flat ? 0 : 1; i < (flat ? n : n - 1); i++) {
        const a = flat ? c : vs[0], b = vs[i], d = vs[(i + 1) % n];
        const x = V.cross(V.sub(b, a), V.sub(d, a)), l = Math.sqrt(V.dot(x, x));
        if (l < 1e-12) { prev = null; continue; }
        const u = V.scale(x, 1 / l);
        if (prev && V.dot(u, prev) < -0.999999) return true;
        prev = u;
      }
      return false;
    };
    if (dirty[fi] && n > 3 && folds()) {
      const again = relay(f, vs, planes[fi].n);
      if (again) {
        for (const p of again) {
          out.push({ verts: p, plane: planes[fi] });
          mended.push({ ids: p.map((v) => f[vs.indexOf(v)]), vs: p });
        }
        continue;
      }
      turned++;
    } else if (dirty[fi] && (n === 3 ? folds() : twists())) turned++;
    if (!flat || line) {
      let k = 0;
      if (onCorner) {   // the first corner with a sound fan (see the line rule above)
        const key = (v) => Math.round(v[0] * 1000) + ',' + Math.round(v[1] * 1000) + ',' + Math.round(v[2] * 1000);
        const apart = (t) => t.every((e) => key(vs[e[0]]) !== key(vs[e[2]]));
        for (; k < n; k++) {
          const t = [];
          for (let i = 2; i < n; i++) t.push([k, (k + i - 1) % n, (k + i) % n]);
          if (sound(f, vs, t, planes[fi].n) && apart(t)) break;
        }
        if (k === n) k = 0;
      }
      const g = k ? f.slice(k).concat(f.slice(0, k)) : f, ws = k ? vs.slice(k).concat(vs.slice(0, k)) : vs;
      out.push({ verts: ws, plane: planes[fi] });
      if (dirty[fi]) mended.push({ ids: g, vs: ws });
      continue;
    }
    const whole = { verts: vs, plane: planes[fi], n };   // for unfanned
    for (let i = 0; i < n; i++) {
      out.push({ verts: [c, vs[i], vs[(i + 1) % n]], plane: planes[fi], fan: whole });
      mended.push({ ids: [-1, f[i], f[(i + 1) % n]], vs: [c, vs[i], vs[(i + 1) % n]] });
    }
  }
  /* And a mended face's triangle laid back to back with the one across an edge from it, in
     a face of its own or one beside it: a sliver of a sloping face pressed flat into the
     floor faces up against the floor's own triangle facing down. That is checkOrientation's
     fold, looked for only where a face was mended (the faces the BSP leaves are flat and
     convex), on the triangles polysToTriangles will make. Counted with the rest. */
  if (mended.length) {
    const tri = new Map();   // edge -> the unit normals of the triangles on it
    // the corners those edges run between, so a face with none of them is passed over
    const near = new Uint8Array(verts.length);
    const on = (a, b, u) => {
      if (a < 0 || b < 0) return;   // a spoke to a flat face's average is in no other face
      const k = a < b ? a * EKEY + b : b * EKEY + a, l = tri.get(k);
      if (l) l.push(u); else tri.set(k, [u]);
      near[a] = near[b] = 1;
    };
    for (const { ids, vs } of mended)
      for (let i = 2; i < ids.length; i++) {
        const x = V.cross(V.sub(vs[i - 1], vs[0]), V.sub(vs[i], vs[0])), l = Math.sqrt(V.dot(x, x));
        if (l < 1e-12) continue;
        const u = V.scale(x, 1 / l);
        on(ids[0], ids[i - 1], u); on(ids[i - 1], ids[i], u); on(ids[i], ids[0], u);
      }
    for (let fi = 0; fi < faces.length; fi++) {
      if (dirty[fi]) continue;
      const f = faces[fi];
      for (let i = 0; i < f.length; i++) {
        const a = f[i], b = f[(i + 1) % f.length];
        if (!near[a] || !near[b]) continue;
        const l = tri.get(a < b ? a * EKEY + b : b * EKEY + a);
        if (l) l.push(planes[fi].n);
      }
    }
    for (const l of tri.values()) if (l.length === 2 && V.dot(l[0], l[1]) < -0.999999) turned++;
  }
  /* And whether the result is closed: a polygon edge not used exactly twice is a hole the
     repairs above could not close. Counted on the ids already to hand (the use above), so
     it costs a pass over the edges; buildPiece reads it to cut a cell's mounting pockets
     again when they come out open (see the fastener cut there). */
  let open = 0;
  for (const u of use.values()) if (u !== 2) open++;
  out.open = open;
  out.turned = turned;
  return out;
}

/* Subtraction and union, with the solid's own surface kept out of its own tree.
 *
 * This is a POLYGON-COUNT optimisation and nothing more. Say so plainly, because the
 * shape of the reasoning below is exactly the shape of a root-cause argument and it is
 * not one: restore the textbook form, keep healCsgSeams, and every case in
 * plate-audit.js still passes. The only measured difference is 45332 -> 29242 polygons
 * on the 3x3 screws case, a 35% saving. Nothing in the audit would catch its reversion.
 *
 * Textbook csg.js takes the answer out of `a` — a.clipTo(b), then a.build(b's polygons),
 * then a.allPolygons(). That reads the surface back out of a tree that was built by
 * splitting a's polygons against each other. A cell region carries ~300 socket-surface
 * triangles whose planes graze the top annulus at a few thousandths of a degree, so
 * partitioning the annulus by every one of them shreds it: subtracting nothing at all
 * from a cell region — csgSubtract(region, []) — took it from 394 polygons to 1524 and
 * opened 481 bad edges, with no cutter anywhere near it.
 *
 * Nothing needs a's surface to come out of a's tree. The result of A − B is A's polygons
 * clipped to outside B, plus B's polygons clipped to inside A and turned to face the
 * cavity. So a's tree is built for classification and its fragments are thrown away, and
 * the surface we keep is the ORIGINAL a polygons put through b's tree — which has a
 * handful of planes belonging to a cutter that was chosen to be simple.
 *
 * The clipTo/invert dance on b is unchanged from csg.js: it is what discards a cutter
 * face lying exactly on a face of the solid, and it still earns its keep.
 */
function csgSubtract(aPolys, bPolys) {
  const a = new BspNode(aPolys), b = new BspNode(bPolys);
  const outside = b.clipPolygons(aPolys);            // a's surface, split only by the cutter
  a.invert();                                        // classify against a's interior
  b.clipTo(a); b.invert(); b.clipTo(a); b.invert();  // b's surface, restricted to inside a
  return healCsgSeams(outside.concat(b.allPolygons().map(flipPoly)));
}
function csgUnion(aPolys, bPolys) {
  const a = new BspNode(aPolys), b = new BspNode(bPolys);
  const outside = b.clipPolygons(aPolys);            // a's surface outside b
  b.clipTo(a); b.invert(); b.clipTo(a); b.invert();  // b's surface outside a
  return healCsgSeams(outside.concat(b.allPolygons()));
}

/* clipConvexPrismTop and keyHalfConvexParts lived here and are gone. The clipper removed
   material above a z-plane inside a convex prism using half-space splitting only, which
   made it the sanctioned way to cut across the socket cones — and it emitted no floor and
   no flanks in place of what it took, so every surface it touched came back open. Every
   top-inserted plate leaked because of it, and its convex decomposition existed only to
   feed it. keySiteOps now subtracts a closed prism instead; see the note there for what
   was measured before trusting the BSP through the cone band. */

// clamp a poly soup to the half-space z >= z0 (drops sub-floor cutter leakage)
function clampZ(polys, z0) {
  const plane = { n: [0, 0, 1], w: z0 };
  const out = [], coFront = [], coBack = [], back = [];
  for (const p of polys) splitPolygon(plane, p, coFront, coFront, out, back);
  return out.concat(coFront);
}

// ---------- 2D helpers ----------
function polyArea2D(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    s += pts[i][0]*pts[j][1] - pts[j][0]*pts[i][1];
  }
  return s / 2;
}
// ear clipping; pts = simple polygon (any winding); returns triangles as index triples of the (CCW-normalised) points, plus the points
function earTriangulate(ptsIn) {
  let pts = ptsIn.slice();
  if (polyArea2D(pts) < 0) pts = pts.reverse();
  const n0 = pts.length;
  const idx = Array.from({ length: n0 }, (_, i) => i);
  const tris = [];
  const cross = (o, a, b) => (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0]);
  const inTri = (p, a, b, c) =>
    cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;
  let guard = 0;
  while (idx.length > 3 && guard++ < 20000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const ia = idx[(i - 1 + idx.length) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
      const a = pts[ia], b = pts[ib], c = pts[ic];
      if (cross(a, b, c) <= 1e-9) continue;           // reflex or degenerate
      let contains = false;
      for (const k of idx) {
        if (k === ia || k === ib || k === ic) continue;
        if (inTri(pts[k], a, b, c)) { contains = true; break; }
      }
      if (contains) continue;
      tris.push([ia, ib, ic]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // fallback: shouldn't happen for simple polygons
  }
  if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
  return { pts, tris };
}

// extrude a simple 2D polygon (any winding) from z0 to z1 into closed triangle-soup polys
function extrudePoly(pts2d, z0, z1) {
  const { pts, tris } = earTriangulate(pts2d);      // pts is CCW
  const polys = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {                     // sides (outward for CCW)
    const j = (i + 1) % n;
    const a0 = [pts[i][0], pts[i][1], z0], b0 = [pts[j][0], pts[j][1], z0];
    const a1 = [pts[i][0], pts[i][1], z1], b1 = [pts[j][0], pts[j][1], z1];
    const p = makePoly([a0, b0, b1, a1]); if (p) polys.push(p);
  }
  for (const t of tris) {                           // caps
    const top = makePoly([
      [pts[t[0]][0], pts[t[0]][1], z1],
      [pts[t[1]][0], pts[t[1]][1], z1],
      [pts[t[2]][0], pts[t[2]][1], z1]]);
    if (top) polys.push(top);
    const bot = makePoly([
      [pts[t[2]][0], pts[t[2]][1], z0],
      [pts[t[1]][0], pts[t[1]][1], z0],
      [pts[t[0]][0], pts[t[0]][1], z0]]);
    if (bot) polys.push(bot);
  }
  return polys;
}

function roundedSquareRing(cx, cy, half, r, n) {
  return roundedRectRing(cx, cy, half, half, r, n);
}
/* The same ring with a half size of its own on each axis, for the half cells along a
   plate's right side and back (see halfStrips): a 21 × 42 or 21 × 21 socket. Same
   vertices in the same order as the square one, so a square ring is the bytes it was,
   and its corner radius is held by the shorter side, as the square's is by its one. */
function roundedRectRing(cx, cy, hx, hy, r, n) {
  n = n || 6;
  r = Math.max(0.3, Math.min(r, Math.min(hx, hy) - 0.01));
  const pts = [];
  const cs = [[hx-r, hy-r, 0], [-hx+r, hy-r, 90], [-hx+r, -hy+r, 180], [hx-r, -hy+r, 270]];
  for (const [ox, oy, a0] of cs) {
    for (let k = 0; k < n; k++) {
      const a = (a0 + 90*k/n) * Math.PI/180;
      pts.push([cx + ox + r*Math.cos(a), cy + oy + r*Math.sin(a)]);
    }
  }
  return pts;
}

// socket cutter: swept rounded-square through the gridfinity profile
function socketCutter(cx, cy, prof, arcSegs) {
  const zs = prof.zs, ds = prof.ds;
  const rings = zs.map((z, i) => {
    const d = ds[i];
    const r = prof.rTop - (d - ds[ds.length-1]);
    return roundedSquareRing(cx, cy, prof.pitchHalf - d, r, arcSegs).map(p => [p[0], p[1], z]);
  });
  const polys = [];
  const n = rings[0].length;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      // triangles, not quads: corner-arc faces are conical (non-planar as quads)
      let p = makePoly([rings[i][j], rings[i][k], rings[i+1][k]]); if (p) polys.push(p);
      p = makePoly([rings[i][j], rings[i+1][k], rings[i+1][j]]); if (p) polys.push(p);
    }
  }
  const c0 = [cx, cy, zs[0]], c1 = [cx, cy, zs[zs.length-1]];
  for (let j = 0; j < n; j++) {
    const k = (j + 1) % n;
    let p = makePoly([c0, rings[0][k], rings[0][j]]); if (p) polys.push(p);
    p = makePoly([c1, rings[rings.length-1][j], rings[rings.length-1][k]]); if (p) polys.push(p);
  }
  return polys;
}

function cylinder(cx, cy, r, z0, z1, seg) {
  seg = seg || 14;
  const ring0 = [], ring1 = [];
  for (let i = 0; i < seg; i++) {
    const a = 2*Math.PI*i/seg;
    ring0.push([cx + r*Math.cos(a), cy + r*Math.sin(a), z0]);
    ring1.push([cx + r*Math.cos(a), cy + r*Math.sin(a), z1]);
  }
  const polys = [];
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    let p = makePoly([ring0[i], ring0[j], ring1[j], ring1[i]]); if (p) polys.push(p);
    p = makePoly([[cx, cy, z0], ring0[j], ring0[i]]); if (p) polys.push(p);
    p = makePoly([[cx, cy, z1], ring1[i], ring1[j]]); if (p) polys.push(p);
  }
  return polys;
}

/* The polygon each mounting bore is cut as: how many sides, and how far out its corners
 * stand for a size typed (`r`), and back the other way, the largest size whose corners
 * stay inside a room (`fits`). fastenerCutter cuts these and mountLimits holds the sizes
 * to them, so a bore's shape is decided here and nowhere else. Each is
 * cylinder's polygon about the site, a corner at every 2πk/sides from +x, but for a shank
 * that `turn` moves (below).
 *
 * Every bore stands its flats on the size asked, so its corners are 1/cos(π/sides) of the
 * radius out and it is no narrower anywhere than the size typed.
 *   - magnet: 14 sides, cut 0.1 mm over the magnet's radius at its corners: 0.2 over the
 *     diameter, the press fit bins/bin.js keeps as well ("the plate's rule"). Its flats
 *     are cos(π/14) of that, and past a 7.78 mm magnet they came inside the magnet
 *     itself: 4.972 mm for a 10 mm one, a pocket narrower than what goes in it, where
 *     bins/bin.js's 16 sides keep their flats outside every magnet its field takes. So
 *     the corners go out as far as it takes for the flats to stand on the magnet's
 *     radius. For a magnet up to 7.77 mm, the 6 mm default among them, nothing moves.
 *   - head, the counterbore: 14 sides, and hole, the shank: 12. Both had their corners on
 *     the size asked, so their flats came inside it at every size, 5.85 mm across for the
 *     default 6 mm head and 2.90 for the 3 mm hole. Now their corners go out the same
 *     way, and no further: the magnet's 0.1 is a press fit, and a screw head is not
 *     pressed in. It drops into its counterbore, which the field already sizes with room
 *     round it (6 mm for an M3's 5.5 mm head), and the shank is a clearance hole.
 *
 * A counterbore is cut only over a shank it clears (head.cuts): its flats stand outside
 * the shank's corners, the head the hole over cos(π/12), and 0.01 mm more (head.over).
 * Narrower, the 14 flats cross the 12 corners, the two cuts' walls weave round the hole
 * instead of one standing inside the other, and here and there a cell leaks by the
 * hundred: 1.034 mm over 1, 2.063 over 2 (#73, where with the corners on the sizes it was
 * 2.03 over 2). Measured on one-cell plates at eight pitches from 34.76 to 60 mm, shanks
 * from 1 to 20 mm, every 0.001 mm from a hundredth under the corner circle to two past
 * it and every 0.01 from the shank up to a tenth past: the last to leak by the circle
 * was 0.003 mm past it (20.709 over 20), and from 0.004 nothing did but one head at one
 * pitch, 3.59 over 3.4 at 60, open in the underside, the sliver class that comes and
 * goes with a size. A head under the line is cut as none, as one no wider than the hole
 * always was: within 3.5% of the hole it is no seat for a screw head, and all it would
 * add is slivers between the shank's corners.
 *
 * A counterbore whose corners come within 0.05 mm of the magnet pocket's (head.snap) is
 * cut at the pocket's (head.cut), and where it reaches the pocket the two are cut as one
 * prism (fastenerCutter). Both are 14-gons on the same rays, so a hair apart their walls
 * stand a hair off each other, and where one stops inside the other it leaves a ring that
 * thin: the roof of a pocket from beneath round a counterbore deeper than it, the floor
 * of one from above that a counterbore breaks into, or the counterbore's own roof in the
 * pocket. Standing its flats on the size put the default 6 mm head's corners 0.022 mm
 * inside the 6 mm magnet's, where main's, on the size, stood 0.1 inside. Deeper than the
 * 2 mm magnet from beneath it left 6 edges open a cell at 42 mm, the test tile with
 * magnets and screws among them, at every depth from 2.25 to 4, and 39 of 49 shanks from
 * 1 to 5.8 mm under it 3 deep left 3 to 6. A 6.39 head 2 deep over a 4.24 shank broke
 * into a 6.35 x 2 magnet pocket from above at 44.46 mm, its corners 0.0018 mm out, and
 * left 131 a cell. Main builds every one of these closed. Cut at the pocket's corners
 * but unioned with it, the counterbore still split their shared walls at the pocket's
 * roof, and a jigsaw at 41.76 mm folded there; as one prism it is the pocket made deeper.
 * A head in the band is cut up to 0.1 mm wider or narrower across its flats than typed,
 * mountLimits measures it as cut (head.fitsCut), and one the pocket from beneath then
 * holds whole is not cut, as before, the shank turned for the pocket's corners alone
 * (below). The shank's turn goes by the counterbore as cut: one
 * turned for a 6.02 mm head's corners while it was cut at the 6 mm magnet's left 3.66
 * under it open at 42 mm. Measured on 240 random designs whose counterbore's corners are
 * in the band and reach the pocket (two in three a 6 x 2 magnet, either way up; half at
 * 42 mm, the rest 34 to 56; one cell, the test tile, 2 x 2, two pieces with dovetails or
 * jigsaws): of the 223 taken, 12 were open, folded or turned before, with 380 open edges,
 * and 2 now: one tile at 36.43 mm with a face turned on main as well, and 5.376 under
 * 6.006 at 42 mm, 12 open edges, a shank that leaks as many under the bare pocket with
 * no counterbore at all. Main leaves 7 of its 225 bad. The band changes no design whose
 * counterbore is not in it.
 *
 * Out of the band a corner of the counterbore can still stand on the plane of one of the
 * magnet pocket's flats, or a corner of the pocket on one of the counterbore's: on the
 * same rays, a corner of one stands an odd multiple of π/14 off the normal of a flat of
 * the other, and at some sizes that puts it on the flat's plane. The BSP carries the
 * plane across the other bore and splits a strip a few thousandths wide off it, which
 * came out folded back on itself, or open. The head at its cap at 42 mm, 13.6 mm, under
 * the default 6 x 2 magnet from above, a corner 0.004 mm off a flat's plane at 5π/14,
 * folded the default plate 160, 120, 128 and 96 times a piece 1.5 deep and a cell 14
 * times 1 deep, and 2 times from beneath 3 deep; the head at its cap folded the same way
 * at 40, 43, 44 and 46 mm, each with the one magnet that puts its corner there. Main, its
 * corners on the size, has the same at 13.95 mm. Each of these is a fold as the audits
 * count one (test/orientation.js): two faces with area back to back in the mesh. So
 * where a corner of either comes within 0.01 mm of a plane of the other, the counterbore
 * is turned half a facet, π/14, about its axis (head.turn): its corners stand midway
 * between the pocket's, each 0.18 mm or more off the other's flats under a magnet of
 * 3 mm or more, and the shank's turn and mountLimits go by it turned. Its flats stand as
 * far from the axis as before, so the head fits as typed. The limits are measured on
 * the bore as cut, turned where it is turned, so a head that turns can be given another
 * cap, and other sizes refused beside a joint's cut, than a head that does not: of 1,034
 * designs drawn with a head near a size that turns, the turn moved the limits of 302,
 * the head's cap by up to 0.4 mm up or 0.3 down, each size held to the bore it cuts.
 * Measured both ways and the tighter kept, the limits would not move with the
 * head typed, but they would come down for every head: of 140 page designs at five
 * pitches, 28 lose 0.1 to 0.3 mm of the head's cap that way (8.1 to 7.9 on a 2 x 2 at
 * 42 mm with a jigsaw) and 12 dovetails gain a gap.
 *
 * Turned less, the corners stay near each other. π/252, with the turn taken from 0.01 mm
 * as here, moved the limits of 102 of those 1,034 designs, by a tenth at most, but left
 * open designs that π/14 builds closed: a 13.582 head 0.251 deep under a 6 x 3 magnet
 * from above at 42 mm, 12 edges a cell; 2.69 over 1.41, 2 deep under a 6 x 1.5 magnet
 * from beneath at 42 mm, tight, 3; 5.65 over 2.43, 3 deep under a 4.44 x 3 one, 12; and
 * 13.26 over 1.06, 3 deep under a 5.85 x 1.5 one on 84 x 42, two shells touching along
 * 8 edges. Its counterbore's roof, fanned from the axis to the corners, passed 0.04 mm
 * from the pocket's corners, and where the BSP carried a socket's sloped facet across
 * there the roof split into triangles with no area. The fold test leaves out a face
 * with no area, as it should, but written to the STL in single precision such a
 * triangle takes a direction, and read back the default plate's four pieces showed 48,
 * 36, 36 and 27 folds. π/126 left 2 edges open and a face turned over under a 6.47 x 2
 * magnet with the 14.6 mm head at its cap at 43 mm. On 600 designs drawn at random with
 * a head within 0.012 mm of a size that puts a corner of either on a plane of the other
 * (34 to 56 mm; 2 x 2 in one piece, 3 x 2 in two, 3 x 3 in four, two pieces with
 * dovetails or jigsaws, 2 x 2 on corner bosses; magnets of 3 to 13 mm, either way up),
 * of the 354 taken 48 were open, folded or had a face turned over unturned, leaving out
 * the edges where corner bosses meet, and 1 now, where π/252 left 1 and main 5 of its
 * 356; it leaks on every one of them. An 8.798 head 0.592 deep under a 7.037 x 2.5
 * magnet from above at 42 mm, where a sloped plane meets a flat of the counterbore half a
 * micron under its roof, had an edge shared four ways and two folds a cell, which
 * π/252 and main build closed, until a cell whose pockets come out with a face turned
 * over was cut again (the fastener cut in buildPiece). On 900 more drawn the same way on one
 * cell, the test tile, 2 x 2, corner bosses and two pieces, each held to what the page
 * takes, 56 of 498 were bad unturned and none of 496 now, where π/252 left 2 (the 13.582
 * head among them) and main 2 of its 504. With the head
 * at its cap, every 1 mm of pitch from 34 to 56, 1, 1.5 and 2.5 deep, 2 x 2 in one piece
 * and 3 x 2 in two, under each magnet to the hundredth that puts a corner of the
 * counterbore on a flat's plane, 18 of the 108 taken from above and 8 of the 186 from
 * beneath were bad unturned, and none now or at π/252 (main 6 and 2); on one cell, every
 * 0.5 mm of pitch, 28 of 216 and 14 of 360, and none now or at π/252 (main 21 and 8). In
 * the STL read back, 14 of those designs show a fold here, 30 at π/252 and 114 on main,
 * and here and at π/252 every one the mesh does not have is a triangle with no area.
 *
 * The shank is turned a little about its axis (`turn`, #74) where a corner of the
 * counterbore or of the magnet pocket would stand on one of its flats carried on past
 * the shank, and where no counterbore is cut, the pocket's corners alone turn it.
 * The BSP splits what it meets along a flat's whole plane, not
 * just the flat: the floor of a magnet pocket from above, which is a ring round the
 * counterbore, or the roof of one from beneath round a counterbore deeper than it. A
 * split a micron or two from the corner was welded onto it (healCsgSeams), which bent the
 * counterbore's wall off its plane, and the plate came out open by the dozen round every
 * site: 136 edges a piece at 42 mm for main's 1.0353 mm shank under a 1.0873 head with a
 * 6 x 2 magnet from above, 36 a cell for 1.06 over 1 here, 62 for 3.305 over 3, 55 for
 * 5.4959 over 3 under an 8 x 3 magnet. Such sizes come every few hundredths at any ratio
 * of head to shank. A corner meets a flat's plane at an odd multiple of 15/7° off the
 * flat's normal; turned π/84, 15/7°, it meets them at the even ones, so a size that put a
 * corner on a flat puts it midway between two. The turn is taken where a corner comes
 * nearer than 0.01 mm unturned and the turn leaves it further off, and a shank no corner
 * came near is cut as it was. The magnet pocket's corners stand on the same rays as the
 * counterbore's (or midway between them, where it is turned), and π/84 could bring one of
 * those onto a flat instead: 4.85 mm under
 * 7.246 with a 6 mm magnet from above left 35 edges in the socket floor at 49.02 mm, and
 * 5.773 under 12.053 25 at 55 mm, where the flats unturned miss them by 0.07 and 0.04. So
 * where π/84 leaves a corner of either nearer than 0.01 mm, the turn is the one of 24
 * steps across those 30/7° that keeps them furthest off. And a magnet's corner calls for
 * a turn as a counterbore's does, since a shank no counterbore corner comes near can have
 * a magnet's corner on a flat all the same: at 41.24 mm a 3 mm shank under a 7.3 mm
 * magnet from above, a corner 0.4 microns off a flat, left 26 edges a piece in the socket
 * floor whatever the head, and 4.9911 under 7.246 with a 6 mm one left 44 at 49.02 mm. A
 * bare pocket, with no counterbore cut, leaks the same way: 4.18 mm under a 5 mm magnet,
 * a corner 0.002 mm off a flat, left 12 edges a cell at 42 mm from beneath, where the
 * pocket holds a 5.12 mm head whole, and 30 from above under a head too narrow to cut.
 * From beneath, that came with the band above: a 5.12 head had been cut beside the pocket
 * and turned the shank, and held whole it no longer did. On 1,000 random designs from
 * beneath with no counterbore cut and a corner of the pocket within 0.0045 mm of a flat
 * (34 to 56 mm; one cell, the test tile, 2 x 2, corner bosses, two pieces with dovetails
 * or jigsaws; magnets of 3 to 13 mm), of the 859 taken 6 were open or had a face turned
 * over before, with 83 open edges, and 2 now, under a 4.16 x 2 magnet at 42 mm, 6 edges
 * each as before, where main leaves 12. On 800 from above, of the 566 taken, 11 before,
 * with 351 open edges, and 3 now, none open: test tiles with a face turned over, one of
 * them as before. Turned, 2.58 under a 4.34 head the 4.16 x 2 magnet holds whole at
 * 42 mm leaves 9, where it built closed unturned and main leaves 10; its pocket's
 * corners stand 0.06 mm off its flats, and it leaks in bands as the turn goes on through
 * the 24 steps, a size that leaks with no corner near. A
 * shank the magnet pocket does not clear as it would a counterbore is refused
 * (mountLimits): the two walls weave, and no turn kept them closed. On every shank taken,
 * whichever called the turn, no corner of either then comes within 0.003 mm of a flat,
 * and none within 0.0039 but under a magnet on a shank under 1.2 mm (magnets of 3 to 13
 * mm, shanks of 1 to 6.5, heads up to 2.4 times the shank, every 0.001 mm round the sizes
 * that put a corner on a flat, and 6.7 million sizes drawn at random round them); under
 * a bare pocket none comes within 0.017 (the same magnets every 0.01 mm, shanks every
 * 0.0005 mm within 0.012 of each size that puts a corner on a flat), and under a
 * counterbore turned off the pocket none within 0.003 (900,452 shanks drawn at random
 * near a corner of either, under counterbores near the pocket's flats). The
 * nearest, 0.0033 mm at 1.0197 under 1.0748 with a 3.72 mm magnet, and nine more under
 * 0.0038 build closed at 42 and 49.02 mm, the magnet either way up. The turns were taken
 * from 0.005 mm, and the sweeps below were measured so, until a 38.97 mm cell, a
 * counterbore's corner 0.006 mm off a plane of the pocket's, folded 3 times unturned, and
 * π/252 left a test tile open round a corner 0.00502 mm off a shank's flat. On 600 random
 * designs whose turns 0.01 changes (one cell, the test tile, 2 x 2, corner bosses, two
 * pieces), of the 511 the page takes one is open at either bound, by 6 edges where 0.005
 * and main leave 3, and main leaves 4 open. Half a facet, π/12,
 * clears the corners as well, but it squares two flats to the cell's edges, and at 37.67
 * mm those folded the socket floor beside the pocket. Measured on 3,846 one-cell plates
 * with a magnet from above, 37.67 to 55 mm, shanks 1 to 5 mm and heads up to 1.15 times
 * them, every 0.001 mm round these sizes: 546 open before, and 1 now, a size the turn
 * leaves alone; none came out worse. On 1,800 random designs a counterbore's corner
 * turns, every kind of mount: 74 open or folded before, 14 now. It closed 71 and opened
 * 11: 10 with a 6 x 2 magnet from beneath under a 3 mm counterbore, all at 42 mm but one,
 * by slivers at the magnet pocket's corners in the underside, sizes main builds closed
 * but one; and 1 at 55 mm under an 8 x 3 magnet from above, 1.723 under 1.89, among sizes
 * that leak turned or not (of 26 turned round it, 6 leak turned and 4 unturned). That
 * mount at 42 mm is the one where the turn does more harm than good: 5 closed against 9
 * opened, and on 300 random sizes there 5 opened of the 27 it turns and none closed. The
 * mount leaks by itself as well: of the 273 sizes it leaves unturned, 21 here, 17 on main.
 * The magnet's corners change the turn of none of the 1,800. On
 * 1,500 random page designs that only a magnet's corner turns (34 to 56 mm; one cell,
 * 2 x 2, and two pieces joined by dovetails or jigsaws; magnets of 3 to 12.7 mm either
 * way up; 115 on corner bosses): 45 open or folded before, 5 now. It closed 41 and opened
 * 1, two pieces with a jigsaw at 44.46 mm and a 4 mm magnet from above: 3 open edges a
 * piece 2.8 mm up and 2.2 mm off the site, for every shank from 2.487 under a 2.895 head,
 * which builds closed unturned (the counterbore's corners turn it, and open it, from
 * 2.508); the other 4 fold the same unturned. */
const MOUNT_BORE = {
  magnet: { sides: 14, r: (d) => Math.max(d/2 + 0.1, d/2 / Math.cos(Math.PI/14)),
            fits: (room) => 2 * Math.min(room - 0.1, room * Math.cos(Math.PI / 14)) },
  head: { sides: 14, r: (d) => d/2 / Math.cos(Math.PI/14),
          fits: (room) => 2 * room * Math.cos(Math.PI / 14),
          over: (hole) => 2 * MOUNT_BORE.hole.r(hole) + 0.01,
          cuts: (d, hole) => d >= MOUNT_BORE.head.over(hole),
          // how far out a counterbore headD across is cut at its corners, beside a magnet
          // pocket magnetR out at its corners or none: within `snap` of the pocket's, at
          // the pocket's (see above)
          cut: (d, magnetR) => {
            const r = MOUNT_BORE.head.r(d);
            return magnetR && Math.abs(r - magnetR) < MOUNT_BORE.head.snap ? magnetR : r;
          },
          /* and back the other way, the largest size cut inside a room. `cut` never goes
             down as the size goes up, so that is a size: below the band, `fits`; for a
             room the pocket's corners fit but the band's top does not, the band's top,
             since every size in the band is cut at the pocket's; for one the band's
             bottom fits but the pocket does not, the band's bottom. */
          fitsCut: (room, magnetR) => {
            const { head } = MOUNT_BORE, s = head.snap;
            if (!magnetR || room >= magnetR + s || room < magnetR - s) return head.fits(room);
            return head.fits(room >= magnetR ? magnetR + s : magnetR - s) - 1e-6;
          },
          snap: 0.05,
          /* how far to turn a counterbore cut headR out at its corners about its axis,
             beside a magnet pocket magnetR out at its corners: half a facet, π/14, where a
             corner of either would stand within 0.01 mm of the plane of one of the other's
             flats, which puts the counterbore's corners midway between the pocket's, and not
             at all where they are cut as one prism (see above) */
          turn: (headR, magnetR) => {
            if (!headR || !magnetR || headR === magnetR) return 0;
            const n = MOUNT_BORE.head.sides, h = Math.cos(Math.PI / n);
            const clear = (t) => {   // the nearest a corner of either comes to one of the other's flats' planes
              let g = Infinity;
              for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) {
                const head = 2*Math.PI*k/n + t, magnet = 2*Math.PI*j/n;   // a corner of each
                g = Math.min(g, Math.abs(headR * Math.cos(head - magnet - Math.PI/n) - magnetR * h),
                             Math.abs(magnetR * Math.cos(magnet - head - Math.PI/n) - headR * h));
              }
              return g;
            };
            const c0 = clear(0);
            return c0 < 0.01 && clear(Math.PI / n) > c0 ? Math.PI / n : 0;
          } },
  hole: { sides: 12, r: (d) => d/2 / Math.cos(Math.PI/12),
          fits: (room) => 2 * room * Math.cos(Math.PI / 12),
          // how far to turn the shank under a counterbore cut headR out at its corners
          // (head.cut) and turned headTurn (head.turn), or none (0), in a magnet pocket
          // magnetR out at its corners or none (see above)
          turn: (d, headR, magnetR, headTurn = 0) => {
            // the magnet pocket's corners stand on the same rays as the counterbore's, but
            // for a counterbore turned off them
            const { head, hole } = MOUNT_BORE;
            const rs = [[headR, headTurn], [magnetR, 0]].filter(([r]) => r > 0);
            if (!rs.length) return 0;
            const clear = (t) => {   // the nearest a corner comes to one of the flats' planes
              let g = Infinity;
              for (const [R, p] of rs) for (let k = 0; k < head.sides; k++) for (let m = 0; m < hole.sides; m++)
                g = Math.min(g, Math.abs(R * Math.cos(2*Math.PI*k/head.sides + p - (2*m + 1)*Math.PI/hole.sides - t) - d/2));
              return g;
            };
            if (clear(0) >= 0.01) return 0;
            let best = Math.PI / 84, most = clear(best);
            if (most < 0.01) for (let j = 1; j < 24; j++) {
              const t = (Math.PI / 42) * j / 24, g = clear(t);
              if (g > most + 1e-9) { most = g; best = t; }
            }
            return most > clear(0) ? best : 0;
          } },
  /* What fastenerCutter cuts for a design's screw, as { counterbore, headR, headTurn,
     turn }: whether the counterbore is cut, how far out its corners stand (head.cut) and
     how far it is turned off the magnet pocket's flats (head.turn), and how far the
     shank is turned, for the counterbore's corners and the magnet pocket's, or the
     pocket's alone where no counterbore is cut. Here so that mountLimits measures the
     same counterbore and shank the cutter cuts.
     A counterbore the magnet pocket from beneath holds whole is that pocket already: both
     14 sides, corners on the same rays, no deeper. Left out, the pocket is the same
     solid. That is the default 6 mm head under the 6 mm magnet 2 deep, cut at the
     pocket's corners (head.cut), and the test tile at 42 mm with magnets and screws. */
  screw: (cfg) => {
    const { magnet, head, hole } = MOUNT_BORE, magnetR = cfg.magnets ? magnet.r(cfg.magnetD) : 0;
    const headR = head.cut(cfg.screwHeadD, magnetR);
    const inMagnet = cfg.magnets && cfg.magnetSide !== 'top' &&
      headR <= magnetR && cfg.screwHeadDepth <= cfg.magnetH;
    const counterbore = head.cuts(cfg.screwHeadD, cfg.screwHoleD) && !inMagnet;
    const headTurn = counterbore ? head.turn(headR, magnetR) : 0;
    return { counterbore, headR, headTurn,
             turn: hole.turn(cfg.screwHoleD, counterbore ? headR : 0, magnetR, headTurn) };
  },
};

/* Everything removed at one mounting site, as ONE solid.
 *
 * Up to three cylinders share this axis: a magnet pocket, a screw shank, and the head's
 * counterbore. They overlap by design — the ⌀3 shank runs up the middle of the ⌀6
 * counterbore, and with the stock sizes that counterbore sits entirely inside the ⌀6.2
 * magnet pocket, sharing its bottom cap exactly. Three overlapping shells handed to a
 * BSP as one "solid" is the question it cannot answer, and it answered wrong: 14304 bad
 * edges on a 3x3 screwed plate, all of it shank wall the counterbore had already taken
 * away. Unioning them properly first is what csgUnion is for, and this is the one place
 * in the file where a union is the right tool rather than the trap ENGINE.md warns about
 * — it joins two cutters, never two pieces of the model.
 *
 * The alternative, one subtraction per cylinder, is correct too but three times the work
 * on the plate's biggest mesh, and each pass re-splits what the last one cut.
 *
 * Built at the origin so the caller can move one copy to all four corners of every cell
 * instead of unioning 252 times for a drawer-sized plate.
 *
 * The union is a cut like any other, and can come out open; then every pocket cut with it
 * is open in the same place, and no retry of the cell's cut can close it (#95). Unioning
 * the magnet's pocket with the counterbore and then the shank, the BSP carries each bore's
 * flats across the pocket's roof as lines, and three can nearly meet there: a 6 x 2 magnet
 * from beneath over a 3 mm hole with a 3.909 mm head 3 deep, at 42 mm, has a flat of the
 * counterbore and two flats of the shank 120 degrees apart (which meet at r = 3, the
 * hole's size, just inside the pocket's flat) crossing in a triangle 2.5 by 12 microns.
 * The weld makes one point of two of its corners, 2.17 microns off the third line, just
 * past VTOL, and a sliver of roof 40 microns long goes: 3 open edges a site, 12 a cell,
 * with every try the cell's cut has. So a union that comes out open is taken again with
 * the screw's two bores unioned first and then the magnet's pocket, the same solid by
 * other trees, and kept if that comes out closed with nothing turned over (four of six other
 * orders of the three bores close that one). A union that comes out closed is the one it always
 * was, so every design whose cutters close builds as before. In dense scans round that
 * design (heads every 0.001 mm under five holes, holes, magnets, depths) 1,871 cutters
 * came out open, all with the counterbore past the pocket's roof, and all close so; 40,000
 * random cutters had none open.
 */
function fastenerCutter(cfg, magZ0, magZ1, shankTop) {
  const parts = [];   // the bores, in the order they are unioned
  const add = (c) => parts.push(c);
  // each bore as MOUNT_BORE shapes it
  const { magnet, head, hole } = MOUNT_BORE;
  const magnetR = magnet.r(cfg.magnetD);
  const { counterbore, headR, headTurn, turn: t } = cfg.screws ? MOUNT_BORE.screw(cfg) : { counterbore: false };
  // a bore turned t about its axis
  const turned = (polys, t) => {
    if (!t) return polys;
    const c = Math.cos(t), s = Math.sin(t), turn = (v) => [v[0]*c - v[1]*s, v[0]*s + v[1]*c, v[2]];
    return polys.map((p) => ({ verts: p.verts.map(turn), plane: { n: turn(p.plane.n), w: p.plane.w } }));
  };
  const above = cfg.magnetSide === 'top';
  // a counterbore cut at the magnet pocket's corners (MOUNT_BORE.head.cut) that reaches the
  // pocket is one prism with it, from the underside to the top of whichever ends higher:
  // unioned, their shared walls came out split at the pocket's roof (see MOUNT_BORE)
  const one = cfg.magnets && counterbore && headR === magnetR && (!above || cfg.screwHeadDepth >= magZ0);
  if (cfg.magnets)
    add(one ? cylinder(0, 0, magnetR, -0.5, Math.max(above ? magZ1 : cfg.magnetH, cfg.screwHeadDepth), magnet.sides)
      : above ? cylinder(0, 0, magnetR, magZ0, magZ1, magnet.sides)
      : cylinder(0, 0, magnetR, -0.5, cfg.magnetH, magnet.sides));
  if (cfg.screws) {
    // the counterbore, unless the magnet pocket from beneath is that already (MOUNT_BORE.screw)
    // or it is cut as one with the pocket; turned where a corner of it or of the pocket
    // would stand on one of the other's flats (MOUNT_BORE.head.turn)
    if (counterbore && !one)
      add(turned(cylinder(0, 0, headR, -0.5, cfg.screwHeadDepth, head.sides), headTurn));
    // the shank, turned where a corner of the counterbore or the magnet pocket would stand
    // on one of its flats (#74)
    add(turned(cylinder(0, 0, hole.r(cfg.screwHoleD), -0.5, shankTop, hole.sides), t));
  }
  const cut = parts.reduce((a, b) => csgUnion(a, b));
  if (!cut.open || parts.length < 3) return cut;
  // open: the screw's two bores first, then the magnet's pocket (see above)
  let again;
  try { again = csgUnion(parts[0], csgUnion(parts[1], parts[2])); } catch (e) { return cut; }
  return again.open || again.turned ? cut : again;
}
/* Slide a cutter sideways. Unlike transformPolys, which is for export and leaves the
   plane alone because nothing downstream of it reads one, this has to carry the plane
   with the vertices: it feeds a BSP, and a polygon whose plane has drifted from its
   vertices sends the tree looking for a splitter it can never consume. */
function movePolys(polys, dx, dy) {
  return polys.map((p) => ({
    verts: p.verts.map((v) => [v[0] + dx, v[1] + dy, v[2]]),
    // n copied, not shared: BspNode.invert replaces a plane's normal, and the template is reused
    plane: { n: p.plane.n.slice(), w: p.plane.w + p.plane.n[0]*dx + p.plane.n[1]*dy },
  }));
}

// dovetail tab footprint (2D); edge: '+x'|'-x'|'+y'|'-y', e = edge coordinate, s = centre along edge
function tabFootprint(edge, e, s, wr, wt, dp, back) {
  let pts;
  if (edge === '+x' || edge === '-x') {
    const g = edge === '+x' ? 1 : -1;
    pts = [[e - g*back, s - wr/2], [e, s - wr/2], [e + g*dp, s - wt/2],
           [e + g*dp, s + wt/2], [e, s + wr/2], [e - g*back, s + wr/2]];
  } else {
    const g = edge === '+y' ? 1 : -1;
    pts = [[s - wr/2, e - g*back], [s - wr/2, e], [s - wt/2, e + g*dp],
           [s + wt/2, e + g*dp], [s + wr/2, e], [s + wr/2, e - g*back]];
  }
  return pts;
}
const OPP = { '+x': '-x', '-x': '+x', '+y': '-y', '-y': '+y' };

// Sutherland–Hodgman: clip any simple polygon to an axis-aligned rect
function clipToRect(pts, x0, y0, x1, y1) {
  const planes = [
    (p) => p[0] >= x0, (p) => p[0] <= x1, (p) => p[1] >= y0, (p) => p[1] <= y1,
  ];
  const inter = [
    (a, b) => [x0, a[1] + (b[1]-a[1]) * (x0-a[0]) / (b[0]-a[0])],
    (a, b) => [x1, a[1] + (b[1]-a[1]) * (x1-a[0]) / (b[0]-a[0])],
    (a, b) => [a[0] + (b[0]-a[0]) * (y0-a[1]) / (b[1]-a[1]), y0],
    (a, b) => [a[0] + (b[0]-a[0]) * (y1-a[1]) / (b[1]-a[1]), y1],
  ];
  let out = pts;
  for (let k = 0; k < 4; k++) {
    const inp = out; out = [];
    if (!inp.length) break;
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i], prev = inp[(i + inp.length - 1) % inp.length];
      const cIn = planes[k](cur), pIn = planes[k](prev);
      if (cIn) { if (!pIn) out.push(inter[k](prev, cur)); out.push(cur); }
      else if (pIn) out.push(inter[k](prev, cur));
    }
  }
  // drop consecutive duplicates
  const clean = [];
  for (const p of out) {
    const q = clean[clean.length-1];
    if (!q || Math.abs(q[0]-p[0]) > 1e-7 || Math.abs(q[1]-p[1]) > 1e-7) clean.push(p);
  }
  if (clean.length > 2) {
    const a = clean[0], b = clean[clean.length-1];
    if (Math.abs(a[0]-b[0]) < 1e-7 && Math.abs(a[1]-b[1]) < 1e-7) clean.pop();
  }
  return clean.length >= 3 ? clean : null;
}

/* Sutherland–Hodgman against a convex polygon wound counter-clockwise, as the plate's
   outline is: the shape cut to what is inside it, with a new point where one of its sides
   crosses one of the polygon's. A shape that is all inside comes back as it is, the same
   array, so a caller can tell that nothing was cut; null where nothing of it is. */
function clipToConvex(pts, poly) {
  const EPS = 1e-9;
  const side = (a, b, p) => (b[0]-a[0]) * (p[1]-a[1]) - (b[1]-a[1]) * (p[0]-a[0]);
  let out = pts;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], b = poly[(k + 1) % poly.length];
    if (out.every((p) => side(a, b, p) >= -EPS)) continue;
    const inp = out; out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i], prev = inp[(i + inp.length - 1) % inp.length];
      const sc = side(a, b, cur), sp = side(a, b, prev);
      const cut = () => [prev[0] + (cur[0]-prev[0]) * sp / (sp - sc), prev[1] + (cur[1]-prev[1]) * sp / (sp - sc)];
      if (sc >= -EPS) { if (sp < -EPS) out.push(cut()); out.push(cur); }
      else if (sp >= -EPS) out.push(cut());
    }
    // a point on the line is in, so a side that ends on it crosses it where it ends
    out = out.filter((p, i) => {
      const q = out[(i + out.length - 1) % out.length];
      return Math.abs(p[0] - q[0]) > 1e-7 || Math.abs(p[1] - q[1]) > 1e-7;
    });
    if (out.length < 3) return null;
  }
  return out;
}

/* A corner boss's outline cut to the plate's, for the bosses at its rounded corners
   (buildPiece, #86). A shape that is inside the outline comes back as the same array, so
   a boss that never stood out past a corner is the boss it was, byte for byte. So does
   one that stands out by under FLUSH, 0.01 mm, five welds (VTOL, 2 microns) and a tenth of
   the thinnest layer a slicer cuts: clipped, its new points would stand a few microns from
   the cell's own, and the weld takes two such points for one or for two as it comes. A
   plate at 34 mm with screws and margins of 1.17 mm, where the corner stands out 0.0022,
   had 3 open edges that the base lacked, from a boss with a point every 2.4 microns round
   the arc's point at 45 degrees.
 *
 * Clipped to the outline, the boss's outer corner takes the outline's own chords, as many
 * sides round the corner as the plate has there, with the chords' ends: the points of the
 * arc that lie inside the boss. The corner cell's wall stands on those same points. A
 * chord of the plate is a side of the boss, and the boss's bottom edge along it is the
 * wall's, at the bed, so it is used four times (37 more edges a plate at 42 mm, with no
 * margin). So a side of the clipped boss that runs along a chord has a point put in the
 * middle of it. It is the same solid, and its edges are not the wall's. That is a part of
 * a chord as well as a whole one: where a margin's region ends on the cell's edge, it
 * shares the piece of the chord between that edge and the next point of the arc (2 more
 * edges a plate at 36 mm, radius 2, margins of 0.55 and 0.52 mm, 0.049 mm long). Not a
 * side under SHORT, 0.03 mm: its middle would stand a few welds (VTOL, 2 microns) from its
 * ends, and a corner that stands out by a hair leaves two of them beside the arc's point
 * (0.01 mm each at margins of 1.1682 mm, where the weld read 6 to 8 open edges).
 *
 * And the clipped shape starts where earTriangulate wants it to. That takes the ear at the
 * first point again and again, so it fans every triangle of a convex shape from its last
 * point. When the corner stands out by a hair, the clip leaves a side a few hundredths of
 * a millimetre long beside it (0.023 mm at margins of 1.71 and 0.72 mm, where it stands out
 * 0.010), and a fan from the far end of the boss's side that meets it makes a triangle
 * 12.5 mm long and 0.012 wide. A plane of a pocket's cut crosses that triangle's long edge
 * and the side 2.4 microns apart at a point 2 mm along, the weld keeps two, and the wall
 * takes one point and the cap the other: 3 open edges. That happened to 5 of the 142
 * corners that stood out 0.005 to 0.02 mm in a scan of margins at 42 mm, and snapping the
 * clip's points to their neighbours only moved which. So the shape is wound counter-
 * clockwise, as earTriangulate takes it, and ends at its point farthest from the new
 * ones, which is the apex: the triangles the new points make are across the shape from
 * it, and none of them has a long edge along a side. */
function clipToPlate(pts, outline) {
  const clipped = clipToConvex(pts, outline);
  if (!clipped || clipped === pts) return pts;
  const FLUSH = 0.01, SHORT = 0.03;
  const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  // how far the shape stands out: along the normal of the chord it is farthest past
  const beyond = Math.max(...outline.map((a, k) => {
    const b = outline[(k + 1) % outline.length];
    return Math.max(...pts.map((p) => -((b[0]-a[0]) * (p[1]-a[1]) - (b[1]-a[1]) * (p[0]-a[0])) / gap(a, b)));
  }));
  if (beyond < FLUSH) return pts;
  const along = (a, b, p) => Math.abs((b[0]-a[0]) * (p[1]-a[1]) - (b[1]-a[1]) * (p[0]-a[0])) < 1e-7 * gap(a, b);
  // the outline's chords: the sides that run along neither x nor y
  const chords = [];
  outline.forEach((a, k) => {
    const b = outline[(k + 1) % outline.length];
    if (Math.abs(a[0] - b[0]) > 1e-9 && Math.abs(a[1] - b[1]) > 1e-9) chords.push([a, b]);
  });
  const halved = [];
  clipped.forEach((p, k) => {
    const q = clipped[(k + 1) % clipped.length];
    halved.push(p);
    if (gap(p, q) >= SHORT && chords.some(([a, b]) => along(a, b, p) && along(a, b, q)))
      halved.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
  });
  const ccw = polyArea2D(halved) > 0 ? halved : halved.reverse();
  const fresh = ccw.filter((p) => !pts.some((q) => gap(p, q) < 1e-9));
  const mid = [fresh.reduce((t, p) => t + p[0], 0) / fresh.length, fresh.reduce((t, p) => t + p[1], 0) / fresh.length];
  let far = 0;
  ccw.forEach((p, i) => { if (gap(p, mid) > gap(ccw[far], mid)) far = i; });
  return ccw.slice(far + 1).concat(ccw.slice(0, far + 1));
}

// ---------- layout ----------
/* The biggest grid the page will build in one go, a 1.26 m square at the spec pitch. It
   lives here because computeLayout has to honour it too (see the 'plates' split); the
   page's MAX_CELLS is this number. The most pieces it will build is here for the same
   reason: Fewest plates must not hand back a split the page then refuses. */
const PLATE_MAX_CELLS = 900;
const PLATE_MAX_PIECES = 60;
/* The range the page accepts for each setting that reaches the geometry with nothing
   else bounding it. They live here, beside the geometry they protect, because
   test/plate-audit.js builds every joint at their ends — a limit the audit cannot read
   is a limit nobody re-measures when the geometry changes. The page adds the labels and
   the wording; src/ui.js LIMITS.
 *
 *   pitch      Below 13.5 the joints stop closing: keys, snaps and puzzle lobes run into
 *              their neighbours or out of their cells, and every joint leaked somewhere in
 *              5–13 mm. 13.3 still leaks a 1-cell-wide piece on four of them. 13.5 is
 *              where all fifteen configurations the audit builds there close, on both its
 *              layouts, at the default clearance. That is not a promise that every design
 *              above it closes: a puzzle key in the walls, dropped in from above, leaks at
 *              14 (12 edges on 2 × 2 pieces, 3 on 1-cell ones), and a 35 mm pitch with a
 *              magnet and the widest screw head leaks 3. Neither is new — both built the
 *              same before there were ranges — and each is one setting, the sliver class
 *              ENGINE.md describes, not a reason to move the floor. It was 5, which only
 *              stopped the grid dividing by zero.
 *   topCutoff  0 puts the socket's top edge on the plate's own outline, and the rim there
 *              is a face of no width: every joint leaked. It closes from about 0.02, and
 *              0.1 keeps well clear of that edge (a few isolated values inside the range
 *              still fold or leak a handful of edges, as they did before there was a
 *              range: the sliver class ENGINE.md describes, not this limit). From 0.75 the socket's top edge
 *              is narrower than a spec bin's chamfer at that height, so the bin stops
 *              reaching the socket floor and rides on the rim — by 0.25 mm at 1, and the
 *              chamfer turns over entirely at 2.15. 1 is as far as that is worth taking.
 *   connClr    1 is where a number stops being a fit and starts being a slip: a
 *              millimetre a side is more play than any joint holds. Most joints stop
 *              sooner, and where depends on the joint, how its key goes in and the pitch,
 *              so the ceiling is connClrCeiling's, below, and not a number here.
 *   bottomPad  Nothing breaks above 20; a plate that tall is a typing slip, and the bed
 *              check is what stops one taller than the printer.
 *   magnet and screw minimums keep a cutter from sitting flush with a face — a 0 mm
 *              magnet is a pocket whose roof is the plate's floor, and coplanar cuts are
 *              ENGINE.md §1's oldest rule. The diameters' maximums depend on the pitch
 *              and come from mountLimits. */
const PLATE_RANGES = {
  pitch: { min: 13.5, max: 200 },
  topCutoff: { min: 0.1, max: 1 },
  connClr: { min: 0, max: 1, dovetail: 0.3, snapTop: 0.3, puzzleKey: 0.8,
             smallPitch: 20, puzzlePitch: 20.7, small: 0.3, puzzleRoom: 6.5 },
  bottomPad: { min: 0, max: 20 },
  magnetD: { min: 1 }, magnetH: { min: 0.5, max: 10 },
  screwHoleD: { min: 1 }, screwHeadD: { min: 1 }, screwHeadDepth: { min: 0.5, max: 10 },
};
/* The one fit-clearance field, as each joint's housing is cut to it. readControls in
   src/ui.js worked this out and the audit copied it by hand, and the ceiling below is a
   field value whose meaning depends on it — a top-inserted snap is cut to the key's
   figure, 0.05 under the field — so all three read it from here. */
function fitClearances(field) {
  return { tab: field, puzzle: field,
           key: Math.max(0.1, field - 0.05), hclip: Math.max(0.08, field - 0.05) };
}
/* The fit clearance's ceiling for one design, as { max, by }; `by` says what sets it, for
 * the page to put in words: 'dovetail', 'snaptop', 'pitch', 'joint', or 'slip' for the
 * plain 1 mm, and with 'pitch', `below` is the pitch its band runs up to. One function,
 * because four things have to agree on it — the field's range, the clamp on a number a
 * link brings in, the message saying why, and the fit coupon's slackest pair — and it
 * takes the whole design because the answer depends on the joint, which way its key goes
 * in and the pitch. It took a connector name, and a 1 mm ceiling for everything but the
 * dovetail let a snap clip's housing into the next piece and let small pitches leak.
 *
 * Measured first on 2 × 2 and 1-cell pieces from 13.5 to 60 mm, every 0.5 mm of pitch —
 * at every 0.05 of clearance for the puzzle, the bowtie and the puzzle key, at six for
 * the rest — and at every 0.01 of clearance at 20, 25, 30, 35, 42 and 60. What leaked
 * there was the sliver class, and buildPiece now cuts a joint again when its cut comes
 * out open (cutAgain), so each ceiling was swept again on both layouts: every 0.01 mm of
 * pitch over the band it governs (13.5 to 60 mm for the dovetail), every 0.05 of the
 * field past it, and every 0.01 near anything that leaked. A ceiling goes up a step only
 * where the field builds clean to the step after that one, which is then its step to
 * spare; anything that leaks within two steps of a ceiling earns it.
 *
 *   dovetail  0.3, earned. The pocket, cut 1.9 mm + this into the piece, breaks through
 *             the 2.15 mm socket wall from 0.25 and crosses the chamfer cone. It leaked
 *             from 0.34, and cutAgain closes most of that, but one step past, 0.35 still
 *             leaves edges open at 42.35 mm on both layouts. Past that two cells' shells
 *             share an edge from 0.39, where the notch's wide end stands on the edge of
 *             the band they share (22.64 mm, and 22.65 at 0.4), and more leak or fold at
 *             0.55, 0.75 and 0.8. The hint's own advice stops at 0.25.
 *   snaptop   0.3, in either housing. The clip's slot puts its seam-side wall
 *             0.3 − (the key's clearance) from the seam, so past a field of 0.35 that
 *             wall stands in the next piece — by 0.65 mm at 1 — and two pieces that print
 *             overlapping cannot butt together; on the coupon the pairs met at the seam.
 *             At 0.35 itself nothing overlaps, but the wall lies in the piece's own seam
 *             face, about 9.4 mm² of face shared — the coplanar face ENGINE.md keeps
 *             every shell off, with no bad edge to show for it — and the coupon's 0.3
 *             pair did the same for any field from 0.3 up. 0.3 holds the wall one BLOAT,
 *             0.05, inside the piece, the overlap the cell regions keep; the coupon's
 *             slackest pair is this ceiling cut the key's way, so it stops there too.
 *   pitch     0.3 for a puzzle below 20.7 mm and a puzzle key in the floor below 20,
 *             earned. Past it they left holes from 13.5 to 19 mm — a puzzle key at 14
 *             from 0.4, a puzzle at 19 from 0.35 — which cutAgain closes, and 0.35 builds
 *             clean at every pitch; but on 1-cell pieces a line across the pitch that
 *             climbs with the field puts the cut on the edge of the band two cells share,
 *             and the shells share it: a puzzle key from 0.37 (at 18.07 mm), a puzzle tab
 *             from 0.38 (at 18.54). The puzzle's line climbs 0.05 every 0.16 mm and runs
 *             on past 20 — 0.8 at 19.89, 0.85 at 20.05, 0.9 at 20.21 — out of the field,
 *             1 at 20.53 and 1.05 at 20.69, so its band runs to 20.7, where the plain
 *             1 mm has its step to spare. Off the line the field builds clean from 20 to
 *             20.7, and a ceiling that followed the line would gain only there; one band
 *             is simpler. The puzzle's lobe also needs room in its cell: it opens the
 *             plate once its clearance passes half the pitch less 6.475 mm, so it stops at
 *             half the pitch less 6.5 — 0.25 at 13.5, and 0.3 from 13.6. A bowtie in the
 *             floor was held here too, for holes at 18 mm at 1. It builds clean at every
 *             0.01 mm from 13.5 to 20 and every 0.05 up to 1.05, on both layouts, and
 *             loose and tight at every 0.1 mm, so it takes the plain 1 mm.
 *   joint     0.8 for a puzzle key in the floor from 20 mm up, earned. Its recess leaked
 *             between 0.82 and 0.96 at every pitch measured, 20 to 60, until cutAgain;
 *             at 0.85 it now stands on the edge of the band two cells share at 29.74 mm
 *             on 1-cell pieces, and at 0.86 at 29.79, though nowhere else from 20 to
 *             51.7 at 0.85 or 0.9.
 *   slip      1 for the rest. A key in the walls is cut to keySlim's own clearance, which
 *             the field does not move. The snap and the H-clip did not leak above 0.3 at
 *             any pitch measured but in one band — an H-clip dropped in from above leaks
 *             at 0.74 to 0.745 and nowhere else. From 20 mm up (20.7 for the puzzle) the
 *             bowtie and the puzzle leak only at isolated values: the bowtie at 25 mm at
 *             0.64, the puzzle at 0.39–0.4 at 21 and 32.5–35 mm and here and there from
 *             0.52 to 0.87. That is the sliver class again, not a ceiling — no limit
 *             short of 0.38 misses them, and the same class turns up under the default
 *             too: a snap at 20 mm at 0.29, a bowtie at 17 mm at 0.15 and under. One is
 *             not isolated: on 2 × 2 pieces a puzzle at 0.35 exactly, and not 0.34 or
 *             0.36, has two shells sharing an edge at every pitch from 31.6 to 52.2 mm,
 *             where a corner of a notch's lobe, centred on the line between two cells,
 *             stands on the edge of the band they share. That wants mending in the cut
 *             (issue #72); no ceiling misses a single value.
 *
 * test/plate-audit.js builds the step that earns each ceiling, which has to leak or cross
 * the seam and be refused, and the bowtie's step to spare and the step under the puzzle's
 * line past 20 mm, which have to build closed and be refused. */
function connClrCeiling(cfg) {
  const R = PLATE_RANGES.connClr;
  const kind = jointKind(cfg.connector, cfg.keyMount, cfg.keyInsert);
  if (kind === 'dovetail') return { max: R.dovetail, by: 'dovetail' };
  if (kind === 'snaptop') return { max: R.snapTop, by: 'snaptop' };
  const floorKey = cfg.connector === 'puzzlekey' && cfg.keyMount !== 'wall';
  if (cfg.connector !== 'puzzle' && !floorKey) return { max: R.max, by: 'slip' };
  const below = cfg.connector === 'puzzle' ? R.puzzlePitch : R.smallPitch;
  if (cfg.pitch < below) {
    const room = cfg.connector === 'puzzle'
      ? Math.floor((cfg.pitch / 2 - R.puzzleRoom) * 100 + 1e-9) / 100 : Infinity;
    return { max: Math.min(R.small, room), by: 'pitch', below };
  }
  if (cfg.connector === 'puzzlekey') return { max: R.puzzleKey, by: 'joint' };
  return { max: R.max, by: 'slip' };
}
/* A piece's column letters, spreadsheet-style: A … Z, AA, AB … The id was
   String.fromCharCode(65 + s), which runs on past Z into '[', '\' and the lower case — a
   33-piece row shipped `baseplate-\1.stl`, and both `baseplate-A1.stl` and
   `baseplate-a1.stl`, which are one file on Windows and macOS. */
function pieceColumn(s) {
  let out = '';
  for (let n = s + 1; n > 0; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + (n - 1) % 26) + out;
  return out;
}
/* How many cells the drawer holds, and the margins left around them: the first thing a
   layout decides, and the one thing the Bins page has to decide the same way. That page
   counted its own cells as the drawer over 42 and nothing else, so a plate with custom
   margins six cells wide arrived there as a map seven wide, and the seventh column took
   bins with no sockets under them. Both pages ask here now. Needs drawerW, drawerD,
   pitch, marginMode, and the four margins when it is 'custom' or the alignment when it
   is not.
 *
 * marginMode 'half' is 'auto' with a strip of half cells laid in the leftover first (see
 * halfStrips): hX and hY say whether there is a half column and a half row, and the
 * alignment places what is left after them. The strips are counted INTO mR and mB, so to
 * everything that sizes a piece — the bed check, the split search, the outline — they are
 * margin, which is the width they take; only buildPiece and the cut map look inside. A
 * caller quoting the solid margin takes them back out. hX and hY are 0 in every other
 * mode, and that mode's numbers are the ones it always gave.
 *
 * marginMode 'edge' is the same with a strip of EDGE cells instead (see edgeStrips): eX
 * and eY are their widths in millimetres, the leftover to the millimetre below, or 0
 * where there is none, and they are counted into mR and mB as a half strip is. The two
 * modes are one or the other, so hX and hY are 0 with edge cells and eX and eY 0 in
 * every other mode. */
function gridCells(p) {
  const pitch = p.pitch;
  let nx, ny, mL, mR, mF, mB, hX = 0, hY = 0, eX = 0, eY = 0;
  if (p.marginMode === 'custom') {
    mL = p.mLeft; mR = p.mRight; mF = p.mFront; mB = p.mBack;
    nx = Math.max(1, Math.floor((p.drawerW - mL - mR) / pitch + 1e-6));
    ny = Math.max(1, Math.floor((p.drawerD - mF - mB) / pitch + 1e-6));
    mR = p.drawerW - mL - nx*pitch;
    mB = p.drawerD - mF - ny*pitch;
  } else {
    nx = Math.max(1, Math.floor(p.drawerW / pitch + 1e-6));
    ny = Math.max(1, Math.floor(p.drawerD / pitch + 1e-6));
    let remX = p.drawerW - nx*pitch, remY = p.drawerD - ny*pitch;
    if (p.marginMode === 'half') {
      ({ hX, hY } = halfStrips(remX, remY, pitch));
      remX -= hX * pitch/2; remY -= hY * pitch/2;
    } else if (p.marginMode === 'edge') {
      ({ eX, eY } = edgeStrips(remX, remY, pitch));
      remX -= eX; remY -= eY;
    }
    mL = p.alignX === 'start' ? remX : p.alignX === 'end' ? 0 : remX/2;
    mR = remX - mL;
    mF = p.alignY === 'start' ? remY : p.alignY === 'end' ? 0 : remY/2;
    mB = remY - mF;
    // added only where there is a strip, so a plate without one keeps its exact margins
    if (hX) mR += pitch/2;
    if (hY) mB += pitch/2;
    if (eX) mR += eX;
    if (eY) mB += eY;
  }
  return { nx, ny, mL, mR, mF, mB, hX, hY, eX, eY };
}
/* Whether the leftover past the whole cells takes a half cell: a column of them on the
 * right if remX is half a pitch or more, a row along the back if remY is. Each answer is
 * 0 or 1 — a second strip would be a whole cell, and the whole cells already took those.
 *
 * Always the right and the back, whatever the alignment says, and the alignment then
 * places what is left. A bin is placed in cells from the front left corner, so a strip
 * there would move every bin on the Bins page when this switched on or off; at the right
 * and back it sits past the last whole cell (x = nx, y = ny) and nothing else moves. The
 * front also stays free for the slack the drawer-size guide says to keep where you reach
 * in.
 *
 * A half cell takes half-size bins only, whose quarter feet seat in a corner of a whole
 * socket with a whole foot's clearance (ENGINE.md §4) — so the socket here is the spec
 * profile on a 21 × 42 or 21 × 21 rounded rectangle, the same distance in from every
 * side. The 1e-6 is gridCells' own floor tolerance: a 357 mm drawer is 8 cells and
 * exactly a half, and must say so. The Bins page is to ask it the same way, through
 * gridCells with the plate's `mm` from the link, so both maps put the strip in the same
 * place; until it does, it reads 'half' as a solid margin, as any page from before
 * half cells does. */
function halfStrips(remX, remY, pitch) {
  const fits = (rem) => rem >= pitch/2 - 1e-6 ? 1 : 0;
  return { hX: fits(remX), hY: fits(remY) };
}
/* The edge cells the leftover past the whole cells takes (issue #16, step 3): a column of
 * them on the right as wide as remX, and a row along the back as deep as remY, each to
 * the whole millimetre below, so a bin made for one has a size that can be written down
 * and a drawer typed in inches does not give a 23.37 mm cell. What that leaves, under a
 * millimetre, the alignment places as it places any margin. The right and the back for
 * the reasons half cells go there (halfStrips): nothing else on the Bins page moves.
 *
 * None narrower than half a pitch, EDGE_MIN of it. The socket is the spec profile on a
 * narrower rounded rectangle, the same distance in from every side, and the foot of the
 * bin made for it is a whole foot with its straight sides shortened by the same amount, so
 * every clearance a whole foot has it keeps (test/fit-check.js measures it at several
 * widths); but a bin under 20.5 mm across is one the bins engine has never been audited
 * at — its lip, scoop, label and dividers start at a half cell — so the strip starts
 * there too. Narrower leftover stays margin, and Checks says so. Never as wide as a
 * pitch: remX is under one, or gridCells would have counted another whole cell.
 * The 1e-6 is gridCells' own floor tolerance, as in halfStrips. */
const EDGE_MIN = 0.5;
function edgeStrips(remX, remY, pitch) {
  const min = pitch * EDGE_MIN;
  const fit = (rem) => (rem < min - 1e-6 ? 0 : Math.max(min, Math.floor(rem + 1e-6)));
  return { eX: fit(remX), eY: fit(remY) };
}
/* General layout: horizontal bands (rowCuts) and per-band column cuts (colCuts[b]).
   splitMode: 'balanced' | 'staggered' | 'manual' (manual uses provided cuts). */
function computeLayout(p) {
  const pitch = p.pitch;
  const { nx, ny, mL, mR, mF, mB, hX, hY, eX, eY } = gridCells(p);
  const maxCellsX = Math.max(1, Math.floor(p.bedW / pitch));
  const maxCellsY = Math.max(1, Math.floor(p.bedD / pitch));

  function balancedCuts(n, maxCells, m0, m1, bed, extra) {
    // extra: allowance for tab protrusion etc.
    const fits = (counts) => counts.every((c, i) => {
      let w = c*pitch + extra;
      if (i === 0) w += m0;
      if (i === counts.length-1) w += m1;
      return w <= bed + 1e-6;
    });
    for (let k = Math.max(1, Math.ceil(n / maxCells)); k <= n; k++) {
      const base = Math.floor(n / k), ext = n % k;
      const counts = Array.from({ length: k }, (_, i) => base + (i < ext ? 1 : 0));
      if (fits(counts)) {
        const cuts = []; let acc = 0;
        for (let i = 0; i < k - 1; i++) { acc += counts[i]; cuts.push(acc); }
        return cuts;
      }
    }
    return [];
  }
  const extra = p.connector === 'dovetail' ? 2.5 : 0;

  // row bands
  let rowCuts;
  if (p.splitMode === 'plates') {
    /* Past the cell cap the page will refuse the job whatever split it gets, and this
       search runs first, inside the layout, before the page can say so. That ordering
       is how a stray 5 mm pitch on a big drawer froze the tab for 21 s to end at "not
       building" anyway — and every keystroke in the pitch field passes through values
       like that on its way to the one being typed. */
    const opt = nx * ny <= PLATE_MAX_CELLS
      ? optimizeForPlates(Object.assign({}, p, { splitMode: 'balanced' })) : null;
    if (opt) return computeLayout(Object.assign({}, p, { splitMode: 'manual', rowCuts: opt.rowCuts, colCuts: opt.colCuts }));
    return computeLayout(Object.assign({}, p, { splitMode: 'balanced' }));
  }
  if (p.splitMode === 'manual' && Array.isArray(p.rowCuts)) {
    rowCuts = p.rowCuts.filter(c => c > 0 && c < ny).sort((a, b) => a - b);
  } else {
    rowCuts = balancedCuts(ny, maxCellsY, mF, mB, p.bedD, extra);
  }
  const bandStarts = [0, ...rowCuts];
  const bandEnds = [...rowCuts, ny];
  const nBands = bandStarts.length;

  // per-band column cuts
  const segFits = (cuts) => {
    const segs = cuts.length ? [cuts[0], ...cuts.slice(1).map((c, i) => c - cuts[i]), nx - cuts[cuts.length-1]] : [nx];
    return segs.every((s, i) => {
      let w = s*pitch + extra;
      if (i === 0) w += mL;
      if (i === segs.length-1) w += mR;
      return s >= 1 && w <= p.bedW + 1e-6;
    });
  };
  let colCuts = [];
  for (let b = 0; b < nBands; b++) {
    let cuts;
    if (p.splitMode === 'manual' && p.colCuts && Array.isArray(p.colCuts[b])) {
      cuts = p.colCuts[b].filter(c => c > 0 && c < nx).sort((a, bb) => a - bb);
    } else {
      cuts = balancedCuts(nx, maxCellsX, mL, mR, p.bedW, extra);
      if (p.splitMode === 'staggered' && b % 2 === 1 && cuts.length) {
        const nSeg = cuts.length + 1;
        const halfSeg = Math.max(1, Math.round(nx / nSeg / 2));
        const candidates = [halfSeg, -halfSeg, halfSeg+1, -(halfSeg+1), 1, -1, 2, -2];
        let best = null;
        for (const shift of candidates) {
          const trial = cuts.map(c => c + shift);
          if (trial.some(c => c <= 0 || c >= nx)) continue;
          const sorted = trial.slice().sort((x, y) => x - y);
          if (!segFits(sorted)) continue;
          const segs = [sorted[0], ...sorted.slice(1).map((c, i) => c - sorted[i]), nx - sorted[sorted.length-1]];
          const minSeg = Math.min(...segs);
          if (!best || minSeg > best.minSeg) best = { cuts: sorted, minSeg };
          if (minSeg >= 2) break;
        }
        if (best) cuts = best.cuts;
      }
    }
    colCuts.push(cuts);
  }
  // pieces
  const pieces = [];
  for (let b = 0; b < nBands; b++) {
    const segStarts = [0, ...colCuts[b]];
    const segEnds = [...colCuts[b], nx];
    for (let s = 0; s < segStarts.length; s++) {
      pieces.push({
        id: `${pieceColumn(s)}${b + 1}`,
        band: b, seg: s,
        cellX0: segStarts[s], cellY0: bandStarts[b],
        nx: segEnds[s] - segStarts[s], ny: bandEnds[b] - bandStarts[b],
        mL: segStarts[s] === 0 ? mL : 0, mR: segEnds[s] === nx ? mR : 0,
        mF: bandStarts[b] === 0 ? mF : 0, mB: bandEnds[b] === ny ? mB : 0,
        /* The piece that owns a strip of half cells, which its mR or mB includes (see
           gridCells): every piece along the right edge carries its stretch of the half
           column, and every piece along the back its stretch of the half row. */
        hR: segEnds[s] === nx && hX === 1, hB: bandEnds[b] === ny && hY === 1,
        // and of a strip of edge cells (edgeStrips): its width, or 0
        eR: segEnds[s] === nx ? eX : 0, eB: bandEnds[b] === ny ? eY : 0,
      });
    }
  }

  // adjacency -> connector sites (global grid coords, cell units)
  // vertical seams: between horizontally adjacent pieces in same band
  // horizontal seams: between pieces of adjacent bands where x-ranges overlap
  const seams = [];
  for (const a of pieces) for (const c of pieces) {
    if (a === c) continue;
    if (a.band === c.band && a.cellX0 + a.nx === c.cellX0) {
      const y0 = a.cellY0, y1 = a.cellY0 + a.ny;
      const jts = [];
      for (let j = y0 + 1; j < y1; j++) jts.push(j);
      seams.push({ type: 'v', a: a.id, b: c.id, x: c.cellX0, y0, y1, junctions: jts });
    }
    if (a.cellY0 + a.ny === c.cellY0) {
      const x0 = Math.max(a.cellX0, c.cellX0), x1 = Math.min(a.cellX0 + a.nx, c.cellX0 + c.nx);
      if (x1 > x0) {
        const jts = [];
        for (let i = x0 + 1; i < x1; i++) jts.push(i);
        // if the overlap is a single cell wide, use its midpoint so the seam still gets a connector
        if (!jts.length && x1 - x0 === 1) jts.push(x0 + 0.5);
        seams.push({ type: 'h', a: a.id, b: c.id, y: c.cellY0, x0, x1, junctions: jts });
      }
    }
  }
  return { nx, ny, mL, mR, mF, mB, hX, hY, eX, eY, rowCuts, colCuts, pieces, seams,
           bands: nBands, gridW: nx*pitch, gridD: ny*pitch,
           maxCellsX, maxCellsY };
}

/* Per-piece connector lists in piece-local coordinates.
   dovetail: male on left piece (v-seams) / bottom piece (h-seams); notch on the other.
   bowtie: both sides get half-recesses; separate keys are exported. */
function pieceConnectors(cfg, layout, piece) {
  const pitch = cfg.pitch;
  const tabs = [], notches = [], ptabs = [], pnotches = [], keyed = [];
  const t = cfg.connector;
  if (t === 'none') return { tabs, notches, ptabs, pnotches, keyed };
  const W = piece.mL + piece.nx*pitch + piece.mR;
  const D = piece.mF + piece.ny*pitch + piece.mB;
  const lx = (gx) => piece.mL + (gx - piece.cellX0) * pitch;
  const ly = (gy) => piece.mF + (gy - piece.cellY0) * pitch;
  const isTab = t === 'dovetail' || t === 'puzzle';   // everything else keyed (incl. hclip)
  const male = isTab ? { dovetail: tabs, puzzle: ptabs }[t] : null;
  const female = isTab ? { dovetail: notches, puzzle: pnotches }[t] : null;
  for (const s of layout.seams) {
    if (s.type === 'v') {
      if (s.a === piece.id) for (const j of s.junctions)
        (isTab ? male : keyed).push({ edge: '+x', e: W, s: ly(j) });
      else if (s.b === piece.id) for (const j of s.junctions)
        (isTab ? female : keyed).push({ edge: '-x', e: 0, s: ly(j) });
    } else {
      if (s.a === piece.id) for (const j of s.junctions)
        (isTab ? male : keyed).push({ edge: '+y', e: D, s: lx(j) });
      else if (s.b === piece.id) for (const j of s.junctions)
        (isTab ? female : keyed).push({ edge: '-y', e: 0, s: lx(j) });
    }
  }
  return { tabs, notches, ptabs, pnotches, keyed };
}

/* bowtieHalf and bowtieKey lived here and are gone, along with the DEFAULTS.bowtie they
   read. Nothing called either of them: a bowtie key's housing comes from keyHalf('bowtie')
   and the printed part from keyOutline('bowtie'), both on DEFAULTS.key. The dimensions
   entry outlived the code by longer than the code outlived its callers, and src/ui.js was
   still faithfully copying it into state every time the clearance changed. Editing
   `bowtie.len` to change a bowtie is a mistake the file invited; see "every parameter in
   DEFAULTS is read by somebody" in test/plate-audit.js, which now fails if it comes back. */

// ---- connector shape library ----
// puzzle male footprint protruding OUT from edge (grow>0 => female cavity, cut INTO the edge)
function puzzleShape(edge, e, s, pz, grow, inward) {
  const nw = pz.neckW/2 + grow, r = pz.lobeR + grow;
  const nl = pz.neckL, cd = pz.neckL + pz.lobeR * 0.55;   // lobe centre depth
  const g0 = (edge === '+x' || edge === '+y') ? 1 : -1;
  const g = inward ? -g0 : g0;
  // half-angle where circle meets neck width
  const th = Math.asin(Math.min(0.95, nw / r));
  /* Where the lobe circle crosses the neck flank. The flank has to STOP here.
   *
   * It used to run on to nl*0.55 regardless, and with the shipped proportions that is
   * 0.24 mm (tab) to 0.33 mm (notch) past the crossing — so the outline walked out along
   * y = -nw, overshot, and came straight back along the same line to pick up the arc. A
   * spur of exactly zero area, invisible in every measurement of the shape: the enclosed
   * area and the bounding box are identical to the last bit either way.
   *
   * It is not invisible to the CSG. extrudePoly gives the spur two side quads that lie on
   * top of each other facing opposite ways, which makes the cutter a self-overlapping
   * solid rather than the single clean one csgSubtract requires, and a BSP has no answer
   * for a point that is inside a shell twice. That is where the puzzle notch's holes came
   * from: 30 edges used once and 40 used three times on a 9x9 plate, on three of the four
   * pieces. Ablated on its own — spur restored, everything else in place — the same 30
   * and 40 come straight back.
   *
   * Worth saying plainly, because the note on file said otherwise: the reflex outline was
   * NOT the problem. The shape is exactly as reflex as it was, the neck still meets the
   * lobe at a corner that turns the wrong way, and a cell region minus this cutter is
   * watertight. A reflex cutter is fine here; a self-overlapping one is not.
   *
   * Guarded rather than assumed, because neckL, neckW and lobeR are all editable and a
   * long enough neck genuinely does reach past the crossing, in which case the corner is
   * real and has to stay. */
  const junction = cd - r * Math.cos(th);
  const neckD = nl * 0.55;
  const pts = [];
  pts.push([-0.4, -nw]);                                   // start behind edge
  if (neckD < junction - 1e-6) pts.push([neckD, -nw]);
  for (let k = 0; k <= 18; k++) {                          // lobe arc through the far pole
    const a = -(Math.PI - th) + k * (2 * (Math.PI - th)) / 18;
    pts.push([cd + r * Math.cos(a), r * Math.sin(a)]);
  }
  if (neckD < junction - 1e-6) pts.push([neckD, nw]);
  pts.push([-0.4, nw]);
  // map (depth, lateral) into world
  return pts.map(([dp, lt]) => {
    if (edge === '+x' || edge === '-x') return [e + g * dp, s + lt];
    return [s + lt, e + g * dp];
  });
}
/* The notch a tab fits into, cut up into the floor of the piece across the seam from it
   (pieceConnectors' `notches` or `pnotches`), as one closed solid. buildPiece cuts it, and
   mountLimits keeps the mounting sites out of it; one shape, so the two cannot drift. */
function tabNotch(cfg, nb, pad) {
  if (cfg.connector === 'puzzle')
    return extrudePoly(puzzleShape(nb.edge, nb.e, nb.s, cfg.puzzle, cfg.puzzle.clr, true),
                       -0.5, pad - 0.4);
  const t = cfg.tab, H = pad + cfg.plateHeight;
  const nWr = t.wr + 2*t.clr, nWt = t.wt + 2*t.clr, nDp = t.dp + t.clr;
  // 4-pt taper: no vertex sits exactly on the region side plane; jitter breaks
  // residual coincidences with ring geometry
  const J = 0.0017, BK = 1.0, e = nb.e, s = nb.s + J;
  let pts;
  if (nb.edge === '+x' || nb.edge === '-x') {
    const g = nb.edge === '-x' ? 1 : -1;   // cut extends INTO the piece
    pts = [[e - g*BK, s - nWr/2], [e + g*nDp, s - nWt/2],
           [e + g*nDp, s + nWt/2], [e - g*BK, s + nWr/2]];
  } else {
    const g = nb.edge === '-y' ? 1 : -1;
    pts = [[s - nWr/2, e - g*BK], [s - nWt/2, e + g*nDp],
           [s + nWt/2, e + g*nDp], [s + nWr/2, e - g*BK]];
  }
  return extrudePoly(pts, -0.503, Math.min(t.h + 0.2, H - 0.8));
}
// generic underside key halves (recess cut into one piece's edge region)
function keyHalf(type, edge, e, s, prm, grow) {
  // returns polygon extending prm depth into the piece, 0.5 past the seam
  let prof;   // list of [depth(from seam, +into piece), halfwidth]
  if (type === 'bowtie') {
    prof = [[-0.5, prm.wWaist/2 + grow], [prm.len/2 + grow, prm.wEnd/2 + grow]];
  } else if (type === 'snap') {
    const endStart = prm.len/2 - prm.endLen, tp = prm.taper !== undefined ? prm.taper : 0.8;
    prof = [[-0.5, prm.wMid/2 + grow], [endStart, prm.wMid/2 + grow],
            [endStart + tp, prm.wEnd/2 + grow], [prm.len/2 + grow, prm.wEnd/2 + grow]];
  } else {
    prof = null;   // puzzlekey is not a depth-and-width profile; it is built below
  }
  let pts;
  if (prof) {
    pts = prof.map(([d, w]) => [d, -w]).concat(prof.slice().reverse().map(([d, w]) => [d, w]));
  } else {
    /* Puzzle key half: the waist run out to the lobe circle.
     *
     * The arc is cut into an ODD number of segments so that no vertex lands on the far
     * pole. A vertex there sits on the seam's centreline, which is exactly where two cell
     * regions meet — and both regions cut this same cutter, so both carry the apex and
     * the vertical edge either side of it: one edge used four times per site, 14 per
     * plate on every floor-mounted puzzle key and 7 on a wall-mounted one. It is the
     * defect ENGINE.md records for the puzzle NOTCH, and the rule stated there applies
     * here too — a cutter straddling a region boundary must cross it with a face, not a
     * vertex.
     *
     * The notch keeps its pole, because it mates with a printed tab and reshaping it costs
     * joint geometry; buildPiece starts the region past the pole beyond it instead. Here
     * reshaping costs nothing, because the arc is inflated to put the missing depth back
     * (below). 19 segments rather than the smallest odd number that would do: the count
     * decides where this cutter's facets cross the socket's, and 17 leaves 56 sliver folds
     * in the top-inserted wall cup at the shipped smoothness where 19 leaves none. Measured
     * over 17/19/21/25/33 at arcSegs 6 and 12, on all four mount-and-insert combinations.
     *
     * Nothing measured any of this before, because the audit's puzzlekey cases were
     * building a bowtie: keyType and connector are separate fields and only the page ever
     * kept them in step. */
    const LOBE_SEGS = 19;
    const cd = prm.len/2 - prm.lobeR, ww = prm.waistW/2 + grow, r0 = prm.lobeR + grow;
    /* Inflated so the FACET that spans the pole still reaches cd + r0, since no vertex
       does any more. Left inscribed, the housing loses r0(1 − cos(Δ/2)) of reach — 20 µm
       on the slim key, a sixth of its clearance — which is a change to the FIT paid for a
       change in topology, and this file's own history says those are the ones that get
       away. Circumscribing there instead keeps the reach at exactly lobeR + grow and
       makes the housing very slightly larger everywhere else, up to 26 µm at the widest
       point of the lobe; looser is the harmless direction for a pocket, tighter is not.
       The half-angle depends on the radius and the radius on the half-angle, so it is
       iterated; the correction is under 1% and two passes settle it to a tenth of a
       micron. */
    let r = r0, th = Math.asin(Math.min(0.95, ww / r));
    for (let i = 0; i < 2; i++) {
      r = r0 / Math.cos((Math.PI - th) / LOBE_SEGS);
      th = Math.asin(Math.min(0.95, ww / r));
    }
    pts = [[-0.5, -ww]];
    for (let k = 0; k <= LOBE_SEGS; k++) {
      const a = -(Math.PI - th) + k * (2*(Math.PI - th)) / LOBE_SEGS;
      pts.push([cd + r * Math.cos(a), r * Math.sin(a)]);
    }
    pts.push([-0.5, ww]);
  }
  const g = (edge === '+x' || edge === '+y') ? -1 : 1;   // recess extends INTO this piece
  return pts.map(([dp, lt]) => {
    if (edge === '+x' || edge === '-x') return [e + g * dp, s + lt];
    return [s + lt, e + g * dp];
  });
}
// prism along an arbitrary horizontal axis from a (u,z) profile — for clip keys
function profilePrism(profile, v0, v1, mapUV) {
  // profile: list of [u, z], normalized to CCW; mapUV(u, v) -> [x, y]
  const ar = profile.reduce((acc, p, i) => { const q = profile[(i+1)%profile.length]; return acc + p[0]*q[1] - q[0]*p[1]; }, 0);
  if (ar < 0) profile = profile.slice().reverse();
  /* Normalising the profile to CCW is only half the job, and the missing half shipped
     the snap U-clip inside out for the life of the feature: signed volume -8.84 mm³,
     watertight, zero bad edges, so nothing in either audit could see it.

     A CCW profile in (u, z) only faces outwards if the frame mapUV lays down is
     right-handed in the order this function emits — u across, z up, v along the sweep.
     The bins' scoop and label pass (u, v) => [v, u], which is right-handed and correct;
     snapTopClip passes the identity (u, v) => [u, v], which is its mirror, and every
     face came out reversed. The caller cannot reasonably be expected to know which of
     the two it wrote, so measure it here: sweeping from v1 to v0 instead of v0 to v1
     reverses the sides and both caps together, which is exactly the correction needed. */
  const o = mapUV(0, 0), eu = mapUV(1, 0), ev = mapUV(0, 1);
  const hand = (ev[0]-o[0])*(eu[1]-o[1]) - (ev[1]-o[1])*(eu[0]-o[0]);
  if (hand < 0) { const t = v0; v0 = v1; v1 = t; }
  const polys = [];
  const n = profile.length;
  for (let i = 0; i < n; i++) {
    const a = profile[i], b = profile[(i + 1) % n];
    const p = makePoly([
      [...mapUV(a[0], v0), a[1]], [...mapUV(b[0], v0), b[1]],
      [...mapUV(b[0], v1), b[1]], [...mapUV(a[0], v1), a[1]]]);
    if (p) polys.push(p);
  }
  const { pts, tris } = earTriangulate(profile);
  for (const t of tris) {
    let p = makePoly([t[2], t[1], t[0]].map(i => [...mapUV(pts[i][0], v0), pts[i][1]]));
    if (p) polys.push(p);
    p = makePoly(t.map(i => [...mapUV(pts[i][0], v1), pts[i][1]]));
    if (p) polys.push(p);
  }
  return polys;
}

/* Top-snap (click-lock) system, adapted from the Gridfinity Layout Tool sample.
   Per piece: leg slot with barb undercut + bridge rebate, built from box shells.
   prm: { legT:1.0, legLen:1.35(along), legC:1.35(center from seam), barb:0.18,
          bridgeW:1.7, bridgeD:0.85, wall:0.6, clr }

   The numbers are here and only here. They were written out four times — the plate's
   pocket, the coupon's pocket, the coupon's clip and the download's clip — and the
   pocket and the part they take are the two halves of one interference fit, so a barb
   changed in three places out of four prints a clip that will not click. */
function snapTopPrm(clr) {
  return { legT: 1.0, legLen: 1.35, legC: 1.4, barb: 0.18,
           bridgeW: 1.7, bridgeD: 0.85, wall: 0.6, clr };
}
function snapTopParts(edge, e, s, prm, H) {
  const c = prm.clr;
  const zf = H - 2.35, zLip0 = H - 1.1, zLip1 = H - 0.85, zReb = H - 0.85;
  const legIn = prm.legC - prm.legT/2 - c;          // near flank (toward seam)
  const legOut = prm.legC + prm.legT/2 + c;         // far flank (throat line)
  const cavOut = legOut + prm.barb + 0.05;          // barb cavity far wall
  const hw = prm.legLen/2 + c;                      // slot half-width along seam
  const W = prm.wall;
  /* Each: [d0, d1, s0, s1, z0, z1] in (across-depth, along, z). Six boxes that OVERLAP —
     the same rule the cell regions obey with their BLOAT. Where two of them merely met
     face to face the shared face was counted twice and the shared edge four times: 7 bad
     edges per site, 196 on a 9x9 plate, none of them a hole and all of them noise over the
     ones that were. The walls therefore start below the slab's top rather than on it, and
     the far wall stops short of the flanks' outer faces rather than reaching them. */
  const OVER = 0.05;
  const boxes = [];
  // floor slab under the whole pocket
  boxes.push([legIn - W, cavOut + W, -hw - W, hw + W, zf - 0.6, zf]);
  // near wall (seam side of the leg slot) — stops at the rebate so the bridge seats on it
  boxes.push([legIn - W, legIn, -hw - W, hw + W, zf - OVER, zReb]);
  // side walls (along-seam flanks) full height
  boxes.push([legIn - W, cavOut + W, -hw - W, -hw, zf - OVER, H]);
  boxes.push([legIn - W, cavOut + W, hw, hw + W, zf - OVER, H]);
  // far wall below the lip (cavity outer), held clear of the flanks' outer faces
  boxes.push([cavOut, cavOut + W, -hw - W/2, hw + W/2, zf - OVER, H]);
  // the lip itself: protrudes 0.12 past the throat line so the barb must click past
  const lipIn = legOut - 0.12;
  boxes.push([lipIn, cavOut + W, -hw - W, hw + W, zLip1, H]);
  const wedge = { d0: lipIn, d1: cavOut, z0: zLip0, z1: zLip1, s0: -hw, s1: hw };
  /* The envelope the plate has to give up for all of this: open to the seam, and just
     INSIDE the pocket's own skin on the other three sides and underneath, so the boxes
     above stand 0.05 mm deep in solid plate and the slicer fuses them to it.
     It used to be 0.02 mm OUTSIDE the skin on all four, which left the whole pocket a
     free-standing island in a cavity it never touched — visible only as a hairline in the
     preview, and only because the plate was cut open around it. Once the cut is a real
     subtraction the sign of that 0.02 is the difference between a pocket welded to the
     plate and a loose block sitting in a hole. */
  const env = [ -0.5, cavOut + W - OVER, -hw - W + OVER, hw + W - OVER, zf - 0.6 + OVER ];
  return { boxes, wedge, env, zf };
}
function snapTopPocket(edge, e, s, prm, H) {
  const { boxes, wedge } = snapTopParts(edge, e, s, prm, H);
  const g = (edge === '+x' || edge === '+y') ? -1 : 1;   // depth direction into the piece
  const J = 0.0017, ss = s + J;
  const map = (d, t) => {
    if (edge === '+x' || edge === '-x') return [e + g*d, ss + t];
    return [ss + t, e + g*d];
  };
  const polys = [];
  const ccw = (pts) => {
    const a = pts.reduce((acc, p, i) => { const q = pts[(i+1)%pts.length]; return acc + p[0]*q[1] - q[0]*p[1]; }, 0);
    return a > 0 ? pts : pts.slice().reverse();
  };
  for (const [d0, d1, s0, s1, z0, z1] of boxes) {
    const pts = ccw([map(d0, s0), map(d1, s0), map(d1, s1), map(d0, s1)]);
    for (const p of extrudePoly(pts, z0, z1)) polys.push(p);
  }
  // barb-lip wedge: 45° underside so it prints without support
  const wpts = (z, d) => [map(d, wedge.s0), map(d, wedge.s1)];
  const [A0, A1] = wpts(0, wedge.d0), [B0, B1] = wpts(0, wedge.d1);
  /* The boxes above are laid out in (depth, along) and handed to extrudePoly, which
     normalises whatever winding `map` produced. The wedge is written out vertex by
     vertex and had no such protection: `map` puts down a right-handed (d, t, z) frame on
     the -x and +y edges and its mirror on +x and -y, so half of every top-snap plate
     carried the barb lip inside out — one 8-triangle shell of -0.072 mm³ per site,
     watertight, invisible to a total-volume check because it sits in a pile of
     overlapping shells that sum positive regardless. Measure the frame and reverse to
     suit, the same correction profilePrism makes for the same reason. */
  const o0 = map(0, 0), od = map(1, 0), ot = map(0, 1);
  const hand = (od[0]-o0[0])*(ot[1]-o0[1]) - (od[1]-o0[1])*(ot[0]-o0[0]);
  const face = (vs) => { const p = makePoly(hand < 0 ? vs.slice().reverse() : vs); if (p) polys.push(p); };
  face([[...A0, wedge.z1], [...B0, wedge.z0], [...B0, wedge.z1]]);
  face([[...B1, wedge.z1], [...B1, wedge.z0], [...A1, wedge.z1]]);
  // wedge slope + top + back faces
  face([[...A0, wedge.z1], [...A1, wedge.z1], [...B1, wedge.z0], [...B0, wedge.z0]]);
  face([[...B0, wedge.z0], [...B1, wedge.z0], [...B1, wedge.z1], [...B0, wedge.z1]]);
  face([[...A0, wedge.z1], [...B0, wedge.z1], [...B1, wedge.z1], [...A1, wedge.z1]]);
  return polys;
}
// the printed U-clip: cross-section in (across, z), extruded along the seam
function snapTopClip(prm, H) {
  const t = prm.legT, bd = prm.bridgeD, barb = prm.barb;
  const li = prm.legC - t/2, lo = prm.legC + t/2;
  const bl = lo + 0.15;
  // easier: define with z measured downward then flip
  const legDrop = 1.5;                       // floor 1.9 .. bridge underside 3.4
  const P = [];
  P.push([-bl, 0]); P.push([bl, 0]);                      // top of bridge
  P.push([bl, -bd]); P.push([lo, -bd]);                   // bridge right end, underside
  P.push([lo, -(bd + 0.28)]);                             // leg outer, short shank
  P.push([lo + barb, -(bd + 0.40)]);                      // barb ramp out
  P.push([lo + barb, -(bd + 0.62)]);                      // barb flat (catches lip underside)
  P.push([lo - 0.05, -(bd + 0.92)]);                      // ramp back in (insertion lead)
  P.push([lo - 0.05, -(bd + legDrop - 0.12)]);            // lower shank
  P.push([lo - 0.18, -(bd + legDrop)]);                   // tip chamfer
  P.push([li, -(bd + legDrop)]);                          // tip inner
  P.push([li, -bd]);                                      // leg inner up to bridge
  P.push([-li, -bd]);                                     // across the bridge underside
  P.push([-li, -(bd + legDrop)]);
  P.push([-lo + 0.18, -(bd + legDrop)]);
  P.push([-lo + 0.05, -(bd + legDrop - 0.12)]);
  P.push([-lo + 0.05, -(bd + 0.92)]);
  P.push([-lo - barb, -(bd + 0.62)]);
  P.push([-lo - barb, -(bd + 0.40)]);
  P.push([-lo, -(bd + 0.28)]);
  P.push([-lo, -bd]); P.push([-bl, -bd]);
  const zTopClip = bd + legDrop;
  const prof2 = P.map(([u, z]) => [u, z + zTopClip]);     // shift so bottom = 0
  const w = prm.legLen / 2;
  return profilePrism(prof2, -w, w, (u, v) => [u, v]);
}

/* The pocket a top-inserted key drops into: a floor slab with a U of wall standing on it.
 *
 * Two CLOSED extrusions that overlap, not one surface stitched together by hand. The
 * hand-stitched version was open by 8 to 38 edges depending on the key shape, wound the
 * wrong way in 5 to 11 places and carried a coplanar fold, and it read −55 mm³ of
 * enclosed volume for a pocket that displaces about +40. All of that came from the same
 * habit: it laid the floor slab across the WHOLE outer outline and then stood the walls
 * on top of the slab's face rather than joining them to its edge, so the wall feet and
 * the slab's outer rim were T-junctions on faces that no repair pass ever sees —
 * healCsgSeams runs inside csgSubtract, and nothing here was subtracted.
 *
 * The band between the two outlines is a simple polygon and that is the whole trick. Both
 * outlines run from the seam, into the piece, around the key and back to the seam, so
 * laying `out` down and returning along `inn` closes a U whose two ends sit on the seam
 * plane. extrudePoly closes a simple polygon by construction, and the slab underneath is
 * a second one. They overlap by 0.05 in z, the way every other pair of shells in this
 * file overlaps, so the slicer fuses them and neither has to know the other exists.
 *
 * The solid this makes is the same solid as before, vertex for vertex on every face a
 * key touches: wall between `inn` and `out` up to zTop, floor at zf, slab down to
 * zf − 0.6. Only the topology changed.
 */
function topPocketCup(type, edge, e, s, prm, clr, zf, zTop) {
  // trim both polylines flush at the seam plane (drop the -0.5 protrusion)
  const axis = (edge === '+x' || edge === '-x') ? 0 : 1;
  const dirOut = (edge === '+x' || edge === '+y') ? 1 : -1;   // direction pointing out of the piece
  const clampP = (pts) => pts.map(p => {
    const q = p.slice();
    if ((q[axis] - e) * dirOut > 1e-9) q[axis] = e;   // clamp only points past the seam
    return q;
  });
  const inn = clampP(keyHalf(type, edge, e, s, prm, clr));
  const out = clampP(keyHalf(type, edge, e, s, prm, clr + 0.6));
  const polys = extrudePoly(out.concat(inn.slice().reverse()), zf - 0.05, zTop);
  polys.push(...extrudePoly(out, zf - 0.6, zf));
  return polys;
}

/* One keyed junction, built the one way — the ONLY answer to "what does a key site do
   to the solid it sits in".
 *
 * There are three housings and they are not variants of each other: a bottom-inserted
 * key needs a recess cut up from the underside, a top-inserted one needs a cup built
 * down from above with the material over it clipped away, and a top-inserted snap needs
 * the leg slot and bridge rebate instead. buildPiece cuts them into a cell region and
 * buildFitSample cuts them into a coupon tile, and until now those were two
 * transcriptions of the same three constructions. The coupon's copy had never learned
 * about the last two: it answered every top-inserted configuration with the bottom
 * recess, so the coupon you printed to check your clearance tested a joint you were not
 * building — a pocket open at the wrong face, at the wrong depth, taking a key 0.3 mm
 * taller than the one in the download.
 *
 * `kind` is decided once, by the caller that can see the configuration (src/ui.js
 * activeJoint), for the same reason connectorPart and keysNeeded are: three answers to
 * one question is two too many, and the third is always the one nobody updates.
 *
 * Returns the operations for one site: `cut` — ONE closed cutter solid to subtract — and
 * `add`, closed shells to stand in the cavity it leaves. A housing put in from above also
 * says where it stands, for mountLimits to keep the mounting pockets out of it (#75):
 * `footprint`, the outline everything it cuts or builds stays inside, and `bottom`, the
 * underside of the floor it builds under the key, the lowest it reaches.
 *
 * The top-inserted housings used to return a third thing: convex prisms for
 * clipConvexPrismTop, which peeled the material above a z-plane off whatever it was
 * handed. That is where every top-insert plate's holes came from. The clip splits the
 * surface by the prism's side planes and by the z-plane and then throws the inside-and-
 * above fragments away, and it emits NOTHING in their place — no floor at z0, no wall up
 * the prism's flanks. The result is the shape you wanted with the cut left open: 12 edges
 * on a plain box, 52 on a cell region, 1620 to 7308 on a 9x9 plate. The cup was expected
 * to close it and never could, being a separate shell 0.05 mm away.
 *
 * A closed prism through csgSubtract does the same removal AND closes it, and the reason
 * that was not done in the first place — ENGINE.md §2's ban on BSP cuts crossing the
 * socket cones — was measured rather than assumed this time. A cell region minus this
 * prism, which spans the whole rim cone band, comes back watertight and correctly
 * oriented at arcSegs 6, 12 and 24, with the volume the cut should remove. §2a already
 * said the ban had outlived the bugs behind it; this is one of the three features it was
 * written for, retested.
 */
function keySiteOps(kind, shape, prm, clr, edge, e, s, H) {
  if (kind === 'snaptop') {
    const p = snapTopPrm(clr);
    const { env, boxes } = snapTopParts(edge, e, s, p, H);
    const g2 = (edge === '+x' || edge === '+y') ? -1 : 1;
    const ss2 = s + 0.0017;
    const rect = (edge === '+x' || edge === '-x')
      ? [[e + g2*env[0], ss2 + env[2]], [e + g2*env[1], ss2 + env[2]],
         [e + g2*env[1], ss2 + env[3]], [e + g2*env[0], ss2 + env[3]]]
      : [[ss2 + env[2], e + g2*env[0]], [ss2 + env[3], e + g2*env[0]],
         [ss2 + env[3], e + g2*env[1]], [ss2 + env[2], e + g2*env[1]]];
    // the slot's rectangle out to the walls round it, open to the seam as the cut is
    const t = Math.max(...boxes.map((b) => b[3])), d = Math.max(...boxes.map((b) => b[1]));
    const footprint = [[env[0], -t], [d, -t], [d, t], [env[0], t]].map(([u, v]) =>
      edge === '+x' || edge === '-x' ? [e + g2*u, ss2 + v] : [ss2 + v, e + g2*u]);
    return { cut: extrudePoly(rect, env[4], H + 0.5),
             add: snapTopPocket(edge, e, s, p, H),
             footprint, bottom: Math.min(...boxes.map((b) => b[4])) };
  }
  if (kind === 'cup') {
    const zf = Math.max(1.2, H - 2.25), zTop = H - 0.85;
    /* Grown 0.55 against the cup's 0.6, so the cup's outer skin stands 0.05 inside solid
       plate — the same overlap the cell regions use, and the reason neither shell needs a
       coplanar face against the other. The cutter follows keyHalf rather than its convex
       decomposition, so the cavity is parallel to the wall it houses everywhere instead
       of squaring off across the dogbone's taper. */
    return { cut: extrudePoly(keyHalf(shape, edge, e, s, prm, clr + 0.55), zf - 0.55, H + 0.5),
             add: topPocketCup(shape, edge, e, s, prm, clr, zf, zTop),
             footprint: keyHalf(shape, edge, e, s, prm, clr + 0.6), bottom: zf - 0.6 };
  }
  /* Bottom-inserted recess. The depth is prm.depth capped clear of the plate top, which
     is what every configuration was already cutting: 2.3 for the H-clip, 2.0 for both
     key housings (the floor mount's pad is forced to key.depth + 0.8, so its old
     `pad - 0.6` cap never bound). The key that goes in is prm.depth - 0.15 tall; that
     pairing is the whole reason the depth travels on the dimensions. */
  return { cut: extrudePoly(keyHalf(shape, edge, e, s, prm, clr), -0.5,
                            Math.min(prm.depth, H - 0.8)),
           add: [] };
}

// H-clip proportions expressed as a snap (dogbone) profile — proven-clean cut path
function hclipPrm(hc) {
  const endLen = hc.flangeT + 0.25;
  // depth is the recess this is cut to, as on every other key's dimensions — the clip
  // itself comes out 0.15 shorter. It used to read 2.15, the clip's height, while
  // buildPiece cut 2.3 from a literal and ui.js patched the 2.3 back on to size the part.
  return { len: hc.waistL + 2*endLen, wMid: hc.waistW, wEnd: hc.flangeW,
           endLen, taper: 0.25, depth: 2.3, clr: hc.clr };
}
// (legacy two-rect version, unused)
function hclipHalfRects(edge, e, s, hc, grow) {
  const J = 0.0017;
  const tW = hc.waistW/2 + grow, pW = hc.flangeW/2 + grow;
  const t0 = -0.5, t1 = hc.waistL/2 + grow + 0.05;          // throat span from seam
  const p0 = hc.waistL/2 - 0.05, p1 = hc.waistL/2 + hc.flangeT + grow;  // pocket span
  const g = (edge === '+x' || edge === '+y') ? -1 : 1;      // into the piece
  const mk = (d0, d1, w) => {
    const ss = s + J;
    if (edge === '+x' || edge === '-x')
      return [[e + g*d0, ss - w], [e + g*d1, ss - w], [e + g*d1, ss + w], [e + g*d0, ss + w]];
    return [[ss - w, e + g*d0], [ss - w, e + g*d1], [ss + w, e + g*d1], [ss + w, e + g*d0]];
  };
  return [mk(t0, t1, tW), mk(p0, p1, pW)];
}

// full key outlines (for export)
function keyOutline(type, prm) {
  if (type === 'bowtie')
    return [[-prm.len/2, -prm.wEnd/2], [0, -prm.wWaist/2], [prm.len/2, -prm.wEnd/2],
            [prm.len/2, prm.wEnd/2], [0, prm.wWaist/2], [-prm.len/2, prm.wEnd/2]];
  if (type === 'hclip') {
    const wl = prm.waistL/2, ft = prm.flangeT, fw = prm.flangeW/2, ww = prm.waistW/2;
    return [[-wl-ft, -fw], [-wl, -fw], [-wl, -ww], [wl, -ww], [wl, -fw], [wl+ft, -fw],
            [wl+ft, fw], [wl, fw], [wl, ww], [-wl, ww], [-wl, fw], [-wl-ft, fw]];
  }
  if (type === 'snap') {
    const es = prm.len/2 - prm.endLen, tp = prm.taper !== undefined ? prm.taper : 0.8;
    return [[-prm.len/2, -prm.wEnd/2], [-es - tp, -prm.wEnd/2], [-es, -prm.wMid/2],
            [es, -prm.wMid/2], [es + tp, -prm.wEnd/2], [prm.len/2, -prm.wEnd/2],
            [prm.len/2, prm.wEnd/2], [es + tp, prm.wEnd/2], [es, prm.wMid/2],
            [-es, prm.wMid/2], [-es - tp, prm.wEnd/2], [-prm.len/2, prm.wEnd/2]];
  }
  // puzzlekey: two lobes joined at x = ±0.5 (guaranteed simple polygon)
  const r = prm.lobeR, cd = prm.len/2 - r;
  const aj = Math.acos(Math.max(-0.98, (0.5 - cd) / r));
  const pts = [];
  for (let k = 0; k <= 16; k++) {   // right lobe, CCW from lower junction
    const a = -aj + k * (2*aj) / 16;
    pts.push([cd + r * Math.cos(a), r * Math.sin(a)]);
  }
  for (let k = 0; k <= 16; k++) {   // left lobe
    const a = (Math.PI - aj) + k * (2*aj) / 16;
    pts.push([-cd + r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}
function buildKey(type, prm, height) {
  let polys = extrudePoly(keyOutline(type, prm), 0, height);
  if (type === 'snap') {   // spring slot through the middle
    const sl = prm.len * 0.62, sw = 1.3;
    polys = csgSubtract(polys, extrudePoly(
      [[-sl/2, -sw/2], [sl/2, -sw/2], [sl/2, sw/2], [-sl/2, sw/2]], -0.5, height + 0.5));
  }
  return polys;
}

// triangulate an annular region between outer loop (CCW) and inner loop (CCW)
// via keyhole bridging, then ear clipping
function triangulateRing(outer, inner) {
  // bridge from inner's rightmost vertex to a visible outer vertex
  let mi = 0;
  for (let i = 1; i < inner.length; i++) if (inner[i][0] > inner[mi][0]) mi = i;
  const M = inner[mi];
  const segInt = (a, b, c, d) => {
    const d1 = [b[0]-a[0], b[1]-a[1]], d2 = [d[0]-c[0], d[1]-c[1]];
    const den = d1[0]*d2[1] - d1[1]*d2[0];
    if (Math.abs(den) < 1e-12) return false;
    const t = ((c[0]-a[0])*d2[1] - (c[1]-a[1])*d2[0]) / den;
    const u = ((c[0]-a[0])*d1[1] - (c[1]-a[1])*d1[0]) / den;
    return t > 1e-7 && t < 1-1e-7 && u > 1e-7 && u < 1-1e-7;
  };
  const cand = outer.map((p, i) => [i, (p[0]-M[0])**2 + (p[1]-M[1])**2])
                    .sort((a, b) => a[1] - b[1]);
  let oi = cand[0][0];
  for (const [i] of cand) {
    const O = outer[i];
    let blocked = false;
    for (let k = 0; k < outer.length && !blocked; k++) {
      const k2 = (k+1) % outer.length;
      if (k === i || k2 === i) continue;
      if (segInt(M, O, outer[k], outer[k2])) blocked = true;
    }
    for (let k = 0; k < inner.length && !blocked; k++) {
      const k2 = (k+1) % inner.length;
      if (k === mi || k2 === mi) continue;
      if (segInt(M, O, inner[k], inner[k2])) blocked = true;
    }
    if (!blocked) { oi = i; break; }
  }
  // splice: outer[0..oi], M, inner reversed from mi, M, outer[oi..]
  const innerCW = [];
  for (let k = 0; k < inner.length; k++) innerCW.push(inner[(mi - k + inner.length) % inner.length]);
  const merged = [];
  for (let k = 0; k <= oi; k++) merged.push(outer[k]);
  merged.push(...innerCW, inner[mi].slice(), outer[oi].slice());
  for (let k = oi + 1; k < outer.length; k++) merged.push(outer[k]);
  const { pts, tris } = earTriangulate(merged);
  return { pts, tris };
}

/* The region's outline with every point the strip's edges need: where a side of `open`
   crosses it, and a corner of `open` it passes within `tol` of. A vertex within `tol` of a
   side is moved onto it, so no two points of this shell are closer than the edge-matching
   tolerance anyone reading the mesh uses (1e-3 in checkManifold).

   And a vertex within ten `tol` of a corner the outline runs through is moved onto the
   corner itself. Without that, the arc's next vertex one or two thousandths past the
   corner went onto the side's line beyond it, the outline ran out along that line and
   the strip's underside piece came back up it: a needle of no width, which earTriangulate
   dropped a triangle of, a hole in the bed face (0.1 mm margins beside 2.08 mm ones by a
   3.08 mm corner). Three and six `tol` still left some. So the outline moves by up to
   ten `tol` here, a hundredth, and by `tol` elsewhere, inside this shell only: the
   margin's region beside the strip starts more than a hundredth past the strip's side
   (clearCut), so it has none of the vertices moved. */
function openSplit(loop, open, tol) {
  let C = loop.map((p) => [p[0], p[1]]);
  const corners = [];
  for (const x of [open[0], open[2]]) for (const y of [open[1], open[3]])
    if (isFinite(x) && isFinite(y)) corners.push([x, y]);
  for (const q of corners) {
    for (let i = 0; i < C.length; i++) {
      const a = C[i], b = C[(i + 1) % C.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx*dx + dy*dy;
      const s = l2 ? Math.max(0, Math.min(1, ((q[0]-a[0])*dx + (q[1]-a[1])*dy) / l2)) : 0;
      if (Math.hypot(a[0] + s*dx - q[0], a[1] + s*dy - q[1]) > tol) continue;
      if (Math.hypot(a[0] - q[0], a[1] - q[1]) <= tol) C[i] = q.slice();
      else if (Math.hypot(b[0] - q[0], b[1] - q[1]) <= tol) C[(i + 1) % C.length] = q.slice();
      else C.splice(i + 1, 0, q.slice());
      break;
    }
  }
  const lines = [[0, open[0]], [1, open[1]], [0, open[2]], [1, open[3]]].filter(([, c]) => isFinite(c));
  for (const [k, c] of lines) for (const p of C) if (Math.abs(p[k] - c) <= tol) p[k] = c;
  for (const q of corners)
    for (const p of C) if (Math.hypot(p[0] - q[0], p[1] - q[1]) <= 10 * tol) { p[0] = q[0]; p[1] = q[1]; }
  for (const [k, c] of lines) {
    const out = [];
    for (let i = 0; i < C.length; i++) {
      const a = C[i], b = C[(i + 1) % C.length];
      out.push(a);
      if ((a[k] - c) * (b[k] - c) < 0) {
        const p = [0, 0];
        p[k] = c;
        p[1-k] = a[1-k] + (c - a[k]) / (b[k] - a[k]) * (b[1-k] - a[1-k]);
        out.push(p);
      }
    }
    C = out;
  }
  return C.filter((p, i) => {
    const q = C[(i + 1) % C.length];
    return p[0] !== q[0] || p[1] !== q[1];
  });
}

// direct watertight mesh for a cell region (no CSG); supports closed floor (pad>0)
/* Skeleton cell region — a lighter alternative to directCellRegion.
 *
 * CONSTRUCTIVE, never subtractive. Hollowing a solid cell would mean BSP cuts in the
 * region immediately outside the socket cones, which ENGINE.md names as the confirmed
 * mesh-destroyer. So this builds less material in the first place.
 *
 * Above the socket's vertical section (z 2.5 up) the cell stays exactly as solid as
 * before: that band carries the rim, the wall pockets connectors live in, and the join
 * to neighbouring cells. Below it the material becomes a shell of `skin` following the
 * socket profile, and the bulk between that shell and the cell boundary simply is not
 * built. One closed shell, so there are no overlapping or coplanar caps to confuse a
 * slicer.
 *
 * `open`, when given, is [x0, y0, x1, y1]: the bulk is left out only inside it, and the
 * rest of the region is solid all the way down. buildPiece passes it for a cell whose
 * region has grown over part of a margin (see clearCut there), so the plastic below z 2.5
 * stays where the margin had it. ±Infinity on a side that has no such strip.
 */
function skeletonCellRegion(clipped, prof, cx, cy, H, arcSegs, skin, open) {
  const polys = [];
  /* With `open`, the bulk is left out of `under`, the part of the region inside it, rather
     than the whole region, and the outline gains the points the solid strip's edges need. */
  let under = clipped, clip = null;
  const nicks = [];
  const inOpen = (p) => !open || (p[0] >= open[0] - 1e-9 && p[0] <= open[2] + 1e-9 &&
                                  p[1] >= open[1] - 1e-9 && p[1] <= open[3] + 1e-9);
  if (open) {
    clipped = openSplit(clipped, open, 1e-3);
    // every point clipToRect works out again is one already there: the outline's, or a
    // corner of `open`, and it is given back exactly so the edges match
    const known = clipped.concat([[open[0], open[1]], [open[2], open[1]],
                                  [open[2], open[3]], [open[0], open[3]]]);
    clip = (x0, y0, x1, y1) => {
      const c = clipToRect(clipped, x0, y0, x1, y1);
      return c && c.map((p) => known.find((q) => Math.abs(q[0] - p[0]) < 1e-7 &&
                                                 Math.abs(q[1] - p[1]) < 1e-7) || p);
    };
    under = clip(open[0], open[1], open[2], open[3]);
    /* Where the outline runs through a corner of `open` itself — 1.38 mm margins by a
       4.88 mm corner put the arc through it — `under` meets the outline at that one point
       and the strip either side is pinched to nothing there: one edge with four faces on
       it. So that corner of the bulk left out is cut off NICK inside, which leaves
       0.0005 mm² of plastic the margin never had, and the strip goes round it. */
    if (under) {
      const onOutline = new Set(clipped.map((p) => `${p}`));
      const outlineEdge = new Set(clipped.map((p, i) => `${p}|${clipped[(i + 1) % clipped.length]}`));
      const NICK = 0.03, nicked = [];
      for (let i = 0; i < under.length; i++) {
        const p = under[(i + under.length - 1) % under.length], q = under[i];
        const r = under[(i + 1) % under.length];
        const along = (s) => (s[0] === q[0] || s[1] === q[1]) &&
                             Math.hypot(s[0] - q[0], s[1] - q[1]) > 2 * NICK;
        if (onOutline.has(`${q}`) && !outlineEdge.has(`${p}|${q}`) && !outlineEdge.has(`${q}|${r}`) &&
            along(p) && along(r)) {
          const toward = (s) => [q[0] + Math.sign(s[0] - q[0]) * NICK, q[1] + Math.sign(s[1] - q[1]) * NICK];
          const a = toward(p), b = toward(r);
          nicked.push(a, b);
          nicks.push([a, q, b]);
        } else nicked.push(q);
      }
      under = nicked;
    }
  }
  const zs = prof.zs.slice(1, 5), ds = prof.ds.slice(1, 5);
  const ringAt = (i, off) => {
    const d = ds[i];
    const r = prof.rTop - (d - ds[ds.length - 1]);
    return roundedSquareRing(cx, cy, prof.pitchHalf - d + off, r + off, arcSegs);
  };
  const inner = [0, 1, 2, 3].map((i) => ringAt(i, 0));
  const shell = [0, 1, 2].map((i) => ringAt(i, skin));
  const n = inner[0].length;

  // socket surface, all the way up — identical winding to directCellRegion
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      const a0 = [inner[i][j][0], inner[i][j][1], zs[i]], b0 = [inner[i][k][0], inner[i][k][1], zs[i]];
      const a1 = [inner[i+1][j][0], inner[i+1][j][1], zs[i+1]], b1 = [inner[i+1][k][0], inner[i+1][k][1], zs[i+1]];
      let p = makePoly([b0, a0, b1]); if (p) polys.push(p);
      p = makePoly([b1, a0, a1]); if (p) polys.push(p);
    }
  // outer face of the shell, reversed so its normals point away from the material
  for (let i = 0; i < 2; i++)
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      const a0 = [shell[i][j][0], shell[i][j][1], zs[i]], b0 = [shell[i][k][0], shell[i][k][1], zs[i]];
      const a1 = [shell[i+1][j][0], shell[i+1][j][1], zs[i+1]], b1 = [shell[i+1][k][0], shell[i+1][k][1], zs[i+1]];
      let p = makePoly([a0, b0, b1]); if (p) polys.push(p);
      p = makePoly([a0, b1, a1]); if (p) polys.push(p);
    }
  /* Same silent failure as the direct cell had: every one of these is a face with a
     hole in it, handed to the ear clipper. See annulusStrip. */
  const annulus = (outerLoop, innerLoop, z, up) =>
    polys.push(...annulusStrip(outerLoop, innerLoop, cx, cy, z, up));
  annulus(shell[0], inner[0], zs[0], false);            // underside of the shell
  annulus(under, shell[2], zs[2], false);               // underside of the solid band
  const wall = (a, b, z0, z1) => {
    const p = makePoly([[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]]);
    if (p) polys.push(p);
  };
  const edges = new Set();
  for (let i = 0; i < clipped.length; i++) {            // outer wall of the solid band
    const a = clipped[i], b = clipped[(i + 1) % clipped.length];
    wall(a, b, zs[2], H);
    edges.add(`${a}|${b}`);
    // and on down to the bed where the strip is
    if (!inOpen([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) wall(a, b, 0, zs[2]);
  }
  annulus(clipped, inner[3].map((v) => [v[0], v[1]]), H, true);   // the rim
  if (!open) return polys;
  // the strip's inner side, facing the bulk that is left out
  for (let i = 0; i < under.length; i++) {
    const a = under[i], b = under[(i + 1) % under.length];
    if (!edges.has(`${a}|${b}`)) wall(b, a, 0, zs[2]);
  }
  /* Its underside, in convex pieces either side of the open rectangle and a triangle at
     each nick, each piece given the points of the pieces beside it that fall along one
     of its edges — the open rectangle's corners, the ends of a nick — so their edges
     meet point for point. */
  const [ox0, oy0, ox1, oy1] = open;
  const pieces = nicks.slice();
  if (isFinite(ox0)) pieces.push(clip(-Infinity, -Infinity, ox0, Infinity));
  if (isFinite(ox1)) pieces.push(clip(ox1, -Infinity, Infinity, Infinity));
  if (isFinite(oy0)) pieces.push(clip(ox0, -Infinity, ox1, oy0));
  if (isFinite(oy1)) pieces.push(clip(ox0, oy1, ox1, Infinity));
  const ends = [[ox0, oy0], [ox0, oy1], [ox1, oy0], [ox1, oy1]]
    .filter(([x, y]) => isFinite(x) && isFinite(y))
    .concat(...nicks.map(([a, , b]) => [a, b]));
  for (const piece of pieces) {
    if (!piece) continue;
    let pts = piece;
    for (const s of ends) {
      const k = pts.findIndex((p, i) => {
        const q = pts[(i + 1) % pts.length];
        return (p[0] === s[0] && q[0] === s[0] && Math.min(p[1], q[1]) < s[1] - 1e-9 &&
                Math.max(p[1], q[1]) > s[1] + 1e-9) ||
               (p[1] === s[1] && q[1] === s[1] && Math.min(p[0], q[0]) < s[0] - 1e-9 &&
                Math.max(p[0], q[0]) > s[0] + 1e-9);
      });
      if (k >= 0) pts = pts.slice(0, k + 1).concat([s], pts.slice(k + 1));
    }
    const { pts: P, tris } = earTriangulate(pts);
    for (const t of tris) {
      const p = makePoly([[P[t[2]][0], P[t[2]][1], 0], [P[t[1]][0], P[t[1]][1], 0],
                          [P[t[0]][0], P[t[0]][1], 0]]);
      if (p) polys.push(p);
    }
  }
  return polys;
}

/* Cap the flat face between a cell outline and a socket ring.
 *
 * This is why every baseplate shipped with holes in it. The face is an annulus, and
 * an annulus is a face with a hole, which is the one job earTriangulate fails at
 * without saying so — it returns a partial result instead of throwing. On a full cell
 * the ring is 0.25 mm wide (42 mm cell, 41.5 mm socket opening), which is exactly the
 * thin-ring case that shipped bins with 218 boundary edges.
 *
 * Both loops are star-shaped about the cell centre, so they can be paired by sweeping
 * angle and advancing whichever loop's next vertex comes first. Every vertex of both
 * loops is used, so the cap meets the side wall and the socket surface exactly, and no
 * triangle is ever discarded for being degenerate. It cannot half-succeed: it emits
 * exactly outer.length + inner.length triangles or none at all.
 *
 * Sweeping on angle alone is not enough. The outer loop is a rectangle with four
 * corners; the inner ring has 4*arcSegs. So the sweep parks on one outer corner and fans
 * across a quarter of the ring — and a fan from a point outside a convex loop only stays
 * inside the annulus as far as that point's tangent to the loop. Past the tangent the
 * triangle turns over. A rim built this way is still closed and encloses the right
 * volume, so neither the manifold check nor a volume check can see it, but 21% of its
 * triangles faced downwards at the shipped arcSegs 6, and 33% at 24.
 *
 * So each step also checks the sign. When the angular choice would turn a triangle over
 * and the other choice would not, take the other: that steps the outer loop on to the
 * next corner, which is where the fan should have restarted anyway.
 *
 * On how much this was worth, since the temptation is to claim it was the bug: csgSubtract
 * builds its BSP from the region's own polygon planes, so a wrong-facing plane does make
 * the tree answer "outside" for solid material millimetres away, and it did throw away
 * part of every dovetail notch's ceiling. But measured on its own it is worth 6-17% of
 * the bad edges, and reverting only this fix leaves dovetail at 118, magnets+screws at 8
 * and the rest watertight. See ENGINE.md 2a.3. Fix it because an inside-out triangle is wrong on its
 * own terms.
 */
function annulusStrip(outerLoop, innerLoop, cx, cy, z, up) {
  const ang = (p) => {
    const a = Math.atan2(p[1] - cy, p[0] - cx);
    return a < 0 ? a + 2 * Math.PI : a;
  };
  // CCW, and started at the vertex with the smallest angle, so angles only increase
  const norm = (loop) => {
    const L = loop.map((p) => [p[0], p[1]]);
    if (polyArea2D(L) < 0) L.reverse();
    let s = 0;
    for (let i = 1; i < L.length; i++) if (ang(L[i]) < ang(L[s])) s = i;
    return L.slice(s).concat(L.slice(0, s));
  };
  const unwrap = (L) => {
    const out = [ang(L[0])];
    for (let k = 1; k < L.length; k++) {
      let v = ang(L[k]);
      while (v < out[k - 1]) v += 2 * Math.PI;
      out.push(v);
    }
    out.push(out[0] + 2 * Math.PI);
    return out;
  };

  const O = norm(outerLoop), I = norm(innerLoop);
  const n = O.length, m = I.length;
  if (n < 3 || m < 3) return [];
  const oa = unwrap(O), ia = unwrap(I);
  const polys = [];
  const at = (v) => [v[0], v[1], z];
  const emit = (a, b, c) => {
    const p = makePoly(up ? [at(a), at(b), at(c)] : [at(c), at(b), at(a)]);
    if (p) polys.push(p);
  };

  const turn = (a, b, c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
  let i = 0, j = 0;
  while (i < n || j < m) {
    let takeOuter = (j >= m) || (i < n && oa[i + 1] <= ia[j + 1]);
    if (i < n && j < m) {
      const byOuter = turn(O[i % n], O[(i + 1) % n], I[j % m]);
      const byInner = turn(O[i % n], I[(j + 1) % m], I[j % m]);
      if (takeOuter ? (byOuter <= 0 && byInner > 0) : (byInner <= 0 && byOuter > 0)) takeOuter = !takeOuter;
    }
    if (takeOuter) { emit(O[i % n], O[(i + 1) % n], I[j % m]); i++; }
    else { emit(O[i % n], I[(j + 1) % m], I[j % m]); j++; }
  }
  return polys;
}

/* Where a cell's bottom cap is fanned from: the average of its outline, unless a spoke
   from there passes a few thousandths from a corner of a mounting cutter's wall.

   The cutter is a cylinder of 12 or 14 sides, and the subtraction cuts the cap along
   each side's plane. Where a spoke passes that close to a corner, the two sides meeting
   there cross it a couple of thousandths apart and further than that from the corner.
   healCsgSeams takes the two crossings for one point, and the sliver between them and
   the corner, which is floor, goes with it: three open edges at the pocket's rim (one
   cell with 6 mm magnets and 4 mm corners, or 0.25 and 0.5 mm margins joined to the cell
   beside the same corner). The window is under a hundredth wide, so whether a plate hit
   it was a lottery on its margins and corner radius.

   So where a spoke from the average comes within FAN_NEAR of a corner, the fan moves to
   the first of a few points about the average from which every spoke keeps FAN_CLEAR
   from every corner and every triangle still turns the outline's way. Where the
   average's spokes are clear, which is most cells, nothing moves; where no point is
   clear, nothing moves either. The cap is the same flat face whichever point it is
   fanned from.

   The joints' cutters stand on the bottom face too (a puzzle notch's lobes, a dovetail's
   notch, a key's recess from beneath), and nothing kept the spokes off their corners. A
   spoke 8.1 microns from the corner of a puzzle notch's lobe, in a piece one cell wide
   at 14.71 mm and a field of 0.3, lost a sliver of floor 2 microns thin whichever order
   the cut was taken in (cutAgain in buildPiece): six open edges on each of three
   pieces. So they are avoided as well, with FAN_JOINT more room than the mounting
   cutters' corners, since 8.1 microns is past FAN_NEAR and still went; `avoid` takes a
   point's extra room as its third number. A plate with no joint has no such point, and
   its fan is where it was.

   The socket floor is fanned the same way, from the cell's centre (directCellRegion), and
   a magnet pocket from above or a screw's shank stands on it. An 11.1 mm magnet from
   above at 48.55 mm has a corner of each pocket 4.7 microns from a spoke to the floor's
   rounded corner, by `gap` below, and lost a sliver of floor there: six open edges in
   every cell, whatever way the pockets were cut. How near is not what decides it: main's
   pocket for that magnet has a corner 1.0 micron from the same spoke and comes out
   closed. So a cell that comes out open at the floor's height has its floor fanned again
   clear of those cutters' corners (buildPiece), from `start`, the centre it is fanned
   from when nothing is near. */
const FAN_NEAR = 0.008, FAN_CLEAR = 0.01, FAN_JOINT = 0.01;
function fanCentre(oc, avoid, start) {
  const n = oc.length, cc = [0, 0];
  if (start) { cc[0] = start[0]; cc[1] = start[1]; }
  else for (const p of oc) { cc[0] += p[0]/n; cc[1] += p[1]/n; }
  if (!avoid || !avoid.length) return cc;
  const gap = (c) => {
    let g = Infinity;
    for (const p of oc) {
      const dx = p[0] - c[0], dy = p[1] - c[1], L2 = dx*dx + dy*dy;
      if (L2 < 1e-12) continue;
      for (const q of avoid) {
        const t = Math.max(0, Math.min(1, ((q[0] - c[0])*dx + (q[1] - c[1])*dy) / L2));
        g = Math.min(g, Math.hypot(c[0] + t*dx - q[0], c[1] + t*dy - q[1]) - (q[2] || 0));
      }
    }
    return g;
  };
  if (gap(cc) >= FAN_NEAR) return cc;
  const turn = Math.sign(polyArea2D(oc));
  const fans = (c) => oc.every((p, i) => {
    const q = oc[(i + 1) % n];
    return turn * ((p[0] - c[0])*(q[1] - c[1]) - (p[1] - c[1])*(q[0] - c[0])) > 1e-6;
  });
  for (const rho of [0.05, 0.1, 0.2, 0.4, 0.8, 1.6])
    for (let k = 0; k < 12; k++) {
      const c = [cc[0] + rho*Math.cos(k*Math.PI/6), cc[1] + rho*Math.sin(k*Math.PI/6)];
      if (fans(c) && gap(c) >= FAN_CLEAR) return c;
    }
  return cc;
}

/* `half` is the cell's half size on each axis, [hx, hy]: left out, a whole cell at the
   profile's pitch. A half cell passes its own (see halfStrips) and gets the same socket,
   the same distance in from each of its sides, on a rounded rectangle: the strip around
   the socket, the rim on top and the floor cap all follow the ring, and annulusStrip
   pairs the cell outline against it by angle about the centre as it does a square, both
   loops being star-shaped about that point.

   `avoid` is where the mounting and joint cutters' walls stand on the bottom face
   (fanCentre), and `floorAvoid` where the mounting cutters' stand on the socket floor. */
function directCellRegion(clipped, prof, cx, cy, H, pad, arcSegs, half, avoid, floorAvoid) {
  const polys = [];
  const { pts: oc } = earTriangulate(clipped);
  const n = oc.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const p = makePoly([[oc[i][0], oc[i][1], 0], [oc[j][0], oc[j][1], 0],
                        [oc[j][0], oc[j][1], H], [oc[i][0], oc[i][1], H]]);
    if (p) polys.push(p);
  }
  const [hx, hy] = half || [prof.pitchHalf, prof.pitchHalf];
  const zs = prof.zs.slice(1, 5), ds = prof.ds.slice(1, 5);
  const rings = zs.map((z, i) => {
    const d = ds[i];
    const r = prof.rTop - (d - ds[ds.length-1]);
    return roundedRectRing(cx, cy, hx - d, hy - d, r, arcSegs).map(p => [p[0], p[1], z]);
  });
  const rn = rings[0].length;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < rn; j++) {
      const k = (j + 1) % rn;
      let p = makePoly([rings[i][k], rings[i][j], rings[i+1][k]]); if (p) polys.push(p);
      p = makePoly([rings[i+1][k], rings[i][j], rings[i+1][j]]); if (p) polys.push(p);
    }
  }
  polys.push(...annulusStrip(oc, rings[rings.length - 1], cx, cy, H, true));
  if (pad > 0.01) {
    /* Full bottom cap, fanned from the region's centre — the same construction as the
       socket floor disc below it, and for the same reason.
     *
     * It was an ear clip, which on a four-corner region is two triangles and a diagonal
     * and is perfectly well behaved. Give the region a rounded outer corner and it
     * becomes a thirteen-gon, and ear clipping a thirteen-gon lays a chain of chords
     * right across the cell — chords that skim the mounting cylinders tangentially, carve
     * the same corner of a facet twice a few microns apart, and leave the sliver spurs
     * this file spends healCsgSeams repairing. Measured over outer radii 0 to 5 with
     * magnets, screws and both: the ear clip leaks at r = 2 and r = 4 and is clean either
     * side, which is a lottery rather than a property. A fan from an interior point has
     * no chords: every edge either lies on the outline or runs to one fixed point. */
    const cc = fanCentre(oc, avoid);
    polys.footAt = cc;   // where the bottom cap was fanned from, so a refan can tell it moved
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const p = makePoly([[cc[0], cc[1], 0], [oc[j][0], oc[j][1], 0], [oc[i][0], oc[i][1], 0]]);
      if (p) polys.push(p);
    }
    const fl = rings[0];
    const c = [...(floorAvoid ? fanCentre(fl, floorAvoid, [cx, cy]) : [cx, cy]), fl[0][2]];
    // whether that fan moved: where it did not, the floor is the one it would have been
    if (c[0] !== cx || c[1] !== cy) polys.floorMoved = true;
    for (let j = 0; j < rn; j++) {
      const k = (j + 1) % rn;
      const p = makePoly([c, fl[j], fl[k]]); if (p) polys.push(p);
    }
  } else {
    /* No floor pad means the socket runs clean through, so the underside is the same
       annulus as the top. It used to be left off entirely, which is half of every
       plate's missing faces.
     *
     * There used to be a SECOND underside here as well — a triangulateRing keyhole cap
     * over the same annulus — left behind when annulusStrip took the job over. It looked
     * harmless because on every shipped plate it emitted nothing at all: the keyhole
     * merge of a 4-corner outline with the socket ring is the malformed input
     * earTriangulate gives up on, and giving up silently is exactly what it does. Feed it
     * an outline with rounded corners and it makes partial progress instead — 37
     * triangles where the annulus needs 68 — laying a second, incomplete floor on top of
     * the first. That was the whole of the test tile's 47 boundary edges (42 used three
     * times where the two caps overlapped, 5 used once where neither reached), and the
     * tile was the only caller that ever passed a rounded outline in. */
    polys.push(...annulusStrip(oc, rings[0], cx, cy, rings[0][0][2], false));
  }
  return polys;
}

// ---------- plate builder ----------
/* One print layer, at the 0.2 mm the page's material estimate assumes (its 0.8 mm top
   and bottom skins are four layers). The thinnest plastic a slicer can be counted on to
   lay down: between two faces closer than this it may put nothing at all, so a floor
   that thin can print as a hole however closed the mesh is. */
const PRINT_LAYER = 0.2;
/* Plastic left between a mounting pocket and the face it stops short of: one layer. The
   solid floor was a fixed 2.8 mm, so a 6 × 3 mm magnet, as common as the 6 × 2 the spec
   draws, was cut clean through it: from above it fell out of the bottom, from below it
   stood 0.2 mm proud of the socket floor.
   One layer and no more, because more raises plates that were sound: 2.8 mm holds the
   spec's 6.5 × 2.4 magnet over 0.4 of plastic and always printed it, and a 0.6 skin makes
   that plate 0.2 mm taller — and the height the Bins page is handed with it — for
   nothing. So the floor stays 2.8 for anything up to 2.6 deep, as it always was, and
   grows only past that, where what is left under the pocket might not print. A corner
   boss is held to the same line: 2.6 tall, so 2.4 deep at most. */
const MOUNT_SKIN = PRINT_LAYER;
/* The corner bosses of baseMode 'bosses': a quarter square this far in from each cell
   corner, its inner corner rounded, never taller than BOSS_H. Named because mountLimits
   has to know how much room a boss leaves around its pocket. */
const BOSS_W = 12.5, BOSS_R = 3.5, BOSS_H = 2.6;
/* How tall a corner boss is built: enough for its pocket and a layer, up to BOSS_H. */
const bossHeight = (cfg) => Math.min(BOSS_H, Math.max(
  cfg.magnets ? cfg.magnetH + 0.8 : 0,
  cfg.screws ? cfg.screwHeadDepth + 1.0 : 0));

/* The floor a joint houses itself in: keys in the floor, and the puzzle's lobes, whose
   notch runs up into it. None for the rest. */
function jointFloor(cfg) {
  const keyedConn = ['bowtie', 'snap', 'puzzlekey'].includes(cfg.connector);
  if (keyedConn && cfg.keyMount !== 'wall') return cfg.key.depth + 0.8;
  return cfg.connector === 'puzzle' ? 2.6 : 0;
}

/* Whether the corner bosses are built: baseMode 'bosses', and nothing under them. A boss
   stands on the bed, up to 2.6 mm, with its pocket opening below it or on top of it. A
   floor under the sockets, the one a joint houses itself in (2.8 mm for keys, 2.6 for the
   puzzle's lobes) or one asked for, would stand round it as tall or taller: the bosses
   were buried in it and their pockets with them, sealed in solid or cut short by it, and
   no magnet could go in (#70). A floor is what a solid base is, so with one the plate is
   built as a solid base builds it, its pockets cut into the floor and the floor grown to
   suit them; a boss would only have stood inside it. */
function cornerBosses(cfg) {
  return cfg.baseMode === 'bosses' && !(cfg.bottomPad > 0) && !(jointFloor(cfg) > 0);
}

/* How thick the solid floor under the sockets is: what was asked for, raised to whatever
   the plate is carrying needs. A pocket cut into the floor — a magnet from either side, a
   screw head's counterbore from below — has to be shallower than the floor by
   MOUNT_SKIN, or it is a hole.
   Its own function because the page needs the plate's height before anything is built:
   a plate taller than the printer can build is a check, not a surprise in the slicer. */
function platePad(cfg) {
  let pad = cfg.bottomPad;
  /* Rounded to the micron, because 2.6 + 0.2 is 2.8000000000000003 and that is not a
     reason to move every face of a plate that was 2.8 before. */
  const under = (depth) => Math.round((depth + MOUNT_SKIN) * 1e6) / 1e6;
  if ((cfg.magnets || cfg.screws) && !cornerBosses(cfg)) {
    pad = Math.max(pad, cfg.magnetBase || 2.8);
    if (cfg.magnets) pad = Math.max(pad, under(cfg.magnetH));
    if (cfg.screws && MOUNT_BORE.head.cuts(cfg.screwHeadD, cfg.screwHoleD))
      pad = Math.max(pad, under(cfg.screwHeadDepth));
  }
  return Math.max(pad, jointFloor(cfg));
}

/* Plastic left round a mounting cut, to whatever holds it. 1 mm rather than a token
   wall, and measured: the sites sit holeOffset from each cell centre whatever the
   pitch, and with less than this between them and the socket floor's edge the cutter's
   facets graze the floor's own triangulation — screws at a 36 mm pitch leaked 192 edges
   with 0.65 mm to spare. */
const MOUNT_WALL = 1.0;
/* How near a pocket's ceiling may come to a dovetail notch's before the two count as
   level, and how near its walls may come to any joint's cut without breaking into it.
   See mountLimits. */
const MOUNT_LEVEL = 0.05, MOUNT_SEAM = 0.01;
/* How far a cut is moved, 1.7 microns along each axis, when it is taken again for coming
   out open or with a face turned over (cutAgain, in buildPiece). A corner boss's cut from
   beneath is moved two of them along each axis, off where the cell's stands. */
const NUDGE = 0.0017;
/* How far a mounting bore about (x, y) can grow before it meets any of `segs`, as the
   radius of the circle through its corners: the polygon cylinder() cuts, `sides` flats
   with a corner at every 2πk/sides from +x, or that turned `turn` about its axis, as
   fastenerCutter turns a shank (MOUNT_BORE.screw). A point is in that polygon when it
   stands no further out along any flat's normal than R cos(π/sides), so along one
   segment the least R that takes a point of it in is at an end, or where the segment
   crosses the line out through a corner, on which a point's R is its distance. */
function boreReach(sides, segs, x, y, turn = 0) {
  const step = 2 * Math.PI / sides, h = Math.cos(step / 2);
  const cx = [], cy = [], nx = [], ny = [];
  for (let k = 0; k < sides; k++) {
    cx.push(Math.cos(k * step + turn)); cy.push(Math.sin(k * step + turn));
    nx.push(Math.cos((k + 0.5) * step + turn)); ny.push(Math.sin((k + 0.5) * step + turn));
  }
  const at = (dx, dy) => {
    let m = -Infinity;
    for (let k = 0; k < sides; k++) m = Math.max(m, dx * nx[k] + dy * ny[k]);
    return m / h;
  };
  let r = Infinity;
  for (const [a, b] of segs) {
    const ax = a[0] - x, ay = a[1] - y, ex = b[0] - a[0], ey = b[1] - a[1];
    r = Math.min(r, at(ax, ay), at(ax + ex, ay + ey));
    for (let k = 0; k < sides; k++) {
      const den = ex * cy[k] - ey * cx[k];
      if (Math.abs(den) < 1e-12) continue;
      const t = (ay * cx[k] - ax * cy[k]) / den;
      if (t < 0 || t > 1) continue;
      const s = (ax + t * ex) * cx[k] + (ay + t * ey) * cy[k];
      if (s >= 0) r = Math.min(r, s);
    }
  }
  return r;
}
/* The largest mounting cuts this configuration has room for, as diameters and depths in
   the units the page's fields use. Magnets and screws sit holeOffset (13 mm, the spec's)
   from each cell centre at ANY pitch, so the room round them shrinks with the pitch:
   below about 34 mm a stock magnet pocket no longer fits inside its cell at all, and every
   magnet-and-screw leak a pitch sweep found, 24.5 to 36 mm, was a cutter out past the
   socket floor or the cell edge.
 *
 * Three kinds of room, by where the cut opens:
 *   - into the socket (a magnet from above, the screw shank): it must stay on the socket
 *     floor, or it crosses the floor's chamfer cone — see ENGINE.md §2;
 *   - under the floor (a magnet from below, the counterbore): it must stay in its cell;
 *   - in a corner boss: it must stay in the boss, which is shorter than the solid floor
 *     and does not grow with the pocket, so it also caps the depth; and one that opens on
 *     the boss's top must clear the socket's rim over it (#83).
 *
 * And whichever way it opens, it must stay out of a joint's cut in the floor beside it:
 * a key's recess, or the notch a tab fits into, where a dovetail's lets a pocket from
 * beneath in only so far as its tab leaves room. That one needs `layout`, which says
 * where the seams are; without it no joint is counted.
 *
 * These are measurements, not field ranges, and can come out below the field's minimum
 * or negative — a screw shank at a 34 mm pitch has −0.1 mm. That means no cut of any size
 * fits there; the page turns it into a check on the design rather than a range for the
 * field (src/ui.js readNumber), since no number typed into the field could fix it.
 *
 * `known` is the `cuts` of an earlier answer for the same design on the same layout,
 * with only the mounting sizes changed since: the joint's cuts are not measured again
 * unless the floor has moved, which moves their ceilings. The page reads the magnet's
 * size last and asks again for it, after the screws' sizes have settled the floor. */
function mountLimits(cfg, layout, known) {
  const half = cfg.pitch / 2, off = cfg.holeOffset;
  const tol = cfg.tolerance === 'tight' ? +0.1 : cfg.tolerance === 'loose' ? -0.1 : 0;
  // distance from a point at (s, s) to the edge of a rounded square of half-size h,
  // corner radius r, centred on the origin
  const roomIn = (h, r, s) => {
    const q = s - (h - r);
    return q > 0 ? r - Math.SQRT2 * q : h - s;
  };
  // the socket floor ring, as buildPiece's profile and roundedSquareRing make it
  const dBot = 2.85 + tol, hf = half - dBot;
  const rf = Math.max(0.3, Math.min(cfg.socketRadius - (dBot - cfg.topCutoff), hf - 0.01));
  const onFloor = roomIn(hf, rf, off) - MOUNT_WALL;
  const inCell = half - off - MOUNT_WALL;
  const s = half - off;              // the site's distance in from the cell's edges
  const inBoss = Math.min(roomIn(BOSS_W, BOSS_R, s), s) - MOUNT_WALL;
  /* A corner boss's hole that opens on its top, a magnet put in from above or a screw's
     shank, has the socket's rim to pass on the way in or out, as one in a solid floor has
     the edge of the socket floor; and over the boss the rim is the socket's wall, which
     is not cut (buildPiece cuts the rim away under a boss, up to just under its top;
     #83). From 0.7 mm up it stands 2.15 mm in from the cell's edges, and further in at
     the socket's rounded corner, which is the way each site faces. Measured on the ring
     buildPiece's profile makes (directCellRegion), polygon and all, from each of the four
     sites, since its corners are not mirror images of one another, and MOUNT_SEAM short.
     The boss alone took a 6 mm magnet from above at 36.13 mm with the rim 0.26 mm over
     its pocket, and the default 3 mm screw at 33 mm with the rim 0.53 mm over its hole,
     with Download on. */
  const dMid = 2.15 + tol;
  const rim = roundedRectRing(0, 0, half - dMid, half - dMid, cfg.socketRadius - (dMid - cfg.topCutoff),
                              cfg.arcSegs || 6);
  let onRim = Infinity;
  for (const [x, y] of [[off, off], [-off, off], [-off, -off], [off, -off]])
    rim.forEach((a, i) => {
      const b = rim[(i + 1) % rim.length], ex = b[0] - a[0], ey = b[1] - a[1];
      onRim = Math.min(onRim, (ex * (y - a[1]) - ey * (x - a[0])) / Math.hypot(ex, ey) - MOUNT_SEAM);
    });
  const bosses = cornerBosses(cfg);
  const top = bosses ? Math.min(inBoss, onRim) : onFloor, under = bosses ? inBoss : inCell;
  const r10 = (x) => Math.floor(x * 10 + 1e-9) / 10;   // a cap is given in tenths, rounded down
  /* A cell's four sites are 2 × holeOffset apart, 26 mm, so past a pitch of about 50 mm
     the room above lets a cut reach the one beside it before it reaches anything else:
     two 1-inch magnet pockets met at a 55 mm pitch and left 52 open edges. Each cut stops
     half a MOUNT_WALL short of the line halfway between two sites, so a pocket's corners
     stop at 12.5 mm and the wall between two pockets is at least MOUNT_WALL, 1 mm. */
  const beside = off - MOUNT_WALL / 2;
  const fit = (r) => Math.min(r, beside);
  /* A joint cut up into the solid floor beside the sites: the recess a key or an H-clip
     is put into from beneath (keyPlan's 'recess', in the floor or in the wall), or the
     notch a dovetail or puzzle tab fits into (tabNotch). Each starts under the plate, as
     a magnet pocket from beneath, a counterbore and a shank do, so any of those that
     reaches one in plan has broken into it. A magnet from above meets it unless the
     pocket's floor stands at least MOUNT_SKIN over the cut's ceiling.

     The housing a key is put into from above (keySiteOps' 'cup' and 'snaptop') is a
     cavity cut and a cup built in it: a floor 0.6 mm thick under the key, its underside
     1.4 mm over the socket floor (1.3 for a snap clip), and walls from there up, at a
     corner where four cells meet. Over a solid floor nothing reaches it: a pocket from
     above stops under it, and a shank, which stays on the socket floor, is in the
     socket's open air up there. A corner boss stands on the bed, though, with its
     pocket's mouth at the bed or at the boss's top (bossHeight, at most 2.6 mm), and the
     housing is made after the pockets are cut, so it stood in any it reached (#75): a
     wall bowtie at 36.13 mm left 1.3 mm³ of it in the four 6 mm magnet pockets beside
     the seam, in the top 0.6 mm of each, and 1.6 mm³ in 9.3 mm ones at 39.46 mm, and a
     7.9 mm magnet 1.45 mm deep, level with the cavity's floor, left 13 edges open a
     piece, all with Download on. So it counts as a cut that stands from its underside
     up ('housing'), as wide as all it cuts or builds: a pocket from beneath clears it by
     stopping MOUNT_LEVEL under that, and a pocket from above and a shank, which go in
     through it, meet any they reach. Keys in the wall reach a boss's pocket up to
     40 mm, the H-clip up to 38.5 and a snap clip in the wall up to 35; nothing over a
     solid floor, and nothing else.

     Measured off the solids buildPiece cuts, at the sites it cuts pockets at: whole cells
     only, so a housing beside a half cell or a margin is measured from the whole cell on
     the other side of it, which is the only one with pockets. A corner boss's pocket is at
     the same site, and the joint is cut out of the boss too (#70), so it counts the same
     way; a pocket from above in a boss has its floor the pocket's depth under the boss's
     top rather than the floor's.

     Issue #64: a bowtie in the floor at 42 mm, with magnets from beneath, built 12 bad
     edges at 7.9 mm and 19 at 10, with Download on; puzzle tabs at 36 to 40 mm built 26
     to 86 with the spec's 6.5 × 2.4 magnet. The pocket had run into the cut with its
     ceiling level with the cut's: a 2 mm magnet or the default counterbore with a key's
     2 mm recess, a 2.4 mm magnet with a tab's notch. The two ceilings then share a face
     that two subtractions split their own ways. All 86 pockets tried level with a cut
     went bad; moved 0.001 mm up or down, 3 of them did, and 0.003 mm or more, none.
     MOUNT_LEVEL counts 0.05 mm as level.

     Off the level, what a pocket may do depends on the cut, measured on random designs
     past where a pocket first meets one: keys and tabs, magnets from both sides, screw
     heads and shanks, halves and margins, pitches that are not round numbers.
       - A key's recess, an H-clip's or a puzzle tab's notch takes no pocket at all ('cut').
         One a sliver in has gone bad off the level: 0.019 mm into a snap key's recess at
         36.52 mm, with a 0.5 mm fit clearance, at four depths on main. Let in wherever
         the magnet or screw stayed clear of the key or tab, 7 of 2,519 such pockets at
         the default fit or tighter went bad, 0.02 to 0.14 mm in, and 8 of 1,151 at
         looser fits, 0.2 to 0.65 mm in.
       - A dovetail's notch takes a pocket from beneath, a sliver or deep, unless it is
         level with the notch ('level') or the magnet or screw in it would reach the other
         piece's tab, which stands the fit clearance inside the notch ('part'). None of
         3,699 such designs went bad, 1,086 of them on the page's design at 40.5 to
         44.5 mm. So a 12.7 mm magnet at 42 mm, 2 or 3 mm thick, is taken: its pocket is
         0.04 to 0.09 mm into the notch and the magnet 0.24 mm clear of the tab.
       - A pocket from above meets any of them unless its floor stands a layer over the
         cut's ceiling ('floor').
     The pocket is measured as fastenerCutter cuts it, as a polygon (boreReach), not by the
     circle through its corners, which kept sizes out that came a flat's width short.

     A pocket that stops short of a cut stops MOUNT_SEAM short. The weld in healCsgSeams
     takes points VTOL apart for one, and a thinner wall than a few of those can come out
     welded through: 4 of 715 pockets less than 0.005 mm short went bad, and none of 1,941
     from 0.005 to 0.03 mm. Under a dovetail's notch that leaves a gap of refused sizes
     below the largest (`gaps`), between the one that stops MOUNT_SEAM short and the one
     that breaks in. Past the weld's reach there is still the lottery the room measured
     here does not see, about one design in a thousand, single sizes with clean ones on
     either side, and it needs the pocket and the cut together: a 14.1 mm counterbore 2.4
     to 3 mm deep, 0.09 mm short of a dovetail's notch at 43.17 mm, loose, folds an edge
     at the notch's corner, byte for byte as on main, and is clean at 2.35 mm deep, at
     14.075 and 14.125 mm across, at every size from there into the notch, and with no
     counterbore. A guard out that far would refuse sizes that build clean on both sides
     of it and still miss the next, 0.1 mm off. A wall of 1 mm would refuse the 6 mm
     magnet from beneath with a bowtie at 42 mm, which has 0.84 mm to spare and always
     built clean. */
  const pad = platePad(cfg), again = !!known && known.pad === pad;
  /* Each cut as { top, segs, sites }: its ceiling, its footprint, and each site in reach
     of it as how far a bore's corner circle (`room`) and the bores themselves (`bore`, by
     their sides) can grow before they meet the cut, and a magnet or screw (`body`) before
     it meets the part in it. Where the site stands from the cut's own origin (`x`, `y`)
     is kept for a turned shank (MOUNT_BORE.screw), measured for the sizes asked. */
  const jointCuts = again ? known.list : [];
  /* Room past the most the cell or the floor leaves cannot stop a size, so nothing
     further off than that is measured, and nothing at all where neither leaves any. A
     plate the page will build has at most 900 cells; at 30 × 30 with puzzle tabs this
     is a few milliseconds, on every redraw. */
  const reach = Math.max(fit(top), fit(under));
  if (layout && !again && cfg.connector !== 'none' && reach > 0) {
    const plan = keyPlan(cfg), H = pad + cfg.plateHeight;
    /* A cut's footprint, as the segments its walls stand on, its extent and its ceiling,
       for each seam it can be cut from, and the part's that goes in it: the key's half,
       or the tab of the piece across the seam, as buildPiece stands it there, the fit
       clearance inside the cut. Every cut from one seam is the same solid moved along it
       (keyHalf, puzzleShape, tabNotch), so it is worked out at the origin once and each
       site is moved the other way instead. */
    const shapes = {};
    const ring = (pts) => pts.map((p, i) => [p, pts[(i + 1) % pts.length]]);
    const shapeOf = (edge) => {
      if (shapes[edge]) return shapes[edge];
      const at = { edge, e: 0, s: 0 };
      // a housing a key is put into from above, from its underside up through the plate
      const housing = plan.kind === 'cup' || plan.kind === 'snaptop'
        ? keySiteOps(plan.kind, plan.shape, plan.prm, plan.clr, edge, 0, 0, H) : null;
      const solid = housing ? extrudePoly(housing.footprint, housing.bottom, H + 0.5)
        : plan.kind === 'recess' ? keySiteOps(plan.kind, plan.shape, plan.prm, plan.clr, edge, 0, 0, H).cut
        : tabNotch(cfg, at, pad);
      const segs = [], bb = [Infinity, Infinity, -Infinity, -Infinity];
      let ceiling = -Infinity;
      for (const p of solid) {
        for (const v of p.verts) {
          ceiling = Math.max(ceiling, v[2]);
          bb[0] = Math.min(bb[0], v[0]); bb[1] = Math.min(bb[1], v[1]);
          bb[2] = Math.max(bb[2], v[0]); bb[3] = Math.max(bb[3], v[1]);
        }
        if (Math.abs(p.plane.n[2]) > 1e-9) continue;
        const a = p.verts[0], b = p.verts.find((v) => Math.hypot(v[0] - a[0], v[1] - a[1]) > 1e-9);
        if (b) segs.push([a, b]);
      }
      const part = plan.kind === 'recess' || housing ? keyHalf(plan.shape, edge, 0, 0, plan.prm, 0)
        : cfg.connector === 'puzzle' ? puzzleShape(OPP[edge], 0, 0, cfg.puzzle, 0, false)
        : tabFootprint(OPP[edge], 0, 0, cfg.tab.wr, cfg.tab.wt, cfg.tab.dp, 0.8);
      // the ceiling to the micron: a notch's is 2.2 + 0.2, 2.4000000000000004 as summed
      const roof = Math.round(ceiling * 1e6) / 1e6;
      const bottom = housing ? Math.round(housing.bottom * 1e6) / 1e6 : undefined;
      return (shapes[edge] = { segs, bb, ceiling: roof, bottom, part: ring(part) });
    };
    // how far a point is from the footprint, less than none inside it
    const from = (segs, x, y) => {
      let d = Infinity, inside = false;
      for (const [a, b] of segs) {
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((x - a[0])*dx + (y - a[1])*dy) / (dx*dx + dy*dy)));
        d = Math.min(d, Math.hypot(a[0] + t*dx - x, a[1] + t*dy - y));
        if ((a[1] > y) !== (b[1] > y) && x < a[0] + (y - a[1]) * dx / dy) inside = !inside;
      }
      return inside ? -d : d;
    };
    for (const piece of layout.pieces) {
      const conn = pieceConnectors(cfg, layout, piece);
      // the cuts buildPiece makes in this piece: notches for tabs, recesses for keys, and
      // the housings of keys put in from above
      const cuts = [...conn.notches, ...conn.pnotches,
        ...conn.keyed.filter((bo) => !(plan.junction && offJunction(bo, cfg.pitch, piece)))];
      for (const bo of cuts) {
        const { segs, bb, ceiling, bottom, part } = shapeOf(bo.edge);
        const across = bo.edge === '+x' || bo.edge === '-x';
        const ox = across ? bo.e : bo.s, oy = across ? bo.s : bo.e;
        // the whole cells with a site in reach of it (a half cell has none; see buildPiece)
        const cells = (lo, hi, m, n) => [Math.max(0, Math.floor((lo - reach - off - half - m) / cfg.pitch)),
                                          Math.min(n - 1, Math.ceil((hi + reach + off - half - m) / cfg.pitch))];
        const [i0, i1] = cells(bb[0] + ox, bb[2] + ox, piece.mL, piece.nx);
        const [j0, j1] = cells(bb[1] + oy, bb[3] + oy, piece.mF, piece.ny);
        const sites = [];
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++)
          for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
            const x = piece.mL + i*cfg.pitch + half + sx*off - ox;
            const y = piece.mF + j*cfg.pitch + half + sy*off - oy;
            if (x < bb[0] - reach || x > bb[2] + reach || y < bb[1] - reach || y > bb[3] + reach) continue;
            // the bores and the part stand further off than the corner circle, or as far
            const room = from(segs, x, y);
            if (room >= reach) continue;
            const bore = (n) => room > 0 ? boreReach(n, segs, x, y) : room;
            sites.push({ x, y, room, body: from(part, x, y), bore: { 12: bore(12), 14: bore(14) } });
          }
        if (sites.length) jointCuts.push({ top: ceiling, bottom, segs, sites });
      }
    }
  }
  /* The bores as fastenerCutter cuts them (MOUNT_BORE): how many sides, and the largest
     size whose corners stay inside a radius. Each stands its flats on its size, so its
     corners stand out past it, and a magnet's 0.1 mm over its radius where that is
     further. The shank and the counterbore are turned where the cutter turns them, and
     measured so: their turns go by the sizes asked, the head's and the magnet's as well
     as the shank's, so it is the bores of this design that are measured, and a head that
     turns can be given another cap, and other sizes refused beside a joint's cut, than a
     head that does not (MOUNT_BORE). A counterbore within MOUNT_BORE.head.snap of the
     magnet pocket's corners is cut at the pocket's, up to 0.05 mm further out or in, so
     its sizes are read back through that (head.fitsCut), which goes by the room alone:
     the band does not move the cap with the head typed. */
  const magnetR = cfg.magnets ? MOUNT_BORE.magnet.r(cfg.magnetD) : 0;
  const BORE = { magnetD: MOUNT_BORE.magnet, screwHoleD: MOUNT_BORE.hole,
                 screwHeadD: { sides: MOUNT_BORE.head.sides, fits: (room) => MOUNT_BORE.head.fitsCut(room, magnetR) } };
  const { turn: shankTurn, headTurn } = cfg.screws ? MOUNT_BORE.screw(cfg) : { turn: 0, headTurn: 0 };
  // the room the cell, the floor or a boss leaves, and the hole beside
  const own = { magnetD: fit(cfg.magnetSide === 'top' ? top : under), screwHoleD: fit(top), screwHeadD: fit(under) };
  /* A shank runs up the magnet pocket's axis, and has to clear it as it would a
     counterbore (MOUNT_BORE.head.over): its corners 0.005 mm inside the pocket's flats.
     Any wider, and the pocket's 14 flats cross the shank's 12 corners, the walls weave
     round each other as a counterbore's under the line would, and the magnet has no
     ledge to stop against. No turn of the shank kept such a pair closed: 5 mm under a
     5.1 mm magnet from above and a 5.4 mm head, closed unturned at 42 mm, left 47 open
     edges turned for the magnet's corners; turned for the shank's corners on the
     pocket's flats as well it closed, but 3.0177 under a 3 mm magnet and a 6.557 head at
     43.43 mm, closed the other two ways, then left 58. */
  const ledge = cfg.magnets
    ? MOUNT_BORE.hole.fits(MOUNT_BORE.magnet.r(cfg.magnetD) * Math.cos(Math.PI / MOUNT_BORE.magnet.sides) - 0.005)
    : Infinity;
  // a dovetail's notch takes a pocket from beneath that breaks into it; every other cut does not
  const notch = cfg.connector === 'dovetail';
  /* The cuts are measured where they stand in the cells, and a corner boss's stands two
     NUDGEs along each axis off that (buildPiece), up to 2·NUDGE·√2 (4.8 microns) nearer a
     pocket: one MOUNT_SEAM short of the cell's cut was 0.0051 to 0.0055 mm short of an
     H-clip's recess in the boss, and 0.0057 to 0.0070 of a key's in the walls. So in a
     boss a pocket stops that much further off, MOUNT_SEAM short of the boss's cut as
     well. Counting a design's magnet, screw hole and screw head apart, at every 0.01 mm
     of pitch from 30 to 60 with the five joints that reach the bosses, it lowers 2,676
     of the 33,430 caps a joint sets (8%), all by a tenth but 6 of a dovetail's by a
     hundredth, and starts a dovetail's refused sizes (`near`) a hundredth lower in 5,392
     of its 24,008. Without corner bosses nothing moves. */
  const seam = MOUNT_SEAM + (bosses ? 2 * NUDGE * Math.SQRT2 : 0);
  /* What the joint's cuts leave one size, as { cap, why, near }: the largest size, and what
     stops it: 'cut', a pocket that would break into a key's recess or a puzzle tab's notch;
     'floor', one from above that leaves no layer of floor over a cut; 'level', one from
     beneath as deep as a dovetail's notch; 'part', a magnet or screw that would reach the
     tab in one. Each stops MOUNT_SEAM short of the cut. `near` is where that leaves sizes
     under the cap refused, as [from, to]: a dovetail's notch, which a pocket may break
     into, but not stop just short of. */
  const jointFor = (f) => {
    const { sides, fits } = BORE[f];
    /* the room a bore has, measured again for a turned shank or counterbore
       (MOUNT_BORE.screw), and kept on the site by its sides and turn: the page asks again
       on the same cuts (`known`) once the head and the magnet are read, and measuring
       every site again was nearly all that asking again cost */
    const turn = f === 'screwHoleD' ? shankTurn : f === 'screwHeadD' ? headTurn : 0;
    const reach = (c, s) => {
      if (!turn) return s.bore[sides];
      if (!(s.room > 0)) return s.room;
      const kept = s.turned || (s.turned = new Map()), key = `${sides} ${turn}`;
      if (!kept.has(key)) kept.set(key, boreReach(sides, c.segs, s.x, s.y, turn));
      return kept.get(key);
    };
    const above = f === 'magnetD' && cfg.magnetSide === 'top';
    // how high a pocket from beneath goes; a shank goes through
    const ceiling = f === 'magnetD' ? cfg.magnetH : f === 'screwHeadD' ? cfg.screwHeadDepth : Infinity;
    let cap = Infinity, why = false;
    const near = [];
    for (const c of jointCuts) {
      /* a pocket from above clears a cut whose ceiling it leaves a layer of floor over; in
         a corner boss its floor is the pocket's depth under the boss's top */
      if (above && c.bottom === undefined &&
          !(c.top + MOUNT_SKIN > (bosses ? bossHeight(cfg) : pad) - cfg.magnetH + 1e-6)) continue;
      /* a housing a key is put into from above stands from its underside (`bottom`) up: a
         pocket from beneath clears it by stopping MOUNT_LEVEL under that, to the micron as
         level is below. One from above takes its magnet in through it, and a shank goes up
         through it, so each meets one it reaches. */
      if (c.bottom !== undefined && !above &&
          Math.round((c.bottom - ceiling) * 1e6) / 1e6 >= MOUNT_LEVEL) continue;
      /* Level within MOUNT_LEVEL, measured to the micron, so a pocket that far above the
         notch's ceiling and one that far below it are taken alike: 2.35 and 2.45 mm deep
         against a notch 2.4 mm high, which both build clean. Unrounded, 2.45 counted as
         level, and with the ceiling alone rounded 2.35 would. */
      const level = Math.round(Math.abs(ceiling - c.top) * 1e6) / 1e6 < MOUNT_LEVEL;
      const stop = c.bottom !== undefined ? 'housing' : above ? 'floor' : !notch ? 'cut' : level ? 'level' : 'part';
      for (const s of c.sites) {
        const bore = reach(c, s), short = fits(bore - seam);
        const size = stop === 'part' ? 2 * s.body : short;
        if (size < cap) { cap = size; why = stop; }
        if (stop === 'part') near.push([short, fits(bore)]);
      }
    }
    return { cap, why, near };
  };
  const sizes = {}, joint = {}, gaps = {};
  let byMagnet = false;
  for (const f of ['magnetD', 'screwHoleD', 'screwHeadD']) {
    const cell = BORE[f].fits(own[f]), J = jointFor(f);
    const most = f === 'screwHoleD' ? Math.min(cell, ledge) : cell;
    let size = r10(Math.min(most, J.cap));
    joint[f] = J.cap < most && J.why;
    if (f === 'screwHoleD') byMagnet = ledge < cell && !joint[f];
    /* The sizes `near` refuses, out to the hundredths either side, since the field takes
       hundredths: each gap is [from, to], both taken. A window is about 0.02 mm wide, so
       rounded out to the tenths as the cap is, it refused up to a tenth that builds clean
       (5.51 to 5.69 at 36 mm). One that reaches the cap brings it down to where it starts. */
    const out = [];
    for (const [a, b] of J.near.sort((x, y) => x[0] - y[0])) {
      const from = Math.floor(a * 100 + 1e-9) / 100, to = (Math.floor(b * 100 + 1e-9) + 1) / 100;
      if (to <= 0) continue;
      if (out.length && from < out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], to);
      else out.push([from, to]);
    }
    gaps[f] = [];
    for (const [from, to] of out) {
      if (from >= size) break;
      if (to > size) { size = from; joint[f] = 'near'; if (f === 'screwHoleD') byMagnet = false; break; }
      gaps[f].push([from, to]);
    }
    sizes[f] = size;
  }
  return {
    magnetD: sizes.magnetD,
    screwHoleD: sizes.screwHoleD,
    screwHeadD: sizes.screwHeadD,
    // in the solid floor the pad grows to suit, so only a boss caps the depth
    depth: bosses ? r10(BOSS_H - MOUNT_SKIN) : Infinity,
    // which the socket's rim over a corner boss stops (#83)
    rim: { magnetD: bosses && cfg.magnetSide === 'top' && own.magnetD === onRim && !joint.magnetD,
           screwHoleD: bosses && own.screwHoleD === onRim && !joint.screwHoleD && !byMagnet },
    // which of the sizes the cut beside it stops, rather than the floor, cell or boss
    beside: { magnetD: own.magnetD === beside && !joint.magnetD,
              screwHoleD: own.screwHoleD === beside && !joint.screwHoleD && !byMagnet,
              screwHeadD: own.screwHeadD === beside && !joint.screwHeadD },
    // whether the magnet pocket the shank runs through stops it, before all of those
    throughMagnet: byMagnet,
    // and which a joint's cut stops, before any of those, and how (jointFor)
    joint,
    // sizes under the largest refused all the same, as [from, to] with both ends taken
    gaps,
    // what was measured of the joint's cuts, for `known`
    cuts: { pad, list: jointCuts },
  };
}

/* What a keyed joint cuts, worked out once for buildPiece and for keysMeet: which of
   keySiteOps' housings, the key's shape, its dimensions and clearance, and whether a
   site needs a wall junction — a key housed in the wall does, and so does every housing
   put in from above, so a seam's mid-cell site gets none of those.

   `kind` is from jointKind, like everyone else. src/ui.js activeJoint asks it for the
   loose part and the fit coupon, and the audit asks it too; buildPiece was the fourth
   copy of the rule and the last one, written out longhand under a comment saying the
   decision lived elsewhere.

   It was never a live defect. jointKind falls back to the connector's own name where
   that expression said 'recess', so the two disagree for dovetail, puzzle and none — and
   every reader of the kind is inside a loop over `keyed`, which pieceConnectors leaves
   empty for exactly those three (isTab, and the early return for 'none'). The one thing
   to keep true, then, is that emptiness: if `keyed` ever carries sites for a tabbed
   connector, this starts answering a question it used to duck. Byte-identical output
   across the 112-config matrix either way.

   The snap's clip is one part at one size whatever the housing, so its fit comes from
   the full key's clearance; a flat key takes its own housing's. */
function keyPlan(cfg) {
  const isHclip = cfg.connector === 'hclip';
  const wallKeys = ['bowtie', 'snap', 'puzzlekey'].includes(cfg.connector) && cfg.keyMount === 'wall';
  const dims = wallKeys ? cfg.keySlim : cfg.key;
  const kind = jointKind(cfg.connector, cfg.keyMount, cfg.keyInsert);
  return { kind, dims,
           shape: isHclip ? 'snap' : cfg.keyType,
           prm: isHclip ? hclipPrm(cfg.hclip) : dims,
           clr: kind === 'snaptop' ? cfg.key.clr : isHclip ? cfg.hclip.clr : dims.clr,
           junction: kind !== 'recess' || wallKeys || isHclip };
}
// a keyed site a quarter cell or more from any cell junction, in the piece's own frame
// and from its first whole cell, which differ by its margin
function offJunction(bo, pitch, piece) {
  const g0 = bo.edge === '+x' || bo.edge === '-x' ? piece.mF : piece.mL;
  const off = (v) => Math.abs(v / pitch - Math.round(v / pitch)) > 0.25;
  return off(bo.s) && off(bo.s - g0);
}
/* The pieces in which two key housings would meet, as [{ id, needs, across }]: `needs` is
 * how deep the piece would have to be, in mm, for the pair that comes closest to stand a
 * BLOAT apart — which for a piece one cell deep is the pitch it needs — and `across` says
 * which way: 'deep' for keys in its front and back seams, 'wide' for its left and right.
 *
 * A piece one cell deep with a seam on each side takes a key from each, at the same place
 * along the two seams wherever the cuts line up, which is always for a midpoint. Each key's
 * housing reaches half the key and its clearance into the piece — 7.15 mm for the full key —
 * so below about 14.3 mm of pitch the two housings run into each other. buildPiece hands
 * them to one subtraction as two overlapping solids, which a BSP cannot classify (ENGINE.md
 * §1, one cutter solid per subtraction), and subtracting them one after the other leaks
 * as well. A 13.5 mm plate cut into rows one cell deep leaked 47 to 117 open edges in its
 * middle row with the bowtie, the puzzle key and the snap in the floor, and 90 and 96 with
 * a key in the wall put in from above, whose cup reaches 7.17.
 *
 * Unioning the two cutters first closes the mesh of a key in the floor, and it would still
 * be wrong, which is why this refuses rather than repairs. The key is 14 mm long, so
 * below 14 mm the two keys themselves overlap and the second will not go in, and from 14
 * up to where the housings clear they would share one slot, tip to tip. The page puts
 * this in Checks, where a moved cut, a larger pitch or another joint clears it; nothing
 * here can.
 *
 * Measured off the solids keySiteOps cuts, so it is the same housing buildPiece makes,
 * with the same sites: pieceConnectors' list less any a wall junction rules out. Two keys
 * on one seam are a pitch apart along it, and a key in a side seam sits a whole cell in
 * from the corner, so only facing keys come this close: at a pitch that leaves room for
 * two housings' reach and a BLOAT, nothing can meet and there is nothing to measure. The
 * page asks on every redraw, and at 42 mm that is one housing rather than one per site. */
function keysMeet(cfg, layout) {
  if (!['bowtie', 'puzzlekey', 'snap', 'hclip'].includes(cfg.connector)) return [];
  const plan = keyPlan(cfg), H = platePad(cfg) + cfg.plateHeight;
  const APART = 0.05;   // buildPiece's BLOAT
  const box = (bo) => {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of keySiteOps(plan.kind, plan.shape, plan.prm, plan.clr, bo.edge, bo.e, bo.s, H).cut)
      for (const v of p.verts) {
        b[0] = Math.min(b[0], v[0]); b[1] = Math.min(b[1], v[1]);
        b[2] = Math.max(b[2], v[0]); b[3] = Math.max(b[3], v[1]);
      }
    return b;
  };
  // how far a housing reaches into the piece from the seam it is cut from
  if (cfg.pitch >= 2 * box({ edge: '-y', e: 0, s: 0 })[3] + APART - 1e-9) return [];
  const out = [];
  for (const piece of layout.pieces) {
    const hs = [];
    for (const bo of pieceConnectors(cfg, layout, piece).keyed) {
      if (plan.junction && offJunction(bo, cfg.pitch, piece)) continue;
      const b = box(bo);
      const reach = bo.edge === '-x' ? b[2] - bo.e : bo.edge === '+x' ? bo.e - b[0]
                  : bo.edge === '-y' ? b[3] - bo.e : bo.e - b[1];
      hs.push({ b, reach, across: bo.edge === '-y' || bo.edge === '+y' ? 'deep' : 'wide' });
    }
    let needs = 0, across = null;
    for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) {
      const a = hs[i].b, c = hs[j].b;
      const near = (lo, hi) => lo < hi + APART - 1e-9;
      if (near(a[0], c[2]) && near(c[0], a[2]) && near(a[1], c[3]) && near(c[1], a[3]) &&
          hs[i].reach + hs[j].reach + APART > needs) {
        needs = hs[i].reach + hs[j].reach + APART;
        across = hs[i].across;
      }
    }
    if (needs) out.push({ id: piece.id, needs, across });
  }
  return out;
}
/* Joints that would fit where keysMeet refuses, as [{ id, over }], `over` being the
   settings that make it: dovetail and puzzle tabs, which have no housing to meet; the
   H-clip put in from beneath or from above; a snap clip in the wall put in from above;
   and the same key housed in the wall, put in from beneath (its slim key reaches 6.6 mm)
   or from above (the cup). Each is put to keysMeet on the design as it stands, so one is
   only named where it is clear, and only from the pitch it was measured to build clean
   at, `from`.

   `over` is the whole of what has to change, insert direction included, and the H-clip
   is two joints for that reason. Picking H-clips on the page keeps the Key insertion
   already set, and it was named from beneath alone: after a key put in from above you
   got the H-clip from above, which nothing had named or built, and which leaked at a
   field of 0.74 at every pitch. The snap clip from above is housed in the wall because
   that is where the page offers it: the insert control is only there for a key in the
   wall. On a snap plate it is the cup itself, so the cup is not named there twice.

   Clear was not clean. At pitches this small the joints leaked on their own, a few open
   edges at a time and at no pitch or clearance that a rule could pick out, and naming
   every joint keysMeet cleared sent people to them: dovetail tabs at 13.6 mm with a
   field of 0.3, 3 to 12 open edges. So each was named only from the pitch it had been
   swept clean from (the dovetail 14.5 mm, the H-clip from beneath 14.3, a puzzle key in
   the wall from beneath 14.5 and a snap clip 15.3, a key in the wall from above 14.5),
   and puzzle tabs, which leaked up to 15.94, the whole range, not at all. Those leaks
   were the lottery of the joint's cut, which buildPiece now takes again (cutAgain), and
   they are gone. Every design keysMeet refuses, built with each joint it clears instead:
   pitches 13.5 to 15.94 mm by 0.01, the last that refuses anything (a snap clip in the
   floor with a field of 1); the field every 0.1 from 0 to 1 and at 0.05, 0.15, 0.25,
   0.35 and 0.74, as far as the joint in use allows, and for the joint named no higher
   than its own ceiling, since the page refuses a field over it ("Fit clearance must be
   ... or less") until it is lowered; rows one cell deep, columns one cell wide, and both
   in one drawer; with every key and housing that is refused: 22,008 plates, none open,
   with shells touching or with a fold. So every joint is named from wherever it clears,
   and `from` is there for one that ever has to be held back again. test/plate-audit.js
   builds every joint this names over that range again, on a coarser grid. */
const KEY_ALTERNATIVES = [
  ['dovetail', { connector: 'dovetail' }, 0],
  ['puzzle', { connector: 'puzzle' }, 0],
  ['hclip', { connector: 'hclip', keyInsert: 'bottom' }, 0],
  ['hclip top', { connector: 'hclip', keyInsert: 'top' }, 0],
  ['snap top', { connector: 'snap', keyType: 'snap', keyMount: 'wall', keyInsert: 'top' }, 0],
  ['wall', { keyMount: 'wall', keyInsert: 'bottom' }, { bowtie: 0, puzzlekey: 0, snap: 0 }],
  // none for a snap plate: its cup is the snap clip from above, named once as 'snap top'
  ['cup', { keyMount: 'wall', keyInsert: 'top' }, { bowtie: 0, puzzlekey: 0 }],
];
function jointsThatFit(cfg, layout) {
  const keyed = ['bowtie', 'puzzlekey', 'snap'].includes(cfg.connector);
  return KEY_ALTERNATIVES.filter(([id, over, from]) => {
    if (typeof from !== 'number') {
      if (!keyed) return false;          // a key in the wall is the key in use, moved
      from = from[cfg.connector];
      if (from === undefined) return false;
    }
    return cfg.pitch >= from && keysMeet(Object.assign({}, cfg, over), layout).length === 0;
  }).map(([id, over]) => ({ id, over }));
}

/* Region-decomposed build: no global CSG. Each piece = margin/corner regions (plain
   extrusions) + one region per cell (extrusion minus its socket cutter and holes).
   Regions are clipped from the global outline (rounded corners, connector bites)
   and bloated 0.05mm so shells overlap; slicers union overlapping shells. */
function buildPiece(cfg, layout, piece, onStatus) {
  const pitch = cfg.pitch, half = pitch/2;
  const solidBase = !cornerBosses(cfg);   // with a floor under them, bosses are a solid base
  const pad = platePad(cfg);
  const isHclip = cfg.connector === 'hclip';
  const topInsert = cfg.keyInsert === 'top';
  // the key housings, as keysMeet works them out too: see keyPlan
  const plan = keyPlan(cfg);
  const keyDims = plan.dims;
  const keyShape = plan.shape, keyPrm = plan.prm, keyKind = plan.kind, keyClr = plan.clr;
  const H = pad + cfg.plateHeight;
  const tol = cfg.tolerance === 'tight' ? +0.1 : cfg.tolerance === 'loose' ? -0.1 : 0;
  const dTop = cfg.topCutoff, dMid = 2.15 + tol, dBot = 2.85 + tol;
  const prof = {
    pitchHalf: half, rTop: cfg.socketRadius,
    zs: [pad > 0 ? pad : -1, pad, pad + 0.7, pad + 2.5, H, H + 1.5],
    ds: [dBot, dBot, dMid, dMid, dTop, dTop],
  };

  const W = piece.mL + piece.nx*pitch + piece.mR;
  const D = piece.mF + piece.ny*pitch + piece.mB;
  const gx0 = piece.mL, gy0 = piece.mF;

  // one cutter for every mounting site on the piece, built once and moved into place
  const cellFastener = ((cfg.magnets || cfg.screws) && solidBase)
    ? fastenerCutter(cfg, pad - cfg.magnetH, pad + 0.02, H + 0.5) : null;
  // a cutter turned a 28th of a turn about its axis, half a facet of its 14-sided bores
  const turn28 = (cut) => cut.map((p) => {
    const ca = Math.cos(Math.PI/14), sa = Math.sin(Math.PI/14);
    const turn = (v) => [v[0]*ca - v[1]*sa, v[0]*sa + v[1]*ca, v[2]];
    return { verts: p.verts.map(turn), plane: { n: turn(p.plane.n), w: p.plane.w } };
  });
  // the cells' cutter turned so, for a cell whose pockets come out open the first time
  // (see the fastener cut below); built the first time one does
  let turned = null;
  const turnedFastener = () => turned || (turned = turn28(cellFastener));
  // the corners of its walls where they stand on the bottom face, and on the socket floor
  // (a magnet pocket from above, a screw's shank), about its axis (fanCentre)
  const wallsAt = (z) => {
    const out = [], seen = new Set();
    for (const p of cellFastener || []) {
      const zs = p.verts.map((v) => v[2]);
      if (!(Math.min(...zs) < z && Math.max(...zs) > z)) continue;
      for (const v of p.verts) {
        const k = `${v[0].toFixed(6)} ${v[1].toFixed(6)}`;
        if (!seen.has(k)) { seen.add(k); out.push([v[0], v[1]]); }
      }
    }
    return out;
  };
  /* The same, its corners only. Where the walls of two bores were unioned (a counterbore,
     its screw's shank), the BSP split each wall along the other's planes, and wallsAt
     hands back those split points as well: two on every flat of the shank, 24 points on
     the socket floor that are no corner of anything. A 2.4 mm shank under a 4.8 mm head
     at 44.08 mm, with loose tolerance, had a spoke within FAN_CLEAR of one of them from
     every point fanCentre tries, so the socket floor's fan never moved and the cell
     shipped with six open edges. A corner is where two walls that are not in line meet;
     a split point is where one wall was cut in two. From the corners alone the fan moves
     0.2 mm and the floor closes. Only the socket floor's list, which only an open cell's
     refan reads (buildPiece), so every cell that came out closed is built as before.
     The bottom face has the same list for the same refan (footCorners, #92), and keeps
     wallsAt's for its first fan, which every cell that comes out closed is built with.
     `cutter` is another cutter's, a corner boss's (#91). */
  const cornersAt = (z, cutter = cellFastener) => {
    const ends = new Map();   // a wall end, to the directions of the walls that end there
    for (const p of cutter || []) {
      const zs = p.verts.map((v) => v[2]);
      if (!(Math.min(...zs) < z && Math.max(...zs) > z) || Math.abs(p.plane.n[2]) > 1e-9) continue;
      const d = [-p.plane.n[1], p.plane.n[0]];   // along the wall
      let lo = null, hi = null;
      for (const v of p.verts) {
        const t = v[0]*d[0] + v[1]*d[1];
        if (!lo || t < lo[0]) lo = [t, v];
        if (!hi || t > hi[0]) hi = [t, v];
      }
      for (const [, v] of [lo, hi]) {
        const k = `${v[0].toFixed(6)} ${v[1].toFixed(6)}`;
        if (!ends.has(k)) ends.set(k, { at: [v[0], v[1]], dirs: [] });
        ends.get(k).dirs.push(d);
      }
    }
    return [...ends.values()].filter(({ dirs }) =>
      dirs.some((a) => dirs.some((b) => Math.abs(a[0]*b[1] - a[1]*b[0]) > 1e-6))).map((e) => e.at);
  };
  const fastenerFoot = wallsAt(0), footCorners = cornersAt(0), fastenerTop = pad > 0.01 ? cornersAt(pad) : [];

  // ---- connectors ----
  const conn = pieceConnectors(cfg, layout, piece);
  const tabs = conn.tabs, notches = conn.notches;
  const ptabs = conn.ptabs, pnotches = conn.pnotches, keyed = conn.keyed;
  const t = cfg.tab;
  // ---- global outline: rect + rounded outer corners + notch bites ----
  const rr = cfg.cornerRadii || {};
  /* Capped where the arc would run into the corner socket rather than at half a cell,
     which is where it used to be capped and is a number with nothing behind it.
   *
     Both shapes are rounded squares about the same corner, so this is one dimension: the
     socket's corner arc comes to (dTop + rTop)·√2 − rTop of the cell corner along the
     diagonal, and the plate's comes to rc(√2 − 1). Leave WALL between them and solve for
     rc. On the stock profile that is 4.88 mm, and it is not theoretical — measured across
     radii 0 to 6 with magnets, with screws and with both, everything up to 5 is watertight
     and 6 opens 1168 edges on a screwed plate, which is the arc eating the rim it needed
     to cut through. A drawer with a corner rounder than this wants a margin, not a rounder
     plate: past the cap the corner cell has no rim left to hold a bin down. */
  const WALL = 0.2;
  const rMax = Math.max(0, ((cfg.topCutoff + cfg.socketRadius) * Math.SQRT2
                            - cfg.socketRadius - WALL) / (Math.SQRT2 - 1));
  /* A corner holding a half cell (see halfStrips) is capped by that cell's socket. Its
     short side is a quarter pitch, and roundedRectRing holds the top ring's corner to
     that side less the cutoff: below a pitch of about 17.6 mm the ring's corner shrinks,
     the socket's corner comes out towards the plate's, and the whole cell's cap let the
     arc fold through the rim (pitch 14, radius 4.5: six coplanar folds at the three
     corners with half cells). The same sum with the ring's own radius; at 42 mm it is
     the whole cell's number. */
  const rcHalf = Math.min(cfg.socketRadius, pitch / 4 - cfg.topCutoff - 0.01);
  const rMaxHalf = Math.max(0, Math.min(rMax, ((cfg.topCutoff + rcHalf) * Math.SQRT2
                                               - rcHalf - WALL) / (Math.SQRT2 - 1)));
  /* An edge cell's (edgeStrips) the same way, from its own short side: half its width,
     where a half cell's is a quarter pitch. At the back right corner the cell is both
     strips', and its short side the shorter of the two. */
  const rMaxShort = (hs) => {
    const rc = Math.min(cfg.socketRadius, hs - cfg.topCutoff - 0.01);
    return Math.max(0, Math.min(rMax, ((cfg.topCutoff + rc) * Math.SQRT2 - rc - WALL) / (Math.SQRT2 - 1)));
  };
  const eR = piece.eR || 0, eB = piece.eB || 0;
  const edgeAt = { ll: 0, lr: eR, ur: eR && eB ? Math.min(eR, eB) : eR || eB, ul: eB };
  const halfAt = { ll: false, lr: !!piece.hR, ur: !!(piece.hR || piece.hB), ul: !!piece.hB };
  const rOf = (k) => Math.max(0, Math.min(rr[k] !== undefined ? rr[k] : cfg.outerRadius,
                                          halfAt[k] ? rMaxHalf : edgeAt[k] ? rMaxShort(edgeAt[k] / 2) : rMax,
                                          half));
  const NARC = 10;
  /* A corner of the WHOLE plate, not of the piece: only the piece that owns it gets the
     arc, and the other three of its corners stay square so it still butts up against its
     neighbours.
   *
   * This asked `piece.col`, `piece.row`, `layout.cols` and `layout.rows`, none of which
   * computeLayout has ever produced — it lays pieces out as `band`/`seg` over a grid of
   * `nx` by `ny` cells. Four `undefined === 0` comparisons meant every flag was false and
   * cfg.outerRadius and cfg.cornerRadii, both of which the page offers as controls, did
   * nothing whatever to a downloaded plate. buildTestTile was the only caller that ever
   * set col and row, so the tile was the only thing in the project with rounded corners.
   *
   * Asking the cell extents rather than the band and seg indices is deliberate: with a
   * staggered split the bands do not share their column cuts, so seg 0 of band 2 is at
   * the left edge but the LAST seg of that band need not be at the right one. Where a
   * piece sits in the cell grid always answers this; where it sits in the list does not. */
  const atL = piece.cellX0 === 0, atR = piece.cellX0 + piece.nx === layout.nx;
  const atF = piece.cellY0 === 0, atB = piece.cellY0 + piece.ny === layout.ny;
  const round = { ll: atL && atF, lr: atR && atF, ur: atR && atB, ul: atL && atB };
  // each corner rounded, its point, its arc's centre and radius: for the corner bosses (#86)
  const arcs = [];
  function corner(cx, cy, a0, doRound, key) {
    const rc = rOf(key);
    if (!doRound || rc <= 0.01) return [[cx, cy]];
    const ccx = cx + (cx < 1 ? rc : -rc), ccy = cy + (cy < 1 ? rc : -rc);
    arcs.push({ cx, cy, ox: ccx, oy: ccy, r: rc });
    const out = [];
    for (let k = 0; k <= NARC; k++) {
      const a = (a0 + 90*k/NARC) * Math.PI/180;
      out.push([ccx + rc*Math.cos(a), ccy + rc*Math.sin(a)]);
    }
    return out;
  }
  const nWr = t.wr + 2*t.clr, nWt = t.wt + 2*t.clr, nDp = t.dp + t.clr;
  const outline = [];
  outline.push(...corner(0, 0, 180, round.ll, 'll'));
  outline.push(...corner(W, 0, 270, round.lr, 'lr'));
  outline.push(...corner(W, D, 0, round.ur, 'ur'));
  outline.push(...corner(0, D, 90, round.ul, 'ul'));
  if (onStatus) onStatus('outline');

  // ---- region grid: x cuts and y cuts ----
  /* A strip of half cells (piece.hR, piece.hB; see halfStrips) is one more cut, half a
     pitch past the last whole cell, and the region it closes off is a cell rather than
     margin. The margin after it is what mR or mB holds beyond the strip, and gets a
     region of its own only when there is room for one, as a plate's margin does (below). */
  const hxR = piece.hR || eR ? 1 : 0, hyB = piece.hB || eB ? 1 : 0;
  /* The strip's width: half a pitch for half cells, an edge cell's own (edgeStrips) for
     those, which are built exactly as a half cell is at their own width. */
  const sR = piece.hR ? half : eR, sB = piece.hB ? half : eB;
  const BLOAT = 0.05;
  /* Where a margin's region meets the cells beside it. Both are built BLOAT past the cut
   * so the two shells overlap, and that is only an overlap while the band it makes holds
   * no vertex of the outline: a vertex inside it is inside both regions, both shells put
   * an edge of the plate's side wall up through it, and that edge is used four times — two
   * closed shells touching where they were meant to overlap.
   *
   * The cut was made wherever the margin ended, and only a margin under 0.01 mm joined
   * its cells. Under a BLOAT that puts the plate's own corner in the band, and with it the
   * side wall either side of it, 68 edges on one cell; and beside a rounded corner the
   * arc's vertices are spread over the first millimetre of each edge, so a 0.15, 0.4 or
   * 0.75 mm margin beside a 4 mm corner put one of them there, an edge a side. So the cut
   * moves out towards the plate's edge until it is two BLOATs clear of every vertex, the
   * plate edge counted as one — the margin's region takes less and the cell's rim that
   * much more, which is plastic either way — and a margin with no such room left joins
   * its cells and has no region at all. Two BLOATs rather than one so that where a cut
   * crosses the arc, each region's clip lands a BLOAT clear of the arc's vertices too
   * rather than a hair from one. It is also what a margin past a strip of half cells was
   * already held to, and that margin is cut the same way now. Cuts between cells never
   * come near the outline's vertices: the arc is never wider than half a cell.
   *
   * Two BLOATs clear is not two BLOATs moved. Beside a square corner the only vertex is
   * the corner itself, on the plate's edge, so no cut moves and a margin up to 0.1 mm
   * joins. Beside a rounded one the cut steps past each arc vertex within two BLOATs, the
   * next can be within two BLOATs of where it lands, and it goes on until there is a gap
   * (and past the crossings below). Where the margin is the same all round, beside every
   * corner from 0 to 6 mm by 0.01, a cut that stays moves 0.19 mm at most. With the four
   * margins anything from 0 to 3 mm, it moves further: 0.98 mm with 0.85, 1.81, 0.57 and
   * 0.77 by a 3.16 mm corner, and up to 1.07 over three million drawn at random. Under a
   * 1.22 mm corner the arc's vertices are that close all the way along, so the cut runs
   * off the plate and every margin up to about the radius plus 0.09 joins its cells,
   * 1.3 mm by a 1.21 mm corner; beside larger corners up to 1.13 mm joined, and 1.02 mm
   * by a corner of 4 mm or more. The plate is the same plate whichever region builds it
   * (and see wasL below for a skeleton cell).
   *
   * A vertex less than a hundredth inside two BLOATs is left where it is rather than
   * stepped past. Clearing it would move the cut a hair, and a skeleton cell beside a
   * moved cut keeps the strip it gained solid out to where the margin was cut before
   * (wasL below): that strip's side and the margin region's would be a hair apart, two
   * shells' faces closer than the mesh's own tolerance tells apart — 0.0005 mm on a
   * skeleton plate with 0.42 mm margins by a 6 mm corner, four edges each used four
   * times. So a cut that moves, moves at least a hundredth, and the vertex it leaves is
   * still four hundredths outside the band. The plate's edge is held to the full two. */
  const CLEAR = 2 * BLOAT, HAIR = 0.01;
  const clearCut = (c, edge, vs) => {
    const toward = edge < c ? -1 : 1;
    for (;;) {
      if (Math.abs(edge - c) <= CLEAR + 1e-9) return null;
      const hit = vs.filter((v) => Math.abs(v - c) < CLEAR - HAIR);
      if (!hit.length) return c;
      c = toward < 0 ? Math.min(...hit) - CLEAR - 1e-6 : Math.max(...hit) + CLEAR + 1e-6;
      if (toward < 0 ? c <= edge : c >= edge) return null;
    }
  };
  // the last cell's far side, a strip of half cells' when there is one
  const lastX = gx0 + piece.nx*pitch + (hxR ? sR : 0);
  const lastY = gy0 + piece.ny*pitch + (hyB ? sB : 0);
  const outX = outline.map((p) => p[0]), outY = outline.map((p) => p[1]);
  let cutL = clearCut(piece.mL, 0, outX), cutF = clearCut(piece.mF, 0, outY);
  let cutR = clearCut(lastX, W, outX), cutB = clearCut(lastY, D, outY);
  /* A region's corners are points of the outline too. Where the arc crosses a clip line of
     the other axis — a BLOAT either side of a cut — every region along that line has the
     same crossing point, so it is held clear of the band like a vertex. The two axes
     depend on each other, so this goes round until neither moves; a cut only ever moves
     out, so it settles. 0.75 mm margins by a 4.88 mm corner put a crossing in both. */
  const crossings = (k, at) => {
    const out = [];
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i], b = outline[(i + 1) % outline.length];
      if ((a[k] - at) * (b[k] - at) < 0)
        out.push(a[1-k] + (at - a[k]) / (b[k] - a[k]) * (b[1-k] - a[1-k]));
    }
    return out;
  };
  const clipLines = (...cs) => cs.filter((c) => c !== null).flatMap((c) => [c - BLOAT, c + BLOAT]);
  for (let pass = 0; pass < 20; pass++) {
    const xv = outX.concat(...clipLines(cutF, cutB).map((y) => crossings(1, y)));
    const yv = outY.concat(...clipLines(cutL, cutR).map((x) => crossings(0, x)));
    const next = [cutL === null ? null : clearCut(cutL, 0, xv), cutF === null ? null : clearCut(cutF, 0, yv),
                  cutR === null ? null : clearCut(cutR, W, xv), cutB === null ? null : clearCut(cutB, D, yv)];
    if (next[0] === cutL && next[1] === cutF && next[2] === cutR && next[3] === cutB) break;
    [cutL, cutF, cutR, cutB] = next;
  }
  const xs = [0]; if (cutL !== null) xs.push(cutL);
  for (let i = 1; i <= piece.nx; i++) xs.push(gx0 + i*pitch);
  if (hxR) xs.push(gx0 + piece.nx*pitch + sR);
  if (cutR !== null) { xs[xs.length-1] = cutR; xs.push(W); } else xs[xs.length-1] = W;
  const ys = [0]; if (cutF !== null) ys.push(cutF);
  for (let j = 1; j <= piece.ny; j++) ys.push(gy0 + j*pitch);
  if (hyB) ys.push(gy0 + piece.ny*pitch + sB);
  if (cutB !== null) { ys[ys.length-1] = cutB; ys.push(D); } else ys[ys.length-1] = D;
  const cellXi = cutL !== null ? 1 : 0;           // index offset of first cell column
  const cellYi = cutF !== null ? 1 : 0;
  /* Where each margin was cut before its cut could move, or null where it joined its
     cells then too: under 0.01 mm, or 0.1 past a strip of half cells. A skeleton cell is
     hollow below z 2.5 out to the edge of its region, so the region growing over a margin
     would hollow the margin with it, and the plate's footprint on the bed changed — a
     1 mm margin by a 1 mm corner lost its whole solid border. So a cell beside a moved cut
     is still judged whole or not on the region it had, and hollowed only that far:
     skeletonCellRegion builds the rest of it solid to the bed, as the margin was. */
  const wasL = piece.mL > 0.01 ? piece.mL : null, wasF = piece.mF > 0.01 ? piece.mF : null;
  const wasR = (hxR ? piece.mR - sR > 0.1 : piece.mR > 0.01) ? lastX : null;
  const wasB = (hyB ? piece.mB - sB > 0.1 : piece.mB > 0.01) ? lastY : null;

  /* Shells, kept apart rather than poured into one soup, because the top-insert pass
     below has to subtract from each one on its own — a subtraction is only defined
     against a single closed solid, and this piece is a dozen of them deliberately
     overlapping. They are concatenated at the end and nothing downstream can tell. */
  const shells = [];
  /* A joint's cut taken again when it comes out open, or with a face the weld turned over.
   *
   * The same lottery as the mounting pockets' (the fastener cut below), and at small
   * pitches it comes up for the joints. A cutter's side or floor, carried across the
   * cell as a plane by the BSP, crosses one of the socket's faces a couple of thousandths
   * from where another plane crosses it, and healCsgSeams welds the two and loses the
   * sliver between them (three open edges), or keeps it turned over (a fold). The
   * socket's straight walls run only 2.5 mm either side of a cell's middle at 13.5 mm
   * and its corner arcs and cones take the rest, so every housing's cut crosses them
   * there, at a few points that move with the pitch: from 13.5 to 16 mm every 0.01, 45
   * of 14,194 plates the page takes had 3 to 8 open edges somewhere (the floor key at
   * 14.9 mm on 1-cell pieces, puzzle tabs at 14.95 in rows, a key in the wall at 13.8,
   * the cup at 14 and 15.86 to 15.92, the snap clip at 14.84), and 115 had a fold, with
   * nothing on the page to say so. It is not the pitch: 0.01 either side builds clean,
   * and the H-clip put in from above does the same at 42 mm, between fields of 0.74 and
   * 0.745, and at every pitch from 13.5 to 16 at 0.74.
   *
   * So the cut is taken again as the pockets' is, as other trees over the same solids:
   * the cutters in the other order, the solid's faces in the other order, the faces
   * started a third and two thirds of the way round (which puts another of its planes at
   * the root), the cutters moved 1.7 microns (NUDGE), the jitter the notch cutters already
   * carry, two ways, and last each cutter on its own, one after another, since two in
   * one cut split each other's faces and lose a sliver the same way. The first result
   * that is closed and has nothing turned over is kept; a cut that comes out right first
   * time, which is nearly every one, is built exactly as before. A try that throws is
   * passed over. */
  // the cutters in a cut, each solid on its own (polygons that share a corner go together)
  const apart = (cut) => {
    const up = cut.map((_, i) => i), at = new Map();
    const top = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    cut.forEach((p, i) => {
      for (const v of p.verts) {
        const k = v[0] + ',' + v[1] + ',' + v[2];
        if (at.has(k)) up[top(i)] = top(at.get(k)); else at.set(k, i);
      }
    });
    const groups = new Map();
    cut.forEach((p, i) => {
      const r = top(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(p);
    });
    return [...groups.values()];
  };
  const oneByOne = (solid, cut, back) => {
    const parts = apart(cut);
    if (parts.length < 2) return null;
    if (back) parts.reverse();
    let r = solid;
    for (const p of parts) {
      r = cutAgain(r, p, csgSubtract(r, p));   // one cutter: cutAgain does not come back here
      if (r.open || r.turned) return null;
    }
    return r;
  };
  const cutAgain = (solid, cut, first) => {
    if (!first.open && !first.turned) return first;
    const from = (k) => solid.slice(k).concat(solid.slice(0, k));
    const tries = [() => csgSubtract(solid, cut.slice().reverse()),
                   () => csgSubtract(solid.slice().reverse(), cut),
                   () => csgSubtract(from(solid.length / 3 | 0), cut),
                   () => csgSubtract(from(2 * solid.length / 3 | 0), cut),
                   () => csgSubtract(solid, movePolys(cut, NUDGE, NUDGE)),
                   () => csgSubtract(solid, movePolys(cut, -NUDGE, NUDGE)),
                   () => oneByOne(solid, cut)];
    for (const t of tries) {
      let again;
      try { again = t(); } catch (e) { continue; }
      if (again && !again.open && !again.turned) return again;
    }
    return first;
  };
  /* A shell's last cut that still has a face turned over after cutAgain, and would keep a
     fold in the finished piece (laid out as unfoldFinished lays it, counted as
     test/orientation.js counts it), taken once more as cutAgain takes it, on the solid
     with the faces its own repair fanned from their average put back whole (unfanned,
     beside healCsgSeams). Kept if that comes out closed with nothing turned over and no
     fold, and if the file would be no worse for it: no more folds once its corners are
     float32, as stlBinary writes them, and no more triangles with no area, than `r` has
     (foldsIn, flatIn). Otherwise `r` stands. The mesh alone passed a retried cut that
     left faces with a straight run whole, which read back from the file with up to 132
     folds (see unfanned). The fan is what folds in the two #95 designs this is for:
     a strip a couple of microns wide, crossed near its average by a horizontal plane of
     the last cut, which none of cutAgain's tries moves. It is a different tree as well, so
     it also redraws the lottery a cup put in from above draws in the socket's cone, where
     the cell's own planes meet on the cup's wall (#89 at 39.5 and 42.5 mm, a puzzle key at
     loose tolerance). Only on a last cut, the boss's joint, the rim's box and the housing
     put in from above, since a fold in a shell that is cut again need not last; and only
     where the fold would last, since a turned face that unfoldFinished lays out leaves the
     finished piece as it was, and so its bytes. */
  const refold = (solid, cut, r) => {
    if (!r.turned) return r;
    const was = unfoldFinished(clampZ(r, 0));
    if (!foldsIn(was)) return r;
    const whole = unfanned(solid);
    if (whole === solid) return r;
    let again;
    try { again = cutAgain(whole, cut, csgSubtract(whole, cut)); } catch (e) { return r; }
    if (again.open || again.turned) return r;
    const now = unfoldFinished(clampZ(again, 0));
    return foldsIn(now) || foldsIn(now, true) > foldsIn(was, true) || flatIn(now) > flatIn(was) ? r : again;
  };
  /* Two cells' regions overlap by a BLOAT, and a joint's cutter on the line between them (a
   * key on a cell junction, say) is cut out of both. A batch's BSP splits each cutter's
   * faces along the other cutters' planes, the same way in both cells, so where a split
   * lands inside the band the two regions share, both shells carry the same edge and it is
   * used four times: shells touching, bad edges to checkManifold and to a slicer. A key
   * from each seam of a piece one cell deep does it, its pole's face split where the other
   * key's planes cross it; so do two keys a pitch apart whose planes meet over the junction
   * between them. It is where a split lands, so it comes and goes with the pitch: from 13.5
   * to 16 mm every 0.01, 229 of 14,194 plates the page takes had such an edge.
   *
   * So a jointed cell whose shell shares an edge with a jointed cell built before it has
   * its joint cut again: each cutter on its own, one after the other, which leaves no
   * cutter split by another; then the cutters in the other order; the cell's faces in the
   * other order; and the cutters one at a time from the last. The first that is closed,
   * has nothing turned over and shares no edge is kept; otherwise the first cut stands.
   * The same goes for the top-insert pass below. Edges are compared as checkManifold
   * counts them, the triangles polysToTriangles makes with corners to a thousandth, and
   * only inside the band, so a cell with nothing there costs a pass over its polygons.
   *
   * A corner is one number, its thousandths packed: x and y from the band's corner, z
   * offset by 2^21 (2 m either way, past any plate). Text for each corner cost a jointed
   * 42 mm plate a millisecond or more. A band too big for x and y to pack exactly in what
   * a double holds, over about 46 mm square, which no band between two cells comes near,
   * keys its corners as text instead; either way two corners are the same key exactly
   * when their thousandths are. `each` is handed every edge in the band, lower key first,
   * and stops the pass by returning true. `edges`, when there are some, are the shell's
   * edges to look through instead of all of them (sideEdges, below). */
  const jointCells = [];
  const bandEdges = (polys, b, each, edges) => {
    const X0 = Math.round(b[0] * 1000), Y0 = Math.round(b[1] * 1000), NY = Math.round(b[3] * 1000) - Y0 + 1;
    const k = (Math.round(b[2] * 1000) - X0 + 1) * NY < 2 ** 31
      ? (v) => ((Math.round(v[0] * 1000) - X0) * NY + Math.round(v[1] * 1000) - Y0) * 2 ** 22 +
               Math.round(v[2] * 1000) + 2 ** 21
      : (v) => Math.round(v[0] * 1000) + ',' + Math.round(v[1] * 1000) + ',' + Math.round(v[2] * 1000);
    const inBand = (v) => v[0] >= b[0] && v[0] <= b[2] && v[1] >= b[1] && v[1] <= b[3];
    if (edges) {
      for (let i = 0; i < edges.length; i += 2) {
        const a = edges[i], c = edges[i + 1];
        if (!inBand(a) || !inBand(c)) continue;
        const ka = k(a), kc = k(c);
        if (ka < kc ? each(ka, kc) : each(kc, ka)) return;
      }
      return;
    }
    for (const p of polys) {
      const vs = p.verts;
      for (let i = 2; i < vs.length; i++) {
        const t = [vs[0], vs[i - 1], vs[i]];
        for (let e = 0; e < 3; e++) {
          const a = t[e], c = t[(e + 1) % 3];
          if (!inBand(a) || !inBand(c)) continue;
          const ka = k(a), kc = k(c);
          if (ka < kc ? each(ka, kc) : each(kc, ka)) return;
        }
      }
    }
  };
  // does this shell share an edge with built shell c, inside the band where the two overlap?
  const touchesBuilt = (polys, own, c) => {
    const b = [Math.max(own[0], c.box[0]) - 1e-3, Math.max(own[1], c.box[1]) - 1e-3,
               Math.min(own[2], c.box[2]) + 1e-3, Math.min(own[3], c.box[3]) + 1e-3];
    const theirs = new Map();   // lower corner -> the higher corners it has an edge to
    const them = c.polys || shells[c.i];
    bandEdges(them, b, (lo, hi) => {
      const l = theirs.get(lo);
      if (l) l.push(hi); else theirs.set(lo, [hi]);
    });
    if (!theirs.size) return false;
    let shared = false;
    bandEdges(polys, b, (lo, hi) => {
      const l = theirs.get(lo);
      return (shared = !!l && l.includes(hi));
    });
    return shared;
  };
  const TOUCH_TRIES = [(solid, cut) => oneByOne(solid, cut),
                       (solid, cut) => csgSubtract(solid, cut.slice().reverse()),
                       (solid, cut) => csgSubtract(solid.slice().reverse(), cut),
                       (solid, cut) => oneByOne(solid, cut, true)];
  // a cut that ends more open, or with more turned over, than the one it would replace
  const worse = (a, b) => (a.open || 0) > (b.open || 0) || (a.turned || 0) > (b.turned || 0);
  // whether a shell has an open edge lying flat at height z: one used an odd number of times,
  // its ends both at z, to checkManifold's thousandths
  const openAt = (polys, z) => {
    const Z = Math.round(z * 1000), use = new Map();
    const k = (v) => Math.round(v[0] * 1000) + ',' + Math.round(v[1] * 1000);
    for (const p of polys) {
      const vs = p.verts;
      for (let i = 0; i < vs.length; i++) {
        const a = vs[i], b = vs[(i + 1) % vs.length];
        if (Math.round(a[2] * 1000) !== Z || Math.round(b[2] * 1000) !== Z) continue;
        const ka = k(a), kb = k(b);
        if (ka === kb) continue;
        const e = ka < kb ? ka + ' ' + kb : kb + ' ' + ka;
        use.set(e, (use.get(e) || 0) + 1);
      }
    }
    for (const n of use.values()) if (n % 2) return true;
    return false;
  };
  /* The same touch, from the mounting pockets. A pocket's walls, carried across the cell as
   * planes by the BSP, split the region's sides where they cross them, and those sides
   * stand on the same planes as the neighbours' sides, a BLOAT either way of the line
   * between the cells. Where a split lands on a corner of a neighbour's region, to a
   * thousandth, the two shells share that corner's edge: used four times, all the way up.
   * A 21.7 mm magnet from beneath at a 55 mm pitch did it: a flat of the pocket in the
   * cell at the back left, on the magnet's radius, crosses that cell's front side 0.03
   * microns from the corner of the cell at the back right. A 22.2 mm screw shank at 56.5
   * mm (22.2 across its corners, as shanks were cut then) did it twice over, from the cell
   * at the back right as well, on main too. Each shell is closed on its own, so the
   * pockets' own retries never see it, and it comes and goes with the size and the pitch.
   *
   * So with mounting pockets on the piece, every shell the cells and margins make is
   * checked against those built before it beside it, as jointed cells are above. One that
   * shares an edge has its pockets cut again with the cutters moved 1.7 microns along one
   * diagonal or the other, turned a 28th of a turn, or turned and moved (pocketTries, in
   * the cell), which takes every pocket plane off the corner, and the try that leaves the
   * fewest edges shared with all the shells beside it is kept. A corner of its own on
   * another's split does not move that way, so each shell it still shares an edge with
   * then has its pockets cut again instead, as they were first cut or any of those ways,
   * and the cut sharing the fewest with everything beside that shell, this one included,
   * is kept. Edges are counted, not shells: a 10.1 mm magnet from above at 47.91 mm kept
   * a turned cut in its second cell because it touched one shell where the first cut
   * touched two, and the fourth cell then shared an edge with it that nothing cleared,
   * since every nudged cut of the second cell touched the first cell again and was
   * refused for it. Three edges used four times, where main had none. Either way a try
   * that ends more open or with more turned over is passed over, and a shell that touches
   * nothing, which is nearly every one, is built as before.
   *
   * And once every cell is built, the shells settle cut again are checked as a whole, with
   * those beside them: if they have more bad edges (checkManifold) than they had before,
   * or more open or turned over (healCsgSeams), every one goes back to its first cut. So
   * settle never leaves those shells worse than it found them, whatever order the cells
   * come in. What is made after the check is not judged by it: the dovetail and puzzle
   * tabs, and what the top-insert pass cuts again (see the check below).
   * `alt` and `pocket` are the cuts a cell was last taken with, so a cell cut again for
   * one reason keeps what it was cut again for the other. */
  const POCKET_TRIES = 7;
  const mountCells = [];
  const builtBeside = (box) => mountCells.filter((c) => c.box[0] < box[2] && box[0] < c.box[2] &&
                                                        c.box[1] < box[3] && box[1] < c.box[3]);
  /* Every shell is checked against up to four beside it, and each of those against the
     next ones built: a pass over all of a shell's edges each time took 4 to 6 percent of
     a 42 mm plate's build with magnets. A band two shells share lies inside both, along
     one side, no deeper than the two BLOATs the regions overlap by. So each shell's edges
     by its sides, both ends that close to one of them, are picked out once and kept with
     the shell, and bandEdges takes the band's from those: 1 to 3 percent. */
  const bySides = new WeakMap();
  const sideEdges = (polys, box) => {
    let out = bySides.get(polys);
    if (out) return out;
    const w = 2 * BLOAT + 2e-3;
    const by = (v) => v[0] <= box[0] + w || v[0] >= box[2] - w || v[1] <= box[1] + w || v[1] >= box[3] - w;
    out = [];
    for (const p of polys) {
      const vs = p.verts;
      for (let i = 2; i < vs.length; i++) {
        const t = [vs[0], vs[i - 1], vs[i]];
        for (let e = 0; e < 3; e++) if (by(t[e]) && by(t[(e + 1) % 3])) out.push(t[e], t[(e + 1) % 3]);
      }
    }
    bySides.set(polys, out);
    return out;
  };
  // how many edges this shell shares with built shell c, in the band where the two overlap
  const sharedWith = (polys, own, c) => {
    const b = [Math.max(own[0], c.box[0]) - 1e-3, Math.max(own[1], c.box[1]) - 1e-3,
               Math.min(own[2], c.box[2]) + 1e-3, Math.min(own[3], c.box[3]) + 1e-3];
    const theirs = new Map();   // lower corner -> the higher corners it has an edge to
    const them = c.polys || shells[c.i];
    bandEdges(them, b, (lo, hi) => {
      const l = theirs.get(lo);
      if (l) l.push(hi); else theirs.set(lo, [hi]);
    }, sideEdges(them, c.box));
    if (!theirs.size) return 0;
    const both = new Set();
    bandEdges(polys, b, (lo, hi) => {
      const l = theirs.get(lo);
      if (l && l.includes(hi)) both.add(lo + ' ' + hi);
    }, sideEdges(polys, own));
    return both.size;
  };
  const sharedAll = (polys, own, near) => near.reduce((n, c) => n + sharedWith(polys, own, c), 0);
  const before = new Map();   // shell index -> that shell as it was before settle first cut it again
  const settle = (cell, polys) => {
    const beside = builtBeside(cell.box);
    const first = polys;
    // the edges shared with each shell beside it, and in all
    const shares = (p) => beside.map((c) => sharedWith(p, cell.box, c));
    let each = shares(polys), now = each.reduce((n, x) => n + x, 0);
    for (let k = 0; now && cell.recut && k < POCKET_TRIES; k++) {
      let again;
      try { again = cell.recut(cell.alt, k); } catch (e) { continue; }
      if (!again || worse(again, polys)) continue;
      const e = shares(again), n = e.reduce((s, x) => s + x, 0);
      if (n < now) { polys = again; cell.pocket = k; now = n; each = e; }
    }
    if (polys !== first) before.set(cell.i, first);
    const mine = { box: cell.box, polys };
    for (const [j, c] of beside.entries()) {
      if (!c.recut || !each[j]) continue;   // a margin or half cell has no pockets
      const near = builtBeside(c.box).filter((d) => d !== c).concat([mine]);
      let best = shells[c.i], most = sharedAll(best, c.box, near), pick = c.pocket;
      for (let k = -1; most && k < POCKET_TRIES; k++) {
        const pocket = k < 0 ? undefined : k;   // undefined: the pockets as first cut
        if (pocket === c.pocket) continue;
        let again;
        try { again = c.recut(c.alt, pocket); } catch (e) { continue; }
        if (!again || worse(again, shells[c.i])) continue;
        const n = sharedAll(again, c.box, near);
        if (n < most) { best = again; most = n; pick = pocket; }
      }
      if (best !== shells[c.i]) {
        if (!before.has(c.i)) before.set(c.i, shells[c.i]);
        shells[c.i] = best; c.pocket = pick;
      }
    }
    mountCells.push(cell);
    return polys;
  };
  let done = 0;
  const rims = new Map();   // a whole cell's shell, by its column and row, for the corner bosses' pockets
  for (let ix = 0; ix < xs.length-1; ix++) {
    for (let iy = 0; iy < ys.length-1; iy++) {
      let x0 = Math.max(0, xs[ix] - BLOAT), x1 = Math.min(W, xs[ix+1] + BLOAT);
      let y0 = Math.max(0, ys[iy] - BLOAT), y1 = Math.min(D, ys[iy+1] + BLOAT);
      /* A puzzle notch's lobe points straight in from a cell junction, so its far pole is
         a vertex on the line between two cells, inside the band where their regions
         overlap. Both regions cut the notch, so both carried the pole and the edge up
         through it: one edge used four times per notch, or two edges twice each wherever
         the two cuts happened to split it at different heights, which is the same defect
         reading clean. Any change to either region's outline could turn one into the
         other. So the region past the pole starts half a BLOAT beyond it rather than a
         BLOAT short, and the pole is in one region only. The overlap is still there, from
         the region's new edge to its neighbour's, and the notch is the same notch. */
      for (const pn of pnotches) {
        const reach = cfg.puzzle.neckL + cfg.puzzle.lobeR * 1.6 + 1;
        if (pn.edge === '-y' || pn.edge === '+y') {
          if (ix > 0 && Math.abs(pn.s - xs[ix]) < 1e-6 &&
              (pn.edge === '-y' ? y0 < reach : y1 > D - reach)) x0 = xs[ix] + BLOAT/2;
        } else if (iy > 0 && Math.abs(pn.s - ys[iy]) < 1e-6 &&
                   (pn.edge === '-x' ? x0 < reach : x1 > W - reach)) y0 = ys[iy] + BLOAT/2;
      }
      const clipped = clipToRect(outline, x0, y0, x1, y1);
      if (!clipped) continue;
      const ci = ix - cellXi, cj = iy - cellYi;
      const isCell = ci >= 0 && ci < piece.nx + hxR && cj >= 0 && cj < piece.ny + hyB;
      if (!isCell) {                                 // margin / corner: plain extrusion
        const slab = extrudePoly(clipped, 0, H);
        shells.push(cellFastener ? settle({ box: [x0, y0, x1, y1], i: shells.length }, slab) : slab);
        continue;
      }
      // in the half column, the half row, or both (the quarter cell at the back right);
      // or the same in a strip of edge cells, sR and sB wide
      const halfX = ci === piece.nx, halfY = cj === piece.ny;
      const cx = gx0 + ci*pitch + (halfX ? sR/2 : half);
      const cy = gy0 + cj*pitch + (halfY ? sB/2 : half);
      /* Skeleton only where there is nothing that needs the material back.
       *
       * The shell removes the bulk below z 2.5 — which is exactly the wall band every
       * connector cuts into. Dovetail notches (depth 2.1, ceiling 2.4), wall-housed
       * keys and H-clip pockets all live there, so a skeletonised cell carrying one
       * would have nothing to cut into. Connectors only ever sit on a piece boundary,
       * so boundary cells stay solid whenever a joint is in use.
       *
       * Magnets and screws are excluded outright: their holes and bosses need the
       * material a skeleton removes, and a floor pad means they are housed in a floor
       * that skeleton mode does not build.
       */
      // cells are built bloated by BLOAT per side, so a whole one measures (pitch+0.1)^2;
      // anything the piece boundary has cut into measures less than pitch^2 — and so does
      // a half cell, which stays solid: skeletonCellRegion's rings are square
      const movedL = ci === 0 && wasL !== null && cutL !== wasL;
      const movedF = cj === 0 && wasF !== null && cutF !== wasF;
      const movedR = ci === piece.nx + hxR - 1 && wasR !== null && cutR !== wasR;
      const movedB = cj === piece.ny + hyB - 1 && wasB !== null && cutB !== wasB;
      const moved = movedL || movedF || movedR || movedB;
      const asWas = !moved ? clipped : clipToRect(outline,
        movedL ? Math.max(0, wasL - BLOAT) : x0, movedF ? Math.max(0, wasF - BLOAT) : y0,
        movedR ? Math.min(W, wasR + BLOAT) : x1, movedB ? Math.min(D, wasB + BLOAT) : y1);
      const fullCell = !!asWas && Math.abs(polyArea2D(asWas)) >= pitch * pitch - 0.5;
      const onEdge = ci === 0 || cj === 0 || ci === piece.nx - 1 || cj === piece.ny - 1;
      const jointed = cfg.connector && cfg.connector !== 'none';
      const skel = cfg.plateStyle === 'skeleton' && pad <= 0.01 && fullCell
                   && !cfg.magnets && !cfg.screws && !(jointed && onEdge);
      // hollow only where the margin's solid ended: a BLOAT past where it was cut
      const open = moved ? [movedL ? wasL + BLOAT : -Infinity, movedF ? wasF + BLOAT : -Infinity,
                            movedR ? wasR - BLOAT : Infinity, movedB ? wasB - BLOAT : Infinity]
                         : undefined;
      /* Small convex cutters local to this cell, batched by feature and subtracted one
       * batch at a time.
       *
       * All of them used to go into a single soup and a single subtraction. That is only
       * sound while no two shells in the soup overlap, and the mounting cutters always
       * overlap — see fastenerCutter, which is why they arrive here already unioned into
       * one solid per site. Everything else is safe to batch because instances of one
       * feature sit at distinct sites: notches are a pitch apart, mounting sites 26 mm.
       *
       * A subtraction per shell would be correct too, but it is both slower and worse:
       * each pass re-splits everything the previous pass cut, and neighbouring cylinders
       * share facet normals, so a later cutter's plane runs tangentially along an earlier
       * cutter's wall and shaves slivers off it. */
      const cuts = { notch: [], key: [], puzzle: [], fastener: [] };
      for (const nb of notches) {
        const near = (nb.edge === '+x' || nb.edge === '-x')
          ? (nb.s > y0 - nWt && nb.s < y1 + nWt &&
             (nb.edge === '+x' ? Math.abs(x1 - W) : Math.abs(x0)) < nDp + 0.2)
          : (nb.s > x0 - nWt && nb.s < x1 + nWt &&
             (nb.edge === '+y' ? Math.abs(y1 - D) : Math.abs(y0)) < nDp + 0.2);
        if (near) cuts.notch.push(...tabNotch(cfg, nb, pad));
      }
      for (const bo of keyed) {
        if (plan.junction && offJunction(bo, pitch, piece))
          continue;   // wall mode: keys need a wall junction, skip mid-cell seams
        const halfW = isHclip ? cfg.hclip.flangeW : keyDims.wEnd;
        const reach = isHclip ? hclipPrm(cfg.hclip).len/2 + 1 : keyDims.len/2 + 1;
        const near = (bo.edge === '+x' || bo.edge === '-x')
          ? (bo.s > y0 - halfW && bo.s < y1 + halfW &&
             (bo.edge === '+x' ? Math.abs(x1 - W) : Math.abs(x0)) < reach)
          : (bo.s > x0 - halfW && bo.s < x1 + halfW &&
             (bo.edge === '+y' ? Math.abs(y1 - D) : Math.abs(y0)) < reach);
        if (!near) continue;
        /* Anything not inserted from underneath is a post-pass (clip + cup). The test
           used to be `(isHclip || wallKeys) && topInsert`, which is not the same
           question the post-pass below asks — so a top-inserted snap housed in the
           FLOOR fell through here and had a bottom recess cut for it as well as the
           clip pocket built over it, for a key that configuration never ships. One
           predicate now, computed once, above. */
        if (keyKind !== 'recess') continue;
        cuts.key.push(...keySiteOps(keyKind, keyShape, keyPrm, keyClr,
                                    bo.edge, bo.e, bo.s, H).cut);
      }
      for (const pn of pnotches) {
        const reach = cfg.puzzle.neckL + cfg.puzzle.lobeR * 1.6 + 1;
        const near = (pn.edge === '+x' || pn.edge === '-x')
          ? (pn.s > y0 - cfg.puzzle.lobeR*2 && pn.s < y1 + cfg.puzzle.lobeR*2 &&
             (pn.edge === '+x' ? Math.abs(x1 - W) : Math.abs(x0)) < reach)
          : (pn.s > x0 - cfg.puzzle.lobeR*2 && pn.s < x1 + cfg.puzzle.lobeR*2 &&
             (pn.edge === '+y' ? Math.abs(y1 - D) : Math.abs(y0)) < reach);
        if (near) cuts.puzzle.push(...tabNotch(cfg, pn, pad));
      }
      /* None in a half cell. A half-size bin's quarter feet carry no holes (feetHolesOff
         in bins/bin.js), and where a half socket's would go is not settled: a whole
         cell's four sites are holeOffset (13 mm) from its centre each way, past the
         middle of a 21 mm cell, so they cannot simply be kept, and moving them is a
         choice for magnets in bins that do not have any. Checks on the page says so, so
         a plate with magnets does not look short of holes by mistake. The corner bosses
         below are laid out over the whole cells only, so half cells get none of those
         either. */
      const fasteners = (cutter) => {
        const out = [], off = cfg.holeOffset;
        for (const sx of [-1, 1]) for (const sy of [-1, 1])
          out.push(...movePolys(cutter, cx + sx*off, cy + sy*off));
        return out;
      };
      if (cellFastener && !halfX && !halfY) cuts.fastener = fasteners(cellFastener);
      // what the bottom cap's fan keeps its spokes clear of (fanCentre): the corners of
      // the mounting cutters' walls, and with more room, of the joint's
      const avoid = halfX || halfY ? [] : [-1, 1].flatMap((sx) => [-1, 1].flatMap((sy) =>
        fastenerFoot.map(([u, v]) => [cx + sx*cfg.holeOffset + u, cy + sy*cfg.holeOffset + v])));
      // the same with the mounting cutters' corners alone, for a cell that comes out open on
      // the bottom face (below)
      const footAvoid = halfX || halfY ? [] : [-1, 1].flatMap((sx) => [-1, 1].flatMap((sy) =>
        footCorners.map(([u, v]) => [cx + sx*cfg.holeOffset + u, cy + sy*cfg.holeOffset + v])));
      for (const p of [...cuts.notch, ...cuts.key, ...cuts.puzzle])
        p.verts.forEach((a, i) => {
          const b = p.verts[(i + 1) % p.verts.length];
          if ((a[2] < 0) === (b[2] < 0)) return;
          const t = a[2] / (a[2] - b[2]);
          const at = [a[0] + t*(b[0] - a[0]), a[1] + t*(b[1] - a[1]), FAN_JOINT];
          avoid.push(at); footAvoid.push(at);
        });
      // and the socket floor's, of the mounting cutters' corners there
      const floorAvoid = halfX || halfY ? [] : [-1, 1].flatMap((sx) => [-1, 1].flatMap((sy) =>
        fastenerTop.map(([u, v]) => [cx + sx*cfg.holeOffset + u, cy + sy*cfg.holeOffset + v])));
      let region = skel
        ? skeletonCellRegion(clipped, prof, cx, cy, H, cfg.arcSegs || 6,
                             Math.max(0.4, cfg.skin || 0.8), open)
        : directCellRegion(clipped, prof, cx, cy, H, pad, cfg.arcSegs || 6,
                           halfX || halfY ? [halfX ? sR/2 : half, halfY ? sB/2 : half] : undefined,
                           avoid.length ? avoid : undefined);
      const fastenerCut = (region, cut) => {
        let next = csgSubtract(region, cut);
        /* The mounting pockets' last few open edges, cut again. Where two of the
           cutters' side planes, extended across the cell by the BSP, cross a bottom-cap
           spoke or the pocket's ceiling a couple of thousandths from where something
           else crosses it, the repair can lose the sliver between them: a few open
           edges by a pocket, on a few plates in a thousand (8 of 3,893 random
           mount designs before this, 30 on main), a lottery on the margins, the corner
           radius and the magnet size (fanCentre takes the commonest case, a spoke past
           a cutter's own corner, before it happens; none of the 3,893 is open now).
           healCsgSeams says when its result is still open, and then the same cut is
           taken again: the cutters in the other order, the cell's faces in the other
           order, the cutters turned a 28th of a turn about their axes, moved 1.7 microns
           one way along the diagonal and then the other (NUDGE, as cutAgain does for a
           joint), and last each site's cutter on its own. The reordered ones are the same
           solids handed to the BSP in another order, which builds other trees and so
           other splits; the turned one is the same pocket with the corners of its 14-sided
           bores where their flats were, the same circle inside each for the magnet or
           screw head to sit against; a nudge moves every plane off the crossing that lost
           the sliver. The first closed result is
           kept; a cell that comes out closed first time, which is nearly every one, is
           built exactly as before. A try that throws is passed over and the first cut
           stands, open as it was rather than a failed build. The turned cutters reach
           healCsgSeams' T-junction pass limit on a few engine-only cells, and they threw
           there until #76; now the repair makes one point of the few it was still
           putting into edges and runs once more, so such a try can come back closed and
           be kept where the nudged one after it used to be (the audit's "a retry that
           throws": every piece's bytes change, and every piece is still watertight). One
           whose second run comes out open still throws, and is passed over.

           Only a cell open by a sliver or a few is cut again, at most 24 edges: six at
           each of its four pockets. Cells cut again have been open by anything from 1 to
           24 edges, and cells open by 21 and by 24 have closed; none open by more than 24
           has. Over 2,163 random mount designs (page designs at 34 to 50 mm, engine-only
           ones at 20 to 34 mm with the sites moved in, and small ones), 99 cells were cut
           again, open by 1 to 23, and 51 of them closed; none of the 2,733 cells open by
           more than 24 closed on any try. The turned cutters close most (42); of those
           three they are the only one that closed cells nothing else did (26). The cell's
           faces and the cutters both reversed closed 25, but one of the first two had
           closed each of those already, so that try is not taken. The nudges and the one
           site at a time came after: of 687 random page designs with a solid floor, the
           three tries left 6 open and these leave 4, none worse; and from 50 to 60 mm,
           magnets and screws from 15 mm up, they closed six of the nine left open.

           With screws, a cell that comes out closed but with a face the repair left turned
           over (healCsgSeams' `turned`) is cut again the same ways too, and the first try
           that is closed with nothing turned over is kept. The trigger is healCsgSeams' own
           `turned` count on the cut as it was built, not test/orientation.js on the final
           mesh, so it goes by the cut and not by what the audit would see of the plate, and
           it changes the bytes of every design it fires on (54 of 3,053 screw designs in
           the review's sweep). Turned half a facet off the
           magnet pocket (MOUNT_BORE.head.turn), two of a counterbore's flats can stand
           square to the cell's x edges, and the BSP split one into a strip 3.3 microns
           wide that came out folded back: a 3.89 mm head 1 deep over a 1.01 mm shank under
           a 3 x 2 magnet from above folded 3 times a cell at 45.16 mm with a dovetail and
           at 44 mm on one cell, where main builds both closed. The cutters turned a 28th
           more close it. Over 2,366 designs with screws drawn round the counterbore's turn,
           49 were cut again for it, 47 came out other bytes, 4 that folded build closed
           (the 8.798 head MOUNT_BORE names among them), none came out worse, and building
           them all took 1.5% longer. Without screws nothing is cut again for it, and those
           designs build main's bytes, as they did. A cell these leave open is cut once
           more, its pockets moved along the other diagonal, but only after the refans
           below (see buildPiece's cell loop). */
        const folded = cfg.screws && !next.open && next.turned;
        if (next.open && next.open <= 24 || folded) {
          const n4 = cut.length / 4;   // fasteners() lays the four sites' cutters one after another
          const tries = [() => csgSubtract(region, cut.slice().reverse()),
                         () => csgSubtract(region.slice().reverse(), cut),
                         () => csgSubtract(region, fasteners(turnedFastener())),
                         () => csgSubtract(region, movePolys(cut, NUDGE, NUDGE)),
                         () => csgSubtract(region, movePolys(cut, -NUDGE, -NUDGE)),
                         () => [0, 1, 2, 3].reduce((r, q) => csgSubtract(r, cut.slice(q * n4, (q + 1) * n4)), region)];
          for (const t of tries) {
            let again;
            try { again = t(); } catch (e) { continue; }   // the first cut stands
            if (!again.open && !(folded && again.turned)) { next = again; break; }
          }
        }
        return next;
      };
      /* The cell's cuts in turn. `alt` takes the joint's another way, and a result that is
         open or has a face turned over fails the whole try (see touchesBuilt). The mounting
         pockets come last and are cut again when they come out open, as on the first cut,
         so a try can still end open there; one that ends more open or with more turned over
         than the cut it would replace is not taken (`worse`). `pocket` cuts the pockets
         one of the ways a shell that touches another's edge takes them (settle). */
      let base = region;
      const pocketTries = [(r, cut) => csgSubtract(r, movePolys(cut, NUDGE, NUDGE)),
                           (r, cut) => csgSubtract(r, movePolys(cut, -NUDGE, -NUDGE)),
                           (r) => csgSubtract(r, fasteners(turnedFastener())),
                           (r, cut) => csgSubtract(r, movePolys(cut, NUDGE, -NUDGE)),
                           (r, cut) => csgSubtract(r, movePolys(cut, -NUDGE, NUDGE)),
                           (r) => csgSubtract(r, movePolys(fasteners(turnedFastener()), NUDGE, NUDGE)),
                           (r) => csgSubtract(r, movePolys(fasteners(turnedFastener()), -NUDGE, -NUDGE))];
      const cutCell = (alt, pocket) => {
        let r = base;
        for (const [kind, cut] of Object.entries(cuts)) {
          if (!cut.length) continue;
          if (kind === 'fastener') r = pocket === undefined ? fastenerCut(r, cut) : pocketTries[pocket](r, cut);
          else if (!alt) r = cutAgain(r, cut, csgSubtract(r, cut));   // see cutAgain
          else if (!(r = alt(r, cut)) || r.open || r.turned) return null;
        }
        return r;
      };
      const own = [x0, y0, x1, y1];
      const cell = { box: own, i: shells.length, recut: cuts.fastener.length ? cutCell : null, alt: null };
      region = cutCell(null);
      /* Still open on the socket floor, with pockets standing on it: the floor fanned clear
         of their corners (fanCentre), and every cut taken again on it. Kept if it is less
         open and no more turned over, and then it is the cell every later cut starts from.
         Only here, not on every cell: a 6 mm magnet from above at 42 mm has a spoke 2.3
         microns from a corner in every cell and comes out closed, as most do. And only
         where the fan moves and the cell is open at the floor's height: a cell open
         somewhere else, as a pocket that meets a joint's housing is, would be cut again
         for the same result, and so would one whose fan stays where it was, either because
         its spokes are already clear or because fanCentre finds no point clear of every
         corner and keeps the centre. A bowtie plate at
         45.57 mm with screws, open in every piece on main as well, took twice as long
         with every open cell cut again. */
      if (region.open && floorAvoid.length && openAt(region, pad)) {
        const first = base;
        base = directCellRegion(clipped, prof, cx, cy, H, pad, cfg.arcSegs || 6,
                                undefined, avoid.length ? avoid : undefined, floorAvoid);
        let again = null;
        if (base.floorMoved)
          try { again = cutCell(null); } catch (e) { /* the first cut stands */ }
        if (again && again.open < region.open && !worse(again, region)) region = again;
        else base = first;
      }
      /* Still open on the bottom face, with pockets standing on it (#92): the bottom cap
         fanned again clear of the mounting cutters' corners alone, and every cut taken
         again on it. The first fan keeps clear of every point of their walls where they
         stand on the face (wallsAt), and where two bores were unioned that is their split
         points as well as their corners. A counterbore or a shank nearly as wide as the
         magnet pocket it opens into is split all round: a 6 x 2 magnet from beneath over a
         3 mm hole with a 4 mm head 3 deep, at 42 mm, has 140 such points in a cell where its
         corners are 56. Every point fanCentre tries had a spoke within FAN_CLEAR of one of
         them, so the fan stayed at the cell's middle, with a spoke 5 microns from a corner
         of a magnet pocket, and the sliver of the face between them went: 9 open edges, 6 to
         12 across the sizes that did it, with Download on. From the corners alone the fan
         moves 0.1 mm and the cell closes, as the socket floor's does above (cornersAt).
         Kept only if it comes out closed with nothing turned over, sharing no more edges
         with the shells built beside it than the first cut; otherwise the first cut
         stands. Only a cell open at the bottom face's height whose fan moves is cut again,
         so a cell that comes out closed is fanned as before, and every design that builds
         closed builds the same bytes. */
      if (region.open && cuts.fastener.length && openAt(region, 0)) {
        const first = base;
        base = directCellRegion(clipped, prof, cx, cy, H, pad, cfg.arcSegs || 6,
                                undefined, footAvoid, first.floorMoved ? floorAvoid : undefined);
        let again = null;
        if (base.footAt[0] !== first.footAt[0] || base.footAt[1] !== first.footAt[1])
          try { again = cutCell(null); } catch (e) { /* the first cut stands */ }
        const near = again && !again.open && !again.turned ? builtBeside(own) : [];
        if (again && !again.open && !again.turned && sharedAll(again, own, near) <= sharedAll(region, own, near))
          region = again;
        else base = first;
      }
      /* Still open: the pockets moved along the other diagonal. fastenerCut's two nudges
         both go along (1, 1), and a plane that runs along that diagonal is not moved off by
         either. A snap key in the floor at 35.52 mm with a 1 mm magnet (#95), its recess
         cut before the pockets, has a side whose plane, carried across the cell, crosses a
         pocket's wall 4.8 microns from its corner and runs within 2 degrees of the
         diagonal. On the bottom face the pocket's corner came out 2.05 microns off the edge
         it belongs in, just past VTOL, and 3 edges were open whichever way the cut was
         taken; it is no fan spoke, so the refan above does not reach it either. Moved along
         the other diagonal the pocket stands 2.4 microns nearer or further from that plane,
         and closes. So a cell still open here is cut with its pockets moved so, as settle
         moves them (pocketTries), one way and then the other, and kept if it comes out
         closed with nothing turned over; the cell then keeps that move when it is cut
         again. Only after the refans, so a cell they close is built as they build it, and
         every design that builds closed builds the same bytes. */
      if (region.open && cuts.fastener.length)
        for (const k of [3, 4]) {   // pocketTries: (NUDGE, -NUDGE), then (-NUDGE, NUDGE)
          let again = null;
          try { again = cutCell(null, k); } catch (e) { continue; }
          if (again && !again.open && !again.turned) { region = again; cell.pocket = k; break; }
        }
      if (cuts.notch.length || cuts.key.length || cuts.puzzle.length) {
        const beside = jointCells.filter((c) => c.box[0] < x1 && x0 < c.box[2] &&
                                                c.box[1] < y1 && y0 < c.box[3]);
        let touching = beside.filter((c) => touchesBuilt(region, own, c));
        for (const alt of touching.length ? TOUCH_TRIES : []) {
          let again;
          try { again = cutCell(alt); } catch (e) { continue; }
          if (again && !worse(again, region) && !beside.some((c) => touchesBuilt(again, own, c))) {
            region = again; cell.alt = alt; touching = []; break;
          }
        }
        // or the cell it touches, cut again instead, if that touches nothing else
        const mine = { box: own, polys: region };
        for (const c of touching) {
          const others = jointCells.filter((d) => d !== c && d.box[0] < c.box[2] && c.box[0] < d.box[2] &&
                                                  d.box[1] < c.box[3] && c.box[1] < d.box[3]);
          for (const alt of TOUCH_TRIES) {
            let again;
            try { again = c.joint(alt, c.pocket); } catch (e) { continue; }
            if (again && !worse(again, shells[c.i]) && !touchesBuilt(again, c.box, mine) &&
                !others.some((d) => touchesBuilt(again, c.box, d))) { shells[c.i] = again; c.alt = alt; break; }
          }
        }
        /* And if it touches still, the joint is cut again with its cutters moved a NUDGE
           along one diagonal and then the other, as cutAgain moves them, and the first
           that is closed, has nothing turned over and shares no edge is kept.
           TOUCH_TRIES only reorder the cut, and a split that comes from a plane of the
           cell's own can land in the same place every time. Puzzle tabs at a 0.35 mm fit
           clearance, four pieces meeting, left one edge used four times in two of them at
           every pitch from 31.6 to 52.2 mm (#72): the plane of a socket wall's facet at a
           cell's corner, carried across the cell by the BSP, crossed the notch lobe's face
           beside its pole 0.3 microns from where the side of the region across the
           junction crosses it, and the two shells shared the edge there. The lobe moves
           with the clearance and the facet with the rim cutoff and the tolerance, so it is
           one clearance for each: 0.349 and 0.35 at the defaults, 0.608 and 0.609 tight,
           0.843 and 0.844 with a 1 mm rim cutoff, and 0.102, 0.103 and 0.279 to 0.281
           with 0.1. Moved 1.7 microns, the face is crossed somewhere else. A cell that
           touches nothing, or that the tries above clear, is built as before. One with
           mounting pockets that still touched here was sometimes cleared later, by settle
           cutting its pockets again; this clears it first, so such a plate comes out with
           other bytes than before, and as closed. */
        if (touching.length && beside.some((c) => touchesBuilt(region, own, c)))
          for (const [dx, dy] of [[NUDGE, NUDGE], [-NUDGE, NUDGE]]) {
            const alt = (solid, cut) => csgSubtract(solid, movePolys(cut, dx, dy));
            let again;
            try { again = cutCell(alt); } catch (e) { continue; }
            if (again && !worse(again, region) && !beside.some((c) => touchesBuilt(again, own, c))) {
              region = again; cell.alt = alt; break;
            }
          }
        cell.joint = cutCell;
        jointCells.push(cell);
      }
      if (cellFastener) region = settle(cell, region);
      if (!halfX && !halfY) rims.set(ci + ',' + cj, shells.length);
      shells.push(region);
      done++;
      if (onStatus && done % 8 === 0) onStatus(`cells ${done}`);
    }
  }
  /* settle's check (see above). An edge two unchanged shells share counts the same both
     ways, so the shells cut again and the ones beside them are all it needs to look at;
     it runs only where settle cut something, which few plates do: 3 of 6,406 mount
     designs from 50 to 60 mm. Shells made after it are not in it: the dovetail and
     puzzle tabs, and what the top-insert pass cuts again. None of the designs swept for
     this has gone wrong there. */
  if (before.size) {
    const at = new Map(mountCells.map((c) => [c.i, c]));
    const local = new Set(before.keys());
    for (const i of before.keys()) for (const c of builtBeside(at.get(i).box)) local.add(c.i);
    const now = (i) => shells[i], then = (i) => before.get(i) || shells[i];
    const bad = (pick) => checkManifold([].concat(...[...local].map(pick))).bad;
    const sum = (pick, f) => [...before.keys()].reduce((n, i) => n + (pick(i)[f] || 0), 0);
    if (bad(now) > bad(then) || sum(now, 'open') > sum(then, 'open') || sum(now, 'turned') > sum(then, 'turned'))
      for (const [i, s] of before) shells[i] = s;
  }

  // magnet 'top' pockets  // magnet 'top' pockets sit in the socket floor: they need pad and were cut
  // relative to pad above; screw counterbores cut from the bottom face.

  // ---- corner bosses (pocket-style mounting, saves filament) ----
  if ((cfg.magnets || cfg.screws) && !solidBase) {
    const off = cfg.holeOffset;
    const bossW = BOSS_W, rIn = BOSS_R;
    // never more than BOSS_H, so a pocket deeper than BOSS_H − MOUNT_SKIN would come out
    // through the top: mountLimits refuses one rather than this growing past it
    const bossH = bossHeight(cfg);
    const bossFastener = fastenerCutter(cfg, bossH - cfg.magnetH, bossH + 0.5, bossH + 0.5);
    /* A boss's top or underside, fanned again where its pocket comes out open there after
       every try (#91).
       extrudePoly fans a convex cap from one corner of its outline (the ear clip takes
       the ear at its first point every time), and for half the bosses that is the cell's
       corner, with a spoke to each point of the rounded inner corner. A screw's shank or a
       pocket from above opens on the top, and where a spoke passes a few microns from a
       corner of its walls, the two walls meeting there cross the spoke a couple of
       thousandths apart, the weld takes the crossings for one point, and the sliver of
       top between them and the corner goes: 1.3 microns from a 2 mm shank's corner at
       34.32 mm, 5.3 from a corner of a 4 or 6 mm magnet's pocket from above at 34.73 and
       38.95 mm. cutAgain's tries closed one boss of the two and left the other with 3 open
       edges, a cell, with Download on. The cap is convex, so it can be fanned from any
       point inside it: it is fanned again from the one fanCentre picks clear of the
       corners of the cutter's walls where they stand at the boss's top (cornersAt), and
       the pocket cut again on it, and that is kept if it comes out closed with nothing
       turned over, sharing no more edges with the shells built beside it than the first
       cut. A boss that comes out closed is built as before, fanned from its corner, and
       so is every boss of a design that builds closed. The underside is a cap fanned the
       same way, and a 4.9 mm magnet from beneath at 43.9 mm, its cap there, opened on it
       as the one from above did on the top: each cap the boss is open on, at its height
       (openAt), is fanned again, both at once where both are. `cut` cuts the new prism as
       the first was cut. */
    const refanCaps = (solid, outline, h, cutter, sites, cut) => {
      const zs = [h, 0].filter((z) => openAt(solid, z));
      if (!zs.length) return solid;
      const ccw = polyArea2D(outline) < 0 ? outline.slice().reverse() : outline;
      const prism = extrudePoly(outline, 0, h).filter((p) =>   // all but the caps fanned again
        !(p.plane.n[2] > 0.5 && zs.includes(h)) && !(p.plane.n[2] < -0.5 && zs.includes(0)));
      for (const z of zs) {
        const corners = cornersAt(z, cutter);
        const c = fanCentre(outline, sites.flatMap((bs) =>
          corners.map(([u, v]) => [bs.ccx + bs.sx*off + u, bs.ccy + bs.sy*off + v])));
        ccw.forEach((p, i) => {
          const q = ccw[(i + 1) % ccw.length];
          const tri = makePoly(z === h ? [[c[0], c[1], z], [p[0], p[1], z], [q[0], q[1], z]]
                                       : [[c[0], c[1], z], [q[0], q[1], z], [p[0], p[1], z]]);
          if (tri) prism.push(tri);
        });
      }
      let again;
      try { again = cut(prism); } catch (e) { return solid; }   // the first cut stands
      if (!again || again.open || again.turned) return solid;
      const box = flatBox(solid), near = [];
      for (const s of shells) {
        const b = flatBox(s);
        if (b[0] <= box[2] + 1e-3 && box[0] <= b[2] + 1e-3 && b[1] <= box[3] + 1e-3 && box[1] <= b[3] + 1e-3)
          near.push({ box: b, polys: s });
      }
      return sharedAll(again, box, near) <= sharedAll(solid, box, near) ? again : solid;
    };
    /* The joint's cuts from beneath are taken out of the bosses as well, after their
       pockets: the same solids the cells are cut with. A wall key's recess, an H-clip's
       and a dovetail's notch sit where four cells meet, which is where four bosses meet,
       and they were cut from the cells only. The bosses stood in every one of them, the
       whole housing, and the key, the clip or the other piece's tab could not go in (#70).
     *
       Cut as they are, a boss and the cell under it share faces, and the cut put the same
       edges in both: the housing's outline on the bed, where both stand, and on the
       piece's edge, where both end; and two bosses that meet on a cell's edge, as they all
       do (quarantined in test/plate-audit.js), shared the housing's outline across it too.
       An H-clip at 42 mm went from 40 edges used four times a piece to 59 and 68. So a
       boss a housing reaches stops a BLOAT short of the piece's edge, where the cell's
       rim stands in for it; the two that meet on either side of the same housing are one
       solid, the pair's outline drawn whole; and the cut is moved two NUDGEs (3.4 microns)
       one way along each axis, so its walls stand in the boss a hair from where they stand
       in the cell. Two, because a cut is taken again a NUDGE along a diagonal when it comes
       out open (cutAgain), the cell's and the boss's alike: moved one NUDGE, the boss's
       could come back to where the cell's stood, or go where the cell's had gone, and a
       wall puzzle key at 36.13 mm with screws and a margin had 52 more edges used four
       times than the base. Two keep them a NUDGE apart or more along each axis while at
       most one of the two is taken again. That is all they promise: with both taken
       again, a wall square to x can stand where the cell's does (cutAgain's nudges both
       go up y, so one square to y cannot), and a wall that runs along the diagonal the cut
       is moved on is not moved off the cell's at all. None of that touches a boss no
       housing reaches. */
    const fromBelow = [...notches, ...pnotches].map((nb) => tabNotch(cfg, nb, pad));
    if (keyKind === 'recess')
      for (const bo of keyed)
        if (!(plan.junction && offJunction(bo, pitch, piece)))
          fromBelow.push(keySiteOps(keyKind, keyShape, keyPrm, keyClr, bo.edge, bo.e, bo.s, H).cut);
    const flatBox = (polys) => {
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of polys) for (const v of p.verts) {
        b[0] = Math.min(b[0], v[0]); b[1] = Math.min(b[1], v[1]);
        b[2] = Math.max(b[2], v[0]); b[3] = Math.max(b[3], v[1]);
      }
      return b;
    };
    const cutBoxes = fromBelow.map(flatBox);
    const cutTops = fromBelow.map((polys) => Math.max(...polys.flatMap((p) => p.verts.map((v) => v[2]))));
    const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    // whole cells only: a half cell has no mounting sites (see the fastener cut above)
    const all = [];
    for (let i = 0; i < piece.nx; i++) for (let j = 0; j < piece.ny; j++) {
      const ccx = gx0 + i*pitch + half, ccy = gy0 + j*pitch + half;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const cxr = ccx + sx*half, cyr = ccy + sy*half;    // cell corner
        const box = [Math.min(cxr, cxr - sx*bossW), Math.min(cyr, cyr - sy*bossW),
                     Math.max(cxr, cxr - sx*bossW), Math.max(cyr, cyr - sy*bossW)];
        all.push({ ccx, ccy, sx, sy, cxr, cyr, cuts: cutBoxes.flatMap((a, k) => meets(a, box) ? [k] : []) });
      }
    }
    // the bosses either side of one housing, as one
    const group = all.map((_, n) => n);
    const root = (n) => { while (group[n] !== n) n = group[n] = group[group[n]]; return n; };
    fromBelow.forEach((_, k) => {
      const reached = all.flatMap((bs, n) => bs.cuts.includes(k) ? [n] : []);
      for (const n of reached.slice(1)) group[root(n)] = root(reached[0]);
    });
    const arc = [];
    for (let k = 1; k <= 6; k++) {
      const a = k * (Math.PI/2) / 6;
      arc.push([bossW - rIn + rIn*Math.cos(a), bossW - rIn + rIn*Math.sin(a)]);
    }
    const onEdge = (x, lim) => Math.abs(x) < 1e-6 || Math.abs(x - lim) < 1e-6;
    /* A boss at a rounded corner of the plate follows the corner's arc (#86). Its outer
       corner is the cell's, square, and the plate is rounded there, so with no margin or a
       small one the corner stood out past the arc: a square tab as tall as the boss, up to
       2.6 mm, r(√2 − 1) out at an outer radius r, 1.66 mm at the default 4 and 0.95 mm with
       margins of 0.5 mm. It stays inside once both margins pass 1.17 mm, or once the other
       reaches 4 mm when one is 0, and a boss that does is not touched: its bytes are the
       ones it had, as are a boss's that stands out by under a hundredth of a millimetre.
       The rest are cut to the outline, however a joint has shaped them (clipToPlate). No
       housing reaches a boss at a rounded corner of the plate, since a joint's cuts sit
       where four cells meet, so the bosses a housing reaches are cut too only to be sure
       of it.
     *
       Cut only where the cut boss is no worse than the square one, and otherwise the boss
       is the square one, built as it always was. Two things can make it worse.
     *
       A pocket that the arc comes near. The pockets sit holeOffset from the cell's centre
       whatever the pitch, 2 mm in from the cell's edges at 30 mm, and mountLimits holds a
       pocket MOUNT_WALL inside its cell's edges, which the square boss stands on. The arc
       cuts across the cell's corner, and below about 34 mm (26 mm and twice the radius)
       it passes nearer the site than the edges do: a 1.8 mm magnet at 30 mm, no margin,
       a 4.88 mm corner, broke through it, a window in the plate's outer wall 1.2 mm along
       the arc and up to 2 mm tall that the square tab had covered, with the mesh closed
       round it so that no edge count saw it; and where the pocket's wall came within
       microns of the arc's chords its cut came out with faces turned over (6 folds a
       plate at 29.5 mm with 0.2 mm margins and at 33 mm with a 6.9 mm corner). So a boss
       is cut only where each of its bores, as wide as its widest corner, stays MOUNT_WALL
       inside the arc as well, the circle the chords are drawn on, the wall mountLimits
       leaves every pocket on the plate; and a joint's cut reaching it MOUNT_WALL clear of
       the corner's square.
     *
       And a cut that comes out worse. The cut boss's cap is fanned another way than the
       square one's, across a dozen more points round the arc, and its pocket's planes
       cross those spokes a few microns from where something else does: the same lottery
       as any pocket's (cutAgain), drawn again. At the defaults with screws, 36.42 mm,
       margins of 0, 0.433, 1 and 0, the boss at the plate's corner came out with 3 open
       edges on its underside, and cutAgain's tries left them all; so did three plates at
       29.5 to 33 mm with a 2 mm corner, where the square boss had built closed. So the cut
       boss is taken only if it comes out closed with nothing turned over: cut again as
       cutAgain takes it when it is either, then with its cutter turned a 28th of a turn
       (as the cells' are, pocketTries), which closed all four, and if neither comes out
       right, or one throws, the boss is the square one, as it always was. A boss is its
       own closed shell, so a boss that is closed with nothing turned over leaves its piece
       no more open and no more folded than the square one did: shells that each close can
       only share an edge an even number of times. They do share edges (the corner cell's
       wall stands on the same points of the arc), used four times; see ENGINE.md. */
    // how far a point stands inside the nearest rounded corner's arc, as a circle
    const fromArc = (x, y) => {
      let d = Infinity;
      for (const { cx, cy, ox, oy, r } of arcs) {
        const ux = Math.sign(cx - ox), uy = Math.sign(cy - oy), dx = x - ox, dy = y - oy;
        d = Math.min(d, dx*ux >= 0 && dy*uy >= 0 ? r - Math.hypot(dx, dy)
          : Math.min(Math.hypot(dx - ux*r, dy), Math.hypot(dx, dy - uy*r)));   // past its ends
      }
      return d;
    };
    // the widest of a site's bores, out to its corners, built about the origin
    const boreR = bossFastener ? Math.max(...bossFastener.flatMap((p) => p.verts.map((v) => Math.hypot(v[0], v[1])))) : 0;
    const roomy = (sites, ks) =>
      sites.every((bs) => fromArc(bs.ccx + bs.sx*off, bs.ccy + bs.sy*off) - boreR > MOUNT_WALL - 1e-6) &&
      ks.every((k) => {
        const [x0, y0, x1, y1] = cutBoxes[k], w = MOUNT_WALL;
        return arcs.every(({ cx, cy, ox, oy }) => !meets([x0 - w, y0 - w, x1 + w, y1 + w],
          [Math.min(cx, ox), Math.min(cy, oy), Math.max(cx, ox), Math.max(cy, oy)]));
      });
    // a boss built by `build` from its square outline, or from that cut to the plate's
    const inPlate = (square, sites, build, ks = [], fastener = bossFastener) => {
      const clipped = clipToPlate(square, outline);
      if (clipped !== square && roomy(sites, ks))
        for (const f of fastener ? [fastener, turn28(fastener)] : [null]) {
          let boss;
          try { boss = build(clipped, f, true); } catch (e) { continue; }
          if (!boss.open && !boss.turned) return boss;
        }
      return build(square, fastener, false);
    };
    for (let n = 0; n < all.length; n++) {
      if (root(n) !== n) continue;
      const { ccx, ccy, sx, sy, cxr, cyr } = all[n];
      const members = all.filter((_, m) => root(m) === n);
      const ks = [...new Set(members.flatMap((bs) => bs.cuts))];
      if (!ks.length) {
        // quarter boss with rounded inner corner, oriented into the cell
        const pts = [];
        pts.push([0, 0], [bossW, 0], [bossW, bossW - rIn]);
        for (let k = 1; k <= 6; k++) {
          const a = k * (Math.PI/2) / 6;
          pts.push([bossW - rIn + rIn*Math.cos(a), bossW - rIn + rIn*Math.sin(a)]);
        }
        pts.push([0, bossW]);
        shells.push(inPlate(pts.map(([u, v]) => [cxr - sx*u, cyr - sy*v]), [all[n]], (world, fastener, clipped) => {
          let boss = extrudePoly(world, 0, bossH);
          /* A boss's pocket is a lottery of its own, so it is cut again (cutAgain) when it
             comes out open. Default screws in one-cell pieces left 3 to 6 open edges on a
             boss's underside at 22 of the 901 pitches from 34 to 60 mm that take them, and a
             9.1 mm magnet at 39.46 mm left 12 a piece; cut again, none of those leaks. Open
             only: a pocket that comes out closed with a face turned over (13 more of those
             pitches) has the fold unfoldFinished lays out again, and every one of those
             pieces came out watertight and oriented, so it is kept as it was, as is every
             pocket that comes out closed. A boss cut to a rounded corner is taken only if it
             comes out with nothing turned over either (inPlate), so it is cut again for that
             too: it has no bytes of its own to keep. */
          if (fastener) {
            const pocket = movePolys(fastener, ccx + sx*off, ccy + sy*off);
            const first = csgSubtract(boss, pocket);
            boss = first.open || clipped && first.turned ? cutAgain(boss, pocket, first) : first;
            if (boss.open)   // a cap it is open on fanned again (refanCaps)
              boss = refanCaps(boss, world, bossH, fastener, [all[n]], (prism) => {
                const again = csgSubtract(prism, pocket);
                return again.open || clipped && again.turned ? cutAgain(prism, pocket, again) : again;
              });
          }
          return boss;
        }));
        continue;
      }
      /* In the boss's own frame u runs into the cell along x from its corner and v along
         y, and a side on the piece's edge starts a BLOAT in. Two that meet on the cell
         edge through their corner are mirror images across it: the pair's outline is the
         one quarter's run back mirrored, without the edge between them. */
      const u0 = onEdge(cxr, W) ? BLOAT : 0, v0 = onEdge(cyr, D) ? BLOAT : 0;
      const other = members.length === 2 ? members.find((bs) => bs !== all[n]) : null;
      const pair = other && Math.abs(other.cxr - cxr) < 1e-6 && Math.abs(other.cyr - cyr) < 1e-6 &&
                   (other.sx === sx) !== (other.sy === sy) ? (other.sx === sx ? 'v' : 'u') : null;
      const solids = [];
      if (pair) {
        const lo = pair === 'v' ? u0 : v0;
        const run = [[lo, -bossW], ...arc.slice().reverse().map(([p, q]) => [p, -q]),
                     [bossW, -(bossW - rIn)], [bossW, bossW - rIn], ...arc, [lo, bossW]];
        const pts = pair === 'v' ? run : run.map(([p, q]) => [q, p]);
        solids.push({ outline: pts.map(([u, v]) => [cxr - sx*u, cyr - sy*v]), sites: members });
      } else {
        for (const bs of members) {
          const a0 = onEdge(bs.cxr, W) ? BLOAT : 0, b0 = onEdge(bs.cyr, D) ? BLOAT : 0;
          const pts = [[a0, b0], [bossW, b0], [bossW, bossW - rIn], ...arc, [a0, bossW]];
          solids.push({ outline: pts.map(([u, v]) => [bs.cxr - bs.sx*u, bs.cyr - bs.sy*v]), sites: [bs] });
        }
      }
      /* The pockets are cut again when they come out open, as a whole boss's are (above),
         or with a face turned over, as the joint's cut below is: this boss is new, with no
         bytes of its own to keep. A boss cut short of the piece's edge draws their lottery
         at other pitches: four one-cell pieces with dovetails, whose notches reach the
         bosses from 34 to 36.4 mm, left it at 34.64 and 34.72 mm, where the whole boss had
         built closed.
       *
         A boss whose top stands level with the ceiling of a cut that reaches it came out
         open there, the cut's ceiling and its top in one plane: a dovetail's notch is
         2.4 mm tall, an H-clip's recess 2.3 and a wall key's 2.0, and a boss is its
         pocket's depth and 0.8 (a magnet) or 1.0 (a screw head), up to 2.6. Level, a
         boss left open edges at every pitch the cut reaches it: 4 to 13 a piece beside a
         dovetail (a 1.6 mm magnet or a 1.4 mm head), 9 to 30 beside an H-clip, and 4 to
         8, 9 to 18 and 25 to 74 beside a bowtie, a snap clip and a puzzle key in the
         walls; beside the dovetail, 0.01 mm off the level either way, none. So such a
         boss stands MOUNT_LEVEL over the ceiling, as one with a deeper pocket does, and a
         pocket from above is cut from that top. mountLimits measures it from bossHeight,
         which can only refuse sooner, and a pocket from above that the cut reaches is
         refused at either height.
       *
         Level here is not rounded to the micron, as mountLimits' is: exactly MOUNT_LEVEL
         off, a boss is raised or not as the difference comes out in floating point, a
         2.25 mm one under an H-clip's 2.3 and a 2.45 mm one over a dovetail's 2.4 raised,
         a 2.35 mm one under the dovetail's not. Both ways build clean. Rounded, the bosses
         raised now at exactly MOUNT_LEVEL would not be, and their bytes would change: 2.25
         mm beside an H-clip, 2.05 beside a key in the walls, 2.45 beside a dovetail. */
      const level = ks.filter((k) => Math.abs(cutTops[k] - bossH) < MOUNT_LEVEL);
      const top = level.length ? Math.max(...level.map((k) => cutTops[k])) + MOUNT_LEVEL : bossH;
      const fastener = top === bossH ? bossFastener : fastenerCutter(cfg, top - cfg.magnetH, top + 0.5, top + 0.5);
      for (const { outline: square, sites } of solids)
        shells.push(inPlate(square, sites, (outline, fastener) => {
          let boss = extrudePoly(outline, 0, top);
          if (fastener) {
            const pockets = [].concat(...sites.map((bs) =>
              movePolys(fastener, bs.ccx + bs.sx*off, bs.ccy + bs.sy*off)));
            boss = cutAgain(boss, pockets, csgSubtract(boss, pockets));
          }
          /* cutAgain's tries are not always enough here. A wall puzzle key at 36.92 mm with
             screws (a 2 mm hole, a 7.1 x 0.8 head), four cells square, kept a cut with a
             face turned over in the pair of bosses by the front edge's key, of A2 and of B2,
             after every try: three folds on the bed a piece, about one build in 3,600 of
             bosses a joint reaches. Moved two NUDGEs the other way along y it came out
             clean. So a cut that every try leaves open or turned is taken again moved two
             NUDGEs the other way along one axis, then the other, then both, and the first
             that comes out closed with nothing turned over is kept; if none does, the first
             stands. Two NUDGEs, not more: each stands as far from the cell's walls as the
             first, and none nearer the pockets (see mountLimits). A cut that comes out right
             is built exactly as before. */
          const b = flatBox(boss);
          const cutAt = (a, c) => ks.flatMap((k) =>
            meets(cutBoxes[k], b) ? movePolys(fromBelow[k], -a*sx*NUDGE, -c*sy*NUDGE) : []);
          const cut = cutAt(2, 2);
          if (cut.length) {
            const solid = boss;
            boss = cutAgain(solid, cut, csgSubtract(solid, cut));
            for (const [a, c] of [[2, -2], [-2, 2], [-2, -2]]) {
              if (!boss.open && !boss.turned) break;
              let again;
              try {
                const alt = cutAt(a, c);
                again = cutAgain(solid, alt, csgSubtract(solid, alt));
              } catch (e) { continue; }   // the first cut stands
              if (!again.open && !again.turned) boss = again;
            }
            boss = refold(solid, cut, boss);   // the cut as first taken, if it is still turned
          }
          return boss;
        }, ks, fastener));
    }
    /* The socket's rim, cut away under a boss whose pocket it stands in (#83). With nothing
       under the sockets a cell is its rim alone, from the bed up: 2.85 mm in from the
       cell's edges at the bed, 2.15 from 0.7 mm up, and further in at the socket's rounded
       corner, which is the way every pocket faces. The pockets sit holeOffset from the
       cell's centre whatever the pitch, so at small pitches they run in under the rim, and
       a boss's pocket was cut from the boss alone: the rim, a shell of its own, stood in
       it. A 6 mm magnet from beneath at 34.5 mm had 14.6 mm³ of rim in each pocket, in 41%
       of its columns, and 1.8 mm³ at 36.13 mm, all with Download on; a solid floor's
       pockets are cut into the floor under the rim and had none.
     *
       So where a boss's pocket runs more than MOUNT_SEAM into its cell's rim, the rim is
       cut away under the boss: a box from under the bed to a height under the boss's top,
       two BLOATs in from the cell's edges and from the boss's inner sides. The boss stands
       round and over all of it, so the plate is the same solid but for the pocket, which
       is then the boss's own as a solid floor's is the floor's. A box, and not the pocket
       again: cut along the pocket's own walls and roof, the rim came out split on the same
       lines as the boss where both stand on the piece's edge, edges used four times (six
       more at 34.5 mm), and a box's faces stand off every face of the boss's. Up to under
       the boss's top rather than the pocket's roof, so the rim's foot, below 0.7 mm, where
       it stands furthest in, goes from under a hole open on the boss's top as well; over
       the foot mountLimits holds such a hole clear of the rim, since there no boss stands
       round it and cutting it would cut into the socket's wall. The height is the middle
       of the widest gap between the planes it could meet, the rim's own rings, the pocket's
       floors and roofs and a joint's cuts and housings, so it is level with none of them:
       two cuts level with each other went bad wherever #64 tried them.
     *
       Every whole cell's rim is the same ring, so a corner is cut in every cell or in none.
       A pocket the rim does not reach leaves it as it was, and the plate is built as
       before. */
    const ringZ = prof.zs.slice(1, 5), ringD = prof.ds.slice(1, 5);
    // the rim's ring at height z, as directCellRegion makes it; between two rings, where
    // their corners have got to, since they move in step
    const ringAt = (z) => {
      z = Math.max(ringZ[0], Math.min(ringZ[ringZ.length - 1], z));
      let k = 0;
      while (k < ringZ.length - 2 && z > ringZ[k + 1]) k++;
      const d = ringD[k] + (z - ringZ[k]) / (ringZ[k + 1] - ringZ[k]) * (ringD[k + 1] - ringD[k]);
      return roundedRectRing(0, 0, half - d, half - d, prof.rTop - (d - ringD[ringD.length - 1]), cfg.arcSegs || 6);
    };
    // how far the pocket at the corner (sx, sy) runs into the rim, each of its corners
    // against the ring at its own height, which the walls straight up from it stand inside
    const into = (sx, sy) => {
      let most = -Infinity;
      for (const p of bossFastener) for (const v of p.verts) {
        const ring = ringAt(v[2]), x = v[0] + sx*off, y = v[1] + sy*off;
        ring.forEach((a, i) => {
          const b = ring[(i + 1) % ring.length], ex = b[0] - a[0], ey = b[1] - a[1];
          most = Math.max(most, (ey * (x - a[0]) - ex * (y - a[1])) / Math.hypot(ex, ey));
        });
      }
      return most;
    };
    const under = [[-1, -1], [-1, 1], [1, -1], [1, 1]].filter(([sx, sy]) => into(sx, sy) > MOUNT_SEAM);
    if (under.length) {
      const flats = (polys) => polys.filter((p) => Math.abs(p.plane.n[2]) > 0.999).map((p) => p.verts[0][2]);
      // over the foot, and over every pocket's roof under the boss's top
      const lo = Math.max(ringZ[1], ...bossFastener.filter((p) => p.plane.n[2] > 0.999 && p.verts[0][2] < bossH)
        .map((p) => p.verts[0][2]));
      const planes = [...ringZ, ...flats(bossFastener), ...fromBelow.flatMap(flats)];
      const bo = keyKind === 'recess' ? null : keyed.find((b) => !(plan.junction && offJunction(b, pitch, piece)));
      if (bo) {
        const op = keySiteOps(keyKind, keyShape, keyPrm, keyClr, bo.edge, bo.e, bo.s, H);
        planes.push(...flats(op.cut), ...flats(op.add));
      }
      const stops = [lo, bossH, ...planes.filter((z) => z > lo && z < bossH)].sort((a, b) => a - b);
      let rimTop = lo, gap = -1;
      for (let n = 1; n < stops.length; n++)
        if (stops[n] - stops[n - 1] > gap) { gap = stops[n] - stops[n - 1]; rimTop = (stops[n] + stops[n - 1]) / 2; }
      for (let i = 0; i < piece.nx; i++) for (let j = 0; j < piece.ny; j++) {
        const k = rims.get(i + ',' + j);
        if (k === undefined) continue;
        const cut = [].concat(...under.map(([sx, sy]) => {
          const cxr = gx0 + i*pitch + half + sx*half, cyr = gy0 + j*pitch + half + sy*half;   // the cell's corner
          const x0 = cxr - sx*2*BLOAT, x1 = cxr - sx*(bossW - 2*BLOAT);
          const y0 = cyr - sy*2*BLOAT, y1 = cyr - sy*(bossW - 2*BLOAT);
          return extrudePoly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], -0.5, rimTop);
        }));
        const solid = shells[k];
        shells[k] = cutAgain(solid, cut, csgSubtract(solid, cut));
        // the rim's last cut, unless a housing put in from above is cut from it next
        if (keyKind === 'recess') shells[k] = refold(solid, cut, shells[k]);
        /* Still open: the cut once more, on the cell with every face the weld moved off its
           plane put back on one (replaned). The rim's wall along a cell's edge is one face
           from a corner arc's last point to the next arc, leaning 0.15 degrees, and a wall
           puzzle key's recess, cut from the cell before, carries its planes across the
           cell to that corner, where the weld moved the wall's lower corner 3.2 microns
           off the wall's plane. The face keeps its plane (see BspNode), so the box's side
           at 12.4 mm was clipped where the plane put the wall, and the wall split where
           its corners put it, 2.3 microns apart, just past VTOL: 4 open edges up the box's
           side, from 0.7 to 2.25 mm, at 37.85 mm with screws (#95), with every try
           cutAgain has, since they move the box and not the wall. On planes through their
           corners the two meet. Kept if it comes out closed with nothing turned over, or
           with a face turned over that the finished piece lays out with no fold (foldsIn,
           as refold asks): under a counterbore 1 to 1.2 mm deep the box's top is lower, and
           the cut closes with one face turned over, which unfoldFinished lays out. Only a
           last cut that comes out open is taken again, so a rim that comes out closed is
           built as before. */
        if (keyKind === 'recess' && shells[k].open) {
          const flat = replaned(solid);
          let again = null;
          if (flat !== solid) try { again = cutAgain(flat, cut, csgSubtract(flat, cut)); } catch (e) { /* the cut stands */ }
          if (again && !again.open && (!again.turned || !foldsIn(unfoldFinished(clampZ(again, 0))))) shells[k] = again;
        }
      }
    }
  }

  // ---- puzzle male tabs (protrude at floor level) ----
  for (const pt of ptabs) {
    const fp = puzzleShape(pt.edge, pt.e, pt.s, cfg.puzzle, 0, false);
    shells.push(extrudePoly(fp, 0, Math.max(1.2, pad - 0.65)));
  }

  // ---- tabs (separate overlapping shells) ----
  for (const tb of tabs) {
    const fp = tabFootprint(tb.edge, tb.e, tb.s, t.wr, t.wt, t.dp, 0.8);
    shells.push(extrudePoly(fp, 0, t.h));
  }
  /* ---- top-insert keyed pockets ----
   *
   * The pocket is cut out of every shell that reaches it and the housing is then stood in
   * the cavity as further shells. It used to be a clip over the whole finished soup, and
   * the soup is the reason the clip looked like the only option: a subtraction needs one
   * closed solid on each side, and the piece at this point is a dozen overlapping ones.
   * Handing each shell its own subtraction is all it takes, and each one comes back closed.
   *
   * The cutters of all the sites a shell reaches go in as one batch. Sites sit on cell
   * junctions along a seam, so the closest two can be — one on each edge at a corner — is
   * a full pitch apart against a cutter that reaches about 14 mm, and no two overlap.
   * That is the same argument the notch and key batches upstairs rest on. */
  if (keyKind !== 'recess') {
    const box = (polys) => {
      const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const p of polys) for (const v of p.verts)
        for (let k = 0; k < 3; k++) {
          if (v[k] < b[k]) b[k] = v[k];
          if (v[k] > b[k + 3]) b[k + 3] = v[k];
        }
      return b;
    };
    const hits = (a, b) => a[0] < b[3] && b[0] < a[3] && a[1] < b[4] && b[1] < a[4] &&
                           a[2] < b[5] && b[2] < a[5];
    const sites = [];
    for (const bo of keyed) {
      if (plan.junction && offJunction(bo, pitch, piece)) continue;
      const op = keySiteOps(keyKind, keyShape, keyPrm, keyClr, bo.edge, bo.e, bo.s, H);
      sites.push({ cut: op.cut, add: op.add, box: box(op.cut) });
    }
    const cutCells = [];   // the shells cut here, for touchesBuilt as jointCells above
    for (let i = 0; i < shells.length; i++) {
      const b = box(shells[i]), cut = [];
      for (const st of sites) if (hits(st.box, b)) cut.push(...st.cut);
      if (!cut.length) continue;
      const own = [b[0], b[1], b[3], b[4]];
      const beside = cutCells.filter((c) => c.box[0] < own[2] && own[0] < c.box[2] &&
                                            c.box[1] < own[3] && own[1] < c.box[3]);
      let solid = shells[i], r = refold(solid, cut, cutAgain(solid, cut, csgSubtract(solid, cut)));
      /* A whole cell whose housing still comes out open after every way cutAgain takes it
         has its mounting pockets cut again, the ways settle cuts them again (pocketTries:
         moved 1.7 microns one way along a diagonal or the other, turned a 28th of a turn,
         or both), and the housing out of each, as cutAgain takes it. The first that comes
         out closed with nothing turned over, and sharing no more edges with the shells
         beside it than the first cut did, is kept (#85).
       *
         Nothing of a pocket reaches the housing over a solid floor (mountLimits): at 34.5
         mm a magnet from beneath stops 2.2 mm under an H-clip's cup and 2.1 under a snap
         clip's slot. The pocket's planes reach it. Its cut, carried across the cell by the
         BSP, splits the cell's faces where its planes cross them, and the weld in
         healCsgSeams can move a split a few microns off its face's plane; the cell comes
         out closed, and the housing, cut out of it afterwards, crosses that face. A 6.3 mm
         magnet at 34.5 mm, its cap there, with an H-clip or a snap clip put in from above:
         the flat of the pocket nearest the junction crosses the side of the cell's region
         that stands a BLOAT inside the cell in front 0.019 mm from the seam face, beside
         the corner the region's top face is fanned from. The spokes are microns apart
         there, and the weld, which chains, joined the side's top corner to where the flat
         crosses the second spoke, 3.4 microns off the side's plane. The cavity's end wall,
         2.5 mm in from the seam (2.83 for the snap clip), crosses the triangle the side has
         up to that corner: the wall stops on the side's plane, the side split along the
         wall stands 1.9 microns off it where the wall meets the triangle's lower edge and
         2.5 at the plate's top (the H-clip's), and the weld, VTOL wide, joins the one end
         and not the other. A1 shipped 4 open edges, 3 with the snap clip, with Download
         on. Moving the housing, as cutAgain does, leaves the side as it is; cutting the
         pockets again moves the flat off the corner. It is not the cap: the sizes that
         came out open follow that flat, within 0.02 mm of the corner from a 6.3 mm magnet
         at 34.5 mm to 15 mm at 46, cap or not, and a pocket's planes can fall as badly
         elsewhere, a 6.25 mm magnet at 37.5 mm leaving 14 edges where the cavity's walls
         cross the socket's corner facets the planes had split. Of 38,013 designs the field
         takes, swept from 30 to 46 mm (the H-clip and both snap clips put in from above or
         beneath, wall keys from above, a solid floor or corner bosses), 176 came out open,
         every one with its joint put in from above, and all of them come out closed now.
       *
         A cell whose housing comes out closed first time, nearly every one, is built as
         before, and so is one that comes out closed with a face turned over: two such,
         snap clips at 44.5 mm with an 11.1 mm magnet, fold nothing in the finished piece,
         and cutting the pockets again would only have given them other bytes. */
      const cell = r.open && mountCells.find((c) => c.i === i && c.recut);
      if (cell) {
        const near = builtBeside(cell.box).filter((c) => c !== cell), shares = sharedAll(r, cell.box, near);
        for (let k = 0; k < POCKET_TRIES; k++) {
          let pockets, again;
          try { pockets = cell.recut(cell.alt, k); } catch (e) { continue; }
          if (!pockets || pockets.open || pockets.turned) continue;
          try { again = cutAgain(pockets, cut, csgSubtract(pockets, cut)); } catch (e) { continue; }
          if (again.open || again.turned || sharedAll(again, cell.box, near) > shares) continue;
          solid = pockets; r = again; cell.pocket = k;
          break;
        }
      }
      if (beside.some((c) => touchesBuilt(r, own, c)))
        for (const alt of TOUCH_TRIES) {
          let again;
          try { again = alt(solid, cut); } catch (e) { continue; }
          if (again && !again.open && !again.turned &&
              !beside.some((c) => touchesBuilt(again, own, c))) { r = again; break; }
        }
      shells[i] = r;
      cutCells.push({ box: own, i });
    }
    /* A key from each seam of a piece one cell deep, at a pitch twice a cup's reach: the
       two cups' outer skins meet face to face (14.44 mm for a bowtie or puzzle key in the
       wall), and every edge round the faces they share is used four times. Below that
       they overlap and above it they stand apart, both clean; there they are one solid,
       and are built as one: the walls of the two joined, and the slabs. */
    const flat = (polys) => { const b = box(polys); return [b[0], b[1], b[3], b[4]]; };
    const adds = sites.map((st) => st.add);
    for (let j = 1; j < adds.length; j++)
      for (let i = 0; i < j; i++) {
        if (!adds[i] || !adds[j]) continue;
        const a = flat(adds[i]), c = flat(adds[j]);
        if (!(a[0] <= c[2] + 1e-3 && c[0] <= a[2] + 1e-3 && a[1] <= c[3] + 1e-3 && c[1] <= a[3] + 1e-3) ||
            !touchesBuilt(adds[j], c, { box: a, polys: adds[i] })) continue;
        const pa = apart(adds[i]), pc = apart(adds[j]);
        if (pa.length !== pc.length) continue;
        let one = [];
        for (let k = 0; k < pa.length && one; k++) {
          const u = csgUnion(pa[k], pc[k]);
          if (u.open) one = null; else one.push(...u);
        }
        if (one) { adds[i] = one; adds[j] = null; }
      }
    for (const a of adds) if (a) shells.push(a);
  }
  if (onStatus) onStatus('done');
  const outPolys = layFinished(unfoldFinished(clampZ([].concat(...shells), 0)));
  const protr = { l: 0, r: 0, f: 0, b: 0 };
  for (const tb of tabs) {
    if (tb.edge === '+x') protr.r = t.dp; else if (tb.edge === '-x') protr.l = t.dp;
    else if (tb.edge === '+y') protr.b = t.dp; else protr.f = t.dp;
  }
  const pzOut = cfg.puzzle.neckL + cfg.puzzle.lobeR * 1.6;
  for (const tb of ptabs) {
    if (tb.edge === '+x') protr.r = pzOut; else if (tb.edge === '-x') protr.l = pzOut;
    else if (tb.edge === '+y') protr.b = pzOut; else protr.f = pzOut;
  }
  return { polys: outPolys, W, D, H, tabs: tabs.length, notches: notches.length,
           bowties: keyed.length, puzzles: ptabs.length + pnotches.length, protrusion: protr };
}

// 1x1 test tile: single-cell plate, no margins/connectors
function buildTestTile(cfg) {
  /* Shaped like anything computeLayout returns, because buildPiece reads the layout to
     work out which of the plate's outer corners this piece owns. The tile is the whole
     plate, so it owns all four. */
  const layout = { nx: 1, ny: 1, pieces: [], seams: [] };
  const piece = { id: 'TEST', band: 0, seg: 0, cellX0: 0, cellY0: 0, nx: 1, ny: 1, mL: 0, mR: 0, mF: 0, mB: 0 };
  const c2 = Object.assign({}, cfg, { connector: 'none' });
  return buildPiece(c2, layout, piece);
}

/* The finished piece, as the STL will have it. polysToTriangles fans each polygon from its
 * first corner, and a polygon that came out of the cuts with a sliver in it (a corner a
 * thousandth or two across the line of its neighbours, or run along a straight edge in
 * a row of seam vertices) can fan into a triangle standing well off its own plane. Where
 * that triangle lies back to back with the one across its edge, a slicer sees a coplanar
 * fold: the side of an H-clip pocket from above, at the top of its clearance, is where the
 * page reaches it. healCsgSeams lays out again the mended faces whose fan folds onto
 * itself, but a sliver standing on edge can fold against the face beside it instead, and
 * only shows once the piece is finished.
 *
 * So a polygon of the finished piece whose plain fan lays a triangle more than 60 degrees
 * off its plane, and has a triangle in a fold (two triangles on one edge, back to back, as
 * test/orientation.js counts them), is laid out again from the first of these that is
 * sound: each of its corners in turn, then ears in its own plane. Sound means every
 * triangle has area and lies within 60 degrees of the plane, no diagonal is an edge the
 * piece already has, and no triangle lies back to back with the one across its edge.
 * Positions are keyed to a thousandth, as checkManifold and the orientation test key
 * them. A polygon with nothing sound goes out as it was, and so does every other one.
 * Nothing it changes is cut again, so it can move no other polygon: an edge of the polygon
 * stays an edge, and a diagonal is new, used by the polygon's own two triangles only. */
function unfoldFinished(polys) {
  const fan = (vs) => {
    const t = [];
    for (let i = 2; i < vs.length; i++) t.push([vs[0], vs[i - 1], vs[i]]);
    return t;
  };
  const off = (vs, nn) => {
    for (let i = 2; i < vs.length; i++) {
      const x = V.cross(V.sub(vs[i - 1], vs[0]), V.sub(vs[i], vs[0])), l = Math.sqrt(V.dot(x, x));
      if (l > 1e-12 && V.dot(x, nn) < 0.5 * l) return true;
    }
    return false;
  };
  const todo = [];
  polys.forEach((p, i) => { if (p.verts.length > 3 && off(p.verts, p.plane.n)) todo.push(i); });
  if (!todo.length) return polys;
  /* Only a polygon near one of those can share an edge with it: keyed to a thousandth, a
     shared edge's ends are within a thousandth of the polygon's corners. So the edges are
     tabled for those alone, which on a piece of thousands of polygons is a handful. */
  const box = (vs, m) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const v of vs)
      for (let k = 0; k < 3; k++) {
        if (v[k] - m < b[k]) b[k] = v[k] - m;
        if (v[k] + m > b[k + 3]) b[k + 3] = v[k] + m;
      }
    return b;
  };
  const near = todo.map((i) => box(polys[i].verts, 2e-3));
  const close = (vs) => {
    const b = box(vs, 0);
    return near.some((a) => a[0] <= b[3] && b[0] <= a[3] && a[1] <= b[4] && b[1] <= a[4] &&
                            a[2] <= b[5] && b[2] <= a[5]);
  };
  // every triangle as written, by edge: its unit normal and the polygon it comes from
  const key = (v) => v.map(x => Math.round(x * 1000) / 1000).join(',');
  const ek = (a, b) => { const x = key(a), y = key(b); return x < y ? x + '|' + y : y + '|' + x; };
  const unit = (t) => {
    const x = V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0])), l = Math.sqrt(V.dot(x, x));
    return l < 1e-12 ? null : V.scale(x, 1 / l);
  };
  const back = (a, b) => a && b && V.dot(a, b) < -0.999999;
  const E = new Map();
  const put = (ts, pi) => {
    for (const t of ts) {
      const u = unit(t);
      for (let i = 0; i < 3; i++) {
        const k = ek(t[i], t[(i + 1) % 3]);
        let l = E.get(k);
        if (!l) E.set(k, l = []);
        l.push({ u, pi });
      }
    }
  };
  const drop = (ts, pi) => {
    for (const t of ts)
      for (let i = 0; i < 3; i++) {
        const k = ek(t[i], t[(i + 1) % 3]), l = E.get(k);
        if (l) E.set(k, l.filter((e) => e.pi !== pi));
      }
  };
  polys.forEach((p, pi) => { if (close(p.verts)) put(fan(p.verts), pi); });
  const out = polys.slice();
  for (const pi of todo) {
    const p = polys[pi], vs = p.verts, n = vs.length, nn = p.plane.n, plain = fan(vs);
    const folded = plain.some((t) => {
      for (let i = 0; i < 3; i++) {
        const l = E.get(ek(t[i], t[(i + 1) % 3]));
        if (l && l.length === 2 && back(l[0].u, l[1].u)) return true;
      }
      return false;
    });
    if (!folded) continue;
    drop(plain, pi);
    const at = new Map(vs.map((v, i) => [v, i]));
    const sound = (ts) => {
      for (const t of ts) {
        const x = V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0])), l = Math.sqrt(V.dot(x, x));
        if (l < 1e-9 || V.dot(x, nn) < 0.5 * l) return false;
        const u = V.scale(x, 1 / l);
        for (let i = 0; i < 3; i++) {
          const a = t[i], b = t[(i + 1) % 3], ia = at.get(a), ib = at.get(b);
          const l2 = E.get(ek(a, b)) || [];
          if ((ia + 1) % n === ib || (ib + 1) % n === ia) {
            if (l2.length === 1 && back(u, l2[0].u)) return false;   // folds across its edge
          } else if (key(a) === key(b) || l2.length) return false;     // a diagonal already there
        }
      }
      return true;
    };
    let got = null;
    for (let k = 0; k < n && !got; k++) {
      const r = k ? vs.slice(k).concat(vs.slice(0, k)) : vs;
      if (sound(fan(r))) got = [r];
    }
    if (!got) {
      const m = nn.map(Math.abs);
      const ax = m[0] > m[1] ? (m[0] > m[2] ? 0 : 2) : (m[1] > m[2] ? 1 : 2);
      const proj = vs.map((v, i) => [v[(ax + 1) % 3], v[(ax + 2) % 3], i]);
      const { pts, tris } = earTriangulate(proj);
      if (tris.length === n - 2) {
        // earTriangulate turns them anticlockwise in the projection; the polygon's own way round
        const rev = polyArea2D(proj) < 0;
        const ts = tris.map((e) => (rev ? [e[0], e[2], e[1]] : e).map((j) => vs[pts[j][2]]));
        if (sound(ts)) got = ts;
      }
    }
    if (!got) { put(plain, pi); continue; }
    put([].concat(...got.map(fan)), pi);
    out[pi] = got.map((g) => ({ verts: g, plane: p.plane }));
  }
  const flat = [];
  for (const o of out) if (Array.isArray(o)) flat.push(...o); else flat.push(o);
  return flat;
}

/* The finished piece once more, as the file will have it. stlBinary writes every corner
 * in float32, and polysToTriangles fans each polygon from its first corner. Four kinds
 * of polygon reach the end of the cuts that the mesh's counts pass and the file does not
 * (#117), or that neither passes (#118):
 *
 * - A polygon whose fan from its first corner has a triangle with no area: a mended face
 *   with a dent a micron deep whose first corner is in line with two others it is fanned
 *   to, or a face with a straight run that went out whole. With no area the triangle has
 *   no direction in the mesh, and the counts pass it over, as test/orientation.js does;
 *   float32 moves its corners a hundredth of a micron, which gives it one, and where that
 *   is the face's own direction turned over it lies back to back with the triangles
 *   beside it: a fold in the file. A wall puzzle key
 *   at 39.13 mm (#95) read back with 2 folds in three pieces so, and a 4 x 4 plate at
 *   42 mm with a 6 x 2 magnet over a 3 mm hole under a 3.909 mm head 3.128 deep with 40.
 *   Such a polygon has corners off its straight run, and fanned from one of them, or cut
 *   into ears, every triangle has area.
 * - A polygon that is nothing but a straight run: three or more corners on one line, left
 *   where the weld closed a T-junction ("back to polygons" in healCsgSeams sends one out
 *   as it is). However it is laid out, its triangles have no area. Its corners run from
 *   one end of the line to the other along one side, and straight back along the other;
 *   the polygon across that straight side has the same edge the other way round. So the
 *   corners in between go into that polygon's edge, in order, and the line goes: every
 *   edge it had is still used as often, by that polygon instead, and the surface is the
 *   same surface. On the roof of that magnet pocket, two such slivers lay along one line,
 *   one across the other's side; the one across a real polygon goes first, and then the
 *   other has a real polygon across it too.
 * - A polygon that passes through one corner twice: a face the weld pinched into two
 *   loops that touch at a point. Fanned from its first corner, its triangles span from
 *   one loop into the other, and some turn over. A floor puzzle key at 39.29 mm with
 *   corner pockets and 6.2 x 1.5 mm magnets (#118): a sliver of the pocket's counterbore
 *   wall and a triangle 3 microns across, pinched at one corner, fanned into 3 folds and
 *   2 edges used four times, in the mesh as well as the file. Each loop, wound the face's
 *   way, is a face of its own; split at the corner they share, every edge is used as it
 *   was.
 * - A sliver with area that float32 turns right over: its corners within a few float32
 *   steps of one line, so that rounding them puts its middle corner on the other side.
 *   On a face square to an axis it then lies back to back with the triangles beside it.
 *   A 42 mm dovetail plate with screws under a 4.108 mm head 2.755 deep had one on A1's
 *   floor, 14 mm long and half a nanometre high, and read back with 3 folds. Only one
 *   that folds so is taken: elsewhere float32 turns a sliver at a crease, or tilts it out
 *   of a face that is not square to an axis, and nothing lies back to back with it (444
 *   of 9,398 pieces in 5,726 page designs have one, and that dovetail's alone folds);
 *   those are left as they are, to the byte. Where no layout
 *   holds it, it is a line as float32 sees it, and goes into the polygon across its long
 *   side as a line does (below). And where the polygon across a line (or such a sliver)
 *   that folds the file cannot take its corners, it is carried on, corners and all, into
 *   the polygon across its own long side, where with them in it is itself a line as
 *   float32 sees it, or lies in that polygon's plane. On a magnet pocket's roof in #117's
 *   42 mm family (4 x 2 cells, the head 3.267 deep), a line lay across a sliver 8
 *   nanometres high, and with the line's corner in it every layout of that sliver had a
 *   triangle float32 turns over; both go into the pocket's wall, and A1, which read back
 *   with 3 folds, reads back clean. On a face 2.955 mm up in a 42 mm dovetail plate (a
 *   4.112 mm head), two lines and a sliver lie along one straight run, across a sliver 2
 *   microns high and 23 mm long, whose far corner every short triangle on the run would
 *   reach to and float32 turns over; it goes, with all their corners, into the triangle
 *   beside it in its plane, and A1 and A2 (10 folds and 3) read back clean.
 *
 * So each polygon of those kinds is laid out again, and every polygon its line goes into,
 * from the first of these that is sound: each of its corners in turn, then ears cut in its
 * own plane (as unfoldFinished lays out a fold). Sound means every triangle has area and
 * lies within 60 degrees of the plane, in float64 and in float32 alike; no diagonal is an
 * edge the piece already has or runs between two corners in one thousandth; and no
 * triangle lies back to back with the one across its edge. (A face whose corners leave
 * its plane more steeply than that is laid out to follow them, and then no two of its
 * own triangles may lie back to back either; see below.) A line goes
 * into its polygon, and a pinched polygon is split, only if what comes of it is laid out
 * soundly; otherwise each stays as it was, and so does every other polygon, to the byte:
 * a piece with none of these kinds (or only slivers float32 turns over that fold nothing)
 * is handed back as it came. An edge stays an edge and a
 * diagonal is new, used by its own polygon's two triangles only, and a polygon whose
 * corners have gone into another (a line, a sliver, a loop or polygon carried on) is not
 * written itself, so nothing here can open a hole or use an edge four times. Positions
 * are keyed to a thousandth, as checkManifold and the orientation test key them. Nothing
 * cuts the piece after this. */
function layFinished(polys) {
  const f32 = (v) => [Math.fround(v[0]), Math.fround(v[1]), Math.fround(v[2])];
  /* These three are asked of every polygon of the piece, so in plain arithmetic: on the
     largest piece the page builds (576 cells, 1.6 million triangles) they take about a
     hundredth of the build. */
  // two corners in one thousandth, not side by side: the polygon is pinched there
  const one = (a, b) => Math.round(a[0] * 1000) === Math.round(b[0] * 1000) &&
    Math.round(a[1] * 1000) === Math.round(b[1] * 1000) && Math.round(a[2] * 1000) === Math.round(b[2] * 1000);
  const pinched = (vs) => {
    const n = vs.length;
    if (n < 5) return null;
    for (let i = 0; i < n; i++)
      for (let j = i + 2; j < n; j++) {
        const a = vs[i], b = vs[j];
        if ((i || j !== n - 1) && Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] - b[1]) < 1e-3 &&
            Math.abs(a[2] - b[2]) < 1e-3 && one(a, b)) return [i, j];
      }
    return null;
  };
  // does the fan from the first corner have a triangle with no area (healCsgSeams' sound test)?
  const flat = (vs) => {
    const a = vs[0];
    for (let i = 2; i < vs.length; i++) {
      const b = vs[i - 1], c = vs[i];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2];
      const x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx;
      if (x * x + y * y + z * z < 1e-18) return true;
    }
    return false;
  };
  // does float32, as stlBinary writes the corners, turn a triangle of that fan against the plane?
  const fr = Math.fround;
  const turned = (vs, nn) => {
    const a = vs[0], ax = fr(a[0]), ay = fr(a[1]), az = fr(a[2]);
    for (let i = 2; i < vs.length; i++) {
      const b = vs[i - 1], c = vs[i];
      const ux = fr(b[0]) - ax, uy = fr(b[1]) - ay, uz = fr(b[2]) - az;
      const wx = fr(c[0]) - ax, wy = fr(c[1]) - ay, wz = fr(c[2]) - az;
      if ((uy * wz - uz * wy) * nn[0] + (uz * wx - ux * wz) * nn[1] + (ux * wy - uy * wx) * nn[2] < 0) return true;
    }
    return false;
  };
  const todo = [], sliver = new Set();
  polys.forEach((p, i) => {
    if (flat(p.verts) || pinched(p.verts)) todo.push(i);
    else if (turned(p.verts, p.plane.n)) { todo.push(i); sliver.add(i); }
  });
  if (!todo.length) return polys;

  const key = (v) => v.map((x) => Math.round(x * 1000) / 1000).join(',');
  const ek = (a, b) => { const x = key(a), y = key(b); return x < y ? x + '|' + y : y + '|' + x; };
  const fan = (vs) => {
    const t = [];
    for (let i = 2; i < vs.length; i++) t.push([vs[0], vs[i - 1], vs[i]]);
    return t;
  };
  const unit = (t) => {
    const x = V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0])), l = Math.sqrt(V.dot(x, x));
    return l < 1e-12 ? null : V.scale(x, 1 / l);
  };
  const back = (a, b) => a && b && V.dot(a, b) < -0.999999;
  /* A record for each polygon tabled: its corners, plane and the triangles it is written
     as. Only a polygon with a corner near one being laid out can share an edge with it
     (keyed to a thousandth, a shared edge's ends are within a thousandth of its corners),
     so the edges are tabled for those alone: a pass over every corner of the piece, asking
     whether it lies in a half-millimetre cell that the polygons in question reach. Once
     for all of them, and once for each round of lines below. A polygon carried on (below)
     is tabled round from an index of every corner by cell instead, made the first time
     one is: a pass over the piece for each would cost the square of its cells on a big
     plate that carries on every few cells. */
  const recs = new Array(polys.length);
  const rec = (i) => recs[i] || (recs[i] = { verts: polys[i].verts, plane: polys[i].plane, tris: null });
  const box = (vs, m) => {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const v of vs)
      for (let k = 0; k < 3; k++) {
        if (v[k] - m < b[k]) b[k] = v[k] - m;
        if (v[k] + m > b[k + 3]) b[k + 3] = v[k] + m;
      }
    return b;
  };
  // edge -> the triangles on it: their unit normals, float64 and as written, whose, and the corner it leaves
  const E = new Map();
  const put = (r) => {
    for (const t of r.tris) {
      const u = unit(t), w = unit(t.map(f32));
      for (let i = 0; i < 3; i++) {
        const k = ek(t[i], t[(i + 1) % 3]);
        let l = E.get(k);
        if (!l) E.set(k, l = []);
        l.push({ u, w, r, t, from: key(t[i]) });
      }
    }
  };
  const drop = (r) => {
    for (const t of r.tris)
      for (let i = 0; i < 3; i++) {
        const k = ek(t[i], t[(i + 1) % 3]), l = E.get(k);
        if (l) E.set(k, l.filter((e) => e.r !== r));
      }
  };
  const CELL = 0.5, hash = (x, y, z) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  let cells = null;   // cell -> the polygons with a corner in it, made the first time a polygon is carried on
  const cover = (list, deep) => {
    if (!list.length) return;
    const hot = new Set();
    for (const vs of list) {
      const b = box(vs, 2e-3).map((x) => Math.floor(x / CELL));
      for (let x = b[0]; x <= b[3]; x++)
        for (let y = b[1]; y <= b[4]; y++)
          for (let z = b[2]; z <= b[5]; z++) hot.add(hash(x, y, z));
    }
    if (deep) {   // the same polygons as the pass below, in the same order, from the index
      if (!cells) {
        cells = new Map();
        polys.forEach((p, i) => {
          for (const v of p.verts) {
            const h = hash(Math.floor(v[0] / CELL), Math.floor(v[1] / CELL), Math.floor(v[2] / CELL)), l = cells.get(h);
            if (!l) cells.set(h, [i]); else if (l[l.length - 1] !== i) l.push(i);
          }
        });
      }
      const want = new Set();
      for (const h of hot) {
        const l = cells.get(h);
        if (l) for (const i of l) if (!(recs[i] && recs[i].tris)) want.add(i);
      }
      for (const i of [...want].sort((x, y) => x - y)) { const r = rec(i); r.tris = fan(r.verts); put(r); }
      return;
    }
    polys.forEach((p, i) => {
      if (recs[i] && recs[i].tris) return;
      for (const v of p.verts)
        if (hot.has(hash(Math.floor(v[0] / CELL), Math.floor(v[1] / CELL), Math.floor(v[2] / CELL)))) {
          const r = rec(i);
          r.tris = fan(r.verts); put(r);
          return;
        }
    });
  };
  cover(todo.map((i) => polys[i].verts));
  // a triangle of r, as written, back to back with the one across an edge of it: a fold in the file
  const folds = (r) => r.tris.some((t) => {
    const w = unit(t.map(f32));
    if (!w) return false;
    for (let i = 0; i < 3; i++) {
      const l = E.get(ek(t[i], t[(i + 1) % 3])) || [];
      if (l.length === 2 && back(w, (l[0].t === t ? l[1] : l[0]).w)) return true;
    }
    return false;
  });
  /* A sliver float32 turns over goes on only where that folds the file. Elsewhere such a
     sliver stands at a crease or tilts out of a face that is not square to an axis, and
     nothing lies back to back with it; it is left as it was, to the byte. */
  for (const i of sliver)
    if (folds(rec(i))) rec(i).sliver = true;
    else todo.splice(todo.indexOf(i), 1);
  if (!todo.length) return polys;

  // the first sound layout of corners `vs` on plane normal `nn`: triangles, or null
  const sound = (ts, vs, nn, steep) => {
    const n = vs.length, at = new Map(vs.map((v, i) => [v, i])), own = new Map();
    for (const t of ts) {
      const x = V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0])), l = Math.sqrt(V.dot(x, x));
      if (l < 1e-9 || V.dot(x, nn) < (steep ? 1e-12 : 0.5) * l) return false;
      const u = V.scale(x, 1 / l), w = unit(t.map(f32));
      if (!w || V.dot(w, steep ? u : nn) < 0.5) return false;   // as written
      for (let i = 0; i < 3; i++) {
        const a = t[i], b = t[(i + 1) % 3], ia = at.get(a), ib = at.get(b);
        const l2 = E.get(ek(a, b)) || [];
        if ((ia + 1) % n === ib || (ib + 1) % n === ia) {
          // folds across its edge (a triangle there with no area has no direction to fold by)
          if (l2.length === 1 && l2[0].u && (back(u, l2[0].u) || back(w, l2[0].w))) return false;
        } else if (key(a) === key(b) || l2.length) return false;                          // a diagonal already there
        else if (steep) {   // its own diagonal: the two triangles on it, standing off, not back to back
          const k = ek(a, b), o = own.get(k);
          if (o && (back(u, o.u) || back(w, o.w))) return false;
          own.set(k, { u, w });
        }
      }
    }
    return true;
  };
  const layout = (vs, nn, steep) => {
    const n = vs.length;
    for (let k = 0; k < n; k++) {
      const ts = fan(k ? vs.slice(k).concat(vs.slice(0, k)) : vs);
      if (sound(ts, vs, nn, steep)) return ts;
    }
    const m = nn.map(Math.abs);
    const ax = m[0] > m[1] ? (m[0] > m[2] ? 0 : 2) : (m[1] > m[2] ? 1 : 2);
    const proj = vs.map((v, i) => [v[(ax + 1) % 3], v[(ax + 2) % 3], i]);
    const { pts, tris } = earTriangulate(proj);
    if (tris.length !== n - 2) return null;
    // earTriangulate turns them anticlockwise in the projection; the polygon's own way round
    const rev = polyArea2D(proj) < 0;
    const ts = tris.map((e) => (rev ? [e[0], e[2], e[1]] : e).map((j) => vs[pts[j][2]]));
    return sound(ts, vs, nn, steep) ? ts : null;
  };
  // lay record r out again on corners vs; false, and r as it was, where nothing is sound
  const relay = (r, vs, steep) => {
    drop(r);
    const ts = layout(vs, r.plane.n) || (steep ? layout(vs, r.plane.n, true) : null);
    if (ts) { r.verts = vs; r.tris = ts; r.laid = true; }
    put(r);
    return !!ts;
  };
  // Newell's normal of a loop of corners, against the plane's
  const facing = (vs, nn) => {
    const m = [0, 0, 0];
    for (let i = 0; i < vs.length; i++) {
      const a = vs[i], b = vs[(i + 1) % vs.length];
      m[0] += (a[1] - b[1]) * (a[2] + b[2]); m[1] += (a[2] - b[2]) * (a[0] + b[0]); m[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return V.dot(m, nn) > 0;
  };

  // a pinched polygon: its loops, each a record of its own where every one lays out soundly
  for (const i of todo) {
    const r = rec(i);
    if (!pinched(r.verts)) continue;
    const loops = [], stack = [r.verts];
    while (stack.length) {
      const vs = stack.pop(), p = pinched(vs);
      if (!p) { loops.push(vs); continue; }
      const [a, b] = p;
      stack.push(vs.slice(a, b), vs.slice(b).concat(vs.slice(0, a)));
    }
    if (loops.some((vs) => vs.length < 3 || !facing(vs, r.plane.n))) continue;
    drop(r);
    const made = [];
    for (const vs of loops) {
      const q = { verts: vs, plane: r.plane, tris: [] };
      const ts = layout(vs, r.plane.n);
      if (!ts) break;
      q.tris = ts; q.laid = true; put(q); made.push(q);
    }
    if (made.length < loops.length) { for (const q of made) drop(q); put(r); continue; }
    r.gone = true; r.loops = made;
  }

  /* The rest but lines: laid out again from a sound corner or in ears, where one is sound.
     Where none is, a face's corners can leave its plane more steeply than 60 degrees: a
     wall's foot kinked 2 microns across itself, which every triangle on that kink stands
     off the wall to follow. Then a layout is taken whose triangles have area and face the
     face's side, each as written within 60 degrees of its own direction, and no two of
     them back to back across a diagonal of its own (each may stand almost square to the
     plane, so two on one diagonal can fold where two within 60 degrees of it cannot):
     a triangle that stands off where the face does, in place of one with no direction at
     all. */
  const area = (t) => V.len(V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0])));
  const isLine = (vs) => fan(vs).every((t) => area(t) < 1e-9);
  for (const i of todo) {
    const r = rec(i);
    if (r.gone || isLine(r.verts) || pinched(r.verts)) continue;
    relay(r, r.verts, true);
  }

  /* A line: its corners in order along it, from one end to the other on one side and
     straight back on the other. Its corners in between go into the edge of the polygon
     across that straight side, where that polygon is real and alone there. That polygon
     has the edge the other way round, or the same way where the line is turned over
     against every polygon beside it (each of its edges wound the same way twice): a line
     has no area, and so no way round of its own, and its corners go in in the order that
     polygon runs. Taken over and over, since a line across another line's side goes only
     once that one has gone.
     A sliver that folds the file and that no layout holds is taken as a line too, where
     it is one as float32 sees it: every corner within 2^-20 of its largest coordinate (8
     to 16 float32 steps there) of the line through its farthest two. It has area, and a
     way round of its own, so the polygon across must run the edge the other way. And
     where the polygon across a line (or such a sliver) that folds the file cannot take its
     corners, it is carried on, corners and all, into the polygon across its own straight
     side, where it is itself a line as float32 sees it, or lies in that polygon's plane
     (then the two are the same ground, laid out as one); up to three times, each laid out
     soundly or not at all. */
  // a line's straight side, from e back to s, and the polygon across it, alone there; or null
  const across = (r, vs) => {
    const n = vs.length;
    if (new Set(vs.map(key)).size < n) return null;
    let p = 0, q = 1, far = -1;
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++) {
        const d = V.len(V.sub(vs[a], vs[b]));
        if (d > far) { far = d; p = a; q = b; }
      }
    let s, e;
    if ((q + 1) % n === p) { s = p; e = q; } else if ((p + 1) % n === q) { s = q; e = p; } else return null;
    const run = [];   // the side with corners in between, from s to e, in order along the line
    for (let k = s; ; k = (k + 1) % n) { run.push(vs[k]); if (k === e) break; }
    const d = V.sub(vs[e], vs[s]), along = (v) => V.dot(V.sub(v, vs[s]), d);
    if (run.some((v, k) => k && along(v) <= along(run[k - 1]))) return null;
    const all = E.get(ek(vs[e], vs[s])) || [], on = all.filter((x) => x.r !== r);
    if (all.length !== 2 || on.length !== 1) return null;
    const o = on[0].r;
    if (o.gone || isLine(o.verts) || pinched(o.verts)) return null;
    return { s, e, run, o, turned: on[0].from === key(vs[e]) };
  };
  /* a line as float32 sees it: every corner within 2^-20 of the largest coordinate of the line through the farthest
     two (8 to 16 float32 steps along the largest axis, more along an axis whose coordinates are smaller: about 72 nm
     at 75 mm, 1 micron on a 1,008 mm plate; sound() still holds whatever comes of it) */
  const thin = (vs) => {
    let p = 0, q = 1, far = -1, big = 0;
    for (let a = 0; a < vs.length; a++) {
      big = Math.max(big, Math.abs(vs[a][0]), Math.abs(vs[a][1]), Math.abs(vs[a][2]));
      for (let b = a + 1; b < vs.length; b++) {
        const d = V.len(V.sub(vs[a], vs[b]));
        if (d > far) { far = d; p = a; q = b; }
      }
    }
    const d = V.sub(vs[q], vs[p]), tol = big * 2 ** -20 * far;
    return vs.every((v) => V.len(V.cross(V.sub(v, vs[p]), d)) <= tol);
  };
  // put the corners in between of record r (corners vs) into the polygon across its straight side
  const into = (r, vs, depth) => {
    if (depth) cover([vs], true);
    const a = across(r, vs);
    if (!a) return false;
    const { s, e, run, o, turned: rev } = a, ov = o.verts, m = ov.length, ks = key(vs[s]), ke = key(vs[e]);
    // carried on (below), a polygon goes only where it is a line as float32 sees it, or in the plane of the one across
    if (depth && !thin(vs) && !(V.dot(r.plane.n, o.plane.n) > 1 - 1e-12 && Math.abs(r.plane.w - o.plane.w) < 1e-9))
      return false;
    // turned over: a line, each edge of its run used by one polygon beside it, the same way
    if (rev && (!isLine(vs) || run.some((v, k) => {
      if (!k) return false;
      const l = (E.get(ek(run[k - 1], v)) || []).filter((x) => x.r !== r);
      return l.length !== 1 || l[0].from !== key(run[k - 1]);
    }))) return false;
    const [ka, kb] = rev ? [ke, ks] : [ks, ke];
    let j = 0;
    while (j < m && !(key(ov[j]) === ka && key(ov[(j + 1) % m]) === kb)) j++;
    if (j === m) return false;
    const mid = rev ? run.slice(1, -1).reverse() : run.slice(1, -1), okeys = new Set(ov.map(key));
    if (mid.some((v) => okeys.has(key(v)))) return false;
    const nv = ov.slice(0, j + 1).concat(mid, ov.slice(j + 1)), bad = depth || folds(r);
    drop(r);
    if (depth) cover([ov], true);
    if (relay(o, nv) || (bad && depth < 3 && into(o, nv, depth + 1))) { r.gone = true; return true; }
    put(r);
    return false;
  };
  for (let moved = true; moved;) {
    moved = false;
    const lines = todo.map(rec).filter((r) => !r.gone &&
      (isLine(r.verts) || (r.sliver && !r.laid && !pinched(r.verts) && thin(r.verts))));
    cover(lines.map((r) => across(r, r.verts)).filter(Boolean).map((a) => a.o.verts));
    for (const r of lines) if (!r.gone && into(r, r.verts, 0)) moved = true;
  }

  // a fan from one corner goes out as the polygon turned to start there, ears as triangles
  const out = [];
  const emit = (r) => {
    const t = r.tris, vs = r.verts, n = vs.length, k = vs.indexOf(t[0][0]);
    if (k >= 0 && t.length === n - 2 &&
        t.every((x, i) => x[0] === vs[k] && x[1] === vs[(k + i + 1) % n] && x[2] === vs[(k + i + 2) % n]))
      out.push({ verts: k ? vs.slice(k).concat(vs.slice(0, k)) : vs, plane: r.plane });
    else for (const x of t) out.push({ verts: x, plane: r.plane });
  };
  polys.forEach((p, i) => {
    const r = recs[i];
    if (!r) out.push(p);
    else if (r.loops) { for (const q of r.loops) if (!q.gone) emit(q); }   // a loop carried on is in the polygon it went into
    else if (r.gone) return;
    else if (r.laid) emit(r);
    else out.push(p);
  });
  return out;
}

// ---------- STL ----------
function polysToTriangles(polys) {
  const tris = [];
  for (const p of polys) {
    for (let i = 2; i < p.verts.length; i++) tris.push([p.verts[0], p.verts[i-1], p.verts[i]]);
  }
  return tris;
}
function stlBinary(polys, name) {
  const tris = polysToTriangles(polys);
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const dv = new DataView(buf);
  const header = (name || 'gridfinity').slice(0, 79);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, tris.length, true);
  let o = 84;
  for (const t of tris) {
    const n = V.unit(V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0])));
    dv.setFloat32(o, n[0], true); dv.setFloat32(o+4, n[1], true); dv.setFloat32(o+8, n[2], true); o += 12;
    for (const v of t) { dv.setFloat32(o, v[0], true); dv.setFloat32(o+4, v[1], true); dv.setFloat32(o+8, v[2], true); o += 12; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return buf;
}

// manifold sanity: every edge shared by exactly 2 triangles (within rounding)
function checkManifold(polys) {
  const tris = polysToTriangles(polys);
  const key = (v) => v.map(x => Math.round(x * 1000) / 1000).join(',');
  const edges = new Map();
  for (const t of tris) {
    for (let i = 0; i < 3; i++) {
      const a = key(t[i]), b = key(t[(i+1)%3]);
      const k = a < b ? a + '|' + b : b + '|' + a;
      edges.set(k, (edges.get(k) || 0) + 1);
    }
  }
  let bad = 0;
  for (const c of edges.values()) if (c !== 2) bad++;
  return { edges: edges.size, bad, tris: tris.length };
}

/* How many edges of a mesh are open: used by an odd number of its triangles, which is a
   gap in the surface. The page asks this of every piece it builds, and asks it rather than
   checkManifold, which counts every edge not used exactly twice: a plate with corner
   pockets has dozens used four times by design, where the bosses of neighbouring cells
   abut (test/plate-audit.js quarantines them by name), and a warning on those would be on
   every such plate. An edge used four times is two closed shells touching; an edge used
   once or three times is a hole.

   The edges are keyed exactly as checkManifold keys them, each point to a thousandth, so
   the two agree on which edges there are. It is a few times quicker, since it runs on
   every piece the page builds: each point is welded to a number once, and each edge is
   keyed by its two numbers rather than by a string of six. Two numbers share a key only
   past 2^26 points, about 80 times the most a piece the page builds can have (576 cells,
   about 1,500 points a cell with corner pockets, magnets and screws).

   And only a polygon's outline is walked. polysToTriangles fans each polygon from its
   first point, so every diagonal of the fan is used by the two triangles either side of
   it and every side of the outline by one: the diagonals never change whether an edge is
   used an odd number of times, welded points or not, so a set that each side of an
   outline goes in and out of ends up holding exactly the open edges. A polygon of fewer
   than three points has no triangle, and no edge. */
function openEdges(polys) {
  const ids = new Map();
  const id = (v) => {
    const k = Math.round(v[0] * 1000) + ',' + Math.round(v[1] * 1000) + ',' + Math.round(v[2] * 1000);
    let i = ids.get(k);
    if (i === undefined) { i = ids.size; ids.set(k, i); }
    return i;
  };
  const odd = new Set();
  for (const p of polys) {
    const n = p.verts.length;
    if (n < 3) continue;
    const ix = p.verts.map(id);
    for (let i = 0; i < n; i++) {
      const a = ix[i], b = ix[(i + 1) % n];
      const k = a < b ? a * 67108864 + b : b * 67108864 + a;
      if (odd.has(k)) odd.delete(k); else odd.add(k);
    }
  }
  return odd.size;
}

// ---------- connector fit sample ----------
/* Small test strip: N tile pairs with graduated clearance + one key (keyed types).
   Tiles are plain rounded slabs (fast print) with the joint on the mating edges.
 *
 * The whole value of this file is that you print it, press the joint together and
 * believe the answer, so it has to present the joint the design actually builds — the
 * same housing, the same clearance, the same loose part. `joint` carries that decision
 * in from src/ui.js activeJoint; it is not re-derived here, because re-deriving it is
 * exactly what went wrong. This function used to answer every top-inserted
 * configuration with the bottom recess: for an H-clip, and for a wall-housed bowtie or
 * puzzle key, the coupon offered a pocket open at the underside 2.3 mm deep taking a
 * 2.15 mm key, while the plate has a cup open at the top 1.4 mm deep taking a 1.85 mm
 * one. Nothing on the page said so, and the joint it tested was one you were not
 * building.
 *
 * `joint.kind` names the housing for every connector, `joint.part` is present only for
 * the ones that ship a loose part, and `joint.clrMax`, where there is one, is the
 * slackest this joint's clearance can be set to.
 */
/* Which housing a configuration uses. Pure, so it lives here rather than in the UI:
   the coupon, the plate and the audit all have to agree, and the last three bugs in
   this area were each two places answering this independently. src/ui.js reads it
   through activeJoint, which adds the parts the UI alone knows. */
function jointKind(connector, keyMount, keyInsert) {
  const KEYS = ['bowtie', 'puzzlekey', 'snap'];
  const inWall = connector === 'hclip' || (KEYS.includes(connector) && keyMount === 'wall');
  if (connector === 'snap' && keyInsert === 'top') return 'snaptop';
  if (inWall && keyInsert === 'top') return 'cup';
  return KEYS.includes(connector) || connector === 'hclip' ? 'recess' : connector;
}

function buildFitSample(cfg, H, joint) {
  H = H || 4.25;
  /* From 0.05 under the joint's clearance to 0.1 over, and no further than the joint is
     allowed to go. At the top of the range the two slack pairs were clearances the field
     refuses — a dovetail at 0.25 printed a 0.35 pair, which tells you to set a number the
     page will not take — so the four slide down until the slackest is the ceiling. Slid,
     not cut off: four pairs at four fits still answers the question; three at one does not. */
  const most = joint.clrMax ?? Infinity;
  const slide = Math.max(0, joint.clr + 0.1 - most);
  const clrs = [-0.05, 0, 0.05, 0.1].map(d => Math.min(most, Math.max(0.02, joint.clr + d - slide)));
  /* 10 deep, not 8. A top-inserted cup's outer wall stands 0.6 further into the tile than
     the key it houses, and the full-size key is 14 long, so on an 8 mm tile the wall
     landed 0.25 mm from the back edge — inside the tile's own corner arc. That printed a
     paper-thin back wall, and it left three boundary edges where the cutter grazed the
     arc. The coupon has to have room for the deepest housing it can be asked to present. */
  const tileW = 18, tileD = 10, gapX = 7, seamGap = 1.2;
  const polys = [];
  const rounded = (x0, y0, w, d) => {
    const r = 1.6, pts = [];
    const cs = [[x0+r, y0+r, 180], [x0+w-r, y0+r, 270], [x0+w-r, y0+d-r, 0], [x0+r, y0+d-r, 90]];
    for (const [ccx, ccy, a0] of cs)
      for (let k = 0; k <= 5; k++) {
        const a = (a0 + 90*k/5) * Math.PI/180;
        pts.push([ccx + r*Math.cos(a), ccy + r*Math.sin(a)]);
      }
    return pts;
  };
  clrs.forEach((clr, i) => {
    const x0 = i * (tileW + gapX);
    // pair: tile A below (y<0 side), tile B above; seam at y=0
    for (const side of [-1, 1]) {
      const y0 = side < 0 ? -seamGap/2 - tileD : seamGap/2;
      let tile = extrudePoly(rounded(x0, y0, tileW, tileD), 0, H);
      const edge = side < 0 ? '+y' : '-y';
      const e = side < 0 ? -seamGap/2 : seamGap/2;
      const s = x0 + tileW/2;
      let cuts = [], adds = [];
      if (joint.part) {
        const op = keySiteOps(joint.kind, joint.shape, joint.prm, clr, edge, e, s, H);
        /* Held back rather than pushed in here: the housing stands in the cavity the cut
           makes, so it must not be part of the solid the cut is taken out of. The clip it
           replaces did not care, because a clip took no solid as an argument. */
        cuts = op.cut; adds = op.add;
      } else if (joint.kind === 'puzzle') {
        /* Against the floor pad the plate actually built, not against the tile height.
           The cavity was cut to H - 1.2 and the tab raised to min(2.0, H - 1.4), which
           on a 6.85 mm plate is a 5.65 mm cavity over a 2.0 mm tab — a joint engaging
           over 1.95 mm on the plate and over whatever the tile happened to be here. */
        if (side > 0) cuts = cuts.concat(extrudePoly(
          puzzleShape(edge, e, s, cfg.puzzle, clr, true), -0.5, Math.max(1.2, joint.pad - 0.4)));
        else for (const p of extrudePoly(puzzleShape(edge, e, s, cfg.puzzle, 0, false),
                                         0, Math.max(1.2, joint.pad - 0.65))) tile.push(p);
      } else if (joint.kind === 'dovetail') {
        const t = cfg.tab;
        if (side > 0) {
          const nWr = t.wr + 2*clr, nWt = t.wt + 2*clr, nDp = t.dp + clr;
          const g = 1;
          cuts = cuts.concat(extrudePoly(
            [[s - nWr/2, e - 1], [s - nWt/2, e + nDp], [s + nWt/2, e + nDp], [s + nWr/2, e - 1]],
            -0.5, Math.min(t.h + 0.2, H - 0.8)));
        } else {
          /* The 0.6 mm root here is 0.8 on the plate's tabs. Left alone deliberately:
             the root runs backwards from the seam into the tile's own body, 8 mm of
             solid either way, so the two produce the same printed part and no
             measurement can tell them apart. Changing it would be an edit nothing can
             check. */
          for (const p of extrudePoly(tabFootprint('+y', e, s, t.wr, t.wt, t.dp, 0.6), 0, t.h))
            tile.push(p);
        }
      }
      if (cuts.length) tile = csgSubtract(tile, cuts);
      for (const p of adds) tile.push(p);
      for (const p of clampZ(tile, 0)) polys.push(p);
    }
  });
  /* One loose part alongside — the very part the download ships, not a second
     construction of it. It used to be built here from the key parameters, and for a
     top-inserted H-clip that came out 2.15 mm tall against the download's 1.85. */
  if (joint.part) {
    const kx = clrs.length * (tileW + gapX) + 4;
    for (const p of joint.part)
      polys.push({ verts: p.verts.map(v => [v[0] + kx, v[1], v[2]]), plane: p.plane });
  }
  return { polys, clrs };
}

// ---------- 3MF export ----------
/* A part's name goes into an attribute, so every character XML reads as markup is written
   as its entity. The names today are piece ids and type keys with none of these in them,
   but typed text may reach them later, and a quote in one would end the attribute early
   and hand the rest of the name to the slicer as markup. test/plate-files.js reads the
   names back out of the model.
   Tab, newline and return go as character references too: written raw, a parser reads
   each one in an attribute as a space. The other control characters, U+FFFE, U+FFFF and
   half a surrogate pair are not characters XML has at all, raw or as a reference, and
   one of them makes the whole file unreadable, so they are dropped first. */
const XML_ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
                     '\t': '&#9;', '\n': '&#10;', '\r': '&#13;' };
const xmlAttr = (s) => String(s)
  .replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/[&<>"'\t\n\r]/g, (c) => XML_ENTITY[c]);
/* items: [{name, polys, tx, ty, tz, rot}] rot in {0,90}. Returns {model, contentTypes, rels} XML strings.
   Each part is turned about its own origin and then moved by (tx, ty, tz), so (tx, ty) is
   where the origin goes, not where the part's corner goes: a caller with a rectangle to
   fill works out the offset from the part's box, as platePolysAndItems in src/ui.js does. */
function build3mfXML(items, opts) {
  opts = opts || {};
  let objs = '', builds = '';
  items.forEach((it, idx) => {
    const id = idx + 1;
    const vmap = new Map(); const verts = []; const tris = [];
    const key = (v) => (Math.round(v[0]*1000)/1000) + ',' + (Math.round(v[1]*1000)/1000) + ',' + (Math.round(v[2]*1000)/1000);
    const vidx = (v) => {
      const k = key(v);
      let i = vmap.get(k);
      if (i === undefined) { i = verts.length; vmap.set(k, i); verts.push(v); }
      return i;
    };
    for (const p of it.polys)
      for (let i = 2; i < p.verts.length; i++)
        tris.push([vidx(p.verts[0]), vidx(p.verts[i-1]), vidx(p.verts[i])]);
    objs += `<object id="${id}" type="model" name="${xmlAttr(it.name)}"><mesh><vertices>` +
      verts.map(v => `<vertex x="${v[0].toFixed(3)}" y="${v[1].toFixed(3)}" z="${v[2].toFixed(3)}"/>`).join('') +
      `</vertices><triangles>` +
      tris.map(t => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('') +
      `</triangles></mesh></object>`;
    // row-major 4x3: rotation about z then translate
    const c = it.rot === 90 ? 0 : 1, s = it.rot === 90 ? 1 : 0;
    const T = `${c} ${s} 0 ${-s} ${c} 0 0 0 1 ${(it.tx||0).toFixed(3)} ${(it.ty||0).toFixed(3)} ${(it.tz||0).toFixed(3)}`;
    builds += `<item objectid="${id}" transform="${T}"/>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">` +
    (opts.application ? `<metadata name="Application">${xmlAttr(opts.application)}</metadata>` : '') +
    `<resources>${objs}</resources><build>${builds}</build></model>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>` +
    (opts.configType ? `<Default Extension="config" ContentType="application/xml"/>` : '') + `</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Target="/3D/3dmodel.model" Id="rel0" ` +
    `Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  return { model, contentTypes, rels };
}

// ---------- STEP ----------
/* A STEP file for editing in CAD (#25): ISO 10303-21, AP214, a boundary representation
 * built from the mesh the engines make. What a CAD program receives, and why:
 *
 * - Points, edges and faces are shared, so each solid is one closed shell that a kernel
 *   reads as a solid, not a heap of triangles.
 * - Neighbouring faces on one plane are merged into one face, with inner loops where the
 *   flat region has holes in it, and a point left in the middle of a straight edge is
 *   taken out. So a floor, a wall or the top of a plate arrives as one face you can
 *   select and sketch on. Curved surfaces stay faceted: the engines build them from
 *   facets, and nothing here pretends they were cylinders.
 * - The engines build a part from closed shells that overlap (docs/ENGINE.md section 1),
 *   which a slicer fuses and a CAD program does not. stepSolids unions them here, for the
 *   file only: the BSP from csgSubtract, each shell's surface clipped against every shell
 *   it overlaps, the seams mended by healCsgSeams as every cut is. The union is checked
 *   before it is used, and where it does not come out as closed solids with the volume
 *   it should have, the part goes out as one solid per shell instead and `fused` says so,
 *   so the page can tell you to combine the bodies in your CAD. Nothing open is written:
 *   a part whose own shells are not closed throws.
 *
 * test/step-check.js reads the files back without a kernel; the OpenCascade validation
 * is in the report on #25.
 */
const STEP_WELD = 1000;   // points keyed to a thousandth of a mm, as openEdges keys them
const STEP_FLAT = 1e-6;   // a point this close to a plane is on it (measured gap: 1e-12 to 1e-3)
const STEP_EK = 67108864; // edge keys: two point ids in one number, as openEdges makes them
/* The most polygons a part may have for its shells to be unioned. A 6 x 4 bin with 558
   hex holes is 50,604 and unions in about 4 s; a 7 x 9 bin of AAA holes is 207,684 and
   took 10 s to fail, a 9 x 8.5 one 48 s. Past this a part goes out one solid per shell. */
const STEP_UNION_MAX = 60000;

// a face's plane from its corners (Newell's normal, through their average); null if it has no area
function stepPlane(P, loop) {
  const m = [0, 0, 0], c = [0, 0, 0], n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = P[loop[i]], b = P[loop[(i + 1) % n]];
    m[0] += (a[1] - b[1]) * (a[2] + b[2]); m[1] += (a[2] - b[2]) * (a[0] + b[0]); m[2] += (a[0] - b[0]) * (a[1] + b[1]);
    c[0] += a[0] / n; c[1] += a[1] / n; c[2] += a[2] / n;
  }
  const l = V.len(m);
  if (l < 1e-12) return null;
  const u = V.scale(m, 1 / l);
  return { n: u, w: V.dot(u, c), area: l / 2 };
}
const stepOnPlane = (P, loop, pl) => loop.every((i) => Math.abs(V.dot(pl.n, P[i]) - pl.w) <= STEP_FLAT);

/* The mesh as welded points and planar faces. A polygon whose corners do not lie on one
   plane, which a weld can leave, is fanned from its average into triangles, which do. */
function stepFaces(polys) {
  const ids = new Map(), P = [];
  const id = (v) => {
    const k = Math.round(v[0] * STEP_WELD) + ',' + Math.round(v[1] * STEP_WELD) + ',' + Math.round(v[2] * STEP_WELD);
    let i = ids.get(k);
    if (i === undefined) { i = P.length; ids.set(k, i); P.push(v); }
    return i;
  };
  const faces = [];
  let bad = 0;
  const add = (loop) => {
    const pl = stepPlane(P, loop);
    if (!pl) { bad++; return; }
    faces.push({ loop, n: pl.n, w: pl.w });
  };
  for (const p of polys) {
    const loop = [];
    for (const v of p.verts) { const i = id(v); if (loop[loop.length - 1] !== i) loop.push(i); }
    while (loop.length > 1 && loop[0] === loop[loop.length - 1]) loop.pop();
    if (loop.length < 3) continue;
    // a loop that retraces every edge it has encloses nothing (healCsgSeams' test)
    const seen = new Map();
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length], k = a < b ? a * STEP_EK + b : b * STEP_EK + a;
      seen.set(k, (seen.get(k) || 0) + 1);
    }
    if ([...seen.values()].every((c) => c % 2 === 0)) continue;
    const pl = stepPlane(P, loop);
    if (pl && stepOnPlane(P, loop, pl)) { faces.push({ loop, n: pl.n, w: pl.w }); continue; }
    const c = [0, 0, 0];
    for (const i of loop) { c[0] += P[i][0] / loop.length; c[1] += P[i][1] / loop.length; c[2] += P[i][2] / loop.length; }
    const ci = id(c);
    for (let i = 0; i < loop.length; i++) add([loop[i], loop[(i + 1) % loop.length], ci]);
  }
  if (P.length >= STEP_EK) throw new Error('stepFaces: too many points for the edge key');
  return { P, faces, bad };
}

/* Each face's neighbour across each of its edges, and the closed shells the faces make.
   An edge must be used as often one way as the other: once each way is the usual case,
   and an edge where two shells touch (used twice each way) is paired round the edge, each
   face with the next one on its own solid's side. Anything else is a hole or a face wound
   the wrong way, and the answer is null: such a mesh has no closed shell to write. */
function stepShells(P, faces) {
  const uses = new Map();
  faces.forEach((f, fi) => {
    const L = f.loop, n = L.length;
    f.nb = new Array(n);
    for (let k = 0; k < n; k++) {
      const a = L[k], b = L[(k + 1) % n], key = a < b ? a * STEP_EK + b : b * STEP_EK + a;
      let u = uses.get(key);
      if (!u) { u = []; uses.set(key, u); }
      u.push({ f: fi, k, fw: a < b });
    }
  });
  const par = faces.map((_, i) => i);
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const join = (x, y) => {
    faces[x.f].nb[x.k] = y.f; faces[y.f].nb[y.k] = x.f;
    const a = find(x.f), b = find(y.f); if (a !== b) par[a] = b;
  };
  for (const [key, u] of uses) {
    const fw = u.filter((h) => h.fw), bw = u.filter((h) => !h.fw);
    if (fw.length !== bw.length) return null;
    if (fw.length === 1) { if (fw[0].f === bw[0].f) return null; join(fw[0], bw[0]); continue; }
    // round the edge: sort the faces by the direction each leaves the edge in
    const a = Math.floor(key / STEP_EK), b = key - a * STEP_EK;
    const e = V.unit(V.sub(P[b], P[a]));
    const t = Math.abs(e[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const s = V.unit(V.cross(e, t)), r = V.cross(e, s);
    const all = u.map((h) => {
      const n = faces[h.f].n, d = V.cross(n, h.fw ? e : V.scale(e, -1));   // into the face
      const ang = Math.atan2(V.dot(d, r), V.dot(d, s));
      return { h, ang: ang < 1e-9 - Math.PI ? Math.PI : ang, up: V.dot(V.scale(n, -1), V.cross(e, d)) > 0 };
    /* Two faces back to back (bosses that abut rather than overlap, see plate-audit.js)
       leave the edge at one angle: the one whose solid lies behind it goes first, so
       each pairs with the face on its own solid's side. */
    }).sort((x, y) => (Math.abs(x.ang - y.ang) > 1e-9 ? x.ang - y.ang : x.up - y.up));
    const m = all.length, next = (i) => (i + (all[i].up ? 1 : m - 1)) % m;
    for (let i = 0; i < m; i++) {
      const j = next(i);
      if (all[i].h.fw === all[j].h.fw || next(j) !== i || all[i].h.f === all[j].h.f) return null;
      if (all[i].h.fw) join(all[i].h, all[j].h);
    }
  }
  stepFans(P, faces);
  const byRoot = new Map();
  faces.forEach((_, i) => { const r = find(i); if (!byRoot.has(r)) byRoot.set(r, []); byRoot.get(r).push(i); });
  return [...byRoot.values()];
}
/* A point a shell passes through twice, as a shell that touches itself along an edge
   does, is two points of the solid in the same place: each fan of faces round it, joined
   across the edges paired above, gets a point of its own. Then every edge of a shell is
   one pair of faces, as a manifold solid's must be. */
function stepFans(P, faces) {
  const at = (f, v, from) => {
    const L = faces[f].loop;
    for (let k = 0; k < L.length; k++) if (L[k] === v && L[(k + L.length - 1) % L.length] === from) return k;
    return -1;
  };
  const base = [], ids = [];
  let n = 0;
  faces.forEach((f) => { base.push(n); n += f.loop.length; });
  const par = Array.from({ length: n }, (_, i) => i);
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  faces.forEach((f, fi) => {
    const L = f.loop;
    for (let k = 0; k < L.length; k++) {
      // the corner at the start of edge k, and the neighbour's corner at the end of it
      const v = L[k], w = L[(k + 1) % L.length], g = f.nb[k], kg = at(g, v, w);
      if (kg >= 0) { const a = find(base[fi] + k), b = find(base[g] + kg); if (a !== b) par[a] = b; }
    }
  });
  const fan = new Map();   // point -> the fan that keeps it
  faces.forEach((f, fi) => {
    f.loop.forEach((v, k) => {
      const r = find(base[fi] + k);
      let m = fan.get(v);
      if (!m) { m = new Map([[r, v]]); fan.set(v, m); }
      if (!m.has(r)) { m.set(r, P.length); P.push(P[v]); }
      ids.push([fi, k, m.get(r)]);
    });
  });
  for (const [fi, k, v] of ids) faces[fi].loop[k] = v;
}

// the volume a closed shell's faces enclose: positive for a solid wound outward
function stepVolume(P, faces, shell) {
  let v = 0;
  for (const fi of shell) {
    const L = faces[fi].loop, o = P[L[0]];
    for (let i = 2; i < L.length; i++) v += V.dot(o, V.cross(P[L[i - 1]], P[L[i]]));
  }
  return v / 6;
}
function stepBox(P, faces, shell) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const fi of shell) for (const i of faces[fi].loop)
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i][k]); hi[k] = Math.max(hi[k], P[i][k]); }
  return { lo, hi };
}

/* One shell's faces merged by plane, as bounded faces: [{ n, bounds: [outer, ...inner] }],
   each bound a loop of point ids wound about n (outer anticlockwise, inner clockwise).
   Faces join a face across an edge when they lie on its first face's plane. A merged face
   whose boundary would pass through one point twice gives up the faces at that point; one
   that does not come out as one outer loop with holes falls back to its faces as they were.
   Null if a face of the mesh is itself not a simple loop.

   A face on the plane facing the other way joins too. The union can leave a sliver folded
   back onto its plane (issue #130): a triangle of about 1e-4 mm2 lying back to back with
   its neighbours, either turned over by the weld in healCsgSeams or a cap stepCaps put over
   a spot the plane's faces cover twice. Such a face takes away the area it lies on, so the
   group's boundary, every edge not shared within it, is the boundary of what the plane
   covers once, and the folds are gone from the file. The group is wound the way most of its
   area faces. On a plane with no fold nothing changes. */
function stepMerged(P, faces, shell) {
  const group = new Map(), out = [];
  const flat = (seed, fi) => {
    const f = faces[fi], s = faces[seed], d = V.dot(f.n, s.n);
    return (d > 1 - 1e-9 || d < -1 + 1e-9) && f.loop.every((i) => Math.abs(V.dot(s.n, P[i]) - s.w) <= STEP_FLAT);
  };
  for (const fi of shell) {
    if (group.has(fi)) continue;
    const g = [fi]; group.set(fi, fi);
    for (let q = 0; q < g.length; q++)
      for (const nb of faces[g[q]].nb)
        if (!group.has(nb) && flat(fi, nb)) { group.set(nb, fi); g.push(nb); }
    // which way the group faces: its seed's, unless folded faces hold more of its area
    let up = faces[fi].n;
    if (g.some((f) => V.dot(faces[f].n, up) < 0)) {
      let a = 0;
      for (const f of g) a += Math.sign(V.dot(faces[f].n, up)) * (stepPlane(P, faces[f].loop) || { area: 0 }).area;
      if (a < 0) up = V.scale(up, -1);
    }
    let todo = [g];
    while (todo.length) {
      const grp = todo.pop();
      const r = stepLoops(P, faces, grp, up);
      if (r.face) { out.push(r.face); continue; }
      if (grp.length === 1) return null;
      if (r.pinch === null) { for (const f of grp) todo.push([f]); continue; }
      // the faces at the pinch go on their own, and what is left regroups by adjacency
      const rest = new Set();
      for (const f of grp) {
        if (faces[f].loop.includes(r.pinch)) todo.push([f]);
        else rest.add(f);
      }
      while (rest.size) {
        const [s] = rest; rest.delete(s);
        const sub = [s];
        for (let q = 0; q < sub.length; q++)
          for (const nb of faces[sub[q]].nb) if (rest.has(nb)) { rest.delete(nb); sub.push(nb); }
        todo.push(sub);
      }
    }
  }
  return out;
}
/* the boundary of a group of faces on one plane, wound about the normal of its first face
   that faces `up`: { face } or { pinch: point id | null } */
function stepLoops(P, faces, grp, up) {
  const inG = new Set(grp), next = new Map();
  for (const fi of grp) {
    const L = faces[fi].loop, n = L.length;
    for (let k = 0; k < n; k++) {
      if (inG.has(faces[fi].nb[k])) continue;
      const a = L[k];
      if (next.has(a)) return { pinch: a };
      next.set(a, L[(k + 1) % n]);
    }
  }
  const f0 = grp.find((fi) => V.dot(faces[fi].n, up) > 0);
  const n = faces[f0 === undefined ? grp[0] : f0].n, bounds = [];
  let outer = -1;
  for (const start of next.keys()) {      // a walked point is deleted, so is not visited
    const loop = [];
    let v = start;
    while (next.has(v)) { loop.push(v); const w = next.get(v); next.delete(v); v = w; }
    if (v !== start || loop.length < 3) return { pinch: null };
    const pl = stepPlane(P, loop);
    if (!pl) return { pinch: null };
    if (V.dot(pl.n, n) > 0) { if (outer >= 0) return { pinch: null }; outer = bounds.length; }
    bounds.push(loop);
  }
  if (outer < 0) return { pinch: null };
  if (outer > 0) bounds.unshift(bounds.splice(outer, 1)[0]);
  return { face: { n, bounds } };
}

/* A point in the middle of a straight edge, met by that edge's two halves and nothing
   else, is taken out of both faces' loops: the two halves become one edge. */
function stepStraighten(P, merged) {
  const adj = new Map(), at = new Map();
  const link = (a, b) => { if (!adj.has(a)) adj.set(a, new Set()); adj.get(a).add(b); };
  for (const f of merged) for (const L of f.bounds) {
    L.alive = L.length;
    for (let i = 0; i < L.length; i++) {
      link(L[i], L[(i + 1) % L.length]); link(L[(i + 1) % L.length], L[i]);
      if (!at.has(L[i])) at.set(L[i], []);
      at.get(L[i]).push(L);
    }
  }
  const gone = new Set();
  for (const [v, s] of adj) {
    if (s.size !== 2) continue;
    const [u, w] = s, ls = at.get(v);
    if (ls.length !== 2 || adj.get(u).has(w) || ls.some((L) => L.alive <= 3)) continue;
    const d = V.sub(P[w], P[u]), t = V.dot(V.sub(P[v], P[u]), d) / V.dot(d, d);
    if (!(t > 0 && t < 1) || V.len(V.sub(P[v], V.add(P[u], V.scale(d, t)))) > STEP_FLAT) continue;
    gone.add(v);
    for (const L of ls) L.alive--;
    adj.get(u).delete(v); adj.get(u).add(w); adj.get(w).delete(v); adj.get(w).add(u);
  }
  if (gone.size)
    for (const f of merged) f.bounds = f.bounds.map((L) => L.filter((i) => !gone.has(i)));
  return gone.size;
}

/* What makes a shell closed, asked of the bounded faces about to be written: every edge
   used twice, once each way, and V - E + F - (inner loops) = 2 - 2 x genus. */
function stepClosed(merged) {
  const dir = new Map(), pts = new Set();
  let loops = 0;
  for (const f of merged) for (const L of f.bounds) {
    loops++;
    if (L.length < 3) return false;
    for (let i = 0; i < L.length; i++) {
      const a = L[i], b = L[(i + 1) % L.length];
      if (a === b) return false;
      pts.add(a);
      const k = a < b ? a * STEP_EK + b : b * STEP_EK + a, s = a < b ? 1 : 2;
      const c = dir.get(k) || 0;
      if (c & s) return false;
      dir.set(k, c | s);
    }
  }
  for (const c of dir.values()) if (c !== 3) return false;
  const chi = pts.size - dir.size + merged.length - (loops - merged.length);
  return chi % 2 === 0 && chi <= 2;
}

/* A part's polygons as solids: { P, solids, fused, why, shells, faces, voids }. Each solid
   is a list of shells of bounded faces, the first its outside and any more the voids
   inside it, wound as the solid's boundary is (facing into the void). `shells` counts the
   closed shells the engine built; `fused` says whether they went out as their union, one
   solid for each piece of the part that does not touch another, and `why` why not. */
function stepSolids(polys, opts) {
  opts = opts || {};
  const base = stepFaces(polys);
  const shells = stepShells(base.P, base.faces);
  if (!shells || base.bad) throw new Error('the mesh is not closed, so it has no solid to write');
  for (const s of shells)
    if (!(stepVolume(base.P, base.faces, s) > 0)) throw new Error('a shell of the mesh is inside out');
  let use = { P: base.P, faces: base.faces, solids: shells.map((s) => [s]) };
  let fused = shells.length === 1, why = null;
  if (shells.length > 1 && opts.union !== false) {
    const u = polys.length > STEP_UNION_MAX ? 'the part is too big to union here' : stepUnion(base, shells);
    if (typeof u === 'string') why = u; else { use = u; fused = true; }
  }
  const solids = [];
  let faces = 0, voids = 0;
  for (const sol of use.solids) {
    const out = [];
    for (const s of sol) {
      let m = opts.merge === false ? null : stepMerged(use.P, use.faces, s);
      if (m) { stepStraighten(use.P, m); if (!stepClosed(m)) m = null; }
      if (!m) {
        m = s.map((fi) => ({ n: use.faces[fi].n, bounds: [use.faces[fi].loop.slice()] }));
        if (!stepClosed(m)) throw new Error('a shell of the mesh is not closed');
      }
      faces += m.length;
      out.push(m);
    }
    voids += out.length - 1;
    solids.push(out);
  }
  return { P: use.P, solids, fused, why, shells: shells.length, faces, voids, polys: polys.length };
}

/* The union of a part's closed shells, or why not where it is not sound. Each shell's
   polygons are clipped by the BSP of every shell whose box they meet: what is inside
   another goes; where two shells share a face facing the same way, the lower-numbered
   shell keeps it (the second clip, of the faces flipped: csg.js's union does the same);
   where two touch face to face, both go. Then the seams are mended, and the result is
   only used if it is closed shells, none inside out, inside the parts' box, with a volume
   no less than the largest shell's and no more than all of them together. */
function stepUnion(base, shells) {
  const { P, faces } = base;
  const polysOf = (s) => s.map((fi) => ({ verts: faces[fi].loop.map((i) => P[i]),
                                         plane: { n: faces[fi].n, w: faces[fi].w } }));
  const boxes = shells.map((s) => stepBox(P, faces, s));
  const meet = (a, b) => [0, 1, 2].every((k) => a.lo[k] <= b.hi[k] + 0.01 && b.lo[k] <= a.hi[k] + 0.01);
  const trees = [];
  const out = [];
  // a polygon clear of a shell's box is outside it, so only the ones that meet it are clipped
  const near = (p, b) => {
    for (let k = 0; k < 3; k++) {
      let lo = Infinity, hi = -Infinity;
      for (const v of p.verts) { if (v[k] < lo) lo = v[k]; if (v[k] > hi) hi = v[k]; }
      if (lo > b.hi[k] + 0.01 || hi < b.lo[k] - 0.01) return false;
    }
    return true;
  };
  shells.forEach((s, i) => {
    let ps = polysOf(s);
    shells.forEach((t, j) => {
      if (j === i || !ps.length || !meet(boxes[i], boxes[j])) return;
      const there = [], clear = [];
      for (const p of ps) (near(p, boxes[j]) ? there : clear).push(p);
      if (!there.length) return;
      const tree = trees[j] || (trees[j] = new BspNode(polysOf(t)));
      let cut = tree.clipPolygons(there);
      if (j < i) cut = tree.clipPolygons(cut.map(flipPoly)).map(flipPoly);
      ps = clear.concat(cut);
    });
    for (const p of ps) out.push(p);
  });
  let healed;
  try { healed = healCsgSeams(out); } catch (e) { return 'the seams could not be mended'; }
  const r = stepFaces(healed);
  if (r.bad) return 'a face of the union has no area';
  if (!stepCaps(r.P, r.faces)) return 'the union has a gap';
  const sh = stepShells(r.P, r.faces);
  if (!sh) return 'the union is not closed';
  const vols = sh.map((s) => stepVolume(r.P, r.faces, s));
  if (vols.some((v) => !(Math.abs(v) > 1e-9))) return 'a shell of the union encloses nothing';
  const was = shells.map((s) => stepVolume(P, faces, s));
  const vol = vols.reduce((a, b) => a + b, 0), sum = was.reduce((a, b) => a + b, 0);
  if (vol < Math.max(...was) - 1e-3 || vol > sum + 1e-3) return 'the union has the wrong volume';
  const all = stepBox(P, faces, shells.flat()), now = stepBox(r.P, r.faces, sh.flat());
  for (let k = 0; k < 3; k++)
    if (Math.abs(all.lo[k] - now.lo[k]) > 0.01 || Math.abs(all.hi[k] - now.hi[k]) > 0.01) return 'the union is not the size of the part';
  /* A shell wound inward is a void: room the overlapping shells close round without
     filling, such as a column a quarter of a millimetre across where an L-shaped bin's
     walls meet at its inside corner. It is part of the solid the mesh describes, the one a
     slicer prints, so it goes in the file as a void, in the one solid whose box holds it. */
  const boxes2 = sh.map((s) => stepBox(r.P, r.faces, s));
  const outer = sh.map((_, i) => i).filter((i) => vols[i] > 0);
  const solids = outer.map((i) => [sh[i]]);
  for (let i = 0; i < sh.length; i++) {
    if (vols[i] > 0) continue;
    const b = boxes2[i];
    const host = outer.filter((o) => [0, 1, 2].every((k) => boxes2[o].lo[k] <= b.lo[k] && b.hi[k] <= boxes2[o].hi[k]));
    if (host.length !== 1) return 'a void of the union is not inside one solid';
    solids[outer.indexOf(host[0])].push(sh[i]);
  }
  return { P: r.P, faces: r.faces, solids, volume: vol };
}

/* The gaps the mended union can still leave: a sliver of a face a few microns wide, where
   two cuts crossed a face just past the weld's reach (VTOL), so that one side of the gap
   runs straight and the other bends through a point 3 microns off the line: a 6 x 4 bin
   with dividers, a scoop and a label shelf has one, 1.2 mm long, in the plane where its
   feet meet the body. Each gap is closed with a face of its own, on the plane its edges
   lie in, if it is a simple loop smaller than 0.01 mm2. False for anything else: an open
   edge with no loop to close, a loop off its plane or larger than that, which leaves the
   union unused. Where the plane's faces cover a spot twice rather than leave it bare, the
   loop runs the other way and its cap faces away from the plane, folded back onto it:
   stepMerged takes such a cap into the plane's face (issue #130). */
function stepCaps(P, faces) {
  const half = new Map();
  for (const f of faces) {
    const L = f.loop;
    for (let i = 0; i < L.length; i++) {
      const k = L[i] * STEP_EK + L[(i + 1) % L.length];
      half.set(k, (half.get(k) || 0) + 1);
    }
  }
  const next = new Map();
  for (const [k, c] of half) {
    const a = Math.floor(k / STEP_EK), b = k - a * STEP_EK, d = c - (half.get(b * STEP_EK + a) || 0);
    if (d > 1) return false;
    if (d === 1) { if (next.has(b)) return false; next.set(b, a); }   // the cap runs b to a
  }
  for (const start of next.keys()) {
    const loop = [];
    let v = start;
    while (next.has(v)) { loop.push(v); const w = next.get(v); next.delete(v); v = w; }
    if (v !== start || loop.length < 3) return false;
    const pl = stepPlane(P, loop);
    if (!pl || pl.area > 0.01 || !stepOnPlane(P, loop, pl)) return false;
    faces.push({ loop, n: pl.n, w: pl.w });
  }
  return true;
}

/* STEP text: names in apostrophes, an apostrophe doubled, a backslash too, and anything
   outside printable ASCII as \X2\hex\X0\ (ISO 10303-21's encoding). */
const stepStr = (s) => "'" + [...String(s)].map((ch) => {
  const c = ch.codePointAt(0);
  if (ch === "'") return "''";
  if (ch === '\\') return '\\\\';
  if (c >= 0x20 && c < 0x7f) return ch;
  if (c > 0xffff) return '\\X4\\' + c.toString(16).toUpperCase().padStart(8, '0') + '\\X0\\';
  return '\\X2\\' + c.toString(16).toUpperCase().padStart(4, '0') + '\\X0\\';
}).join('') + "'";
// a REAL: never without its point, never -0
function stepReal(x, d) {
  let s = x.toFixed(d);
  if (/^-0\.?0*$/.test(s)) s = s.slice(1);
  s = s.replace(/(\.\d*?)0+$/, '$1');
  return s.includes('.') ? s : s + '.';
}

/* One part as a STEP file: { text, solids, faces, fused, shells, polys }. `name` names
   the product and its solids. */
function stepFile(name, polys, opts) {
  const r = stepSolids(polys, opts);
  const lines = [];
  let nid = 0;
  const ent = (s) => { lines.push(`#${++nid}=${s};`); return '#' + nid; };
  const pt = (v) => ent(`CARTESIAN_POINT('',(${stepReal(v[0], 6)},${stepReal(v[1], 6)},${stepReal(v[2], 6)}))`);
  const dirs = new Map();
  const dir = (d) => {
    const k = `(${stepReal(d[0], 12)},${stepReal(d[1], 12)},${stepReal(d[2], 12)})`;
    let e = dirs.get(k);
    if (!e) { e = ent(`DIRECTION('',${k})`); dirs.set(k, e); }
    return e;
  };
  const nm = stepStr(name);
  const ctx = ent("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  ent(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${ctx})`);
  const pctx = ent(`PRODUCT_CONTEXT('',${ctx},'mechanical')`);
  const prod = ent(`PRODUCT(${nm},${nm},'',(${pctx}))`);
  ent(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${prod}))`);
  const pdf = ent(`PRODUCT_DEFINITION_FORMATION('','',${prod})`);
  const pdc = ent(`PRODUCT_DEFINITION_CONTEXT('part definition',${ctx},'design')`);
  const pd = ent(`PRODUCT_DEFINITION('design','',${pdf},${pdc})`);
  const pds = ent(`PRODUCT_DEFINITION_SHAPE('','',${pd})`);
  const mm = ent('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const rad = ent('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const sr = ent('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const unc = ent(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),${mm},'distance_accuracy_value','confusion accuracy')`);
  const gctx = ent(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc}))` +
                   `GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${rad},${sr}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`);
  const origin = ent(`AXIS2_PLACEMENT_3D('',${pt([0, 0, 0])},${dir([0, 0, 1])},${dir([1, 0, 0])})`);
  const items = [origin];
  r.solids.forEach((sol, si) => {
    const P = r.P, vtx = new Map(), edges = new Map(), pts = new Map();
    const pOf = (i) => { let e = pts.get(i); if (!e) { e = pt(P[i]); pts.set(i, e); } return e; };
    const vOf = (i) => { let e = vtx.get(i); if (!e) { e = ent(`VERTEX_POINT('',${pOf(i)})`); vtx.set(i, e); } return e; };
    const edge = (a, b) => {
      const k = a < b ? a * STEP_EK + b : b * STEP_EK + a;
      let e = edges.get(k);
      if (!e) {
        const [s, t] = a < b ? [a, b] : [b, a], d = V.sub(P[t], P[s]), l = V.len(d);
        const line = ent(`LINE('',${pOf(s)},${ent(`VECTOR('',${dir(V.scale(d, 1 / l))},${stepReal(l, 6)})`)})`);
        e = ent(`EDGE_CURVE('',${vOf(s)},${vOf(t)},${line},.T.)`);
        edges.set(k, e);
      }
      return `ORIENTED_EDGE('',*,*,${e},${a < b ? '.T.' : '.F.'})`;
    };
    const face = (f) => {
      const outer = f.bounds[0], pl = stepPlane(P, outer) || { n: f.n };
      const n = pl.n, e0 = V.sub(P[outer[1]], P[outer[0]]);
      let x = V.sub(e0, V.scale(n, V.dot(e0, n)));
      x = V.len(x) > 1e-12 ? V.unit(x) : V.unit(V.cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const plane = ent(`PLANE('',${ent(`AXIS2_PLACEMENT_3D('',${pOf(outer[0])},${dir(n)},${dir(x)})`)})`);
      const bounds = f.bounds.map((L, bi) => {
        const oes = L.map((a, i) => ent(edge(a, L[(i + 1) % L.length])));
        const loop = ent(`EDGE_LOOP('',(${oes.join(',')}))`);
        return ent(`${bi ? 'FACE_BOUND' : 'FACE_OUTER_BOUND'}('',${loop},.T.)`);
      });
      return ent(`ADVANCED_FACE('',(${bounds.join(',')}),${plane},.T.)`);
    };
    const shell = ent(`CLOSED_SHELL('',(${sol[0].map(face).join(',')}))`);
    /* A void's shell is written facing out of the void and named reversed (.F.), as
       ISO 10303-42 has a brep_with_voids' voids. */
    const voids = sol.slice(1).map((faces) => ent(`ORIENTED_CLOSED_SHELL('',*,${ent(`CLOSED_SHELL('',(${faces.map((f) =>
      face({ n: V.scale(f.n, -1), bounds: f.bounds.map((L) => L.slice().reverse()) })).join(',')}))`)},.F.)`));
    const sn = stepStr(r.solids.length > 1 ? `${name} ${si + 1}` : name);
    items.push(ent(voids.length ? `BREP_WITH_VOIDS(${sn},${shell},(${voids.join(',')}))`
                                : `MANIFOLD_SOLID_BREP(${sn},${shell})`));
  });
  const rep = ent(`ADVANCED_BREP_SHAPE_REPRESENTATION(${nm},(${items.join(',')}),${gctx})`);
  ent(`SHAPE_DEFINITION_REPRESENTATION(${pds},${rep})`);
  const head = ['ISO-10303-21;', 'HEADER;',
    "FILE_DESCRIPTION(('Drawerforge part: planar faces, curved surfaces faceted'),'2;1');",
    `FILE_NAME(${stepStr(name + '.step')},'',(''),(''),'Drawerforge','Drawerforge','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));", 'ENDSEC;', 'DATA;'];
  const text = head.concat(lines, ['ENDSEC;', 'END-ISO-10303-21;', '']).join('\n');
  return { text, solids: r.solids.length, faces: r.faces, voids: r.voids, fused: r.fused, why: r.why,
           shells: r.shells, polys: r.polys };
}

// ---------- one 3MF project holding every plate (OrcaSlicer) ----------
/* OrcaSlicer builds its plate list from a 3MF only when it also holds
   Metadata/project_settings.config, which is the slicer's whole printer, filament and
   process setup. DrawerForge cannot invent that, so the project is written around one the
   user saved in the slicer: this reads it, lays the plates out the way the slicer will,
   and writes the settings back untouched. Bambu Studio is NOT served by this file: it
   reads that settings entry only when the model's Application metadata starts with
   "BambuStudio-" (bbs_3mf.cpp), which this file, written by DrawerForge, does not claim,
   so it loads the parts onto one plate. Which plate a part lands on is decided by where
   it sits, so the geometry is what matters; model_settings.config lists the plates for
   completeness. The 1.2 stride, the column count and the 36-plate cap are OrcaSlicer's
   own (PartPlate.cpp / PartPlate.hpp). */
const SLICER_MAX_PLATES = 36;
/* The settings file is JSON. Returns {ok:true, W, D, minX, minY, printer} or
   {ok:false, why}. printable_area is a list of "XxY" corners; filament_colour must be
   there because a file without it is refused by the slicer as invalid. */
function readSlicerSettings(text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { return { ok: false, why: 'not-json' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, why: 'not-json' };
  // a real bed has four to a few dozen corners; a huge list would only choke Math.min(...)
  if (Array.isArray(j.printable_area) && j.printable_area.length > 10000) return { ok: false, why: 'no-bed' };
  const pts = (Array.isArray(j.printable_area) ? j.printable_area : []).map((s) => String(s).split('x').map(Number));
  if (pts.length < 3 || pts.some((q) => q.length !== 2 || !q.every(Number.isFinite)))
    return { ok: false, why: 'no-bed' };
  if (!Array.isArray(j.filament_colour) || !j.filament_colour.length) return { ok: false, why: 'no-filament' };
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const W = Math.max(...xs) - minX, D = Math.max(...ys) - minY;
  if (!(W > 0 && D > 0)) return { ok: false, why: 'no-bed' };
  return { ok: true, W, D, minX, minY, printer: typeof j.printer_settings_id === 'string' ? j.printer_settings_id : '' };
}
/* Where plate k (0-based) of n starts, in the slicer's bed space: the slicer's plate
   width and depth are whole numbers, and the plates are spaced a fifth of that apart. */
function slicerPlateOrigin(k, n, W, D) {
  const cols = Math.ceil(Math.sqrt(n));
  return { x: (k % cols) * Math.floor(W) * 1.2, y: -Math.floor(k / cols) * Math.floor(D) * 1.2 };
}
function modelSettingsXML(items, plateSizes) {
  const ident = '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1';
  let out = `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n`;
  items.forEach((it, i) => {
    const nm = xmlAttr(it.name);
    out += ` <object id="${i + 1}">\n  <metadata key="name" value="${nm}"/>\n  <metadata key="extruder" value="1"/>\n` +
      `  <part id="${i + 1}" subtype="normal_part">\n   <metadata key="name" value="${nm}"/>\n` +
      `   <metadata key="matrix" value="${ident}"/>\n  </part>\n </object>\n`;
  });
  let id = 0;
  plateSizes.forEach((count, k) => {
    out += ` <plate>\n  <metadata key="plater_id" value="${k + 1}"/>\n  <metadata key="plater_name" value=""/>\n` +
      `  <metadata key="locked" value="false"/>\n`;
    for (let j = 0; j < count; j++, id++)
      out += `  <model_instance>\n   <metadata key="object_id" value="${id + 1}"/>\n` +
        `   <metadata key="instance_id" value="0"/>\n   <metadata key="identify_id" value="${100 + id}"/>\n  </model_instance>\n`;
    out += ` </plate>\n`;
  });
  return out + `</config>\n`;
}
/* plates: one list of build3mfXML items per plate, in plan coordinates (the corner of the
   bed the plan was packed for is 0, 0); planW, planD: that bed. settingsText: the user's
   project_settings.config, kept byte for byte. Returns {refused: why} or
   {files: {path: text}, plates, W, D, printer}. The plan's bed is centred on the
   slicer's plate. */
function build3mfProject(plates, planW, planD, settingsText) {
  const n = plates.length;
  if (n > SLICER_MAX_PLATES) return { refused: 'too-many' };
  const s = readSlicerSettings(settingsText);
  if (!s.ok) return { refused: s.why };
  if (s.W < planW - 0.5 || s.D < planD - 0.5) return { refused: 'small', W: s.W, D: s.D };
  const all = [];
  plates.forEach((items, k) => {
    const o = slicerPlateOrigin(k, n, s.W, s.D);
    const dx = o.x + s.minX + (s.W - planW) / 2, dy = o.y + s.minY + (s.D - planD) / 2;
    for (const it of items) all.push({ ...it, tx: (it.tx || 0) + dx, ty: (it.ty || 0) + dy });
  });
  const x = build3mfXML(all, { application: 'DrawerForge', configType: true });
  return {
    files: {
      '[Content_Types].xml': x.contentTypes, '_rels/.rels': x.rels, '3D/3dmodel.model': x.model,
      'Metadata/model_settings.config': modelSettingsXML(all, plates.map((p) => p.length)),
      'Metadata/project_settings.config': settingsText,
    },
    plates: n, W: s.W, D: s.D, printer: s.printer,
  };
}

// ---------- print-plate packing ----------
/* items: [{id, w, d, h, qty, stackable}] -> plates: [{items:[{id, x, y, rot, z}], used}]
   Shelf packing with rotation; stackable identical footprints pile up with zGap. */
function packPlates(items, bedW, bedD, gap, opts) {
  opts = opts || {};
  // a gap below zero overlaps the parts it separates — they print fused — so neither is
  // allowed to be one, whoever is calling
  gap = Math.max(0, gap || 0);
  /* Nor is a stack gap under one layer. Side by side, 0 is two parts touching, and they
     come apart; one on another, 0 puts the upper piece's first layer straight onto the
     lower's top, and the slicer prints them as one part. A layer of air is the least
     that leaves a seam to snap them apart at. */
  const zGap = Math.max(PRINT_LAYER, opts.zGap ?? 0.24);
  const bedH = opts.bedH || 1e9;
  const stack = !!opts.stack;
  // expand qty into units
  const units = [];
  for (const it of items) {
    const q = it.qty || 1;
    for (let i = 0; i < q; i++)
      units.push({ id: it.id, w: it.w, d: it.d, h: it.h,
                   ids: it.ids ? [it.ids[Math.min(i, it.ids.length-1)]] : [it.id],
                   stackable: it.stackable !== false });
  }
  units.sort((a, b) => b.w * b.d - a.w * a.d);
  const plates = [];
  function tryShelf(pl, u) {
    for (const rot of [0, 90]) {
      const w = rot ? u.d : u.w, d = rot ? u.w : u.d;
      if (w > bedW || d > bedD || u.h > bedH) continue;
      for (const sh of pl.shelves) {
        if (d <= sh.h + 1e-6 && sh.x + w <= bedW + 1e-6) {
          const t = { id: u.ids[0], x: sh.x, y: sh.y, rot, w, d, z: 0, h: u.h, topW: w, topD: d, topZ: u.h };
          sh.x += w + gap;
          return t;
        }
      }
      const yTop = pl.shelves.length ? pl.shelves[pl.shelves.length-1].y + pl.shelves[pl.shelves.length-1].h + gap : 0;
      if (yTop + d <= bedD + 1e-6) {
        pl.shelves.push({ y: yTop, h: d, x: w + gap });
        return { id: u.ids[0], x: 0, y: yTop, rot, w, d, z: 0, h: u.h, topW: w, topD: d, topZ: u.h };
      }
    }
    return null;
  }
  function tryStack(pl, u) {
    if (!stack || !u.stackable) return null;
    // smallest tower top that still fits the piece (either rotation)
    let best = null;
    for (const base of pl.towers) {
      for (const rot of [0, 90]) {
        const w = rot ? u.d : u.w, d = rot ? u.w : u.d;
        if (w <= base.topW + 1e-6 && d <= base.topD + 1e-6 &&
            base.topZ + zGap + u.h <= bedH + 1e-6) {
          const waste = base.topW * base.topD - w * d;
          if (!best || waste < best.waste) best = { base, rot, w, d, waste };
        }
      }
    }
    if (!best) return null;
    const b = best.base;
    const t = { id: u.ids[0], x: b.x + (b.topW - best.w) / 2, y: b.y + (b.topD - best.d) / 2,
                rot: best.rot, w: best.w, d: best.d, z: b.topZ + zGap, h: u.h };
    b.topW = best.w; b.topD = best.d; b.topZ = t.z + u.h;
    return t;
  }
  /* A part too big for the bed is noted as a plate of its own, marked `overflow`, which
     nothing prints: the pages leave it out of the files. So nothing else may go on it.
     It used to look like an empty plate, and the parts after it were placed there and
     printed nowhere. */
  const printing = () => plates.filter((pl) => !pl.overflow);
  for (const u of units) {
    let placed = null, host = null;
    for (const pl of printing()) { placed = tryStack(pl, u); if (placed) { host = pl; break; } }
    if (!placed) for (const pl of printing()) { placed = tryShelf(pl, u); if (placed) { host = pl; pl.towers.push(placed); break; } }
    if (!placed) {
      const pl = { shelves: [], towers: [], placed: [] };
      placed = tryShelf(pl, u);
      if (placed) { pl.towers.push(placed); plates.push(pl); host = pl; }
      else { plates.push({ shelves: [], towers: [], placed: [], overflow: u.id }); continue; }
    }
    host.placed.push(placed);
  }
  return plates;
}

// ---- split optimizer: choose cuts minimizing print plates ----
/* Every way to write n as an ordered sum of at most maxParts parts of at most maxPart,
   largest parts first — up to `limit` of them.
 *
 * It used to walk the whole tree and keep what reached zero, which is fine for a drawer
 * and 24 million nodes for 200 cells into parts of 70: a branch whose remaining parts
 * could not carry what is left was walked to the bottom anyway. Pruning those changes
 * nothing about what comes out or in what order — they never produced anything — and
 * the limit is there for the cases that are genuinely that big, which a real drawer
 * never reaches: none of the plans test/plate-audit.js holds comes near it. */
const COMPOSITION_LIMIT = 5000;
function compositions(n, maxPart, maxParts, limit = COMPOSITION_LIMIT) {
  const out = [];
  function rec(rem, parts) {
    if (out.length >= limit) return;
    if (rem === 0) { if (parts.length) out.push(parts.slice()); return; }
    if (rem > (maxParts - parts.length) * maxPart) return;   // cannot finish from here
    for (let p = Math.min(rem, maxPart); p >= 1; p--) { parts.push(p); rec(rem - p, parts); parts.pop(); }
  }
  rec(n, []);
  return out;
}
/* Fewest plates looks first at splits with at most PLATE_SEARCH_PARTS bands an axis, and
 * every plan it finds there is the plan it always found. A drawer that needs more bands
 * than that on an axis — or exactly that many, with the margins tipping the even split
 * over the bed — has no pattern inside the limit, and the search came back empty: the
 * balanced split was used instead, which on a long drawer and a small printer is several
 * plates worse than a split nobody looked for. Only when the first look finds nothing is
 * the limit lifted.
 *
 * That second look is bounded by work rather than by the clock, so a design gives the
 * same answer on every machine: a trial costs about the square of its pieces (each one is
 * laid out, then packed against the plates already open), and the budget is what 4000
 * trials of twenty pieces cost, which is more than the first look ever spends. A drawer
 * of hundreds of pieces gets a handful of trials.
 *
 * It keeps a split only where the page would build it as readily as the balanced one: not
 * past the pieces the page builds (or more than the balanced split has, where that is
 * past them already), with no keys that meet where the balanced split's did not, and with
 * the room the balanced split leaves a magnet or a screw, up to the size asked for. A
 * design that was refused stays refused, and one that built still builds. Fewer plates
 * than the balanced split is the whole point, so a split that only ties it is not taken. */
const PLATE_SEARCH_PARTS = 4;
const PLATE_SEARCH_WORK = 4000 * 20 * 20;
/* What a split turned away for its keys or mounting room costs the budget, a piece at a
   time: about two hundred times what laying out and packing a trial does. Measuring them
   is that dear, and when every split that beats the best so far is turned away, none is
   ever kept, so a run of 4000 trials would measure 4000 times. Only a split turned away is
   charged: asked of a design with no keys to meet and no magnets, the question costs
   nothing, and one that is kept lowers the bar for the next. */
const PLATE_GUARD_WORK = 2500;
/* `p` is a whole design, as the page's state or DEFAULTS with changes laid over it: the
   checks on keys and mounting read the joint's own dimensions. */
function optimizeForPlates(p) {
  const first = searchPlateSplits(p, PLATE_SEARCH_PARTS, Infinity, null);
  if (first.best || !first.capped) return first.best;
  const balanced = computeLayout(Object.assign({}, p, { splitMode: 'balanced' }));
  const keysClear = keysMeet(p, balanced).length === 0;
  const sizes = [p.magnets && 'magnetD', p.screws && 'screwHoleD', p.screws && 'screwHeadD'].filter(Boolean);
  const room = sizes.length ? mountLimits(p, balanced) : null;
  const wide = searchPlateSplits(p, Infinity, PLATE_SEARCH_WORK, {
    pieces: Math.max(PLATE_MAX_PIECES, balanced.pieces.length),
    clear: (L) => {
      if (keysClear && keysMeet(p, L).length) return false;
      const m = room && mountLimits(p, L);
      // a size is also refused inside a gap under its ceiling (mountLimits' `gaps`)
      const inGap = (r, k) => r.gaps[k].some(([a, b]) => p[k] > a && p[k] < b);
      return !room || sizes.every((k) => m[k] >= Math.min(room[k], p[k]) - 1e-9 && (inGap(room, k) || !inGap(m, k)));
    } });
  if (!wide.best) return null;
  const plates = packPlates(platePieceItems(balanced, p), p.bedW, p.bedD, 4, {}).length;
  return wide.best.plates < plates ? wide.best : null;
}
// each piece as the search packs it: its cells and margins, and the room a joint's tabs take
function platePieceItems(L, p) {
  const extra = p.connector === 'dovetail' ? 2.5 : 0;
  return L.pieces.map(pc => ({
    id: pc.id, w: pc.mL + pc.nx*p.pitch + pc.mR + extra, d: pc.mF + pc.ny*p.pitch + pc.mB + extra,
    h: 4.25, qty: 1, stackable: false }));
}
/* The search itself. `capped` in what it returns says whether the limit on bands turned a
   split away on either axis, which is what makes a second, wider look worth its time.
   `keep`, when given, holds back a split the page would not take as it takes the balanced
   one: at most `pieces` pieces, and `clear(layout)` true. It is asked only of a split that
   would otherwise be the best so far, since it measures the joints and the mounting room,
   and a split it turns away is charged to the work budget (PLATE_GUARD_WORK). */
function searchPlateSplits(p, maxParts, workLimit, keep) {
  // enumerate banded splits, pack each, keep the best
  const probe = computeLayout(Object.assign({}, p, { splitMode: 'balanced' }));
  const { nx, ny, mL, mR, mF, mB } = probe;
  const pitch = p.pitch;
  const extra = p.connector === 'dovetail' ? 2.5 : 0;
  const maxRows = Math.max(1, Math.floor((p.bedD - extra) / pitch));
  const maxCols = Math.max(1, Math.floor((p.bedW - extra) / pitch));
  const kRowMin = Math.ceil(ny / maxRows), kColMin = Math.ceil(nx / maxCols);
  const capped = kRowMin + 1 > maxParts || kColMin + 1 > maxParts;
  const rowComps = compositions(ny, maxRows, Math.min(kRowMin + 1, maxParts))
    .filter(c => c.every((v, i) => v*pitch + extra + (i === 0 ? mF : 0) + (i === c.length-1 ? mB : 0) <= p.bedD + 1e-6));
  const colComps = compositions(nx, maxCols, Math.min(kColMin + 1, maxParts))
    .filter(c => c.every((v, i) => v*pitch + extra + (i === 0 ? mL : 0) + (i === c.length-1 ? mR : 0) <= p.bedW + 1e-6));
  /* No way to cut the columns at all — every split that fits the count puts a full-width
     segment against a margin that tips it over the bed. The loop below indexed into the
     empty list and threw, so a 1000 × 600 drawer on a 256 mm bed took the page down when
     Fewest plates was picked. The balanced split the caller falls back to copes. */
  if (!rowComps.length || !colComps.length) return { best: null, capped };
  let best = null, tried = 0, work = 0;
  for (const rc of rowComps) {
    if (tried > 4000 || work > workLimit) break;
    const rowCuts = []; let acc = 0;
    for (let i = 0; i < rc.length - 1; i++) { acc += rc[i]; rowCuts.push(acc); }
    // per-band col comps: cap combination count
    const perBand = Math.max(1, Math.floor(Math.pow(400, 1 / rc.length)));
    const colSubset = colComps.slice(0, Math.max(perBand, 6));
    const idx = new Array(rc.length).fill(0);
    while (true) {
      tried++;
      if (tried > 4000 || work > workLimit) break;
      const colCuts = idx.map(i => {
        const cc = colSubset[i]; const cuts = []; let a2 = 0;
        for (let k = 0; k < cc.length - 1; k++) { a2 += cc[k]; cuts.push(a2); }
        return cuts;
      });
      const trial = Object.assign({}, p, { splitMode: 'manual', rowCuts, colCuts });
      const L = computeLayout(trial);
      work += L.pieces.length * L.pieces.length;
      const items = platePieceItems(L, p);
      const fitsAll = items.every(it =>
        (it.w <= p.bedW && it.d <= p.bedD) || (it.d <= p.bedW && it.w <= p.bedD));
      if (fitsAll && !(keep && L.pieces.length > keep.pieces)) {
        const plates = packPlates(items, p.bedW, p.bedD, 4, {});
        const minDim = Math.min(...L.pieces.map(pc => Math.min(pc.nx, pc.ny)));
        const score = [plates.length, L.pieces.length, -minDim];
        let take = !best || score[0] < best.score[0] ||
            (score[0] === best.score[0] && (score[1] < best.score[1] ||
             (score[1] === best.score[1] && score[2] < best.score[2])));
        if (take && keep && keep.clear && !keep.clear(L)) { take = false; work += PLATE_GUARD_WORK * L.pieces.length; }
        if (take) {
          best = { rowCuts: rowCuts.slice(), colCuts: colCuts.map(c => c.slice()), score, plates: plates.length };
        }
      }
      // advance mixed-radix index
      let d = idx.length - 1;
      while (d >= 0) { idx[d]++; if (idx[d] < colSubset.length) break; idx[d] = 0; d--; }
      if (d < 0) break;
    }
  }
  return { best, capped };   // best: {rowCuts, colCuts, plates} or null
}

// transform polys for merged plate export// transform polys for merged plate export
function transformPolys(polys, tx, ty, tz, rot) {
  const c = rot === 90 ? 0 : 1, s = rot === 90 ? 1 : 0;
  return polys.map(p => ({
    verts: p.verts.map(v => [c*v[0] - s*v[1] + tx, s*v[0] + c*v[1] + ty, v[2] + tz]),
    plane: p.plane,
  }));
}

const DEFAULTS = {
  drawerW: 306, drawerD: 380, pitch: 42,
  alignX: 'center', alignY: 'center', marginMode: 'auto',
  mLeft: 0, mRight: 0, mFront: 0, mBack: 0,
  bedW: 256, bedD: 256,
  plateHeight: 4.25, topCutoff: 0.4, bottomPad: 0,
  socketRadius: 4.0, outerRadius: 4.0, tolerance: 'standard',
  connector: 'dovetail',
  splitMode: 'balanced', rowCuts: null, colCuts: null,
  key: { len: 14, wEnd: 8, wWaist: 5, wMid: 6.5, endLen: 4, waistW: 4.5, lobeR: 4.2, depth: 2.0, clr: 0.15 },
  keySlim: { len: 13, wEnd: 3.8, wWaist: 2.4, wMid: 3.0, endLen: 3.5, waistW: 2.0, lobeR: 1.85, depth: 2.0, clr: 0.12 },
  keyType: 'bowtie', keyMount: 'floor', keyInsert: 'bottom',
  hclip: { waistL: 1.3, waistW: 1.8, flangeT: 0.9, flangeW: 3.8, clr: 0.15 },
  puzzle: { neckW: 6, neckL: 1.6, lobeR: 4.6, clr: 0.2 },
  baseMode: 'solid', cornerRadii: null,
  magnetBase: 2.8,
  tab: { wr: 8, wt: 11, dp: 1.9, h: 2.2, clr: 0.2 },
  magnets: false, magnetD: 6, magnetH: 2, magnetSide: 'bottom',
  screws: false, screwHoleD: 3, screwHeadD: 6, screwHeadDepth: 2,
  holeOffset: 13, arcSegs: 6,
  plateStyle: 'solid', skin: 0.8,
};

if (typeof module !== 'undefined') {
  module.exports = { computeLayout, gridCells, halfStrips, pieceConnectors, keysMeet, jointsThatFit, buildPiece, buildTestTile, buildFitSample, jointKind, keyOutline, buildKey, puzzleShape, keyHalf, hclipPrm, snapTopClip, snapTopParts, snapTopPrm, keySiteOps, topPocketCup, snapTopPocket, build3mfXML, stepFile, stepSolids, readSlicerSettings, slicerPlateOrigin, modelSettingsXML, build3mfProject, SLICER_MAX_PLATES, packPlates, optimizeForPlates, transformPolys, stlBinary, checkManifold, openEdges, DEFAULTS, csgSubtract, csgUnion, extrudePoly, socketCutter, polysToTriangles, layFinished, edgeStrips, EDGE_MIN,
    platePad, cornerBosses, mountLimits, MOUNT_BORE, pieceColumn, compositions, PLATE_RANGES, PLATE_MAX_CELLS, PLATE_MAX_PIECES, MOUNT_SKIN,
    connClrCeiling, fitClearances, PRINT_LAYER,
    // shared mesh primitives — also used by the bins tool
    makePoly, triangulateRing, earTriangulate, roundedSquareRing, roundedRectRing, clampZ, profilePrism,
    skeletonCellRegion, directCellRegion, polyArea2D };
}

