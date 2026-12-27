export type RoleId = "admin" | "provider" | "verifier" | "challenger" | "judge" | "observer";

export type RoleInfo = {
  id: RoleId;
  label: string;
  address: string;
  readOnly: boolean;
  balance: string;
};

export type Health = {
  ok: boolean;
  rpc: string;
  chainId: number;
  blockNumber: number;
  contract: string;
  codeMatches: boolean;
  roles: Record<RoleId, RoleInfo>;
  verifier: string;
  verifierAuthorized: boolean;
  arbiter: string;
  minStake: string;
  periodSeconds: number;
  now: number;
  service?: string;
  taskCount?: number;
};

export type Task = {
  id: string;
  title: string;
  model_name: string;
  version: number;
  source: string;
  created_at: string;
  updated_at: string;
};

export type Scope = {
  modelRoot: string;
  coverage: number;
  env: number;
  maxSkew: number;
  verifier: string;
};

export type EvidenceItem = {
  digest: string;
  kind: number;
  scope: Scope;
  issuedAt: number;
  nonce: string;
  uri: string;
  authorizedNow: boolean;
};

export type TimelineEvent = {
  event: string;
  args: Record<string, unknown>;
  block: number;
  time: string;
  timestamp: number;
  tx: string;
  actor: string;
};

export type DisputeInfo = {
  challenger: string;
  deadline: number;
  providerFault: boolean;
  reason: string;
  open: boolean;
} | null;

export type RequestState = {
  modelKey: string;
  inputHash: string;
  outputHash: string;
  configHash: string;
  provider: string;
  submittedAt: number;
  status: number;
  deadline: number;
};

export type ModelState = {
  root: string;
  publisher: string;
  active: boolean;
  unlockAt: number;
  stake: string;
  disputes: number;
};

export type State = {
  name: string;
  id: string;
  key: string;
  chainId: number;
  blockNumber: number;
  timestamp: number;
  contract: string;
  roles: Record<RoleId, RoleInfo>;
  request: RequestState;
  requestHash: string | null;
  registered: ModelState;
  modelFiles: { root: string; files: Record<string, string> };
  evidence: EvidenceItem[];
  dispute: DisputeInfo;
  pending: Record<RoleId, string>;
  timeline: TimelineEvent[];
  status: number;
  stateLabel: string;
};

export type VerificationStatus = "pass" | "fail" | "unchecked" | "warn" | "claim";

export type VerificationCheck = {
  id: string;
  title: string;
  status: VerificationStatus;
  detail: string;
  expected: string;
  actual: string;
  basis: string;
};

export type Verification = {
  name: string;
  status: number;
  evidenceCount: number;
  checks: VerificationCheck[];
  trustBoundary: string;
  generatedAt: string;
};

export type ModelInfo = {
  name: string;
  id: string;
  version: number;
  key: string;
  root: string;
  publisher: string;
  active: boolean;
  stake: string;
  disputes: number;
  unlockAt: number;
  blockNumber: number;
  transactionHash: string;
};

export type ModelsResponse = {
  models: ModelInfo[];
  manifest: { root: string; files: Record<string, string> };
  modelDir: string;
  minStake: string;
};

export type ExplorerEvent = {
  event: string;
  args: Record<string, unknown>;
  block: number;
  time: string;
  tx: string;
  actor: string;
  gasUsed?: string;
  modelName?: string;
  address: string;
};

export type ExperimentRow = Record<string, string>;

export type Experiments = {
  source: string;
  generated: null | {
    manifest: Record<string, unknown>;
    model: { root: string; files: Record<string, string> };
  };
  e1: ExperimentRow[];
  e2: ExperimentRow[];
  e2samples: ExperimentRow[];
  e3: ExperimentRow[];
  power: ExperimentRow[];
  e4: ExperimentRow[];
  e5: Array<Record<string, unknown>>;
};

export type RedteamAudit = {
  tag: string;
  verdict: string;
  mmd2: number;
  pValue: number;
  negativeControlP: number;
  negativeControlVerdict: string;
  digest: string;
};

export type RedteamScenario = {
  id: string;
  name: string;
  passed: boolean;
  elapsedSeconds?: number;
  checks: number;
  audits: RedteamAudit[];
  notes: string[];
  failedChecks: string[];
};

export type RedteamRun = {
  schema: string;
  mode: string;
  summary: { total: number; passed: number; failed: number; all_passed: boolean };
  audit_config?: Record<string, unknown>;
  scenarios: RedteamScenario[];
};

export type Redteam = {
  source: string;
  commit: string;
  branch: string;
  caveat: string;
  testPlanUrl: string;
  baseline: {
    summary: { total: number; vulnerable: number };
    exploits: Array<{ id: string; title: string; vulnerable: boolean; details?: Record<string, unknown> }>;
  };
  before: RedteamRun;
  stub: RedteamRun;
  real: RedteamRun;
};

export type ReportPayload = {
  generatedAt: string;
  task: Task | null;
  state: State;
  verification: Verification;
  trust: string[];
};

export const ROLE_LABELS: Record<RoleId, string> = {
  admin: "平台管理员",
  provider: "模型发布者 / 服务商",
  verifier: "授权验证者",
  challenger: "挑战者",
  judge: "独立仲裁者",
  observer: "只读审计观察者",
};

export const ROLE_ORDER: RoleId[] = ["admin", "provider", "verifier", "challenger", "judge", "observer"];

export const STATE_LABELS: Record<number, string> = {
  0: "未提交",
  1: "待出证",
  2: "已核验",
  3: "争议中",
  4: "已裁决",
  5: "已过期",
  6: "待核验",
};

export const EVIDENCE_KINDS: Record<number, string> = {
  1: "ZK 声明",
  2: "TEE 声明",
  3: "行为检验",
};

export const EVIDENCE_KIND_OPTIONS = [
  { value: 3, label: "行为检验" },
  { value: 1, label: "ZK 声明" },
  { value: 2, label: "TEE 声明" },
];
