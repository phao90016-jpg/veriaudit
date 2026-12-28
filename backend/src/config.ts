import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(__dirname, "../..");
export const DATA_DIR = path.join(ROOT, "backend", "data");
export const CONTRACT_FILE = path.join(ROOT, "experiments", "contract.json");
export const ABI_FILE = path.join(ROOT, "experiments", "abi.json");
export const DB_FILE = path.join(DATA_DIR, "veriaudit.db");
export const REPORTS_DIR = path.join(DATA_DIR, "reports");
export const RESULTS_DIR = path.join(ROOT, "results");
export const MODEL_FILE = path.join(RESULTS_DIR, "model.json");
export const FRONTEND_DIST = path.join(ROOT, "frontend", "dist");
export const MODEL_DIR = process.env.VERIAUDIT_MODEL_DIR || path.join(ROOT, "..", "模型文件");
export const MODEL_PYTHON = process.env.VERIAUDIT_MODEL_PYTHON || "python";
export const RPC_URL = process.env.VERIAUDIT_RPC_URL || "http://127.0.0.1:8545";
export const PORT = Number(process.env.PORT || 8787);
export const CHAIN_ID = 31337;
export const MIN_STAKE_WEI = 10_000_000_000_000_000n;
export const PROTOCOL_VERSION = "v2.1";

export function ensureDataDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
}

export function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export function readModelManifest() {
  return readJson<{ root: string; files: Record<string, string> }>(MODEL_FILE);
}
