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
  getBytes,
  keccak256,
  parseEther,
  sha256,
  toUtf8Bytes,
} from "ethers";
import {
  ABI_FILE,
  CHAIN_ID,
  CONTRACT_FILE,
  MODEL_FILE,
  REPORTS_DIR,
  RESULTS_DIR,
  RPC_URL,
  ensureDataDirs,
  readJson,
  readModelManifest,
} from "./config";
import { createTask, listTasks, touchTask } from "./db";

export const ROLE_DEFS = [
  { id: "admin", label: "平台管理员 / 仲裁者", index: 0, short: "Owner", readOnly: false },
  { id: "publisher", label: "模型发布者", index: 1, short: "Publisher", readOnly: false },
  { id: "provider", label: "授权服务商", index: 2, short: "Provider", readOnly: false },
  { id: "verifier", label: "授权验证者", index: 3, short: "Verifier", readOnly: false },
  { id: "challenger", label: "挑战者", index: 4, short: "Challenger", readOnly: false },
  { id: "observer", label: "只读审计观察者", index: 5, short: "Observer", readOnly: true },
] as const;

export type RoleId = (typeof ROLE_DEFS)[number]["id"];

const WRITE_ROLES: Record<string, RoleId[]> = {
  registerModel: ["publisher"],
  setProvider: ["publisher"],
  revokeModel: ["publisher"],
  releaseStake: ["publisher"],
  submitRequest: ["provider", "publisher"],
  submitEvidence: ["verifier"],
  submitAuditReport: ["verifier"],
  verifyRequest: ["admin", "publisher", "provider", "verifier", "challenger"],
  expireRequest: ["admin", "publisher", "provider", "verifier", "challenger"],
  rejectRequest: ["admin", "verifier"],
  openDispute: ["challenger"],
  resolveDispute: ["admin"],
  refundDispute: ["admin"],
  advanceTime: ["admin"],
  setVerifier: ["admin"],
};

const ERROR_TEXT: Record<string, string> = {
  "model inactive": "模型未激活，不能提交新的请求。",
  "model exists": "该模型版本已经登记，模型标识不可覆盖或复用。",
  "bad modelId": "模型标识无效。",
  "bad root": "模型清单根无效。",
  "bad manifest": "模型清单摘要无效。",
  "bad version": "模型版本号必须大于 0。",
  "stake too low": "模型发布者质押不能低于 0.01 ETH。",
  "not publisher": "当前账户不是该模型的发布者。",
  "already inactive": "该模型已经撤销。",
  "model active": "模型仍处于激活状态，不能提取质押。",
  "dispute active": "模型仍有活跃争议，不能提取质押。",
  "bad amount": "提取金额不合法。",
  "provider not authorized": "当前账户不是模型发布者，也没有被发布者授权为服务商。",
  "behavioural report must be independent": "行为审计报告必须独立提交，不能伪装成执行证据。",
  "bad status": "当前请求状态不允许这个操作。",
  "evidence deadline passed": "已经超过证据截止时间。",
  "bad digest": "证据摘要或报告摘要无效。",
  "kind not execution proof": "v2.1 只接受 ZK(1)/TEE(2) 执行证据；行为审计请使用独立的行为报告入口。",
  "unauthorized verifier": "提交者不在验证者白名单中。",
  "not scope.verifier": "Scope 中的 verifier 与提交者不一致。",
  "coverage lacks forward": "Scope 必须至少覆盖前向执行。",
  "invalid coverage": "Scope 覆盖范围无效。",
  "kind/env mismatch": "证据类型与执行环境不匹配。",
  "scope.modelRoot mismatch": "Scope 声明的模型根与链上模型版本不一致。",
  "bad maxSkew": "Scope 最大时间偏差超出协议允许范围。",
  "bad time": "证据时间不在允许窗口内。",
  "scope.skew exceeded": "证据提交时间超出 Scope.maxSkew。",
  "evidence exists": "该请求已经有一份执行证据，不能重复提交。",
  "bad sig length": "签名长度必须为 65 字节。",
  "bad signature": "EIP-191 签名与证据绑定字段不匹配。",
  "high s": "签名中的 s 值不合法。",
  "no evidence": "当前还没有可核验的执行证据。",
  "bad report": "行为审计报告参数无效。",
  "too few samples": "行为审计报告样本量不足。",
  "bad alpha": "行为审计显著性阈值无效。",
  "audit after deadline": "行为审计报告必须在请求截止时间前提交。",
  "report exists": "该请求已经锚定过行为审计报告，不可重复覆盖。",
  "unknown request": "请求不存在。",
  "challenge pending": "尚未超过请求截止时间，不能标记拒绝。",
  "scope matches": "Scope 匹配，不能标记为拒绝。",
  "not expired yet": "尚未到请求截止时间。",
  "model stake exhausted": "模型质押不足 0.01 ETH，无法接受挑战。",
  "challenge closed": "已经超过请求挑战窗口。",
  "dispute exists": "该请求已经有争议。",
  "not disputed": "当前请求不在争议中。",
  "no dispute": "没有对应的争议记录。",
  "resolved": "该争议已经处理。",
  "arbitration closed": "已经超过仲裁窗口。",
  "no fraud report": "没有 shiftDetected=true 的行为报告，不能判服务商有责。",
  "fraud report exists": "存在 shiftDetected=true 的行为报告，不能判服务商无责。",
  "arbitration pending": "仲裁窗口尚未结束，不能退款。",
  "transfer failed": "转账失败。",
  "not owner": "只有 owner/管理员可以执行该操作。",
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

function iso(seconds: number) {
  return new Date(seconds * 1000).toISOString();
}

export function modelIdOf(name: string, version: number) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(["string", "uint32"], [name, version]));
}

export function requestIdOf(name: string) {
  return keccak256(toUtf8Bytes(name));
}

function manifestHashOf(files: Record<string, string>) {
  return keccak256(toUtf8Bytes(canonical(files)));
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

const STATUS_LABELS: Record<number, string> = {
  0: "未提交",
  1: "待出证",
  2: "声明匹配",
  3: "争议中",
  4: "已裁决",
  5: "已过期",
  6: "已退款",
  7: "已拒绝",
};

const EVENT_ACTOR_KEYS = ["publisher", "provider", "verifier", "auditor", "challenger", "submitter"];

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
    this.provider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true, cacheTimeout: -1 });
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
    const verifierAddress = getAddress(await (await this.provider.getSigner(3)).getAddress());
    const latest = await this.provider.getBlock("latest");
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
      arbiter: getAddress(await this.contract.owner()),
      minStake: (await this.contract.minStake()).toString(),
      periodSeconds: Number(await this.contract.challengePeriod()),
      now: Number(latest?.timestamp ?? 0),
      protocolVersion: "v2.1",
      signatureScheme: "EIP-191 personal_sign",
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
        /* keep raw */
      }
    }
    const text = ERROR_TEXT[reason] || (reason ? `合约拒绝：${reason}` : `链上操作失败：${candidate.shortMessage || raw || "未知错误"}`);
    return new ChainError(text, reason || "chain_error", raw, 400);
  }

  private async modelNameMap() {
    const map = new Map<string, string>();
    for (const task of listTasks()) {
      map.set(modelIdOf(task.model_name, task.version).toLowerCase(), task.model_name);
    }
    return map;
  }

  async registerModel(name: string, version: number, role: string) {
    this.assertAllowed(role, "registerModel");
    const modelId = modelIdOf(name, version);
    const existing = await this.contract.getModel(modelId);
    const manifest = readModelManifest();
    if (existing.publisher !== ZeroAddress) {
      if (existing.root.toLowerCase() !== manifest.root.toLowerCase()) {
        throw new ChainError("该模型版本已经登记，且链上根与当前模型清单不一致。", "model exists", "", 409);
      }
      return { skipped: true, modelId, root: manifest.root, version, address: this.meta.address };
    }
    const versionValue = BigInt(Date.now() % 1_000_000_000);
    void versionValue;
    const manifestHash = manifestHashOf(manifest.files);
    const result = await this.tx(role, "registerModel", (contract) =>
      contract.registerModel(modelId, manifest.root, manifestHash, version, { value: this.minStake() }),
    );
    const providerAddress = await (await this.provider.getSigner(2)).getAddress();
    await this.tx(role, "setProvider", (contract) => contract.setProvider(modelId, providerAddress, true));
    return { skipped: false, modelId, root: manifest.root, manifestHash, version, operator: providerAddress, ...result };
  }

  private minStake() {
    return parseEther("0.01");
  }

  async revokeModel(name: string, version: number, role: string) {
    this.assertAllowed(role, "revokeModel");
    return this.tx(role, "revokeModel", (contract) => contract.revokeModel(modelIdOf(name, version)));
  }

  async releaseStake(name: string, version: number, role: string) {
    this.assertAllowed(role, "releaseStake");
    const modelId = modelIdOf(name, version);
    const model = await this.contract.getModel(modelId);
    if (model.active) throw new ChainError("模型仍处于激活状态，不能提取质押。", "model active", "", 409);
    if (model.stake === 0n) throw new ChainError("当前模型没有可提取的质押。", "bad amount", "", 409);
    return this.tx(role, "releaseStake", (contract) => contract.withdrawStake(modelId, model.stake));
  }

  async submitRequest(input: { name: string; modelName: string; version: number; input: unknown; output: unknown; config: unknown }, role: string) {
    this.assertAllowed(role, "submitRequest");
    const id = requestIdOf(input.name);
    const modelId = modelIdOf(input.modelName, input.version);
    const inputHash = keccak256(toUtf8Bytes(canonical(input.input)));
    const outputHash = keccak256(toUtf8Bytes(canonical(input.output)));
    const result = await this.tx(role, "submitRequest", (contract) => contract.submitRequest(id, modelId, inputHash, outputHash));
    const request = await this.contract.getRequest(id);
    const requestHash = this.requestFingerprint(id, request);
    touchTask(input.name);
    return {
      ...result,
      id,
      modelId,
      requestHash,
      inputHash,
      outputHash,
      inputText: canonical(input.input),
      outputText: canonical(input.output),
      configText: canonical(input.config),
      protocolVersion: "v2.1",
    };
  }

  private requestFingerprint(id: string, request: any) {
    return keccak256(
      AbiCoder.defaultAbiCoder().encode(
        ["bytes32", "bytes32", "bytes32", "bytes32", "address", "uint64", "uint64"],
        [id, request.modelId, request.inputHash, request.outputHash, request.provider, request.submittedAt, request.deadline],
      ),
    );
  }

  async submitEvidence(input: { name: string; modelName: string; version: number; kind: number; report: string; invalid?: boolean }, role: string) {
    this.assertAllowed(role, "submitEvidence");
    if (![1, 2].includes(Number(input.kind))) {
      throw new ChainError("v2.1 的行为审计报告必须通过独立入口提交，不能作为执行证据。", "kind not execution proof", "", 400);
    }
    const id = requestIdOf(input.name);
    const request = await this.contract.getRequest(id);
    if (Number(request.status) === 0) throw new ChainError("请求尚未提交，不能出证。", "unknown request", "", 409);
    const verifier = await this.signer(role);
    const verifierAddress = await verifier.getAddress();
    const model = await this.contract.getModel(request.modelId);
    const digest = sha256(toUtf8Bytes(input.report));
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(REPORTS_DIR, `${digest}.json`), input.report, "utf8");
    const kind = Number(input.kind);
    const scope = {
      modelRoot: input.invalid ? ZeroHash : model.root,
      coverage: 3,
      env: kind === 1 ? 4 : 2,
      maxSkew: 3600,
      verifier: verifierAddress,
    };
    const binding = await this.contract.evidenceBindingHash(id, digest, kind, scope);
    const signature = await verifier.signMessage(getBytes(binding));
    const result = await this.tx(role, "submitEvidence", (contract) => contract.submitEvidence(id, digest, kind, scope, signature));
    touchTask(input.name);
    return { ...result, digest, kind, scope, signatureLength: signature.length, protocolVersion: "v2.1" };
  }

  async submitAuditReport(input: { name: string; report: string; reportDigest?: string; nSamples: number; alphaBps: number; shiftDetected: boolean }, role: string) {
    this.assertAllowed(role, "submitAuditReport");
    const id = requestIdOf(input.name);
    const verifier = await this.signer(role);
    const digest = input.reportDigest || keccak256(toUtf8Bytes(input.report || canonical({})));
    if (input.report) {
      fs.mkdirSync(REPORTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(REPORTS_DIR, `${digest}.json`), input.report, "utf8");
    }
    const nSamples = Number(input.nSamples || 25);
    const alphaBps = Number(input.alphaBps || 100);
    const binding = await this.contract.auditReportBindingHash(id, digest, nSamples, alphaBps, Boolean(input.shiftDetected));
    const signature = await verifier.signMessage(getBytes(binding));
    const result = await this.tx(role, "submitAuditReport", (contract) =>
      contract.submitAuditReport(id, digest, nSamples, alphaBps, Boolean(input.shiftDetected), signature),
    );
    touchTask(input.name);
    return { ...result, digest, nSamples, alphaBps, shiftDetected: Boolean(input.shiftDetected), protocolVersion: "v2.1" };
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

  async rejectRequest(name: string, role: string) {
    const id = requestIdOf(name);
    return this.tx(role, "rejectRequest", (contract) => contract.rejectRequest(id));
  }

  async openDispute(input: { name: string; claim: string }, role: string) {
    this.assertAllowed(role, "openDispute");
    const id = requestIdOf(input.name);
    const result = await this.tx(role, "openDispute", (contract) => contract.openDispute(id, { value: parseEther("0.01") }));
    touchTask(input.name);
    return { ...result, claim: input.claim, stake: "0.01 ETH" };
  }

  async advanceTime(name: string, role: string) {
    if (role !== "admin") throw new PermissionError("只有管理员/仲裁者可以推进本地测试链时间。");
    const id = requestIdOf(name);
    const dispute = await this.contract.getDispute(id);
    if (dispute.challenger === ZeroAddress) throw new ChainError("当前请求还没有争议，不能推进到裁决时间。", "no dispute", "", 409);
    const latest = await this.provider.getBlock("latest");
    const now = Number(latest?.timestamp ?? 0);
    const deadline = Number(dispute.deadline);
    // The resolve transaction is mined in the next block. If we moved the
    // latest block all the way to `deadline`, that next block would be
    // deadline + 1 and the contract's `block.timestamp <= d.deadline` check
    // would reject it. Stop one second before the deadline so the resolve
    // transaction lands exactly at the deadline.
    const target = Math.max(now, deadline - 1);
    if (now < target) {
      await this.provider.send("evm_setNextBlockTimestamp", [target]);
      await this.provider.send("evm_mine", []);
    }
    const block = await this.provider.getBlock("latest");
    return { advanced: true, blockNumber: block?.number ?? 0, timestamp: Number(block?.timestamp ?? 0), deadline, remaining: Math.max(0, deadline - Number(block?.timestamp ?? 0)) };
  }

  async resolveDispute(input: { name: string; fault: boolean; reason: string }, role: string) {
    this.assertAllowed(role, "resolveDispute");
    const id = requestIdOf(input.name);
    const result = await this.tx(role, "resolveDispute", (contract) => contract.resolveDispute(id, input.fault));
    touchTask(input.name);
    return { ...result, reason: input.reason, fault: input.fault, protocolVersion: "v2.1", payoutMode: "direct" };
  }

  async refundDispute(name: string, role: string) {
    this.assertAllowed(role, "refundDispute");
    const id = requestIdOf(name);
    const dispute = await this.contract.getDispute(id);
    const latest = await this.provider.getBlock("latest");
    const now = Number(latest?.timestamp ?? 0);
    const deadline = Number(dispute.deadline);
    // refundDispute requires block.timestamp > deadline. If the UI advanced to
    // one second before the deadline, move the chain past it first.
    if (now <= deadline) {
      await this.provider.send("evm_setNextBlockTimestamp", [deadline + 1]);
      await this.provider.send("evm_mine", []);
    }
    const result = await this.tx(role, "refundDispute", (contract) => contract.refundDispute(id));
    touchTask(name);
    return result;
  }

  async setVerifier(address: string, allowed: boolean, role: string) {
    this.assertAllowed(role, "setVerifier");
    return this.tx(role, "setVerifier", (contract) => contract.setVerifier(address, allowed));
  }

  private async eventRows(limit = 300) {
    const logs = await this.provider.getLogs({ address: this.meta.address, fromBlock: 0, toBlock: "latest" });
    const rows: Array<Record<string, unknown>> = [];
    const names = await this.modelNameMap();
    for (const log of logs.slice(-limit)) {
      let parsed;
      try {
        parsed = this.contract.interface.parseLog(log);
      } catch {
        continue;
      }
      if (!parsed) continue;
      const args = plain(parsed.args) as Record<string, unknown>;
      const block = await this.provider.getBlock(log.blockNumber);
      const actorKey = EVENT_ACTOR_KEYS.find((key) => typeof args[key] === "string");
      const modelName = args.modelId ? names.get(String(args.modelId).toLowerCase()) : undefined;
      rows.push({
        event: parsed.name,
        args,
        block: log.blockNumber,
        time: iso(Number(block?.timestamp ?? 0)),
        timestamp: Number(block?.timestamp ?? 0),
        tx: log.transactionHash,
        actor: actorKey ? args[actorKey] : "",
        modelName,
        address: log.address,
      });
    }
    return rows;
  }

  private async timelineFor(id: string, modelId: string) {
    const logs = await this.eventRows(1000);
    return logs.filter((row) => {
      const args = row.args as Record<string, unknown>;
      return String(args.requestId ?? "").toLowerCase() === id.toLowerCase() || String(args.modelId ?? "").toLowerCase() === modelId.toLowerCase();
    });
  }

  async getState(name: string, modelName: string, version: number) {
    const id = requestIdOf(name);
    const modelId = modelIdOf(modelName, version);
    const [request, model, evidence, auditReport, dispute, latest] = await Promise.all([
      this.contract.getRequest(id),
      this.contract.getModel(modelId),
      this.contract.getEvidence(id),
      this.contract.getAuditReport(id),
      this.contract.getDispute(id),
      this.provider.getBlock("latest"),
    ]);
    const manifest = readModelManifest();
    const modelKey = modelId;
    const status = Number(request.status);
    const requestHash = status === 0 ? null : this.requestFingerprint(id, request);
    const evidenceArray = evidence.exists
      ? [{
          digest: evidence.digest,
          kind: Number(evidence.kind),
          scope: {
            modelRoot: evidence.scope.modelRoot,
            coverage: Number(evidence.scope.coverage),
            env: Number(evidence.scope.env),
            maxSkew: Number(evidence.scope.maxSkew),
            verifier: evidence.scope.verifier,
          },
          issuedAt: Number(evidence.submittedAt),
          nonce: "",
          uri: `reports/${evidence.digest}.json`,
          authorizedNow: Boolean(await this.contract.verifiers(evidence.scope.verifier)),
          submitter: evidence.submitter,
        }]
      : [];
    const disputeInfo = dispute.challenger !== ZeroAddress
      ? {
          challenger: dispute.challenger,
          deadline: Number(dispute.deadline),
          providerFault: Boolean(dispute.providerFault),
          reason: auditReport.exists ? auditReport.digest : "",
          open: !dispute.resolved,
          resolved: Boolean(dispute.resolved),
          stake: dispute.stake.toString(),
          reportDigest: dispute.reportDigest,
          reporter: dispute.reporter,
        }
      : null;
    return {
      name,
      id,
      key: modelKey,
      protocolVersion: "v2.1",
      chainId: CHAIN_ID,
      blockNumber: latest?.number ?? 0,
      timestamp: Number(latest?.timestamp ?? 0),
      contract: this.meta.address,
      roles: await this.roles(),
      request: {
        modelKey,
        inputHash: request.inputHash,
        outputHash: request.outputHash,
        configHash: ZeroHash,
        provider: request.provider,
        submittedAt: Number(request.submittedAt),
        status,
        deadline: Number(request.deadline),
      },
      requestHash,
      registered: {
        root: model.root,
        publisher: model.publisher,
        active: Boolean(model.active),
        unlockAt: 0,
        stake: model.stake.toString(),
        disputes: Number(await this.contract.activeDisputes(modelId)),
        manifestHash: model.manifestHash,
        version: Number(model.version),
        registeredAt: Number(model.registeredAt),
      },
      modelFiles: manifest,
      evidence: evidenceArray,
      auditReport: auditReport.exists
        ? {
            digest: auditReport.digest,
            modelId: auditReport.modelId,
            modelRoot: auditReport.modelRoot,
            auditor: auditReport.auditor,
            submittedAt: Number(auditReport.submittedAt),
            nSamples: Number(auditReport.nSamples),
            alphaBps: Number(auditReport.alphaBps),
            shiftDetected: Boolean(auditReport.shiftDetected),
            exists: true,
          }
        : null,
      dispute: disputeInfo,
      pending: { admin: "0", publisher: "0", provider: "0", verifier: "0", challenger: "0", observer: "0" },
      timeline: await this.timelineFor(id, modelId),
      status,
      stateLabel: STATUS_LABELS[status] || "未知状态",
    };
  }

  async verification(name: string, modelName: string, version: number) {
    const id = requestIdOf(name);
    const modelId = modelIdOf(modelName, version);
    const [request, model, evidence, auditReport, scopeReason, latest] = await Promise.all([
      this.contract.getRequest(id),
      this.contract.getModel(modelId),
      this.contract.getEvidence(id),
      this.contract.getAuditReport(id),
      this.contract.checkScope(id),
      this.provider.getBlock("latest"),
    ]);
    const checks: Array<Record<string, unknown>> = [];
    const push = (id: string, title: string, status: string, detail: string, expected: string, actual: string, basis: string) =>
      checks.push({ id, title, status, detail, expected, actual, basis });
    push("request", "请求已上链", Number(request.status) === 0 ? "fail" : "pass", "v2.1 请求记录存在；请求绑定模型、输入输出与 provider。", "status != None", `status = ${Number(request.status)}`, "RequestSubmitted / getRequest");
    push("model", "模型版本可识别", model.publisher === ZeroAddress ? "fail" : "pass", "模型根用于约束 Scope，撤销模型不会删除历史根。", "publisher != 0", `publisher = ${model.publisher}`, "getModel");
    push("evidence", "执行证据已提交", evidence.exists ? "pass" : "fail", "v2.1 每个请求只接受一份执行证据（kind=1/2）。", "evidence.exists = true", `exists = ${Boolean(evidence.exists)}`, "getEvidence");
    push("kind", "证据类型是执行证据", [1, 2].includes(Number(evidence.kind)) && evidence.exists ? "pass" : "fail", "行为审计报告不能把单个请求变成 Verified。", "kind ∈ {1,2}", `kind = ${Number(evidence.kind)}`, "submitEvidence / verifyRequest");
    push("binding", "EIP-191 绑定字段", evidence.exists ? "pass" : "unchecked", "签名绑定 chainId、contract、requestId、modelId/root、input/output、provider、kind 与 Scope。", "个人签名恢复成功", evidence.exists ? "合约已接受签名" : "无证据", "VeriAudit._recover");
    push("scope", "Scope 声明域", String(scopeReason) === "" ? "pass" : "fail", String(scopeReason) === "" ? "checkScope 返回空串，声明域通过。" : String(scopeReason), "checkScope() == ''", String(scopeReason || "''"), "checkScope");
    push("provider", "provider 授权", request.provider === model.publisher || (await this.contract.providers(request.modelId, request.provider)) ? "pass" : "fail", "发布者本人或发布者授权的 provider 才能提交请求。", "provider authorized", `provider = ${request.provider}`, "providers[modelId][provider]");
    push("verifier", "验证者白名单", evidence.exists ? (await this.contract.verifiers(evidence.submitter) ? "pass" : "claim") : "unchecked", "v2.1 在提交证据时检查白名单；当前撤权不影响已合法提交的证据。", "提交时 authorize", `submitter = ${evidence.exists ? evidence.submitter : "—"}`, "verifiers[address]");
    push("time", "提交时间窗口", evidence.exists ? "pass" : "unchecked", "证据须在请求 deadline 前提交且不超过 Scope.maxSkew；合约已校验。", "submittedAt ≤ deadline", `submittedAt = ${Number(evidence.submittedAt)}`, "submitEvidence");
    push("audit", "行为审计报告", auditReport.exists ? (auditReport.shiftDetected ? "warn" : "pass") : "claim", auditReport.exists ? `已锚定报告；shiftDetected=${Boolean(auditReport.shiftDetected)}，仅用于争议。` : "尚未锚定行为报告；不影响执行证据核验。", "可选锚定", `exists = ${Boolean(auditReport.exists)}`, "AuditReport");
    void latest;
    return {
      name,
      status: Number(request.status),
      evidenceCount: evidence.exists ? 1 : 0,
      checks,
      trustBoundary: "v2.1 核验的是 EIP-191 绑定与 Scope/白名单规则；不包含真实 zkML 证明器或真实 TEE 硬件。行为审计是分布级证据，不能单独使单请求 Verified；仲裁者仍为 owner。",
      generatedAt: new Date().toISOString(),
    };
  }

  async report(name: string, modelName: string, version: number) {
    const state = await this.getState(name, modelName, version);
    const verification = await this.verification(name, modelName, version);
    return {
      generatedAt: new Date().toISOString(),
      task: listTasks().find((task) => task.id === name) ?? null,
      state,
      verification,
      trust: [
        "v2.1 主协议：EIP-191 personal_sign、白名单 verifier、Scope 绑定。",
        "执行证据只接受 ZK(1)/TEE(2)；行为 MMD 报告独立锚定，只用于争议。",
        "不包含真实 zkML 证明器或真实 TEE 硬件；TEE/审计结果是协议级或模型级证据。",
        "仲裁者仍为 owner；多签/陪审未实现。",
      ],
    };
  }

  async models() {
    const names = await this.modelNameMap();
    const logs = await this.provider.getLogs({ address: this.meta.address, fromBlock: 0, toBlock: "latest" });
    const rows: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    for (const log of logs) {
      let parsed;
      try {
        parsed = this.contract.interface.parseLog(log);
      } catch {
        continue;
      }
      if (!parsed) continue;
      if (parsed.name !== "ModelRegistered") continue;
      const modelId = String(parsed.args.modelId);
      if (seen.has(modelId.toLowerCase())) continue;
      seen.add(modelId.toLowerCase());
      const model = await this.contract.getModel(modelId);
      const block = await this.provider.getBlock(log.blockNumber);
      rows.push({
        name: names.get(modelId.toLowerCase()) || `model-${modelId.slice(2, 10)}`,
        id: modelId,
        version: Number(model.version),
        key: modelId,
        root: model.root,
        manifestHash: model.manifestHash,
        publisher: model.publisher,
        active: Boolean(model.active),
        stake: model.stake.toString(),
        disputes: Number(await this.contract.activeDisputes(modelId)),
        unlockAt: 0,
        blockNumber: log.blockNumber,
        transactionHash: log.transactionHash,
        registeredAt: Number(block?.timestamp ?? 0),
      });
    }
    rows.sort((a, b) => Number(b.version) - Number(a.version));
    return { models: rows, manifest: readModelManifest(), modelDir: path.join(RESULTS_DIR, "..", "模型文件"), minStake: (await this.contract.minStake()).toString(), protocolVersion: "v2.1" };
  }

  async events(limit = 250) {
    return this.eventRows(limit);
  }

  async experiments() {
    const readJsonFile = (file: string, fallback: unknown) => {
      try { return JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, file), "utf8")); } catch { return fallback; }
    };
    const e3 = readJsonFile("e3_detection.json", null);
    return {
      source: "v2.1 real experiment files",
      generated: null,
      e1: parseCsv("e1_gas.csv"),
      e2: parseCsv("e2_latency.csv"),
      e2samples: [],
      e3: parseCsv("e3_detection.csv"),
      e3json: e3,
      power: [],
      e4: parseCsv("e4_attack.csv"),
      e5: readJsonFile("e5_dispute.json", []),
    };
  }

  async modelFiles() {
    const manifest = readModelManifest();
    return { ...manifest, directory: path.join(RESULTS_DIR, "..", "模型文件"), expectedFiles: Object.keys(manifest.files) };
  }

  async runDemo(scenario: string) {
    if (!["normal", "abnormal", "dispute"].includes(scenario)) throw new ChainError("未知演示场景。", "bad_scenario", "", 400);
    const suffix = Date.now().toString(36).slice(-6);
    const taskId = `demo-${scenario}-${suffix}`;
    const models = (await this.models()).models as Array<{ name: string; version: number }>;
    const version = Math.max(0, ...models.filter((item) => item.name === "qwen3-0.6b").map((item) => Number(item.version))) + 1;
    const title = scenario === "normal" ? "v2.1 正常推理审计" : scenario === "abnormal" ? "v2.1 异常证据拦截" : "v2.1 争议仲裁与直接结算";
    createTask({ id: taskId, title, modelName: "qwen3-0.6b", version, source: "demo" });
    const steps: Array<{ title: string; detail: string }> = [];
    await this.registerModel("qwen3-0.6b", version, "publisher");
    steps.push({ title: "登记模型", detail: `v2.1 modelId 已注册，root/manifestHash 与 0.01 ETH 质押已上链；服务商已授权。` });
    await this.submitRequest({
      name: taskId,
      modelName: "qwen3-0.6b",
      version,
      input: { user: "请说明本次推理的模型版本与执行边界。" },
      output: "这是教学演示输出；不是真实模型服务响应。",
      config: { demo: true },
    }, "provider");
    steps.push({ title: "提交请求", detail: "provider 提交请求；链上记录 modelId、inputHash、outputHash 与 deadline。" });

    const executionReport = JSON.stringify({ schema: "veriaudit.execution.v2.1", scenario, source: "demo", limitations: "协议级教学演示，不是真实 TEE 硬件" });
    if (scenario === "abnormal") {
      try {
        await this.submitEvidence({ name: taskId, modelName: "qwen3-0.6b", version, kind: 2, report: executionReport, invalid: true }, "verifier");
      } catch {
        steps.push({ title: "异常证据被拒", detail: "故意写入错误的 Scope.modelRoot；合约以 root mismatch 拒绝，请求状态没有被污染。" });
      }
    }
    await this.submitEvidence({ name: taskId, modelName: "qwen3-0.6b", version, kind: 2, report: executionReport }, "verifier");
    steps.push({ title: "提交执行证据", detail: "验证者使用 EIP-191 绑定请求、模型根、kind 与 Scope，写入一份 TEE 执行证据。" });
    await this.verifyRequest(taskId, "verifier");
    steps.push({ title: "联合核验", detail: "合约 checkScope 通过，请求进入“声明匹配”（Verified）。" });
    const auditReport = JSON.stringify({
      schema: "veriaudit.audit.v1",
      scenario,
      shiftDetected: scenario === "dispute",
      source: "demo",
      limitations: "行为审计是分布级证据；只用于争议，不能单独使请求 Verified。",
    });
    await this.submitAuditReport({ name: taskId, report: auditReport, nSamples: 25, alphaBps: 100, shiftDetected: scenario === "dispute" }, "verifier");
    steps.push({ title: "锚定行为报告", detail: scenario === "dispute" ? "shiftDetected=true 的行为报告独立锚定，作为 owner 判有责的依据。" : "行为报告独立锚定；它不改变执行证据状态。" });
    if (scenario === "dispute") {
      await this.openDispute({ name: taskId, claim: "演示：行为报告检出偏移" }, "challenger");
      steps.push({ title: "发起挑战", detail: "挑战者质押 0.01 ETH；争议进入 1 小时仲裁期。" });
      await this.advanceTime(taskId, "admin");
      steps.push({ title: "推进仲裁期", detail: "本地测试链推进到仲裁截止前 1 秒（仅本地演示）。" });
      await this.resolveDispute({ name: taskId, fault: true, reason: "演示：行为报告 shiftDetected=true" }, "admin");
      steps.push({ title: "owner 裁决", detail: "服务商有责：质押减半；挑战者获得挑战金加罚没金额，直接转账。" });
    }
    touchTask(taskId);
    const state = await this.getState(taskId, "qwen3-0.6b", version);
    return { taskId, version, scenario, status: state.status, stateLabel: state.stateLabel, steps, auditShiftDetected: scenario === "dispute" };
  }

  async tasksWithStatus() {
    const tasks = listTasks();
    return Promise.all(tasks.map(async (task) => {
      const state = await this.getState(task.id, task.model_name, task.version);
      return { ...task, status: state.status, stateLabel: state.stateLabel };
    }));
  }
}
