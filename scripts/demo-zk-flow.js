"use strict";

/**
 * 一键演示完整可验证推理闭环：
 *   npx hardhat run scripts/demo-zk-flow.js
 *
 * 脚本只在 Hardhat 临时网络上运行，不修改实验结果文件。
 */

const hre = require("hardhat");
const z = require("../zk/linearProof");

const { ethers } = hre;

function hex(value) {
  return `0x${value.replace(/^0x/, "")}`;
}

async function main() {
  const [
    deployer,
    publisher,
    provider,
    requester,
    verifier,
    arbitrator,
    challenger,
  ] = await ethers.getSigners();

  console.log("1. 部署审计合约");
  const Factory = await ethers.getContractFactory("VeriAudit");
  const contract = await Factory.deploy();
  await contract.waitForDeployment();
  const verifyingContract = await contract.getAddress();
  const network = await ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  await contract.setVerifier(verifier.address, true);
  await contract.setArbitrator(arbitrator.address, true);
  await contract
    .connect(provider)
    .registerProvider({ value: ethers.parseEther("1") });

  console.log("2. 发布者生成真实 Pedersen 承诺并登记不可覆盖的模型版本");
  const weights = [
    [2, -1],
    [1, 3],
    [0, 5],
  ];
  const built = z.buildLinearModel(weights);
  const modelRoot = hex(built.publicModel.modelRoot);
  const manifestHash = ethers.id("demo:linear-model:manifest:v1");
  const proofSystem = ethers.id(z.SYSTEM_ID);
  const verificationKeyDigest = modelRoot;
  const modelId = await contract.deriveModelId(
    publisher.address,
    modelRoot,
    manifestHash,
    proofSystem,
    verificationKeyDigest,
    1
  );
  await contract
    .connect(publisher)
    .registerModel(
      modelId,
      modelRoot,
      manifestHash,
      proofSystem,
      verificationKeyDigest,
      1,
      "https://audit.example/models/demo-linear-v1.json",
      { value: ethers.parseEther("0.01") }
    );

  console.log("3. 用户提交模型、输入、推理配置与 nonce 的请求");
  const input = [4, 7];
  const inputHash = hex(z.inputDigest(input));
  const configHash = hex(
    z.configDigest({ maxNewTokens: 16, temperature: 0 })
  );
  const nonce = ethers.id("demo:nonce:001");
  const requestId = await contract.deriveRequestId(
    requester.address,
    provider.address,
    modelId,
    inputHash,
    configHash,
    nonce
  );
  await contract
    .connect(requester)
    .createRequest(
      requestId,
      modelId,
      inputHash,
      configHash,
      nonce,
      provider.address
    );

  console.log("4. 服务商运行小规模有限域线性推理并生成证明 π");
  const context = {
    chainId,
    verifyingContract,
    requestId,
    modelId,
    modelRoot,
    nonce,
    configHash,
  };
  const artifact = z.proveInference(
    built.witness,
    built.publicModel,
    context,
    input
  );
  console.log("   公开输出:", artifact.output.join(", "));
  console.log("   证明大小:", Buffer.byteLength(JSON.stringify(artifact.proof)), "bytes");

  console.log("5. 独立验证者只用模型承诺、公开实例和 π 复验");
  const verified = z.verifyInferenceProof(
    built.publicModel,
    artifact,
    context
  );
  if (!verified.valid) throw new Error(`proof rejected: ${verified.reason}`);
  console.log("   公开验证结果:", verified.valid);

  const outputHash = hex(artifact.outputHash);
  const evidenceDigest = hex(artifact.proofDigest);
  const statementHash = hex(artifact.statementHash);
  const scope = {
    modelRoot,
    coverage: 1,
    env: 4,
    maxSkew: 3600,
    verifier: verifier.address,
  };
  await contract
    .connect(provider)
    .submitResponse(
      requestId,
      outputHash,
      evidenceDigest,
      statementHash,
      scope,
      "https://audit.example/proofs/demo-001.json"
    );

  console.log("6. 白名单验证者签名公开复验结论，合约记录并绑定全部字段");
  const domain = {
    name: "VeriAudit",
    version: "2",
    chainId,
    verifyingContract,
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
    modelId,
    inputHash,
    outputHash,
    evidenceDigest,
    statementHash,
    verificationKeyDigest,
    scopeModelRoot: scope.modelRoot,
    coverage: scope.coverage,
    env: scope.env,
    maxSkew: scope.maxSkew,
    scopeVerifier: scope.verifier,
    valid: true,
  };
  const signature = await verifier.signTypedData(domain, types, value);
  await contract
    .connect(challenger)
    .attestVerification(requestId, true, scope, signature);

  console.log("7. 挑战期无人提出争议后最终确认");
  await ethers.provider.send("evm_increaseTime", [3601]);
  await ethers.provider.send("evm_mine", []);
  await contract.finalizeRequest(requestId);
  const request = await contract.getRequest(requestId);
  console.log("   最终状态:", Number(request.status), "(8 = Finalized)");
  console.log("   验证结论:", request.verificationValid);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
