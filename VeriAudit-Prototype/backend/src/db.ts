import { DatabaseSync } from "node:sqlite";
import { ensureDataDirs, DB_FILE } from "./config";

export type TaskRow = {
  id: string;
  title: string;
  model_name: string;
  version: number;
  source: string;
  created_at: string;
  updated_at: string;
};

ensureDataDirs();
export const db = new DatabaseSync(DB_FILE);
db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    model_name TEXT NOT NULL,
    version INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

const now = () => new Date().toISOString();

export function listTasks(): TaskRow[] {
  return db.prepare("SELECT * FROM tasks ORDER BY created_at DESC").all() as unknown as TaskRow[];
}

export function getTask(id: string): TaskRow | null {
  const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as TaskRow | undefined;
  return row ?? null;
}

export function createTask(input: { id: string; title?: string; modelName: string; version: number; source?: string }) {
  const id = input.id.trim();
  if (!/^[a-zA-Z0-9_-]{2,64}$/.test(id)) throw new Error("任务编号只能使用字母、数字、下划线和连字符，长度 2–64");
  if (getTask(id)) throw new Error("任务编号已存在，请换一个编号");
  const title = (input.title || id).trim();
  const created = now();
  db.prepare(
    "INSERT INTO tasks (id, title, model_name, version, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(id, title, input.modelName, input.version, input.source || "manual", created, created);
  return getTask(id)!;
}

export function touchTask(id: string) {
  db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now(), id);
}

export function knownModelNames(): string[] {
  const rows = db.prepare("SELECT DISTINCT model_name AS name FROM tasks").all() as unknown as Array<{ name: string }>;
  const names = new Set<string>(rows.map((row) => row.name));
  names.add("qwen3-0.6b");
  return [...names];
}

if (!listTasks().some((task) => task.id === "demo-001")) {
  createTask({ id: "demo-001", title: "Qwen3 客服回答审计", modelName: "qwen3-0.6b", version: 1, source: "seed" });
}
