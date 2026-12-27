import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const pidsFile = path.join(root, ".runtime", "pids.json");
const pids = (() => {
  try { return JSON.parse(fs.readFileSync(pidsFile, "utf8")); } catch { return {}; }
})();

function kill(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try { process.kill(pid, "SIGTERM"); } catch { /* already stopped */ }
  }
}

if (!pids.hardhat && !pids.backend) {
  console.log("没有找到 VeriAudit 运行中的进程记录。");
  process.exit(0);
}

kill(pids.backend);
kill(pids.hardhat);
fs.rmSync(pidsFile, { force: true });
console.log("VeriAudit 本地链与后端已停止。");
