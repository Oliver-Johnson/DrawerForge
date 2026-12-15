/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Drawerforge — https://drawerforge.co.uk — Copyright (C) 2026 Oliver Johnson
 * GNU AGPL v3 or later, with additional terms under section 7: see LICENSE and NOTICE.
 * Additional permission: the files this program generates — STL, 3MF, STEP, ZIP — are not
 * covered by this licence. The models you make with it are yours. */
/* Widgets for the download dialog. Both tools have one, and they must look and read
   the same in both, so the pieces live here rather than being written twice. The
   map-beside-preview sizing at the end is here on the same grounds.
 *
 * They take the container element as an argument and know no ids. That is the whole
 * discipline: every getElementById stays in a tool's ui.js, where the build's id audit
 * can see it and fail if the element is missing.
 *
 * Spliced between the core and each tool's ui.js, so DF is simply in scope by the time
 * a ui.js is parsed — no load-order rule to remember, and the three prose pages, which
 * have no dialog, do not ship it.
 *
 * One thing here is not a dialog widget: frame(), the arithmetic that fits a 3D preview
 * to what it is showing. It is here for the same reason the rest is — both tools need
 * it, and two copies of it would be two answers to "is the whole drawer in view".
 */
'use strict';

const DF = {
  /* Counted things, written the way a person would say them. The bins page carried
     eleven "bin(s)" and "layer(s)", including one line that managed both "1 bin(s)" and
     "1 bins" in eleven words — a form nobody says out loud, and the clearest sign that
     the text was written for the person who already knew what it meant. The baseplates
     page then turned out to have its own: "4 piece(s)" in the download dialog, "1
     part(s)" on a plate, and a hand-rolled `n > 1 ? 's' : ''` that said "0 piece". One
     helper for both tools, so the next count is written properly by default. Irregulars
     pass their own plural; everything so far takes an s. */
  plural(n, one, many) {
    return `${n} ${n === 1 ? one : many || one + 's'}`;
  },
  /* A long hint the page writes itself, given the same "more" as the long hints written
     into the markup: the first sentence, the button, and the rest hidden until it is
     pressed (chrome.js toggles it; style.css draws it). The plate style hint is the case —
     it describes whichever style is picked, so its words change after load. The parts are
     made once and only their text is rewritten after that, so a hint someone has opened
     stays open while they change the setting it describes. The first sentence is a span of
     its own, which describes the button, as chrome.js does for the hints in the markup. */
  hint(el, lead, rest) {
    let btn = el.querySelector(':scope>button.more');
    if (!btn) {
      el.textContent = '';
      const first = document.createElement('span');
      first.id = el.id + 'Lead';
      btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'more'; btn.textContent = 'more';
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-describedby', first.id);
      const more = document.createElement('span');
      more.className = 'moretext'; more.hidden = true;
      el.append(first, btn, more);
    }
    btn.previousElementSibling.textContent = lead + ' ';
    btn.nextElementSibling.textContent = rest;
  },
  /* An STL is an 84-byte header plus 50 bytes a triangle, and a polygon fans into
     verts-2 of them, so the exact file size follows from polygons already in memory. */
  stlBytes(polys) {
    return 84 + 50 * polys.reduce((a, p) => a + p.verts.length - 2, 0);
  },
  bytes(n) {
    return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
                        : Math.max(1, Math.round(n / 1024)) + ' KB';
  },
  group(list, text) {
    const d = document.createElement('div');
    d.className = 'exgroup';
    d.textContent = text;
    list.appendChild(d);
    return d;
  },
  /* A name, a line of detail, one button. Deflating a plate 3MF takes a moment, and
     without the label change the dialog looks like it ignored the click — so people
     click again and get the file twice. */
  row(list, o) {
    const row = document.createElement('div');
    row.className = 'exrow';
    const left = document.createElement('div');
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = o.name;
    const mt = document.createElement('span'); mt.className = 'meta'; mt.textContent = o.meta;
    /* A STEP row's line is rewritten once its file has been written (stepShow), and it says
       what the file came out as: a polite live region, so a screen reader says it too. */
    if (/^step/.test((o.attrs || {})['data-ex'] || '')) { mt.setAttribute('role', 'status'); mt.setAttribute('aria-live', 'polite'); }
    left.appendChild(nm); left.appendChild(mt);
    const btn = document.createElement('button');
    btn.className = 'ghost'; btn.type = 'button'; btn.textContent = o.label || 'Download';
    for (const k in (o.attrs || {})) btn.setAttribute(k, o.attrs[k]);
    btn.addEventListener('click', () => {
      const was = btn.textContent, hadFocus = document.activeElement === btn;
      btn.disabled = true; btn.textContent = 'Working…';
      Promise.resolve().then(o.onClick).catch((e) => {
        console.error('download failed', e);
        btn.textContent = 'Failed';
      }).then(() => {
        if (btn.textContent === 'Failed') return;
        btn.textContent = was; btn.disabled = false;
        // disabling a focused button drops focus to the page; give it back, unless
        // the row was redrawn (the button is gone) or focus went somewhere on purpose
        if (hadFocus && btn.isConnected && (!document.activeElement || document.activeElement === document.body)) btn.focus();
      });
    });
    row.appendChild(left); row.appendChild(btn);
    list.appendChild(row);
    return btn;
  },

  /* STEP for CAD (#25), for both tools: core.js's stepFile, for one part or a ZIP of
     them. A part takes up to a second or two to write (the union of its shells and the
     merging of its flat faces), so the page gets a frame first, for the button's
     "Working…" to show, and another between parts. What came out of each part is kept
     against its polygons, which the tools cache, so a row drawn again after a download
     says how many bodies that file holds. */
  stepKnown: new WeakMap(),
  STEP_WHAT: 'flat faces whole, curves as facets',
  async stepParts(parts) {
    const out = [];
    for (const p of parts) {
      await new Promise((go) => {
        let done = false;
        const next = () => { if (!done) { done = true; setTimeout(go, 0); } };
        requestAnimationFrame(next); setTimeout(next, 60);
      });
      let f;
      try { f = stepFile(p.name, p.polys); } catch (e) { out.push({ name: p.name, error: e.message }); continue; }
      DF.stepKnown.set(p.polys, { solids: f.solids, fused: f.fused });
      out.push(Object.assign({ name: p.name }, f));
    }
    return out;
  },
  // what a part's file holds, once it has been written: the row's one line
  stepMeta(polys) {
    const k = polys && DF.stepKnown.get(polys);
    const what = `${DF.STEP_WHAT} · STEP`;
    if (!k) return `for editing in CAD: ${what}`;
    if (!k.fused) return `${k.solids} overlapping bodies: combine them in your CAD · ${what}`;
    return `${k.solids === 1 ? 'one solid' : `${k.solids} separate solids`}: ${what}`;
  },
  /* A row says what its file came out as once it has been written: its line is set in
     place rather than the dialog drawn again, which would take the focus off the button
     that was just pressed. */
  stepShow(btn, text) {
    const mt = btn && btn.parentNode && btn.parentNode.querySelector('.meta');
    if (mt) mt.textContent = text;
  },
  // the ZIP row's line: what every file is, or how many parts came out in several bodies
  stepZipMeta(several, what) {
    return (several ? `${DF.plural(several, what)} in overlapping bodies, the README says which · `
                    : `for editing in CAD: ${DF.STEP_WHAT} · `) + 'STEP in a ZIP';
  },
  /* The README beside the STEP files in a ZIP: what they are, and which parts came out
     as overlapping bodies or could not be written. */
  stepReadme(title, results) {
    const L = [title, '',
      'Each .step file is one part, in millimetres, as a solid, for CAD programs that import',
      'STEP (Fusion, Onshape, FreeCAD, SolidWorks and most others).', '',
      'Flat faces are whole faces: a floor, a wall or the top of a plate is one face you can',
      'select and sketch on. Curved surfaces (rounded corners, the sockets and feet, holes,',
      'a scoop) are made of flat facets, as they are in the STL. They are not true arcs or',
      'cylinders, so fillet and hole tools will not recognise them as such.'];
    const several = results.filter((r) => !r.error && !r.fused);
    if (several.length) {
      L.push('', 'These parts came out as overlapping bodies. Combine (union) the bodies in your CAD',
             'before you edit them:');
      for (const r of several) L.push(`  ${r.name}.step: ${r.solids} bodies`);
    }
    const failed = results.filter((r) => r.error);
    if (failed.length) {
      L.push('', 'These parts are not in this ZIP: their meshes are not closed, so there is no solid');
      L.push('to write. The STL files have them.');
      for (const r of failed) L.push(`  ${r.name}`);
    }
    return L.join('\n') + '\n';
  },

  /* A fixed line of explanation under the rows. Plain text: it is not a status. */
  listHint(list, text) {
    const d = document.createElement('div');
    d.className = 'hint';
    d.textContent = text;
    list.appendChild(d);
    return d;
  },

  /* Say a result in a live region that is already on the page and empty (a region added
     with its text already in it is often not announced). The text goes in a moment after
     the clearing, so the same message twice is heard twice. `cls` is 'amber' for a
     refusal. */
  say(el, text, cls) {
    clearTimeout(el._sayTimer);
    el.textContent = '';
    el.className = 'hint';
    if (!text) return;
    el._sayTimer = setTimeout(() => { el.textContent = text; if (cls) el.classList.add(cls); }, 60);
  },

  /* Ask for one file and hand back it, or null when none is chosen. The input is made
     and removed here, so no id lives in this file. Not every browser says when the picker
     is cancelled: the 'cancel' event covers the ones that do, and the page getting focus
     back with nothing chosen covers the rest, a second later so a choice made just before
     it is not lost. */
  pickFile(accept) {
    return new Promise((resolve) => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = accept; inp.hidden = true;
      let done = false;
      const finish = (f) => {
        if (done) return;
        done = true;
        window.removeEventListener('focus', onFocus);
        inp.remove();
        resolve(f);
      };
      const onFocus = () => setTimeout(() => finish((inp.files && inp.files[0]) || null), 1000);
      inp.addEventListener('change', () => finish((inp.files && inp.files[0]) || null));
      inp.addEventListener('cancel', () => finish(null));
      window.addEventListener('focus', onFocus);
      // inside the open dialog, as the page's own import is: the rest of the page is inert
      (document.querySelector('dialog[open]') || document.body).appendChild(inp);
      inp.click();
    });
  },

  /* The text of Metadata/project_settings.config in a 3MF the user saved from OrcaSlicer,
     as {text}, or {refused} saying why not. Read here, in the browser;
     nothing is sent anywhere. Real files are a few hundred KB, with settings of 50-150 KB,
     so a file over 256 MB or settings over 8 MB are refused. The zip's declared size is
     checked first, before anything is inflated; but a zip can understate its size, so the
     entry is then read as a stream and stopped as soon as 8 MB have come out. */
  async projectSettingsText(file) {
    const MAX_FILE = 256 * 1048576, MAX_SETTINGS = 8 * 1048576;
    if (file.size > MAX_FILE) return { refused: 'file-too-big' };
    let zip;
    try { zip = await JSZip.loadAsync(file); } catch (e) { return { refused: 'no-settings' }; }
    const entry = zip.file('Metadata/project_settings.config');
    if (!entry) return { refused: 'no-settings' };
    const declared = entry._data && entry._data.uncompressedSize;
    if (declared > MAX_SETTINGS) return { refused: 'settings-too-big' };
    try {
      const bytes = await new Promise((resolve, reject) => {
        const parts = []; let n = 0, done = false;
        const s = entry.internalStream('uint8array');
        s.on('data', (c) => {
          if (done) return;
          n += c.length;
          if (n > MAX_SETTINGS) { done = true; s.pause(); resolve(null); } else parts.push(c);
        }).on('error', (e) => { if (!done) { done = true; reject(e); } })
          .on('end', () => {
            if (done) return;
            done = true;
            const out = new Uint8Array(n); let o = 0;
            for (const c of parts) { out.set(c, o); o += c.length; }
            resolve(out);
          }).resume();
      });
      if (!bytes) return { refused: 'settings-too-big' };
      return { text: new TextDecoder('utf-8').decode(bytes) };
    } catch (e) { return { refused: 'unreadable' }; }
  },

  /* Why a project cannot be written, in words, for the dialog. `why` is what
     build3mfProject refused with. */
  projectRefusal(r, planW, planD) {
    const save = 'In OrcaSlicer, pick your printer, filament and process, ' +
      'then save the empty project as a 3MF and choose that file here.';
    switch (r.refused) {
      case 'too-many':
        return `OrcaSlicer holds at most ${SLICER_MAX_PLATES} plates in a project. ` +
          'Download the plates as a ZIP instead.';
      case 'small': {
        const tenth = (v) => Math.round(v * 10) / 10;
        return `That printer's plate is ${tenth(r.W)} × ${tenth(r.D)} mm, smaller than the ${planW} × ${planD} mm bed ` +
          'these plates were arranged for. Save a project with the printer this job is for, or change the bed size first.';
      }
      case 'no-settings':
        return 'That file has no printer settings in it, so OrcaSlicer would not read its plates. ' + save;
      case 'file-too-big':
        return 'That file is over 256 MB, far more than a saved project. Choose the 3MF you saved from OrcaSlicer.';
      case 'settings-too-big':
        return "That file's printer settings are over 8 MB, far more than OrcaSlicer writes. Choose the 3MF you saved from OrcaSlicer.";
      case 'unreadable':
        return "That file's printer settings could not be unpacked; the file may be damaged. " + save;
      case 'not-json':
      case 'no-bed':
      case 'no-filament':
        return "That file's printer settings could not be read (" +
          { 'not-json': 'not in the form OrcaSlicer writes', 'no-bed': 'no bed shape',
            'no-filament': 'no filament list' }[r.refused] + '). ' + save;
      default: return 'That file could not be used.';
    }
  },

  /* The whole job for the "OrcaSlicer project" row once a file is chosen:
     the refusal in words, or the project as a Blob and a line saying what it used. */
  async projectFromFile(file, plates, planW, planD) {
    const got = await DF.projectSettingsText(file);
    const r = got.refused ? got : build3mfProject(plates, planW, planD, got.text);
    if (r.refused) return { error: DF.projectRefusal(r, planW, planD) };
    const zip = new JSZip();
    for (const k in r.files) zip.file(k, r.files[k]);
    return {
      blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } }),
      used: `Used ${file.name}: ${r.plates} plates on a ${Math.round(r.W * 10) / 10} × ${Math.round(r.D * 10) / 10} mm bed` +
            (r.printer ? ` (${r.printer})` : '') + '.',
    };
  },

  /* How far back a perspective camera has to stand to see all of a box.
   *
   * Both previews used to guess. Bins stood at 600 mm whatever the drawer, and
   * baseplates at one and a half times the drawer's longer side — and neither asked
   * what shape the canvas was. A preview that is tall and narrow (Bins beside its map at
   * 1366 px is 516 × 966) needs the camera much further back than a wide one for the
   * same drawer, so the default drawer showed one corner there, ran off two edges at
   * 1920, and a 600 × 500 drawer was cropped everywhere.
   *
   * This is the exact answer rather than a better guess. Each corner of the box is put
   * into the camera's own frame — right, up, and depth along the line of sight — and a
   * corner `x` across at depth `d` is on screen when |x| <= d · tan(half-fov). Solving
   * that for the distance gives one lower bound per corner per axis; the largest of
   * them is the distance. `margin` is the fraction of the half-view kept clear at the
   * edge, so the outline does not sit under the canvas border or the buttons on it.
   *
   * The camera looks at the CENTRE of the box, and orbits about it afterwards. Centring
   * the projected outline on screen instead would frame a little tighter — the near
   * edge of a drawer seen from above is drawn bigger than the far one, so the picture
   * sits low — but it moves the pivot off the middle of the model, and then the first
   * rotation swings the drawer out of frame. A slack strip at the far edge is the
   * cheaper fault.
   *
   * `dir` points from the target to the camera, `up` is the world's up. Plain arrays
   * rather than THREE vectors so the two tools, whose scenes disagree about which axis
   * is up, pass in their own and nothing here has to know. */
  frame(box, dir, up, fovDeg, aspect, margin) {
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1],
                             a[2] * b[0] - a[0] * b[2],
                             a[0] * b[1] - a[1] * b[0]];
    const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1;
                          return [a[0] / l, a[1] / l, a[2] / l]; };
    const c = [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2);
    const fwd = unit([-dir[0], -dir[1], -dir[2]]);
    // looking straight down the up axis leaves right undefined; any horizontal will do
    let right = cross(fwd, up);
    if (Math.hypot(right[0], right[1], right[2]) < 1e-6) right = cross(fwd, [up[1], up[2], up[0]]);
    right = unit(right);
    const upv = cross(right, fwd);
    const tv = Math.tan(fovDeg * Math.PI / 360) * (1 - margin);
    const th = tv * aspect;
    let dist = 0;
    for (let i = 0; i < 8; i++) {
      const q = [(i & 1 ? box.max[0] : box.min[0]) - c[0],
                 (i & 2 ? box.max[1] : box.min[1]) - c[1],
                 (i & 4 ? box.max[2] : box.min[2]) - c[2]];
      const z = dot(q, fwd);
      // the + 1 keeps the nearest corner beyond a near plane of 1, should a box ever
      // be thin enough edge-on that neither width nor height asks for any distance
      dist = Math.max(dist, Math.abs(dot(q, right)) / th - z,
                      Math.abs(dot(q, upv)) / tv - z, 1 - z);
    }
    return { target: c, dist };
  },

  /* ---- the map beside the preview -------------------------------------------
     Not a dialog widget, but shared for the same reason: both tools put their map and
     their 3D preview in one .stagetop row — side by side when the stylesheet gives the
     row two columns, the preview underneath when it gives one — and it has to behave
     the same in both. It took the bins page two shipped bugs to get right, and the
     baseplates page arriving at the same layout later is exactly how a third happens.

     The map's column is sized from the map, as an inline grid-template-columns, and the
     map from the room it has. Both halves have a trap:
       - an inline style beats the media query that collapses the row to one column,
         so the column count is asked of the element with the inline style cleared.
         That keeps the breakpoint in the stylesheet, the one place it lives;
       - the map's own container IS the column being sized, so measuring it makes each
         depend on the other. The row is measured instead: it is as wide as the stage's
         content box whatever its columns hold.
     stageRow() answers both before a map is sized, and pairColumns() states the columns
     once it is. Callers toggle .wide first, since that also collapses the row.

     It also leaves two things for the stylesheet. `.paired` says the preview is beside
     the map, where its height comes from the row. `--room` is the height of the stage
     you can see, for when it is not beside it: the stage is exactly the window under the
     header and is the thing that scrolls, so that is the space a preview below the map
     has to fit in. Stacked on a phone the stage is as tall as its content and it is
     the window that scrolls, which is why the window caps it.

     `big` is how much taller the window is than the 1080 lines both maps' size caps
     were tuned on, and never less than 1. The caps were fixed pixels, so from 2560 to
     5120 px wide the cut map stayed 391 × 454 and a bins cell 52 px while everything
     round them grew; each tool multiplies its caps by this, which keeps a 1080 screen
     exactly as it was and grows a 1440 one by a third. Height rather than width,
     because height is what the maps are short of — an ultrawide is not a bigger map. */
  stageRow(top, stage) {
    top.style.gridTemplateColumns = '';
    top.classList.remove('paired');
    const cs = getComputedStyle(top);
    const pad = stage ? parseFloat(getComputedStyle(stage).paddingTop) || 0 : 0;
    const room = Math.min(stage ? stage.clientHeight : Infinity, window.innerHeight || 900) - pad;
    top.style.setProperty('--room', Math.round(room) + 'px');
    return { two: cs.gridTemplateColumns.trim().split(/\s+/).length > 1,
             width: top.clientWidth, gap: parseFloat(cs.columnGap) || 0, room,
             big: Math.max(1, (window.innerHeight || 900) / 1080) };
  },
  /* Beside the map the preview takes the row's height, which is the map card's — and
     a short map card next to a very wide column is a letterbox: the cut map's default
     drawer left a 4243 × 484 px strip at 5120 wide, which nobody can usefully turn a
     model in (under the map it had been 4678 × 380). --pmin keeps it no more than two
     and a half times as wide as it is tall, whatever the map leaves it; the
     stylesheet makes it a floor under the preview's height. */
  pairColumns(top, mapCol, previewMin) {
    top.style.gridTemplateColumns = `${Math.round(mapCol)}px minmax(${previewMin}px, 1fr)`;
    top.classList.add('paired');
    const gap = parseFloat(getComputedStyle(top).columnGap) || 0;
    const previewW = Math.max(previewMin, top.clientWidth - mapCol - gap);
    top.style.setProperty('--pmin', Math.round(previewW / 2.5) + 'px');
  },
};
