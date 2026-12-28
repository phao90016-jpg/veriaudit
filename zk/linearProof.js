"use strict";

/**
 * VeriAudit 最小可验证推理内核。
 *
 * 证明关系：
 *     y = W x  (mod n)
 *
 * W 是注册模型的权重矩阵。每个权重先做 Pedersen 承诺
 *     C[j][i] = r[j][i] * G + W[j][i] * H
 *
 * 验证者对输出行做 Fiat-Shamir 随机组合，得到公开点
 *     P = product(C[j][i] ^ (rho[j] * x[i])) - H ^ sum(rho[j] * y[j])
 *
 * 正确计算时 P = R * G，厂商可以用 Schnorr 应答证明自己知道 R，
 * 但不公开 R、权重或盲因子。验证者只需要模型承诺、公开输入输出和证明。
 *
 * 这是 secp256k1 上针对有限域线性推理的真实 NIZK 内核，不是完整 zkLLM：
 * 不包含多层 Transformer、MLE、Sumcheck、采样或非线性层证明。
 */

const crypto = require("crypto");

const SYSTEM_ID = "veriaudit-pedersen-linear-v1";
const CURVE = Object.freeze({
  name: "secp256k1",
  p: 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn,
  n: 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n,
  gx: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  gy: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
});

const G = Object.freeze({ x: CURVE.gx, y: CURVE.gy });
const INFINITY = null;

function mod(value, modulus = CURVE.n) {
  const result = value % modulus;
  return result >= 0n ? result : result + modulus;
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  let b = mod(base, modulus);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = mod(result * b, modulus);
    b = mod(b * b, modulus);
    e >>= 1n;
  }
  return result;
}

function modInv(value, modulus) {
  let a = mod(value, modulus);
  let b = modulus;
  let x0 = 1n;
  let x1 = 0n;
  while (b !== 0n) {
    const q = a / b;
    [a, b] = [b, a - q * b];
    [x0, x1] = [x1, x0 - q * x1];
  }
  if (a !== 1n) throw new Error("modular inverse does not exist");
  return mod(x0, modulus);
}

function isInfinity(point) {
  return point === INFINITY;
}

function pointsEqual(a, b) {
  if (isInfinity(a) || isInfinity(b)) return isInfinity(a) && isInfinity(b);
  return a.x === b.x && a.y === b.y;
}

function isOnCurve(point) {
  if (isInfinity(point)) return true;
  if (!point || typeof point.x !== "bigint" || typeof point.y !== "bigint") {
    return false;
  }
  if (point.x < 0n || point.x >= CURVE.p || point.y < 0n || point.y >= CURVE.p) {
    return false;
  }
  return mod(point.y * point.y - point.x * point.x * point.x - 7n, CURVE.p) === 0n;
}

function pointNegate(point) {
  if (isInfinity(point)) return INFINITY;
  return { x: point.x, y: mod(-point.y, CURVE.p) };
}

function pointAdd(a, b) {
  if (isInfinity(a)) return b;
  if (isInfinity(b)) return a;

  if (a.x === b.x) {
    if (mod(a.y + b.y, CURVE.p) === 0n) return INFINITY;
    const lambda = mod(
      (3n * a.x * a.x) * modInv(2n * a.y, CURVE.p),
      CURVE.p
    );
    const x = mod(lambda * lambda - 2n * a.x, CURVE.p);
    const y = mod(lambda * (a.x - x) - a.y, CURVE.p);
    return { x, y };
  }

  const lambda = mod(
    (b.y - a.y) * modInv(b.x - a.x, CURVE.p),
    CURVE.p
  );
  const x = mod(lambda * lambda - a.x - b.x, CURVE.p);
  const y = mod(lambda * (a.x - x) - a.y, CURVE.p);
  return { x, y };
}

function pointSubtract(a, b) {
  return pointAdd(a, pointNegate(b));
}

function pointMultiply(scalar, point) {
  let k = mod(scalar, CURVE.n);
  let result = INFINITY;
  let addend = point;
  while (k > 0n) {
    if (k & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    k >>= 1n;
  }
  if (result !== INFINITY && !isOnCurve(result)) {
    throw new Error("point multiplication left the curve");
  }
  return result;
}

function bigintToBytes32(value) {
  const normalized = mod(value, CURVE.p);
  return Buffer.from(normalized.toString(16).padStart(64, "0"), "hex");
}

function serializePoint(point) {
  if (isInfinity(point)) return "infinity";
  return (
    "04" +
    point.x.toString(16).padStart(64, "0") +
    point.y.toString(16).padStart(64, "0")
  );
}

function parsePoint(encoded) {
  if (encoded === "infinity") return INFINITY;
  if (typeof encoded !== "string" || !/^04[0-9a-fA-F]{128}$/.test(encoded)) {
    throw new Error("invalid uncompressed secp256k1 point");
  }
  const point = {
    x: BigInt("0x" + encoded.slice(2, 66)),
    y: BigInt("0x" + encoded.slice(66)),
  };
  if (!isOnCurve(point)) throw new Error("point is not on secp256k1");
  return point;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .reduce((result, key) => {
        result[key] = canonicalize(value[key]);
        return result;
      }, {});
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function hashCanonical(value, domain = "") {
  return crypto
    .createHash("sha256")
    .update(Buffer.from(domain, "utf8"))
    .update(Buffer.from("\x00", "utf8"))
    .update(Buffer.from(canonicalJson(value), "utf8"))
    .digest("hex");
}

function hashToScalar(domain, ...values) {
  const digest = crypto
    .createHash("sha256")
    .update(Buffer.from(domain, "utf8"))
    .update(Buffer.from("\x00", "utf8"))
    .update(Buffer.from(canonicalJson(values), "utf8"))
    .digest("hex");
  return mod(BigInt("0x" + digest), CURVE.n - 1n) + 1n;
}

function randomScalar() {
  for (;;) {
    const scalar = BigInt("0x" + crypto.randomBytes(32).toString("hex"));
    if (scalar > 0n && scalar < CURVE.n) return scalar;
  }
}

function deriveSecondGenerator() {
  // 通过 try-and-increment 从公开标签派生 H，避免使用已知离散对数关系的生成元。
  for (let counter = 0; counter < 10000; counter += 1n) {
    const digest = crypto
      .createHash("sha256")
      .update(Buffer.from("VeriAudit/Pedersen/H/v1", "utf8"))
      .update(Buffer.from(counter.toString(), "utf8"))
      .digest("hex");
    const x = mod(BigInt("0x" + digest), CURVE.p);
    const rhs = mod(x * x * x + 7n, CURVE.p);
    const y = modPow(rhs, (CURVE.p + 1n) / 4n, CURVE.p);
    if (mod(y * y, CURVE.p) !== rhs) continue;
    const point = { x, y: y & 1n ? y : mod(-y, CURVE.p) };
    if (!pointsEqual(point, G) && isOnCurve(point)) return point;
  }
  throw new Error("failed to derive second generator");
}

const H = deriveSecondGenerator();

function scalarFrom(value) {
  const result = mod(BigInt(value), CURVE.n);
  return result;
}

function normalizeVector(values, label) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error(`${label} must be a non-empty array`);
  }
  return values.map((value) => scalarFrom(value));
}

function normalizeWeights(weights) {
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new Error("weights must be a non-empty matrix");
  }
  const rows = weights.map((row) => normalizeVector(row, "weight row"));
  const width = rows[0].length;
  if (!rows.every((row) => row.length === width)) {
    throw new Error("weight matrix must be rectangular");
  }
  return rows;
}

function buildLinearModel(weights, options = {}) {
  if (options.blinds) {
    return buildLinearModelWithBlinds(weights, options.blinds);
  }
  const normalized = normalizeWeights(weights);
  const blinds = normalized.map((row) => row.map(() => randomScalar()));
  return buildLinearModelWithBlinds(normalized, blinds);
}

function buildLinearModelWithBlinds(weights, blinds) {
  const normalized = normalizeWeights(weights);
  if (!Array.isArray(blinds) || blinds.length !== normalized.length) {
    throw new Error("blinds must have the same shape as weights");
  }
  const commitments = normalized.map((row, j) => {
    if (!Array.isArray(blinds[j]) || blinds[j].length !== row.length) {
      throw new Error("blinds must have the same shape as weights");
    }
    return row.map((weight, i) => {
      const blind = scalarFrom(blinds[j][i]);
      if (blind === 0n) throw new Error("blinding scalars must be non-zero");
      const commitment = pointAdd(pointMultiply(blind, G), pointMultiply(weight, H));
      return serializePoint(commitment);
    });
  });

  const publicCore = {
    system: SYSTEM_ID,
    curve: CURVE.name,
    inputDim: normalized[0].length,
    outputDim: normalized.length,
    commitments,
  };
  const publicModel = {
    ...publicCore,
    modelRoot: hashCanonical(publicCore, "VeriAudit/model-root/v1"),
  };
  return {
    publicModel,
    witness: {
      weights: normalized.map((row) => row.map((value) => value.toString())),
      blinds: blinds.map((row) => row.map((value) => scalarFrom(value).toString())),
    },
  };
}

function normalizeContext(context) {
  const required = [
    "chainId",
    "verifyingContract",
    "requestId",
    "modelId",
    "modelRoot",
    "nonce",
    "configHash",
  ];
  for (const field of required) {
    if (context[field] === undefined || context[field] === null || context[field] === "") {
      throw new Error(`missing context field: ${field}`);
    }
  }
  return {
    chainId: String(context.chainId),
    verifyingContract: String(context.verifyingContract).toLowerCase(),
    requestId: String(context.requestId).toLowerCase(),
    modelId: String(context.modelId).toLowerCase(),
    modelRoot: String(context.modelRoot).toLowerCase(),
    nonce: String(context.nonce).toLowerCase(),
    configHash: String(context.configHash).toLowerCase(),
  };
}

function buildStatement(context, input, output) {
  const normalizedContext = normalizeContext(context);
  return {
    domain: "VeriAudit/linear-inference-statement/v1",
    ...normalizedContext,
    input: normalizeVector(input, "input").map((value) => value.toString()),
    output: normalizeVector(output, "output").map((value) => value.toString()),
  };
}

function statementDigest(statement) {
  return hashCanonical(statement, "VeriAudit/statement/v1");
}

function outputDigest(output) {
  return hashCanonical(
    normalizeVector(output, "output").map((value) => value.toString()),
    "VeriAudit/output/v1"
  );
}

function inputDigest(input) {
  return hashCanonical(
    normalizeVector(input, "input").map((value) => value.toString()),
    "VeriAudit/input/v1"
  );
}

function configDigest(config) {
  return hashCanonical(config, "VeriAudit/inference-config/v1");
}

function linearInference(weights, input) {
  const normalizedWeights = normalizeWeights(weights);
  const normalizedInput = normalizeVector(input, "input");
  if (normalizedWeights[0].length !== normalizedInput.length) {
    throw new Error("input dimension does not match model");
  }
  return normalizedWeights.map((row) =>
    row.reduce(
      (sum, weight, i) => mod(sum + weight * normalizedInput[i], CURVE.n),
      0n
    )
  );
}

function challengeCoefficients(statementHash, outputDim) {
  const result = [];
  for (let j = 0; j < outputDim; j += 1) {
    result.push(
      hashToScalar(
        "VeriAudit/linear-inference/rho/v1",
        statementHash,
        String(j)
      )
    );
  }
  return result;
}

function computeResponsePoint(publicModel, statement) {
  if (publicModel.system !== SYSTEM_ID || publicModel.curve !== CURVE.name) {
    throw new Error("unsupported proof system");
  }
  const modelCore = {
    system: publicModel.system,
    curve: publicModel.curve,
    inputDim: publicModel.inputDim,
    outputDim: publicModel.outputDim,
    commitments: publicModel.commitments,
  };
  if (hashCanonical(modelCore, "VeriAudit/model-root/v1") !== publicModel.modelRoot) {
    throw new Error("model root does not match public model");
  }
  if (
    !Array.isArray(publicModel.commitments) ||
    publicModel.commitments.length !== Number(publicModel.outputDim)
  ) {
    throw new Error("invalid commitment matrix");
  }

  const x = normalizeVector(statement.input, "statement input");
  const y = normalizeVector(statement.output, "statement output");
  if (x.length !== Number(publicModel.inputDim)) {
    throw new Error("statement input dimension mismatch");
  }
  if (y.length !== Number(publicModel.outputDim)) {
    throw new Error("statement output dimension mismatch");
  }

  const statementHash = statementDigest(statement);
  const rho = challengeCoefficients(statementHash, y.length);
  let left = INFINITY;
  let combinedOutput = 0n;

  for (let j = 0; j < y.length; j += 1) {
    const row = publicModel.commitments[j];
    if (!Array.isArray(row) || row.length !== x.length) {
      throw new Error("invalid commitment row");
    }
    combinedOutput = mod(combinedOutput + rho[j] * y[j], CURVE.n);
    for (let i = 0; i < x.length; i += 1) {
      const commitment = parsePoint(row[i]);
      const exponent = mod(rho[j] * x[i], CURVE.n);
      left = pointAdd(left, pointMultiply(exponent, commitment));
    }
  }

  const expectedOutputPart = pointMultiply(combinedOutput, H);
  const responsePoint = pointSubtract(left, expectedOutputPart);
  if (!isOnCurve(responsePoint)) throw new Error("response point is not on curve");
  return { statementHash, rho, responsePoint };
}

function proveInference(secret, publicModel, context, input) {
  if (!secret || !secret.weights || !secret.blinds) {
    throw new Error("witness weights and blinds are required");
  }
  const normalizedInput = normalizeVector(input, "input");
  const weights = normalizeWeights(secret.weights);
  const output = linearInference(weights, normalizedInput);
  const statement = buildStatement(context, normalizedInput, output);
  const { statementHash, rho, responsePoint } = computeResponsePoint(
    publicModel,
    statement
  );

  let responseScalar = 0n;
  if (!Array.isArray(secret.blinds) || secret.blinds.length !== weights.length) {
    throw new Error("invalid witness blinds");
  }
  for (let j = 0; j < weights.length; j += 1) {
    if (
      !Array.isArray(secret.blinds[j]) ||
      secret.blinds[j].length !== normalizedInput.length
    ) {
      throw new Error("invalid witness blind row");
    }
    for (let i = 0; i < normalizedInput.length; i += 1) {
      responseScalar = mod(
        responseScalar +
          rho[j] * normalizedInput[i] * scalarFrom(secret.blinds[j][i]),
        CURVE.n
      );
    }
  }

  const nonce = randomScalar();
  const announcement = serializePoint(pointMultiply(nonce, G));
  const challenge = hashToScalar(
    "VeriAudit/linear-inference/schnorr/v1",
    statementHash,
    serializePoint(responsePoint),
    announcement
  );
  const response = mod(nonce + challenge * responseScalar, CURVE.n);

  const proof = {
    system: SYSTEM_ID,
    curve: CURVE.name,
    modelRoot: publicModel.modelRoot,
    statement,
    statementHash,
    responsePoint: serializePoint(responsePoint),
    schnorr: {
      announcement,
      response: response.toString(),
    },
  };

  return {
    system: SYSTEM_ID,
    curve: CURVE.name,
    output: output.map((value) => value.toString()),
    inputHash: inputDigest(normalizedInput),
    outputHash: outputDigest(output),
    statementHash,
    proofDigest: hashCanonical(proof, "VeriAudit/proof-artifact/v1"),
    proof,
  };
}

function verifyInferenceProof(publicModel, artifact, expectedContext) {
  try {
    if (!artifact || artifact.system !== SYSTEM_ID || artifact.curve !== CURVE.name) {
      return { valid: false, reason: "unsupported proof system" };
    }
    if (!artifact.proof || artifact.proof.system !== SYSTEM_ID) {
      return { valid: false, reason: "missing proof" };
    }
    if (artifact.proof.modelRoot !== publicModel.modelRoot) {
      return { valid: false, reason: "proof model root mismatch" };
    }

    const statement = artifact.proof.statement;
    const expected = buildStatement(
      expectedContext,
      statement.input,
      statement.output
    );
    if (canonicalJson(statement) !== canonicalJson(expected)) {
      return { valid: false, reason: "public statement mismatch" };
    }

    const computedStatementHash = statementDigest(statement);
    if (computedStatementHash !== artifact.proof.statementHash) {
      return { valid: false, reason: "statement hash mismatch" };
    }
    if (computedStatementHash !== artifact.statementHash) {
      return { valid: false, reason: "artifact statement hash mismatch" };
    }

    const computed = computeResponsePoint(publicModel, statement);
    if (serializePoint(computed.responsePoint) !== artifact.proof.responsePoint) {
      return { valid: false, reason: "response point mismatch" };
    }

    const announcement = parsePoint(artifact.proof.schnorr.announcement);
    const response = scalarFrom(artifact.proof.schnorr.response);
    const challenge = hashToScalar(
      "VeriAudit/linear-inference/schnorr/v1",
      computed.statementHash,
      artifact.proof.responsePoint,
      artifact.proof.schnorr.announcement
    );
    const left = pointMultiply(response, G);
    const right = pointAdd(
      announcement,
      pointMultiply(challenge, computed.responsePoint)
    );
    if (!pointsEqual(left, right)) {
      return { valid: false, reason: "Schnorr response mismatch" };
    }

    const expectedOutputHash = outputDigest(statement.output);
    if (expectedOutputHash !== artifact.outputHash) {
      return { valid: false, reason: "output hash mismatch" };
    }
    const expectedProofDigest = hashCanonical(
      artifact.proof,
      "VeriAudit/proof-artifact/v1"
    );
    if (expectedProofDigest !== artifact.proofDigest) {
      return { valid: false, reason: "proof digest mismatch" };
    }

    return {
      valid: true,
      statementHash: computedStatementHash,
      inputHash: inputDigest(statement.input),
      outputHash: expectedOutputHash,
      proofDigest: expectedProofDigest,
      output: statement.output.slice(),
    };
  } catch (error) {
    return { valid: false, reason: error.message };
  }
}

module.exports = {
  CURVE,
  SYSTEM_ID,
  buildLinearModel,
  buildStatement,
  canonicalJson,
  configDigest,
  hashCanonical,
  inputDigest,
  linearInference,
  outputDigest,
  parsePoint,
  pointAdd,
  pointMultiply,
  proveInference,
  serializePoint,
  statementDigest,
  verifyInferenceProof,
};
