#!/usr/bin/env node
/* The check that stops a page asking another site for anything, tried on every way a
 * page can ask.
 *
 * Every page says nothing is uploaded and nothing is tracked, and build.js fails the
 * build if tools/offsite.js finds a way for a page to reach another site. For a long
 * while that check was a single pattern for four tags with a quoted address, and it
 * missed most of the ways there are: an address without quotes, a stylesheet's url(),
 * an @import, a srcset, a fetch(), a meta refresh. Nothing had ever shown it to be
 * wrong, because nothing ever fed it one. So this does: one snippet for each way, all
 * of which must be found, and a set of ordinary snippets that must not be, so a check
 * that is widened until it fires at everything does not pass.
 *
 * The browser has the last word. The policy in each page (test/csp-check.js,
 * test/ui/csp.spec.js) refuses what is built out of pieces at run time, which no
 * pattern over the text can see. This is the half that fails the build early and says
 * which line.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { thirdParty } = require('../tools/offsite.js');
const pages = require('../tools/manifest.js');

const ROOT = path.join(__dirname, '..');
let bad = 0;
const say = (what, ok, detail) => {
  console.log(`  ${what.padEnd(66)}${ok ? 'ok' : `WRONG — ${detail}`}`);
  if (!ok) bad++;
};

const X = 'https://x.test';
/* Each of these makes a visitor's browser ask another site for something, or lets
   it. */
const ASKS = {
  'script src': `<script src="${X}/a.js"></script>`,
  'script src, unquoted': `<script src=${X}/a.js></script>`,
  'script src, single quotes': `<script src='${X}/a.js'></script>`,
  'script src, protocol-relative': '<script src="//x.test/a.js"></script>',
  'script src, a line break before it': `<script\n  defer\n  src="${X}/a.js"></script>`,
  'script src, upper case': `<SCRIPT SRC="HTTPS://X.TEST/a.js"></SCRIPT>`,
  'script src, a > in an earlier attribute': `<script data-x="a>b" src="${X}/a.js"></script>`,
  'script src, backslashes for slashes': '<script src="\\\\x.test/a.js"></script>',
  'script src, a tab inside the scheme': '<script src="ht\ttps://x.test/a.js"></script>',
  'script src, the colon written as a reference': '<script src="https&colon;//x.test/a.js"></script>',
  'script src, a letter written as a number': '<script src="h&#116;tps://x.test/a.js"></script>',
  'script src, a leading space': `<script src=" ${X}/a.js"></script>`,
  'script type=module': `<script type="module" src="${X}/a.mjs"></script>`,
  'stylesheet': `<link rel="stylesheet" href="${X}/a.css">`,
  'stylesheet, unquoted, protocol-relative': '<link rel=stylesheet href=//x.test/a.css>',
  'preconnect': `<link rel="preconnect" href="${X}">`,
  'dns-prefetch': `<link rel="dns-prefetch" href="${X}">`,
  'preload': `<link rel="preload" as="font" href="${X}/f.woff2">`,
  'modulepreload': `<link rel="modulepreload" href="${X}/m.js">`,
  'icon': `<link rel="icon" href="${X}/f.ico">`,
  'manifest': `<link rel="manifest" href="${X}/m.webmanifest">`,
  'alternate stylesheet': `<link rel="alternate stylesheet" href="${X}/a.css">`,
  'alternate with as=, the exemption turned round': `<link rel="alternate" href="${X}/a.css" as="style">`,
  'base href': `<base href="${X}/">`,
  'img': `<img src="${X}/a.png" alt="">`,
  'img, a > in an earlier attribute': `<img alt="a>b" src="${X}/a.png">`,
  'img, unquoted': `<img src=${X}/a.png>`,
  'img srcset, only a later candidate': `<img src="a.png" srcset="a.png 1x, ${X}/a.png 2x">`,
  'img srcset, one candidate': `<img srcset="${X}/a.png 1x">`,
  'picture source srcset': `<picture><source srcset="${X}/a.webp"></picture>`,
  'video': `<video src="${X}/a.mp4"></video>`,
  'video poster': `<video poster="${X}/a.png"></video>`,
  'source': `<video><source src="${X}/a.mp4"></video>`,
  'audio': `<audio src="${X}/a.mp3"></audio>`,
  'track': `<video><track src="${X}/a.vtt"></video>`,
  'iframe': `<iframe src="${X}/"></iframe>`,
  'object data': `<object data="${X}/a.svg"></object>`,
  'embed': `<embed src="${X}/a.swf">`,
  'input type=image': `<input type="image" src="${X}/a.png">`,
  'form action': `<form action="${X}/post"></form>`,
  'button formaction': `<button formaction="${X}/post">x</button>`,
  'a ping': `<a href="/" ping="${X}/p">x</a>`,
  'svg image href': `<svg><image href="${X}/a.png"/></svg>`,
  'svg image xlink:href': `<svg><image xlink:href="${X}/a.png"/></svg>`,
  'svg use href': `<svg><use href="${X}/a.svg#i"/></svg>`,
  'meta refresh': `<meta http-equiv="refresh" content="0;url=${X}/">`,
  'meta refresh, unquoted': `<meta http-equiv=refresh content="5; URL=//x.test/">`,
  'css url() in a style element': `<style>body{background:url(${X}/a.png)}</style>`,
  'css url(), quoted': `<style>a{background:url("${X}/a.png")}</style>`,
  'css url(), protocol-relative': '<style>a{background:url( //x.test/a.png )}</style>',
  'css @import with a string': `<style>@import "${X}/a.css";</style>`,
  'css @import with url()': `<style>@import url("${X}/a.css");</style>`,
  'css font-face src': `<style>@font-face{font-family:f;src:url(${X}/f.woff2)}</style>`,
  'css image-set': `<style>a{background:image-set("${X}/a.png" 1x)}</style>`,
  'css url() in a style attribute': '<div style="background:url(//x.test/a.png)"></div>',
  'js fetch': `<script>fetch("${X}/beacon")</script>`,
  'js fetch, single quotes': `<script>fetch('${X}/beacon', {method: 'POST'})</script>`,
  'js fetch, template string': `<script>fetch(\`${X}/beacon\`)</script>`,
  'js dynamic import': `<script>import("${X}/m.js")</script>`,
  'js importScripts': `<script>importScripts("${X}/w.js")</script>`,
  'js new Worker': `<script>new Worker("${X}/w.js")</script>`,
  'js new WebSocket': '<script>new WebSocket("wss://x.test/s")</script>',
  'js new EventSource': `<script>new EventSource("${X}/s")</script>`,
  'js sendBeacon': `<script>navigator.sendBeacon("${X}/b", "x")</script>`,
  'js XMLHttpRequest open': `<script>var r = new XMLHttpRequest(); r.open("GET", "${X}/x")</script>`,
  'js new Image().src': `<script>new Image().src="${X}/p.gif"</script>`,
  'js element src': `<script>var s = document.createElement("script"); s.src = "${X}/a.js";</script>`,
  'js setAttribute src': `<script>el.setAttribute('src', '${X}/a.png')</script>`,
  'css url() with its letters written as escapes': `<style>a{background:url(\\68ttps://x.test/a.png)}</style>`,
  'css url with the function name escaped': `<style>a{background:u\\72l(${X}/a.png)}</style>`,
  'css @import with no space after it': `<style>@import"${X}/a.css";</style>`,
  'css url() in a style attribute, the colon a reference': '<div style="background:url(https&colon;//x.test/a.png)"></div>',
  'meta refresh without url=': `<meta http-equiv="refresh" content="0;${X}/">`,
  'js import statement, side effects only': `<script type="module">import '${X}/m.js';</script>`,
  'js import statement, with names': `<script type="module">import { a } from "${X}/m.js";</script>`,
  'js fetch of a Request': `<script>fetch(new Request("${X}/b"))</script>`,
  'js XMLHttpRequest open, the method a variable': `<script>r.open(method, "${X}/x")</script>`,
  'a tag too long to read, which could be carrying anything': `<img alt="${'A'.repeat(7000)}" src="${X}/a.png">`,
  'js markup with an off-site image': `<script>el.innerHTML = '<img src="${X}/a.png">'</script>`,
};

/* Each of these is on today's pages, or something very like it, and asks nothing. */
const FINE = {
  'a link to another site': `<a href="${X}/">x</a>`,
  'a link, unquoted': `<a href=${X}/>x</a>`,
  'an area link': `<map><area href="${X}/"></map>`,
  'a canonical link': `<link rel="canonical" href="${X}/">`,
  'an alternate language': `<link rel="alternate" hreflang="de" href="${X}/de/">`,
  'an alternate feed': `<link rel="alternate" type="application/rss+xml" href="${X}/feed">`,
  'a preview image named in a meta tag': `<meta property="og:image" content="${X}/og.png">`,
  'a twitter card': `<meta name="twitter:image" content="${X}/og.png">`,
  'a refresh to this site': '<meta http-equiv="refresh" content="0;url=/other/">',
  'structured data': `<script type="application/ld+json">{"url":"${X}/","logo":"${X}/a.png"}</script>`,
  'this site\'s own script': '<script src="vendor/three.min.js"></script>',
  'this site\'s own script, from the root': '<script src="/vendor/three.min.js"></script>',
  'this site\'s own script, two levels up': '<script src="../../vendor/three.min.js"></script>',
  'this site\'s own icon': '<link rel="icon" href="favicon.svg">',
  'a data: image': '<img src="data:image/png;base64,AAAA" alt="">',
  'a blob: link': '<a href="blob:null/1234" download>x</a>',
  'an srcset on this site': '<img srcset="a.png 1x, b.png 2x" src="a.png">',
  'css url() on this site': '<style>a{background:url(a.png)}</style>',
  'css url() of a data: image': '<style>a{background:url("data:image/svg+xml;utf8,<svg/>")}</style>',
  'css url() of a fragment': '<style>a{fill:url(#grad)}</style>',
  'a style attribute with no url': '<div style="color:red"></div>',
  'js that mentions fetch in words': '<script>// we fetch nothing; "fetch the file" is prose</script>',
  'js fetch of this site': '<script>fetch("sw.js")</script>',
  'js writing a link to the clipboard': `<script>navigator.clipboard.writeText("${X}/#x")</script>`,
  'js setting a link\'s address': `<script>a.href = "${X}/"</script>`,
  'js opening a window': `<script>window.open("${X}/", "_blank")</script>`,
  'js markup with a link': `<script>el.innerHTML = '<a href="${X}/">x</a>'</script>`,
  'js comparing against a protocol': '<script>if (location.protocol === "https:") {}</script>',
  'js less-than that looks like a tag': '<script>for (var i=0;i<n;i++) { src = 1; href = 2 }</script>',
  'a meta refresh with only a delay': '<meta http-equiv="refresh" content="30">',
  'js import of this site\'s own file': '<script type="module">import { a } from "./a.js";</script>',
  'js open with a variable method to this site': '<script>r.open(method, "/x")</script>',
  'a form with no action': '<form id="f"></form>',
  'a form posting to this site': '<form action="/x"></form>',
  'a ping on this site': '<a href="/" ping="/p">x</a>',
  'text that names a URL': `<p>See ${X}/ for more</p>`,
};

console.log('every way a page can ask another site for something is found');
for (const [name, html] of Object.entries(ASKS)) {
  const hits = thirdParty(html);
  say(name, hits.length > 0, 'not found');
}
console.log('what asks nothing is left alone');
for (const [name, html] of Object.entries(FINE)) {
  const hits = thirdParty(html);
  say(name, hits.length === 0, `flagged: ${hits.join(' | ')}`);
}

console.log('what is reported');
{
  const hits = thirdParty(`<p>ok</p><img src="${X}/a.png"><link rel="stylesheet" href="${X}/b.css">`);
  say('one entry per way, each naming what it found', hits.length === 2 &&
    hits.every((h) => /x\.test/.test(h)), JSON.stringify(hits));
  const long = thirdParty(`<img src="${X}/${'a'.repeat(400)}.png">`);
  say('an entry is cut short enough to read in a build log',
      long.length === 1 && long[0].length <= 140, `${long.map((l) => l.length)}`);
  say('nothing at all is an empty list', Array.isArray(thirdParty('')) && thirdParty('').length === 0, 'not []');
}

/* The pages as they ship, and the sources they are built from, must have none: this is
   the check build.js makes, made again on what is committed. */
console.log('the pages themselves');
for (const p of pages) {
  const built = thirdParty(fs.readFileSync(path.join(ROOT, p.out), 'utf8'));
  say(`${p.out} asks no other site for anything`, built.length === 0, built.join(' | '));
  const tpl = thirdParty(fs.readFileSync(path.join(ROOT, p.template), 'utf8'));
  say(`${p.template} asks no other site for anything`, tpl.length === 0, tpl.join(' | '));
}

console.log(bad ? `\n${bad} WRONG` : '\nall as expected');
process.exit(bad ? 1 : 0);
