/* SPDX-License-Identifier: AGPL-3.0-or-later
 * Drawerforge — https://drawerforge.co.uk — Copyright (C) 2026 Oliver Johnson
 * GNU AGPL v3 or later, with additional terms under section 7: see LICENSE and NOTICE.
 * Additional permission: the files this program generates — STL, 3MF, STEP, ZIP — are not
 * covered by this licence. The models you make with it are yours. */
/* Shared page furniture — runs on every page, tools and prose alike. */
(function () {
  /* Carry the working state across links that ask for it.
     The guide pages hold no state of their own, so following one and coming back
     used to throw away whatever layout you had. Anything marked data-carry passes
     the current hash straight through. */
  var links = document.querySelectorAll('a[data-carry]');
  if (document.body.hasAttribute('data-carry-all')) {
    // every internal link on a prose page carries: hub to spoke, spoke to spoke and
    // back to the tools. Marking them individually meant one missed link threw the
    // layout away, which is exactly what happened with the guide cross-links.
    links = [].filter.call(document.querySelectorAll('a[href]'), function (a) {
      var h = a.getAttribute('href') || '';
      return h && !/^(https?:|mailto:|#)/.test(h);
    });
  }
  /* The link's own anchor gives way to the layout: an address holds one fragment, and
     "../#heights" with the layout added was "#heights#w=…", which the tools read as a
     layout missing its drawer. */
  for (const a of links)
    a.addEventListener('click', function (e) {
      if (!location.hash || location.hash.length < 3) return;
      e.preventDefault();
      location.href = a.getAttribute('href').split('#')[0] + location.hash;
    });

  /* "Report a problem with this design", in the footer of each tool: two links to the
     repository's bug form, and the reporter chooses what comes with it.

     "Without technical information" (#reportPlain) is the form and nothing else. Its markup
     is the whole of it, so it works with no script and this file never touches it.

     "With technical information" (#reportLink) fills in two of the form's fields, because a
     report is hard to act on without them: the layout link, since the whole design lives in
     the address and cannot be reproduced without it, and the browser, as the browser itself
     says what it is (its user-agent string: usually its name and version and the system it
     runs on, and in some phone apps more, such as the phone's model and language). The
     form asks for the browser and the system. The footer says what each carries. Nothing is requested here: the visitor goes to GitHub only by
     following a link, and presses Submit there, with both fields in front of them. The
     markup's own href is the bare form, which is what the link stays for a visitor with no
     script.

     The layout address given is the site's own (the page's canonical link) plus the page's
     fragment, not location.href: a copy opened from a folder or served from a fork would
     otherwise put a file path or a private address in a public issue, and a link to either
     is no use to the person reading the report.

     It is aimed when it is about to be used, not when the address changes. Both tools write
     their address with replaceState, which fires no hashchange, so a listener on that would
     point at the design as it was when the page opened. The events are the ways a link is
     reached: the pointer arriving or pressing, focus by keyboard, the context menu's "copy
     link address", and the click itself, which runs before the browser follows the link.

     A layout that would make the address longer than 7000 characters is left out and the
     browser kept: the link is percent-encoded, so a large layout (a bin with long notes)
     grows several times over, and a very long address is refused by GitHub with an error
     instead of a form. The form then asks for the layout link itself. 7000 is our own
     cautious figure; GitHub does not state one. */
  var report = document.getElementById('reportLink');
  if (report) {
    var form = report.getAttribute('href');
    var canonical = document.querySelector('link[rel="canonical"]');
    var aim = function () {
      var href = form;
      // cut short, in case a browser's account of itself runs on; the form's field is one line
      if (navigator.userAgent) href += '&browser=' + encodeURIComponent(navigator.userAgent.slice(0, 300));
      if (canonical && canonical.href && location.hash.length >= 3) {
        var filled = href + '&layout=' + encodeURIComponent(canonical.href + location.hash);
        if (filled.length <= 7000) href = filled;
      }
      report.setAttribute('href', href);
    };
    ['mouseover', 'focus', 'pointerdown', 'contextmenu', 'click', 'auxclick']
      .forEach(function (type) { report.addEventListener(type, aim); });
    aim();
  }

  /* Skip links move focus and leave the address alone. Followed the ordinary way, one
     put #stage in the address bar where the tools keep the layout, and a hash change
     reloads both tools — so the first thing Tab reaches wiped the drawer on screen and
     then the save behind it. The target takes focus (tabindex="-1"), and focusing it
     scrolls it into view, which is all the jump was for. */
  for (const s of document.querySelectorAll('a.skip'))
    s.addEventListener('click', function (e) {
      var t = document.getElementById((s.getAttribute('href') || '').slice(1));
      if (!t) return;
      e.preventDefault();
      t.focus();
    });

  /* The phone's section bar (its markup says why it is there). It does what the skip link
     does — scroll, and move focus so the next Tab carries on from where you landed — and
     for the same reason never touches location.hash. Each button lists the places it can
     go and takes the first one on screen: in the bins page's single-bin mode panel 01 and
     the drawer map are hidden, and Settings is then the bin's own panel. A panel takes
     focus on its header button, which is a real control. A card is given tabindex="-1"
     only while it holds focus: carried in the markup, every click inside the card would
     focus the card and draw a ring round it. The bar does not cover what it jumps to,
     because the page's scroll-padding-top on a phone (style.css) is its height. */
  var jumpbar = document.getElementById('jumpbar');
  if (jumpbar) jumpbar.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-jump]');
    if (!b) return;
    var t = b.getAttribute('data-jump').split(' ')
      .map(function (id) { return document.getElementById(id); })
      .filter(function (el) { return el && el.getClientRects().length; })[0];
    if (!t) return;
    t.scrollIntoView({ block: 'start' });
    var f = t.querySelector(':scope>h2>button');
    if (!f) {
      f = t;
      if (!t.hasAttribute('tabindex')) {
        t.setAttribute('tabindex', '-1');
        t.addEventListener('blur', function () { t.removeAttribute('tabindex'); }, { once: true });
      }
    }
    f.focus({ preventScroll: true });
  });

  /* The bar comes down once the header has gone off the top, and goes back up when it
     returns (style.css says why it waits). An observer rather than a scroll listener:
     it costs nothing while the page scrolls, and it also catches the header leaving by
     any other route, a jump or a focused field pulling the page down. Without one (an old
     browser) the bar simply never comes down, and the page is as it was before the bar. */
  var head = document.querySelector('header');
  if (jumpbar && head && window.IntersectionObserver)
    new IntersectionObserver(function (es) {
      jumpbar.classList.toggle('on', !es[es.length - 1].isIntersecting);
    }).observe(head);

  /* "more" in a long hint. Several hints ran to six or eight lines, so the rail was a long
     read before you reached its controls, and on a phone it pushed the working surface
     further down. Each long one shows its first sentence and then this button, and the
     rest opens in place under it. The words never leave the hint: the build's audits and
     the tests read them there, and a hint the page shows or hides by joint type still
     holds its whole text either way. Delegated rather than wired per button, because the
     page writes some hints itself after load (DF.hint in widgets.js) and theirs is the
     same button. The label says which way it goes; aria-expanded says it to a screen
     reader. */
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('.hint button.more') : null;
    var rest = b && b.nextElementSibling;
    if (!rest || !rest.classList.contains('moretext')) return;
    var open = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', String(open));
    b.textContent = open ? 'less' : 'more';
    rest.hidden = !open;
  });
  /* Every one of them says "more", so a screen reader listing the page's buttons, which is
     a common way through a page, read the same word a dozen times and more with nothing to
     tell which hint each would open. The name stays the word on screen; each is described
     by the sentence it continues, the hint's first, wrapped here as the page opens in a
     span for the button to point at. Wrapped and nothing else: the words, and the hint's
     text, are as they were. A button that already has a description is left alone — DF.hint
     gives the hints the page writes their own as it makes them. */
  let leads = 0;
  for (const b of document.querySelectorAll('.hint button.more:not([aria-describedby])')) {
    const lead = document.createElement('span');
    do leads++; while (document.getElementById('morelead' + leads));
    lead.id = 'morelead' + leads;
    while (b.parentNode.firstChild !== b) lead.appendChild(b.parentNode.firstChild);
    b.before(lead);
    b.setAttribute('aria-describedby', lead.id);
  }

  /* A touch screen has no wheel and no shift key, so "wheel zoom · shift-drag pan"
     described controls that do not exist there. Rewritten rather than removed: the
     gestures are still worth naming, they are just different ones. Matching on
     pointer:coarse rather than width, because the question is what the input device
     can do, not how wide the screen is. */
  var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  var hint = document.getElementById('threehint');
  if (hint && coarse) hint.textContent = 'drag rotate · pinch zoom';

  /* Full-screen preview.
     On a touch screen the 3D preview was unusable: dragging a finger across it
     scrolled the page instead of rotating the model, because the canvas has to let
     the page scroll or you could never scroll past it. Rather than trade one for the
     other, expanding it makes the choice explicit — full screen, page scrolling
     locked, and touch-action off the canvas so a drag rotates. Escape or the button
     puts it back. Both tools resize their renderer from a window resize event, so
     one dispatch covers them. */
  var wrap = document.getElementById('threewrap');
  if (wrap) {
    /* Fit, beside it. Once you have zoomed into a corner or panned the drawer half out of
       view there was no way back but zooming out by feel or reloading the page. The
       button only announces itself — each tool listens for 'previewfit' and frames its
       own camera, since the two keep their cameras differently and this file is shared
       with pages that have none. Fit keeps the angle you are looking from: it answers
       "show me all of it", not "start again". */
    var row = document.createElement('div');
    row.className = 'previewbtns';
    var fit = document.createElement('button');
    fit.className = 'fitbtn';
    fit.type = 'button';
    fit.title = 'Fit the whole design in the view';
    fit.setAttribute('aria-label', fit.title);
    fit.textContent = 'Fit';
    fit.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      wrap.dispatchEvent(new CustomEvent('previewfit'));
    });
    row.appendChild(fit);

    var btn = document.createElement('button');
    btn.className = 'previewbtn';
    btn.type = 'button';
    btn.title = 'Expand the preview';
    btn.setAttribute('aria-label', 'Expand the preview');
    btn.textContent = 'Expand';
    row.appendChild(btn);
    wrap.appendChild(row);

    var setExpanded = function (on) {
      wrap.classList.toggle('expanded', on);
      document.body.classList.toggle('previewlock', on);
      btn.textContent = on ? 'Close' : 'Expand';
      btn.title = on ? 'Close the preview' : 'Expand the preview';
      btn.setAttribute('aria-label', btn.title);
      // let the page settle at its new size before the renderer measures it
      requestAnimationFrame(function () { window.dispatchEvent(new Event('resize')); });
    };
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      setExpanded(!wrap.classList.contains('expanded'));
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && wrap.classList.contains('expanded')) setExpanded(false);
    });
  }

  /* Tip jar. Persistent, but dismissible and it stays dismissed — a banner you
     cannot get rid of is worse than no banner. The flag is a local preference,
     not a tracker: nothing leaves the browser.

     It no longer appears on load. It is fixed to the bottom right, so it sits over
     whatever happens to be at the foot of the viewport, and on arrival that is the
     first thing anyone reads: measured at 1440 it landed mid-sentence in the export
     explainer, and at 390 across the dividers fields. First load is also the least
     earned moment to ask for money — the visitor has not used the tool yet. So it
     waits for the visitor to have started: a scroll, which on either tool means they
     are working rather than merely arrived. The timer is the fallback for a drawer
     that fits on one screen, where no scroll ever happens and the jar would otherwise
     never show. Whichever comes first, once, and then it stays.

     The markup ships it `hidden` so it cannot flash before this runs. That does mean
     no tip jar without JavaScript, which is the right trade for a page whose entire
     content is generated by JavaScript, and harmless on the prose pages. */
  var bar = document.getElementById('kofi');
  if (!bar) return;
  var off = false;
  try { off = localStorage.getItem('df-kofi') === 'off'; } catch (e) {}

  var x = document.getElementById('kofiX');
  if (x) x.addEventListener('click', function (e) {
    e.preventDefault();
    bar.hidden = true;
    document.documentElement.classList.remove('kofi-on');
    try { localStorage.setItem('df-kofi', 'off'); } catch (e2) {}
  });

  if (!off) {
    var shown = false;
    var show = function () {
      if (shown) return;
      shown = true;
      clearTimeout(wait);
      // scroll is watched in the capture phase because the rail and the stage are their
      // own scroll containers on the tools — their scroll events do not reach window
      document.removeEventListener('scroll', onScroll, true);
      bar.hidden = false;
      /* The clearance padding goes on while the panel is up and comes off with it, so
         a visitor who dismissed it is not left with a strip of empty page instead. */
      document.documentElement.classList.add('kofi-on');
    };
    var onScroll = function () { show(); };
    var wait = setTimeout(show, 45000);
    document.addEventListener('scroll', onScroll, true);
  }
})();

/* The service worker (sw.js, built from src/sw.js), which caches the site so the tools
   open with no connection and can be installed as an app.

   Its own block rather than part of the one above, which returns early on a page with no
   tip jar. Only over http(s): a page opened from a file has no origin to register a
   worker on, and asking anyway only puts an error in the console of a page that already
   works offline. The worker's address is taken from the manifest link, which sits beside
   it at the root and which tools/generated.js writes with the right number of ../ for
   each page, so this needs no idea of where the page is.

   After load, because the worker's first job is to download every page and script the
   site has, and that should not compete with the page the visitor is waiting for. And
   wrapped so that any failure — a browser with workers switched off, a host that will
   not serve sw.js, private browsing that refuses storage — changes nothing at all: the
   page is the same page with or without it. */
(function () {
  if (!/^https?:$/.test(location.protocol) || !('serviceWorker' in navigator)) return;
  var link = document.querySelector('link[rel="manifest"]');
  if (!link) return;
  var register = function () {
    try {
      navigator.serviceWorker.register(new URL('sw.js', link.href).href)
        .catch(function () { /* working offline is a bonus, never a requirement */ });
    } catch (e) { /* the same */ }
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
})();
