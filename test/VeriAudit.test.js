const { expect } = require("chai");
const { ethers } = require("hardhat");
const z = require("../zk/linearProof");

const WEIGHTS = [
  [2, -1],
  [1, 3],
  [0, 5],
];
const BLINDS = [
  [101n, 102n],
  [201n, 202n],
  [301n, 302n],
];
const ZERO_ADDRESS = ethers.ZeroAddress;

const MODEL_STAKE = ethers.parseEther("0.01");
const PROVIDER_STAKE = ethers.parseEther("1");
const CHALLENGE_STAKE = ethers.parseEther("0.01");

const STATUS = {
  None: 0,
  Requested: 1,
  ResponseSubmitted: 2,
  ProofVerified: 3,
  ProofRejected: 4,
  Disputed: 5,
  Resolved: 6,
  Expired: 7,
  Finalized: 8,
};

function bytes32Hex(value) {
  return `0x${value.replace(/^0x/, "")}`;
}

describe("VeriAudit v2 可验证推理闭环", function () {
  let owner;
  let publisher;
  let provider;
  let requester;
  let verifier;
  let outsiderVerifier;
  let arbitrator;
  let challenger;
  let c;
  let chainId;

  let built;
  let modelId;
  let modelRoot;
  let proofSystem;
  let vkDigest;
  let manifestHash;
  let artifactURI;
  let scope;

  async function increaseTime(seconds) {
    await ethers.provider.send("evm_increaseTime", [Number(seconds)]);
    await ethers.provider.send("evm_mine", []);
  }

  async function registerFixtureModel() {
    modelRoot = bytes32Hex(built.publicModel.modelRoot);
    manifestHash = ethers.id("manifest:linear-model:v1");
    proofSystem = ethers.id(z.SYSTEM_ID);
    vkDigest = modelRoot;
    artifactURI = "https://audit.example/models/linear-v1.json";
    scope = {
      modelRoot,
      coverage: 1,
      env: 4,
      maxSkew: 3600,
      verifier: verifier.address,
    };
    modelId = await c.deriveModelId(
      publisher.address,
      modelRoot,
      manifestHash,
      proofSystem,
      vkDigest,
      1
    );
    await c
      .connect(publisher)
      .registerModel(
        modelId,
        modelRoot,
        manifestHash,
        proofSystem,
        vkDigest,
        1,
        artifactURI,
        { value: MODEL_STAKE }
      );
  }

  async function createFixtureRequest(label) {
    const input = [4, 7];
    const inputHash = bytes32Hex(z.inputDigest(input));
    const configHash = bytes32Hex(
      z.configDigest({ maxNewTokens: 16, temperature: 0 })
    );
    const nonce = ethers.id(`nonce:${label}`);
    const requestId = await c.deriveRequestId(
      requester.address,
      provider.address,
      modelId,
      inputHash,
      configHash,
      nonce
    );
    await c
      .connect(requester)
      .createRequest(
        requestId,
        modelId,
        inputHash,
        configHash,
        nonce,
        provider.address
      );
    const context = {
      chainId,
      verifyingContract: await c.getAddress(),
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
    return { input, inputHash, configHash, nonce, requestId, context, artifact };
  }

  async function submitFixtureResponse(fx) {
    const outputHash = bytes32Hex(fx.artifact.outputHash);
    const evidenceDigest = bytes32Hex(fx.artifact.proofDigest);
    const statementHash = bytes32Hex(fx.artifact.statementHash);
    await c
      .connect(provider)
      .submitResponse(
        fx.requestId,
        outputHash,
        evidenceDigest,
        statementHash,
        scope,
        "https://audit.example/proofs/request.json"
      );
    return { outputHash, evidenceDigest, statementHash };
  }

  async function signAttestation(signer, fx, response, valid) {
    const domain = {
      name: "VeriAudit",
      version: "2",
      chainId,
      verifyingContract: await c.getAddress(),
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
      requestId: fx.requestId,
      modelId,
      inputHash: fx.inputHash,
      outputHash: response.outputHash,
      evidenceDigest: response.evidenceDigest,
      statementHash: response.statementHash,
      verificationKeyDigest: vkDigest,
      scopeModelRoot: scope.modelRoot,
      coverage: scope.coverage,
      env: scope.env,
      maxSkew: scope.maxSkew,
      scopeVerifier: scope.verifier,
      valid,
    };
    return signer.signTypedData(domain, types, value);
  }

  beforeEach(async function () {
    [
      owner,
      publisher,
      provider,
      requester,
      verifier,
      outsiderVerifier,
      arbitrator,
      challenger,
    ] = await ethers.getSigners();
    chainId = Number((await ethers.provider.getNetwork()).chainId);

    const Factory = await ethers.getContractFactory("VeriAudit");
    c = await Factory.deploy();
    await c.waitForDeployment();

    await c.setVerifier(verifier.address, true);
    await c.setArbitrator(arbitrator.address, true);
    await c.connect(provider).registerProvider({ value: PROVIDER_STAKE });

    built = z.buildLinearModel(WEIGHTS, { blinds: BLINDS });
    await registerFixtureModel();
  });

  describe("模型与角色", function () {
    it("模型版本由链、发布者、模型承诺和验证密钥共同确定", async function () {
      const model = await c.getModel(modelId);
      expect(model.root).to.equal(modelRoot);
      expect(model.proofSystem).to.equal(proofSystem);
      expect(model.verificationKeyDigest).to.equal(vkDigest);
      expect(model.publisher).to.equal(publisher.address);
      expect(model.active).to.equal(true);
    });

    it("相同 modelId 不能被再次登记或覆盖", async function () {
      await expect(
        c
          .connect(publisher)
          .registerModel(
            modelId,
            modelRoot,
            manifestHash,
            proofSystem,
            vkDigest,
            1,
            artifactURI,
            { value: MODEL_STAKE }
          )
      ).to.be.revertedWith("model already registered");
    });

    it("伪造派生 modelId 会被拒绝", async function () {
      const fake = ethers.id("fake-model");
      await expect(
        c
          .connect(publisher)
          .registerModel(
            fake,
            modelRoot,
            manifestHash,
            proofSystem,
            vkDigest,
            1,
            artifactURI,
            { value: MODEL_STAKE }
          )
      ).to.be.revertedWith("model id mismatch");
    });
  });

  describe("用户请求与服务商响应", function () {
    it("未质押服务商不能接收请求", async function () {
      const inputHash = bytes32Hex(z.inputDigest([4, 7]));
      const configHash = bytes32Hex(z.configDigest({ temperature: 0 }));
      const nonce = ethers.id("nonce:unbonded");
      const id = await c.deriveRequestId(
        requester.address,
        challenger.address,
        modelId,
        inputHash,
        configHash,
        nonce
      );
      await expect(
        c
          .connect(requester)
          .createRequest(
            id,
            modelId,
            inputHash,
            configHash,
            nonce,
            challenger.address
          )
      ).to.be.revertedWith("provider not bonded");
    });

    it("只有指定服务商能提交输出和证明摘要", async function () {
      const fx = await createFixtureRequest("wrong-provider");
      const outputHash = bytes32Hex(fx.artifact.outputHash);
      const evidenceDigest = bytes32Hex(fx.artifact.proofDigest);
      const statementHash = bytes32Hex(fx.artifact.statementHash);
      await expect(
        c
          .connect(challenger)
          .submitResponse(
            fx.requestId,
            outputHash,
            evidenceDigest,
            statementHash,
            scope,
            "https://audit.example/proofs/wrong.json"
          )
      ).to.be.revertedWith("not assigned provider");
    });

    it("最小内核不接受虚报采样或非 ZK 环境", async function () {
      const fx = await createFixtureRequest("scope-misclaim");
      const outputHash = bytes32Hex(fx.artifact.outputHash);
      const evidenceDigest = bytes32Hex(fx.artifact.proofDigest);
      const statementHash = bytes32Hex(fx.artifact.statementHash);
      await expect(
        c
          .connect(provider)
          .submitResponse(
            fx.requestId,
            outputHash,
            evidenceDigest,
            statementHash,
            { ...scope, coverage: 3 },
            "https://audit.example/proofs/misclaim.json"
          )
      ).to.be.revertedWith("scope coverage unsupported");
      await expect(
        c
          .connect(provider)
          .submitResponse(
            fx.requestId,
            outputHash,
            evidenceDigest,
            statementHash,
            { ...scope, env: 1 },
            "https://audit.example/proofs/misclaim-env.json"
          )
      ).to.be.revertedWith("scope env must be ZK");
    });
  });

  describe("真实零知识证明与公开复验", function () {
    it("公开验证器接受诚实证明，链上记录白名单验证者签名", async function () {
      const fx = await createFixtureRequest("valid-proof");
      const verified = z.verifyInferenceProof(
        built.publicModel,
        fx.artifact,
        fx.context
      );
      expect(verified.valid).to.equal(true);
      expect(verified.output).to.deep.equal(["1", "25", "35"]);

      const response = await submitFixtureResponse(fx);
      const signature = await signAttestation(
        verifier,
        fx,
        response,
        true
      );
      await c
        .connect(challenger)
        .attestVerification(fx.requestId, true, scope, signature);

      const request = await c.getRequest(fx.requestId);
      const evidence = await c.getEvidence(fx.requestId);
      expect(request.status).to.equal(STATUS.ProofVerified);
      expect(request.verificationValid).to.equal(true);
      expect(request.outputHash).to.equal(response.outputHash);
      expect(evidence.verifier).to.equal(verifier.address);
      expect(evidence.valid).to.equal(true);
    });

    it("篡改后的证明不能通过公开验证器", async function () {
      const fx = await createFixtureRequest("tampered-proof");
      const tampered = structuredClone(fx.artifact);
      tampered.proof.statement.output[0] = "999";
      const verified = z.verifyInferenceProof(
        built.publicModel,
        tampered,
        fx.context
      );
      expect(verified.valid).to.equal(false);
    });

    it("白名单外账户签出的验证结论会被合约拒绝", async function () {
      const fx = await createFixtureRequest("outsider-verifier");
      const response = await submitFixtureResponse(fx);
      const signature = await signAttestation(
        outsiderVerifier,
        fx,
        response,
        true
      );
      await expect(
        c
          .connect(challenger)
          .attestVerification(fx.requestId, true, scope, signature)
      ).to.be.revertedWith("signature not from verifier");
    });

    it("验证者签名同时绑定请求、模型、输入、输出、证据和验证密钥", async function () {
      const fx = await createFixtureRequest("signature-binding");
      const response = await submitFixtureResponse(fx);
      const signature = await signAttestation(
        verifier,
        fx,
        response,
        true
      );
      const domain = {
        name: "VeriAudit",
        version: "2",
        chainId,
        verifyingContract: await c.getAddress(),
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
        requestId: fx.requestId,
        modelId,
        inputHash: fx.inputHash,
        outputHash: response.outputHash,
        evidenceDigest: response.evidenceDigest,
        statementHash: response.statementHash,
        verificationKeyDigest: vkDigest,
        scopeModelRoot: scope.modelRoot,
        coverage: scope.coverage,
        env: scope.env,
        maxSkew: scope.maxSkew,
        scopeVerifier: scope.verifier,
        valid: true,
      };
      const recovered = ethers.verifyTypedData(
        domain,
        types,
        value,
        signature
      );
      expect(recovered).to.equal(verifier.address);

      const changedOutput = structuredClone(value);
      changedOutput.outputHash = ethers.id("another-output");
      expect(
        ethers.verifyTypedData(domain, types, changedOutput, signature)
      ).to.not.equal(verifier.address);
    });
  });

  describe("超时、最终确认、争议和罚没", function () {
    it("有效结论经过挑战期后可以最终确认", async function () {
      const fx = await createFixtureRequest("finalize");
      const response = await submitFixtureResponse(fx);
      const signature = await signAttestation(
        verifier,
        fx,
        response,
        true
      );
      await c.attestVerification(fx.requestId, true, scope, signature);
      await increaseTime(3601);
      await c.finalizeRequest(fx.requestId);
      const request = await c.getRequest(fx.requestId);
      expect(request.status).to.equal(STATUS.Finalized);
      expect(request.verificationValid).to.equal(true);
    });

    it("争议期结束后仲裁者才能裁决，并罚没服务商自己的质押", async function () {
      const fx = await createFixtureRequest("invalid-proof");
      const badArtifact = structuredClone(fx.artifact);
      badArtifact.proof.statement.output[0] = "999";
      expect(
        z.verifyInferenceProof(built.publicModel, badArtifact, fx.context).valid
      ).to.equal(false);

      const response = {
        outputHash: bytes32Hex(badArtifact.outputHash),
        evidenceDigest: bytes32Hex(
          z.hashCanonical(
            badArtifact.proof,
            "VeriAudit/proof-artifact/v1"
          )
        ),
        statementHash: bytes32Hex(badArtifact.statementHash),
      };
      await c
        .connect(provider)
        .submitResponse(
          fx.requestId,
          response.outputHash,
          response.evidenceDigest,
          response.statementHash,
          scope,
          "https://audit.example/proofs/invalid.json"
        );
      const signature = await signAttestation(
        verifier,
        fx,
        response,
        false
      );
      await c.attestVerification(fx.requestId, false, scope, signature);
      expect((await c.getRequest(fx.requestId)).status).to.equal(
        STATUS.ProofRejected
      );

      await c
        .connect(challenger)
        .openDispute(fx.requestId, { value: CHALLENGE_STAKE });
      await expect(
        c.connect(arbitrator).resolveDispute(fx.requestId, true)
      ).to.be.revertedWith("dispute period active");

      await increaseTime(3601);
      await c.connect(arbitrator).resolveDispute(fx.requestId, true);
      expect(await c.providerStake(provider.address)).to.equal(
        PROVIDER_STAKE / 2n
      );
      expect((await c.getRequest(fx.requestId)).status).to.equal(
        STATUS.Resolved
      );
    });

    it("超过响应截止时间仍未形成结论的请求可以过期", async function () {
      const fx = await createFixtureRequest("expired");
      await increaseTime(3601);
      await c.expireRequest(fx.requestId);
      expect((await c.getRequest(fx.requestId)).status).to.equal(
        STATUS.Expired
      );
    });
  });
});
