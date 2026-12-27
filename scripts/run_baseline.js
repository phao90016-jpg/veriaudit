// 优化前红队基线编排：启动本地链 → 部署旧合约 → 运行 sim/baseline_redteam.py。
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PORT = parseInt(process.env.E2E_PORT || "18546", 10);
const RPC_URL = `http://127.0.0.1:${PORT}`;

function findPython() {
  if (process.env.PYTHON) return process.env.PYTHON;
  const venv = process.platform === "win32"
    ? path.join(ROOT, ".venv", "Scripts", "python.exe")
    : path.join(ROOT, ".venv", "bin", "python");
  if (fs.existsSync(venv)) return venv;
  for (const p of ["python3", "python"]) {
    if (spawnSync(p, ["--version"], { stdio: "ignore" }).status === 0) return p;
  }
  throw new Error("未找到 Python");
}

function waitForRpc(timeoutMs = 60000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const ping = () => {
      const req = http.request({
        host: "127.0.0.1", port: PORT, path: "/", method: "POST",
        headers: { "Content-Type": "application/json" }, timeout: 1500,
      }, (res) => { res.resume(); resolve(); });
      req.on("error", () => {
        if (Date.now() - start > timeoutMs) reject(new Error("等待本地链超时"));
        else setTimeout(ping, 250);
      });
      req.on("timeout", () => req.destroy());
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }));
    };
    ping();
  });
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: ROOT, stdio: "inherit",
      env: { ...process.env, RPC_URL, ...(opts.env || {}) },
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const python = findPython();
  const hardhatBin = path.join(ROOT, "node_modules", ".bin",
    process.platform === "win32" ? "hardhat.cmd" : "hardhat");
  const nodeProc = spawn(hardhatBin, ["node", "--port", String(PORT)], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  nodeProc.stdout.on("data", () => {});
  nodeProc.stderr.on("data", (d) => process.stderr.write(`[hardhat] ${d}`));
  let killed = false;
  const stopNode = () => {
    if (killed || !nodeProc.pid) return;
    killed = true;
    try {
      if (process.platform !== "win32") process.kill(-nodeProc.pid, "SIGTERM");
      else nodeProc.kill("SIGTERM");
    } catch (_) { /* ignore */ }
  };
  process.on("SIGINT", () => { stopNode(); process.exit(130); });
  process.on("SIGTERM", () => { stopNode(); process.exit(143); });
  try {
    await waitForRpc();
    console.log("[baseline] Hardhat 节点已就绪");
    const deployCode = await run(hardhatBin, ["run", "scripts/deploy.js", "--network", "localhost"]);
    if (deployCode !== 0) throw new Error(`部署失败（exit ${deployCode}）`);
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "experiments", "contract.json"), "utf8"));
    const outFile = path.join(ROOT, "results", "sim", "baseline_before_optimization.json");
    const code = await run(python, [
      path.join(ROOT, "sim", "baseline_redteam.py"),
      "--rpc-url", RPC_URL,
      "--contract-address", meta.address,
      "--output", outFile,
    ]);
    process.exitCode = code;
  } finally {
    stopNode();
  }
}

main().catch((e) => {
  console.error("[baseline] ERROR:", e.message || e);
  process.exit(1);
});
