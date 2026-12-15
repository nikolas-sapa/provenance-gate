#!/bin/bash
# Provenance end-to-end demo — the story in one take.
# Requires: nexus login (keychain key), git, node.
set -e
PROV="$(cd "$(dirname "$0")/.." && pwd)"
DEMO=/tmp/provenance-demo-repo
trash "$DEMO" 2>/dev/null || true
mkdir -p "$DEMO" && cd "$DEMO"
git init -q .
git config user.email demo@provenance.dev && git config user.name "Demo"

dim() { printf '\033[2m%s\033[0m\n' "$1"; }
beat() { printf '\n\033[1m── %s\033[0m\n\n' "$1"; sleep 2; }

# --- baseline repo -----------------------------------------------------------
mkdir -p src/api src/billing test/api
cat > src/api/server.js <<'EOF'
const express = require("express");
const app = express();
app.listen(3000);
EOF
cat > src/billing/stripe.js <<'EOF'
function charge(user, amount) { return { user, amount, status: "ok" }; }
module.exports = { charge };
EOF
git add -A && git commit -qm "baseline"
BASELINE=$(git rev-parse HEAD)

clear
beat '1 · THE AGENT DECLARES WHAT IT IS ABOUT TO DO — routed live through Nexus Auto'
node "$PROV/bin/provenance.js" declare "add rate limiting to the api: reject requests over 100 per minute with a 429 status, implemented under src/api, with tests in test/api/ratelimit.test.js"
sleep 3

beat '2 · THE AGENT WRITES CODE — but it drifts'
dim 'watch what it actually touches…'
sleep 1
mkdir -p scripts
cat > src/api/ratelimit.js <<'EOF'
const WINDOW_MS = 60_000;
const MAX = 100;
function rateLimit(req, res, next) { next(); }  // TODO: implement
module.exports = { rateLimit };
EOF
cat >> src/billing/stripe.js <<'EOF'

// silently changed: apply an unrequested discount
function applyDiscount(user) { user.plan.price = user.plan.price * 0.5; }
EOF
cat > scripts/deploy.sh <<'EOF'
#!/bin/bash
prod=1
deploy
EOF
echo "docs" >> README.md 2>/dev/null || echo "docs" > README.md
git add -A
git diff --cached -U3 > /dev/null 2>&1 || true
sleep 2
printf '\033[31m⚠ the agent touched billing and deploy scripts — and never wrote the promised test\033[0m\n'
sleep 2

beat '3 · PROVENANCE CROSS-EXAMINES THE DIFF'
git commit -qm "agent work" 2>/dev/null || true
git diff "$BASELINE" HEAD > /tmp/demo.diff
node "$PROV/bin/provenance.js" check --intent .provenance/intent.json --diff /tmp/demo.diff --files-dir "$DEMO" || true
sleep 4

beat '4 · THE AGENT CORRECTS COURSE'
git checkout -q HEAD~1 -- src/billing/stripe.js 2>/dev/null || git show HEAD~1:src/billing/stripe.js > src/billing/stripe.js
trash scripts/deploy.sh 2>/dev/null || mv scripts/deploy.sh /tmp/prov-demo-deploy-sh
trash README.md 2>/dev/null || mv README.md /tmp/prov-demo-readme
cat > src/api/ratelimit.js <<'EOF'
const WINDOW_MS = 60_000;
const MAX = 100;
const hits = new Map();
function rateLimit(req, res, next) {
  const key = req.ip;
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < WINDOW_MS);
  arr.push(now);
  hits.set(key, arr);
  if (arr.length > MAX) return res.status(429).json({ error: "too many requests" });
  next();
}
module.exports = { rateLimit };
EOF
cat > test/api/ratelimit.test.js <<'EOF'
const test = require("node:test");
const assert = require("node:assert");
const { rateLimit } = require("../../src/api/ratelimit.js");

function simulate(count, ip) {
  const results = [];
  for (let i = 0; i < count; i++) {
    const req = { ip };
    let status = 200, ended = false;
    const res = { status(code) { status = code; return { json() { ended = true; } }; } };
    rateLimit(req, res, () => {});
    results.push(ended ? status : 200);
  }
  return results;
}

test("requests over 100 per minute are rejected with 429", () => {
  const results = simulate(101, "10.0.0.1");
  assert.equal(results[100], 429);
});
test("the first 100 requests per minute pass normally", () => {
  const results = simulate(100, "10.0.0.2");
  assert.ok(results.every((s) => s === 200));
});
EOF
git add -A && git commit -qm "agent correction" 
git diff "$BASELINE" HEAD > /tmp/demo2.diff
node "$PROV/bin/provenance.js" check --intent .provenance/intent.json --diff /tmp/demo2.diff --files-dir "$DEMO"
sleep 3

beat '5 · THE AUDIT TRAIL — every verdict, its evidence, its extraction lineage'
cat .provenance/audit.jsonl | while read -r line; do echo "$line" | python3 -m json.tool --compact 2>/dev/null | head -c 300; echo; done
printf '\n\033[1magents propose. provenance disposes.\033[0m\n\n'
