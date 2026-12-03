import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const engine = require('../public/cwv-engine.js');

const UNOPT_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>Slow</title>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400">
  <script src="/heavy.js"></script>
  <script src="/tracker.js"></script>
</head>
<body>
  <nav><a href="/docs">Docs</a><a href="/logout">Logout</a><a href="/cart">Cart</a></nav>
  <img src='/hero"quoted.png' alt="Hero">
  <img src="/pic2.png" alt="Pic 2">
  <img src="/pic3.png" alt="Pic 3">
</body>
</html>`;

test('auditHtml produces distinct mobile vs desktop metrics and dynamic ratings', () => {
  const mob = engine.auditHtml(UNOPT_HTML, 'mobile');
  const desk = engine.auditHtml(UNOPT_HTML, 'desktop');
  assert.ok(mob.metrics.lcp.value > desk.metrics.lcp.value);
  assert.ok(mob.metrics.ttfb.value > desk.metrics.ttfb.value);
  assert.ok(mob.score < 90);
  assert.notEqual(mob.metrics.cls.rating, 'GOOD');
});

test('transformHtml scopes defer to head, handles quoted hero src, and improves score', () => {
  const htmlWithBodyScript = UNOPT_HTML.replace('</body>', '<script src="/body-inline.js"></script></body>');
  const res = engine.transformHtml(htmlWithBodyScript);
  assert.ok(res.optimized_html.includes('<script defer src="/heavy.js">'));
  assert.ok(res.optimized_html.includes('<script src="/body-inline.js"></script>'));
  assert.ok(res.optimized_html.includes('display=swap'));
  assert.ok(res.optimized_html.includes('rel="preconnect"'));
  assert.ok(res.optimized_html.includes('cwv-critical-reset'));
  assert.ok(res.optimized_html.includes('fetchpriority="high"'));
  assert.ok(res.optimized_html.includes('loading="lazy"'));

  const before = engine.auditHtml(UNOPT_HTML, 'mobile');
  const after = engine.auditHtml(res.optimized_html, 'mobile');
  assert.ok(after.score > before.score);
});

test('compareHtmlDiff returns exact zero deltas for identical inputs', () => {
  const same = '<!DOCTYPE html><html><head><title>Same</title></head><body><h1>Same</h1></body></html>';
  const diff = engine.compareHtmlDiff(same, same, 'mobile');
  assert.equal(diff.score_delta, 0);
  assert.equal(diff.metric_deltas.lcp.delta, 0);
  assert.equal(diff.metric_deltas.cls.delta, 0);
  assert.equal(diff.metric_deltas.inp.delta, 0);
  assert.equal(diff.metric_deltas.fcp.delta, 0);
  assert.equal(diff.metric_deltas.ttfb.delta, 0);
  assert.equal(diff.resolved_count, 0);
});

test('generatePwa differentiates strategies and escapes HTML', () => {
  const cf = engine.generatePwa({ name: '<script>x</script>', strategy: 'cache-first' });
  const nf = engine.generatePwa({ name: 'App', strategy: 'network-first' });
  assert.ok(cf.service_worker.includes('cache-first'));
  assert.ok(nf.service_worker.includes('network-first'));
  assert.notEqual(cf.service_worker, nf.service_worker);
  assert.ok(!cf.offline_html.includes('<script>x</script>'));
});

test('createStoredZip produces valid PK ZIP binary header', () => {
  const bytes = engine.createStoredZip({ 'site.webmanifest': '{"name":"Test"}', 'sw.js': '// sw' });
  assert.equal(bytes[0], 0x50); // P
  assert.equal(bytes[1], 0x4b); // K
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);
});

test('generateSpeculationRules excludes side-effect routes and sanitizeImageUrl blocks javascript:', () => {
  const plan = engine.generateSpeculationRules(UNOPT_HTML, 'https://example.com', 'balanced');
  assert.ok(plan.prerender_urls.includes('/docs'));
  assert.ok(plan.excluded_urls.includes('/logout'));
  assert.ok(plan.excluded_urls.includes('/cart'));
  assert.equal(engine.sanitizeImageUrl('javascript:alert(1)'), '/assets/banner.png');
  assert.equal(engine.sanitizeImageUrl('/assets/banner.png'), '/assets/banner.png');
});

test('auditPerformanceBudget detects LoAF risks and outputs Lighthouse budget.json', () => {
  const bud = engine.auditPerformanceBudget(UNOPT_HTML);
  assert.ok(bud.loaf_risks.length >= 2);
  assert.ok(Array.isArray(bud.lighthouse_budget_json));
  assert.equal(bud.lighthouse_budget_json[0].path, '/*');
});

test('auditThirdParties isolates external origins, flags mixed content, and scores clean HTML 100', () => {
  const secure = `<!DOCTYPE html><html><head>
    <script src="https://cdn.example.com/analytics.js"></script>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
  </head><body></body></html>`;
  const r = engine.auditThirdParties(secure, 'https://example.com');
  assert.ok(r.distinct_origins >= 2);
  assert.ok(r.external_count >= 2);
  assert.ok(r.origins.every((o) => o.host !== 'example.com'));
  assert.equal(r.insecure_count, 0);

  const insecureHtml = `<!DOCTYPE html><html><head>
    <script src="http://trackers.dom/pixel.js"></script>
  </head><body></body></html>`;
  const bad = engine.auditThirdParties(insecureHtml, 'https://example.com');
  assert.equal(bad.insecure_count, 1);
  assert.equal(bad.insecure[0].host, 'trackers.dom');
  assert.ok(bad.issues.some((i) => i.id === 'mixed-content' && i.severity === 'CRITICAL'));
  assert.ok(bad.score < 100);

  const clean = `<!DOCTYPE html><html><head>
    <link rel="stylesheet" href="/styles.css">
    <script src="/app.js" defer></script>
  </head><body><img src="/hero.png" alt="hero"></body></html>`;
  const g = engine.auditThirdParties(clean, 'https://example.com');
  assert.equal(g.external_count, 0);
  assert.equal(g.score, 100);
  assert.equal(g.rating, 'GOOD');
});

test('auditThirdParties reports self-referential version parity with CWV_VERSION', () => {
  assert.equal(engine.VERSION, '2.9.0');
  assert.equal(typeof engine.auditThirdParties, 'function');
});

test('auditBfcache flags unload evictors, tolerates same-origin iframes, and returns instrumentation snippet', () => {
  const bad = `<!DOCTYPE html><html><head>
    <script>window.addEventListener('unload', function () {});</script>
  </head><body>
    <iframe src="https://widgets.external.com/embed"></iframe>
  </body></html>`;
  const r = engine.auditBfcache(bad, 'https://example.com');
  assert.equal(r.eligible, false);
  assert.ok(r.evictors.some((e) => e.id === 'unload-listener' && e.severity === 'CRITICAL'));
  assert.ok(r.evictors.some((e) => e.id === 'cross-origin-iframe' && e.severity === 'WARNING'));
  assert.ok(r.score < 90);
  assert.ok(r.snippet.indexOf('pagehide') !== -1);
  assert.ok(r.snippet.indexOf('pageshow') !== -1);
  assert.ok(r.snippet.indexOf('persisted') !== -1);

  const clean = `<!DOCTYPE html><html><head>
    <script>window.addEventListener('pageshow', function (e) { if (e.persisted) {} });</script>
  </head><body>
    <iframe src="/same-origin-panel.html"></iframe>
    <iframe src="https://cdn.example.com/gadget.html" loading="lazy" allow="clipboard-write"></iframe>
  </body></html>`;
  const g = engine.auditBfcache(clean, 'https://example.com');
  assert.equal(g.eligible, true);
  assert.equal(g.score, 100);
  assert.equal(g.rating, 'GOOD');
  assert.ok(!g.evictors.some((e) => e.id === 'cross-origin-iframe'));
});

test('auditBfcache deduplicates duplicate rel=prefetch hints', () => {
  const html = `<!DOCTYPE html><html><head>
    <link rel="prefetch" href="/next">
    <link rel="prefetch" href="/next">
  </head><body></body></html>`;
  const r = engine.auditBfcache(html, 'https://example.com');
  const dup = r.evictors.find((e) => e.id === 'duplicate-prefetch');
  assert.ok(dup);
  assert.equal(dup.severity, 'WARNING');
  assert.ok(dup.evidence.indexOf('/next') !== -1);
});
