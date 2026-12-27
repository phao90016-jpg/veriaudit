import fs from "node:fs";
import path from "node:path";
import {
  AbiCoder,
  Contract,
  ContractTransactionReceipt,
  InterfaceAbi,
  JsonRpcProvider,
  ZeroAddress,
  ZeroHash,
  getAddress,
  hexlify,
  keccak256,
  parseEther,
  randomBytes,
  sha256,
  toUtf8Bytes,
} from "ethers";
import {
  ABI_FILE,
  CHAIN_ID,
  CONTRACT_FILE,
  MIN_STAKE_WEI,
  MODEL_FILE,
  REPORTS_DIR,
  RESULTS_DIR,
  RPC_URL,
  ensureDataDirs,
  readJson,
  readModelManifest,
} from "./config";
import { getTask, knownModelNames, listTasks, touchTask } from "./db";

export const ROLE_DEFS = [
  { id: "admin", label: "平台管理员", index: 0, short: "Owner", readOnly: false },
  { id: "provider", label: "模型发布者 / 服务商", index: 1, short: "Provider", readOnly: false },
  { id: "verifier", label: "授权验证者", index: 2, short: "Verifier", readOnly: false },
  { id: "challenger", label: "挑战者", index: 3, short: "Challenger", readOnly: false },
  { id: "judge", label: "独立仲裁者", index: 4, short: "Arbiter", readOnly: false },
  { id: "observer", label: "只读审计观察者", index: 5, short: "Observer", readOnly: true },
] as const;

export type RoleId = (typeof ROLE_DEFS)[number]["id"];

const WRITE_ROLES: Record<string, RoleId[]> = {
  registerModel: ["provider"],
  revokeModel: ["provider"],
  releaseStake: ["provider"],
  submitRequest: ["provider"],
  submitEvidence: ["verifier"],
  submitVerifier: ["admin"],
  openDispute: ["challenger"],
  resolveDispute: ["judge"],
  advanceTime: ["judge", "admin"],
  withdraw: ["provider", "challenger"],
  verifyRequest: ["admin", "provider", "verifier", "challenger", "judge"],
  expireRequest: ["admin", "provider", "verifier", "challenger", "judge"],
};

const ERROR_TEXT: Record<string, string> = {
  inactive: "模型版本未激活，或质押低于 0.01 ETH，当前不能提交新请求。",
  "not publisher": "当前账户不是该模型的发布者。",
  "duplicate request": "该请求编号已经存在；请求记录不能重绑定模型版本。",
  "empty commitment": "请求的输入、输出或配置承诺为空。",
  "not pending": "当前请求不在可提交证据的状态。",
  "evidence late": "已经超过出证截止时间，不能再提交证据。",
  "invalid evidence": "证据类型或摘要无效。",
  "duplicate evidence": "这一类型的证据已经提交过；每种证据只能有一份。",
  "root mismatch": "证据声明的模型根与链上模型版本不一致。",
  "scope mismatch": "证据的覆盖范围或执行环境不符合协议要求。",
  "invalid skew": "证据 Scope 的最大时间偏差超出限制，或请求时间与 Scope 不匹配。",
  "invalid time": "证据签发时间不在请求窗口内，或已超过允许的 TTL。",
  "signature mismatch": "EIP-712 签名与证据内容不匹配。",
  "not verifier": "签名地址不在授权验证者白名单中。",
  "nonce used": "该验证者已经使用过这个 nonce，疑似重放。",
  "no pending evidence": "还没有可核验的证据。",
  "not expirable": "当前请求尚未到截止时间，或已经有证据，不能标记过期。",
  "not challengeable": "当前请求状态不能发起挑战。",
  "self challenge": "服务商不能挑战自己提交的请求。",
  "window closed": "已经超过挑战窗口（证据截止后 1 小时）。",
  "invalid challenge": "挑战质押必须为 0.01 ETH，且挑战依据不能为空。",
  "not disputed": "当前请求不处于争议状态，或已经裁决。",
  "early or missing reason": "尚未进入裁决时间，或裁决理由为空。",
  "not arbiter": "只有独立仲裁者可以裁决。",
  "nothing due": "当前账户没有待提取余额。",
  "not active publisher": "只有处于激活状态的模型发布者可以撤销版本。",
  "not releasable": "当前模型版本不满足释放质押的条件。",
  locked: "质押仍在解锁期内，或仍存在未处理争议。",
  "invalid arbiter": "仲裁者地址不合法。",
  "version exists": "该模型版本已经登记，且链上版本根不可覆盖。",
  "not inside a Hardhat project": "本地链尚未按新原型部署。",
};

export class ChainError extends Error {
  code: string;
  raw: string;
  status: number;
  constructor(message: string, code = "chain_error", raw = "", status = 400) {
    super(message);
    this.name = "ChainError";
    this.code = code;
    this.raw = raw;
    this.status = status;
  }
}

export class PermissionError extends ChainError {
  constructor(message: string) {
    super(message, "permission_denied", "", 403);
    this.name = "PermissionError";
  }
}

export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
}

function plain(value: unknown): unknown {
  if (value && typeof value === "object" && typeof (value as { toObject?: unknown }).toObject === "function") {
    value = (value as { toObject: () => unknown }).toObject();
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, plain(v)]));
  }
  return typeof value === "bigint" ? value.toString() : value;
}

function number(value: unknown): number {
  return Number(value);
}

export function modelIdOf(name: string) {
  return keccak256(toUtf8Bytes(name));
}

export function modelKeyOf(name: string, version: number) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(["bytes32", "uint32"], [modelIdOf(name), version]));
}

export function requestIdOf(name: string) {
  return keccak256(toUtf8Bytes(name));
}

function formatTime(seconds: number) {
  return new Date(seconds * 1000).toISOString();
}

function parseCsv(file: string) {
  const text = fs.readFileSync(path.join(RESULTS_DIR, file), "utf8").replace(/^\uFEFF/, "").trim();
  const lines = text.split(/\r?\n/);
  const heads = lines[0].split(",");
  return lines.slice(1).filter(Boolean).map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(heads.map((head, i) => [head, cells[i] ?? ""]));
  });
}

export class ChainService {
  private provider: JsonRpcProvider;
  private contract: Contract;
  private abi: InterfaceAbi;
  private meta: { address: string; chainId: number; codeHash: string };
  private signers = new Map<RoleId, Awaited<ReturnType<JsonRpcProvider["getSigner"]>>>();

  constructor() {
    ensureDataDirs();
    this.meta = readJson(CONTRACT_FILE);
    this.abi = readJson(ABI_FILE);
    this.provider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true });
    this.contract = new Contract(this.meta.address, this.abi, this.provider);
  }

  get address() {
    return this.meta.address;
  }

  get providerUrl() {
    return RPC_URL;
  }

  private roleDef(role: string) {
    const found = ROLE_DEFS.find((item) => item.id === role);
    if (!found) throw new ChainError(`未知角色：${role}`, "unknown_role", "", 400);
    return found;
  }

  async signer(role: string) {
    const def = this.roleDef(role);
    if (def.readOnly) throw new PermissionError("只读审计观察者不能发送链上交易。");
    const cached = this.signers.get(def.id);
    if (cached) return cached;
    const signer = await this.provider.getSigner(def.index);
    this.signers.set(def.id, signer);
    return signer;
  }

  async roles() {
    const result: Record<string, { id: string; label: string; address: string; readOnly: boolean; balance: string }> = {};
    for (const def of ROLE_DEFS) {
      const address = await (await this.provider.getSigner(def.index)).getAddress();
      const balance = await this.provider.getBalance(address);
      result[def.id] = { id: def.id, label: def.label, address: getAddress(address), readOnly: def.readOnly, balance: balance.toString() };
    }
    return result;
  }

  async health() {
    const network = await this.provider.getNetwork();
    const blockNumber = await this.provider.getBlockNumber();
    const code = await this.provider.getCode(this.meta.address);
    const verifierAddress = getAddress(await (await this.provider.getSigner(2)).getAddress());
    return {
      ok: true,
      rpc: RPC_URL,
      chainId: Number(network.chainId),
      blockNumber,
      contract: getAddress(this.meta.address),
      codeHash: keccak256(code),
      deploymentCodeHash: this.meta.codeHash,
      codeMatches: keccak256(code) === this.meta.codeHash,
      roles: await this.roles(),
      verifier: verifierAddress,
      verifierAuthorized: Boolean(await this.contract.verifiers(verifierAddress)),
      arbiter: await this.contract.arbiter(),
      minStake: (await this.contract.minStake()).toString(),
      periodSeconds: Number(await this.contract.PERIOD()),
      now: (await this.provider.getBlock("latest"))?.timestamp ?? 0,
    };
  }

  private async connected(role: string): Promise<Contract> {
    return this.contract.connect(await this.signer(role)) as Contract;
  }

  private assertAllowed(role: string, action: string) {
    const allowed = WRITE_ROLES[action];
    if (allowed && !allowed.includes(role as RoleId)) {
      throw new PermissionError(`当前角色不能执行该操作；允许的角色：${allowed.join(" / ")}`);
    }
  }

  private async tx(role: string, action: string, call: (contract: Contract) => Promise<{ hash: string; wait: () => Promise<ContractTransactionReceipt | null> }>) {
    this.assertAllowed(role, action);
    try {
      const connected = await this.connected(role);
      const tx = await call(connected);
      const receipt = await tx.wait();
      return { hash: tx.hash, blockNumber: receipt?.blockNumber ?? 0, gasUsed: receipt?.gasUsed?.toString() ?? "0", status: receipt?.status ?? 1 };
    } catch (error) {
      throw this.friendly(error);
    }
  }

  private friendly(error: unknown) {
    if (error instanceof ChainError) return error;
    const candidate = error as { reason?: string; shortMessage?: string; message?: string; data?: unknown; info?: { error?: { data?: unknown } } };
    const raw = candidate.message || "";
    let reason = candidate.reason || "";
    const data = (candidate.data as { data?: unknown } | string | undefined);
    const hex = typeof data === "string" ? data : data?.data ?? candidate.info?.error?.data;
    if (!reason && typeof hex === "string" && hex.startsWith("0x08c379a0")) {
      try {
        reason = (this.contract.interface.parseError(hex)?.args?.[0] as string) || "";
      } catch {
        /* keep the raw message */
      }
    }
    const text = ERROR_TEXT[reason] || (reason ? `合约拒绝：${reason}` : `链上操作失败：${candidate.shortMessage || raw || "未知错误"}`);
    return new ChainError(text, reason || "chain_error", raw, 400);
  }

  async registerModel(name: string, version: number, role: string) {
    this.assertAllowed(role, "registerModel");
    const id = modelIdOf(name);
    const key = modelKeyOf(name, version);
    const existing = await this.contract.models(key);
    const root = readModelManifest().root;
    if (existing.publisher !== ZeroAddress) {
      if (existing.root.toLowerCase() !== root.toLowerCase()) {
        throw new ChainError("该模型版本已经登记，且链上根与当前模型清单不一致。", "version exists", "", 409);
      }
      return { skipped: true, key, root, version, address: this.meta.address };
    }
    const result = await this.tx(role, "registerModel", (contract) => contract.registerModel(id, version, root, { value: parseEther("0.01") }));
    return { skipped: false, key, root, version, ...result };
  }

  async revokeModel(name: string, version: number, role: string) {
    this.assertAllowed(role, "revokeModel");
    const key = modelKeyOf(name, version);
    return this.tx(role, "revokeModel", (contract) => contract.revokeModel(key));
  }

  async releaseStake(name: string, version: number, role: string) {
    this.assertAllowed(role, "releaseStake");
    const key = modelKeyOf(name, version);
    return this.tx(role, "releaseStake", (contract) => contract.releaseStake(key));
  }

  async submitRequest(input: { name: string; modelName: string; version: number; input: unknown; output: unknown; config: unknown }, role: string) {
    this.assertAllowed(role, "submitRequest");
    const id = requestIdOf(input.name);
    const key = modelKeyOf(input.modelName, input.version);
    const inputHash = keccak256(toUtf8Bytes(canonical(input.input)));
    const outputHash = keccak256(toUtf8Bytes(canonical(input.output)));
    const configHash = keccak256(toUtf8Bytes(canonical(input.config)));
    const result = await this.tx(role, "submitRequest", (contract) => contract.submitRequest(id, key, inputHash, outputHash, configHash));
    const requestHash = await this.contract.requestHash(id);
    touchTask(input.name);
    return {
      ...result,
      id,
      modelKey: key,
      requestHash,
      inputHash,
      outputHash,
      configHash,
      inputText: canonical(input.input),
      outputText: canonical(input.output),
      configText: canonical(input.config),
    };
  }

  async submitEvidence(input: { name: string; modelName: string; version: number; kind: number; report: string; invalid?: boolean }, role: string) {
    this.assertAllowed(role, "submitEvidence");
    const id = requestIdOf(input.name);
    const key = modelKeyOf(input.modelName, input.version);
    const request = await this.contract.getRequest(id);
    if (Number(request.status) === 0) throw new ChainError("请求尚未提交，不能出证。", "unknown request", "", 409);
    if (request.modelKey.toLowerCase() !== key.toLowerCase()) {
      throw new ChainError("该请求绑定了其他模型版本；请更换请求编号，或切回该请求的模型版本。", "request_model_mismatch", "", 409);
    }
    const verifier = await this.signer(role);
    const verifierAddress = await verifier.getAddress();
    const root = readModelManifest().root;
    const digest = sha256(toUtf8Bytes(input.report));
    const uri = `reports/${digest}.json`;
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(REPORTS_DIR, `${digest}.json`), input.report, "utf8");
    const latest = await this.provider.getBlock("latest");
    const now = Number(latest?.timestamp ?? 0);
    const scope = {
      modelRoot: input.invalid ? ZeroHash : root,
      coverage: 1,
      env: 1,
      maxSkew: 3600,
      verifier: verifierAddress,
    };
    const evidence = {
      digest,
      kind: input.kind,
      scope,
      issuedAt: now,
      nonce: BigInt(hexlify(randomBytes(32))),
      uri,
    };
    const abi = AbiCoder.defaultAbiCoder();
    const scopeHash = keccak256(abi.encode(["bytes32", "uint8", "uint8", "uint64", "address"], [scope.modelRoot, scope.coverage, scope.env, scope.maxSkew, scope.verifier]));
    const requestHash = await this.contract.requestHash(id);
    const domain = { name: "VeriAudit", version: "2", chainId: CHAIN_ID, verifyingContract: this.meta.address };
    const types = {
      Evidence: [
        { name: "requestId", type: "bytes32" },
        { name: "requestHash", type: "bytes32" },
        { name: "digest", type: "bytes32" },
        { name: "kind", type: "uint8" },
        { name: "scopeHash", type: "bytes32" },
        { name: "issuedAt", type: "uint64" },
        { name: "nonce", type: "uint256" },
        { name: "uri", type: "string" },
      ],
    };
    const message = {
      requestId: id,
      requestHash,
      digest,
      kind: input.kind,
      scopeHash,
      issuedAt: now,
      nonce: evidence.nonce,
      uri,
    };
    const signature = await verifier.signTypedData(domain, types, message);
    const result = await this.tx(role, "submitEvidence", (contract) => contract.submitEvidence(id, evidence, signature));
    touchTask(input.name);
    return { ...result, digest, uri, kind: input.kind, scope, issuedAt: now, nonce: evidence.nonce.toString(), signatureLength: signature.length };
  }

  async verifyRequest(name: string, role: string) {
    const id = requestIdOf(name);
    const result = await this.tx(role, "verifyRequest", (contract) => contract.verifyRequest(id));
    touchTask(name);
    return result;
  }

  async expireRequest(name: string, role: string) {
    const id = requestIdOf(name);
    return this.tx(role, "expireRequest", (contract) => contract.expireRequest(id));
  }

  async openDispute(input: { name: string; claim: string }, role: string) {
    this.assertAllowed(role, "openDispute");
    const id = requestIdOf(input.name);
    const claim = keccak256(toUtf8Bytes(input.claim));
    const result = await this.tx(role, "openDispute", (contract) => contract.openDispute(id, claim, { value: parseEther("0.01") }));
    touchTask(input.name);
    return { ...result, claim };
  }

  async advanceTime(name: string, role: string) {
    if (role !== "judge" && role !== "admin") throw new PermissionError("只有仲裁者或管理员可以推进本地测试链时间。");
    const id = requestIdOf(name);
    const dispute = await this.contract.disputes(id);
    if (dispute.challenger === ZeroAddress) throw new ChainError("当前请求还没有争议，不能推进到裁决时间。", "no_dispute", "", 409);
    const latest = await this.provider.getBlock("latest");
    const now = Number(latest?.timestamp ?? 0);
    const deadline = Number(dispute.deadline);
    if (now < deadline) {
      await this.provider.send("evm_setNextBlockTimestamp", [deadline]);
      await this.provider.send("evm_mine", []);
    }
    const block = await this.provider.getBlock("latest");
    return { advanced: true, blockNumber: block?.number ?? 0, timestamp: Number(block?.timestamp ?? 0), deadline };
  }

  async resolveDispute(input: { name: string; fault: boolean; reason: string }, role: string) {
    this.assertAllowed(role, "resolveDispute");
    const id = requestIdOf(input.name);
    const reason = keccak256(toUtf8Bytes(input.reason));
    const result = await this.tx(role, "resolveDispute", (contract) => contract.resolveDispute(id, input.fault, reason));
    touchTask(input.name);
    return { ...result, reason, fault: input.fault };
  }

  async withdraw(role: "provider" | "challenger", name: string) {
    const result = await this.tx(role, "withdraw", (contract) => contract.withdraw());
    touchTask(name);
    return result;
  }

  async setVerifier(address: string, allowed: boolean, role: string) {
    this.assertAllowed(role, "submitVerifier");
    return this.tx(role, "submitVerifier", (contract) => contract.setVerifier(address, allowed));
  }

  private async timelineFor(id: string, key: string) {
    const logs = await this.provider.getLogs({ address: this.meta.address, fromBlock: 0, toBlock: "latest" });
    const rows: Array<Record<string, unknown>> = [];
    for (const log of logs) {
      let parsed;
      try {
        parsed = this.contract.interface.parseLog(log);
      } catch {
        continue;
      }
      if (!parsed) continue;
      const first = parsed.args?.[0];
      if (typeof first !== "string") continue;
      if (first.toLowerCase() !== id.toLowerCase() && first.toLowerCase() !== key.toLowerCase()) continue;
      const block = await this.provider.getBlock(log.blockNumber);
      let actor = "";
      try {
        actor = (await this.provider.getTransactionReceipt(log.transactionHash))?.from ?? "";
      } catch {
        /* optional */
      }
      rows.push({
        event: parsed.name,
        args: plain(parsed.args),
        block: block?.number ?? log.blockNumber,
        time: formatTime(Number(block?.timestamp ?? 0)),
        timestamp: Number(block?.timestamp ?? 0),
        tx: log.transactionHash,
        actor,
      });
    }
    rows.sort((a, b) => (Number(a.block) - Number(b.block)) || String(a.tx).localeCompare(String(b.tx)));
    return rows;
  }

  async getState(name: string, modelName: string, version: number) {
    const id = requestIdOf(name);
    const key = modelKeyOf(modelName, version);
    const request = await this.contract.getRequest(id);
    const status = Number(request.status);
    if (status !== 0 && request.modelKey.toLowerCase() !== key.toLowerCase()) {
      throw new ChainError("该请求已绑定其他模型版本，请切换请求编号或模型版本。", "request_model_mismatch", "", 409);
    }
    const model = await this.contract.models(key);
    const modelPublisher = await this.contract.modelPublisher(modelIdOf(modelName));
    const pending: Record<string, string> = {};
    for (const def of ROLE_DEFS) {
      const address = await (await this.provider.getSigner(def.index)).getAddress();
      pending[def.id] = (await this.contract.pendingWithdrawals(address)).toString();
    }
    const evidence = [];
    for (const kind of [1, 2, 3]) {
      const row = await this.contract.getEvidence(id, kind);
      if (row.digest !== ZeroHash) {
        const item = plain(row) as Record<string, unknown>;
        const scope = item.scope as Record<string, unknown>;
        evidence.push({ ...item, kind: Number(item.kind), authorizedNow: Boolean(await this.contract.verifiers(String(scope.verifier))) });
      }
    }
    const dispute = await this.contract.disputes(id);
    const hasDispute = dispute.challenger !== ZeroAddress;
    const requestHash = status !== 0 ? await this.contract.requestHash(id) : null;
    const parsedRequest = plain(request) as Record<string, unknown>;
    const parsedModel = plain(model) as Record<string, unknown>;
    const latest = await this.provider.getBlock("latest");
    return {
      name,
      id,
      key,
      chainId: CHAIN_ID,
      blockNumber: latest?.number ?? 0,
      timestamp: Number(latest?.timestamp ?? 0),
      contract: this.meta.address,
      roles: await this.roles(),
      request: {
        ...parsedRequest,
        status,
        submittedAt: number(request.submittedAt),
        deadline: number(request.deadline),
      },
      requestHash,
      registered: {
        ...parsedModel,
        publisher: modelPublisher === ZeroAddress ? getAddress(model.publisher) : getAddress(model.publisher),
        active: Boolean(model.active),
        unlockAt: number(model.unlockAt),
        disputes: number(model.disputes),
        stake: model.stake.toString(),
      },
      modelFiles: readModelManifest(),
      evidence,
      dispute: hasDispute
        ? {
            challenger: getAddress(dispute.challenger),
            deadline: number(dispute.deadline),
            providerFault: Boolean(dispute.providerFault),
            reason: dispute.reason,
            open: status === 3,
          }
        : null,
      pending,
      timeline: await this.timelineFor(id, key),
      status,
      stateLabel: ["未提交", "待出证", "已核验", "争议中", "已裁决", "已过期", "待核验"][status] ?? "未知",
    };
  }

  async verification(name: string, modelName: string, version: number) {
    const state: any = await this.getState(name, modelName, version);
    const evidence = state.evidence[0] as Record<string, unknown> | undefined;
    const model = state.registered as Record<string, unknown>;
    const status = state.request.status;
    const expectedKey = state.key;
    const scope = evidence?.scope as Record<string, unknown> | undefined;
    const verifier = scope?.verifier as string | undefined;
    const issuedAt = Number(evidence?.issuedAt ?? 0);
    const submittedAt = Number(state.request.submittedAt);
    const deadline = Number(state.request.deadline);
    const nonce = evidence?.nonce ? String(evidence.nonce) : "";
    const used = verifier && nonce ? Boolean(await this.contract.used(verifier, BigInt(nonce))) : false;
    const evidenceEvent = state.timeline.find((row: any) => row.event === "EvidenceSubmitted");
    const evidenceTime = Number(evidenceEvent?.timestamp ?? 0);
    const checks = [
      {
        id: "model-version",
        title: "模型版本是否一致",
        status: status === 0 ? "unchecked" : status === 2 || status === 6 || status === 3 || status === 4 ? (state.request.modelKey.toLowerCase() === expectedKey.toLowerCase() ? "pass" : "fail") : "unchecked",
        detail: "请求快照中的 modelKey 必须等于“模型名 + 版本”生成的版本键。",
        expected: expectedKey,
        actual: String(state.request.modelKey),
        basis: "Request.modelKey / modelKeyOf(modelId, version)",
      },
      {
        id: "model-root",
        title: "模型根哈希是否一致",
        status: evidence && scope ? (String(scope.modelRoot).toLowerCase() === String(model.root).toLowerCase() ? "pass" : "fail") : "unchecked",
        detail: "证据 Scope 声明的模型根必须与链上模型版本登记的根一致。",
        expected: String(model.root),
        actual: String(scope?.modelRoot ?? "—"),
        basis: "Scope.modelRoot == Model.root",
      },
      {
        id: "signature",
        title: "证据签名是否有效",
        status: evidence ? "pass" : "unchecked",
        detail: "证据提交时由合约执行 ECDSA.recover 并验证 EIP-712 签名；原始签名不公开存储。",
        expected: "signer == scope.verifier",
        actual: evidence ? "提交时已验签通过" : "—",
        basis: "submitEvidence → ECDSA.recover(_hashTypedDataV4(envelope))",
      },
      {
        id: "verifier-auth",
        title: "验证者提交时是否获得授权",
        status: evidence ? (evidence.authorizedNow ? "pass" : "warn") : "unchecked",
        detail: "提交时由合约检查白名单；当前页面显示的是当前白名单状态，后续可能撤销。",
        expected: "verifiers[verifier] == true",
        actual: evidence ? (evidence.authorizedNow ? "当前仍授权" : "当前已撤销") : "—",
        basis: "verifiers[signer]；提交时检查",
      },
      {
        id: "request-id",
        title: "请求 ID 是否绑定",
        status: evidence ? "pass" : "unchecked",
        detail: "EIP-712 消息中的 requestId 必须是当前请求 ID，不能跨请求复用。",
        expected: state.id,
        actual: state.id,
        basis: "Evidence signature requestId",
      },
      {
        id: "commitments",
        title: "输入输出承诺是否一致",
        status: evidence ? "pass" : "unchecked",
        detail: "证据签名绑定 requestHash；requestHash 包含 inputHash 与 outputHash。",
        expected: String(state.requestHash ?? "—"),
        actual: String(state.requestHash ?? "—"),
        basis: "requestHash(id) includes inputHash/outputHash",
      },
      {
        id: "config",
        title: "推理配置是否绑定",
        status: evidence ? "pass" : "unchecked",
        detail: "configHash 在请求提交时写入，并被 requestHash 覆盖。",
        expected: String(state.request.configHash),
        actual: String(state.request.configHash),
        basis: "Request.configHash → requestHash",
      },
      {
        id: "time",
        title: "时间窗口是否满足",
        status: evidence ? (issuedAt >= submittedAt && issuedAt <= deadline && evidenceTime > 0 && evidenceTime - issuedAt <= 900 ? "pass" : "fail") : "unchecked",
        detail: "证据签发时间必须在请求提交之后、截止时间之内；提交时间与签发时间差不超过 15 分钟。",
        expected: `${formatTime(submittedAt)} → ${formatTime(deadline)}`,
        actual: evidence ? `${formatTime(issuedAt)}；提交区块 ${evidenceTime ? formatTime(evidenceTime) : "—"}` : "—",
        basis: "submitEvidence 时间窗口 + TTL",
      },
      {
        id: "nonce",
        title: "Nonce 是否有效",
        status: evidence ? (used ? "pass" : "warn") : "unchecked",
        detail: "验证者 nonce 只能使用一次；链上 used 映射在提交时置为 true。",
        expected: "used[verifier][nonce] == true",
        actual: evidence ? (used ? "已消费，未发现重放" : "未观察到已消费记录") : "—",
        basis: "used[signer][nonce]",
      },
      {
        id: "scope",
        title: "Scope 是否满足协议条件",
        status: evidence && scope ? ((Number(scope.coverage) & 1) !== 0 && Number(scope.coverage) <= 7 && Number(scope.env) > 0 && Number(scope.env) <= 7 && Number(scope.maxSkew) <= 3600 ? "pass" : "fail") : "unchecked",
        detail: "Scope 必须覆盖前向路径、环境编码合法、maxSkew 不超过 3600 秒。",
        expected: "coverage 包含前向；env ∈ 1..7；maxSkew ≤ 3600",
        actual: scope ? `coverage=${scope.coverage} · env=${scope.env} · maxSkew=${scope.maxSkew}` : "—",
        basis: "submitEvidence Scope 检查",
      },
    ];
    return {
      name,
      status,
      evidenceCount: state.evidence.length,
      checks,
      trustBoundary: "当前采用可信验证者模式：合约验证签名、请求绑定和 Scope；尚未独立证明模型真实执行，也未实现 zkML / TEE。",
      generatedAt: new Date().toISOString(),
    };
  }

  async models() {
    const logs = await this.contract.queryFilter(this.contract.filters.ModelRegistered(), 0, "latest");
    const names = knownModelNames();
    const nameById = new Map(names.map((name) => [modelIdOf(name).toLowerCase(), name]));
    const out = [];
    for (const log of logs) {
      const event = this.contract.interface.parseLog(log);
      if (!event) continue;
      const key = String(event.args.key);
      const id = String(event.args.id);
      const version = Number(event.args.version);
      const model = await this.contract.models(key);
      const name = nameById.get(id.toLowerCase()) || "未命名模型";
      out.push({
        name,
        id,
        version,
        key,
        root: String(event.args.root),
        publisher: getAddress(String(event.args.publisher)),
        active: Boolean(model.active),
        stake: model.stake.toString(),
        disputes: Number(model.disputes),
        unlockAt: Number(model.unlockAt),
        blockNumber: log.blockNumber,
        transactionHash: log.transactionHash,
      });
    }
    out.sort((a, b) => (a.name.localeCompare(b.name) || b.version - a.version));
    return {
      models: out,
      manifest: readModelManifest(),
      modelDir: path.join(RESULTS_DIR, "..", "..", "模型文件"),
      minStake: MIN_STAKE_WEI.toString(),
    };
  }

  async events(limit = 250) {
    const logs = await this.provider.getLogs({ address: this.meta.address, fromBlock: 0, toBlock: "latest" });
    const names = knownModelNames();
    const nameById = new Map(names.map((name) => [modelIdOf(name).toLowerCase(), name]));
    const out: Array<Record<string, unknown>> = [];
    for (const log of logs.slice(-limit)) {
      let parsed;
      try {
        parsed = this.contract.interface.parseLog(log);
      } catch {
        continue;
      }
      if (!parsed) continue;
      const block = await this.provider.getBlock(log.blockNumber);
      let actor = "";
      let gasUsed = "";
      try {
        const receipt = await this.provider.getTransactionReceipt(log.transactionHash);
        actor = receipt?.from ?? "";
        gasUsed = receipt?.gasUsed?.toString() ?? "";
      } catch {
        /* optional */
      }
      const args = plain(parsed.args) as Record<string, unknown>;
      const modelName = parsed.name === "ModelRegistered" ? nameById.get(String(args.id).toLowerCase()) ?? "" : "";
      out.push({
        event: parsed.name,
        args,
        block: log.blockNumber,
        time: formatTime(Number(block?.timestamp ?? 0)),
        tx: log.transactionHash,
        actor,
        gasUsed,
        modelName,
        address: log.address,
      });
    }
    return out.reverse();
  }

  async experiments() {
    return {
      source: "results/",
      generated: fs.existsSync(path.join(RESULTS_DIR, "manifest.json")) ? {
        manifest: readJson(path.join(RESULTS_DIR, "manifest.json")),
        model: readJson(MODEL_FILE),
      } : null,
      e1: parseCsv("e1_gas.csv"),
      e2: parseCsv("e2_latency.csv"),
      e2samples: parseCsv("e2_samples.csv"),
      e3: parseCsv("real/e3_detection.csv"),
      power: parseCsv("real/power.csv"),
      e4: parseCsv("e4_attack.csv"),
      e5: readJson(path.join(RESULTS_DIR, "e5_dispute.json")),
    };
  }

  async report(name: string, modelName: string, version: number) {
    const task = getTask(name);
    const state = await this.getState(name, modelName, version);
    const verification = await this.verification(name, modelName, version);
    return {
      generatedAt: new Date().toISOString(),
      task,
      state,
      verification,
      trust: [
        "哈希只证明承诺内容的一致性。",
        "验证者签名不能独立证明模型真实执行；当前采用可信验证者假设。",
        "当前仲裁机制采用可信仲裁者假设。",
        "未实现真实 zkML 或 TEE 验证。",
        "MMD 检验只说明输出分布差异；p 值不是作弊概率。",
        "批量锚定与完整审计必须分开说明。",
      ],
    };
  }

  async modelFiles() {
    const manifest = readModelManifest();
    return {
      ...manifest,
      directory: path.join(RESULTS_DIR, "..", "..", "模型文件"),
      expectedFiles: ["config.json", "generation_config.json", "merges.txt", "model.safetensors", "tokenizer.json", "tokenizer_config.json", "vocab.json"],
    };
  }

  async tasksWithStatus() {
    const rows = listTasks();
    return rows;
  }
}
