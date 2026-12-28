"use strict";

/**
 * Streamlit 工作台的 Node 后端入口。
 *
 * 用法由 Python 设置 VERIAUDIT_ACTION，例如：
 *   VERIAUDIT_ACTION={"action":"setup"}
 *   VERIAUDIT_ACTION={"action":"set_route","route":"B"}
 *   VERIAUDIT_ACTION={"action":"chat","message":"你好"}
 *
 * 通过 Hardhat localhost 网络执行，stdout 最后一行输出
 * VERIAUDIT_RESULT={...}，供 Streamlit 解析。
 */

const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { spawn } = require("child_process");
const hre = require("hardhat");
const z = require("../zk/linearProof");
const { TOKEN_LIMIT, respond: respondToy } = require("../zk/chatModels");
const {
  buildQwenSliceModel,
  buildSubstituteSliceModel,
} = require("../zk/qwenSliceFixtures");

const { ethers } = hre;
const RESULT_PREFIX = "VERIAUDIT_RESULT=";
const BASE = path.join(__dirname, "..");
const STATE_DIR = path.join(BASE, ".workbench");
const STATE_PATH = path.join(STATE_DIR, "state.json");
const META_PATH = path.join(BASE, "experiments", "contract.json");
const MODEL_STAKE = ethers.parseEther("0.01");
const PROVIDER_STAKE = ethers.parseEther("1");
const CHALLENGE_STAKE = ethers.parseEther("0.01");

const STATUS = {
  0: "未登记",
  1: "请求已提交",
  2: "输出与证明摘要已提交",
  3: "公开证明验证通过",
  4: "公开证明验证未通过",
  5: "争议中",
  6: "争议已裁决",
  7: "已过期",
  8: "挑战期后已确认",
};

function asBytes32(value) {
  return `0x${String(value).replace(/^0x/, "")}`;
}

function readState() {
  if (!fs.existsSync(STATE_PATH)) return null;
  return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
}

function writeState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

async function getContract() {
  if (!fs.existsSync(META_PATH)) {
    throw new Error("尚未部署合约，请先运行 npm run deploy");
  }
  const meta = JSON.parse(fs.readFileSync(META_PATH, "utf8"));
  return {
    meta,
    contract: await ethers.getContractAt("VeriAudit", meta.address),
  };
}

async function send(txPromise) {
  const tx = await txPromise;
  const receipt = await tx.wait();
  return {
    hash: receipt.hash,
    gas: receipt.gasUsed.toString(),
  };
}

function runQwenRuntime(args) {
  const python = process.env.PYTHON || "python";
  return new Promise((resolve, reject) => {
    // 必须异步启动：加载 Qwen 需要几十秒，spawnSync 会阻塞当前事件循环，
    // 导致 ethers 的 keep-alive RPC 连接在模型加载期间失效并触发 ECONNRESET。
    const child = spawn(
      python,
      ["-X", "utf8", path.join(__dirname, "qwen_runtime.py"), ...args],
      {
        cwd: BASE,
        env: {
          ...process.env,
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 240000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error("Qwen runtime 运行超过 240 秒"));
        return;
      }
      const prefix = "QWEN_RESULT=";
      const line = stdout
        .split(/\r?\n/)
        .reverse()
        .find((item) => item.startsWith(prefix));
      if (line) {
        let result;
        try {
          result = JSON.parse(line.slice(prefix.length));
        } catch (error) {
          reject(new Error(`Qwen runtime 返回结果无法解析：${error.message}`));
          return;
        }
        if (result.ok) {
          resolve(result);
        } else {
          reject(new Error(result.error || "Qwen runtime failed"));
        }
        return;
      }
      if (code !== 0) {
        const detail = `${stderr}\n${stdout}`.trim();
        reject(
          new Error(detail.slice(-4000) || `Qwen runtime failed (exit ${code})`)
        );
        return;
      }
      reject(new Error("Qwen runtime 未返回 QWEN_RESULT"));
    });
  });
}

async function inspectQwen() {
  return runQwenRuntime(["--inspect"]);
}

async function chatWithQwen(message) {
  return runQwenRuntime(["--message", message]);
}

async function setup() {
  const { meta, contract } = await getContract();
  const [
    owner,
    publisher,
    provider,
    requester,
    verifier,
    arbitrator,
    challenger,
  ] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  const qwenSpec = await inspectQwen();
  const qwenBuilt = buildQwenSliceModel(qwenSpec.weights);
  const substituteBuilt = buildSubstituteSliceModel();
  const fixtures = {
    A: {
      label: "Qwen3-0.6B 局部算子",
      description:
        "真实 Qwen3-0.6B 第 0 层 MLP gate_proj 的 8×8 权重切片承诺",
      publicModel: qwenBuilt.publicModel,
    },
    B: {
      label: "模型 B · 替换路由",
      description: "用于模拟服务商调包的非 Qwen 对话替身",
      publicModel: substituteBuilt.publicModel,
    },
  };
  const setupSteps = [];
  const modelsDir = path.join(STATE_DIR, "models");
  fs.mkdirSync(modelsDir, { recursive: true });
  let chainWasReset = false;

  if (!(await contract.verifiers(verifier.address))) {
    await send(contract.connect(owner).setVerifier(verifier.address, true));
  }
  if (!(await contract.arbitrators(arbitrator.address))) {
    await send(contract.connect(owner).setArbitrator(arbitrator.address, true));
  }

  const minProviderStake = await contract.minProviderStake();
  let providerStake = await contract.providerStake(provider.address);
  if (providerStake < minProviderStake) {
    const topUp = PROVIDER_STAKE > minProviderStake ? PROVIDER_STAKE : minProviderStake;
    const receipt = await send(
      contract.connect(provider).registerProvider({ value: topUp })
    );
    setupSteps.push({
      title: "服务商登记质押",
      status: "pass",
      detail: `${ethers.formatEther(topUp)} ETH 服务商保证金`,
      tx: receipt,
    });
    providerStake = await contract.providerStake(provider.address);
  }

  const models = {};
  for (const key of ["A", "B"]) {
    const fixture = fixtures[key];
    const modelRoot = asBytes32(fixture.publicModel.modelRoot);
    const manifestHash = ethers.id(`workbench:model:${key}:manifest:v1`);
    const proofSystem = ethers.id(z.SYSTEM_ID);
    const verificationKeyDigest = modelRoot;
    const modelFile = path.join(modelsDir, `${key}.json`);
    fs.writeFileSync(
      modelFile,
      JSON.stringify(fixture.publicModel, null, 2)
    );
    const artifactURI = pathToFileURL(modelFile).href;
    const modelId = await contract.deriveModelId(
      publisher.address,
      modelRoot,
      manifestHash,
      proofSystem,
      verificationKeyDigest,
      1
    );
    const existing = await contract.getModel(modelId);
    if (existing.publisher === ethers.ZeroAddress) {
      // 同一个合约地址在重启后的新链上会重新部署；此时旧对话不能沿用。
      chainWasReset = true;
      const receipt = await send(
        contract
          .connect(publisher)
          .registerModel(
            modelId,
            modelRoot,
            manifestHash,
            proofSystem,
            verificationKeyDigest,
            1,
            artifactURI,
            { value: MODEL_STAKE }
          )
      );
      setupSteps.push({
        title: `登记${fixture.label}`,
        status: "pass",
        detail: `模型承诺 ${modelRoot}`,
        tx: receipt,
      });
    }
    models[key] = {
      key,
      label: fixture.label,
      description: fixture.description,
      modelId,
      root: modelRoot,
      proofSystem,
      manifestHash,
      verificationKeyDigest,
      artifactURI,
    };
  }

  const previous = readState();
  const sameDeployment =
    previous &&
    previous.version === 4 &&
    previous.contractAddress.toLowerCase() === meta.address.toLowerCase() &&
    !chainWasReset;
  const state = {
    version: 4,
    contractAddress: meta.address,
    chainId,
    accounts: {
      owner: owner.address,
      publisher: publisher.address,
      provider: provider.address,
      requester: requester.address,
      verifier: verifier.address,
      arbitrator: arbitrator.address,
      challenger: challenger.address,
    },
    models,
    qwen: {
      modelPath: qwenSpec.modelPath,
      weightKey: qwenSpec.weightKey,
      fullTensorShape: qwenSpec.fullTensorShape,
      slice: qwenSpec.slice,
      quantization: qwenSpec.quantization,
    },
    route: sameDeployment ? previous.route || "A" : "A",
    runs: sameDeployment ? previous.runs || [] : [],
    updatedAt: new Date().toISOString(),
  };
  writeState(state);

  return {
    ok: true,
    action: "setup",
    contractAddress: meta.address,
    chainId,
    models,
    providerStake: ethers.formatEther(await contract.providerStake(provider.address)),
    steps: setupSteps,
    state,
  };
}

async function run(actualKey, message = "请验证这次推理") {
  if (!["A", "B"].includes(actualKey)) {
    throw new Error("actual 必须是 A 或 B");
  }
  const { meta, contract } = await getContract();
  const state = readState();
  if (
    !state ||
    state.contractAddress.toLowerCase() !== meta.address.toLowerCase()
  ) {
    throw new Error("请先初始化模型 A 和模型 B");
  }
  const promisedKey = "A";
  let promised;
  let actual;
  let inputVector;
  let responseText;
  let userMeta;
  let qwenChat = null;
  if (actualKey === "A") {
    qwenChat = await chatWithQwen(message);
    promised = buildQwenSliceModel(qwenChat.weights);
    actual = promised;
    inputVector = qwenChat.inputSlice;
    responseText = qwenChat.response;
    userMeta = {
      original: message,
      usedTokens: qwenChat.usedMessage,
      originalTokenCount: qwenChat.originalTokenCount,
      usedTokenCount: qwenChat.usedTokenCount,
      truncated: qwenChat.truncated,
      tokenLimit: qwenChat.tokenLimit,
      category: "Qwen3-0.6B 实际激活切片",
    };
  } else {
    promised = buildQwenSliceModel((await inspectQwen()).weights);
    actual = buildSubstituteSliceModel();
    inputVector = [257, -131, 389, -77, 613, -211, 47, -503];
    const toy = respondToy("B", message);
    responseText = toy.text;
    userMeta = {
      original: message,
      usedTokens: toy.prompt.tokens.join(""),
      originalTokenCount: toy.prompt.originalTokenCount,
      usedTokenCount: toy.prompt.tokens.length,
      truncated: toy.prompt.truncated,
      tokenLimit: TOKEN_LIMIT,
      category: "调包替身路由（未运行 Qwen）",
    };
  }
  const promisedRecord = state.models[promisedKey];
  const actualRecord = state.models[actualKey];
  const [
    owner,
    publisher,
    provider,
    requester,
    verifier,
    arbitrator,
    challenger,
  ] = await ethers.getSigners();

  const inputHash = asBytes32(
    z.hashCanonical(
      {
        usedMessage: userMeta.usedTokens,
        features: inputVector,
      },
      "VeriAudit/chat-input/v1"
    )
  );
  const configHash = asBytes32(
    z.configDigest({
      chatRuntime: actualKey === "A" ? "Qwen3-0.6B" : "substitute-route",
      tokenizer:
        actualKey === "A" ? "Qwen3 tokenizer" : "veriaudit-char-word-v1",
      tokenLimit: TOKEN_LIMIT,
      maxOutputTokens: actualKey === "A" ? 24 : 8,
      localProofTensor:
        "model.layers.0.mlp.gate_proj.weight[0:8,0:8]",
      temperature: 0,
    })
  );
  const nonce = ethers.hexlify(ethers.randomBytes(32));
  const requestId = await contract.deriveRequestId(
    requester.address,
    provider.address,
    promisedRecord.modelId,
    inputHash,
    configHash,
    nonce
  );
  const steps = [];
  const minProviderStake = await contract.minProviderStake();
  if ((await contract.providerStake(provider.address)) < minProviderStake) {
    const topUpReceipt = await send(
      contract.connect(provider).addProviderStake({ value: PROVIDER_STAKE })
    );
    steps.push({
      title: "补充服务商质押",
      status: "pass",
      detail: `${ethers.formatEther(PROVIDER_STAKE)} ETH 自动补充，保证演示可继续`,
      tx: topUpReceipt,
    });
  }
  const providerStakeBefore = await contract.providerStake(provider.address);

  const requestReceipt = await send(
    contract
      .connect(requester)
      .createRequest(
        requestId,
        promisedRecord.modelId,
        inputHash,
        configHash,
        nonce,
        provider.address
      )
  );
  steps.push({
    title: "用户发起请求",
    status: "pass",
    detail: "请求承诺模型 A；模型、输入、配置和 nonce 共同派生 requestId",
    tx: requestReceipt,
  });

  const context = {
    chainId: state.chainId,
    verifyingContract: meta.address,
    requestId,
    modelId: promisedRecord.modelId,
    modelRoot: promisedRecord.root,
    nonce,
    configHash,
  };

  // 故意让 B 使用 A 的公开承诺和请求上下文生成“冒充”证明。
  // 正确用例的 actual 与 promised 相同。
  const artifact = z.proveInference(
    actual.witness,
    promised.publicModel,
    context,
    inputVector
  );
  steps.push({
    title:
      actualKey === promisedKey
        ? "运行真实 Qwen3-0.6B 并证明局部算子"
        : "运行调包替身路由并伪造 Qwen 局部证明",
    status: actualKey === promisedKey ? "pass" : "warn",
    detail: `AI 回答：“${responseText}”；证明算子输出 [${artifact.output.join(
      ", "
    )}]；证明大小 ${Buffer.byteLength(JSON.stringify(artifact.proof))} bytes`,
    tx: null,
  });

  const verified = z.verifyInferenceProof(
    promised.publicModel,
    artifact,
    context
  );
  steps.push({
    title: "第三方公开复验",
    status: verified.valid ? "pass" : "fail",
    detail: verified.valid
      ? "验证器接受：实际 hidden 与 Qwen gate_proj 8×8 真实权重切片的有限域乘积正确"
      : `验证器拒绝：${verified.reason}`,
    tx: null,
  });

  const scope = {
    modelRoot: promisedRecord.root,
    coverage: 1,
    env: 4,
    maxSkew: 3600,
    verifier: verifier.address,
  };
  const outputHash = asBytes32(artifact.outputHash);
  const evidenceDigest = asBytes32(artifact.proofDigest);
  const statementHash = asBytes32(artifact.statementHash);
  const artifactsDir = path.join(STATE_DIR, "artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });
  const proofFile = path.join(artifactsDir, `${requestId}.json`);
  fs.writeFileSync(
    proofFile,
    JSON.stringify(
      {
        modelPublicFile: promisedRecord.artifactURI,
        proofScope:
          "仅证明 Qwen 第 0 层 MLP gate_proj 左上 8×8 权重子块与 8 维激活切片的有限域乘积",
        request: {
          message,
          ...userMeta,
          inputVector,
        },
        chatResponse: {
          actualModel: actualKey === "A" ? "Qwen3-0.6B" : "substitute-route",
          text: responseText,
        },
        proofOutput: artifact.output,
        artifact,
      },
      null,
      2
    )
  );
  const proofURI = pathToFileURL(proofFile).href;
  const responseReceipt = await send(
    contract
      .connect(provider)
      .submitResponse(
        requestId,
        outputHash,
        evidenceDigest,
        statementHash,
        scope,
        proofURI
      )
  );
  steps.push({
    title: "服务商提交输出与证明摘要",
    status: "pass",
    detail: `proofDigest ${evidenceDigest.slice(0, 18)}…`,
    tx: responseReceipt,
  });

  const domain = {
    name: "VeriAudit",
    version: "2",
    chainId: state.chainId,
    verifyingContract: meta.address,
  };
  const types = {
    VerificationAttestation: [
      { name: "requestId", type: "bytes32" },
      { name: "modelId", type: "bytes32" },
      { name: "inputHash", type: "bytes32" },
      { name: "outputHash", type: "bytes32" },
      { name: "evidenceDigest", type: "bytes32" },
      { name: "statementHash", type: "bytes32" },
      { name: "verificationKeyDigest", type: "bytes32" },
      { name: "scopeModelRoot", type: "bytes32" },
      { name: "coverage", type: "uint8" },
      { name: "env", type: "uint8" },
      { name: "maxSkew", type: "uint64" },
      { name: "scopeVerifier", type: "address" },
      { name: "valid", type: "bool" },
    ],
  };
  const value = {
    requestId,
    modelId: promisedRecord.modelId,
    inputHash,
    outputHash,
    evidenceDigest,
    statementHash,
    verificationKeyDigest: promisedRecord.verificationKeyDigest,
    scopeModelRoot: promisedRecord.root,
    coverage: scope.coverage,
    env: scope.env,
    maxSkew: scope.maxSkew,
    scopeVerifier: scope.verifier,
    valid: verified.valid,
  };
  const signature = await verifier.signTypedData(domain, types, value);
  const attestReceipt = await send(
    contract
      .connect(challenger)
      .attestVerification(requestId, verified.valid, scope, signature)
  );
  steps.push({
    title: "验证者签名并写入链上",
    status: verified.valid ? "pass" : "fail",
    detail: verified.valid
      ? "EIP-712 结论：验证通过"
      : "EIP-712 结论：验证失败",
    tx: attestReceipt,
  });

  let finalReceipt;
  let disputeOpened = false;
  if (verified.valid) {
    await ethers.provider.send("evm_increaseTime", [3601]);
    await ethers.provider.send("evm_mine", []);
    finalReceipt = await send(contract.connect(challenger).finalizeRequest(requestId));
    steps.push({
      title: "挑战期后最终确认",
      status: "pass",
      detail: "无人提出有效争议，记录进入 Finalized",
      tx: finalReceipt,
    });
  } else {
    const disputeReceipt = await send(
      contract
        .connect(challenger)
        .openDispute(requestId, { value: CHALLENGE_STAKE })
    );
    disputeOpened = true;
    steps.push({
      title: "挑战者质押并发起争议",
      status: "warn",
      detail: `${ethers.formatEther(CHALLENGE_STAKE)} ETH 挑战保证金`,
      tx: disputeReceipt,
    });
    await ethers.provider.send("evm_increaseTime", [3601]);
    await ethers.provider.send("evm_mine", []);
    finalReceipt = await send(
      contract.connect(arbitrator).resolveDispute(requestId, true)
    );
    steps.push({
      title: "仲裁者裁定服务商有责",
      status: "fail",
      detail: "罚没服务商一半质押，挑战者获得罚没与保证金",
      tx: finalReceipt,
    });
  }

  const request = await contract.getRequest(requestId);
  const providerStakeAfter = await contract.providerStake(provider.address);
  const finalStatus = Number(request.status);
  const expectedOutput = z
    .linearInference(promised.weights, inputVector)
    .map((value) => value.toString());
  const result = {
    id: requestId,
    createdAt: new Date().toISOString(),
    case: actualKey === "A" ? "correct" : "substitution",
    promised: promisedRecord,
    actual: actualRecord,
    userMessage: userMeta,
    assistantMessage: {
      text: responseText,
      model: actualKey === "A" ? "Qwen3-0.6B" : "substitute-route",
      output: artifact.output,
    },
    expectedAssistantMessage: {
      text:
        actualKey === "A"
          ? responseText
          : "模型 A 的真实回答需运行 Qwen3-0.6B；本次请求实际未运行 Qwen。",
    },
    proofScope: {
      type: "local-tensor-slice",
      model: "Qwen3-0.6B",
      tensor: "model.layers.0.mlp.gate_proj.weight",
      slice: { rows: [0, 8], cols: [0, 8] },
      statement:
        "y = W[0:8,0:8] · hidden[0:8] (mod secp256k1 scalar order)",
      quantization: state.qwen.quantization,
      doesNotProve: "完整 gate_proj、完整 Transformer 前向、聊天回复正确性",
    },
    qwenRuntime:
      qwenChat === null
        ? null
        : {
            device: qwenChat.device,
            elapsedSeconds: qwenChat.elapsedSeconds,
            generatedTokenCount: qwenChat.generatedTokenCount,
          },
    input: inputVector,
    output: artifact.output,
    expectedOutput,
    verification: {
      valid: verified.valid,
      reason: verified.reason || null,
    },
    proof: {
      digest: artifact.proofDigest,
      statementHash: artifact.statementHash,
      sizeBytes: Buffer.byteLength(JSON.stringify(artifact.proof)),
      uri: proofURI,
    },
    scope,
    chain: {
      contract: meta.address,
      requestId,
      outputHash,
      evidenceDigest,
      finalStatus,
      finalStatusText: STATUS[finalStatus] || String(finalStatus),
      disputeOpened,
      providerStakeBefore: ethers.formatEther(providerStakeBefore),
      providerStakeAfter: ethers.formatEther(providerStakeAfter),
    },
    steps,
  };

  state.runs = [result, ...(state.runs || [])].slice(0, 30);
  state.updatedAt = new Date().toISOString();
  writeState(state);
  return { ok: true, action: "chat", result, state };
}

function setRoute(route) {
  if (!["A", "B"].includes(route)) {
    throw new Error("route 必须是 A 或 B");
  }
  const state = readState();
  if (!state) throw new Error("请先初始化模型 A 和模型 B");
  const previousRoute = state.route || "A";
  state.route = route;
  state.updatedAt = new Date().toISOString();
  writeState(state);
  return {
    ok: true,
    action: "set_route",
    previousRoute,
    route,
    state,
  };
}

async function main() {
  const raw = process.env.VERIAUDIT_ACTION;
  if (!raw) throw new Error("missing VERIAUDIT_ACTION");
  const request = JSON.parse(raw);
  let response;
  if (request.action === "setup") {
    response = await setup();
  } else if (request.action === "set_route") {
    response = setRoute(request.route || "A");
  } else if (request.action === "chat") {
    const state = readState();
    if (!state) throw new Error("请先初始化模型 A 和模型 B");
    response = await run(state.route || "A", request.message);
  } else if (request.action === "run") {
    response = await run(request.actual || "A", request.message);
  } else if (request.action === "state") {
    response = { ok: true, action: "state", state: readState() };
  } else {
    throw new Error(`unknown action: ${request.action}`);
  }
  console.log(`${RESULT_PREFIX}${JSON.stringify(response)}`);
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
