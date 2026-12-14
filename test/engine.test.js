'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { evaluate, parseDiffFiles, globToRegExp } = require('../src/engine');

function loadFixture(name) {
  const dir = path.join(__dirname, 'fixtures', name);
  const intent = JSON.parse(fs.readFileSync(path.join(dir, 'intent.json'), 'utf8'));
  const diffText = fs.readFileSync(path.join(dir, 'change.diff'), 'utf8');
  // simulate file contents extracted from the diff: tests live in the diff itself
  const fileContents = {};
  const files = parseDiffFiles(diffText);
  // extract added lines per file as a crude content model (enough for evidence search)
  let current = null;
  for (const line of diffText.split('\n')) {
    const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (m) {
      current = m[2];
      fileContents[current] = '';
      continue;
    }
    if (current && line.startsWith('+') && !line.startsWith('+++')) {
      fileContents[current] += line.slice(1) + '\n';
    }
  }
  return { intent, change: { diffText, fileContents } };
}

test('glob matching basics', () => {
  assert.ok(globToRegExp('src/api/**').test('src/api/ratelimit.js'));
  assert.ok(globToRegExp('test/api/**').test('test/api/ratelimit.test.js'));
  assert.ok(!globToRegExp('src/api/**').test('src/billing/stripe.js'));
  assert.ok(globToRegExp('*.md').test('README.md'));
});

test('passing change: all dimensions CONFIRMED', () => {
  const { intent, change } = loadFixture('pass');
  const v = evaluate(intent, change);
  assert.equal(v.scope.verdict, 'CONFIRMED', JSON.stringify(v.scope.findings));
  assert.equal(v.tests.verdict, 'CONFIRMED');
  assert.equal(v.behaviors.verdict, 'CONFIRMED', JSON.stringify(v.behaviors.results));
  assert.equal(v.overall, 'CONFIRMED');
});

test('drifting change: out-of-scope files and missing tests detected', () => {
  const { intent, change } = loadFixture('drift');
  const v = evaluate(intent, change);
  assert.equal(v.scope.verdict, 'DRIFTED');
  assert.ok(v.scope.outOfScope.includes('src/billing/stripe.js'));
  assert.ok(v.scope.outOfScope.includes('scripts/deploy.sh'));
  assert.ok(v.scope.outOfScope.includes('README.md'));
  // too many files: 5 changed, max 4
  assert.ok(v.scope.findings.some((f) => f.kind === 'too-many-files'));
  assert.equal(v.tests.verdict, 'DRIFTED');
  assert.ok(v.tests.findings.some((f) => f.kind === 'required-test-missing'));
  assert.equal(v.overall, 'DRIFTED');
});

test('drifting change: behavior unverifiable because test file absent', () => {
  const { intent, change } = loadFixture('drift');
  const v = evaluate(intent, change);
  // the behavior evidence glob is test/api/** — nothing there in drift case
  assert.equal(v.behaviors.verdict, 'UNVERIFIED');
  assert.equal(v.behaviors.results[0].verdict, 'UNVERIFIED');
});

test('empty diff yields scope pass trivially but no behavior evidence', () => {
  const intent = {
    change: 'x',
    scope: { files: ['src/**'] },
    behaviors: [{ claim: 'rate limiting rejects excess traffic', evidence: ['test/**'] }],
    testsRequired: [],
  };
  const v = evaluate(intent, { diffText: '', fileContents: {} });
  assert.equal(v.scope.verdict, 'CONFIRMED');
  assert.equal(v.behaviors.verdict, 'UNVERIFIED');
  assert.equal(v.overall, 'UNVERIFIED');
});
