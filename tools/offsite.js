/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Drawerforge — https://drawerforge.co.uk — Copyright (C) 2026 Oliver Johnson
 * GNU AGPL v3 or later, with additional terms under section 7: see LICENSE and NOTICE.
 * Additional permission: the files this program generates — STL, 3MF, ZIP — are not
 * covered by this licence. The models you make with it are yours. */
/* Does this page ask another site for anything?
 *
 * Every page says nothing is uploaded and nothing is tracked. build.js runs this on each
 * template and again on each finished page, and fails the build on a hit; test/offsite-check.js
 * feeds it one snippet for every way a page can ask, and several that must pass.
 *
 * It began as one pattern for four tags with a quoted address, which found three of the
 * dozens of ways there are. What it does now is read the text the way a browser does,
 * as far as that matters:
 *
 *  - every tag, with its attributes taken apart properly (quoted or not, a `>` inside a
 *    quoted value, a line break in the middle), because the address is in an attribute
 *    and which attribute decides whether the browser fetches it;
 *  - every url() and @import, which sit in a <style> element or a style attribute and are
 *    found by their own shape wherever they are;
 *  - the handful of calls that make a script ask (fetch, import, new Worker, sendBeacon,
 *    new WebSocket, an XMLHttpRequest, an element's src), when they are given an address
 *    that is written out.
 *
 * An address is off-site when it names a host: "https:", "http:", "ws:", "wss:" or "ftp:",
 * or "//" with nothing before it. A browser also takes a backslash for a slash, drops tabs
 * and line breaks from inside an address, ignores spaces at its start and reads the
 * character references a page can spell it with, so all of those are undone first;
 * otherwise "\\x.test" or "ht&#9;tps:" walks past.
 *
 * A link, a canonical or alternate-language link and an address in a <meta> tag's content
 * name a page without fetching it, so they pass, as does anything on this site, data:
 * and blob:.
 *
 * Reading the text can only find an address that is written out. One a script builds from
 * pieces at run time is for the policy each page carries (tools/csp.js) to refuse, in the
 * browser, which is why both exist.
 */
'use strict';

/* An address names another site. After the cleaning below it starts with a scheme that
   reaches the network, or with // (the same, with the scheme of the page). */
const ABSOLUTE = /^(?:(?:https?|wss?|ftp):|\/\/)/i;

const NAMED = { colon: ':', sol: '/', Tab: '\t', NewLine: '\n', bsol: '\\', period: '.' };
const decode = (s) => s
  .replace(/&#x([0-9a-f]+);?/gi, (m, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
  .replace(/&#(\d+);?/g, (m, d) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
  .replace(/&([A-Za-z]+);/g, (m, n) => (Object.prototype.hasOwnProperty.call(NAMED, n) ? NAMED[n] : m));

function isOffsite(value) {
  const v = decode(String(value))
    .replace(/[\t\n\r]/g, '')     // the URL parser removes these wherever they are
    .replace(/^[\u0000-\u0020]+/, '')   // and leading control characters and spaces
    .replace(/\\/g, '/');         // a backslash is a slash in an address
  return ABSOLUTE.test(v);
}

/* Attributes that make a browser fetch or contact the address they hold. `href` is
   here too, for every tag it can be fetched on; the ones that only name a page are let
   through by `fetches` below. */
const FETCHING = new Set(['src', 'srcset', 'imagesrcset', 'href', 'xlink:href', 'data', 'poster',
  'action', 'formaction', 'ping', 'background', 'codebase', 'manifest']);

/* One tag's attributes, as the HTML tokenizer takes them. Returns null for something that
   starts like a tag and never ends like one, which in practice is `a<b` inside a script. */
function tag(text, at) {
  const m = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(text.slice(at, at + 64));
  if (!m) return null;
  const attrs = [];
  let i = at + m[0].length;
  const limit = Math.min(text.length, at + 6000);
  while (i < limit) {
    while (i < limit && /[\s/]/.test(text[i])) i++;
    if (text[i] === '>') return { name: m[1].toLowerCase(), attrs, end: i + 1 };
    const n = /^[^\s=>/"']+/.exec(text.slice(i, i + 200));
    if (!n) { i++; continue; }
    i += n[0].length;
    while (i < limit && /\s/.test(text[i])) i++;
    let value = '';
    if (text[i] === '=') {
      i++;
      while (i < limit && /\s/.test(text[i])) i++;
      const q = text[i];
      if (q === '"' || q === "'") {
        const close = text.indexOf(q, i + 1);
        if (close < 0 || close >= limit) return null;
        value = text.slice(i + 1, close);
        i = close + 1;
      } else {
        const u = /^[^\s>]*/.exec(text.slice(i, i + 4000))[0];
        value = u;
        i += u.length;
      }
    }
    attrs.push([n[0].toLowerCase(), value]);
  }
  return null;
}

/* Does this tag fetch what its attribute holds? An <a> or <area> goes there only when the
   visitor chooses to, and so does a canonical or alternate-language <link>. An alternate
   that is a stylesheet, or says what it is `as`, is fetched, and is the way round the
   exemption if it is not looked for. */
function fetches(name, attr, rel, hasAs) {
  if (attr !== 'href') return true;
  if (name === 'a' || name === 'area') return false;
  if (name !== 'link') return true;
  const tokens = rel.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length || hasAs) return true;
  return !tokens.every((t) => t === 'canonical' || t === 'alternate');
}

const ANY = '(?:(?:https?|wss?|ftp):|//|\\\\\\\\)';
const q = '["\'`]?\\s*';
const FROM_TEXT = [
  // CSS: url(...) and @import, in a <style> element, a style attribute or a script's string
  new RegExp(`\\burl\\(\\s*${q}${ANY}`, 'i'),
  new RegExp(`@import\\s+(?:url\\(\\s*)?${q}${ANY}`, 'i'),
  new RegExp(`\\bimage-set\\(\\s*${q}${ANY}`, 'i'),
  // script: a call that makes the page ask, given an address written out
  new RegExp(`\\b(?:fetch|import|importScripts|sendBeacon|Worker|SharedWorker|WebSocket|EventSource)\\s*\\(\\s*["'\`]\\s*${ANY}`, 'i'),
  new RegExp(`\\.open\\(\\s*["'][A-Za-z]+["']\\s*,\\s*["'\`]\\s*${ANY}`),
  new RegExp(`\\.(?:src|srcset|data|poster|action|formAction|ping|imageSrcset)\\s*=\\s*["'\`]\\s*${ANY}`),
  new RegExp(`setAttribute\\(\\s*["'](?:src|srcset|data|poster|action|formaction|ping)["']\\s*,\\s*["'\`]\\s*${ANY}`, 'i'),
];

/* Everything on the page that would reach another site, each as a short piece of the
   text it was found in. An empty list is a clean page. */
function thirdParty(html) {
  const found = [];
  const note = (s) => found.push(String(s).replace(/\s+/g, ' ').slice(0, 110));

  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) {
    const t = tag(html, at);
    if (!t) continue;
    const get = (n) => (t.attrs.find((a) => a[0] === n) || [, ''])[1];
    for (const [attr, value] of t.attrs) {
      if (!FETCHING.has(attr)) continue;
      if (!fetches(t.name, attr, get('rel'), t.attrs.some((a) => a[0] === 'as'))) continue;
      if (attr === 'srcset' || attr === 'imagesrcset') {
        // "a.png 1x, https://x.test/a.png 2x": every candidate's address, which is its first word
        if (value.split(',').some((c) => isOffsite(c.trim().split(/\s+/)[0] || ''))) note(html.slice(at, t.end));
        continue;
      }
      if (isOffsite(value)) { note(html.slice(at, t.end)); break; }
    }
    if (t.name === 'meta' && /^refresh$/i.test(get('http-equiv'))) {
      const to = /\burl\s*=\s*["']?\s*([^"';]*)/i.exec(decode(get('content')));
      if (to && isOffsite(to[1])) note(html.slice(at, t.end));
    }
  }

  for (const re of FROM_TEXT) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    for (const m of html.matchAll(g)) {
      const from = Math.max(0, m.index - 20);
      note(html.slice(from, m.index + m[0].length + 60));
    }
  }
  return found;
}

module.exports = { thirdParty, isOffsite, tag };
