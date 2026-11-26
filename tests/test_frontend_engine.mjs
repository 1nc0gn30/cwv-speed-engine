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
