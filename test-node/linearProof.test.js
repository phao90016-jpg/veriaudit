"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const z = require("../zk/linearProof");
const { buildBothFixtures } = require("../zk/workbenchFixtures");
const chat = require("../zk/chatModels");
const {
  buildQwenSliceModel,
  buildSubstituteSliceModel,
} = require("../zk/qwenSliceFixtures");

const WEIGHTS = [
  [2, -1],
  [1, 3],
  [0, 5],
];
const BLINDS = [
  ["101", "102"],
  ["201", "202"],
  ["301", "302"],
];

function fixture() {
  const { publicModel, witness } = z.buildLinearModel(WEIGHTS, { blinds: BLINDS });
  const baseContext = {
    chainId: 31337,
    verifyingContract: "0x1111111111111111111111111111111111111111",
    requestId: `0x${"22".repeat(32)}`,
    modelId: `0x${"33".repeat(32)}`,
    modelRoot: `0x${publicModel.modelRoot}`,
    nonce: `0x${"44".repeat(32)}`,
    configHash: `0x${z.configDigest({ maxNewTokens: 16, temperature: 0 })}`,
  };
  const input = [4, 7];
  const artifact = z.proveInference(witness, publicModel, baseContext, input);
  return { publicModel, witness, baseContext, input, artifact };
}

test("线性推理得到预期有限域输出", () => {
  assert.deepEqual(
    z.linearInference(WEIGHTS, [4, 7]).map(String),
    ["1", "25", "35"]
  );
});

test("诚实生成的证明可由公开材料验证", () => {
  const { publicModel, baseContext, artifact } = fixture();
  const result = z.verifyInferenceProof(publicModel, artifact, baseContext);
  assert.equal(result.valid, true);
  assert.deepEqual(result.output, ["1", "25", "35"]);
  assert.equal(result.proofDigest, artifact.proofDigest);
});

test("证明对象不包含权重和盲因子", () => {
  const { publicModel, artifact, witness } = fixture();
  const publicMaterial = JSON.stringify({ publicModel, artifact });
  assert.equal(Object.hasOwn(publicModel, "weights"), false);
  assert.equal(Object.hasOwn(artifact.proof, "weights"), false);
  assert.equal(publicMaterial.includes('"weights"'), false);
  assert.equal(publicMaterial.includes('"blinds"'), false);
  assert.equal(publicMaterial.includes('"witness"'), false);
  // 测试中使用固定盲因子；生产路径由 randomScalar 为每个权重独立采样。
  assert.equal(witness.blinds.length, WEIGHTS.length);
});

test("篡改输出会破坏公开命题", () => {
  const { publicModel, baseContext, artifact } = fixture();
  const tampered = structuredClone(artifact);
  tampered.proof.statement.output[0] = "999";
  const result = z.verifyInferenceProof(publicModel, tampered, baseContext);
  assert.equal(result.valid, false);
});

test("替换 nonce 或请求标识会使旧证明失效", () => {
  const { publicModel, baseContext, artifact } = fixture();
  const wrongNonce = {
    ...baseContext,
    nonce: `0x${"55".repeat(32)}`,
  };
  const wrongRequest = {
    ...baseContext,
    requestId: `0x${"66".repeat(32)}`,
  };
  assert.equal(
    z.verifyInferenceProof(publicModel, artifact, wrongNonce).valid,
    false
  );
  assert.equal(
    z.verifyInferenceProof(publicModel, artifact, wrongRequest).valid,
    false
  );
});

test("替换模型承诺或证明应答会被拒绝", () => {
  const { publicModel, baseContext, artifact } = fixture();
  const alteredModel = structuredClone(publicModel);
  alteredModel.commitments[0][0] = z.serializePoint(z.pointMultiply(7n, z.parsePoint(alteredModel.commitments[0][0])));
  assert.equal(
    z.verifyInferenceProof(alteredModel, artifact, baseContext).valid,
    false
  );

  const alteredProof = structuredClone(artifact);
  alteredProof.proof.schnorr.response = "1";
  assert.equal(
    z.verifyInferenceProof(publicModel, alteredProof, baseContext).valid,
    false
  );
});

test("不同随机盲因子生成不同承诺但可验证同一模型", () => {
  const first = z.buildLinearModel(WEIGHTS);
  const second = z.buildLinearModel(WEIGHTS);
  assert.notEqual(first.publicModel.modelRoot, second.publicModel.modelRoot);
  assert.notDeepEqual(
    first.publicModel.commitments,
    second.publicModel.commitments
  );
});

test("工作台双模型：A 正确通过，B 冒充 A 失败", () => {
  const fixtures = buildBothFixtures();
  const context = {
    chainId: 31337,
    verifyingContract: "0x1111111111111111111111111111111111111111",
    requestId: `0x${"77".repeat(32)}`,
    modelId: `0x${"88".repeat(32)}`,
    modelRoot: `0x${fixtures.A.publicModel.modelRoot}`,
    nonce: `0x${"99".repeat(32)}`,
    configHash: `0x${z.configDigest({ maxNewTokens: 16, temperature: 0 })}`,
  };
  const correct = z.proveInference(
    fixtures.A.witness,
    fixtures.A.publicModel,
    context,
    [4, 7]
  );
  const substituted = z.proveInference(
    fixtures.B.witness,
    fixtures.A.publicModel,
    context,
    [4, 7]
  );

  const correctResult = z.verifyInferenceProof(
    fixtures.A.publicModel,
    correct,
    context
  );
  const substitutedResult = z.verifyInferenceProof(
    fixtures.A.publicModel,
    substituted,
    context
  );

  assert.equal(correctResult.valid, true);
  assert.deepEqual(correct.output, ["1", "25", "35"]);
  assert.equal(substitutedResult.valid, false);
  assert.deepEqual(substituted.output, ["18", "15", "11"]);
  assert.equal(substitutedResult.reason, "Schnorr response mismatch");
});

test("聊天输入超过 100 token 时直接截断", () => {
  const tokenized = chat.tokenizeMessage("你".repeat(135));
  assert.equal(tokenized.originalTokenCount, 135);
  assert.equal(tokenized.tokens.length, 100);
  assert.equal(tokenized.truncated, true);
  assert.equal(chat.TOKEN_LIMIT, 100);
});

test("双模型对话策略输出可读文本且使用同一组证明输出", () => {
  const aGreeting = chat.respond("A", "你好");
  const bGreeting = chat.respond("B", "你好");
  const aGeneral = chat.respond("A", "请验证这次推理");
  const bGeneral = chat.respond("B", "请验证这次推理");

  assert.equal(aGreeting.prompt.category, "greeting");
  assert.equal(aGreeting.text, "您好，我是模型A。我可以帮助您。请继续提问");
  assert.equal(bGreeting.text, "您好，我是模型B。已收到您的请求。请继续提问");
  assert.equal(aGeneral.prompt.category, "general");
  assert.equal(aGeneral.text, "已收到您的请求。这次证明验证通过，模型输出一致。");
  assert.equal(
    bGeneral.text,
    "已收到您的请求。服务商路由已替换。本次回答来自模型B。请继续提问"
  );
  assert.deepEqual(
    aGeneral.output,
    z.linearInference(chat.buildChatModel("A").weights, aGeneral.prompt.input).map(String)
  );
});

test("聊天输出被模型 B 替换后不能通过模型 A 的公开验证", () => {
  const models = chat.buildBothChatModels();
  const prompt = chat.promptFeatures("请说明下一步验证");
  const context = {
    chainId: 31337,
    verifyingContract: "0x1111111111111111111111111111111111111111",
    requestId: `0x${"aa".repeat(32)}`,
    modelId: `0x${"bb".repeat(32)}`,
    modelRoot: `0x${models.A.publicModel.modelRoot}`,
    nonce: `0x${"cc".repeat(32)}`,
    configHash: `0x${z.configDigest({ tokenLimit: 100, temperature: 0 })}`,
  };
  const artifact = z.proveInference(
    models.B.witness,
    models.A.publicModel,
    context,
    prompt.input
  );
  const verified = z.verifyInferenceProof(models.A.publicModel, artifact, context);
  assert.equal(verified.valid, false);
  assert.equal(verified.reason, "Schnorr response mismatch");
  assert.equal(
    chat.decodeTokenValues(artifact.output).text,
    "已收到您的请求。服务商路由已替换。本次回答来自模型B。请继续提问"
  );
});

test("Qwen 8×8 局部张量：真实切片通过，替身路由失败", () => {
  const qwenWeights = Array.from({ length: 8 }, (_, row) =>
    Array.from({ length: 8 }, (_, col) => ((row + 2) * 17 + col * 13) % 97 - 48)
  );
  const qwen = buildQwenSliceModel(qwenWeights);
  const substitute = buildSubstituteSliceModel();
  const input = [257, -131, 389, -77, 613, -211, 47, -503];
  const context = {
    chainId: 31337,
    verifyingContract: "0x1111111111111111111111111111111111111111",
    requestId: `0x${"de".repeat(32)}`,
    modelId: `0x${"ad".repeat(32)}`,
    modelRoot: `0x${qwen.publicModel.modelRoot}`,
    nonce: `0x${"be".repeat(32)}`,
    configHash: `0x${z.configDigest({ tensor: "layer0.gate_proj[0:8,0:8]" })}`,
  };
  const honest = z.proveInference(
    qwen.witness,
    qwen.publicModel,
    context,
    input
  );
  const replaced = z.proveInference(
    substitute.witness,
    qwen.publicModel,
    context,
    input
  );
  assert.equal(z.verifyInferenceProof(qwen.publicModel, honest, context).valid, true);
  assert.equal(z.verifyInferenceProof(qwen.publicModel, replaced, context).valid, false);
});
