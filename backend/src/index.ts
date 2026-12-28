import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { ChainError, ChainService, PermissionError } from "./chain";
import { FRONTEND_DIST, MODEL_DIR, MODEL_PYTHON, PORT, REPORTS_DIR, ROOT } from "./config";
import { createTask, getTask, listTasks } from "./db";

let chain: ChainService | null = null;
let chainError: Error | null = null;

function getChain(): ChainService {
  if (chain) return chain;
  try {
    chain = new ChainService();
    chainError = null;
    return chain;
  } catch (error) {
    chainError = error instanceof Error ? error : new Error(String(error));
    throw new ChainError("链上部署尚未准备完成，请先运行一键启动脚本。", "not_deployed", chainError.message, 503);
  }
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "3mb" }));

function actor(req: Request): string {
  const fromHeader = req.header("x-veriaudit-role");
  const fromBody = typeof req.body?.actor === "string" ? req.body.actor : "";
  const role = fromHeader || fromBody || "observer";
  if (!["admin", "publisher", "provider", "verifier", "challenger", "observer"].includes(role)) {
    throw new PermissionError("未知角色。");
  }
  return role;
}

function taskContext(req: Request) {
  const id = String(req.params.id || req.body?.name || "");
  const task = getTask(id);
  if (!task) throw new ChainError("当前审计任务不存在，请从“审计任务”页选择或新建。", "task_not_found", "", 404);
  const modelName = String(req.query.modelName || req.body?.modelName || task.model_name);
  const version = Number(req.query.version || req.body?.version || task.version);
  return { task, name: task.id, modelName, version };
}

function wrap(handler: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res)).catch(next);
  };
}

app.get("/api/health", wrap(async (_req, res) => {
  try {
    const health = await getChain().health();
    res.json({ ...health, service: "veriaudit-api", taskCount: listTasks().length });
  } catch (error) {
    res.status(503).json({
      ok: false,
      service: "veriaudit-api",
      error: error instanceof Error ? error.message : String(error),
      raw: chainError?.message,
    });
  }
}));

app.get("/api/tasks", wrap(async (_req, res) => {
  res.json({ tasks: listTasks() });
}));

app.post("/api/tasks", wrap(async (req, res) => {
  const body = req.body as { id?: string; title?: string; modelName?: string; version?: number; source?: string };
  const id = body.id?.trim() || `audit-${Date.now().toString(36)}`;
  const modelName = body.modelName?.trim() || "qwen3-0.6b";
  const task = createTask({
    id,
    title: body.title || id,
    modelName,
    version: Number(body.version || 1),
    source: body.source || "manual",
  });
  res.status(201).json({ task });
}));

app.post("/api/demo/run", wrap(async (req, res) => {
  const scenario = String((req.body as { scenario?: string })?.scenario || "normal");
  res.json(await getChain().runDemo(scenario));
}));

app.get("/api/tasks/:id/state", wrap(async (req, res) => {
  const context = taskContext(req);
  const state = await getChain().getState(context.name, context.modelName, context.version);
  res.json({ task: context.task, state });
}));

app.get("/api/tasks/:id/verification", wrap(async (req, res) => {
  const context = taskContext(req);
  const verification = await getChain().verification(context.name, context.modelName, context.version);
  res.json({ task: context.task, verification });
}));

app.get("/api/tasks/:id/report", wrap(async (req, res) => {
  const context = taskContext(req);
  const report = await getChain().report(context.name, context.modelName, context.version);
  res.setHeader("Content-Disposition", `inline; filename="veriaudit-${context.name}.json"`);
  res.json(report);
}));

app.get("/api/models", wrap(async (_req, res) => {
  res.json(await getChain().models());
}));

app.get("/api/models/files", wrap(async (_req, res) => {
  res.json(await getChain().modelFiles());
}));

app.post("/api/models/rehash", wrap(async (_req, res) => {
  const script = path.join(ROOT, "scripts", "hash_model.py");
  if (!fs.existsSync(script)) throw new ChainError("本机缺少模型清单重算脚本。", "hash_script_missing", "", 503);
  const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(MODEL_PYTHON, [script, MODEL_DIR], { cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: "utf-8" }, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new ChainError("模型清单重算超时（90 秒）。", "rehash_timeout", "", 504));
    }, 90_000);
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new ChainError(`无法启动模型清单重算：${error.message}`, "rehash_unavailable", "", 503));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new ChainError("模型清单重算失败。", "rehash_failed", stderr.slice(-2000), 500));
      else resolve({ stdout, stderr });
    });
  });
  res.json({ ...JSON.parse(fs.readFileSync(path.join(ROOT, "results", "model.json"), "utf8")), elapsedHint: result.stdout.trim() || "done" });
}));

app.post("/api/infer", wrap(async (req, res) => {
  const body = req.body as {
    system?: string; user?: string; maxNewTokens?: number; temperature?: number; topP?: number; seed?: number;
  };
  if (!body.user || !body.user.trim()) throw new ChainError("用户输入不能为空。", "invalid_inference", "", 400);
  if (!fs.existsSync(MODEL_DIR)) throw new ChainError(`模型目录不存在：${MODEL_DIR}`, "model_missing", "", 503);
  const payload = JSON.stringify({
    system: body.system || "",
    user: body.user,
    maxNewTokens: Math.max(1, Math.min(Number(body.maxNewTokens || 64), 256)),
    temperature: Number(body.temperature ?? 0.2),
    topP: Number(body.topP ?? 0.9),
    seed: Number(body.seed ?? 42),
  });
  const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const child = spawn(MODEL_PYTHON, [path.join(ROOT, "scripts", "infer.py"), "--model-dir", MODEL_DIR], {
      cwd: ROOT,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new ChainError("本地模型推理超时（180 秒）。请先改用教学示例输入。", "inference_timeout", "", 504));
    }, 180_000);
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new ChainError(`无法启动模型 Python：${error.message}。请设置 VERIAUDIT_MODEL_PYTHON。`, "inference_unavailable", "", 503));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new ChainError("本地模型推理失败，请检查后台日志或模型环境。", "inference_failed", stderr.slice(-2000), 500));
        return;
      }
      try {
        const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "";
        resolve(JSON.parse(line));
      } catch {
        reject(new ChainError("本地模型返回了无法解析的输出。", "inference_bad_response", stdout.slice(-2000), 500));
      }
    });
    child.stdin.end(payload, "utf8");
  });
  res.json(result);
}));

app.get("/api/reports/:digest", wrap(async (req, res) => {
  const digest = String(req.params.digest || "");
  if (!/^0x[0-9a-fA-F]{64}$/.test(digest)) throw new ChainError("报告摘要格式不合法。", "invalid_digest", "", 400);
  const file = path.join(REPORTS_DIR, `${digest}.json`);
  if (!fs.existsSync(file)) throw new ChainError("本机尚未保存这份报告的原文。", "report_missing", "", 404);
  res.type("application/json").send(fs.readFileSync(file, "utf8"));
}));

app.post("/api/models/register", wrap(async (req, res) => {
  const { name, version } = req.body as { name?: string; version?: number };
  if (!name || !version) throw new ChainError("模型名称和版本均不能为空。", "invalid_model", "", 400);
  res.json(await getChain().registerModel(name, Number(version), actor(req)));
}));

app.post("/api/models/revoke", wrap(async (req, res) => {
  const { name, version } = req.body as { name?: string; version?: number };
  if (!name || !version) throw new ChainError("模型名称和版本均不能为空。", "invalid_model", "", 400);
  res.json(await getChain().revokeModel(name, Number(version), actor(req)));
}));

app.post("/api/models/release", wrap(async (req, res) => {
  const { name, version } = req.body as { name?: string; version?: number };
  if (!name || !version) throw new ChainError("模型名称和版本均不能为空。", "invalid_model", "", 400);
  res.json(await getChain().releaseStake(name, Number(version), actor(req)));
}));

app.post("/api/requests", wrap(async (req, res) => {
  const body = req.body as {
    name?: string; modelName?: string; version?: number; input?: unknown; output?: unknown; config?: unknown;
  };
  if (!body.name || !body.modelName || !body.version) throw new ChainError("请求编号、模型和版本不能为空。", "invalid_request", "", 400);
  const result = await getChain().submitRequest({
    name: body.name,
    modelName: body.modelName,
    version: Number(body.version),
    input: body.input ?? {},
    output: body.output ?? "",
    config: body.config ?? {},
  }, actor(req));
  res.json(result);
}));

app.post("/api/evidence", wrap(async (req, res) => {
  const body = req.body as {
    name?: string; modelName?: string; version?: number; kind?: number; report?: string | object; invalid?: boolean;
  };
  if (!body.name || !body.modelName || !body.version) throw new ChainError("请求编号、模型和版本不能为空。", "invalid_evidence", "", 400);
  const report = typeof body.report === "string" ? body.report : JSON.stringify(body.report ?? {});
  try {
    const result = await getChain().submitEvidence({
      name: body.name,
      modelName: body.modelName,
      version: Number(body.version),
      kind: Number(body.kind || 2),
      report,
      invalid: Boolean(body.invalid),
    }, actor(req));
    res.json({ ...result, source: body.invalid ? "模拟异常证据" : "示例/上传报告" });
  } catch (error) {
    if (body.invalid && error instanceof ChainError && error.status === 400) {
      res.json({ rejected: true, error: error.message, code: error.code, raw: error.raw, source: "模拟异常证据" });
      return;
    }
    throw error;
  }
}));

app.post("/api/audit-report", wrap(async (req, res) => {
  const body = req.body as {
    name?: string; report?: string | object; reportDigest?: string; nSamples?: number; alphaBps?: number; shiftDetected?: boolean;
  };
  if (!body.name) throw new ChainError("缺少请求编号。", "invalid_audit", "", 400);
  const report = typeof body.report === "string" ? body.report : JSON.stringify(body.report ?? {});
  res.json(await getChain().submitAuditReport({
    name: body.name,
    report,
    reportDigest: body.reportDigest,
    nSamples: Number(body.nSamples || 25),
    alphaBps: Number(body.alphaBps || 100),
    shiftDetected: Boolean(body.shiftDetected),
  }, actor(req)));
}));

app.post("/api/actions/verify", wrap(async (req, res) => {
  const body = req.body as { name?: string; modelName?: string; version?: number };
  if (!body.name || !body.modelName || !body.version) throw new ChainError("缺少请求或模型版本。", "invalid_action", "", 400);
  res.json(await getChain().verifyRequest(body.name, actor(req)));
}));

app.post("/api/actions/expire", wrap(async (req, res) => {
  const body = req.body as { name?: string; modelName?: string; version?: number };
  if (!body.name || !body.modelName || !body.version) throw new ChainError("缺少请求或模型版本。", "invalid_action", "", 400);
  res.json(await getChain().expireRequest(body.name, actor(req)));
}));

app.post("/api/actions/challenge", wrap(async (req, res) => {
  const body = req.body as { name?: string; claim?: string };
  if (!body.name) throw new ChainError("缺少请求编号。", "invalid_challenge", "", 400);
  res.json(await getChain().openDispute({ name: body.name, claim: body.claim || "challenger claim" }, actor(req)));
}));

app.post("/api/actions/advance", wrap(async (req, res) => {
  const body = req.body as { name?: string };
  if (!body.name) throw new ChainError("缺少请求编号。", "invalid_action", "", 400);
  res.json(await getChain().advanceTime(body.name, actor(req)));
}));

app.post("/api/actions/resolve", wrap(async (req, res) => {
  const body = req.body as { name?: string; fault?: boolean; reason?: string };
  if (!body.name) throw new ChainError("缺少请求编号。", "invalid_resolution", "", 400);
  res.json(await getChain().resolveDispute({ name: body.name, fault: Boolean(body.fault), reason: body.reason || "owner resolution" }, actor(req)));
}));

app.post("/api/actions/refund", wrap(async (req, res) => {
  const body = req.body as { name?: string };
  if (!body.name) throw new ChainError("缺少请求编号。", "invalid_action", "", 400);
  res.json(await getChain().refundDispute(body.name, actor(req)));
}));

app.post("/api/actions/reject", wrap(async (req, res) => {
  const body = req.body as { name?: string };
  if (!body.name) throw new ChainError("缺少请求编号。", "invalid_action", "", 400);
  res.json(await getChain().rejectRequest(body.name, actor(req)));
}));

app.post("/api/verifiers", wrap(async (req, res) => {
  const body = req.body as { address?: string; allowed?: boolean };
  if (!body.address) throw new ChainError("验证者地址不能为空。", "invalid_verifier", "", 400);
  res.json(await getChain().setVerifier(body.address, Boolean(body.allowed), actor(req)));
}));

app.get("/api/explorer", wrap(async (_req, res) => {
  res.json({ events: await getChain().events(), health: await getChain().health() });
}));

app.get("/api/redteam", wrap(async (_req, res) => {
  const dir = path.join(ROOT, "results", "sim");
  const read = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as T;
  const compact = (data: any) => ({
    ...data,
    scenarios: (data.scenarios ?? []).map((scenario: any) => ({
      id: scenario.id,
      name: scenario.name,
      passed: Boolean(scenario.passed),
      elapsedSeconds: scenario.elapsed_s,
      checks: scenario.checks?.length ?? 0,
      audits: (scenario.audits ?? []).map((audit: any) => ({
        tag: audit.tag,
        verdict: audit.verdict,
        mmd2: audit.mmd2,
        pValue: audit.p_value,
        negativeControlP: audit.negative_control_p,
        negativeControlVerdict: audit.negative_control_verdict,
        digest: audit.digest,
      })),
      notes: scenario.notes ?? [],
      failedChecks: scenario.failed_checks ?? [],
    })),
  });
  res.json({
    source: "VeriAudit v2.1 redteam acceptance (current main protocol)",
    commit: "16b850c",
    branch: "main / v2.1",
    caveat: "当前主协议即 v2.1。9 个红队场景来自 v2.1 合约与仿真验收；它展示的是证据分级、行为报告与争议协议的实际结果。",
    testPlanUrl: "/docs/TEST_PLAN_v2.md",
    baseline: read<any>("baseline_before_optimization.json"),
    before: compact(read<any>("acceptance_stub_before_optimization.json")),
    stub: compact(read<any>("acceptance_stub.json")),
    real: compact(read<any>("acceptance_real.json")),
  });
}));

// Read-only reference assets for the v2 redteam test plan and diagrams.
app.use("/docs", express.static(path.join(ROOT, "docs")));

app.get("/api/experiments", wrap(async (_req, res) => {
  res.json(await getChain().experiments());
}));

app.use((req, res, next) => {
  if (req.path.startsWith("/api/")) {
    res.status(404).json({ ok: false, error: "接口不存在", path: req.path });
    return;
  }
  next();
});

if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res.status(503).send("前端尚未构建，请运行 npm run build:frontend，或使用一键启动脚本。");
  });
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const chainFailure = error instanceof ChainError;
  const status = chainFailure ? error.status : 500;
  const message = error instanceof Error ? error.message : "服务端未知错误";
  if (!chainFailure) console.error(error);
  res.status(status).json({
    ok: false,
    error: message,
    code: chainFailure ? error.code : "internal_error",
    raw: chainFailure ? error.raw : error instanceof Error ? error.stack : "",
  });
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`VeriAudit API http://127.0.0.1:${PORT}`);
});
