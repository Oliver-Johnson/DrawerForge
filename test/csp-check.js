#!/usr/bin/env node
/* Every page carries a Content-Security-Policy, and it is the right one.
 *
 * tools/csp.js writes the policy into each page as the page is built, and
 * test/ui/csp.spec.js proves in a browser that it stops what it should and nothing the
 * tools do. This is the part that needs no browser and can say exactly which hash or
 * which directive is wrong: the committed pages are read back, each inline script is
 * hashed here a second way (a plain pattern, none of the build's own parsing) and looked
 * for in the page's script-src, and the policy is compared with what the page needs.
 *
 * Then the other direction, because a check that passes proves nothing until it has been
 * seen to fail: pages with one thing wrong each, and each must be refused.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const csp = require('../tools/csp.js');
const pages = require('../tools/manifest.js');

const ROOT = path.join(__dirname, '..');
let bad = 0;
const say = (what, ok, detail) => {
  console.log(`  ${what.padEnd(70)}${ok ? 'ok' : `WRONG — ${detail}`}`);
  if (!ok) bad++;
};

// the same job done another way: the hash of each inline <script>, found by a plain pattern
const sha = (s) => `'sha256-${crypto.createHash('sha256').update(s, 'utf8').digest('base64')}'`;
function hashesByPattern(html) {
  const out = [];
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] || '';
    if (/\bsrc\s*=/.test(attrs) || /application\/ld\+json/.test(attrs)) continue;
    out.push(sha(m[2]));
  }
  return out;
}
const policyOf = (html) => {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  return m ? m[1] : null;
};
const directive = (policy, name) => {
  const d = policy.split(';').map((x) => x.trim()).find((x) => x.split(/\s+/)[0] === name);
  return d ? d.split(/\s+/).slice(1) : null;
};

console.log('the committed pages');
for (const p of pages) {
  const html = fs.readFileSync(path.join(ROOT, p.out), 'utf8');
  const policy = policyOf(html);
  say(`${p.out} carries a policy`, !!policy, 'no Content-Security-Policy meta tag');
  if (!policy) continue;
  say(`${p.out}: it comes straight after the charset`,
      html.includes(`<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy"`), 'it is somewhere else');
  const script = directive(policy, 'script-src') || [];
  const mine = hashesByPattern(html);
  const missing = mine.filter((h) => !script.includes(h));
  say(`${p.out}: all ${mine.length} inline scripts are named by hash`, mine.length > 0 && !missing.length,
      mine.length ? `${missing.length} not in script-src, e.g. ${missing[0]}` : 'found no inline script');
  const named = script.filter((s) => s.startsWith("'sha256-"));
  say(`${p.out}: and nothing else is`, named.length === new Set(mine).size && named.every((h) => mine.includes(h)),
      `${named.length} hashes for ${new Set(mine).size} scripts`);
  say(`${p.out}: scripts only from itself and those`, script[0] === "'self'" &&
      script.slice(1).every((s) => s.startsWith("'sha256-")), script.join(' '));
  // every directive, each pinned here rather than read back from what the builder says it wants
  for (const [d, v] of [['default-src', "'none'"], ['style-src', "'unsafe-inline'"], ['img-src', "'self'"],
                        ['connect-src', "'none'"], ['base-uri', "'none'"], ['form-action', "'none'"],
                        ['worker-src', "'self'"], ['manifest-src', "'self'"]])
    say(`${p.out}: ${d} ${v}`, (directive(policy, d) || []).join(' ') === v, (directive(policy, d) || ['missing']).join(' '));
  // exactly these and no others: a directive added would otherwise be read back as wanted
  say(`${p.out}: no directive beyond the nine`, policy.split(';').map((d) => d.trim().split(/\s+/)[0].toLowerCase()).sort().join(' ') ===
      ['base-uri', 'connect-src', 'default-src', 'form-action', 'img-src', 'manifest-src', 'script-src', 'style-src', 'worker-src'].join(' '),
      policy.split(';').map((d) => d.trim().split(/\s+/)[0]).join(' '));
  say(`${p.out}: the whole policy is the one tools/csp.js writes`, csp.verify(html).length === 0,
      csp.verify(html).join('; '));
  say(`${p.out}: no inline handler or javascript: address`, csp.handlers(html).length === 0,
      csp.handlers(html).join(', '));
  say(`${p.out}: the policy is in the page once`,
      (html.match(/<meta http-equiv="Content-Security-Policy"/g) || []).length === 1, 'not exactly one policy tag');
  say(`${p.out}: and says nothing twice`, new Set(policy.split(';').map((d) => d.trim().split(/\s+/)[0].toLowerCase())).size ===
      policy.split(';').length, 'a directive is written twice');
}

console.log('what is refused');
const base = fs.readFileSync(path.join(ROOT, 'guide', 'index.html'), 'utf8');
const refused = (what, html, part) => {
  const found = csp.verify(html);
  say(what, found.length > 0 && (!part || found.some((f) => part.test(f))), found.length ? found.join('; ') : 'passed');
};
const thrown = (what, fn, part) => {
  let got = '';
  try { fn(); } catch (e) { got = e.message; }
  say(what, !!got && part.test(got), got || 'did not throw');
};
// the same page before the policy went in, from the page itself
const bare = base.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '');
say('a bare page is the one the policy is added to',
    bare !== base && csp.policyTags(bare).length === 0, 'could not take the policy out');
say('adding the policy to it gives back the committed page', csp.add(bare) === base,
    'the committed guide is not what the builder makes');

refused('a script changed by a byte is no longer named', base.replace('<script>/*', '<script> /*'), /inline script/);
refused('a script added is not named', base.replace('</body>', '<script>alert(1)</script></body>'), /inline script/);
refused('a hash left behind when its script goes', base.replace(/<script>[\s\S]*?<\/script>/, ''), /no inline script/);
refused('no policy at all', bare, /0 Content-Security-Policy/);
refused('two policies', base.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src *">'), /2 Content/);
refused('unsafe-inline for scripts', base.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"), /unsafe-inline/);
refused('unsafe-eval for scripts', base.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'"), /unsafe-eval/);
refused('any host for scripts', base.replace("script-src 'self'", "script-src 'self' https://cdn.test"), /cdn\.test/);
refused('connections opened up', base.replace("connect-src 'none'", "connect-src *"), /connect-src/);
refused('a default that is not none', base.replace("default-src 'none'", "default-src 'self'"), /default-src/);
refused('a loosened connect-src written first, ahead of the real one', base.replace("default-src 'none';", "connect-src *; default-src 'none';"), /connect-src/);
refused('a directive written twice in another case', base.replace("base-uri 'none'", "base-uri 'none'; Base-URI *"), /written twice/);
refused('style-src opened to any host', base.replace("style-src 'unsafe-inline'", "style-src 'unsafe-inline' *"), /style-src/);
refused('img-src given data: and blob:', base.replace("img-src 'self'", "img-src 'self' data: blob:"), /img-src/);
refused('a directive dropped', base.replace("base-uri 'none'; ", ''), /no base-uri/);
refused('a directive added', base.replace("base-uri 'none'", "base-uri 'none'; frame-src *"), /frame-src/);
const meta = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(base)[0];
refused('the policy moved down the head', bare.replace('</head>', () => `${meta}\n</head>`), /directly after the charset/);
refused('an inline handler', base.replace('<body', '<body onload="x()"'), /handler/);
refused('a javascript: link', base.replace('</body>', '<a href=" JaVa\tScript:x()">x</a></body>'), /javascript/);

thrown('building a page with no charset tag', () => csp.add(bare.replace('<meta charset="utf-8">', '')), /no <meta charset/);
thrown('building a page with an inline handler', () => csp.add(bare.replace('<body', '<body onclick="x()"')), /inline handler/);
thrown('building a page with a javascript: address', () => csp.add(bare.replace('</body>', '<a href="javascript:x()">x</a></body>')), /inline handler/);
thrown('building a page that holds a handler in a string it writes later',
       () => csp.add(bare.replace('</body>', '<script>el.innerHTML = \'<b onclick="x()">x</b>\'</script></body>')), /inline handler/);
// the policy's name in a comment is a comment, and does not stand in for the tag
{
  const talked = bare.replace('</body>', '<!-- the Content-Security-Policy refuses an onclick= handler -->\n</body>');
  let built = '', err = '';
  try { built = csp.add(talked); } catch (e) { err = e.message; }
  say('a page whose comment names the policy still gets one', built.includes('<meta http-equiv="Content-Security-Policy"'),
      err || 'no policy added');
  say('and is whole', built && csp.verify(built).length === 0, built ? csp.verify(built).join('; ') : err);
}
thrown('building a page with a handler written with a character reference',
       () => csp.add(bare.replace('</body>', '<a href="&#106;avascript:x()">x</a></body>')), /inline handler/);
thrown('building a page whose handler is named by its line', () => csp.add(bare.replace('<body', '<body onclick="x()"')), /line \d+/);
thrown('building a page with a script tag too long to read',
       () => csp.add(bare.replace('</body>', `<script data-x="${'A'.repeat(7000)}">alert(1)</script></body>`)), /too long to read/);
thrown('building a page with speculation rules, which a browser acts on once they are named',
       () => csp.add(bare.replace('</body>', '<script type="speculationrules">{"prefetch":[{"where":{"selector_matches":"a"}}]}</script></body>')),
       /speculationrules[\s\S]*line \d+/);
thrown('building a page with an import map', () => csp.add(bare.replace('</body>', '<script type="importmap">{"imports":{}}</script></body>')), /importmap/);
thrown('building a page with a script of a type nobody has heard of', () => csp.add(bare.replace('</body>', '<script type="text/x-nothing">1</script></body>')), /not JavaScript/);
for (const type of ['module', 'text/javascript', 'application/javascript; charset=utf-8', 'TEXT/JAVASCRIPT']) {
  let built = '', err = '';
  try { built = csp.add(bare.replace('</body>', `<script type="${type}">var inert = 1;</script></body>`)); } catch (e) { err = e.message; }
  say(`a script of type ${type} is named, and the page is whole`, built !== '' && csp.verify(built).length === 0 &&
      built.includes(csp.hashOf('var inert = 1;')), err || csp.verify(built).join('; '));
}
thrown('building a page that already has a policy', () => csp.add(base), /already carries/);
thrown('building a page whose scripts the parser would read differently',
       () => csp.add(bare.replace('</body>', '<script>var a = "<!--<script>";</script></body>')), /read differently/);

console.log(bad ? `\n${bad} WRONG` : '\nall as expected');
process.exit(bad ? 1 : 0);
