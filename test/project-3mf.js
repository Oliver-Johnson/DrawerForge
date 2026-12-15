#!/usr/bin/env node
/* The one-file multi-plate 3MF for OrcaSlicer, headless.
 *
 * OrcaSlicer lists the plates of a 3MF only if it also holds the slicer's own
 * Metadata/project_settings.config (Bambu Studio reads that entry only when the model's
 * Application starts with "BambuStudio-", so it does not read these plates), and it decides which plate a part is on by where it
 * sits. So the writer takes the user's saved settings, lays plate k out on the slicer's
 * grid (a fifth of a plate between neighbours, ceil(sqrt n) columns), and keeps the
 * settings byte for byte. This builds a project from real parts, zips and unzips it as
 * the page does, reads every part back through the transform the file gives it, and holds
 * each to its own plate's rectangle, worked out here from the rule rather than by calling
 * the writer's helper. It also holds the refusals: no settings, a plate smaller than the
 * bed the plan was packed for, more plates than OrcaSlicer has.
 *
 * Usage: node test/project-3mf.js
 */
'use strict';
const { build3mfProject, readSlicerSettings, build3mfXML, SLICER_MAX_PLATES } = require('../src/core.js');
const JSZip = require('../vendor/jszip.min.js');

let bad = 0;
const check = (name, ok, detail) => {
  console.log(`  ${name.padEnd(66)}${ok ? 'ok' : 'FAILED' + (detail ? ' — ' + detail : '')}`);
  if (!ok) bad++;
};

// a box from (x0,y0,0) to (x1,y1,z), as quads
const box = (x0, y0, x1, y1, z) => {
  const v = (x, y, zz) => [x, y, zz];
  return [
    [v(x0, y0, 0), v(x0, y1, 0), v(x1, y1, 0), v(x1, y0, 0)], [v(x0, y0, z), v(x1, y0, z), v(x1, y1, z), v(x0, y1, z)],
    [v(x0, y0, 0), v(x1, y0, 0), v(x1, y0, z), v(x0, y0, z)], [v(x0, y1, 0), v(x0, y1, z), v(x1, y1, z), v(x1, y1, 0)],
    [v(x0, y0, 0), v(x0, y0, z), v(x0, y1, z), v(x0, y1, 0)], [v(x1, y0, 0), v(x1, y1, 0), v(x1, y1, z), v(x1, y0, z)],
  ].map((verts) => ({ verts }));
};

const PLAN_W = 250, PLAN_D = 210;
/* Plan plates in the page's frame: each item is placed by its low corner at (x, y), which
   is what platePolysAndItems hands build3mfXML for an unturned part; one part per plate is
   turned a quarter, where the page works the offset out from the mesh. */
function planPlates(n) {
  const plates = [];
  for (let k = 0; k < n; k++) {
    const items = [];
    items.push({ name: `A${k}`, polys: box(0, 0, 100, 60, 8), tx: 5, ty: 7, tz: 0, rot: 0 });
    // turned: (x, y) -> (-y, x), so a box 0..80 x 0..40 lands at -40..0 x 0..80; move it by +40
    items.push({ name: `B${k}&"<>`, polys: box(0, 0, 80, 40, 8), tx: 120 + 40, ty: 100, tz: 0, rot: 90 });
    items.push({ name: `C${k}`, polys: box(0, 0, 30, 30, 5), tx: PLAN_W - 30 - 2, ty: PLAN_D - 30 - 2, tz: 0, rot: 0 });
    plates.push(items);
  }
  return plates;
}
const settings = (area, extra) => JSON.stringify({
  printer_settings_id: 'Test Printer 0.4 nozzle', printable_area: area, filament_colour: ['#FFFFFF'],
  layer_height: '0.2', ...extra }, null, 4);
const AREA_256 = ['0x0', '256x0', '256x256', '0x256'];
const AREA_CENTRED = ['-175x-175', '175x-175', '175x175', '-175x175'];

/* Every object's box after its build transform (row-vector convention: x' = x m00 + y m10
   + z m20 + m30), in file order. */
function partBoxes(model) {
  const out = [];
  const objs = new Map();
  for (const m of model.matchAll(/<object id="(\d+)"[^>]*name="([^"]*)"[^>]*><mesh><vertices>(.*?)<\/vertices>/g))
    objs.set(m[1], { name: m[2], v: [...m[3].matchAll(/x="([-\d.]+)" y="([-\d.]+)" z="([-\d.]+)"/g)].map((q) => q.slice(1).map(Number)) });
  for (const m of model.matchAll(/<item objectid="(\d+)" transform="([^"]*)"/g)) {
    const t = m[2].split(' ').map(Number), o = objs.get(m[1]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y, z] of o.v) {
      const X = x * t[0] + y * t[3] + z * t[6] + t[9], Y = x * t[1] + y * t[4] + z * t[7] + t[10];
      x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
    }
    out.push({ id: m[1], name: o.name, x0, y0, x1, y1 });
  }
  return out;
}

async function roundTrip(r) {
  const z = new JSZip();
  for (const k in r.files) z.file(k, r.files[k]);
  const back = await JSZip.loadAsync(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
  const files = {};
  for (const k of Object.keys(back.files).filter((q) => !back.files[q].dir)) files[k] = await back.file(k).async('string');
  return files;
}

(async () => {
  for (const [label, n, area, W, D, minX, minY] of [
    ['5 plates, 256 bed from 0,0', 5, AREA_256, 256, 256, 0, 0],
    ['2 plates, bed centred on the origin', 2, AREA_CENTRED, 350, 350, -175, -175],
    ['10 plates, 4 columns', 10, AREA_256, 256, 256, 0, 0],
    // a perfect square: ceil(sqrt 4) is 2 columns, not floor(sqrt 4) + 1 = 3; and 9 is 3, not 4
    ['4 plates, a perfect square: 2 columns', 4, AREA_256, 256, 256, 0, 0],
    ['9 plates, a perfect square: 3 columns', 9, AREA_256, 256, 256, 0, 0],
    // the slicer's plate width is a whole number (int), so the stride is 255 * 1.2, not 255.6 * 1.2
    ['5 plates, a bed of 255.6 mm', 5, ['0x0', '255.6x0', '255.6x255.6', '0x255.6'], 255.6, 255.6, 0, 0],
  ]) {
    const text = settings(area);
    const r = build3mfProject(planPlates(n), PLAN_W, PLAN_D, text);
    check(`${label}: written`, !r.refused, r.refused);
    const files = await roundTrip(r);
    check(`${label}: the parts of the package`,
      JSON.stringify(Object.keys(files).sort()) === JSON.stringify(['3D/3dmodel.model', 'Metadata/model_settings.config',
        'Metadata/project_settings.config', '[Content_Types].xml', '_rels/.rels']), Object.keys(files).join(','));
    check(`${label}: settings carried over byte for byte`, files['Metadata/project_settings.config'] === text);
    check(`${label}: not claimed to be a slicer's own file (so Bambu Studio will not read it)`,
      /<metadata name="Application">DrawerForge<\/metadata>/.test(files['3D/3dmodel.model']) &&
      !/BambuStudio/.test(files['3D/3dmodel.model']));
    check(`${label}: .config is declared in the package`, /Extension="config"/.test(files['[Content_Types].xml']));

    const ms = files['Metadata/model_settings.config'];
    const plates = [...ms.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => m[1]);
    check(`${label}: one plate each, numbered from 1`, plates.length === n &&
      plates.every((p, i) => new RegExp(`key="plater_id" value="${i + 1}"`).test(p)));
    const boxes = partBoxes(files['3D/3dmodel.model']);
    check(`${label}: three parts a plate`, boxes.length === 3 * n);
    const objIds = new Set([...ms.matchAll(/<object id="(\d+)"/g)].map((m) => m[1]));
    check(`${label}: object k holds part k`, objIds.size === 3 * n && [...ms.matchAll(/<object id="(\d+)">[\s\S]*?<part id="(\d+)"/g)]
      .every((m) => m[1] === m[2]) && (ms.match(/<part id=/g) || []).length === objIds.size);
    const onPlate = plates.map((p) => [...p.matchAll(/key="object_id" value="(\d+)"/g)].map((m) => m[1]));
    const flat = onPlate.flat();
    check(`${label}: every object on exactly one plate`, flat.length === new Set(flat).size &&
      flat.length === objIds.size && flat.every((i) => objIds.has(i)));
    /* the rule, written out here: plate k starts at col * int(W) * 1.2, -row * int(D) * 1.2
       (PartPlateList::reset_size takes int width and depth) */
    const cols = Math.ceil(Math.sqrt(n));
    const SW = Math.floor(W), SD = Math.floor(D);
    let inside = true, detail = '';
    onPlate.forEach((ids, k) => {
      const ox = (k % cols) * SW * 1.2, oy = -Math.floor(k / cols) * SD * 1.2;
      for (const id of ids) {
        const b = boxes.find((q) => q.id === id);
        const eps = 0.01;
        if (b.x0 < minX + ox - eps || b.x1 > minX + ox + W + eps || b.y0 < minY + oy - eps || b.y1 > minY + oy + D + eps) {
          inside = false; detail += ` plate ${k + 1} ${b.name} [${b.x0},${b.y0}..${b.x1},${b.y1}]`;
        }
      }
    });
    check(`${label}: every part inside its own plate's area`, inside, detail);
    // plate k holds its own parts, A<k>, B<k>... and C<k>, and no others
    check(`${label}: each plate holds its own parts`, onPlate.every((ids, k) => {
      const names = ids.map((id) => boxes.find((q) => q.id === id).name.replace(/&.*$/, ''));
      return names.length === 3 && ['A', 'B', 'C'].every((c) => names.includes(`${c}${k}`));
    }), JSON.stringify(onPlate.map((ids) => ids.map((id) => boxes.find((q) => q.id === id).name))));
    // and it is where the plan put it, on every plate, centred on the slicer's plate
    const cx = (W - PLAN_W) / 2, cy = (D - PLAN_D) / 2;
    const at = (kk) => ({ ox: (kk % cols) * SW * 1.2 + minX + cx, oy: -Math.floor(kk / cols) * SD * 1.2 + minY + cy });
    const k = n - 1, { ox, oy } = at(k);
    const a = boxes.find((q) => q.id === onPlate[k][0]), b = boxes.find((q) => q.id === onPlate[k][1]);
    check(`${label}: every plate's plain part sits where the plan put it`, onPlate.every((ids, kk) => {
      const q = boxes.find((z) => z.id === ids[0]), o = at(kk);
      return Math.abs(q.x0 - (o.ox + 5)) < 0.01 && Math.abs(q.y0 - (o.oy + 7)) < 0.01;
    }));
    check(`${label}: the last plate's plain part is exact`,
      Math.abs(a.x0 - (ox + 5)) < 0.01 && Math.abs(a.y0 - (oy + 7)) < 0.01 && Math.abs(a.x1 - (ox + 105)) < 0.01);
    check(`${label}: a turned part sits where the plan put it`,
      Math.abs(b.x0 - (ox + 120)) < 0.01 && Math.abs(b.x1 - (ox + 160)) < 0.01 && Math.abs(b.y1 - (oy + 180)) < 0.01,
      JSON.stringify(b));
  }

  // names with markup come back escaped, in both files
  {
    const r = build3mfProject(planPlates(2), PLAN_W, PLAN_D, settings(AREA_256));
    const ms = r.files['Metadata/model_settings.config'], md = r.files['3D/3dmodel.model'];
    check('a name holding <&"> is escaped in both files',
      !/B0&"<>/.test(ms) && !/B0&"<>/.test(md) && ms.includes('B0&amp;&quot;&lt;&gt;') && md.includes('B0&amp;&quot;&lt;&gt;'));
  }

  // refusals
  const text = settings(AREA_256);
  check('no settings: refused by the reader', readSlicerSettings('{}').ok === false);
  check('not JSON: refused', build3mfProject(planPlates(2), PLAN_W, PLAN_D, 'hello').refused === 'not-json');
  check('no bed shape: refused', build3mfProject(planPlates(2), PLAN_W, PLAN_D, JSON.stringify({ filament_colour: ['#fff'] })).refused === 'no-bed');
  check('no filament_colour: refused (the slicer calls such a file invalid)',
    build3mfProject(planPlates(2), PLAN_W, PLAN_D, JSON.stringify({ printable_area: AREA_256 })).refused === 'no-filament');
  const small = build3mfProject(planPlates(2), PLAN_W, PLAN_D, settings(['0x0', '180x0', '180x180', '0x180']));
  check('a plate smaller than the planned bed: refused, says its size', small.refused === 'small' && small.W === 180 && small.D === 180);
  check('a plate the size of the planned bed: accepted',
    !build3mfProject(planPlates(2), PLAN_W, PLAN_D, settings(['0x0', '250x0', '250x210', '0x210'])).refused);
  check(`more than ${SLICER_MAX_PLATES} plates: refused`, build3mfProject(planPlates(37), PLAN_W, PLAN_D, text).refused === 'too-many');
  check(`exactly ${SLICER_MAX_PLATES} plates: written`, !build3mfProject(planPlates(36), PLAN_W, PLAN_D, text).refused);

  // the per-plate file is unchanged by the new options
  const plain = build3mfXML(planPlates(1)[0]);
  check('a plate file without options has no Application tag and no config type',
    !/Application/.test(plain.model) && !/config/.test(plain.contentTypes));

  if (bad) { console.log(`\n${bad} check(s) failed`); process.exit(1); }
  console.log('\nproject 3MF holds');
})();
