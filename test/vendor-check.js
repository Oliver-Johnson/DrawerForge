#!/usr/bin/env node
/* The two libraries in vendor/ are the ones that were vetted, byte for byte.
 *
 * three.js and JSZip are the only code on any page that this project did not write, and
 * both are committed rather than fetched (vendor/README.md says why). Nothing used to
 * read them: a changed byte, a swapped file or a third one added would have shipped
 * unremarked, and the README named them by the first 16 hex digits of their hash.
 *
 * Both are the official minified builds, and the full SHA-256 of each is what the
 * published npm package (three@0.128.0, jszip@3.10.1) holds, so anyone can compare them
 * independently. Changing one means changing the number here and in vendor/README.md in
 * the same commit, which is a visible act in a review rather than a quiet one.
 *
 * The check proves itself: it runs the same comparison on a small made-up folder, with its
 * own pins, that is exact, and then with one bit of one file flipped, a byte added, a file
 * added, one removed and one put in the other's place, and each must be reported. The folder
 * is made up so that a real vendor/ that is wrong reports once, not once for every case.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pages = require('../tools/manifest.js');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor');

const PINNED = {
  'three.min.js': { sha256: '9274bbcec8d96168626c732b5d31c775aa8cfb7eaa0599bec0c175908a2c1ce2', bytes: 603445 },
  'jszip.min.js': { sha256: 'acc7e41455a80765b5fd9c7ee1b8078a6d160bbbca455aeae854de65c947d59e', bytes: 97630 },
};

let bad = 0;
const say = (what, ok, detail) => {
  console.log(`  ${what.padEnd(66)}${ok ? 'ok' : `WRONG — ${detail}`}`);
  if (!ok) bad++;
};
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/* What is wrong with a vendor folder, as a list of sentences; empty when it is exactly
   the pinned files. README.md is the one other file allowed. */
function problems(dir, pins = PINNED) {
  const out = [];
  const have = fs.readdirSync(dir).filter((f) => f !== 'README.md').sort();
  for (const f of have)
    if (!pins[f]) out.push(`${f} is in vendor/ and has no pinned hash`);
  for (const [f, pin] of Object.entries(pins)) {
    if (!have.includes(f)) { out.push(`${f} is missing`); continue; }
    const buf = fs.readFileSync(path.join(dir, f));
    if (buf.length !== pin.bytes) out.push(`${f} is ${buf.length} bytes, not ${pin.bytes}`);
    if (sha256(buf) !== pin.sha256) out.push(`${f} has sha256 ${sha256(buf)}, not ${pin.sha256}`);
  }
  return out;
}

console.log('vendor/ as committed');
const now = problems(VENDOR);
say('exactly the pinned files, byte for byte', now.length === 0, now.join('; '));

const readme = fs.readFileSync(path.join(VENDOR, 'README.md'), 'utf8');
for (const [f, pin] of Object.entries(PINNED)) {
  say(`README.md gives ${f} in full`, readme.includes(pin.sha256) && readme.includes(String(pin.bytes)),
      'its full sha256 and size are not in vendor/README.md');
  say(`README.md names ${f} in its table`, new RegExp('`' + f.replace(/\./g, '\\.') + '`').test(readme), 'not in the table');
}

/* Every script any page loads from vendor/ is one of these. A page that loads a third
   file has added code nobody pinned. */
for (const p of pages) {
  const html = fs.readFileSync(path.join(ROOT, p.out), 'utf8');
  const loaded = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]);
  const odd = loaded.filter((s) => !/^(?:\.\.\/)*vendor\/(?:three\.min|jszip\.min)\.js$/.test(s));
  say(`${p.out} loads only pinned scripts`, odd.length === 0, `loads ${odd.join(', ')}`);
  const names = loaded.map((s) => path.basename(s));
  say(`${p.out}'s scripts are all pinned`, names.every((n) => PINNED[n]), names.join(', '));
}

console.log('and when it is not');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-check-'));
try {
  // two small files with pins of their own, standing in for the two libraries
  const files = { 'one.min.js': Buffer.alloc(3000, 'a'), 'two.min.js': Buffer.alloc(2000, 'b') };
  const pins = Object.fromEntries(Object.entries(files).map(([f, b]) => [f, { sha256: sha256(b), bytes: b.length }]));
  const folder = (name, change) => {
    const d = path.join(tmp, name);
    fs.mkdirSync(d);
    for (const [f, b] of Object.entries(files)) fs.writeFileSync(path.join(d, f), b);
    fs.writeFileSync(path.join(d, 'README.md'), 'notes');
    if (change) change(d);
    return problems(d, pins);
  };
  const reports = (what, got, ...parts) =>
    say(what, got.length === parts.length && parts.every((p, i) => p.test(got[i])), got.join('; ') || 'passed');
  reports('a folder of exactly the pinned files, and its README, is clean', folder('exact'));
  reports('one bit flipped in one file is reported', folder('flipped', (d) => {
    const b = Buffer.from(files['two.min.js']); b[1000] ^= 1; fs.writeFileSync(path.join(d, 'two.min.js'), b);
  }), /two\.min\.js has sha256/);
  reports('a single byte added is reported, by size and by hash', folder('appended', (d) =>
    fs.appendFileSync(path.join(d, 'one.min.js'), '\n')), /bytes, not/, /has sha256/);
  reports('a third file is reported', folder('extra', (d) =>
    fs.writeFileSync(path.join(d, 'analytics.js'), 'console.log(1)')), /analytics\.js is in vendor\//);
  reports('a file gone is reported', folder('missing', (d) => fs.unlinkSync(path.join(d, 'one.min.js'))),
          /one\.min\.js is missing/);
  reports('one library in the place of the other is reported', folder('swapped', (d) =>
    fs.copyFileSync(path.join(d, 'two.min.js'), path.join(d, 'one.min.js'))), /one\.min\.js is 2000 bytes/, /one\.min\.js has sha256/);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(bad ? `\n${bad} WRONG` : '\nall as expected');
process.exit(bad ? 1 : 0);
