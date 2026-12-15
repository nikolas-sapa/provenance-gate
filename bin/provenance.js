#!/usr/bin/env node
'use strict';

// provenance check — the release gate for agent-written code.
// Usage:
//   provenance check --intent intent.json --diff change.diff [--files-dir DIR] [--json]
//   provenance check --git            (reads intent from .provenance/intent.json,
//                                      diff from `git diff` of the working tree or CI base)

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const { evaluate, parseDiffFiles, runDeclaredTests } = require('../src/engine');

const C = {
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  amber: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
};

function argValue(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
}

function extractFileContents(diffText, filesDir) {
  // Build a content model per changed file: prefer reading the actual file from
  // disk (filesDir); fall back to added-lines-only extraction from the diff.
  const fileContents = {};
  const files = parseDiffFiles(diffText);
  for (const f of files) {
    const diskPath = filesDir ? path.join(filesDir, f.newPath) : null;
    if (diskPath && fs.existsSync(diskPath)) {
      try {
        fileContents[f.newPath] = fs.readFileSync(diskPath, 'utf8');
        continue;
      } catch {}
    }
    fileContents[f.newPath] = '';
  }
  if (!filesDir) {
    let current = null;
    for (const line of diffText.split('\n')) {
      const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
      if (m) {
        current = m[2];
        continue;
      }
      if (current && line.startsWith('+') && !line.startsWith('+++')) {
        fileContents[current] = (fileContents[current] || '') + line.slice(1) + '\n';
      }
    }
  }
  return fileContents;
}

function renderVerdict(v) {
  const stamp =
    v.overall === 'CONFIRMED' ? C.green('CONFIRMED') : v.overall === 'DRIFTED' ? C.red('DRIFTED') : C.amber('UNVERIFIED');
  const lines = [];
  lines.push('');
  lines.push(C.bold('  PROVENANCE VERDICT: ') + stamp);
  lines.push('');
  lines.push(`  scope     ${v.scope.verdict}  — ${v.scope.filesChanged} file(s) changed, ${v.scope.outOfScope.length} outside declared scope`);
  for (const f of v.scope.findings) lines.push(C.red(`    ✗ ${f.evidence}`));
  lines.push(`  tests     ${v.tests.verdict}`);
  for (const f of v.tests.findings) lines.push(C.red(`    ✗ ${f.evidence}`));
  lines.push(`  behaviors ${v.behaviors.verdict}`);
  for (const b of v.behaviors.results) {
    const mark = b.verdict === 'CONFIRMED' ? C.green('✓') : C.amber('?');
    lines.push(`    ${mark} "${b.claim}" — ${b.verdict}`);
    if (b.verdict === 'CONFIRMED') {
      for (const e of b.evidenceLines.slice(0, 3)) lines.push(C.dim(`      ${e.file}:${e.line}  ${e.text}`));
    } else {
      for (const mis of b.missing) lines.push(C.amber(`      ${mis}`));
    }
  }
  lines.push('');
  if (v.overall === 'DRIFTED') lines.push(C.red('  MERGE BLOCKED — the change drifted from its declared intent.'));
  else if (v.overall === 'UNVERIFIED') lines.push(C.amber('  MERGE HELD — declared behavior lacks evidence. Add the missing tests or narrow the intent.'));
  else lines.push(C.green('  GATE PASSED — change matches declared intent.'));
  lines.push('');
  return lines.join('\n');
}

async function declareIntent(args) {
  const { extractIntent } = require('../src/extract');
  const positional = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      i++;
      continue;
    }
    positional.push(args[i]);
  }
  const description = positional.join(' ').trim();
  if (!description) {
    console.error('usage: provenance declare "<what this change is supposed to do>"');
    process.exit(2);
  }
  const out = argValue(args, '--out') || '.provenance/intent.json';
  console.error('extracting intent through Nexus Auto…');
  const result = await extractIntent(description);
  if (result.problems.length) {
    console.error('extraction produced an invalid spec:');
    for (const p of result.problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  result.spec.provenance = { extraction: result.extraction, declaredAt: new Date().toISOString() };
  const dir = path.dirname(out);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result.spec, null, 2) + '\n');
  console.error(
    `routed to ${result.extraction.routedModel} in ${result.extraction.latencyMs}ms` +
      (result.extraction.cost != null ? `, cost $${result.extraction.cost.toFixed(5)}` : '')
  );
  console.error(`intent written to ${out}`);
  console.log(JSON.stringify(result.spec, null, 2));
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (cmd === 'declare') {
    declareIntent(args).catch((e) => {
      console.error(String(e.message || e));
      process.exit(1);
    });
    return;
  }
  if (cmd !== 'check') {
    console.error('usage: provenance declare "<description of intended change>" [--out PATH]');
    console.error('       provenance check --intent intent.json --diff change.diff [--files-dir DIR] [--json]');
    console.error('       provenance check --git [--json]');
    process.exit(2);
  }

  let intentPath, diffText, filesDir;
  if (args.includes('--git')) {
    intentPath = '.provenance/intent.json';
    if (!fs.existsSync(intentPath)) {
      console.error('no .provenance/intent.json in this repo — the agent must declare intent first');
      process.exit(2);
    }
    try {
      diffText = execSync('git diff HEAD', { encoding: 'utf8' });
    } catch {
      diffText = execSync('git diff', { encoding: 'utf8' });
    }
    filesDir = process.cwd();
  } else {
    intentPath = argValue(args, '--intent');
    const diffPath = argValue(args, '--diff');
    filesDir = argValue(args, '--files-dir');
    if (!intentPath || !diffPath) {
      console.error('missing --intent or --diff');
      process.exit(2);
    }
    diffText = fs.readFileSync(diffPath, 'utf8');
  }

  const intent = JSON.parse(fs.readFileSync(intentPath, 'utf8'));
  const fileContents = extractFileContents(diffText, filesDir);
  // run declared tests when files are on disk — execution is the strongest evidence
  let testResults = {};
  if (filesDir) {
    const testFiles = (intent.testsRequired || []).filter((t) => fs.existsSync(path.join(filesDir, t)));
    if (testFiles.length) {
      if (!args.includes('--json')) console.error('executing declared tests…');
      testResults = runDeclaredTests(testFiles, filesDir);
    }
  }
  const change = { diffText, fileContents, testResults };
  const verdict = evaluate(intent, change);

  // Audit trail: every verdict is appended with its evidence and the intent's
  // own extraction provenance, so approvals have a lifetime and a lineage.
  try {
    const auditDir = path.join(process.cwd(), '.provenance');
    fs.mkdirSync(auditDir, { recursive: true });
    const record = {
      at: new Date().toISOString(),
      verdict: verdict.overall,
      intent: { change: intent.change, provenance: intent.provenance || null },
      filesChanged: verdict.scope.filesChanged,
      outOfScope: verdict.scope.outOfScope,
      findings: [...verdict.scope.findings, ...verdict.tests.findings],
    };
    fs.appendFileSync(path.join(auditDir, 'audit.jsonl'), JSON.stringify(record) + '\n');
  } catch {}

  if (args.includes('--json')) {
    console.log(JSON.stringify(verdict, null, 2));
  } else {
    console.log(renderVerdict(verdict));
  }
  process.exit(verdict.overall === 'CONFIRMED' ? 0 : 1);
}

main();
