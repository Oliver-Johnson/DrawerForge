/* The "OrcaSlicer project" row: every plate in one 3MF, written around
 * the printer settings of a 3MF the user saved in the slicer.
 *
 * OrcaSlicer lists a project's plates only when the file carries its own
 * project_settings.config, so the row asks for one, reads it in the browser, and refuses
 * with a reason when it cannot work: no settings in the file, a plate smaller than the
 * bed the plan was packed for, more plates than OrcaSlicer has. What is checked here
 * is the file that comes out of the page: its parts, its plate list, the settings
 * carried over byte for byte, and each part inside the rectangle of the plate the
 * slicer will put it on (a plate starts at column * width * 1.2, row * depth * 1.2
 * below). test/project-3mf.js holds the writer to the same rule on its own.
 */
'use strict';
const fs = require('fs');
const { test, expect } = require('@playwright/test');
const H = require('./helpers.js');
const JSZip = require('../../vendor/jszip.min.js');

const area = (w, d) => ['0x0', `${w}x0`, `${w}x${d}`, `0x${d}`];
const SETTINGS = (w, d) => JSON.stringify({ printer_settings_id: 'Fixture 0.4 nozzle', printable_area: area(w, d),
  filament_colour: ['#FFFFFF'], layer_height: '0.2' }, null, 4);

/* A 3MF as OrcaSlicer saves one: the model, and the settings under Metadata. */
async function savedProject(settingsText) {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  z.file('3D/3dmodel.model', '<model/>');
  if (settingsText !== null) z.file('Metadata/project_settings.config', settingsText);
  return Buffer.from(await z.generateAsync({ type: 'uint8array' }));
}
const upload = (name, buffer) => ({ name, mimeType: 'application/octet-stream', buffer });

/* Press the row's button, hand the picker a file, and report what the page did: the
   download if there was one, or nothing within a moment. The picker's input must be inside
   the open dialog (the rest of the page is inert), and focus must be back on the row's
   button once the page has answered. */
async function choose(page, file) {
  const btn = page.locator('#exFiles [data-ex="project"]');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), btn.click()]);
  expect(await chooser.element().evaluate((el) => !!el.closest('dialog[open]')), 'the file input is in the dialog').toBe(true);
  const dlP = page.waitForEvent('download', { timeout: 30_000 }).catch(() => null);
  await chooser.setFiles(file);
  /* Wait for the page's answer, not a clock: every chosen file ends in a line in the live
     region, said after any download has started. A success then waits as long as the build
     takes; a refusal still checks that no download follows the message. */
  const msg = page.locator('#exProjectMsg');
  await expect(msg).not.toHaveText('', { timeout: 30_000 });
  const r = /^Used /.test(await msg.textContent()) ? await dlP
    : await Promise.race([dlP, new Promise((res) => setTimeout(() => res(null), 500))]);
  await expect(page.locator('#exFiles [data-ex="project"]')).toBeFocused();
  return r;
}
async function readProject(dl) {
  const zip = await JSZip.loadAsync(fs.readFileSync(await dl.path()));
  const out = {};
  for (const n of Object.keys(zip.files).filter((q) => !zip.files[q].dir)) out[n] = await zip.file(n).async('string');
  return out;
}
function partBoxes(model) {
  const objs = new Map();
  for (const chunk of model.split('<object ').slice(1)) {
    const id = /^id="(\d+)"/.exec(chunk)[1];
    objs.set(id, [...chunk.matchAll(/<vertex x="([-\d.]+)" y="([-\d.]+)" z="([-\d.]+)"\/>/g)].map((m) => [+m[1], +m[2], +m[3]]));
  }
  return [...model.matchAll(/<item objectid="(\d+)" transform="([^"]+)"\/>/g)].map(([, id, t]) => {
    const m = t.trim().split(/\s+/).map(Number);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y, z] of objs.get(id)) {
      const X = x * m[0] + y * m[3] + z * m[6] + m[9], Y = x * m[1] + y * m[4] + z * m[7] + m[10];
      x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
    }
    return { id, x0, y0, x1, y1 };
  });
}
/* The project, checked as the slicer would read it. Returns the problems. */
function problems(files, settingsText, nPlates, W, D) {
  const bad = [];
  if (JSON.stringify(Object.keys(files).sort()) !== JSON.stringify(['3D/3dmodel.model', 'Metadata/model_settings.config',
    'Metadata/project_settings.config', '[Content_Types].xml', '_rels/.rels'])) bad.push('package parts: ' + Object.keys(files));
  if (files['Metadata/project_settings.config'] !== settingsText) bad.push('settings not carried over byte for byte');
  const ms = files['Metadata/model_settings.config'];
  const plates = [...ms.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => [...m[1].matchAll(/key="object_id" value="(\d+)"/g)].map((q) => q[1]));
  if (plates.length !== nPlates) bad.push(`${plates.length} plates listed, ${nPlates} planned`);
  const boxes = partBoxes(files['3D/3dmodel.model']);
  const listed = plates.flat();
  if (listed.length !== boxes.length || new Set(listed).size !== listed.length) bad.push('objects not on exactly one plate each');
  const cols = Math.ceil(Math.sqrt(nPlates));
  plates.forEach((ids, k) => {
    const ox = (k % cols) * W * 1.2, oy = -Math.floor(k / cols) * D * 1.2;
    for (const id of ids) {
      const b = boxes.find((q) => q.id === id);
      if (b.x0 < ox - 0.01 || b.x1 > ox + W + 0.01 || b.y0 < oy - 0.01 || b.y1 > oy + D + 0.01)
        bad.push(`plate ${k + 1}: object ${id} at ${[b.x0, b.y0, b.x1, b.y1].map((v) => v.toFixed(1))} is outside its plate`);
    }
  });
  return bad;
}

const MSG = (page) => page.locator('#exProjectMsg');
const MK4 = 'w=300&d=250&pr=prusa-mk4&bw=250&bd=210&bh=220';

test.describe('baseplates: the project row', () => {
  test.beforeEach(async ({ page }) => {
    await H.forgetSaved(page);
    await page.goto(H.PLATES_URL + '#' + MK4);
    await page.waitForFunction(() => printPlan && layout && Object.keys(builds).length === layout.pieces.length,
                               null, { timeout: 60_000 });
  });

  test('it is offered with two or more plates', async ({ page }) => {
    const n = await page.evaluate(() => printPlan.plates.length);
    expect(n).toBeGreaterThan(1);
    await page.locator('#openExport').click();
    const btn = page.locator('#exFiles [data-ex="project"]');
    await expect(btn).toBeVisible();
    await expect(btn).toHaveAccessibleName(/^Choose settings….*OrcaSlicer/);
    await expect(page.locator('#exFiles .exrow:has([data-ex="project"])')).toContainText('OrcaSlicer project');
    // the fixed hint says who reads the plates, and is not a status; the live region exists, empty
    await expect(page.locator('#exFiles .hint')).toContainText('Only OrcaSlicer reads the plates');
    await expect(page.locator('#exFiles .hint')).toContainText('Bambu Studio and other slicers load the parts only');
    // (the STEP rows' lines are live regions since #25; the project row and the hint are not)
    await expect(page.locator('#exFiles .hint[role="status"], #exFiles .exrow:has([data-ex="project"]) [role="status"]')).toHaveCount(0);
    await expect(MSG(page)).toHaveAttribute('role', 'status');
    await expect(MSG(page)).toHaveText('');
    await expect(page.locator('#exFiles .exrow:has([data-ex="project"])')).toContainText(`${n} plates in one file`);
    // the ZIP stays the recommended row
    await expect(page.locator('#exFiles .exrow').filter({ hasText: 'Every plate — recommended' })).toBeVisible();
  });

  test('a saved project gives one 3MF with every plate and the settings in it', async ({ page }) => {
    const text = SETTINGS(256, 256);
    const nPlates = await page.evaluate(() => printPlan.plates.length);
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('mine.3mf', await savedProject(text)));
    expect(dl, 'a download').not.toBeNull();
    expect(dl.suggestedFilename()).toBe(`drawerforge-plates-x${nPlates}.3mf`);
    expect(problems(await readProject(dl), text, nPlates, 256, 256)).toEqual([]);
    await expect(MSG(page)).toContainText('Used mine.3mf');
    await expect(MSG(page)).toContainText('Fixture 0.4 nozzle');
  });

  test('a file with no settings is refused with the way to make one, and nothing downloads', async ({ page }) => {
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('plain.3mf', await savedProject(null)));
    expect(dl).toBeNull();
    await expect(MSG(page)).toContainText(/no printer settings/);
    await expect(MSG(page)).toContainText(/save the empty project as a 3MF/);
    await expect(MSG(page)).toContainText(/OrcaSlicer would not read its plates/);
  });

  test('a file that is not a 3MF is refused the same way', async ({ page }) => {
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('notes.3mf', Buffer.from('hello')));
    expect(dl).toBeNull();
    await expect(MSG(page)).toContainText(/no printer settings/);
  });

  test('a plate smaller than the planned bed is refused, with its size', async ({ page }) => {
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('small.3mf', await savedProject(SETTINGS(180, 180))));
    expect(dl).toBeNull();
    await expect(MSG(page)).toContainText(/180 × 180 mm, smaller than the 250 × 210 mm bed/);
  });

  test('settings that cannot be read are refused', async ({ page }) => {
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('odd.3mf', await savedProject('printer = x')));
    expect(dl).toBeNull();
    await expect(MSG(page)).toContainText(/could not be read/);
  });

  test('a file with a damaged settings entry is refused with a reason', async ({ page }) => {
    // a zip that opens but whose settings entry will not inflate ("uncompressed data size mismatch")
    const z = new JSZip();
    z.file('Metadata/project_settings.config', '{"a":1}'.repeat(300));
    const b = Buffer.from(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const h = b.indexOf(Buffer.from('Metadata/project_settings.config')) - 30;     // its local header
    const at = h + 30 + b.readUInt16LE(h + 26) + b.readUInt16LE(h + 28);          // the deflated bytes
    for (let i = at; i < at + 3; i++) b[i] = 0xff;
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('bad.3mf', b));
    expect(dl).toBeNull();
    await expect(MSG(page)).toContainText(/could not be unpacked/);
  });

  test('settings that inflate past 8 MB are refused before they are read', async ({ page }) => {
    const z = new JSZip();
    z.file('Metadata/project_settings.config', ' '.repeat(9 * 1048576), { compression: 'DEFLATE' });
    const b = Buffer.from(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    expect(b.length).toBeLessThan(100_000);
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('huge.3mf', b));
    expect(dl).toBeNull();
    await expect(MSG(page)).toContainText(/over 8 MB/);
  });

  test('settings that understate their size are stopped at 8 MB, not inflated whole', async ({ page }) => {
    const z = new JSZip();
    z.file('Metadata/project_settings.config', ' '.repeat(40 * 1048576), { compression: 'DEFLATE' });
    const b = Buffer.from(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const cd = b.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));        // the central directory record
    expect(b.readUInt32LE(cd + 24)).toBe(40 * 1048576);
    b.writeUInt32LE(100, cd + 24);                                     // ...now says 100 bytes
    await page.locator('#openExport').click();
    const dl = await choose(page, upload('liar.3mf', b));
    expect(dl).toBeNull();
    await expect(MSG(page)).toContainText(/over 8 MB/);
  });

  test('a chosen file over 256 MB is refused before it is opened', async ({ page }) => {
    const r = await page.evaluate(() => DF.projectFromFile({ size: 300 * 1048576, name: 'x.3mf' }, [], 250, 210));
    expect(r.error).toMatch(/over 256 MB/);
  });

  test('the result is said once into the live region, and a new plan clears it', async ({ page }) => {
    await page.locator('#openExport').click();
    await choose(page, upload('plain.3mf', await savedProject(null)));
    await expect(MSG(page)).toContainText(/no printer settings/);
    await page.evaluate(() => computePrintPlan());
    await expect(MSG(page)).toHaveText('');
  });

  test('more than 36 plates is refused before a file is asked for', async ({ page }) => {
    // 37 plates of one part each: the real plan is not made to this size, so the plan is stood in for
    await page.evaluate(() => {
      const one = printPlan.plates[0];
      printPlan.plates = Array.from({ length: 37 }, () => one);
    });
    await page.locator('#openExport').click();
    let asked = false;
    page.on('filechooser', () => { asked = true; });
    await page.locator('#exFiles [data-ex="project"]').click();
    await expect(MSG(page)).toContainText(/at most 36 plates/);
    expect(asked).toBe(false);
  });

  test('it does not touch the share link', async ({ page }) => {
    const before = await page.evaluate(() => location.hash);
    await page.locator('#openExport').click();
    await choose(page, upload('mine.3mf', await savedProject(SETTINGS(256, 256))));
    expect(await page.evaluate(() => location.hash)).toBe(before);
  });
});

test('it is not offered with one plate', async ({ page }) => {
  await H.forgetSaved(page);
  await page.goto(H.PLATES_URL + '#w=200&d=200&bw=256&bd=256');
  await page.waitForFunction(() => printPlan && layout && Object.keys(builds).length === layout.pieces.length,
                             null, { timeout: 60_000 });
  expect(await page.evaluate(() => printPlan.plates.length)).toBe(1);
  await page.locator('#openExport').click();
  await expect(page.locator('#exFiles [data-ex="allplates"]')).toBeVisible();
  await expect(page.locator('#exFiles [data-ex="project"]')).toHaveCount(0);
});

test.describe('bins: the project row', () => {
  async function manyPlates(page) {
    const errors = await H.openBins(page);
    await H.setField(page, 'drawerW', 252);
    await H.setField(page, 'drawerD', 168);
    await H.setField(page, 'bedPreset', 'custom');
    await H.setField(page, 'bedW', 120);
    await H.setField(page, 'bedD', 250);
    await H.setField(page, 'u', 4);
    await H.setField(page, 'v', 1);
    await page.locator('#fillRest').click();
    await page.waitForTimeout(800);
    return errors;
  }

  test('hidden with one plate, shown with several, and the project holds them all', async ({ page }) => {
    const errors = await H.openBins(page);
    await page.locator('#openExport').click();
    await expect(page.locator('#exFiles [data-ex="project"]')).toHaveCount(0);
    await page.locator('#exportClose').click();

    await manyPlates(page);
    const n = await page.evaluate(() => goodPlates().length);
    expect(n).toBeGreaterThan(1);
    await page.locator('#openExport').click();
    const btn = page.locator('#exFiles [data-ex="project"]');
    await expect(btn).toBeVisible();
    await expect(btn).toHaveAccessibleName(/^Choose settings….*OrcaSlicer/);

    const text = SETTINGS(256, 256);
    const small = await choose(page, upload('small.3mf', await savedProject(SETTINGS(100, 100))));
    expect(small).toBeNull();
    await expect(MSG(page)).toContainText(/smaller than the 120 × 250 mm bed/);
    const none = await choose(page, upload('plain.3mf', await savedProject(null)));
    expect(none).toBeNull();
    await expect(MSG(page)).toContainText(/no printer settings/);

    const dl = await choose(page, upload('mine.3mf', await savedProject(text)));
    expect(dl).not.toBeNull();
    expect(dl.suggestedFilename()).toBe(`drawerforge-bin-plates-x${n}.3mf`);
    expect(problems(await readProject(dl), text, n, 256, 256)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
