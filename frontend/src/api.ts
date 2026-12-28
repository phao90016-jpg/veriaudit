import type {
  Experiments,
  ExplorerEvent,
  Health,
  ModelsResponse,
  Redteam,
  ReportPayload,
  RoleId,
  State,
  Task,
  Verification,
} from "./types";

export class ApiError extends Error {
  status: number;
  raw: string;
  code: string;
  constructor(message: string, status: number, raw = "", code = "api_error") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.raw = raw;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}, role?: RoleId): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (role) headers.set("X-Veriaudit-Role", role);
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError("无法连接 VeriAudit 后端，请确认本地服务已经启动。", 0, "", "network");
  }
  let payload: any = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new ApiError(payload?.error || `请求失败（${response.status}）`, response.status, payload?.raw || "", payload?.code || "api_error");
  }
  return payload as T;
}

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
};

export const api = {
  health: () => request<Health>("/api/health"),
  tasks: () => request<{ tasks: Task[] }>("/api/tasks"),
  runDemo: (scenario: "normal" | "abnormal" | "dispute") =>
    request<{ taskId: string; version: number; status: number; stateLabel: string; steps: Array<{ title: string; detail: string }> }>("/api/demo/run", { method: "POST", body: JSON.stringify({ scenario }) }),
  createTask: (payload: { id: string; title?: string; modelName: string; version: number; source?: string }) =>
    request<{ task: Task }>("/api/tasks", { method: "POST", body: JSON.stringify(payload) }),
  state: (id: string, modelName: string, version: number) =>
    request<{ task: Task; state: State }>(`/api/tasks/${encodeURIComponent(id)}/state${query({ modelName, version })}`),
  verification: (id: string, modelName: string, version: number) =>
    request<{ task: Task; verification: Verification }>(`/api/tasks/${encodeURIComponent(id)}/verification${query({ modelName, version })}`),
  report: (id: string, modelName: string, version: number) =>
    request<ReportPayload>(`/api/tasks/${encodeURIComponent(id)}/report${query({ modelName, version })}`),
  models: () => request<ModelsResponse>("/api/models"),
  modelFiles: () => request<{ root: string; files: Record<string, string>; directory: string; expectedFiles: string[] }>("/api/models/files"),
  rehashModels: () => request<{ root: string; files: Record<string, string> }>("/api/models/rehash", { method: "POST", body: "{}" }),
  evidenceReport: (digest: string) => request<Record<string, unknown>>(`/api/reports/${digest}`),
  registerModel: (name: string, version: number, role?: RoleId) =>
    request<Record<string, unknown>>("/api/models/register", { method: "POST", body: JSON.stringify({ name, version }) }, role),
  revokeModel: (name: string, version: number, role?: RoleId) =>
    request<Record<string, unknown>>("/api/models/revoke", { method: "POST", body: JSON.stringify({ name, version }) }, role),
  releaseStake: (name: string, version: number, role?: RoleId) =>
    request<Record<string, unknown>>("/api/models/release", { method: "POST", body: JSON.stringify({ name, version }) }, role),
  submitRequest: (
    payload: { name: string; modelName: string; version: number; input: unknown; output: unknown; config: unknown },
    role?: RoleId,
  ) => request<Record<string, unknown>>("/api/requests", { method: "POST", body: JSON.stringify(payload) }, role),
  submitEvidence: (
    payload: { name: string; modelName: string; version: number; kind: number; report: string; invalid?: boolean },
    role?: RoleId,
  ) => request<Record<string, unknown>>("/api/evidence", { method: "POST", body: JSON.stringify(payload) }, role),
  submitAuditReport: (
    payload: { name: string; report: string; reportDigest?: string; nSamples: number; alphaBps: number; shiftDetected: boolean },
    role?: RoleId,
  ) => request<Record<string, unknown>>("/api/audit-report", { method: "POST", body: JSON.stringify(payload) }, role),
  verify: (payload: { name: string; modelName: string; version: number }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/actions/verify", { method: "POST", body: JSON.stringify(payload) }, role),
  expire: (payload: { name: string; modelName: string; version: number }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/actions/expire", { method: "POST", body: JSON.stringify(payload) }, role),
  challenge: (payload: { name: string; claim: string }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/actions/challenge", { method: "POST", body: JSON.stringify(payload) }, role),
  advance: (payload: { name: string }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/actions/advance", { method: "POST", body: JSON.stringify(payload) }, role),
  resolve: (payload: { name: string; fault: boolean; reason: string }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/actions/resolve", { method: "POST", body: JSON.stringify(payload) }, role),
  refund: (payload: { name: string }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/actions/refund", { method: "POST", body: JSON.stringify(payload) }, role),
  reject: (payload: { name: string }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/actions/reject", { method: "POST", body: JSON.stringify(payload) }, role),
  setVerifier: (payload: { address: string; allowed: boolean }, role?: RoleId) =>
    request<Record<string, unknown>>("/api/verifiers", { method: "POST", body: JSON.stringify(payload) }, role),
  infer: (payload: { system: string; user: string; maxNewTokens: number; temperature: number; topP: number; seed: number }) =>
    request<{ output: string; model: string; source: string; totalSeconds: number; loadSeconds: number; generationSeconds: number }>("/api/infer", { method: "POST", body: JSON.stringify(payload) }),
  explorer: () => request<{ events: ExplorerEvent[]; health: Health }>("/api/explorer"),
  experiments: () => request<Experiments>("/api/experiments"),
  redteam: () => request<Redteam>("/api/redteam"),
};

export function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function downloadCsv(filename: string, rows: Array<Record<string, unknown>>) {
  if (!rows.length) return;
  const heads = Object.keys(rows[0]);
  const escape = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const text = [heads.join(","), ...rows.map((row) => heads.map((head) => escape(row[head])).join(","))].join("\n");
  const blob = new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
