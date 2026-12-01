import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../public/cwv-engine.js');

const SAMPLE = '<!DOCTYPE html><html><head><title>t</title><link rel="stylesheet" href="a.css"></head><body><img src="hero.jpg"><script src="app.js"></script><p>hi</p></body></html>';

test('generateAuditReport emits a complete Markdown report from a real audit', () => {
  const audit = E.auditHtml(SAMPLE, 'mobile');
  const out = E.generateAuditReport(audit, { source: 'unit test' });
  assert.equal(out.isValid, true);
  assert.equal(out.score, audit.score);
  const md = out.markdown;
  assert.ok(md.startsWith('# CWV Speed Audit Report\n'));
  assert.ok(md.includes(`**Score: ${audit.score}/100`));
  for (const k of ['LCP', 'CLS', 'INP', 'FCP', 'TTFB']) assert.ok(md.includes(`| ${k} |`), `missing ${k} row`);
  assert.ok(md.includes('## Diagnostics ('));
  assert.ok(md.includes('zero egress.'));
  assert.ok(md.endsWith('\n'));
  assert.ok(md.split('\n').every((l) => !/[\r]/.test(l)));
});

test('generateAuditReport neutralizes table-breaking input and clamps length', () => {
  const audit = E.auditHtml(SAMPLE, 'desktop');
  audit.diagnostics = [{ severity: 'CRITICAL', title: 'Bad | pipe\nnewline', description: 'a|b\nc', impact: 'x|y', recommendation: 'z\nw' }];
  const out = E.generateAuditReport(audit, { url: 'https://example.com/a|b' });
  assert.equal(out.isValid, true);
  const rows = out.markdown.split('\n').filter((l) => l.startsWith('|'));
  assert.ok(rows.length >= 7);
  for (const r of rows) assert.ok(!r.includes('| ') || r.split('|').length === 6, `broken row: ${r}`);
  assert.ok(!out.markdown.includes('a|b'));
});

test('generateAuditReport rejects invalid input without throwing', () => {
  for (const bad of [null, undefined, 42, 'x', {}, { score: 'high' }, { score: 80 }]) {
    const out = E.generateAuditReport(bad);
    assert.equal(out.isValid, false);
    assert.ok(typeof out.error === 'string' && out.error.length > 0);
  }
});
