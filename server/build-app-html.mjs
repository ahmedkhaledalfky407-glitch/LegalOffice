// Generates the application shells for the committed production
// bundle in dist/assets: dist/app.html (the plain shell) and the
// GitHub Pages shells dist/pages.html, dist/index.html and
// dist/404.html, which add the /LegalOffice/ subpath bridge (see the
// Pages variant below). dist/index.html is the Pages site entry and
// dist/404.html the fallback Pages serves for unknown paths; the
// three Pages shells are generated from one variant so they cannot
// drift apart.
//
// The bundle's stylesheet uses page-relative font URLs ("./assets/...")
// that resolve to "<assets>/assets/<font>" when the stylesheet itself is
// loaded from dist/assets/. The servers in this repo map that duplicate
// segment back to the real font files (see server/app-server.mjs,
// electron/main.cjs, and the Pages workflow in .github/workflows/deploy.yml),
// so the shells simply link the bundle's own JS and CSS, unchanged.
import { readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = join(root, 'dist', 'assets');
const files = readdirSync(assetsDir);

const jsFile = files.filter((f) => /^index-.*\.js$/.test(f)).sort().pop();
const cssFile = files.filter((f) => /^index-.*\.css$/.test(f)).sort().pop();
if (!jsFile || !cssFile) {
  console.error('Could not find bundle JS/CSS in dist/assets');
  process.exit(1);
}

// The shells also emit a <link rel="modulepreload"> for the bundle
// script so the browser starts downloading it while parsing the head,
// instead of only discovering it at the <script> tag at the end of the
// body. Pure fetch scheduling: no markup, style or behaviour change.
const shell = (extraHead, extraCss = '', extraBody = '') => `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>مكتب العدل — نظام إدارة المحاماة</title>
  <meta name="description" content="نظام متكامل لإدارة مكتب المحاماة: موكلون، قضايا، مواعيد، مستندات، ومالية." />
  <meta name="author" content="Ahmed Khaled Alfky" />
  <meta property="og:title" content="مكتب العدل — Legal Office System" />
  <meta property="og:description" content="نظام متكامل لإدارة مكتب المحاماة بواجهة عربية فاخرة." />
  <meta property="og:type" content="website" />
  <link rel="icon" href="./favicon.ico?v=2" type="image/x-icon" />
  <link rel="shortcut icon" href="./favicon.ico?v=2" type="image/x-icon" />
  <link rel="icon" type="image/png" sizes="32x32" href="./favicon.png?v=2" />
${extraHead}  <link rel="stylesheet" href="./assets/${cssFile}" />
${extraCss}  <link rel="modulepreload" href="./assets/${jsFile}" />
</head>
<body>
  <div id="root"></div>
  <noscript>يرجى تفعيل الجافاسكربت لتشغيل نظام إدارة مكتب المحاماة.</noscript>
  <script type="module" src="./assets/${jsFile}"></script>
${extraBody}</body>
</html>
`;

writeFileSync(join(root, 'dist', 'app.html'), shell(''), 'utf8');
console.log(`dist/app.html written (JS: ${jsFile}, CSS: ${cssFile})`);

// Pages variant: when the site is served under the /LegalOffice/ project
// subpath (GitHub Pages), the bundle's router (built for a site root,
// basename "/") and the browser URL must be bridged, before the bundle
// runs: pin a <base> to the subpath, hand the router the unprefixed
// initial route, re-prefix every URL the app writes through the history
// API so the address bar always stays inside this Pages site, restore
// the prefixed URL once the app has rendered (via the body script), and
// intercept clicks on anchors that would navigate the whole page to the
// domain root (the internal 404 page's "Return to Home") — full
// navigations never pass through the history API. Without the
// re-prefixing, the address bar escaped to the domain root and any
// refresh hit GitHub's "Site not found" 404. The script activates only
// when the page is actually served under the /LegalOffice/ prefix, so
// the same file is harmless anywhere else. The 404 variant additionally
// prepends a script that redirects any non-shell subpath back to the
// site root, because the bundle has no real URL routes and a deep link
// would otherwise boot it straight into its internal 404 page.
const pagesScript = `  <script>
    (function () {
      var PREFIX = '/LegalOffice';
      if (location.pathname === PREFIX || location.pathname.indexOf(PREFIX + '/') === 0) {
        var base = document.createElement('base');
        base.href = PREFIX + '/';
        document.head.appendChild(base);

        // The bundle's router is built for a site root (basename "/"),
        // while this site is served under the /LegalOffice/ subpath.
        // Bridge the two without touching the bundle:
        //  1. every URL the app writes through history.pushState /
        //     replaceState is re-prefixed, so the address bar always
        //     stays inside this Pages site (refreshes keep working);
        //  2. the initial route is handed to the router unprefixed
        //     (as before), and __loRestoreUrl() re-prefixes the visible
        //     URL once the app has rendered (see the script after the
        //     bundle tag);
        //  3. clicks on anchors that would navigate the whole page to
        //     the domain root (the internal 404 page's "Return to
        //     Home", href="/") are re-pointed at this site's root —
        //     full navigations never pass through the history API.
        var origPush = history.pushState.bind(history);
        var origReplace = history.replaceState.bind(history);
        function prefixed(url) {
          if (url == null) return url;
          try {
            var u = new URL(url, location.href);
            if (u.origin !== location.origin) return url;
            if (u.pathname === PREFIX || u.pathname.indexOf(PREFIX + '/') === 0) return url;
            if (u.pathname.charAt(0) !== '/') return url;
            return PREFIX + u.pathname + u.search + u.hash;
          } catch (e) { return url; }
        }
        history.pushState = function (state, title, url) { return origPush(state, title, prefixed(url)); };
        history.replaceState = function (state, title, url) { return origReplace(state, title, prefixed(url)); };

        // Full-page navigations never pass through the history API, so
        // the wrapper above cannot catch the internal 404 page's
        // "Return to Home" anchor (href="/"): clicking it left this
        // site for the domain root, where GitHub serves its own
        // "Site not found" 404. Intercept clicks on same-origin
        // anchors that point at the domain root and send them to this
        // site's root instead. The listener runs in the bubble phase
        // and honours defaultPrevented, so in-app router links (which
        // preventDefault and go through the wrapped history API) keep
        // working untouched, as do external links (OAuth/Supabase),
        // modified clicks and new-tab/download anchors.
        document.addEventListener('click', function (e) {
          if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
          if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
          var u;
          try { u = new URL(a.href); } catch (err) { return; }
          if (u.origin !== location.origin) return;
          if (u.pathname === '/' || u.pathname === '') {
            e.preventDefault();
            location.assign(PREFIX + '/' + u.search + u.hash);
          }
        });

        var rest = location.pathname.slice(PREFIX.length) || '/';
        if (rest === '/index.html' || rest === '/pages.html' || rest === '/app.html') rest = '/';
        origReplace(null, '', rest + location.search + location.hash);
        window.__loRestoreUrl = function () {
          if (location.pathname === PREFIX || location.pathname.indexOf(PREFIX + '/') === 0) return;
          origReplace(null, '', PREFIX + location.pathname + location.search + location.hash);
        };
      }
    })();
  </script>
`;

const pagesRestoreScript = `  <script>
    (function () {
      if (!window.__loRestoreUrl) return;
      var done = false;
      function go() { if (!done) { done = true; window.__loRestoreUrl(); } }
      var root = document.getElementById('root');
      if (root && window.MutationObserver) {
        var mo = new MutationObserver(function () {
          if (root.childNodes.length) { mo.disconnect(); go(); }
        });
        mo.observe(root, { childList: true });
      }
      setTimeout(go, 3500);
    })();
  </script>
`;

// The deep-link redirect prepended only in dist/404.html (see the
// Pages variant comment above): Pages serves that file for every
// unknown path under /LegalOffice/, so it bounces any non-shell
// subpath to the site root before the bundle can boot into its
// internal 404 page.
const notFoundScript = `  <script>
    // GitHub Pages serves this file (dist/404.html) for every path
    // under /LegalOffice/ that is not a real file. The bundle has no
    // real URL routes - its in-app navigation is state-based - so a
    // deep link such as /LegalOffice/login would otherwise boot the
    // app straight into its internal 404 page. Send every non-shell
    // subpath back to the site root so the app itself opens. Real
    // files are served by Pages directly and never reach this file,
    // and the shell paths are excluded so this file can also be
    // opened directly without looping.
    (function () {
      var PREFIX = '/LegalOffice';
      var p = location.pathname;
      if (p.indexOf(PREFIX + '/') === 0) {
        var rest = p.slice(PREFIX.length);
        var shells = ['/', '/index.html', '/pages.html', '/app.html', '/404.html'];
        if (shells.indexOf(rest) === -1) {
          location.replace(PREFIX + '/' + location.search + location.hash);
        }
      }
    })();
  </script>
`;

const pagesHtml = shell(pagesScript, '  <link rel="stylesheet" href="./assets/fonts-fix.css" />\n', pagesRestoreScript);
writeFileSync(join(root, 'dist', 'pages.html'), pagesHtml, 'utf8');
console.log('dist/pages.html written');
writeFileSync(join(root, 'dist', 'index.html'), pagesHtml, 'utf8');
console.log('dist/index.html written (same shell as pages.html)');
writeFileSync(
  join(root, 'dist', '404.html'),
  shell(notFoundScript + pagesScript, '  <link rel="stylesheet" href="./assets/fonts-fix.css" />\n', pagesRestoreScript),
  'utf8',
);
console.log('dist/404.html written (pages shell + deep-link redirect)');
