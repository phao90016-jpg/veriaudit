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
const reportJson = JSON.stringify({ schema: "veriaudit.report.v1", request: taskId, source: "api-selftest", limitations: "自动化测试报告" });

const health = await request("/api/health");
assert.equal(health.payload.ok, true);
assert.equal(health.payload.chainId, 31337);
assert.equal(health.payload.codeMatches, true);
assert.equal(health.payload.roles.provider.label, "模型发布者 / 服务商");

const denied = await request("/api/models/register", { method: "POST", body: { name: "qwen3-0.6b", version }, role: "observer", allowError: true });
assert.equal(denied.status, 403, "observer must not be able to register a model");

const task = await request("/api/tasks", { method: "POST", body: { id: taskId, title: "自动化端到端测试", modelName: "qwen3-0.6b", version, source: "selftest" } });
assert.equal(task.status, 201);

await request("/api/models/register", { method: "POST", body: { name: "qwen3-0.6b", version }, role: "provider" });
const requestResult = await request("/api/requests", {
  method: "POST",
  role: "provider",
  body: {
    name: taskId,
    modelName: "qwen3-0.6b",
    version,
    input: { system: "你是测试助手", user: "请说明本次测试", tools: [] },
    output: "测试输出",
    config: { temperature: 0.2, top_p: 0.9, max_tokens: 32, seed: 1 },
  },
});
assert.match(requestResult.payload.requestHash, /^0x[0-9a-f]{64}$/);

const wrongEvidence = await request("/api/evidence", { method: "POST", role: "provider", body: { name: taskId, modelName: "qwen3-0.6b", version, kind: 3, report: reportJson }, allowError: true });
assert.equal(wrongEvidence.status, 403, "provider must not be able to sign evidence");

const invalid = await request("/api/evidence", { method: "POST", role: "verifier", body: { name: taskId, modelName: "qwen3-0.6b", version, kind: 3, report: reportJson, invalid: true } });
assert.equal(invalid.payload.rejected, true, "invalid evidence must be rejected by the contract");
assert.match(String(invalid.payload.raw), /root mismatch/i);

const evidence = await request("/api/evidence", { method: "POST", role: "verifier", body: { name: taskId, modelName: "qwen3-0.6b", version, kind: 3, report: reportJson } });
assert.match(evidence.payload.digest, /^0x[0-9a-f]{64}$/);

const reportFile = await request(`/api/reports/${evidence.payload.digest}`);
assert.equal(reportFile.payload.source, "api-selftest");

const verification = await request(`/api/tasks/${taskId}/verification?modelName=qwen3-0.6b&version=${version}`);
assert.equal(verification.payload.verification.checks.length, 10);
assert.equal(verification.payload.verification.checks.filter((item) => item.status === "pass").length, 10);

await request("/api/actions/verify", { method: "POST", role: "verifier", body: { name: taskId, modelName: "qwen3-0.6b", version } });
const wrongChallenge = await request("/api/actions/challenge", { method: "POST", role: "provider", body: { name: taskId, claim: "越权挑战" }, allowError: true });
assert.equal(wrongChallenge.status, 403, "provider must not be able to challenge");
await request("/api/actions/challenge", { method: "POST", role: "challenger", body: { name: taskId, claim: "测试：报告与请求承诺存在差异" } });
await request("/api/actions/advance", { method: "POST", role: "judge", body: { name: taskId } });
await request("/api/actions/resolve", { method: "POST", role: "judge", body: { name: taskId, fault: true, reason: "测试裁决：服务商有责" } });

const beforeWithdraw = await request(`/api/tasks/${taskId}/state?modelName=qwen3-0.6b&version=${version}`);
assert.equal(beforeWithdraw.payload.state.status, 4);
assert.equal(beforeWithdraw.payload.state.pending.challenger, "15000000000000000");

await request("/api/actions/withdraw", { method: "POST", role: "challenger", body: { name: taskId } });
const afterWithdraw = await request(`/api/tasks/${taskId}/state?modelName=qwen3-0.6b&version=${version}`);
assert.equal(afterWithdraw.payload.state.pending.challenger, "0");

const reportResponse = await request(`/api/tasks/${taskId}/report?modelName=qwen3-0.6b&version=${version}`);
assert.equal(reportResponse.payload.verification.checks.length, 10);
assert.equal(reportResponse.payload.state.timeline.some((event) => event.event === "DisputeResolved"), true);

const experiments = await request("/api/experiments");
assert.equal(experiments.payload.e1.length, 4);
assert.equal(experiments.payload.e2.length, 2);
assert.equal(experiments.payload.e3.length, 12);
assert.equal(experiments.payload.e4.length, 14);

const rehash = await request("/api/models/rehash", { method: "POST", body: {} });
assert.match(rehash.payload.root, /^0x[0-9a-f]{64}$/);

const redteam = await request("/api/redteam");
assert.equal(redteam.payload.stub.summary.passed, 9);
assert.equal(redteam.payload.real.summary.passed, 9);
assert.equal(redteam.payload.baseline.summary.vulnerable, 7);
assert.equal(redteam.payload.before.summary.passed, 0);
assert.equal(redteam.payload.testPlanUrl, "/docs/TEST_PLAN_v2.md");

console.log(JSON.stringify({
  result: "API_SMOKE_OK",
  taskId,
  modelVersion: version,
  checks: "10/10",
  evidenceDigest: evidence.payload.digest,
  payout: "0.015 ETH",
  withdraw: "pull-payment",
  experiments: { e1: 4, e2: 2, e3: 12, e4: 14 },
}, null, 2));
