"use strict";

const z = require("./linearProof");

/**
 * 确定性线性对话策略 A/B，用于密码学单元测试和“调包”演示。
 *
 * 它们不是预训练语言模型，而是可被当前有限域证明内核完整验证的
 * “线性对话策略”：
 *   - 输入是按 100 token 截断后的提示类别二选一 one-hot 向量；
 *   - 权重矩阵的一列保存该类别对应的 8 个输出词元；
 *   - y = W x 直接得到回复词元；
 *   - 解码器把词元连接成可读文本。
 *
 * v2 工作台只把 B 用作非 Qwen 的替换路由，A 仅保留为对照测试夹具。
 * 因此替身回答和密码学证明使用同一组输出，前端没有另写一套答案。
 */

const VOCABULARY = Object.freeze({
  1: "您好",
  2: "，",
  3: "我是模型",
  4: "A",
  5: "B",
  6: "。",
  7: "我可以帮助您",
  8: "已收到您的请求",
  9: "这次证明",
  10: "验证通过",
  11: "模型输出一致",
  12: "服务商路由已替换",
  13: "本次回答来自模型",
  14: "请继续提问",
});

const RESPONSES = Object.freeze({
  A: {
    greeting: [1, 2, 3, 4, 6, 7, 6, 14],
    general: [8, 6, 9, 10, 2, 11, 6, 0],
  },
  B: {
    greeting: [1, 2, 3, 5, 6, 8, 6, 14],
    general: [8, 6, 12, 6, 13, 5, 6, 14],
  },
});

const BLINDS = Object.freeze({
  A: [
    ["1001", "1002"],
    ["1011", "1012"],
    ["1021", "1022"],
    ["1031", "1032"],
    ["1041", "1042"],
    ["1051", "1052"],
    ["1061", "1062"],
    ["1071", "1072"],
  ],
  B: [
    ["2001", "2002"],
    ["2011", "2012"],
    ["2021", "2022"],
    ["2031", "2032"],
    ["2041", "2042"],
    ["2051", "2052"],
    ["2061", "2062"],
    ["2071", "2072"],
  ],
});

const TOKEN_LIMIT = 100;

function weightsFor(key) {
  const responses = RESPONSES[key];
  if (!responses) throw new Error(`unknown chat model: ${key}`);
  return responses.greeting.map((greetingToken, row) => [
    greetingToken,
    responses.general[row],
  ]);
}

function buildChatModel(key) {
  if (!RESPONSES[key]) throw new Error(`unknown chat model: ${key}`);
  const weights = weightsFor(key);
  return {
    key,
    label: `模型 ${key}`,
    description:
      key === "A"
        ? "订单承诺的正确对话模型"
        : "服务商可替换到的另一条对话路由",
    weights,
    ...z.buildLinearModel(weights, { blinds: BLINDS[key] }),
  };
}

function buildBothChatModels() {
  return {
    A: buildChatModel("A"),
    B: buildChatModel("B"),
  };
}

/**
 * 轻量演示 tokenizer：每个汉字、标点或连续英文/数字词计为一个 token。
 * 不依赖外部大模型词表，但严格执行 100 token 截断。
 */
function tokenizeMessage(message) {
  const normalized = String(message || "").trim();
  const matches = normalized.match(/[\u3400-\u9fff]|[A-Za-z0-9_]+|[^\s]/gu) || [];
  return {
    originalTokenCount: matches.length,
    truncated: matches.length > TOKEN_LIMIT,
    tokens: matches.slice(0, TOKEN_LIMIT),
  };
}

function promptFeatures(message) {
  const tokenized = tokenizeMessage(message);
  const text = tokenized.tokens.join("").toLowerCase();
  const isGreeting =
    tokenized.tokens.length > 0 &&
    tokenized.tokens.length <= 6 &&
    /(你好|您好|hello|hi|嗨)/i.test(text);
  const category = isGreeting ? "greeting" : "general";
  // greeting -> 第一列，general -> 第二列。
  const input = isGreeting ? [1, 0] : [0, 1];
  return {
    ...tokenized,
    category,
    input,
  };
}

function decodeTokenValues(values) {
  const tokenIds = values.map((value) => Number(value));
  return {
    tokenIds,
    text: tokenIds
      .filter((tokenId) => tokenId !== 0)
      .map((tokenId) => {
        const token = VOCABULARY[tokenId];
        if (token === undefined) {
          throw new Error(`unknown response token id: ${tokenId}`);
        }
        return token;
      })
      .join(""),
  };
}

function respond(key, message) {
  const model = buildChatModel(key);
  const prompt = promptFeatures(message);
  const output = z.linearInference(model.weights, prompt.input);
  const decoded = decodeTokenValues(output);
  return {
    model,
    prompt,
    output: output.map((value) => value.toString()),
    tokenIds: decoded.tokenIds,
    text: decoded.text,
  };
}

module.exports = {
  BLINDS,
  RESPONSES,
  TOKEN_LIMIT,
  VOCABULARY,
  buildBothChatModels,
  buildChatModel,
  decodeTokenValues,
  promptFeatures,
  respond,
  tokenizeMessage,
};
