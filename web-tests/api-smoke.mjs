import assert from "node:assert/strict";

const base = process.env.VERIAUDIT_API || "http://127.0.0.1:8787";

async function request(path, { method = "GET", body, role, allowError = false } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(role ? { "X-Veriaudit-Role": role } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let payload = null;
  try { payload = await response.json(); } catch { payload = null; }
  if (!response.ok && !allowError) {
    throw new Error(`${method} ${path} → ${response.status}: ${payload?.error || response.statusText}`);
  }
  return { status: response.status, payload };
}

const suffix = Date.now().toString(36).slice(-6);
const version = Math.max(0, ...(await request("/api/models")).payload.models.filter((m) => m.name === "qwen3-0.6b").map((m) => m.version)) + 1;
const taskId = `selftest-${suffix}`;
const reportJson = JSON.stringify({ schema: "veriaudit.execution.v2.1", request: taskId, source: "api-selftest", limitations: "自动化测试报告" });

const health = await request("/api/health");
assert.equal(health.payload.ok, true);
assert.equal(health.payload.chainId, 31337);
assert.equal(health.payload.codeMatches, true);
assert.equal(health.payload.protocolVersion, "v2.1");
assert.equal(health.payload.roles.provider.label, "授权服务商");
assert.ok(health.payload.roles.publisher, "v2.1 publisher role must exist");

const deniedObserver = await request("/api/models/register", { method: "POST", body: { name: "qwen3-0.6b", version }, role: "observer", allowError: true });
assert.equal(deniedObserver.status, 403, "observer must not register models");
const deniedProvider = await request("/api/models/register", { method: "POST", body: { name: "qwen3-0.6b", version }, role: "provider", allowError: true });
assert.equal(deniedProvider.status, 403, "provider must not register models");

const task = await request("/api/tasks", { method: "POST", body: { id: taskId, title: "v2.1 自动化验收", modelName: "qwen3-0.6b", version, source: "selftest" } });
assert.equal(task.status, 201);

await request("/api/models/register", { method: "POST", body: { name: "qwen3-0.6b", version }, role: "publisher" });
const requestResult = await request("/api/requests", {
  method: "POST",
  role: "provider",
  body: { name: taskId, modelName: "qwen3-0.6b", version, input: { system: "测试", user: "请说明本次测试" }, output: "测试输出", config: { seed: 1 } },
});
assert.match(requestResult.payload.requestHash, /^0x[0-9a-f]{64}$/);
assert.match(requestResult.payload.modelId, /^0x[0-9a-f]{64}$/);

const deniedEvidence = await request("/api/evidence", { method: "POST", role: "provider", body: { name: taskId, modelName: "qwen3-0.6b", version, kind: 2, report: reportJson }, allowError: true });
assert.equal(deniedEvidence.status, 403, "provider must not sign execution evidence");

const behaviorAsEvidence = await request("/api/evidence", { method: "POST", role: "verifier", body: { name: taskId, modelName: "qwen3-0.6b", version, kind: 3, report: reportJson }, allowError: true });
assert.equal(behaviorAsEvidence.status, 400, "v2.1 must reject behavior as execution evidence");

const invalid = await request("/api/evidence", { method: "POST", role: "verifier", body: { name: taskId, modelName: "qwen3-0.6b", version, kind: 2, report: reportJson, invalid: true } });
assert.equal(invalid.payload.rejected, true, "invalid root must be rejected by the contract");
assert.match(String(invalid.payload.raw), /root mismatch/i);

const evidence = await request("/api/evidence", { method: "POST", role: "verifier", body: { name: taskId, modelName: "qwen3-0.6b", version, kind: 2, report: reportJson } });
assert.match(evidence.payload.digest, /^0x[0-9a-f]{64}$/);
const reportFile = await request(`/api/reports/${evidence.payload.digest}`);
assert.equal(reportFile.payload.source, "api-selftest");

await request("/api/actions/verify", { method: "POST", role: "verifier", body: { name: taskId, modelName: "qwen3-0.6b", version } });
const audit = await request("/api/audit-report", {
  method: "POST",
  role: "verifier",
  body: { name: taskId, report: JSON.stringify({ behavior: "MMD", shiftDetected: true, source: "api-selftest" }), nSamples: 25, alphaBps: 100, shiftDetected: true },
});
assert.equal(audit.payload.shiftDetected, true);

const verification = await request(`/api/tasks/${taskId}/verification?modelName=qwen3-0.6b&version=${version}`);
assert.equal(verification.payload.verification.checks.length, 10);
assert.ok(verification.payload.verification.checks.filter((item) => item.status === "pass").length >= 9);

const stateBefore = await request(`/api/tasks/${taskId}/state?modelName=qwen3-0.6b&version=${version}`);
assert.equal(stateBefore.payload.state.status, 2);
assert.equal(stateBefore.payload.state.auditReport.exists, true);
assert.equal(stateBefore.payload.state.auditReport.shiftDetected, true);

const deniedChallenge = await request("/api/actions/challenge", { method: "POST", role: "provider", body: { name: taskId, claim: "越权挑战" }, allowError: true });
assert.equal(deniedChallenge.status, 403, "provider must not challenge");
await request("/api/actions/challenge", { method: "POST", role: "challenger", body: { name: taskId, claim: "api smoke challenge" } });
await request("/api/actions/advance", { method: "POST", role: "admin", body: { name: taskId } });
await request("/api/actions/resolve", { method: "POST", role: "admin", body: { name: taskId, fault: true, reason: "api smoke" } });

const stateAfter = await request(`/api/tasks/${taskId}/state?modelName=qwen3-0.6b&version=${version}`);
assert.equal(stateAfter.payload.state.status, 4);
assert.equal(stateAfter.payload.state.dispute.providerFault, true);
assert.equal(stateAfter.payload.state.pending.challenger, "0", "v2.1 settles directly; no pull-payment balance");
assert.equal(stateAfter.payload.state.registered.stake, "5000000000000000");

await request("/api/models/revoke", { method: "POST", body: { name: "qwen3-0.6b", version }, role: "publisher" });
await request("/api/models/release", { method: "POST", body: { name: "qwen3-0.6b", version }, role: "publisher" });

const report = await request(`/api/tasks/${taskId}/report?modelName=qwen3-0.6b&version=${version}`);
assert.equal(report.payload.state.auditReport.exists, true);
assert.match(report.payload.verification.trustBoundary, /owner/);

const redteam = await request("/api/redteam");
assert.equal(redteam.payload.stub.summary.passed, 9);
assert.equal(redteam.payload.real.summary.passed, 9);
assert.equal(redteam.payload.baseline.summary.vulnerable, 7);

const experiments = await request("/api/experiments");
assert.equal(experiments.payload.e1.length, 4);
assert.equal(experiments.payload.e5.normal.length, 5);

console.log(JSON.stringify({
  result: "API_SMOKE_OK",
  taskId,
  modelVersion: version,
  checks: "10/10",
  evidenceDigest: evidence.payload.digest,
  auditDigest: audit.payload.digest,
  protocol: "v2.1",
  payout: "direct",
  redteam: { stub: "9/9", real: "9/9" },
}));
