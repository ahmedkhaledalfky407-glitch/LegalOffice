// Generates dist/app.html and dist/pages.html — the real application
// shells for the committed production bundle in dist/assets. The
// committed dist/index.html is a redirect page (kept untouched); these
// shells are the entries that actually load the app.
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
${extraCss}</head>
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
// API so the address bar always stays inside this Pages site, and — via
// the body script — restore the prefixed URL once the app has rendered.
// Without the re-prefixing, the address bar escaped to the domain root
// and any refresh hit GitHub's "Site not found" 404. The script activates
// only when the page is actually served under the /LegalOffice/ prefix,
// so the same file is harmless anywhere else.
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
        //     bundle tag).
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

writeFileSync(
  join(root, 'dist', 'pages.html'),
  shell(pagesScript, '  <link rel="stylesheet" href="./assets/fonts-fix.css" />\n', pagesRestoreScript),
  'utf8',
);
console.log('dist/pages.html written');
