#!/usr/bin/env node
/* build.js refuses a broken page, and says which check and what it found.
 *
 * Its checks each caught a bug that shipped, and each is a quiet kind of check: when it
 * works the build is silent, and when it stops working the build is silent too. Nothing
 * ever fed one a bad page, so a check that had been neutered by a refactor looked just
 * like a tree with nothing wrong in it.
 *
 * This copies the site's sources to a scratch folder, breaks one thing at a time the way
 * the check is meant to catch, runs the real build.js there with --check (which writes
 * nothing) and expects it to stop, with the check's own words. The first run breaks
 * nothing, so a failure after it is the break and not a copy that never built.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let bad = 0;
const say = (what, ok, detail) => {
  console.log(`  ${what.padEnd(76)}${ok ? 'ok' : `WRONG — ${detail}`}`);
  if (!ok) bad++;
};

/* Everything the build reads or compares against: the files git holds, plus any a change
   has added and not yet staged, from the working tree as it is, so an edit not yet
   committed is the one tried. Not the gitignored folders of a developer's checkout. */
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 }).split('\0')
  .filter((f) => f && !/^(test|docs|\.github)\//.test(f) && fs.lstatSync(path.join(ROOT, f), { throwIfNoEntry: false })?.isFile());
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-checks-'));

const run = () => {
  const r = spawnSync(process.execPath, ['build.js', '--check'], { cwd: tmp, encoding: 'utf8' });
  return { code: r.status, text: `${r.stdout}\n${r.stderr}` };
};
const at = (rel) => path.join(tmp, rel);

/* Break one file, build, put it back. `change` gets the file's text and returns the
   broken text; `expect` is what the build must say. */
function breaks(what, rel, change, expect) {
  const original = fs.readFileSync(at(rel));
  try {
    const text = original.toString('utf8');
    const broken = change(text);
    if (broken === text) { say(what, false, `the test did not change ${rel}`); return; }
    fs.writeFileSync(at(rel), broken);
    const r = run();
    const ok = r.code === 1 && /BUILD FAILED|STALE/.test(r.text) && expect.test(r.text);
    say(what, ok, `exit ${r.code}; ${r.text.trim().split('\n').filter((l) => /FAILED|STALE|  - /.test(l)).slice(0, 4).join(' | ') || 'no complaint'}`);
  } finally {
    fs.writeFileSync(at(rel), original);
  }
}

try {
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  }
  console.log('a copy of the site as it is');
  {
    const r = run();
    say('builds clean, so what follows is the break and not the copy', r.code === 0, r.text.trim().slice(-300));
  }

  console.log('each check, shown a broken page');
  const TEMPLATE = 'src/template.html';
  const before = (marker, add) => (t) => t.replace(marker, () => add + marker);
  breaks('1 syntax: a script that does not parse', 'src/shared-ui/fields.js',
         (t) => t + '\nfunction (\n', /syntax error in src\/shared-ui\/fields\.js/);
  breaks('2 id: the ui asks for an element the template does not have', 'src/ui.js',
         (t) => t + "\n$('noSuchElementAnywhere');\n", /absent from src\/template\.html[\s\S]*noSuchElementAnywhere/);
  breaks('3 display: an element hidden that nothing ever shows', TEMPLATE,
         before('</body>', '<div id="ghostPanel" style="display:none"></div>\n'), /never un-hidden[\s\S]*#ghostPanel/);
  breaks('4 off-site, in the template: a script from a CDN', TEMPLATE,
         before('</body>', '<script src="https://cdn.test/x.js"></script>\n'),
         /third-party subresource\(s\) in src\/template\.html/);
  breaks('4 off-site, in the template: a stylesheet, unquoted and without a scheme', TEMPLATE,
         before('</body>', '<link rel=stylesheet href=//cdn.test/a.css>\n'),
         /third-party subresource\(s\) in src\/template\.html/);
  breaks('4 off-site, in the template: a style rule\'s url()', TEMPLATE,
         before('</body>', '<style>body{background:url(https://cdn.test/a.png)}</style>\n'),
         /third-party subresource\(s\) in src\/template\.html/);
  breaks('4 off-site, only in the finished page: markup a script writes', 'src/shared-ui/chrome.js',
         (t) => t + "\ndocument.head.insertAdjacentHTML('beforeend', '<img src=\"https://cdn.test/p.png\">');\n",
         /third-party subresource\(s\) in the built index\.html/);
  breaks('4 off-site, only in the finished page: a fetch a script makes', 'src/shared-ui/chrome.js',
         (t) => t + "\nfetch('https://cdn.test/beacon');\n",
         /third-party subresource\(s\) in the built index\.html/);
  breaks('4 off-site, in the service worker, which no page\'s policy governs', 'src/sw.js',
         (t) => t + "\nfetch('https://cdn.test/ping');\n", /service worker asks another site/);
  breaks('5 policy: a page with no charset tag to put it after', TEMPLATE,
         (t) => t.replace('<meta charset="utf-8">', ''), /no <meta charset="utf-8">/);
  breaks('5 policy: a page with an inline handler the policy would refuse', TEMPLATE,
         (t) => t.replace('<body', '<body onclick="x()"'), /inline handler/);
  breaks('6 a page the template cannot take its script in', TEMPLATE,
         (t) => t.replace(/\/\*__CORE__\*\//, ''), /missing the \/\*__CORE__\*\/ marker/);
  breaks('7 a page that no longer matches its sources', 'index.html',
         (t) => t + ' ', /STALE: index\.html/);
  breaks('8 a file the service worker caches changed without rebuilding it', 'favicon.svg',
         () => '<svg/>', /STALE: sw\.js/);
  {
    const f = at('icon-192.png');
    const keep = fs.readFileSync(f);
    fs.unlinkSync(f);
    const r = run();
    fs.writeFileSync(f, keep);
    say('8 a service worker that would cache a file that is not there',
        r.code === 1 && /sw\.js would cache icon-192\.png, which does not exist/.test(r.text),
        `exit ${r.code}; ${r.text.trim().split('\n').slice(-3).join(' | ')}`);
  }

  console.log('and still clean afterwards');
  {
    const r = run();
    say('the copy builds clean again once every break is undone', r.code === 0, r.text.trim().slice(-300));
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(bad ? `\n${bad} WRONG` : '\nall as expected');
process.exit(bad ? 1 : 0);
