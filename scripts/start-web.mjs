import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const runtime = path.join(root, ".runtime");
const pidsFile = path.join(runtime, "pids.json");
const rpcUrl = "http://127.0.0.1:8545";
const port = 8787;
const args = new Set(process.argv.slice(2));
const noOpen = args.has("--no-open");
const skipBuild = args.has("--skip-build");

fs.mkdirSync(runtime, { recursive: true });
const node = process.execPath;
const npmCli = path.join(path.dirname(node), "node_modules", "npm", "bin", "npm-cli.js");

function log(message) {
  console.log(`[VeriAudit] ${message}`);
}

function fail(message) {
  console.error(`[VeriAudit] ${message}`);
  process.exit(1);
}

function readPids() {
  try {
    return JSON.parse(fs.readFileSync(pidsFile, "utf8"));
  } catch {
    return {};
  }
}

function killPid(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try { process.kill(pid, "SIGTERM"); } catch { /* already stopped */ }
  }
}

function stopExisting() {
  const pids = readPids();
  if (pids.hardhat) killPid(pids.hardhat);
  if (pids.backend) killPid(pids.backend);
  if (fs.existsSync(pidsFile)) fs.rmSync(pidsFile, { force: true });
}

async function rpcReady() {
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "eth_chainId", params: [], id: 1 }),
    });
    const payload = await response.json();
    return payload.result === "0x7a69";
  } catch {
    return false;
  }
}

async function apiReady() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    const payload = await response.json();
    return response.ok && payload.ok;
  } catch {
    return false;
  }
}

function run(command, commandArgs, options = {}) {
  log(`$ ${command} ${commandArgs.join(" ")}`);
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: "inherit", ...options });
  if (result.status !== 0) {
    if (result.error) console.error(result.error.message);
    fail(`命令失败（退出码 ${result.status ?? "unknown"}）：${command} ${commandArgs.join(" ")}`);
  }
}

function findModelPython() {
  const candidates = [
    process.env.VERIAUDIT_MODEL_PYTHON,
    process.platform === "win32" && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Python", "Python310", "python.exe") : "",
    process.platform === "win32" ? "python" : "python3",
    "python",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes(path.sep) && !fs.existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ["-c", "import torch, transformers"], { cwd: root, stdio: "ignore", timeout: 20000 });
    if (probe.status === 0) return candidate;
  }
  return process.env.VERIAUDIT_MODEL_PYTHON || "";
}

function spawnDetached(command, commandArgs, logName, extraEnv = {}) {
  const logPath = path.join(runtime, logName);
  const out = fs.openSync(logPath, "a");
  const child = spawn(command, commandArgs, {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, ...extraEnv },
  });
  child.unref();
  fs.closeSync(out);
  return child;
}

try {
  if (Number(process.versions.node.split(".")[0]) < 22) fail("需要 Node.js 22 或更高版本。");
  if (!fs.existsSync(path.join(root, "node_modules", "hardhat")) || !fs.existsSync(path.join(root, "frontend", "node_modules", "vite"))) {
    fail("依赖尚未安装：请先运行 npm install --include=dev，再运行 npm --prefix frontend install --include=dev。也可运行 启动.ps1 查看提示。");
  }

  stopExisting();
  if (await rpcReady()) {
    log("检测到 8545 上已有本地链；将重新部署本轮 v2.1 合约。");
  } else {
    const hardhatCli = path.join(root, "node_modules", "hardhat", "internal", "cli", "cli.js");
    const hardhat = spawnDetached(node, [hardhatCli, "node", "--hostname", "127.0.0.1", "--port", "8545"], "hardhat.log");
    fs.writeFileSync(pidsFile, JSON.stringify({ hardhat: hardhat.pid }, null, 2));
    log(`Hardhat 节点启动中（PID ${hardhat.pid}）…`);
    let ready = false;
    for (let i = 0; i < 80; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (await rpcReady()) { ready = true; break; }
    }
    if (!ready) fail(`等待 RPC 超时，请查看 ${path.join(runtime, "hardhat.log")}`);
    log("Hardhat RPC 已就绪，chainId 31337。");
  }

  if (!skipBuild) {
    run(node, [npmCli, "run", "build:backend"]);
    run(node, [npmCli, "--prefix", "frontend", "run", "build"]);
  }
  run(node, [npmCli, "run", "deploy"]);

  // Every start deploys a fresh contract, so off-chain task metadata and report
  // files from the previous deployment must not be shown as current evidence.
  const dataDir = path.join(root, "backend", "data");
  for (const name of ["veriaudit.db", "veriaudit.db-wal", "veriaudit.db-shm"]) {
    fs.rmSync(path.join(dataDir, name), { force: true });
  }
  fs.rmSync(path.join(dataDir, "reports"), { recursive: true, force: true });
  fs.mkdirSync(path.join(dataDir, "reports"), { recursive: true });

  const modelPython = findModelPython();
  if (modelPython) log(`检测到本地 Qwen 推理环境：${modelPython}`);
  else log("未检测到 torch + transformers 环境；页面仍可使用示例输入，本地真实推理将不可用。");
  const backend = spawnDetached(node, [path.join("backend", "dist", "index.js")], "backend.log", {
    PORT: String(port),
    VERIAUDIT_RPC_URL: rpcUrl,
    ...(modelPython ? { VERIAUDIT_MODEL_PYTHON: modelPython } : {}),
  });
  const pids = readPids();
  pids.backend = backend.pid;
  fs.writeFileSync(pidsFile, JSON.stringify(pids, null, 2));
  log(`后端与静态前端启动中（PID ${backend.pid}）…`);

  let ready = false;
  for (let i = 0; i < 80; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (await apiReady()) { ready = true; break; }
  }
  if (!ready) fail(`后端未就绪，请查看 ${path.join(runtime, "backend.log")}`);

  const url = `http://127.0.0.1:${port}`;
  log(`VeriAudit 已启动：${url}`);
  log(`本地链 RPC：${rpcUrl} · 链 ID 31337`);
  log(`运行日志：${path.join(runtime, "hardhat.log")} / backend.log`);
  if (!noOpen) {
    if (process.platform === "win32") spawnSync("cmd", ["/c", "start", "", url], { stdio: "ignore" });
    else if (process.platform === "darwin") spawnSync("open", [url], { stdio: "ignore" });
    else spawnSync("xdg-open", [url], { stdio: "ignore" });
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

// Detached Hardhat/backend processes should survive, but the launcher must
// return to the shell so PowerShell/CI do not wait on inherited handles.
// Give detached child handles a moment to settle; exiting synchronously can
// trigger a libuv assertion on Windows/Node 24.
await new Promise((resolve) => setTimeout(resolve, 1200));
process.exit(0);

