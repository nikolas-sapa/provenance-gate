# Provenance

**AI agents write the code. Provenance decides if it ships.**

Provenance is a release-gate enforcement engine for agent-written code. The agent
declares what a change is *supposed* to do — scope, files, behaviors — before it
writes a line. Provenance then cross-examines the actual diff against that
declaration and returns a verdict with exact evidence:

- **CONFIRMED** — the change matches its declared intent. Merge.
- **DRIFTED** — the change touched files outside its declared scope or dropped
  required tests. **Merge blocked.**
- **UNVERIFIED** — declared behaviors lack evidence. Merge held until proven.

## Why this exists

Agents now write production code at 1,200 tokens per second. The people most
affected by what those agents ship — patients using a health app, families
banking online, small businesses running on SaaS they did not build — have no
way to check any of it. Neither, increasingly, do the teams nominally in
charge. Speed without verification ships garbage, and the garbage lands on
people who never chose it.

Provenance is the control layer: enforcement, not advisory. Not a linter that
nags, not a summary that reassures — a gate that blocks, with evidence anyone
can audit line by line.

## How it works

```
agent declares intent (.provenance/intent.json)
        │
        ▼
agent writes code ──► diff produced
        │
        ▼
provenance check
        │
   deterministic verdict — no model in the verdict path
        │
        ▼
CONFIRMED / DRIFTED / UNVERIFIED + exact evidence lines
```

The verdict computation is **fully deterministic**. A model (routed through
[Fireworks Nexus](https://docs.fireworks.ai/nexus) in the full pipeline) may
*extract* the structured intent spec from a human or agent conversation —
but every verdict is computed from explicit evidence, so it can be audited,
replayed, and trusted. LLMs propose; determinism disposes.

## The intent spec

```json
{
  "change": "add rate limiting to the api",
  "scope": { "files": ["src/api/**", "test/api/**"], "maxFiles": 4 },
  "behaviors": [
    { "claim": "requests over 100 per minute are rejected with 429",
      "evidence": ["test/api/**"] }
  ],
  "testsRequired": ["test/api/ratelimit.test.js"]
}
```

## Usage

```bash
# in a repo with .provenance/intent.json and an uncommitted change
provenance check --git

# or against explicit artifacts
provenance check --intent intent.json --diff change.diff
provenance check --intent intent.json --diff change.diff --json
```

Exit code `0` on CONFIRMED, `1` otherwise — drop straight into CI:

```yaml
- run: provenance check --git
```

## What a blocked merge looks like

```
  PROVENANCE VERDICT: DRIFTED

  scope     DRIFTED  — 5 file(s) changed, 3 outside declared scope
    ✗ src/billing/stripe.js changed but matches none of the declared scope patterns
    ✗ scripts/deploy.sh changed but matches none of the declared scope patterns
    ✗ 5 files changed; declared maximum was 4
  tests     DRIFTED
    ✗ declared test test/api/ratelimit.test.js is not part of this change
  behaviors UNVERIFIED
    ? "requests over 100 per minute are rejected with 429" — UNVERIFIED

  MERGE BLOCKED — the change drifted from its declared intent.
```

The agent said it was adding rate limiting. It also quietly modified the
billing logic and the deploy script — and never wrote the promised test.
Provenance caught all three in seconds.

## Roadmap

- [x] Deterministic comparison engine (scope / tests / behavior evidence)
- [x] CLI with human and JSON output
- [ ] Nexus-routed intent extraction — conversation → structured spec
- [ ] GitHub Action
- [ ] Audit log: every verdict stored with its evidence — approvals with a lifetime
- [ ] Drift dashboard

## Development

```bash
npm test
```

## License

MIT
