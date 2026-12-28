"use strict";

const z = require("./linearProof");

const FIXTURES = Object.freeze({
  A: {
    label: "模型 A",
    description: "登记并承诺的正确模型",
    weights: [
      [2, -1],
      [1, 3],
      [0, 5],
    ],
    blinds: [
      ["101", "102"],
      ["201", "202"],
      ["301", "302"],
    ],
  },
  B: {
    label: "模型 B",
    description: "同时载入的另一份模型，用于模拟服务商调包",
    weights: [
      [1, 2],
      [2, 1],
      [1, 1],
    ],
    blinds: [
      ["401", "402"],
      ["501", "502"],
      ["601", "602"],
    ],
  },
});

function buildFixture(key) {
  const fixture = FIXTURES[key];
  if (!fixture) throw new Error(`unknown workbench model: ${key}`);
  const built = z.buildLinearModel(fixture.weights, {
    blinds: fixture.blinds,
  });
  return {
    key,
    label: fixture.label,
    description: fixture.description,
    weights: fixture.weights,
    ...built,
  };
}

function buildBothFixtures() {
  return {
    A: buildFixture("A"),
    B: buildFixture("B"),
  };
}

module.exports = {
  FIXTURES,
  buildBothFixtures,
  buildFixture,
};
