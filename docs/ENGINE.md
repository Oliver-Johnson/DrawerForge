# Geometry engine — rules before you touch anything

The geometry is a hand-rolled BSP CSG plus direct mesh construction. The CSG is
**numerically fragile in specific, well-mapped ways**. Several features were redesigned
around these constraints after catastrophic mesh corruption; the failure mode is not a
crash but silently broken output that only shows up as a bad print.

These rules were expensive to learn. Trust them.

---

## 1. What is safe

- **Direct mesh construction.** Build each region as an explicit watertight mesh: outline
  side quads, socket ring strips (triangles only), bridged annular faces via
  `triangulateRing`'s keyhole method, closed floors. This is the backbone. CSG never
  builds primary geometry.

- **CSG subtraction of small convex vertical prisms from a directly-built region** — the
  "box-minus-box class". Notch pockets, key recesses, magnet and screw cylinders, boss
  holes. This class is now genuinely safe rather than safe-by-reputation; see §2a for
  what was actually wrong with it and what the two standing rules are.

- **One cutter solid per subtraction.** A poly soup handed to `csgSubtract` must be a
  single non-self-overlapping solid. Two shells that overlap ask the tree whether a point
  inside both is in or out, and it has no answer.

  This has a degenerate form that is much harder to spot, because it hides inside a
  single shell: **a cutter outline that is not a simple polygon.** The puzzle notch's
  outline walked along the neck flank, overshot the point where the lobe circle crosses
  it, and came back along the same line — a spur of exactly zero area. Every measurement
  of the *shape* said it was fine: identical enclosed area to the last bit, identical
  bounding box. But `extrudePoly` gives that spur two side quads lying on top of each
  other facing opposite ways, so the extrusion is a shell that overlaps itself, and the
  tree has the same no-answer as before. It cost 30 edges used once and 40 used three
  times on a 9x9 plate for the life of the feature. If you write an outline that fuses a
  straight run into an arc, work out where they actually meet.

- **Overlapping closed shells instead of union.** Regions overlap by `BLOAT = 0.05`. Tabs,
  bosses, pocket cups, bin feet, lips and dividers are separate shells fused by the
  slicer. **Never CSG-union shells together.**

- ~~**`clipConvexPrismTop`**~~ — **deleted, and it is worth knowing why it was ever
  trusted.** It removed material inside a convex 2D polygon above a z-plane by sequential
  half-space splitting, with no BSP classification at all, and was therefore listed here
  as the escape hatch for a cut that must cross curved surfaces. It is safe in the sense
  that it cannot corrupt anything. It is also incapable of producing a closed mesh: it
  splits the surface by the prism's flanks and by the z-plane, throws away the fragments
  that are inside and above, and emits **nothing at all** in their place — no floor at the
  z-plane, no wall up the flanks. A plain box came back with 12 boundary edges, a cell
  region with 52, a 9x9 top-insert plate with between 1620 and 7308. Every top-insert
  configuration the tool ships was open for the life of the feature because of it, and the
  pocket cup was expected to close the hole while being a separate shell 0.05 mm away.
  A removal that does not close what it opens is not a cutting tool. Subtract a closed
  prism; see §2 for what that costs near the cones, which is nothing.

- **Coincidence-breaking jitter** (`J = 0.0017` on cutter positions), and keeping cutter
  faces off exactly-coplanar planes.

## 2a. What was actually wrong with the CSG

Read this before you believe anything in §2 about cones. For most of the project's life
`csgSubtract` was lossy for **every** cutter shape — a watertight box minus a watertight
prism came back with boundary edges for an interior hole, a blind pocket, an edge notch
and a corner bite alike. Four things were wrong. They are listed **in order of how much
they actually mattered**, which is not the order they were found in, and the ordering is
from ablation rather than from the story that felt right at the time: each fix was
reverted on its own and `test/plate-audit.js` re-run against it.

1. **T-junctions and micron slivers — the decisive one.** A split plane halves every
   polygon it crosses but passes a polygon it only grazes straight through, leaving a
   vertex in the middle of a neighbour's edge. Geometrically sealed, combinatorially
   open, and a slicer counts edges rather than area. Separately, where two cutter planes
   cross a face at a shallow angle they carve the same corner twice a couple of microns
   apart. `healCsgSeams` repairs both on the way out of every `csgSubtract` and
   `csgUnion`. **Disable it and everything else in this list stops mattering:** magnets
   3207 bad edges, screws 8389, dovetail 671, and all four minimum CSG cases fail. It is
   not optional decoration; a change that bypasses it puts the holes straight back.

2. **Overlapping cutters in one soup.** The screw shank runs up the middle of its own
   counterbore and shares its bottom cap; the counterbore in turn sits inside the magnet
   pocket. Concatenated into one "solid" that was 14304 bad edges on a 3x3 plate — and,
   worse than an edge count, the shank wall stood *inside* the counterbore cavity as real
   material: 486 mm³ of it on a 3x3 plate, exactly 13.5 mm³ × 36 sites, 13.5 being the
   12-gon shank over the 2 mm counterbore depth. Union them into one solid first
   (`fastenerCutter`) or batch them so no two shells in a call overlap. Reverting just
   this leaves screws at 740 bad edges with the repair still in place. Unioning
   **cutters** is fine; the ban in §1 is on unioning parts of the model.

3. **The rim cap was inside out — real, but minor for watertightness.** `annulusStrip`
   pairs a 4-corner cell outline against a `4*arcSegs` socket ring by sweeping angle.
   With four outer vertices the sweep parks on one corner and fans across a quarter of
   the ring, and a fan from a point outside a convex loop only stays inside the annulus
   as far as that point's **tangent** to the loop. Past the tangent the triangle turns
   over. **21% of every cell rim faced downwards at the shipped arcSegs 6, rising to 33%
   at 24.** Watertightness cannot see it, and neither can enclosed volume, and neither
   can a directed-edge check. All three are measured against the reverted fix in §5a; the
   only thing that catches it is a fold test, and that is now in the audit.

   Be careful about what this cost. It is tempting — I did it — to call this the root
   cause on the grounds that `csgSubtract` builds its BSP from these very planes, so a
   wrong-facing plane makes the tree answer "outside" for solid material millimetres
   away. Measured, it is worth 6–17%: applying only this fix to the old code takes
   magnets 7480 → 6947, screws 14304 → 13483, dovetail 4338 → 3605. Reverting only this
   fix from the current code leaves dovetail at 118, hclip at 40 and magnets+screws at 8,
   everything else — the puzzle joint included — still watertight. (An earlier version of
   this paragraph said "everything else watertight" and put the puzzle at 62. The hclip
   40 was there all along and went unread; the puzzle number was real but is now moot,
   since that case no longer leaks under the ablation or without it.) Fix it because an
   inside-out triangle is wrong on its own terms, not because it was the bug.

4. **The result was read out of the solid's own tree — an optimisation, and untested.**
   Textbook csg.js returns `a.allPolygons()`, but `a`'s tree was built by splitting `a`'s
   polygons against each other. A cell region carries ~300 socket-surface triangles whose
   planes graze the top annulus at thousandths of a degree, and partitioning the annulus
   by all of them shreds it: `csgSubtract(region, [])` — subtracting *nothing* — took a
   region from 394 polygons to 1524 and opened 481 bad edges. `csgSubtract` now keeps the
   original `a` polygons and puts them through `b`'s tree only.

   **This buys no watertightness at all.** Restore the textbook version with
   `healCsgSeams` still in place and every case in the audit still passes; the only
   difference is polygon count, 45332 → 29242 on the 3x3 screws case, a 35% saving. Treat
   it as a performance change. **Nothing in the audit would catch its reversion**, so if
   you are debugging something and want the textbook form back, you may have it — but
   check the polygon count before you decide the change was free.

## 2. What destroys meshes

All empirically confirmed, all from real corruption:

- **Any BSP cut that intersects the conical socket surfaces** (bottom chamfer z 0–0.7, top
  rim cone z 2.5–4.25). Symptom: cells progressively lose walls and rims with height;
  slices come back with ~25% open paths. This killed full-height dovetail notches,
  through-slot H-clips (three attempts), and generic top pockets via CSG.

  **One of those three has now been retested, and the rule did not hold.** The generic top
  pocket is a convex prism from below the pocket floor up past the plate top — it spans
  the whole rim cone band — and a cell region minus that prism comes back watertight,
  correctly wound, fold-free and at the right volume at arcSegs 6, 12 and 24. It is the
  box-minus-box class of §1 and it behaves like it. Every top-inserted key housing is
  built that way now.

  What is left of the rule is a warning rather than a ban. The failures it was written
  from all happened while `csgSubtract` was leaving T-junctions in everything it touched
  and the rim above the cones carried inverted triangles (§2a), and neither is true any
  more. The cone facets are still near-tangent to one another, so a cutter with its own
  near-tangent facets — the puzzle key's lobe is the one in this file — still dices the
  crossing into micron slivers, and some of those come back as coplanar folds. If you take
  a cut through the cones, measure it; do not assume either that it will fail or that it
  will pass.
- **Extruding non-planar quads on cones.** Corner-arc faces are conical — a quad spanning
  one is non-planar. **Emit triangles.** The same applies anywhere a face's four corners
  do not share a plane, such as a wall top whose height varies along its length.
- **Complex concave outline extrusions** minus large curved cutters. An L-shaped plate
  outline is exactly this — see the note on reflex corners below.
- **Cutters poking below z = 0** leave inverted fragments. `clampZ(polys, 0)` on
  `buildPiece` output is mandatory and already in place.
- **Wrong outline winding into `extrudePoly`** produces inside-out shells. Normalise CCW.
- **A helper that emits faces in a frame the caller chose cannot assume the frame is
  right-handed.** `profilePrism` normalises its profile to CCW in (u, z) and then emits
  sides and caps as though (u, z, v) were right-handed. The bins' scoop and label pass
  `(u, v) => [v, u]`, which is, and are fine. `snapTopClip` passes the identity, which is
  its mirror — so every face of the printed U-clip came out reversed. Watertight, zero
  bad edges, −8.84 mm³ of enclosed volume, for the life of the feature.
  `snapTopPocket`'s barb wedge had the same fault from the other end: its `map` is
  right-handed on the `-x` and `+y` seams and mirrored on `+x` and `-y`, and the wedge's
  five faces were written out by hand for one of the two, so half the sites on every
  top-snap plate carried an inside-out lip. Both now measure the frame — the sign of
  `e_v × e_u` from three probes of the mapping — and reverse to suit. **Anything that
  hands vertices to `makePoly` in an order fixed at authoring time has this waiting in
  it**, and nothing in either audit could see it until `test/orientation.js`.
- **An outline that doubles back on itself**, even by a fraction of a millimetre with no
  area between the two passes. See the note under §1 on the puzzle notch. A *reflex*
  outline is fine — that one was blamed for years and it was never the problem — but a
  non-simple one is a self-overlapping cutter wearing a disguise.

Three related traps in the supporting code:

- `clipToRect` is textbook Sutherland–Hodgman with **no concave handling**.
- `earTriangulate` fails **silently** on malformed input — it breaks out of its loop and
  returns a partial triangulation rather than throwing.

  The version of this that is hard to spot is a call that fails silently for years and is
  then *rescued* by an input it can make progress on. `directCellRegion` kept a vestigial
  second underside — a `triangulateRing` keyhole cap over the annulus `annulusStrip`
  already covers — and on every plate the tool has ever shipped it returned **zero**
  triangles, because a four-corner outline keyholed against the socket ring is precisely
  what the ear clipper gives up on. Nothing was wrong, visibly. Hand it an outline with a
  rounded corner and it makes partial progress instead: 37 triangles where the annulus
  needs 68, laid on top of the cap that was already there. 47 boundary edges, and the only
  caller that passed a rounded outline was the test tile, which is a shipped download.
  **A call whose correctness depends on the ear clipper continuing to fail is not
  correct.**
- **A polygon whose vertices have drifted off its stored plane will hang `BspNode.build`.**
  The build takes its splitting plane from one of the polygons it is sorting; if that
  polygon's own vertices no longer classify as coplanar, nothing lands in the node, every
  polygon goes to the same child, and the child makes the same choice forever. It grows a
  tree until the heap dies.

  `splitPolygon` now treats a polygon carrying that exact plane as coplanar whatever its
  vertices say, which makes progress unconditional. That guard is not belt-and-braces:
  **`healCsgSeams` deliberately breaks the plane/vertex agreement**, because a repaired
  polygon keeps its parent's plane while its vertices may have moved by up to `VTOL`, and
  the sub-triangles of a centroid fan inherit that plane rather than deriving one from
  three nearly-collinear points. So drift is a normal condition here, not a bug, and the
  shortcut is what makes it survivable.

  Everywhere else, keep planes and vertices together. `transformPolys` does **not**: it
  is for export, where nothing reads a plane. Use `movePolys` for anything a BSP sees.

## 3. The derived design law

> **Every cut is shaped so it stays inside a safe zone.**

The safe zones are: the wall vertical band (lateral ±2.15 from the wall centreline,
z 0.7–2.5), a solid floor pad below all ring geometry, and z ≤ ~2.4 ceilings.

Where a feature must cross the rim, it is built as a clip plus directly-constructed
liners and boxes — never CSG. If you add a joint type, obey this or you will rediscover
the failure modes expensively.

**Corollary for non-rectangular plates:** force a split at every reflex corner so every
*piece* stays a convex rounded rectangle. The concave outline then never gets extruded as
a single shell, and the failure mode is structurally out of reach rather than merely
avoided by care.

## 4. The bins engine

`src/bins/bin.js` contains **no CSG at all**, deliberately. Everything is direct
construction plus overlapping shells, so none of §2 is reachable. Keep it that way:

- Features that look like subtractions can be **added** instead. A scoop is an added
  prism, not a curved cutter. A label tab is an added prism, not a cut.
- Magnet pockets and screw holes in the feet are **built, not cut**, which keeps the rule
  above without needing an exception to it. A holed foot is the plain foot made of pieces
  that leave the holes empty (`holedCell`): left and right bands, the foot's own rings
  clipped by a vertical line inside the 17.00 arc centre and swept up the spec profile
  exactly as a plain foot is, so they carry the cone faces triangle for triangle; front
  and back bands clipped the same way across y and held 2 BLOAT past the side bands' line
  so the two never share an arc face; two boxes crossing the middle; and one column per
  site, a stack of tubes from `wallRing` whose outer square and inner hole are sampled on
  the same rays from the site's centre, so they pair index for index and never reach
  `earTriangulate`'s keyhole path. A site with no hole is a plain box. Every hole sits
  inside the narrowest part of the foot, so no piece touches a cone, and the audit slices
  a holed foot against a plain one to four decimals to prove the outside did not move.
  A screw over a magnet is three openings stacked, each inside the one below — the pocket,
  a slot across its flats, a square across the slot, then the round hole — so where two
  tubes overlap by BLOAT the opening left is the smaller one and nothing fills. The screw
  runs up past the foot, so with screws the slab from 4.70 to 6.05 is split per cell the
  same way in all three bodies (rectangle, solid, carved) and the floor grows to 1.85.
  The audit probes every site of every holed build from the bed: the hole's roof has to be
  where it was asked for, and an unholed site has to be solid, because a foot with its
  holes left solid is just as watertight as one with them open.
- A **half-size bin** (0.5, 1.5, 2.5 cells on either axis) stands on **quarter feet** in
  both axes (`binFeet`): the same sweep as a whole foot on rings 10.5 mm in on every side,
  keeping each level's corner radius, so its corner arcs stay on the 17.00 centres and it
  seats in a corner of a standard socket with a whole foot's clearance (`fit-check.js`
  measures it from the spec). Nothing else changes: the body, lip, lid, dividers, scoop
  and label already came from an outline that takes any size. A whole bin keeps whole
  feet, built in the same order from the same numbers, so it is byte for byte what it
  was, and `bin-audit.js` holds a dozen links from before half sizes to their STL
  digests to keep it so. A half-size bin builds **no holes** (`feetHolesOff`): a plate's
  magnet is 2.5 mm off a quarter's centre towards that socket corner, so which way a
  hole would have to go depends on where the bin sits. The audit slices every quarter
  against the spec and probes the line between quarters from the bed, because a
  half-size bin on whole feet is just as watertight and the body sets its footprint.
- **Holes across the floor** for what goes in a bin (AA, AAA and 18650 cells, hex bits)
  are built the same way, not cut. The block they are in is one convex **tile** per hole:
  the hole's share of the cavity, a BLOAT past halfway to each neighbour and a BLOAT into
  the wall, closed round its hole by `wallRing` from two loops sampled on the same rays
  from the hole's centre (`holeTiles`). The cavity outline a tile is clipped by carries
  points on its corner arcs only. With roundRect's straight-run points in it, a point
  fell in the strip two tiles share, both tiles carried it, and every case in the audit
  read 2 to 4 edges used four times. The audit probes every hole's centre down to the
  floor and the block beside the first one, so a block with its holes left solid, or no
  block, fails there however watertight it is.
- **Finger slots** in the top of a wall are not cut either: they are built the way a
  lowered wall is (`fingerSlots`). Each slot's profile points go into the shared split
  lists of the wall's straights, so the outer and inner rings still pair index for index,
  and the top of the wall is lowered at those points after `edgeHeights` has set it. The
  profile is the slot on the wall's inner face, where a finger goes: sides at 70 degrees,
  under the 75 the audit holds every wall's top edge to. Both rings take the same
  fractions of their straights, and past a 3.35 mm wall the outer straight is the longer,
  so on the outer face the slot is that much wider and less steep; up to 3.35 mm the
  rings share their corners' centres and the slot is worked out as it always was. A slot
  takes the lip as a lowered wall does. There is one per compartment, between the
  dividers as built (`dividersBuilt`, none on a bin with holes), clear of a removable
  one's rails and the gap between them. A slot on the back takes the label shelf's place.
  A slot on the front holds the scoop under its bottom. The slots stop over the block of
  holes across the floor. With a back slot those holes are laid out as with no shelf
  (`floorPlan` asked with no label) when that builds the back slot, a slot in every other
  wall the shelf's layout puts one in (wall by wall, not slot by slot: a wall left with
  fewer counts as kept), and no fewer holes (past `HOLES_MAX` it builds none). Otherwise
  they keep where they are with the shelf (`holesGaveWay`, which says why), and the slots
  are whatever builds over them, as before: if the block is too high for the back one
  even then, the shelf stays. Either way it is one more `floorPlan`, not a loop.
  With removable plates the front and back walls are settled first, on their own
  (`fingerWall`): only the dividers across meet them, and those are counted without the
  ones along. So `plateLayout` cuts the plates across to the scoop a front slot holds,
  the smaller of that and the plates' own cap, stands the plates along on it and counts
  them on it, and `railedLimit` keeps no plates along in front of a shelf a back slot
  takes away, notches and all. With holes across the floor there are no dividers, so the
  whole plan is settled at once, over the holes as built, and the wall is the one built
  over them, or none; `floorPlan` works out a bin without its dividers with none given,
  so that does not ask itself. Not quite always: with a back slot over a shelf, whether
  the holes take the shelf's room can turn on whether the dividers they would leave
  allow a slot in another wall, mostly a lowered front, which a plan settled without any
  does not know, so on a few such bins it finds the shelf kept and no holes where the
  bin is built with them. That only moves the field for plates along, on a bin built
  with none, and as it was before. Whether a bin has any slot at all is settled between
  the dividers it counts, and a slotted bin builds no lip, so no notches:
  `dividersBuilt` counts the plates with the lip's rule and without it, and takes the
  count without it where a slot is still built between those plates (settled with them,
  `fingerSlotPlan` given the count), and otherwise keeps the lip and its count. Counted
  so, the bin is marked `lipTaken`. In the engine only `lipNotched` reads it, which
  drops the lip's rule and its corners for that bin wherever they are asked: in the
  count, and in the reasons Checks gives, as `dividersWhy` asks `railedLimit` and
  `plateLayout` of the marked bin. On the page `setDividerLimit` reads it as well, and
  holds the field for the plates across to `dividersBuilt`'s count, as the one along
  always is, since more plates across can leave no slot and bring the lip back. The bin
  keeps its lip as asked for all else, and above all for its holes, which are laid out
  clear of the lip before the slots are settled over them. Asked as a bin with `lip`
  false, its holes had room it does not give them, and a row that is not built held its
  back wall too low for a slot. Checks and the fields go by the bin counted without its
  lip then (`countedAs`), so neither names a lip it does not have, and each field is
  held with the count the other asks for, as a plate along can close a side slot and a
  plate across a front one.
  The lip's rule only binds on plates packed a few millimetres apart, with no room for a
  slot between them, so the walls their ends meet have no slot either way, and the slots
  in the others stay where they were, as do the rails beside them. So a bin with a slot
  between the plates its lip allows has one between the plates without its lip as well,
  and is built with those: Checks never has a slot to blame for fewer plates.
  `fingerSlots` hands its answer to `buildBin` and `insertPlan` (`floor`), so the page
  counts the holes that are built, and to `binVolume`, which weighs the bin from it: no
  lip, the dips (`area`, the mean of the wall's two faces, times the wall) off the walls,
  the shelf left off with a back slot, and the holes where the plan has them. The scoop
  both build and weigh is `scoopBuilt`'s, which holds it under a front slot. A bin with
  no slots built gets the same split lists and holes it always had, so it is byte for
  byte what it was, and weighs what it did. The audit reads every slot's bottom and sides
  off both faces of the mesh, and weighs slotted bins against what their meshes enclose.
- **The light base** (`lightBase`, issue #21) hollows the feet without cutting them. Each
  foot is one closed shell (`lightFoot`): the plain foot's rings, unchanged, swept up and
  capped underneath; an annulus at footH + BLOAT in to the cup's top ring; the cup's rings
  swept back down; its floor capped facing up. The cup's rings are roundRects with the
  foot's vertex count on the spec profile offset in by t square to each face, so they
  pair index for index and nothing reaches earTriangulate (`lightCup`). The slab over the
  feet becomes a collar of one convex tile per foot, built the way `holeTiles` builds a
  block of holes (checkerboard overlaps, `tileLoops`, `wallRing`), whose opening sits a
  BLOAT outside the cup's top ring; and the wall ring starts at the slab's old bottom
  (footH − BLOAT) so the strip between the tiles and the outline is wall. The tiles reach
  into the wall, so by the rule below they keep off the ring's start: they start at
  footH − 0.6 BLOAT (4.72), 0.02 mm over it and still buried in every foot's top, which
  leaves the collar's underside between the feet 0.02 mm up inside the plain bin. t is LIGHT.t up
  to a 1.26 mm wall and grows with the wall and the clearance, measured, until the
  opening sits a BLOAT inside the cavity; where that leaves the cup's floor under
  LIGHT.open each side, the bin keeps its solid base. So do a solid block, a carved shape,
  magnet and screw holes, holes across the floor, fixed and removable dividers and a
  built scoop (`lightWhy`, which the page shows in Checks), all of which need the floor
  or the foot whole, and an edge bin (#16), whose edge feet are narrowed on one axis while
  the cups, the collar's tiles and `binVolume`'s pockets are square. A bin that does not
  ask for it is every shell it was, in the order it was, and its link has no new field. The audit builds light bins with every option
  and holds them closed, wound, on the plain foot's outside triangle for triangle, on the
  plain bin's outside crossways from 4.70 to the floor, hollow where the probes say, at
  least 1 mm thick (0.995 to the chords' sagitta), and weighed by `binVolume` within 1.5%
  of their meshes. A label shelf's 45 degree underside comes down to the feet's top
  (`shelfFoot`), so on a light bin whose shelf is deeper than the room over the floor it
  stands in the back row's pockets; `binVolume` puts that back (`shelfInPockets`), and the audit weighs a
  grid of 108 shelf, floor and height combinations to hold it there.
- **No wall, and nothing standing on a bin's floor, starts on the plane the feet end on.**
  The feet's shells end in caps at footH + BLOAT (4.80), and a wall that starts there lies
  face to face with them. The floor clamp in `floorTop` keeps the slab's top off that
  plane, but a carved bin's panels start a BLOAT under the floor, so any floor of 0.1 mm or
  less put them on it: at 8 segments their corner sectors and the feet's corner arcs shared
  edges (32 used four times on one cell, 48 on a U), and at 12 and 24 they shared only the
  plane, which an edge count cannot see. A rectangle's wall ring (`zBase`) and a carved
  bin's panels (`wallProfile` in `carvedBody`) both start no lower than `WALLS_FROM`,
  footH + 1.4 BLOAT (4.82): 0.02 mm over those caps and 0.08 under the thinnest slab's top,
  so the walls are still buried in the slab. Holding the panels there changed only carved
  bins whose built floor is under 0.12 mm.
  A rectangle's fixed dividers, removable rails, square-ended scoop and block of holes
  across the floor start a BLOAT under the floor too, so a floor of 0.1 or less laid them on
  the caps the same way, with no edge in common; the scoop over a thin wall's rounded
  corners starts half a BLOAT under it, which put it 5 microns over the ring's start.
  `WALLS_FROM` does not do for them: they reach a BLOAT into the walls, so starting there
  they would lie on the ring's own bottom, and a floor of 0.119 already put them a micron
  under it. Under any floor thinner than 0.12 none of them starts lower than `PIECES_FROM`
  (`pieceFrom`), footH + 1.6 BLOAT (4.83): 0.01 mm over the ring's start, 0.02 under the
  thinnest floor, where an open wall's top and the foot of the scoop's curve are, and 0.07
  into the thinnest slab. That changed only rectangles with one of those pieces and a built
  floor under 0.12 mm; every other bin is byte for byte what it was. Thicker floors start
  them where they always did, which at exactly 0.12 is `WALLS_FROM` itself, the ring's start.
  The audit counts the faces on the caps' plane at the thinnest floors, carved bins and
  rectangles with those pieces, against the same bins at 1.2 mm; and on the ring's start,
  for the rectangles, against the same bins at 0.5, where the ring starts there and nothing
  else does.
- Every rounded square in a bin shares the corner-arc centre **17.00 mm**
  (`41.5/2 − 3.75`). That constant is what makes clearance uniform around the perimeter
  instead of binding at the corners. See [socket-clearance.md](socket-clearance.md) for
  what happens when two mating profiles disagree about it.
- All rings in one bin must share a vertex count so the skins stitch. `SSEG` is a
  constant, not a parameter, for exactly this reason.
- **A block of fixed dividers does not end where the scoop and the shelf end.** The scoop,
  the label shelf and every divider run a BLOAT into the walls they meet, so their ends
  share one plane at each wall. Fixed dividers thick and many enough merge into one block
  that fills the cavity from side wall to side wall (`dividerSpans`), and its ends can
  land on that plane too: a 0.5x0.5 with a 5.9 mm wall and 2 each way put them exactly
  there, and the block shared an edge with the scoop and one with the shelf, or every edge
  with the block the other way. Or they can land flush with the cavity's inner face, where
  the square scoop has an edge a BLOAT under the floor, and share it: a 1x0.5 with a
  4.1 mm wall and 5 along it. The divider fields and the link reader never ask for that
  many, but Apply to all bins, Split this bin to fit the bed and Fill the rest copy counts
  onto smaller bins without that limit, so the page did build these. So a plain block's
  end within ten times WELD of either plane runs on to 2 BLOAT into the wall (`wallEnds`),
  or to half a BLOAT in where going further would take it through the rounded corner
  (walls of about 1.14 to 1.18 mm). A flush end that would stand out through the corner
  even then (walls of about 1.12 to 1.14 mm, where the scoop and shelf are already cut to
  the corner) is left where it is, as is a block already cut to the corner. Only bins with
  such a block change; the audit builds every count that ends on either plane, and welds
  those just off them.

## 5. Verifying a change

Manifold checks read **zero** for everything the audit does not name. The old advice here
— judge against a ~20% bad-edge baseline, because overlapping shells are the deliberate
construction — was wrong twice over. Overlapping shells do not produce bad edges: each
shell is closed on its own, so every edge is still used exactly twice. The 20% was holes,
and treating it as normal is what let them stay for the life of the project.

Four configurations still leak: three of them corner bosses that abut, and one that only
the engine can build, mounting sites moved in close at a small pitch, whose pockets come
out open by a few slivers as they do on main (it is there for the retry that throws; see
the mounting pockets below). They are
**quarantined by name in `test/plate-audit.js` rather than excused here**, so the summary
line cannot say "watertight" over them. Do not generalise from them to a new tolerance
for nonzero counts; the whole point of naming them is that the number for everything else
is zero.

**A configuration with no case is worse than one with a quarantined case**, and this file
had four of them. `keyInsert: 'top'` had never been built by the audit in any of its
housings, and all four were open — 3536 bad edges on the H-clip, 7796 on the puzzle key,
overwhelmingly use-count 1. See §1 on `clipConvexPrismTop` for why. Worse, three cases
that *looked* like coverage were not: `9x9 bowtie`, `9x9 puzzlekey` and `9x9 snap` built
the same bowtie plate three times, because the key's shape comes from `cfg.keyType` and
only the page ever kept that in step with `cfg.connector`. The puzzle key had never been
built at all, and had been leaking 14 edges a plate throughout. When you add a case, check
what it builds, not whether it passes.

Read the edge-use histogram the audit prints before deciding what a leak is, because two
very different bugs both show up as "bad edges":

| use count | meaning |
|---|---|
| **1 or any odd** | open boundary — a hole, always a real defect |
| **4, 6, even** | two or three shells meeting face to face — no hole |

`baseMode: 'bosses'` is entirely the second kind: corner bosses of adjacent cells abut on
the cell boundary instead of overlapping by `BLOAT`, so every shared face is counted
twice, and no edge is ever used once. Bloating the bosses would fix it, at the cost of
changing their footprint. Far better than it was (2964 and 8332), still not fixed.

**The page counts the first kind, on every piece it builds.** It used to look at nothing:
a piece that came out open downloaded like any other (#95). Now `runBuild` counts each
piece's odd-use edges (`openEdges` in `core.js`, keyed to the same thousandth as
`checkManifold`, and a few times quicker), and Checks names a piece that has any, with
Download left on. Odd uses only, for the reason in the table: a warning on every
corner-pocket plate would be one nobody reads. It is a net under the audit, not a
replacement for it. It cannot see folds (§5a). A design known to leak is pinned as a
quarantine in `test/plate-audit.js`, which fails if one grows and again when one is fixed,
and #95's were, until they were. The five wall-key designs of #89 and #95 that folded, or used edges four
times, came off that list fixed (§6, the line face and the last cut taken again), and so
did #95's three open ones: its pocket roof at 42 mm (§6, a cutter open before it cuts
anything), its vertical edge at 37.85 mm (a face that keeps a plane its corners have
left) and its bottom-face corner at 35.52 mm (both nudges go along one diagonal). All
eight are held there to building closed and unfolded, in the mesh and in the STL read
back, and the list is empty.

Corner bosses are built only on an open underside (`cornerBosses`). A floor under the
sockets, a key housed in the floor (2.8 mm), the puzzle's lobes (2.6) or Extra floor,
stood round the 2.6 mm bosses and sealed their pockets in it (#70); with one, the plate is
built as a solid floor builds it, pockets and the floor's growth included, and Checks says
so. A joint cut from beneath where four cells meet (a wall key's recess, an H-clip's or a
dovetail's notch; the puzzle's lobes always have their floor, so no boss stands by them)
is taken out of the bosses as well as the cells, after their pockets; the bosses used to
stand in the whole housing. Cut plainly, the housing's outline went into the boss and
into the cell it shares faces with, and into both of two bosses meeting across a cell
edge: an H-clip at 42 mm went from 40 edges used four times a piece to 59 and 68. So a
boss a housing reaches stops a `BLOAT` short of the piece's edge, the two either side of
one housing are built as one solid, and the cut is moved two `NUDGE`s into its own boss,
so its walls stand off the cell's. (One `NUDGE` is not enough: a cut that comes out open
is taken again a `NUDGE` along a diagonal, the cell's and the boss's alike, and that could
put the boss's walls back on the cell's: 52 more four-use edges in a piece, on a wall
puzzle key at 36.13 mm.) That leaves fewer four-use edges than before (31 a piece for that
H-clip) and none used once. Two `NUDGE`s keep the walls a `NUDGE` apart or more along
each axis while at most one of the two cuts is taken again, and that is all they promise:
with both taken again, a wall square to x can stand where the cell's does (both of
`cutAgain`'s nudges go up y, so one square to y cannot), and a wall that runs along the
diagonal the cut is moved on is not moved off the cell's at all. A boss is its pocket's
depth and 0.8 mm (a magnet) or 1.0 (a screw head) tall, up to 2.6, and one whose top
stood level with the ceiling of the cut that reaches it (a dovetail's notch 2.4 mm, an
H-clip's recess 2.3, a wall key's 2.0) came out open there, at every pitch the cut
reaches it: 4 to 13 open edges a piece beside a dovetail (a 1.6 mm magnet or a 1.4 mm
head), 9 to 30 beside an H-clip, and 4 to 8, 9 to 18 and 25 to 74 beside a bowtie, a snap
clip and a puzzle key in the walls. Beside the dovetail, 0.01 mm off the level either way,
none did. Such a boss stands `MOUNT_LEVEL` over the ceiling, with a pocket from above
cut from that top.

A boss's pocket is a lottery of its own: default screws in a one-cell piece left 3 to 6
open edges on a boss's underside at 22 of the 901 pitches from 34 to 60 mm that take
them, and a 9.1 mm magnet at 39.46 mm 12 a piece, with no joint at all. So every boss's
pockets are cut again (`cutAgain`) when they come out open. A boss no housing reaches is
cut again only then, and is otherwise built byte for byte as it was: a pocket that comes
out closed with a face turned over (13 more of those pitches) has the fold
`unfoldFinished` lays out again, and every one of those pieces was watertight and
oriented. A boss a housing reaches is new, and is cut again when a pocket comes out
turned over too, as the joint's cut is; the shorter boss draws the lottery at other
pitches (34.64 and 34.72 mm, in four one-cell pieces with dovetails).

The joint's cut in a boss is a lottery too, and `cutAgain` does not always win it: a wall
puzzle key at 36.92 mm with screws (a 2 mm hole, a 7.1 × 0.8 mm head), four cells
square, kept a cut with a face turned over in two of its four pieces after every try,
three folds on the bed a piece, about one build in 3,600 of bosses a joint reaches. So
such a cut is taken again moved two `NUDGE`s the other way along one axis, then the
other, then both, and the first that comes out clean is kept; if none does, the first
stands. Each stands as far off the cell's walls as the first, and none nearer the
pockets.

With nothing under the sockets a cell is its rim alone, from the bed up, and at small
pitches a boss's pocket runs in under it: the rim stands 2.85 mm in from the cell's edges
at the bed and 2.15 from 0.7 mm up, and further in at the socket's rounded corner, which
is the way every pocket faces, while the pockets sit `holeOffset` from the cell's centre
whatever the pitch. The pocket was cut from the boss alone, and the rim, a shell of its
own, stood in it: a 6 mm magnet from beneath at 34.5 mm had 14.6 mm³ of rim in each
pocket, in 41% of its columns, 1.8 mm³ at 36.13 mm, and the default screw's head 13.2
mm³ at 34.5, all with Download on (#83). So where a pocket runs more than `MOUNT_SEAM`
into the rim, the rim is cut away under that corner's boss in every whole cell: a box
from under the bed to under the boss's top, two `BLOAT`s in from the cell's edges and
the boss's inner sides, whose faces stand off every face of the boss's. Cut along the
pocket's own walls instead, the rim split on the boss's lines where both stand on the
piece's edge: six more four-use edges at 34.5 mm. The box's top is the middle of the
widest gap between the planes it could meet (the rim's rings, the pockets' floors and
roofs, a joint's cuts and housings), level with none. Over the boss the rim is the
socket's wall, and is not cut: a hole that opens on the boss's top, a magnet from above
or a screw's shank, is held `MOUNT_SEAM` clear of it by `mountLimits` (`rim`), as a solid
floor's is held to its socket floor. That takes 2.5 mm off the cap of a magnet from above
at 34.5 mm (6.3 to 3.8) and 2.4 off a screw's hole (6.2 to 3.8), and 2.4 off the magnet's
at 38 (9.7 to 7.3); from 40 mm the boss is the tighter cap. A magnet from beneath and a
screw's head lose nothing, and a pocket the rim does not reach is built as it was, byte
for byte.

A boss meets a rounded corner of the plate by being cut to it (`clipToPlate`, #86). A boss
is a quarter square from its cell's corner, built square whatever the plate does there,
and the plate's outline rounds each corner it owns with `NARC` (10) chords. So with no
margin, or a small one, the boss's corner stood out past the arc: a tab as tall as the
boss, up to 2.6 mm, r(√2 − 1) out at an outer radius r (1.66 mm at the default 4, 0.83 at
2, 1.99 at 4.8, at every pitch), 0.95 mm with margins of 0.5 mm. It stays inside once both
margins pass 1.17 mm, or once one is none and the other reaches 4 mm, and a boss that does
is not touched. The rest are clipped to the outline itself (Sutherland–Hodgman,
`clipToConvex`) wherever that leaves the plate no worse than the square boss (below), so
the boss's outer corner takes the outline's chords: as many sides round the corner as the
plate has there, on the same points. A boss's pocket, its cut and a joint's housing are
made from the clipped boss as they were from the square one. One
that stands out by under `FLUSH`, 0.01 mm, is not clipped either: its new points would
stand a few microns from the cell's own, under the weld's reach, and at margins of 1.17 mm
(0.0022 out) a plate at 34 mm with screws had 3 open edges the base lacked.

Three things about the clip are there because the plain one cost edges. The corner cell's
wall stands on the same points as the clipped boss, so a chord of the plate that is a side
of the boss is the wall's face for face, and its bottom edge at the bed is used four
times: 37 more edges a plate at 42 mm with no margin (40 to 77). A side of the clipped
boss that runs along a chord has a point put in the middle of it, the same solid with
edges the wall does not share. That is true of a part of a chord as well as a whole one,
where a margin's region ends on the cell's edge and shares the rest of the chord with the
boss: 2 more edges at 36 mm, radius 2, margins of 0.55 and 0.52 mm (the side is 0.049 mm).
Not of a side under 0.03 mm (`SHORT`), whose middle would stand a few welds from its ends:
a corner that stands out by a hair leaves two such sides beside the arc's point, and a
point in the middle of each left 6 to 8 open edges with magnets at margins of 1.1682 to
1.1692 mm.

The third is where the clipped boss's points start. `earTriangulate` fans a convex shape
from its last point, and when the corner stands out by a hair (0.005 to 0.02 mm) the clip
leaves a side a few hundredths of a millimetre long beside it. A fan from the far end of
the side that meets it makes a triangle 12.5 mm long and a few microns wide. A plane of the
pocket's cut crosses its long edge and the side 2.4 microns apart, the weld keeps two, and
the wall takes one point and the cap the other: 3 open edges a piece, in 5 of the 142
designs a scan of margins at 42 mm found in that band. Snapping the clip's points to their
neighbours only moved which designs. So the clipped shape is wound counter-clockwise and
ends at its point farthest from the new ones, the fan's apex, and none of the thin
triangles has a long edge along a side.

A boss is cut only where the cut one is no worse than the square one, and is otherwise the
square one, built as it always was, tab and all. Two things made it worse (the review of
#90). One is a bore the arc comes near. A cell's pockets sit `holeOffset` from its centre
whatever the pitch, s = pitch/2 − 13 in from the cell's edges (2 mm at 30), and
`mountLimits` holds every bore `MOUNT_WALL` (1 mm) inside those edges, which the square
boss stands on. With no margin the arc passes r − (r − s)√2 from the site, nearer than the
edges once s < r, below a pitch of 26 mm plus twice the radius: 1.17 mm at 30 mm with the
default corner and 0.81 mm at 4.88. A 1.8 mm magnet there broke through, a window in the
outer wall 1.2 mm along the arc and up to 2 mm tall that the tab had covered, with every
edge round it closed, so no edge count saw it (the audit reads the wall for it now); and
pockets that stood at the arc came out with faces turned over (6 folds at 29.5 mm with
margins of 0.2 mm and a 1.3 mm magnet, and at 33 mm with the largest corner and a 4.8 mm
magnet). So a boss is cut only where each of its bores, out to its widest corner, stands
`MOUNT_WALL` inside the arc as well, measured to the circle the chords are drawn on (a
site at the arc's centre keeps the wall it has to the cell's edges, though the chords sag
0.006 mm inside the circle at a 2 mm corner, 0.012 mm at the default 4 mm and 0.021 mm at
the 6.93 mm the page allows at most, so a bore's corner can stand that much under
`MOUNT_WALL` from the outline: no open edge, fold or window comes of it), and where no
joint's cut comes within `MOUNT_WALL` of the corner's square (none does on any design the
page takes, see below; the audit has no row asserting it). In the
review's sweeps (7,649 designs, 5,952 built, 3,737 with a boss out by 0.01 mm or more) that
kept the square boss on every corner of 268 and on some corners of 91 more, at pitches of
29.5 to 37 mm with a corner of 3 mm or more, mostly with no margin and a bore at its cap,
which keeps it below a pitch of 26 mm plus twice the radius; in 42 of them a bore would
have broken through. The other way, refusing such sizes in `mountLimits`, would have
taken magnets and screws off plates the page builds today (with no margin at 30 mm and
the default corner a bore has 0.17 mm of room) to remove a tab the plate had always had.

The other is the lottery. The cut boss's cap is fanned from its far corner to every point
the arc puts on it, and a spoke 15 or 16 mm long can pass within a micron of a corner of
the pocket's mouth, where the weld loses a sliver: 3 open edges at the bed or the top, at
the defaults with screws at 36.42 mm and on three plates with a 2 mm corner from 29.5 to
33 mm, where the square boss built closed, and none of `cutAgain`'s tries closed them. So
the cut boss is cut again when it comes out turned over as well as open, then with its
cutter turned a 28th of a turn, as a cell's pockets are, which closed those four; if it
still comes out open or turned over, or a try throws, the boss is the square one. In the
same sweeps 11,760 bosses were cut, 6 needed the turned cutter (3 open edges, or 2 to 4
faces turned over, the first time) and none fell back; in 4,000 one-cell plates with four
rounded corners each, 18 of 10,878, and none. A boss is a closed shell of its own, so one
that comes out closed with nothing turned over leaves its piece no more open and no more
folded than the square one: shells that each close can only add an even count to an edge
they share. That is why the test is on the boss and not on the cell or the piece. It reads
what `csgSubtract` already reports, so a boss that comes out right the first time costs
nothing more, and one that is not cut costs nothing at all.

What it leaves is one kind of bad edge, which the audit names and pins by its count: **a
cut boss and the shell beside it on the same points of the arc, edges used four times**.
The shell beside it is the corner cell's, its wall or the margin's region it carries. Both
are closed and their faces at the edge lie in one plane and face the same way, so the edge
is used four times and never once, and nothing folds; a slicer's outline of the layer is
the same region either way. It comes three ways. A side along a chord under `SHORT`, left
without a point in its middle (above), shares its bottom edge with the wall, and every
chord is under it at a corner under about 0.19 mm (2r sin 4.5° < 0.03): 9 or 10 such
edges a corner, 14 to 34 at 0.09 mm. The point put in the middle of a chord can land where
the side of a margin's region, 0.1 mm past the margin into the cell, crosses that chord,
and the half chord from the arc's point is then both shells' (36 mm, a 2 mm corner,
margins of 0.2 and 0.3 mm: 2 more). And a joint's cut from beneath splits the cell's walls
at its ceiling (2.0 mm for a wall key's recess) where a plane of the boss's pocket splits
the boss's at the same height, so the two share the vertical edges at the arc's points from
the bed up: two pieces with a wall bowtie, puzzle key or snap clip, or an H-clip, from
beneath. In the review's sweeps 69 of the 3,469 designs the clip changed have more of
them, 517 in all, none open: 60 the third way (1 to 22 each in the sweeps, every one with a
joint from beneath; a two-piece 2 x 2 with a wall bowtie at 40 mm has 26 more than main),
7 the first (9 or 10 each, a corner of its own of 0.09 or 0.19 mm) and 2 the second (1
each). None of them is cheap to keep off soundly: a point in the middle of a
side under `SHORT` opened edges (above), moving the chord's point off its middle only
moves which margins it lands on, and the third would need the boss to stand off the
cell's walls along the chords, a change to how the outline and the boss share points.
None was made.

The other way to keep a boss inside, stopping it a `BLOAT` short of the arc as it stops
short of the piece's edge, was tried and left: the rim's box over it (#83) has to be
clipped too, or the outer wall has a 0.05 mm slit where the box reaches it, and that clip
drew open edges at pitches 30 to 34.5 mm in pieces whose pockets run in under the rim. No
joint's housing reaches a boss at a rounded corner of a plate a page can ask for, since a
housing is cut where four cells meet; the paired and housed bosses are clipped all the
same, so that `clipToPlate` is the one place a boss meets the outline.

`connector: 'puzzle'` used to be listed here as the first kind, and it is **no longer
open anywhere**. It is worth reading how, because it needed two unrelated fixes and the
lesson generalises: **an even count and an odd count on the same case are two separate
bugs, and clearing one tells you nothing about the other.**

- The holes — 30 edges used once, 40 used three times — were the cutter's outline
  doubling back on itself; see §1. The reflex outline it had been blamed on for years was
  never the problem.
- What that left was 24 edges used four times: cancelling slivers on the notch's cavity
  ceiling where it runs under the socket's corner arc. Those were repaired in
  `healCsgSeams` rather than in the shape. The arc's facet planes are near-tangent to one
  another, so `a`'s tree dices the ceiling into micron slivers and the weld folds a
  couple of them into spurs — a face that is real surface everywhere except for one
  out-and-back excursion, which no single-face test could see.

What was quarantined after that was **`connector: 'puzzle'` at every smoothness**, and it
was the second kind: exactly one edge per notch, always used 4, never once. The lobe's far
pole points along the seam, the boundary between two cell regions runs along that same
line, and both regions cut the same notch — so both carried the apex vertex and the
vertical edge either side of it. Two closed shells sharing an edge, the bosses bug in
miniature.

**"12 and 24 carry none" was in this paragraph and it was wrong**, and the way it was wrong
is worth more than the number. At those smoothnesses the two regions happened to subdivide
their copies of the apex edge at different heights, so the four uses landed on two
different edges and the count read zero. Changing the floor cap of a padded cell from an
ear clip to a fan — a change with no connection to the joint at all — made the two agree,
and the defect appeared at 12 too, at exactly twice the size (the edge is split in half
there, so 14 rather than 7). It was called "deterministic, not luck" on the strength of a
sweep over four smoothnesses and six drawer sizes, and the sweep was measuring a
coincidence that held across all of them. **An edge count that depends on two shells
disagreeing about where to put a vertex is not evidence of anything.** Moving a margin's
cut, which has nothing to do with the joint either, later flipped three clean puzzle
pieces into leaking ones the same way.

It stayed quarantined for a while because every fix to the **notch** costs joint geometry.
Sliding the joint 0.09 mm along the seam gets the apex out of the overlap band and lands
the lobe on the socket's flat wall at x = 2.15 instead, opening five real boundary edges.
Reshaping the lobe so no vertex sits at the pole changes the notch's reach, and the audit
asserts that reach to 1e-9 against the tab it mates with. **The fix was to move the region,
not the notch**: `buildPiece` starts the region past the pole half a BLOAT beyond it rather
than a BLOAT short, so the pole is inside one region only. The two regions still overlap,
from that edge to the neighbour's, and the notch is the same notch. The three puzzle cases
are out of quarantine, and the audit has a puzzle plate with four different margins by a
4 mm corner as a case of its own.

The puzzle **key** had the identical defect from the identical cause — 14 edges a plate on
every floor mount — and it is fixed rather than quarantined, which is the difference
between a cutter that shapes a pocket and one that shapes a mating face. `keyHalf` now
cuts the lobe into an **odd** number of segments so no vertex lands on the pole, and
inflates the arc by `1/cos(Δ/2)` so the facet that spans the pole still reaches the
nominal radius. The pocket comes out the same size to the micron and up to 26 µm looser
elsewhere, which is the harmless direction. A notch that a printed tab has to enter has no
such slack. If you take the notch on, the rule to aim at is the one the dovetail obeys by
accident, and that the notch now obeys by having the boundary moved:
**a cutter straddling a region boundary must cross it with a face, not a vertex.**

Run the headless audits:

```bash
node test/plate-audit.js
```

```bash
node test/bin-audit.js
```

```bash
node test/fit-check.js
```

`plate-audit.js` builds **every piece** of a split plate, not just the first — an earlier
version checked `pieces[0]` and passed while measuring a piece that had no notches at
all. It also asserts **enclosed volume** on the minimum CSG and union cases, and that
matters more than it looks: `healCsgSeams` optimises connectivity directly, so
"watertight" is a metric it can satisfy by construction. Volume is the independent one,
and it is what showed that the screw counterbore had never really been cut.

It also measures the **puzzle joint off the built mesh** — the throat, the reach and the
lobe of the cavity against the same three on the tab. That is there because the fix for
the notch's holes was a change to the notch's outline, and a change to a cutter's outline
is one edit away from a change to the fit. Nothing else in the file would notice: a joint
0.3 mm slacker is exactly as watertight and prints exactly as well, right up to the point
where the pieces will not hold together. If you touch `puzzleShape`, that section is what
tells you whether you touched the joint as well as the mesh.

Two of its sections exist to catch a defect that has no mesh symptom at all:

- **The housing has to be built, not merely closed.** A top-insert plate with the pocket
  never cut and the cup never added is watertight, correctly wound and passes everything
  else. So the audit drops a vertical probe down the middle of the first key site on each
  piece and requires the highest surface over that point to be the pocket floor rather than
  the plate's top face, and requires the piece to have gained shells against the same plate
  switched to bottom insert. Reading it as an area does not work: the clip pocket's walls
  come up flush with the plate top and hand back almost exactly the area its cavity took.
- **A parameter has to reach something.** Every cfg the cases hand to `core.js` goes in
  through a Proxy that records which keys were read, and the union has to cover `DEFAULTS`.
  `cfg.outerRadius` and `cfg.cornerRadii` were dead for the life of the project — tested
  against `piece.col` and `layout.cols`, which `computeLayout` has never produced, so every
  corner flag was `undefined === 0` and no exported plate ever had a rounded corner, while
  the page offered a control for each of the four. `DEFAULTS.bowtie` was dead too, copied
  into state on every clearance change and read by nothing. Neither could fail a test,
  because a dead parameter breaks nothing. This is the assertion that a dead one breaks.
  It proves less than it sounds — a key read and thrown away still counts — but it is
  precisely the failure that got past everything else.

## 5a. Orientation is a separate question, and it needs three checks

`checkManifold` counts how many triangles touch an edge. That number is blind to which
way any of them faces, so a mesh can be watertight, report zero bad edges, and still be
wrong. It let two defects ship. `annulusStrip` capped every cell rim with a fifth of its
triangles facing downwards for the life of the project (§2a.3). `snapTopClip` — a part a
user prints and presses into a joint — was inside out from the day it was written, at
−8.84 mm³ (§2).

`test/orientation.js` runs three tests, used by both audits. They are genuinely
independent; **none of them implies another**, and it is worth knowing which one bites,
because they call for different fixes.

| test | catches | misses |
|---|---|---|
| **signed volume, per closed shell** | a shell built entirely backwards — `snapTopClip`, the carved bins' reflex fillet | anything where the flipped area is a fraction of one shell; anything planar |
| **directed-edge balance** — every edge traversed as often one way as the other | a patch whose winding disagrees with its neighbours' | a *wholly* inverted shell (reverse every triangle and every edge is still balanced); `annulusStrip` |
| **coplanar folds** — two triangles on a two-manifold edge, same plane, opposite normals | a surface doubling back on itself — `annulusStrip`, CSG sliver spurs | nothing else; it is narrow on purpose |

The middle row is the one to be careful about. It is the textbook orientation test and it
is easy to assume it covers the rim cap. **It does not.** Reverting the `annulusStrip`
fix and measuring: signed volume `1340.010167086673` at arcSegs 6, identical to fifteen
digits with the fix in place, and zero directed-edge imbalance, at every smoothness. Both
are blind for the same underlying reason — the strip is a *combinatorially valid*
triangulation that folds back on itself in space, and the cap is planar, so Green's
theorem telescopes the signed areas to outline-minus-ring whatever the orientations. This
is the same trap that killed the deleted rim-cap assertion further down this section.
Only the fold count moves: 12 at arcSegs 6, 12 at 24.

Two things the checks must **not** treat as defects, and do not:

- **Volume on an open shell is meaningless.** The divergence theorem needs a closed
  surface; on an open one the tetrahedra do not cancel and the number is arbitrary. A
  top-insert hclip pocket reads −359 mm³ inside a 27 mm³ bounding box. Volume is asserted
  only on shells every edge of which is used an even number of times.
- **Abutting shells are not inverted shells.** `baseMode: 'bosses'` puts two
  correctly-wound shells face to face, as the puzzle lobe apex used to put them edge to edge.
  Their shared edges come out balanced 2 and 2, and the fold test only looks at edges used
  by exactly two triangles, so it never sees them. Measured clean on every quarantined
  case.

Four orientation defects are quarantined by name rather than fixed, on the same terms as
the leaks. The plate audit holds its three to their size on file, piece by piece or plate
by plate, so a quarantine for a few folds cannot wave through more:

- **The carved bins' reflex fillet**, in `test/bin-audit.js`. One inside-out closed shell
  of 212 triangles per reflex corner, −214.259 mm³ (−282.322 on the taller `bigL-5x4`), so
  every L, U, T, staircase and notched footprint carries at least one. It is a sign error
  in `sweptSector`: that helper builds an annular sector as `outer` CCW then `inner`
  reversed, which only traces anticlockwise while `outer` is the larger radius. Convex
  corners pass `[CR, CR - t]` and are right; the reflex fillet passes `[CR, CR + t + OVER]`
  and reverses the loop, with nothing downstream renormalising it.
- **The H-clip put in from beneath, at pitches just past where keys meet**, in the joint
  section of `test/plate-audit.js`. Four coplanar folds on a piece, a sliver of the bed
  face by the clip's pocket turned over, no edge open; on main the same plates and the
  same counts. The section builds every joint Checks names in place of keys that meet,
  and finds it on 8 of the H-clips it builds, wherever the pitch is 14.1 mm more than the
  field.
- **Two plates only the engine can build**, mounting sites 2 or 3.5 mm from a cell's
  centre (`holeOffset`, which the page does not set) at small pitches, in
  `test/plate-audit.js`. A bowtie's cup in the wall at 14.5 mm keeps folds by the cup
  where main has them, fewer of them (6 and 3 on two pieces, against main's 10 and 5).
  Puzzle tabs at 20 mm keep three on each of two pieces, at a 3-corner sliver the weld
  turned right over, which faces the wrong way however it is laid out; main builds those
  two clean, and the sliver came with the puzzle notch's pole moving into one region.

  The top-inserted wall cup for the puzzle key used to be quarantined here too: 12 coplanar
  slivers of about 1e-4 mm² on 3 of the 4 pieces at arcSegs 12 (14 on main), none at the
  arcSegs 6 the tool ships. It is the only key housing whose cutter crosses the socket's
  *corner* cone, where a lobe arc and a cone arc cross at a shallow angle, both made of
  near-tangent facets (over segment counts 17/19/21/25/33 the same plate ranged from 0
  folds to 89, with no monotonicity: a sliver lottery). The slivers stand on edge, and
  laid out on the finished piece (`unfoldFinished`, below) they fold no more.

  The puzzle fit sample used to be quarantined here for six slivers of 5.2e-5 to 5.5e-4 mm²
  on two of its four tiles, and it is clean now. The honest account is that the coupon's
  tiles went from 8 mm deep to 10 — because a top-insert cup's wall needs the room — and
  the cutter's planes now graze the tile's corner arc somewhere else. Nothing in
  `csgSubtract` changed. If it comes back, that is what it is.

One kind of fold is fixed rather than quarantined. Where `healCsgSeams` welds a vertex
onto its group it can land a thousandth or two across the line of its neighbours, and the
face it mends comes out with a dent too small to see. Fanned from its first corner, or
from its average, one sliver of the fan can lie back to back with the face: three coplanar
folds by a puzzle notch, in the bottom face beside a mounting pocket, or in the side of a
puzzle tab. A mended face whose plain fan lays a triangle within 8 degrees of back to back
with it is laid out again from the first of these that is sound: each of its corners in
turn, then ears cut in its own plane. Sound means every triangle has area, is wound the
face's way and lies within 60 degrees of it, and no diagonal is already an edge of another
face. A face with nothing sound goes out as it was. The face's own average is not tried:
over the page's designs below it laid out nothing a corner did not, and through the engine
alone it traded folds for open edges on two pieces (3 and 14 edges), which no corner and no
ear did anywhere.

Nothing else is touched. The first version of this took any face whose fan turned a
triangle back by the sign of its normal alone, and a third of the faces it touched over
the random mount designs below (341 of 1,081) had no fold in them: slivers that lean or
stand on edge. Laying those out again made some pieces worse through the engine alone
(folds against an H-clip pocket's wall, edges used four times by a bowtie's cup, a
turned-over sliver re-wound against its neighbours; three rows of the plate audit hold
them), and dropping the ears instead let a page design fold again (the audit's dent
between two straight runs). Widening it again inside `healCsgSeams`, with the checks
above, does not pay either. Taking as well every face whose fan folds within itself, or
turns a triangle back, or stands one more than 60 degrees off the face, leaves fewer
engine-only pieces with any defect (316, 282 and 216 of 2,060 against 410, over the
designs named below), but each of the three puts the bowtie cup row's edges used four
times back, and the wider two open a hole in an engine-only piece that only folded. A
face laid out differently there is cut again by whatever comes next, and the next cut
goes differently: sound triangles do not make a sound cut.

Every face `healCsgSeams` lays out again on the page's designs had a fold in its plain
fan, by `test/orientation.js`'s own test: 740 over 3,893 random mount designs, 195 over
1,200 random puzzle designs, 188 over the 960 joint designs below. Through the engine
alone (595 designs at 14.3 to 17.5 mm pitches with the mounting sites moved in) it lays
out 5,944 faces, and 10 of them had no such fold: 3 laid a triangle within 3 degrees of
back to back with the face, 7 one between 3 and 8 degrees. The first version laid out
578 like that there. A face whose plain fan lies right is laid out exactly as before, and
so is every plate with no such face.

What does pay is the same care on the finished piece, where nothing cuts it again. A
sliver can stand on edge and fold against the face beside it, or against another sliver
of its own face, without lying back to back with its own plane: the side of an H-clip
pocket put in from above, with the clearance at the top of the field, at the pitches
Checks offers it. With only the faces above laid out again, 68 of 5,202 such plates
(14.3 to 15.95 mm every 0.05 mm, rows, columns and both, every 0.02 of the field) fold
more than they did under the first version, though less than on main, and the plate
audit holds one of them. So `unfoldFinished` takes each polygon of the finished piece
whose plain fan (from its first corner, as the STL is written) lays a triangle more than
60 degrees off its plane and has a triangle in a fold, by the orientation test's own
rule, and lays it out from the first of its corners, or failing those ears in its plane,
that is sound: every triangle has area and lies within 60 degrees of the plane, no
diagonal is an edge the piece already has, and no triangle lies back to back with the
one across its edge (positions keyed to a thousandth, as both checks key them). An edge
of the polygon stays an edge and a diagonal is new, used by the polygon's own two
triangles, so it cannot open a hole or use an edge four times, and it adds no fold.

Every polygon it lays out was in a fold, by that rule. It touches none on the 3,893
random mount designs, the 960 joint designs or the snap wall sweep; 2 over the 1,200
puzzle designs, the last two puzzle folds; 466 on 183 of the 5,202 H-clip plates from
above (folded plates 90, against main's 659 and the first version's 231) and 80 on 40 of
the 5,202 from beneath (27, against 86 and 67); and through the engine alone 592 on 128
of 595 designs, finding 13 more folded with nothing sound (pieces with any defect 207 of
2,060, against main's 1,132, the first version's 348, and 410 with only the faces above
laid out). It also clears the puzzle key's wall cup at arcSegs 12, which was quarantined
for its slivers (above). No piece it touched is worse in any of them. With nothing to lay
out it is a scan of the polygons, 2 ms of the 330 the page as it opens takes to build;
where it lays some out it tables only the edges near those, 3 to 8 ms on the H-clip
plates.

Over 960 designs of eight joints (five pitches, four clearances, rows and quads, three
corner radii) main has 528 folds on 134 pieces and this has none; over 1,200 random
puzzle designs none of the 4,686 pieces folds, where 144 of them fold on main.

A warning about writing checks for this file. The rim-cap check originally asserted two
things and claimed they were complementary: no triangle inverted, and the signed areas
summing to outline minus ring. The second cannot fail. For **any** complete pairing of
the two loops the interior spokes cancel and the sum telescopes to that value by Green's
theorem, whatever the orientations — it passed at 1e-13 on the fully broken code at every
smoothness. A check that cannot fail on the bug its own comment describes is worse than
none, because it stops anyone looking. It is now a triangle count instead. This project
has shipped three tests that passed while measuring nothing; do not make it four.

`bin-audit.js` checks footprint and height against the published spec, `zmin ≥ 0`, and
slices the real mesh at five heights to compare flat half-width *and* corner reach.
`fit-check.js` measures bin-to-socket clearance, deriving the bin from the published spec
only — **never from `src/core.js`**. Keep that independence: deriving the reference from
our own geometry would make any shared error invisible.

Other standard audits, from the original development (they need `trimesh`, which is not
currently installed):

- **Socket count** — section at z = 3.5 (or ztop − 0.7 with pad), count closed loops with
  both spans in **36–41.5 mm**. Looser windows false-positive on 42.1 mm cell rectangles.
- **Open-path count** — `sec.to_2D()`, count `not e.closed` across ~10 z levels. Baselines:
  dovetail / puzzle / snap-floor / bowtie-floor **0**; hclip-bottom ~22; wall keys ~36;
  puzzlekey ~46; top-insert cup ~100.
- **Occupancy probes** — matplotlib `Path` even-odd on section loops. Known traps:
  parity **lies** wherever shells intentionally overlap, so probe only single-shell
  locations; `trimesh`'s `discrete` silently drops unclosed loops, so regions near
  intended openings render empty; and never slice exactly on a coincident plane — offset
  by 0.03–0.13.
- Every config: assert `zmin ≥ −0.001` and `zmax ≤ H + 0.05`.

## 6. Things that are not what they look like

- **`arcSegs` is a fit parameter, not a rendering knob.** At 6 segments the inscribed
  polygon's sagitta on r = 4 is ~0.034 mm. Raising it to smooth the preview loosens the
  physical fit against third-party bins. Measured contribution to corner clearance:
  0.014 mm.
- **Raw mesh volume is not filament.** The overlapping-shell construction double-counts,
  and slicers infill anything thick. Estimate analytically from parameters: thin features
  at full density, thick blocks as shell + infill × core. For a bin that is `binVolume`
  in bins/bin.js, from the numbers `buildBin` builds from, held to within 1.5% of what
  the mesh encloses (test/enclosed-volume.js), and a carved shape to within 0.3%, by
  estimate.spec and by the bin audit: its own cases and 40 bins drawn at random from a
  fixed seed, walls 0.4 to 10 mm. Over 3157 bins swept, whole, half and carved, walls to
  10 mm, edges lowered and open, it came to 0.995 to 1.005 of it, and the carved ones
  to 1.000. Over 1100 bins with finger slots, every combination of walls, lowered and
  thick walls, scoops, shelves and notes, holes, removable plates and half sizes, it
  came to 0.998 to 1.001, the lowest those whose shelf has a note raised on it, whose
  letters it leaves out.
- **A mounting pocket's size is the size across its flats.** Every bore is a polygon, 14
  sides for a magnet and a counterbore and 12 for a shank, and one with its corners on
  the size asked is narrower than that across its flats: the default 6 mm counterbore was
  5.85 mm, the 3 mm shank 2.90, a 10 mm magnet's pocket 9.94 even with its 0.1 mm press
  fit at the corners. So every bore stands its corners 1/cos(π/n) of the radius out and
  its flats on it, and the magnet keeps its 0.1 at the corners where that is further, up
  to 7.77 mm. A screw gets no allowance on top: its head drops into the counterbore,
  which the field already sizes with room round it. `MOUNT_BORE` says each bore's sides
  and corner radius, and the largest size whose corners fit a room; `fastenerCutter` cuts
  what it says, and `mountLimits` measures each bore as that polygon (`boreReach`) and
  reads its sizes back from it, so the shape is decided in one place. A counterbore is
  cut only over a shank it clears, its flats outside the shank's corners: the hole over
  cos(π/12), and 0.01 mm more. Narrower, the 14 flats cross the 12 corners and the two
  cuts' walls weave round the hole, and here and there a cell leaked by the hundred (#73:
  2.03 mm over 2 with the corners on the sizes, 2.046 over 2 and 1.034 over 1 with the
  flats). Such a head is cut as none, as one no wider than the hole always was. A
  counterbore whose corners come within 0.05 mm of the magnet pocket's is cut at the
  pocket's (`MOUNT_BORE.head.cut`), and where it reaches the pocket the two are cut as
  one prism: both are 14-gons on the same rays, and a hair apart, where one stopped
  inside the other, they left a ring that thin. Standing its flats on the size put the
  default 6 mm head's corners 0.022 mm inside the 6 mm magnet's, and 3 mm deep under the
  6 × 2 magnet from beneath it left 6 edges open a cell at 42 mm, the test tile among
  them; main's head, its corners on the size, stood 0.1 off and built closed. A head in
  the band is cut up to 0.1 mm wider or narrower across its flats than typed, and
  `mountLimits` reads it back as cut (`head.fitsCut`). Out of the band a corner of the
  counterbore can still stand on the plane of one of the pocket's flats, or a corner of
  the pocket on one of the counterbore's, and the strip the BSP splits off along it came
  out folded: the head at its 13.6 mm cap at 42 mm, 1.5 deep under the default 6 × 2
  magnet from above, folded the default plate 160, 120, 128 and 96 times a piece, folds
  as the audits count them, two faces with area back to back in the mesh. Where a
  corner of either comes within 0.01 mm of a plane of the other, the counterbore is
  turned half a facet, π/14, about its axis (`MOUNT_BORE.head.turn`), which puts its
  corners midway between the pocket's, each 0.18 mm or more off the other's flats under
  a magnet of 3 mm or more; its flats stand where they did, so the head fits as typed,
  and the shank's turn and `mountLimits` go by it turned. So the limits are measured on
  the bore as cut, turned where it is turned, and a head that turns can be given
  another cap, and other sizes refused beside a joint's cut, than one that does not: of
  1,034 designs drawn with a head near a size that turns, the turn moved the limits of
  302, the head's cap by up to 0.4 mm up or 0.3 down. Measured both ways with the tighter
  kept, the limits would hold still but come down for every head (0.1 to 0.3 mm on 28 of
  140 page designs at five pitches). Turned less, the corners stayed near each other's:
  π/252, with the same 0.01 mm, moved the limits less (102 of the 1,034, a tenth at
  most), but left a 13.582 mm head 0.251 deep under a 6 × 3 magnet from above open by 12
  edges a cell at 42 mm, and three more designs open or with shells touching, that π/14
  builds closed. Its counterbore's roof also split, where a socket's sloped facet crossed
  it 0.04 mm from the pocket's corners, into triangles with no area: the fold test
  rightly leaves them out, but single precision in the STL gives each a direction, and
  read back the default plate's STL showed 147 folds where its mesh had none. π/126
  opened a design that π/14 builds closed. The shank is turned π/84 about
  its axis where one of the counterbore's corners, or one of the magnet pocket's, would
  otherwise stand within 0.01 mm of a flat's plane carried on past the shank
  (`MOUNT_BORE.hole.turn`, which goes by the counterbore as cut, and by the pocket's
  corners alone where no counterbore is cut: a 5 mm magnet from beneath that holds a
  5.12 mm head whole over 4.18 mm left 12 edges open at 42 mm unturned, and the same
  shank under the magnet from above with no counterbore 30): the BSP splits a magnet
  pocket's floor or roof
  along that whole plane, the weld pulled the corner onto the split, and the plate came
  out open by the dozen round every site (#74: 136 edges a piece for 1.0353 mm under
  1.0873 with a magnet from above at 42 mm, on main; and 26 a piece at 41.24 mm for a 3 mm
  shank under a 7.3 mm magnet from above, whose corner stood 0.4 microns off a flat). The
  two pockets' corners stand on the same rays, so where π/84 would bring one within 0.01
  mm of a flat, the shank takes the step of the 24 across those 30/7° that keeps both
  furthest off. A shank has to clear the magnet pocket it runs through as it would a
  counterbore, and `mountLimits` refuses a wider one, which the field says
  (`throughMagnet`): the pocket's flats cross the shank's corners, the walls weave, and
  no turn kept them closed (5 mm under a 5.1 mm magnet and a 5.4 head at 42 mm left 47
  edges turned for the magnet's corners). On every shank taken, turned, no corner of
  either comes within 0.003 mm of a flat, and none within 0.0039 but under a magnet on a
  shank under 1.2 mm; a shank no corner came near is cut as before. The page reads
  the shank again after the head and the magnet, since its turn and that cap go by both.
  `MOUNT_BORE.screw` says whether a design's counterbore is cut, how far out its corners
  stand, and how far it and its shank are turned, for the cutter and for `mountLimits`,
  which measures that counterbore and that shank turned.
- **The socket's corner clearance is not uniform.** Known, documented, deliberately not
  fixed — see [socket-clearance.md](socket-clearance.md).
- **The plate's outer corner radius has a ceiling, and it is the socket's.** Both the
  plate's corner and the socket's are rounded squares about the same corner, so the arc
  eats towards the rim as it grows: on the stock profile they meet at about 5.0 mm and
  `buildPiece` caps at **4.88**, leaving 0.2 mm of rim. It is not a safety margin invented
  for tidiness — at 6 mm a screwed plate opens 1168 boundary edges, which is the arc having
  cut away the very rim the mounting cutter still has to pass through. Past the cap the
  corner cell has nothing left to hold a bin down; a drawer with a rounder corner than that
  wants a margin, not a rounder plate. The old cap was half a cell, which is a number with
  nothing behind it.
- **`clipToRect` and `earTriangulate` never see the outer corner arc on a plain plate.**
  Everything they are handed there is a four-cornered rectangle, which is why two separate
  latent defects — the vestigial `triangulateRing` underside, and the ear clip's chords
  skimming the mounting cylinders — only surfaced once the radii were connected. If you
  change what the outline is made of, re-run the audit with magnets *and* screws on: they
  are the cases with cutters close enough to a cap's triangulation to feel it. The fan
  that replaced the ear clip felt it too, more rarely: a spoke a few thousandths from a
  corner of a cutter's wall is crossed by the two sides meeting there a couple of
  thousandths apart, `healCsgSeams` welds the two crossings, and the sliver of floor
  between them and the corner goes. One cell with magnets from below was quarantined for
  that until `fanCentre` moved the fan off any spoke so close. That is not the only way
  in: two of a cutter's sides, carried across the cell as planes by the BSP, can cross a
  spoke 0.031 mm apart, or a weld on the pocket's ceiling can land a hair past
  `healCsgSeams`' tolerance, and the same sliver goes. So `healCsgSeams` says when its
  result is still open (`.open` on what it returns), and `buildPiece` cuts that cell's
  pockets again: the cutters in the other order, the cell's faces in the other order,
  the cutters turned a 28th of a turn, moved 1.7 microns along the diagonal one way and
  then the other, and last one site at a time. A cell that closes first time,
  nearly every one, is built exactly as before. Over 3,893 random mount designs (magnets,
  screws or both, from below or above, 42 or 50 mm, one to three cells each way, random
  margins and corners) none is left open, where main leaves 30; 8 cells were cut again,
  for a second in 25 minutes of building. Only a cell open by at most 24 edges is cut
  again (six at each of four pockets). Cells cut again have been open by 1 to 24 edges,
  and cells open by 21 and 24 have closed; none open by more than 24 has. Over a broader
  2,163 random mount designs, 99 cells were cut again (open by 1 to 23) and 51 closed,
  and none of 2,733 cells open by more than 24 closed on any try. Of those tries only
  the turned cutters closed cells nothing else did (26 of the 51). Both orders reversed
  at once, once a fourth try, closed none that one of the first two had not, and is no
  longer taken. The nudges and the one site at a time came later: of 687 random page
  designs with a solid floor, the first three tries left 6 open and all of them leave
  4, none worse. A try that throws (the turned cutters there reach `healCsgSeams`'
  T-junction pass limit) is passed over and the first cut stands, where it used to fail
  the whole build. With screws, a cell whose pockets come out closed but with a face the
  repair left turned over (`.turned`) is cut again the same ways, and kept on the first
  try that is closed with nothing turned over: turned half a facet off the magnet pocket,
  two of a counterbore's flats can stand square to the cell's x edges, and a 3.89 mm head
  1 deep over a 1.01 mm shank under a 3 × 2 magnet from above folded 3 times a cell at
  45.16 mm with a dovetail and at 44 mm on one cell, where main builds both closed; the
  turned cutters close it. Over 2,366 designs with screws drawn round the counterbore's
  turn, 49 were cut again for it, 4 that folded build closed, none came out worse, and
  building took 1.5% longer. Without screws nothing is cut again for it, so those designs
  keep main's bytes. The socket floor is a fan too, from the cell's centre, and a pocket
  from above or a screw's shank stands on it: an 11.1 mm magnet from above at 48.55 mm has
  a pocket corner 4.7 microns from one of its spokes, by `fanCentre`'s measure, and loses
  the sliver there, six open edges in every cell that no try closed. How near is not what
  decides it: main's pocket for that magnet has a corner 1.0 micron from the same spoke
  and is closed. A cell still open after its tries, with an open edge at the floor's
  height, has that floor fanned again by `fanCentre`, clear of those corners, and where
  the fan moves, every cut is taken again on it. Only then: a 6 mm magnet from above at
  42 mm has a spoke 2.3 microns from a corner in every cell and is closed, and a cell open
  somewhere else (a pocket meeting a joint's housing) gains nothing from a new floor.
  Corners, not every point a wall stands on: where a counterbore and its shank were
  unioned, the BSP split each flat of the shank along the head's planes, and with those
  split points counted as well (24 on the socket floor, against the shank's 12 corners)
  a 2.4 mm shank under a 4.8 mm head at 44.08 mm, loose, had a point within `FAN_CLEAR`
  of every centre `fanCentre` tried. The fan stayed put and the cell shipped six edges
  open. From the corners alone it moves 0.2 mm and the floor closes.
  The bottom face is refanned the same way (#92). Its first fan keeps clear of every
  point where the mounting cutters' walls stand on it, split points included, and where
  a counterbore or a shank nearly as wide as the magnet pocket it opens into was unioned
  with it, those are 140 points a cell against 56 corners: no point `fanCentre` tried
  was clear of all of them, the fan stayed at the cell's middle with a spoke 5 microns
  from a corner of a pocket, and 6 to 12 edges a cell were open at 42 mm. The first fan
  from the corners alone closes them too, but it moves the fan of designs that build
  closed as well (283 of 1,210 drawn round those sizes), and every one of those would
  come out other bytes. So what a refan does is fan one face again from another point,
  clear of the corners of the cutters' walls where they stand on it, and take every cut
  again on it: the face is the same flat face, the solid is the same, and only the
  triangles the cutters' planes cross differ. It is taken only on a cell still open after
  its tries, with an open edge at that face's height, and only where the new fan point
  is not the old; and the new cut is kept only if it comes out closed with nothing turned
  over, sharing no more edges with the shells built beside it (the socket floor's keeps
  one that is less open and no worse). A cell that comes out closed is built as before,
  so a design that builds closed keeps its bytes. In the 4.16 × 2 family (shanks 2.1 to
  2.58 mm under a 4.34 mm head, from beneath at 42 mm) all 98 shanks that were open
  close, and of 2,851 heads under a 6 × 2 magnet from beneath with a 3 mm hole 3 deep,
  570 of 571; the 3.909 mm head's 12 open edges are on the magnet pocket's roof, 2 mm up,
  not on the bottom face, so it is not refanned (the cutter itself was open there; see
  "A cutter can be open before it cuts anything" below). A design with a cell refanned takes
  about 10% longer to build (689 such designs, 158 s in all on main, 175 s here).
  A corner boss's top is a cap as well, and is refanned the same way (#91). `extrudePoly`
  fans a convex cap from one corner of its outline (the ear clip takes the ear at its
  first point every time), which for half the bosses is the cell's corner. A spoke from
  there passed 1.3 microns from a corner of a 2 mm shank opening on the top at 34.32 mm,
  and 5.3 from a corner of a magnet's pocket from above at 34.73 and 38.95 mm, and the
  sliver went: 3 open edges a cell that none of `cutAgain`'s tries closed. The underside
  is fanned the same way, and a 4.9 mm magnet from beneath at 43.9 mm opened there. The
  cap is convex, so any point inside it will do: a boss still open after those tries,
  with an open edge at its top's height or its underside's, has that cap (or both)
  fanned again from the point `fanCentre` picks clear of the corners of its cutter's
  walls at that height (`refanCaps`), the pocket cut again, and the result kept on the
  same terms as the bottom face's. A boss that comes out closed keeps the fans from its
  corner.
  Only the bosses no joint reaches are refanned: over 3,824 designs with each joint that
  reaches the bosses, two pieces from 34 to 46.65 mm every 0.05, with screws, a magnet
  from beneath and screws, or a magnet from above, each at its cap, none of the 6,884
  bosses a joint's cut reaches came out open, so such a boss is built as it was. Of the
  47,416 others, 15 were open, five designs at 43.9 mm with a 4.9 mm magnet from above
  (its cap there), and each is closed by its refan. A design with a boss refanned takes
  about 8% longer to build (17 such designs, 2.3 s in all on main, 2.5 s here).
- **A pocket that reaches a joint's cut goes bad where the two ceilings are level.** A
  key's recess, an H-clip's and a tab's notch are all cut up from under the plate, as a
  magnet pocket from beneath and a counterbore are. Run into one, the pocket comes out
  closed at nearly any depth but one: the recess's 2 mm (a 2 mm magnet, the default counterbore)
  or the notch's 2.4 (the spec's 6.5 × 2.4 magnet), where the two ceilings share a face
  that two subtractions each split their own way. A bowtie in the floor at 42 mm left 12
  edges open at 7.9 mm and 19 at 10; puzzle tabs at 36 to 40 mm left 26 to 86 with the
  spec's magnet. All 86 pockets tried level with a cut went bad; 0.001 mm off it, 3 did,
  and 0.003 mm or more off it, none. Off the level it depends on the cut, and `mountLimits`
  measures every mounting site of a whole cell against each cut on the layout, by the
  pocket's own polygon (`boreReach`), not the circle through its corners:
  - **A key's recess, an H-clip's or a puzzle tab's notch takes no pocket.** A sliver in
    can go bad off the level too: 0.019 mm into a snap key's recess at 36.52 mm, with a
    0.5 mm fit clearance, on main at four depths. Let in wherever the magnet or screw stays
    clear of the key or tab, 7 of 2,519 such pockets at the default fit or tighter went bad
    (0.02 to 0.14 mm in), and 8 of 1,151 at looser fits (0.2 to 0.65 mm in).
  - **A dovetail's notch takes a pocket from beneath**, a sliver or deep, unless it is
    level with the notch (within 0.05 mm either way, `MOUNT_LEVEL`, measured to the
    micron) or the magnet or screw in it would reach the other piece's tab,
    which stands the fit clearance inside the notch. None of 3,699 such designs went bad,
    1,086 of them on the page's design at 40.5 to 44.5 mm. A 12.7 mm magnet at 42 mm, 2 or
    3 mm thick, is taken: its pocket is 0.04 to 0.09 mm into the notch and the magnet
    0.24 mm clear of the tab. 2.4 mm thick it is level, built 96 bad edges, and is refused.
  - **A pocket from above** meets any of them unless its floor stands a layer over the
    cut's ceiling.
  - **The housing a key is put into from above is cut, then built** (`keySiteOps`' cup
    and snap slot): a cavity is cut and a cup stood in it, a floor 0.6 mm thick under the
    key, its underside 1.4 mm over the socket floor (1.3 for a snap clip), and walls from
    there up, at a corner where four cells meet. Over a solid floor nothing reaches it. A
    corner boss's pockets do, and the housing is made after them, so it stood in them
    with Download on (#75): a wall bowtie at 36.13 mm left 1.3 mm³ in the four 6 mm
    magnet pockets beside the seam, in the top 0.6 mm of each, and a 7.9 mm magnet there
    1.45 mm deep, level with the cavity's floor, left 13 edges open a piece. `mountLimits`
    counts it as a cut from its underside up (`housing`), as wide as all it cuts or
    builds: a pocket from beneath clears it by stopping `MOUNT_LEVEL` under that, and a
    pocket from above or a shank, which go in through it, meets any it reaches. Of 17,820
    designs (every joint, both floors, magnets from both sides and screws, three layouts,
    54 pitches from 30 to 52.2 mm) that changes the limits of 1,280, every one with
    corner bosses and a key put in from above: wall keys up to 40 mm, the H-clip up to
    38.5 and a snap clip in the wall up to 35. Of the 1,771 caps it lowers, 1,573 stop a
    tenth or two short of the first size that meets the housing, and no size taken meets
    one. Where an H-clip's or a snap clip's housing reaches a pocket, the room it takes is
    inside the socket rim's corner, which stood in that pocket already with no joint at
    all (a boss's pocket may run under the rim, #83), so the pocket had no less room with
    the joint than without it. The plate can still come out open there: an H-clip from
    above at 34 mm took a 4 mm magnet from above with 4 edges open where the cavity meets
    the pocket's wall, with Download on. So the cap is held off every housing alike.
    Since #83 a pocket from above is held clear of the rim over its boss, and it meets the
    rim first at any fit clearance up to 0.25 mm (the default is 0.2), whatever the
    tolerance and rim cutoff: from 30 to 42 mm no such pocket then reaches an H-clip's or
    a snap clip's cup. A snap clip's fit stops at 0.3, and the rim comes first at every
    one. An H-clip's runs to 1 mm, and a looser one widens its cup until the cup comes
    first, so the housing's cap holds the pocket instead: from a fit of 0.26 at loose
    tolerance and rim cutoff 0.1 (0.52 at cutoff 1), from 0.42 at standard tolerance and
    the default cutoff (0.33 to 0.59 as the cutoff goes from 0.1 to 1), and from 0.4 to
    0.67 at tight. At loose, cutoff 0.1 and fit 0.3 that is a magnet from above from about
    32.3 to 34 mm and a screw hole from 32.1 to 33.8: at 33 mm a 2.1 mm magnet is refused
    at 2 for the housing, where the rim alone would take it.
    Over a solid floor, where nothing reaches the housing, the plate could still come out
    open beside it, and no cap was to blame (#85): a 6.3 mm magnet from beneath at 34.5
    mm, the cap there, left 4 edges open in A1 with an H-clip from above and 3 with a
    snap clip in the wall, with Download on, and a 6.25 mm magnet at 37.5 mm, well under
    its 9.2 mm cap, left 14. The pocket stops 2.2 mm under the cup (2.1 under the snap
    clip's slot); its planes do not stop. They split the cell's faces where they cross
    them, the weld can leave a split a few microns off its face, and the housing, cut out
    of the cell afterwards, crosses that face and comes out open. At 34.5 mm the pocket's
    flat nearest the junction crosses the side of the cell's region that stands a `BLOAT`
    inside the next cell 0.019 mm from the seam face, beside the corner the region's top
    is fanned from; the spokes are microns apart there, and the weld, which chains, put
    the side's top corner 3.4 microns off its plane, where the cavity's end wall, cut on
    the plane, missed it by 1.9 to 2.5 microns. The sizes that came out open follow that
    flat, not the cap: on the issue's layout, sizes 0.05 mm apart, 36 came out open, and
    33 of them, from 6.3 mm at 34.5 to 15 mm at 46, H-clip or snap clip, have that flat
    within 0.02 mm of the corner; they meet the cap at 34.5 mm only, and the other 3,
    H-clips, are other planes falling as badly. Moving the housing, as `cutAgain` does,
    leaves the face where it is. So a whole cell whose housing still comes out open has
    its pockets cut again the ways `settle` takes them, and the housing out of each, and
    keeps the first that comes out closed with nothing turned over and no more edges
    shared with the shells beside it. Of 38,013 designs the field takes from 30 to 46 mm
    (the H-clip and both snap clips put in from above or beneath, wall keys from above, a
    solid floor or corner bosses, three tolerances, two pieces to four and half cells), 176
    came out open, 1,072 edges, every one with its joint put in from above, and 7 of them
    folded too; all 176 come out closed with nothing folded, and no other design taken
    builds other bytes. No cap moves, so the ranges above stand.
  - **A pocket in a corner boss counts the same way**, since the joint is cut from the
    boss too (#70), and from above its floor is measured from the boss's top: wall keys
    and the dovetail reach a boss's pocket up to about 39 mm, the H-clip up to about 34.5,
    and nothing at 42.

  A pocket that stops short of a cut stops 0.01 mm short (`MOUNT_SEAM`): the weld in
  `healCsgSeams` takes points `VTOL` apart for one, and a thinner wall can come out welded
  through. 4 of 715 pockets less than 0.005 mm short went bad, and none of 1,941 from 0.005
  to 0.03 mm. Under a dovetail's notch that leaves a few hundredths of a millimetre of
  refused sizes below the largest, between the pocket that stops 0.01 mm short and the one
  that breaks in, about 0.02 mm wide and rounded out to the hundredth either side, as the
  field takes them: at 36 mm on the page's design 5.59, 5.6, 5.73 and 5.74 mm are refused,
  and 5.58, 5.61, 5.72 and 5.75 are taken. The page says so at the field and names the
  sizes taken either side. A corner boss's cut stands two `NUDGE`s along each axis off the
  cell's, up to 4.8 microns nearer a pocket (one 0.01 mm short of the cell's was 0.0051 to
  0.0070 mm short of the boss's), so in a boss a pocket stops that much further off.
  Counting a design's magnet, screw hole and screw head apart, at every 0.01 mm of pitch
  from 30 to 60 with the five joints that reach the bosses, that lowers 2,676 of the
  33,430 caps a joint sets (8%), all by a tenth but 6 of a dovetail's by a hundredth, and
  starts a dovetail's refused sizes a hundredth lower in 5,392 of its 24,008; nothing
  without corner bosses moves. Past the weld's reach there is still the
  lottery the room cannot see, about one design in a thousand, single sizes with clean
  ones on either side, and it needs the pocket and the cut together: a 14.1 mm
  counterbore 2.4 to 3 mm deep, 0.09 mm short of a dovetail's notch at 43.17 mm, loose,
  folds an edge at the notch's corner, byte for byte as main does, and is clean at 2.35 mm
  deep, at 14.075 and 14.125 mm across, at every size from there into the notch, and with
  no counterbore. A guard out that far would refuse sizes that build clean on both sides
  of it and still miss the next, 0.1 mm off.
- **A joint's cut is the same lottery, and below 16 mm it comes up often.** The socket's
  straight walls run only 2.5 mm either side of a cell's middle at 13.5 mm, so every
  housing, notch and clip pocket crosses its corner arcs and cones, at points that move
  with the pitch. Two planes crossing a face a couple of thousandths apart lose a sliver
  (open edges) or leave it turned over (a fold: two triangles back to back across an edge,
  which an edge count cannot see). From 13.5 to 16 mm every 0.01, at the clearances as
  they come, main took 14,194 plates of the smallest-pitch audit's joints and layouts and
  45 had open edges, 115 folds; the H-clip put in from above was open at a field of 0.74
  at every pitch. `healCsgSeams` now also counts the faces it leaves turned over
  (`.turned`), and `cutAgain` in `buildPiece` takes a joint's cut again while the result is
  open or turned: the cutters reversed, the faces reversed, the faces started a third and
  two thirds of the way round, the cutters moved 1.7 microns two ways, and each cutter on
  its own. A cut that is right first time, nearly every one, is built as before. One
  sliver no order of the cut kept: a bottom-cap spoke 8.1 microns from the corner of a
  puzzle notch's lobe (columns beside rows, 14.71 mm, field 0.3). `fanCentre` keeps the
  spokes clear of the joint cutters' corners now as well as the mounting cutters', with
  `FAN_JOINT` more room; a plate with no joint fans where it did.
- **Two cells can share an edge without either being open.** Cells overlap by `BLOAT`, and
  a cutter on the line between two is cut out of both. The BSP splits one cutter's faces
  along another's planes the same way in both cells, so a split inside the band they share
  is the same edge in two shells, used four times (229 of those 14,194 plates on main).
  `touchesBuilt` compares the two shells' edges inside the band, and a jointed cell that
  shares one with a jointed cell built before it is cut again (`TOUCH_TRIES`: each cutter
  on its own, the cutters reversed, the faces reversed, the cutters one at a time from the
  last), or else the earlier cell is; the top-insert pass does the same. Those only reorder
  the cut, and a split that comes from a plane of the cell's own can land in the same
  place every time, so a jointed cell that still shares an edge after both has its joint
  cut again with the cutters moved a `NUDGE` along one diagonal and then the other (#72).
  Puzzle tabs at a 0.35 mm fit clearance, four pieces meeting, left one edge used four
  times in two of them at every pitch from 31.6 to 52.2 mm: the plane of a socket wall's
  facet at a cell's corner crossed the notch lobe's face beside its pole 0.3 microns from
  where the side of the region across the junction crosses it. The lobe moves with the
  clearance and the facet with the rim cutoff and the tolerance, so it is one clearance
  for each: 0.349 and 0.35 at the defaults, 0.608 and 0.609 tight, 0.843 and 0.844 with a
  1 mm rim cutoff, and 0.102, 0.103 and 0.279 to 0.281 with 0.1. Mounting pockets
  do it with no joint at all: a pocket's wall, carried across its cell as a plane, splits
  the cell's side where it crosses it, and that side stands on the same plane as the
  neighbour's, so a split that lands on a corner of the neighbour's region is that
  corner's edge in both shells (a 21.7 mm magnet from beneath at 55 mm, 0.03 microns off;
  a screw shank 22.2 mm across its corners at 56.5 mm, on main too). With pockets on the
  piece, every cell and margin is checked against the shells built beside it (`settle`),
  and the pockets of one or the other are cut again moved 1.7 microns, turned a 28th of a
  turn, or both. The cut kept is the one that shares the fewest edges with every shell
  beside it: keeping one that touched fewer shells, as `settle` first did, left a cell
  built later sharing an edge nothing cleared (10.1 to 11.1 mm magnets at 47.91 to
  50.05 mm, clean on main). And once the cells are built, if the shells `settle` cut
  again have more bad edges with those beside them than they started with, or more open
  or turned over, they all go back to their first cut. That check sees only those shells
  and their neighbours as the cells left them: the dovetail and puzzle tabs are made
  after it, and the top-insert pass cuts its housings out of shells after it, so neither
  is judged by it. Two cups put in from above from each side of a piece one cell deep
  meet face to face at 14.44 mm (twice a cup's reach), and there they are built as one
  solid with `csgUnion`.
- **None of the fit clearance's ceilings that waited on a sweep can go up but the
  bowtie's, and the puzzle's runs on to 20.7 mm.** `connClrCeiling` caps the field for
  each joint, and five of its ceilings were set by open edges one step past them that
  `cutAgain` closes. Swept again on 2 × 2 and 1-cell pieces, every 0.01 mm of pitch over
  each ceiling's band, every 0.05 of the field past it and every 0.01 near a leak: the
  dovetail's step past its 0.3 is open still at one pitch (0.35 at 42.35 mm), and the
  puzzle key in the floor's past its 0.8 leaks at another (0.85 at 29.74). The puzzle and
  the puzzle key under 20 mm leak within two steps of their 0.3 (0.38 at 18.54 mm, 0.37 at
  18.07). The puzzle key's and the puzzle's are no longer holes: the joint's cut lands on
  the edge of the `BLOAT` band two cells overlap in, along a line that climbs with the
  field, and the two shells share that edge, as the dovetail's do from 0.39. The puzzle's
  line runs on past 20 mm, 0.05 higher every 0.16 mm (0.85 at 20.05, 0.9 at 20.21, 1 at
  20.53, 1.05 at 20.69), so its 0.3 holds on to 20.7, where the plain 1 mm has its step to
  spare. A ceiling goes up a step only where the field builds clean to the step after it,
  so all four stay. The bowtie in the floor under 20 mm leaked nowhere up to 1.05, at
  every 0.01 mm from 13.5 to 20 and loose and tight at every 0.1, and takes the plain
  1 mm. `test/plate-audit.js` builds each leak, which has to stay one and be refused, and
  the bowtie's step to spare and the step under the puzzle's line at 20.05 mm, which have
  to build closed.
- **A face that is nothing but a straight line has no middle.** A weld that closes a
  T-junction can leave three corners on one line. Fanned from its average, the spokes land
  a fraction of a micron from a corner and read, to `checkManifold`'s thousandths, as the
  face's own edges a second time (a puzzle key in the wall from beneath with magnets from
  above at 42 mm: four edges used four times). Such a face goes out as it is.

  "On one line" was tested exactly, and a weld leaves faces whose corners stand a hair off
  one: a wall bowtie put in from above at 37.5 mm, tight, with a 7.8 mm magnet (#89), had a
  sliver of four corners on the cup's wall where the socket's cone crosses it, all within a
  micron of one line, one straight run among them, so it was fanned from its average, and
  the average was 0.58 microns from a corner, in the same thousandth. The spoke to that
  corner was an edge from a point to itself, wound the same way twice, and the spokes
  either side the sliver's own sides again: two edges used four times. What the rule is
  for is the average landing on a corner, so that is what it asks now: a face whose
  average is in the same thousandth as one of its corners goes out as it is, as a line
  does. A fan like that always leaves such an edge in what the repair hands back; a later
  cut can weld it away, so the sweep below, not the argument, is what says no closed
  design changed. In it the rule changed the bytes of 9 designs, every one of them that
  bowtie's two edges used four times and one wound twice (37.4 to 38.05 mm, tight,
  7.8 mm), all clean now.

  Out as it is, such a face is fanned by `polysToTriangles` from its first corner, and
  where that corner is on the straight run the fan has triangles with no area: nothing to
  the mesh's counts, but float32 gives each a direction and the file reads back folded.
  Being only near a line, the face has corners off the run whose fan has area. So it goes
  out from the first corner whose fan is sound, as "back to polygons" means it (every
  triangle with area, the face's own winding, no diagonal already an edge), with no
  diagonal between two corners in one thousandth; from its first where none is. The
  bowtie's sliver already had one first. A 6 × 2 magnet from beneath over a 3 mm hole
  with a 3.909 mm head 2.598 deep, at 42 mm with corner pockets (#95, once its cutter is
  unioned again), had the counterbore's walls, 2 microns tall under the boss's top, come
  out as faces of nine corners, seven on the top's line, and its file read back with 45
  folds and 40 triangles with no area; from a corner below the line it reads back with
  none. That design is the engine's and not the page's: over corner pockets `mountLimits`
  caps a head's depth at 2.4 mm, and the page refuses 2.598 (on a solid floor it takes
  it, and that design reads back clean either way). No design the page takes has been
  found to need the corner choice: it never chose a corner but the first, and never fell
  back, in 4,093 page designs a review built, 524 more round this one, and 667 of mine
  where a counterbore's top stands within microns of a pocket's roof or a wall key is put
  in from above near the bowtie. It stays all the same. The line rule sends out whole a
  face that is only near a line, and this is what keeps that from writing a triangle
  with no area into the file, unless no corner has a sound fan, at no cost where the
  rule does not fire (it looks for a corner only where it does). The audit holds the
  engine's design to it, labelled as one the page refuses; from its first corner it
  fails there.
- **A last cut can fold the fan the cut before it left.** One cut can cross a facet just
  past `VTOL` from its corner, and leave a strip a couple of microns wide that the repair
  mends and fans from its average. That is clean as it stands. Every spoke of that fan
  runs within a couple of microns of the strip's sides, though, and the next cut's plane,
  crossing the fan near its average, crosses two spokes about a micron apart: the weld
  makes one point of the crossings and the strip's corner beside them, and a triangle
  turns over (#95). Under corner pockets at 45.3 mm with screws, a flat of the
  counterbore crossed a boss's inner arc 2.6 microns from a corner of it, and a wall
  bowtie's recess, cut from the boss after its pocket, crossed that strip with its
  2.0 mm ceiling; at 39.13 mm a wall puzzle key's lobe crossed the socket's corner facet
  3.1 microns from its corner, and the rim's box under the boss (#83) crossed the strip
  with its top at 1.35 mm. Two folds and three. `cutAgain`'s tries all leave it, and so
  do the boss's other `NUDGE` pairs: they move the cut in x and y, and a horizontal plane
  does not move with them. Whole, the strip is crossed only on its two long sides, 2.6 or
  3.1 microns apart, and nothing welds.

  So `healCsgSeams` keeps, on each triangle of an average's fan (`fan`), the face it came
  from, and a shell's last cut (`refold` in `buildPiece`: the joint's cut from a boss it
  reaches, the rim's box where nothing is put in from above after it, and a housing put
  in from above) that still has a face turned over after `cutAgain`, and would keep a fold in
  the finished piece (laid out as `unfoldFinished` lays it, counted as
  `test/orientation.js` counts it, `foldsIn`), is taken once more, as `cutAgain` takes it,
  on the shell with those faces whole (`unfanned`). It is kept if it comes out closed with
  nothing turned over and no fold; otherwise the cut stands. Only a last cut: a fold in a
  shell that is cut again need not last. And only where the fold would last: a face
  turned over that `unfoldFinished` lays out leaves the piece as it was, and so its bytes.

  Every repair keeps that note, for a retry about one design in a hundred wants, so it
  has to cost next to nothing. Kept in a WeakMap beside the polygons, it made every plate
  build about 10% slower where nothing new fires: the largest piece the page builds, 576
  cells with corner pockets, magnets and screws, took a median 11.6 s of CPU against
  main's 10.8 (+8%, in fresh processes, five each, interleaved; a review measured 10 to
  14%), and an 8 × 8 plate built over and over in one process 8 to 15% longer. On the
  triangles themselves, with the line rule's corner test done in numbers rather than
  text and the weld asking after `WHOLE` only once something is in it, the same runs come
  to 10.4 s (−4%) and to within 3% of main either way, which is the noise. Nothing copies
  a polygon but by naming its `verts` and `plane`, so a copy carries no note.

  The first form of this put those faces back and left them so, and the file a user
  downloads paid for it. A face put back whole is a face that was fanned because it has a
  straight run, and the cut taken again leaves most of them untouched: out of the repair
  as clean faces, whole, they reached the finished piece, and `polysToTriangles` fanned
  each from its first corner, where the straight run makes triangles with no area (the
  contract at "back to polygons" in `healCsgSeams`). The mesh's counts leave those out, as
  `test/orientation.js` does; float32 gives each a direction, and the STL read back had
  132, 73 and 95 folds at 39.5, 42.5 and 45.3 mm where the mesh had none, and main's file
  none. So each face `unfanned` puts back has a plane of its own (`WHOLE`), which every
  split carries to its pieces, and `healCsgSeams` counts a face on one as mended: one the
  cut leaves untouched is fanned from its average again, into the triangles it had, and a
  piece of one is laid out as any mended face is. At 45.3 mm the strip itself is crossed
  into two four-cornered pieces with no straight run, and goes out whole; at 39.13 mm its
  piece has three corners on one line and is fanned from its average. And the retry is
  kept only if the file is no worse than the cut it replaces, either: no more folds with
  its corners in float32, as `stlBinary` writes them (`foldsIn` with `written`), and no
  more triangles with no area (`flatIn`). The audit holds the five to the same, on each
  piece's STL read back; the first form fails four of them there.

  It is another tree as well, and that redraws a lottery the fan has no part in: a wall
  puzzle key put in from above at loose tolerance, where the socket's cone crosses the
  cup (#89, 39.5 mm with the 11.2 mm magnet at its cap, and 42.5 mm with 5.8 mm, the same
  place on both, turned about the junction). There the cell's own planes meet on the
  cup's wall: the socket's vertical corner facet at 22.5 degrees, carried up, crosses the
  wall 25 microns from where the cone's facets at 52.5 and 67.5 degrees meet on it, and
  the cone's two lines, near-tangent, reach that split 2.2 microns apart, just past `VTOL`.
  The 67.5 degree facet takes both corners into its edge, a dent that fans into two
  slivers back to back, and `unfoldFinished` has nothing sound to lay them out with. The
  cup's place is not the cause, so its nudges (0.14 and 2.4 microns across the wall) do
  nothing; the magnet's pockets are, by the tree they give the cell (5.7 and 5.9 mm build
  clean), and a cell with its fanned faces whole is a cell with another tree. Cutting the
  pockets again turned a 28th, as #85's open housings are, closes both too; this is one
  cut where that is up to seven, and it is the same retry as the bosses'.

  Swept on main and here, every piece of each design, their triangles compared to the
  bit: 4,898 designs in five sets (the #89 links at every 0.1 mm of magnet and every
  0.05 mm of pitch a millimetre either way; wall bowties and puzzle keys from above at
  three tolerances, 34 to 46 mm every 0.5, magnets to the cap; 967 wall keys from beneath
  with corner pockets, screws or magnets either side, and the #95 links' pitch, head and
  magnet; 700 random designs of every joint and mount; 1,500 everyday ones, the page's
  pitches, joints, mounts and margins). Main has 105 of them open, folded, wound twice
  or with edges used four times outside the bosses; this has 71, the 34 it fixes all
  folds or four-use edges of these kinds (16 of the #89 bowtie and puzzle keys, 18 by
  the #95 bosses), and builds other bytes for exactly those 34 (29 distinct; 9 by the
  line rule, 20 by `refold`). No design is worse in the mesh's counts, and no design that
  is clean on main changes a byte. Read back from the file, the first form was worse;
  over the 40 designs this changes in that sweep and a review's (4,523 more), main's STL
  files have 149 folds, the first form's 606, with 487 triangles with no area to main's
  40, and these 98 and 40, no piece with more of either than on main. The 98 are main's
  own kind, which the cuts leave alone: a mended face, dented, whose first corner is in
  line with two others it is fanned to (a wall puzzle key at 39.13 mm read back with 2
  folds in each of three pieces from one each, A2 5 on main). The finished piece lays
  those out for the file now ("A file is not the mesh it was written from", below; #117),
  and that design reads back clean. What is left in those sets is
  open, the corner pockets' leaks at small pitches, or folded somewhere else: a 3.2 mm
  magnet from beneath under a wall bowtie at 37.5 mm folds on its pocket's own wall, 3 a
  piece on main and here.
- **A cutter can be open before it cuts anything.** `fastenerCutter` unions a site's bores,
  the magnet's pocket, the counterbore and the shank, into one cutter, and the union is a
  cut like any other: it can come out open. Then every pocket cut with it is open in the
  same place, and no try of the cell's cut can close it. A 6 × 2 magnet from beneath over a
  3 mm hole with a 3.909 mm head 3 deep, at 42 mm (#95), had 12 open edges a cell on the
  pocket's roof, 2 mm up, three at each site, and all six of the cell's tries left 12: the
  cutter was open by 3. Unioning the bores in the order they are made, the BSP carries the
  counterbore's flats and then the shank's across the pocket's roof as lines, and three of
  them nearly meet there, at r = 3, just inside the pocket's flat (3.022): a flat of the
  counterbore 1.9545 from the axis, and two flats of the shank 120 degrees apart, which meet
  at the hole's size. Their crossings are a triangle 2.5 by 12 microns. The weld makes one
  point of two of its corners, 2.17 microns off the third line, just past `VTOL`, so the
  T-junction pass does not put it into the edge along that line, and a sliver of roof
  40 microns long and 2.2 wide is lost. Four of the six other orders of the same three
  bores close it, and so does the first order with either operand's faces reversed.

  So a union of all three bores that comes out open (healCsgSeams' `open`) is taken again,
  the screw's two bores first and then the magnet's pocket, and kept if that is closed with
  nothing turned over; otherwise the first stands. A union that comes out closed is the
  one it always was, so a design whose cutters close is built as before, to the byte.
  Scanned on main, cutters alone, at the cell's height and the boss's: 40,000 random ones
  (magnets 1 to 13 mm, holes 1 to 6, heads 2 to 14 every 0.01, depths, either side) had
  none open. Round that design, heads every 0.001 mm from 3 to 6.2 under five holes, holes
  from 1 to 3.8 every 0.001, magnets from 4 to 9 every 0.002 at two thicknesses, and depths
  from 0.5 to 3.4 every 0.002, 1,871 came out open, every one with the counterbore deeper
  than the pocket's roof (19 in the heads' scan, 4 in the holes', every magnet from 5.954 to
  6.176 mm under that head, and every depth past 2 mm), and every one closes so. Swept on d8b19f8
  and here, every piece's triangles compared to the bit: a third of the designs those open
  cutters belong to (648, as the issue builds them, and some on a 2 × 2 with a dovetail)
  were all open on main and all are closed here, with no fold and no edge used four times.
  But the page takes only 403 of them: the other 245 are on corner pockets with a head
  deeper than the 2.4 mm `mountLimits` gives a head there, which the page refuses (the
  issue's own design is on a solid floor). A 3.211 mm head, whose cutter is open only at
  the boss's height, builds closed on a solid floor on main and keeps its bytes. Of 500
  more round the design (pitch from 40 to 46 mm, heads, holes, magnets and depths, magnet
  thicknesses, tolerance and rim cutoff, every joint, magnets from above, and random sizes
  round it), 42 of the 67 open on main close; the 25 left are random sizes at 43 to 48 mm
  on the 42 mm drawer, open on main and here alike, to the byte, and the page refuses
  every one of them: a drawer narrower than one cell holds none. Of these sweeps, the
  designs the page takes that this changes were all open on main, and every one is
  closed here. None that builds closed on main changes a byte, and none is worse in the
  mesh's counts. The file is another matter, and the trade is this: 6 of the 403, all on
  a solid floor at 42 mm with the 6 × 2 magnet, 3 mm hole and 3.909 mm head (depths 2.894
  to 3.206, and a 6.026 mm magnet at 3), read back with 1 to 3 folds where main's file
  had 12 open edges and none; each a triangle with no area in a closed shell, from a
  mended face of the kind main already leaves (a three-corner face on one line on the
  pocket's roof, or a bottom face whose fan from its first corner has a sliver). The
  finished piece lays those out for the file now ("A file is not the mesh it was written
  from", below; #117), and all six read back clean.

  Counted over the designs the page takes, as it takes them (pieces, the grid's own
  refusals, keys that do not meet, `mountLimits`' caps, gaps and depth), in the sweeps for
  #89 and #95 and its review together: 3,639 of 4,327; 3,085 keep main's bytes, and the
  554 that change were all open, folded or wound twice in the mesh on main. Over those
  554, open edges 7,708 to 0, folds 14 to 0, wound twice 17 to 0, edges used four times
  3,581 to 3,547; read back from the file, open edges 7,708 to 0, folds 14 to 11, wound
  twice 17 to 0, and designs with any of them 549 to 7: the six above, and one more of
  the 403 whose file read back with the 1 fold it had on main, beside its 12 open edges.
  A review's own 3,577 designs, all of them the page's, agree: no design that builds clean
  on main changes a byte, and none is worse in any count of the mesh or the file but one
  triangle with no area more, in three designs whose files read back clean. Its rebuild
  of 516 of the roof designs above found the same six worse in the file.
- **A face can keep a plane its corners have left.** `healCsgSeams` lets a mended face keep
  its parent's plane while the weld moves its corners (see `BspNode`), and a later cut
  reads the two apart: it splits the face where its corners put it, and clips its own
  walls against the face where the plane says it is. Where the corners stand more than
  `VTOL` off the plane, the seam between the two can open. At 37.85 mm with wall puzzle
  keys from beneath, screws (2 mm under a 7.9 mm head) and corner pockets (#95), A1 had
  4 open edges up one vertical edge, x = 12.4, from 0.7 to 2.25 mm: the inner side of the
  rim's box under the front-left boss (#83), the rim's last cut. The rim's front wall from
  0.7 to 2.5 mm is one face, from a corner arc's last point to the next arc's first
  (`roundedRectRing` runs the straight from one arc's 75 degree point to the next one's
  0 degree point), so it leans 0.155 degrees. The wall puzzle key's recess, cut from the
  cell before at its far corner, carries its planes across the cell, and the weld moved
  the wall's lower corner 3.2 microns off the face's plane. The box's side was clipped
  against the plane, 2.3 microns from where the wall's triangles were split along their
  real edges, just past `VTOL`, and the seam stayed open up to the box's top. Every try
  `cutAgain` has moves the box and not the wall, and `refold` has nothing turned over to
  look at, so all of them left 4 or more.

  So the rim's last cut where a wall key's recess is cut (`keyKind === 'recess'`), still
  open after those, is taken once more, as `cutAgain` takes it, on the cell with every face
  whose corners stand more than `VTOL` off its plane given the plane through them
  (`replaned`: Newell's normal, through their average, where that is within about
  8 degrees of the plane it had; otherwise the face is left), and kept if it comes out
  closed with nothing turned over, or with a face turned over that the finished piece
  lays out with no fold (`foldsIn` after `unfoldFinished`, as `refold` asks). There 3 of
  the cell's 544 faces are put back on a plane, and the cut closes. Under a counterbore
  1 to 1.2 mm deep the box's top is lower, 1.5 to 1.6 mm up, and the same edge closes with
  one face turned over, which the finished piece lays out. A rim that comes out closed is
  built as before. Swept on d8b19f8 and here, every piece
  compared to the bit: of 935 designs round it (317 at pitches from 36.85 to 38.85 mm, heads
  from 3 to 8.5 mm, holes, depths, tolerance and rim cutoff, wall bowties, puzzle keys and
  snaps from either side at 34 to 41 mm and the other joints; and 618 random corner-pocket
  designs with screws or magnets either side), 87 were open on main, all at 37.85 mm, and
  all 87 close, none with a fold (the 5 under counterbores 1 to 1.2 mm deep with the face
  turned over that the piece lays out). Theirs are the only bytes this changes.
- **Both of a cell's nudges go along one diagonal.** A cell's mounting cut still open after
  its first try is cut again, among other ways, with its cutters moved `NUDGE` along
  (1, 1) and then back, which moves every plane off the crossing that lost the sliver; but
  a plane that runs along that diagonal is not moved off by either. At 35.52 mm with a
  snap key in the floor and a 1 mm magnet from beneath (#95; corner pockets were asked for,
  but a key housed in the floor puts a floor under the sockets, so the plate is a solid
  base, `cornerBosses`, and the pockets are cut into the cell's floor), B1 had 3 open edges
  on its bottom face at a pocket's corner. The cell's cuts are the key's recess and then
  the four pockets. The recess's slanted side, carried across the cell, crosses a pocket's
  wall at the bottom face 4.8 microns from a corner, and had split the bottom face along
  the same line. Clipped by the pocket, the bottom face's piece beyond the corner is a
  triangle a few microns across that the weld collapses, so the face's edge runs past the
  corner, and the corner stands 2.05 microns off it, just past `VTOL`: a sliver 0.27 mm
  long, open by 3 edges. The #92 refan of the bottom face does not reach it (it is not a
  fan spoke; the fan is 32 microns clear of every corner). Reordered, the cut builds the
  same splits; turned a 28th it still leaves 3; and the key's side runs within 2 degrees
  of the nudges' diagonal, so they move the pocket 0.08 microns off its plane.

  So a cell still open after its six tries, and after both refans, is cut with its
  pockets moved along the other diagonal, (`NUDGE`, −`NUDGE`) and then (−`NUDGE`, `NUDGE`),
  as `settle` moves them (`pocketTries`), and kept if it comes out closed with nothing
  turned over; the cell keeps that move when it is cut again. There the pocket stands
  2.4 microns nearer or further from that plane, and closes either way, as it does moved
  along x or y alone, or twice as far. Only after the refans: taken inside `fastenerCut`,
  after its six tries, it closed a cell the bottom face's refan closes on main (a 6 × 2
  magnet under a 4.66 mm head 3 deep at 42 mm), with other bytes. So a cell the tries or
  the refans close, or leave closed and turned over, is built as before. Swept on d8b19f8 and
  here, every piece compared to the bit: of 688 designs round it (141 at pitches from 34.5
  to 36.5 mm, magnets from 1 to 4 mm and their thicknesses, bowties, puzzle keys and snaps
  in the floor at 34 to 40 mm, tolerance and rim cutoff; and 547 random designs with a
  joint in the floor and pockets cut into it) only the 35.52 mm design was open on main,
  and it closes; of all 3,909 designs swept for #95, its bytes are the only ones this
  changes. (Counted in an earlier run of 3,586 of them, the try was taken on 26 pieces, all
  open on main, and kept on that one alone.) Taken inside `fastenerCut`, it had changed
  the bytes of three designs closed on main, a 6 × 2 magnet under heads of 4.66 and
  4.67 mm and under the 3.909 mm head with a 3.53 mm hole, all cells the bottom face's
  refan closes.
- **A weld that never settles is three points, not a loop.** Three cut lines that cross a
  face within a couple of microns of one point leave a triangle a couple of microns on a
  side there. Each corner is just over `VTOL` from the other two, so the collapse keeps all
  three, and each is within `VTOL` of the line through the other two, so the T-junction
  pass puts them into each other's edges in turn and never finishes: it threw at six
  passes, and forty do no better. When the passes run out, `healCsgSeams` makes one point
  of those the last pass was still putting in that lie within two `VTOL` of each other,
  and repairs once more from the start; a soup that settles inside the passes never comes
  that way. #76 was this: a dovetail plate at 39.07 mm with a 3 mm shank and a 2.34 mm
  counterbore, where two facets of the socket's sloped wall at the cell's corner cross the
  counterbore's ceiling 2 microns from an edge of its own. Every piece with a seam on its
  left failed to build, for heads from 7.3 mm to the cap; 2.339 and 2.341 mm built. The
  second run is kept only if it comes out closed: a jigsaw plate at 41.24 mm with magnets
  from above and main's bores (a 7.504 mm counterbore and a 3 mm shank, corners on the
  sizes) settles open after the merge, and fails to build as it did before rather than
  going out with holes.
- **A file is not the mesh it was written from.** `stlBinary` writes every corner in
  float32, and `polysToTriangles` fans each polygon from its first corner. A triangle with
  no area has no direction in the mesh, and every count here passes it over, as
  `test/orientation.js` does; float32 moves its corners by hundredths of a micron, which
  gives it one, and where that is its face's direction turned over it lies back to back
  with the triangles beside it: the file a slicer reads has a fold the mesh does not
  (#117). Four kinds of polygon reach the end of the cuts like that, and one of them
  folds the mesh as well (#118):

  - A face whose fan from its first corner has a triangle with no area: a mended face
    with a dent a micron deep whose first corner is in line with two others it is fanned
    to, or a face with a straight run that went out whole. A wall puzzle key at 39.13 mm
    under corner pockets (#95) read back with 2 folds in each of three pieces, one such
    triangle each, on the rim box's ceiling.
  - A face that is nothing but a straight run: three or more corners on one line, left
    where the weld closed a T-junction, which "back to polygons" in `healCsgSeams` sends
    out as it is (above). However it is laid out, it has no area. A 4 × 4 plate at 42 mm
    with a 6 × 2 magnet over a 3 mm hole under a 3.909 mm head 3.128 deep built closed
    and unfolded and read back with 40 folds: on each magnet pocket's roof, two such faces
    along one line, one across the other's side.
  - A face that passes through one corner twice: the weld pinched it into two loops that
    touch at a point. Fanned from its first corner, its triangles span from one loop into
    the other, and some turn over. A floor puzzle key at 39.29 mm with corner pockets and
    6.2 × 1.5 mm magnets had a sliver of a counterbore's wall and a triangle 3 microns
    across pinched at one corner, fanned into 3 folds and 2 edges used four times, in the
    mesh and the file alike, with no warning (the page counts open edges).
  - A sliver with area that float32 turns right over: its corners so near one line that
    rounding them puts the middle one on the other side. On a face square to an axis it
    then lies back to back with the triangles beside it. A 42 mm dovetail plate with
    screws under a 4.108 mm head 2.755 deep (84 × 126 mm drawer, solid floor) had one on
    A1's floor, 14 mm long and half a nanometre high (|cross| 7.7e-6, where float32's
    step is 3.8 nanometres), and read back with 3 folds.

  So the finished piece is laid out once more for the file (`layFinished`, after
  `unfoldFinished`), where it has one of these and nowhere else. A line's corners run from
  one end to the other along one side and straight back along the other, and the polygon
  across the straight side has that edge the other way round: the corners in between go
  into that edge, in order, and the line goes. Every edge the line had is used as often as
  before, by that polygon instead, and the surface is the same surface. A line across
  another line's side goes once that one has, so both of the roof's go. A line can also be
  turned over against every polygon beside it, each of its edges wound the same way twice
  (a wall snap at 34.96 mm with screws had two, 2 folds in the file and 6 of its 12 edges
  wound twice); having no area, it has no way round of its own, and its corners go in in
  the order the polygon across it runs. A pinched face is split at the corner its loops
  share, where each loop is wound the face's way. Then each face of the first kind, each
  loop, and each polygon a line went into is laid out from the first of these that is
  sound: each of its corners in turn, then ears in its own plane, as `unfoldFinished`
  lays out a fold. Sound means every triangle has area and lies within 60 degrees of the
  plane, in float64 and with its corners in float32; no diagonal is an edge the piece
  already has or runs between two corners in one thousandth; and no triangle lies back
  to back with the one across its edge. A line goes, and a face is split, only where what
  comes of it is sound; anything else stays as it was. An edge stays an edge and a
  diagonal is new, and a polygon whose corners went into another (a line, a sliver, or a
  polygon or a pinched face's loop carried on, below) is not written itself, so nothing
  here can open a hole or use an edge four times, and nothing cuts the piece after it.

  A sliver float32 turns over is taken only where it folds the file: as written, one of
  its triangles lies back to back with the one across an edge of it. Elsewhere float32
  turns a sliver at a crease, or tilts it out of a face that is not square to an axis,
  and nothing lies back to back with it: 444 of the 9,398 pieces in the sweep below have
  one, and only the dovetail's folds. Those are left as they were, to the byte. One that
  folds is laid out again where it can be; where no layout holds it (three corners have
  only the one), it is a line as float32 sees it, every corner within 2^-20 of its
  largest coordinate (8 to 16 float32 steps there) of the line through its farthest two,
  and its corners go into the polygon across its long side as a line's do. It has area,
  and so a way round of its own, so that polygon must run the edge the other way; on one
  face, the sliver and that polygon cover the same ground as the polygon with the
  sliver's corner in its edge, so the surface is the same surface. The dovetail's sliver
  goes into the floor triangle across its long side, laid out from the sliver's corner.

  And where the polygon across a line that folds the file (or such a sliver) cannot take
  its corners, that polygon is carried on, corners and all, into the polygon across its
  own long side, where with them in it is itself a line as float32 sees it, or lies in
  that polygon's plane (the two are then the same ground, laid out as one); up to three
  times, each laid out soundly or not at all, and otherwise everything stays as it was.
  #117's own 42 mm roof (4 × 2 cells, the head 3.267 deep) had a line on a magnet
  pocket's roof across a sliver 8 nanometres high (|cross| 2.4e-6, where float32's step
  is 7.6 nanometres); with the line's corner in it, every layout of that sliver had a
  triangle float32 turns over, so the line stayed and A1 read back with 3 folds. Both go
  into the pocket's wall now, whose foot takes their corners 1.3 microns off its plane, as
  it had one of them already. And a face 2.955 mm up in a 42 mm dovetail plate under a
  4.112 mm head (otherwise the design above) has two lines and a sliver along one
  straight run, across a sliver 2 microns high and 23 mm long: every short triangle on
  the run reaches its far corner, and float32 turns some over (A1 read back with 10
  folds, A2 with 3). That sliver goes, with all their corners, into the triangle beside
  it in its plane, which reaches them from well off the run.

  One face of the first kind can have no layout within 60 degrees: a wall's foot kinked
  2 microns across the wall, where every triangle on the kink stands off the wall to
  follow it (a wall bowtie at 45.09 mm with screws under corner pockets, beside #95's
  45.3 mm row; A1 read back with 2 folds). Then a layout is taken whose triangles have
  area and face the face's side, each within 60 degrees of its own direction once its
  corners are in float32, with the rest asked as before, and no two of its own triangles
  back to back across a diagonal of the layout: each may stand almost square to the
  plane, so two on one diagonal can fold where two within 60 degrees of it cannot (a
  review made thin faces take this path and found 3 folds in 1,974 without that asked,
  none in 200,000 with it). The fold test across the face's edges is what keeps the rest
  from folding: 19 designs in the sweep below have a face where every such layout but
  the plain fan folds (wall puzzle keys put in from above, on the cup's wall where the
  socket's cone crosses it), and laid out without it they fold 2 to 6 times a piece;
  their faces stay as they were, with their triangles with no area, and read back clean.

  It changes a piece's bytes only where the piece has a triangle with no area, a pinched
  face, or a sliver float32 turns over that folds the file; any other piece is handed
  back as it came, the same array. A triangle that float32 only tilts is not one: a long
  sliver of real area whose normal float32 turns 90 to 96 degrees off its face folds
  nothing, and asked after as well, it changed three page designs whose files read back
  clean. Where it has something to lay
  out it tables the edges of the polygons with a corner near those alone, one pass over
  the piece's corners each time. Where it has nothing, it is a scan of the polygons: on
  the largest piece the page builds (576 cells with corner pockets, magnets and screws,
  1.6 million triangles) 95 to 100 ms of 7.1 to 7.4 s, and 11 ms of 740 on a 306 × 380 mm
  drawer of 4 pieces; the 4 × 4 roof plate above, with 32 faces to lay out, 54 ms. Where
  every cell has a roof to lay out it is about a tenth of the build: a review measured
  1.9 s of 16 s on that roof at 576 cells. Asking float32 of every polygon (#117) is in
  that scan: measured against main on a loaded machine, the 576-cell piece took 130 to
  136 ms in it here and 105 to 134 there, of builds of about 10 s. Where something is
  carried on it costs more, and most where a big plate carries on every few cells. A
  polygon carried on has the polygons round it tabled from an index of every corner by
  cell, made the first time one is; tabled by a pass over the piece each time, as a round
  of lines is, the cost grew with the square of the cells: #117's roof at 576 cells (24 ×
  24 at 42 mm, the head 3.267 deep; 2.2 million triangles, 58 polygons carried on) took
  31.7 s in it, of a build of 49.6. With the index, measured against main on a quiet
  machine, that roof takes 2.3 to 2.4 s in it against 1.8, of builds of 18.6 to 18.8 s
  against 17.4 (the index is 0.6 to 1.1 s of it); the same roof at 9 × 9 cells 325 to
  417 ms against 257 to 293, of 2.4 to 2.7 s; and the dovetail under a 4.112 mm head on
  a 336 × 336 mm drawer, 4 pieces of about 50,000 triangles, 115 to 190 ms a piece
  against 36 to 66, of about half a second.

  Swept against #115's head (cbea59b), every piece built on both in one process and
  compared to the bit, and counted in the mesh, in the STL read back, and in the 3MF as
  `build3mfXML` writes it: 4,018 designs, 3,608 of them page designs drawn fresh (1,480
  from a review's families of #95, and 2,128 at seeds none of the #89 and #95 sweeps drew)
  and 410 that were defective in the earlier sweeps. Over the 3,608 the STL read back has
  228 folds on #115's head and none here, the mesh 3 and none (#118's), designs whose
  file has any defect 58 and none, triangles with no area 445 and 32 (6 designs, every
  one a face whose every other layout folds), edges used four times 59,151 and 59,149.
  Over the 410, the file's folds go from 3,222 to 2,946, which are the mesh's own, all in
  designs only the engine builds and open there; triangles with no area from 515 to 61.
  392 designs change bytes, every one with a triangle with no area or a pinched face on
  #115's head, and none is worse in any count, per piece, in the mesh, the STL or the
  3MF. The 3MF has folds of its own still: it writes every corner to a thousandth, and a
  sliver thinner than that turns over there; 1,769 over the 3,608 on #115's head, 1,550
  here.

  Not every file read back clean then, though that sweep's did. A review's own 2,118 page
  designs read back with 676 folds on #115's head and 6 with `layFinished` as it was, in
  two designs: the dovetail and #117's own roof above, each a sliver thinner than float32
  can hold where it lies. Those are taken now (the sliver, and carrying a polygon on, as
  above). Swept against main (938c138), every piece built on each and its STL and 3MF
  compared by SHA-1, and counted in the mesh, the STL read back and the 3MF: the 5,726
  page designs of both sweeps (9,398 pieces), 488 more round the two that folded (the
  roof's head depth, magnet and head; the dovetail's head depth, head, corner radius and
  drawer), all of them designs the page takes, and the 410 defective ones. Over the
  5,726 the STL read back has 6 folds on main and none here, and only those 2 designs
  change a byte. Over the 488, 744 folds in 238 designs on main and none here, and
  exactly those 238 change; triangles with no area 91 to 5. The 410 keep every byte.
  Nothing throws, no design that read back clean changes a byte, and no piece is worse in
  any count, in the mesh, the STL or the 3MF. The audit holds all three designs above
  (the roof, and the dovetail under a 4.108 and a 4.112 mm head) to no fold. And it asks
  `layFinished` itself, on polygons taken out of three pieces as they came to it
  (test/lay-finished.json), what no design shows: that a pinched face's loop carried on
  is not written as well (the roof's sliver, pinched on purpose: written, it opened 3
  edges); that a sliver float32 turns over that folds nothing leaves the piece the very
  array it was (a wall bowtie at 36.37 mm from the sweep; without that gate 97 designs
  that read back clean changed bytes); and that a line that folds nothing starts no
  carry (the dovetail under a 4.112 mm head).
