/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Drawerforge — https://drawerforge.co.uk — Copyright (C) 2026 Oliver Johnson
 * GNU AGPL v3 or later, with additional terms under section 7: see LICENSE and NOTICE.
 * Additional permission: the files this program generates — STL, 3MF, STEP, ZIP — are not
 * covered by this licence. The models you make with it are yours. */
/* The Content-Security-Policy every page carries.
 *
 * Every page says nothing is uploaded and nothing is tracked, and tools/offsite.js fails
 * the build if the text of a page says otherwise. A policy is the same promise made to
 * the browser: it will not run a script the page did not ship, and will not make a request
 * the page has no reason to make, whatever got into the page and however it was spelled.
 * The notes field once let markup through into a page; under this it would have been a
 * no-op that the browser reports instead of a hole.
 *
 * GitHub Pages cannot send headers, so it is a <meta> tag. The one thing that costs is
 * that a meta policy ignores frame-ancestors, report-uri and sandbox, which are left out.
 *
 * What it says, and why each part is what it is:
 *
 *  - default-src 'none': anything not named below is refused. Fonts, media, frames and
 *    plugins are not used and stay that way until someone decides otherwise on purpose.
 *  - script-src 'self' and a hash of each inline <script>: the page is one file with its
 *    code spliced in, so its scripts are inline and are named by what they contain. A
 *    script anyone adds to the page's text is not one of those and does not run, and
 *    nor does an inline handler (onclick=) or a string given to eval. The vendored
 *    libraries are the 'self' part. Adding a script to a template changes its hash and
 *    so changes the policy in the same build; nothing is kept in step by hand.
 *  - style-src 'unsafe-inline': the styles are inline, and a style attribute cannot be
 *    hashed. A style cannot run code, so this is the one place the policy is open, on
 *    purpose.
 *  - img-src, manifest-src and worker-src 'self': the icon, the app manifest and the
 *    service worker. No page loads a picture from a data: or blob: address (the tools
 *    draw into a canvas, and a download is a link the visitor follows, which no policy
 *    governs), so those are not allowed; a feature that needs one says so here.
 *  - connect-src 'none': the page makes no request of its own once it is loaded. The
 *    service worker's own fetches are not the page's and are not covered by this.
 *  - base-uri and form-action 'none': a page cannot be pointed somewhere else by a
 *    <base>, and no form can post anywhere.
 *
 * The hashes are worked out from the finished page, last of all the steps that make it
 * (tools/generated.js), so they are of the bytes that ship and the service worker's
 * cache name covers them. A page whose scripts cannot be named safely makes the build
 * fail, rather than ship a policy that is wrong or one that is missing.
 *
 * test/csp-check.js reads the committed pages back and proves the policy is whole, and
 * test/ui/csp.spec.js proves in a browser that it blocks what it should and nothing the
 * tools do.
 */
'use strict';
const crypto = require('crypto');
const { tag, decode, lineOf } = require('./offsite.js');

const CHARSET = '<meta charset="utf-8">';
const META_NAME = 'Content-Security-Policy';

const hashOf = (text) => `'sha256-${crypto.createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/* A <script> the browser runs as JavaScript: no type, an empty one, a JavaScript MIME type
   (the list the HTML standard keeps, parameters aside) or a module. Anything else is data
   to the page, and some of it is data a browser acts on: a speculation-rules block makes
   the browser prefetch or prerender whatever it lists, or any link the visitor hovers, from
   another site, and that is a navigation, which no <meta> policy can stop. */
const JS_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'application/ecmascript',
  'application/x-ecmascript', 'application/x-javascript', 'text/ecmascript', 'text/jscript',
  'text/livescript', 'text/x-ecmascript', 'text/x-javascript', 'text/javascript1.0', 'text/javascript1.1',
  'text/javascript1.2', 'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5']);

/* The page's inline scripts, as { body, hash }, in the order they come. A script with a
   src is the vendored libraries and is the 'self' part. Structured data (JSON-LD) is not
   run, and the browser does not ask for a hash for it. A script is named only if it runs as
   JavaScript; any other type is a decision for this file and fails the build, because a hash
   is what lets a browser act on a speculation-rules block or an import map. */
function inlineScripts(html) {
  const out = [];
  const open = /<script\b/gi;
  let m;
  while ((m = open.exec(html))) {
    const t = tag(html, m.index);
    if (!t || t.name !== 'script') continue;
    if (t.unreadable) throw new Error(`a <script> tag on line ${lineOf(html, m.index)} is too long to read, so it cannot be named in the policy`);
    const close = /<\/script[\s/>]/i.exec(html.slice(t.end));
    if (!close) throw new Error(`the <script> on line ${lineOf(html, m.index)} is never closed`);
    const body = html.slice(t.end, t.end + close.index);
    open.lastIndex = t.end + close.index;
    const has = (n) => t.attrs.some((a) => a[0] === n);
    const type = (t.attrs.find((a) => a[0] === 'type') || [, ''])[1].trim().toLowerCase();
    if (has('src') || type === 'application/ld+json') continue;
    if (!JS_TYPES.has(type.split(';')[0].trim()))
      throw new Error(`the <script type="${type}"> on line ${lineOf(html, m.index)} is not JavaScript or structured data: ` +
        'speculation rules and import maps in particular are a decision for tools/csp.js, since a browser acts on them');
    // The HTML parser reads a script that holds both of these differently from a plain
    // search for the closing tag, so a hash taken here might not be the one it checks.
    if (/<!--/.test(body) && /<script/i.test(body))
      throw new Error('an inline script holds both "<!--" and "<script", which browsers read differently from a search for </script>');
    out.push({ body, hash: hashOf(body) });
  }
  return out;
}

/* What would run from the page's own markup without being a script element: an inline
   event handler, a javascript: address. The policy refuses both, so one found is a
   button that will never work; better the build says so than a visitor finds out. */
function handlers(html) {
  const found = [];
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) {
    const t = tag(html, at);
    if (!t) continue;
    const where = `line ${lineOf(html, at)}`;
    if (t.unreadable) { found.push(`a <${t.name}> too long to read, ${where}`); continue; }
    for (const [name, value] of t.attrs) {
      if (/^on[a-z]+$/.test(name)) found.push(`<${t.name} ${name}=…>, ${where}`);
      else if (/^(?:href|src|action|formaction|data|xlink:href)$/.test(name) &&
               /^[\s\u0000-\u0020]*j[\s]*a[\s]*v[\s]*a[\s]*s[\s]*c[\s]*r[\s]*i[\s]*p[\s]*t[\s]*:/i.test(decode(value)))
        found.push(`<${t.name} ${name}="javascript:…">, ${where}`);
    }
  }
  for (const m of html.matchAll(/setAttribute\(\s*["'](on[a-z]+)["']/gi))
    found.push(`setAttribute('${m[1]}'), line ${lineOf(html, m.index)}`);
  return found;
}

function directives(scripts) {
  return [
    ["default-src", "'none'"],
    ["script-src", ["'self'", ...scripts.map((s) => s.hash)].join(' ')],
    ["style-src", "'unsafe-inline'"],
    ["img-src", "'self'"],
    ["manifest-src", "'self'"],
    ["worker-src", "'self'"],
    ["connect-src", "'none'"],
    ["base-uri", "'none'"],
    ["form-action", "'none'"],
  ];
}

/* The page's policy tags, found the way the browser finds them, by what the tag is, and
   not by the header's name appearing somewhere in the text: a comment can say it. */
function policyTags(html) {
  const out = [];
  for (const m of html.matchAll(/<meta\b/gi)) {
    const t = tag(html, m.index);
    if (t && !t.unreadable && t.attrs.some((a) => a[0] === 'http-equiv' && a[1].trim().toLowerCase() === META_NAME.toLowerCase()))
      out.push({ at: m.index, t });
  }
  return out;
}

/* The policy for this page, as the string a meta tag carries. */
function policy(html) {
  const seen = new Set();
  const unique = inlineScripts(html).filter((s) => !seen.has(s.hash) && seen.add(s.hash));
  return directives(unique).map(([d, v]) => `${d} ${v}`).join('; ');
}

/* The page with its policy in it, directly after the charset so it is in force before
   anything else in the head is read. Refuses a page that cannot carry it. */
function add(html) {
  if (policyTags(html).length) throw new Error(`the page already carries a ${META_NAME}`);
  if (!html.includes(CHARSET))
    throw new Error(`the page has no ${CHARSET}, which is where its ${META_NAME} goes`);
  const bad = handlers(html);
  if (bad.length)
    throw new Error(`the page has ${bad.length} inline handler(s) its ${META_NAME} would refuse: ${bad.slice(0, 5).join(', ')}`);
  const meta = `<meta http-equiv="${META_NAME}" content="${policy(html)}">`;
  return html.replace(CHARSET, () => `${CHARSET}\n${meta}`);
}

/* What is wrong with the policy this page carries, as a list of sentences; empty when it
   is whole. Reads the meta back out of the page and compares it with the page's scripts
   rather than rebuilding it, so a hand edit to either shows. */
function verify(html) {
  const problems = [];
  const metas = policyTags(html);
  if (metas.length !== 1) return [`${metas.length} ${META_NAME} tags, not 1`];
  const at = html.indexOf(CHARSET);
  if (at < 0 || metas[0].at !== at + CHARSET.length + 1)
    problems.push(`the ${META_NAME} is not directly after the charset`);
  const content = (metas[0].t.attrs.find((a) => a[0] === 'content') || [, ''])[1];
  /* A browser obeys the first of a directive written twice and ignores the rest, and
     takes its name in any case; so a second one is a mistake whichever it says. */
  const have = new Map();
  for (const d of content.split(';').map((x) => x.trim()).filter(Boolean)) {
    const [name, ...values] = d.split(/\s+/);
    const key = name.toLowerCase();
    if (have.has(key)) problems.push(`${key} is written twice`);
    else have.set(key, values);
  }
  const need = new Map(directives(inlineScripts(html)).map(([d, v]) => [d, v.split(' ')]));
  for (const [d, v] of need) {
    if (!have.has(d)) { problems.push(`no ${d}`); continue; }
    const got = have.get(d);
    if (d === 'script-src') continue;
    if (got.join(' ') !== v.join(' ')) problems.push(`${d} is ${got.join(' ')}, not ${v.join(' ')}`);
  }
  for (const d of have.keys()) if (!need.has(d)) problems.push(`${d} is not one the page's policy names`);
  const script = have.get('script-src') || [];
  const hashes = new Set(script.filter((s) => /^'sha256-/.test(s)));
  for (const s of inlineScripts(html))
    if (!hashes.has(s.hash)) problems.push(`an inline script (${s.body.length} characters, "${s.body.trim().slice(0, 30).replace(/\s+/g, ' ')}…") is not in script-src`);
  const mine = new Set(inlineScripts(html).map((s) => s.hash));
  for (const h of hashes) if (!mine.has(h)) problems.push(`script-src names ${h}, which no inline script on the page matches`);
  for (const s of script)
    if (s !== "'self'" && !/^'sha256-[A-Za-z0-9+/]{43}='$/.test(s))
      problems.push(`script-src allows ${s}, which it should not`);
  if (!script.includes("'self'")) problems.push("script-src does not allow 'self', so the vendored libraries would not load");
  const bad = handlers(html);
  if (bad.length) problems.push(`inline handlers the policy would refuse: ${bad.slice(0, 5).join(', ')}`);
  return problems;
}

module.exports = { add, policy, verify, inlineScripts, handlers, policyTags, hashOf, META_NAME };
