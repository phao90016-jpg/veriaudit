"use strict";

const z = require("./linearProof");

const QWEN_SLICE_BLINDS = Array.from({ length: 8 }, (_, row) =>
  Array.from({ length: 8 }, (_, col) => String(5000 + row * 100 + col))
);

const SUBSTITUTE_WEIGHTS = [
  [3, 1, 0, 2, 1, 0, 1, 2],
  [1, 4, 2, 0, 1, 3, 0, 1],
  [0, 2, 5, 1, 0, 1, 2, 0],
  [2, 0, 1, 4, 3, 0, 1, 1],
  [1, 1, 0, 3, 4, 2, 0, 1],
  [0, 3, 1, 0, 2, 5, 1, 0],
  [1, 0, 2, 1, 0, 1, 4, 2],
  [2, 1, 0, 1, 1, 0, 2, 3],
];

const SUBSTITUTE_BLINDS = Array.from({ length: 8 }, (_, row) =>
  Array.from({ length: 8 }, (_, col) => String(9000 + row * 100 + col))
);

function buildQwenSliceModel(weights) {
  if (
    !Array.isArray(weights) ||
    weights.length !== 8 ||
    !weights.every((row) => Array.isArray(row) && row.length === 8)
  ) {
    throw new Error("Qwen 局部证明需要 8×8 权重切片");
  }
  return {
    weights,
    ...z.buildLinearModel(weights, { blinds: QWEN_SLICE_BLINDS }),
  };
}

function buildSubstituteSliceModel() {
  return {
    weights: SUBSTITUTE_WEIGHTS,
    ...z.buildLinearModel(SUBSTITUTE_WEIGHTS, {
      blinds: SUBSTITUTE_BLINDS,
    }),
  };
}

module.exports = {
  QWEN_SLICE_BLINDS,
  SUBSTITUTE_BLINDS,
  SUBSTITUTE_WEIGHTS,
  buildQwenSliceModel,
  buildSubstituteSliceModel,
};
