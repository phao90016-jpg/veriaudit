// 端到端验收编排：启动本地 Hardhat 链 → 部署合约 → 运行 Python 仿真测试 → 清理链进程。
// 用法：
//   node scripts/run_e2e.js --mode stub
//   node scripts/run_e2e.js --mode real -- --n-per-prompt 3
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PORT = parseInt(process.env.E2E_PORT || "18545", 10);
const RPC_URL = `http://127.0.0.1:${PORT}`;

function findPython() {
  if (process.env.PYTHON) return process.env.PYTHON;
  const venv = process.platform === "win32"
    ? path.join(ROOT, ".venv", "Scripts", "python.exe")
    : path.join(ROOT, ".venv", "bin", "python");
  if (fs.existsSync(venv)) return venv;
  for (const p of ["python3", "python"]) {
    const r = spawnSync(p, ["--version"], { stdio: "ignore" });
    if (r.status === 0) return p;
  }
  throw new Error("未找到 Python；请创建 .venv 或设置 PYTHON 环境变量");
}

function waitForRpc(timeoutMs = 60000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const ping = () => {
      const req = http.request({
        host: "127.0.0.1", port: PORT, path: "/", method: "POST",
        headers: { "Content-Type": "application/json" },
        timeout: 1500,
      }, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", () => {
        if (Date.now() - start > timeoutMs) reject(new Error("等待本地链接口超时"));
        else setTimeout(ping, 250);
      });
      req.on("timeout", () => { req.destroy(); });
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }));
    };
    ping();
  });
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: ROOT,
      stdio: "inherit",
      env: { ...process.env, RPC_URL, ...(opts.env || {}) },
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const sep = argv.indexOf("--");
  const own = sep >= 0 ? argv.slice(0, sep) : argv;
  const extra = sep >= 0 ? argv.slice(sep + 1) : [];
  let mode = "stub";
  for (let i = 0; i < own.length; i++) {
    if (own[i] === "--mode" && own[i + 1]) mode = own[++i];
  }
  if (mode !== "stub" && mode !== "real") {
    console.error("--mode 只能是 stub 或 real");
    process.exit(2);
  }
  const python = findPython();
  console.log(`[e2e] mode=${mode} port=${PORT} python=${python}`);

  // 1) 启动本地链
  const hardhatBin = path.join(ROOT, "node_modules", ".bin",
    process.platform === "win32" ? "hardhat.cmd" : "hardhat");
  const nodeProc = spawn(hardhatBin, ["node", "--port", String(PORT)], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    env: { ...process.env },
  });
  nodeProc.stdout.on("data", (d) => {
    const s = String(d);
    if (!/eth_|Transaction|Contract|Account|WARNING|Started|Listening/i.test(s)) return;
  });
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
    console.log("[e2e] Hardhat 节点已就绪");

    // 2) 部署合约（scripts/deploy.js 会写出 experiments/abi.json + contract.json）
    const deployCode = await run(hardhatBin, ["run", "scripts/deploy.js", "--network", "localhost"]);
    if (deployCode !== 0) throw new Error(`合约部署失败（exit ${deployCode}）`);
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "experiments", "contract.json"), "utf8"));
    console.log(`[e2e] 合约已部署：${meta.address}`);

    // 3) 运行 Python 验收
    const outFile = path.join(ROOT, "results", "sim", `acceptance_${mode}.json`);
    const args = [
      path.join(ROOT, "sim", "run_acceptance.py"),
      "--mode", mode,
      "--rpc-url", RPC_URL,
      "--contract-address", meta.address,
      "--output", outFile,
      ...extra,
    ];
    const code = await run(python, args);
    process.exitCode = code;
  } finally {
    stopNode();
  }
}

main().catch((e) => {
  console.error("[e2e] ERROR:", e.message || e);
  process.exit(1);
});
