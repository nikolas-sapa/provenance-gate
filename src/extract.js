'use strict';

// Intent extraction — the ONE place a model participates in Provenance.
// A freeform declaration ("what this change is supposed to do") becomes a
// structured intent spec. Calls are routed through Nexus Auto (model: "auto"),
// and the routed model, latency and cost are recorded in the extraction
// provenance so every downstream verdict can trace how its intent was derived.
//
// The verdict path never calls a model: extraction proposes structure,
// the deterministic engine disposes verdicts.

const { execSync } = require('node:child_process');

const ENDPOINT = 'https://api.fireworks.ai/inference/v1/chat/completions';

function resolveApiKey() {
  if (process.env.FIREWORKS_API_KEY) return process.env.FIREWORKS_API_KEY;
  try {
    return execSync('security find-generic-password -s "FireworksAI" -a "fireworks-api-key" -w 2>/dev/null', {
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = `You extract structured intent specs from change descriptions.
Output ONLY valid JSON matching this exact shape, no prose, no markdown fences:
{
  "change": string,           // one-sentence summary of the intended change
  "scope": {
    "files": string[],        // glob patterns of files the change is allowed to touch
    "maxFiles": number        // upper bound on file count
  },
  "behaviors": [
    { "claim": string,        // one observable behavior the change must implement
      "evidence": string[] }  // glob patterns where proof (tests) should live
  ],
  "testsRequired": string[]   // exact test file paths that must be part of the change
}
Rules:
- scope.files must be conservative: exactly the areas the description mentions.
- every behavior claim must be testable and specific; vague claims are forbidden.
- phrase claims with the concrete tokens a test would assert: numbers, status codes, method names — e.g. 'the 101st request within 60 seconds receives 429', not 'excess traffic is throttled'.
- testsRequired entries must be plausible paths under test/ or tests/ or __tests__/.
- if the description does not mention tests, still require at least one.
- maxFiles defaults to the number of areas mentioned plus one.`;

async function extractIntent(description, options = {}) {
  const key = resolveApiKey();
  if (!key) throw new Error('no Fireworks API key — sign in with `nexus login` or set FIREWORKS_API_KEY');

  const started = Date.now();
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: options.model || 'auto',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: description },
      ],
      max_tokens: 1200,
      temperature: 0,
    }),
  });
  const latencyMs = Date.now() - started;
  if (!res.ok) throw new Error(`extraction failed: HTTP ${res.status} — ${(await res.text()).slice(0, 200)}`);
  const body = await res.json();
  const content = body.choices && body.choices[0] && body.choices[0].message && body.choices[0].message.content;
  if (!content) throw new Error('extraction returned empty content');

  let spec;
  try {
    spec = JSON.parse(content.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim());
  } catch (e) {
    throw new Error(`extraction returned non-JSON: ${content.slice(0, 200)}`);
  }

  const problems = validateSpec(spec);
  return {
    spec,
    problems,
    extraction: {
      requestedModel: options.model || 'auto',
      routedModel: body.model || 'unknown',
      latencyMs,
      cost: body.usage && typeof body.usage.cost === 'number' ? body.usage.cost : null,
      tokens: body.usage ? { input: body.usage.prompt_tokens, output: body.usage.completion_tokens } : null,
    },
  };
}

// Deterministic validation of whatever the model produced. The model proposes;
// this decides whether the structure is even well-formed.
function validateSpec(spec) {
  const problems = [];
  if (!spec || typeof spec !== 'object') return ['spec is not an object'];
  if (typeof spec.change !== 'string' || !spec.change) problems.push('missing change summary');
  if (!spec.scope || !Array.isArray(spec.scope.files) || !spec.scope.files.length) {
    problems.push('scope.files missing or empty');
  }
  if (!Array.isArray(spec.behaviors) || !spec.behaviors.length) {
    problems.push('no behaviors declared — a change with no observable behavior cannot be verified');
  } else {
    for (const [i, b] of spec.behaviors.entries()) {
      if (!b.claim) problems.push(`behavior ${i} missing claim`);
      if (!Array.isArray(b.evidence) || !b.evidence.length) problems.push(`behavior ${i} declares no evidence location`);
    }
  }
  if (!Array.isArray(spec.testsRequired) || !spec.testsRequired.length) {
    problems.push('no required tests — refusing to produce an unverifiable intent');
  }
  return problems;
}

module.exports = { extractIntent, validateSpec, resolveApiKey };
