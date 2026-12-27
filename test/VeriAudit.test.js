// 合约基础单元测试（v2）：登记 / 请求 / 证据 / 争议 / 超时
const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("VeriAudit 基础流程", function () {
  let c, owner, pub, prov, ver, chal;
  let ID, ROOT, MANIFEST;

  const STAKE = ethers.parseEther("0.01");
  const COV_FORWARD = 1;
  const ENV_TEE = 2;
  const KIND_TEE = 2;

  async function increaseTime(sec) {
    await ethers.provider.send("evm_increaseTime", [sec]);
    await ethers.provider.send("evm_mine", []);
  }

  function scope(overrides = {}) {
    return {
      modelRoot: ROOT, coverage: COV_FORWARD, env: ENV_TEE,
      maxSkew: 3600, verifier: ver.address, ...overrides,
    };
  }

  async function signEvidence(requestId, digest, kind, s) {
    const h = await c.evidenceBindingHash(requestId, digest, kind, s);
    return ver.signMessage(ethers.getBytes(h));
  }

  async function submitEvidence(requestId, digest, kind = KIND_TEE, s = scope(), signer = ver) {
    const sig = await signEvidence(requestId, digest, kind, s);
    return c.connect(signer).submitEvidence(requestId, digest, kind, s, sig);
  }

  async function signAudit(requestId, digest, nSamples, alphaBps, shiftDetected) {
    const h = await c.auditReportBindingHash(requestId, digest, nSamples, alphaBps, shiftDetected);
    return ver.signMessage(ethers.getBytes(h));
  }

  beforeEach(async function () {
    [owner, pub, prov, ver, chal] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("VeriAudit");
    c = await Factory.deploy();
    await c.waitForDeployment();

    ID = ethers.id("qwen3-0.6b-v1");
    ROOT = ethers.id("weights-root-qwen3-0.6b");
    MANIFEST = ethers.id("manifest-v1");

    await c.setVerifier(ver.address, true);
    await c.connect(pub).registerModel(ID, ROOT, MANIFEST, 1, { value: STAKE });
    await c.connect(pub).setProvider(ID, prov.address, true);
  });

  describe("模型登记", function () {
    it("质押不足会被拒", async function () {
      const id2 = ethers.id("m2");
      await expect(
        c.connect(pub).registerModel(id2, ROOT, MANIFEST, 1)
      ).to.be.revertedWith("stake too low");
    });

    it("字段与事件正确", async function () {
      const m = await c.getModel(ID);
      expect(m.root).to.equal(ROOT);
      expect(m.publisher).to.equal(pub.address);
      expect(m.active).to.equal(true);
      expect(m.version).to.equal(1);
      const t = await c.getModel(ethers.id("not-exist"));
      expect(t.active).to.equal(false);
      await expect(
        c.connect(pub).registerModel(ethers.id("m-event"), ROOT, MANIFEST, 2, { value: STAKE })
      ).to.emit(c, "ModelRegistered");
    });

    it("非发布者不能撤销", async function () {
      await expect(c.connect(prov).revokeModel(ID))
        .to.be.revertedWith("not publisher");
    });
  });

  describe("请求留痕", function () {
    it("已撤销模型不能再提交请求", async function () {
      await c.connect(pub).revokeModel(ID);
      await expect(
        c.connect(prov).submitRequest(
          ethers.id("r1"), ID, ethers.id("in"), ethers.id("out"))
      ).to.be.revertedWith("model inactive");
    });

    it("重复 requestId 被拒", async function () {
      const rid = ethers.id("r2");
      await c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"));
      await expect(
        c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"))
      ).to.be.revertedWith("dup request");
    });

    it("提交后状态为 Submitted", async function () {
      const rid = ethers.id("r3");
      await c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"));
      const r = await c.getRequest(rid);
      expect(r.status).to.equal(1n);
    });
  });

  describe("证据与核验", function () {
    let rid;
    beforeEach(async function () {
      rid = ethers.id("r-ev");
      await c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"));
    });

    it("非 scope.verifier 提交被拒", async function () {
      const s = scope({ verifier: ver.address });
      const sig = await signEvidence(rid, ethers.id("ev"), KIND_TEE, s);
      await expect(
        c.connect(chal).submitEvidence(rid, ethers.id("ev"), KIND_TEE, s, sig)
      ).to.be.revertedWith("not verifier");
    });

    it("modelRoot 不匹配时提交被拒", async function () {
      const s = scope({ modelRoot: ethers.id("wrong-root") });
      const sig = await signEvidence(rid, ethers.id("ev"), KIND_TEE, s);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), KIND_TEE, s, sig)
      ).to.be.revertedWith("scope.modelRoot mismatch");
    });

    it("coverage 不含前向时提交被拒", async function () {
      const s = scope({ coverage: 2 });
      const sig = await signEvidence(rid, ethers.id("ev"), KIND_TEE, s);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), KIND_TEE, s, sig)
      ).to.be.revertedWith("coverage lacks forward");
    });

    it("时间偏差超限时提交被拒", async function () {
      await increaseTime(100);
      const s = scope({ maxSkew: 10 });
      const sig = await signEvidence(rid, ethers.id("ev"), KIND_TEE, s);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), KIND_TEE, s, sig)
      ).to.be.revertedWith("scope.skew exceeded");
    });

    it("TEE 声明域匹配时通过，状态变 Verified", async function () {
      const s = scope();
      const digest = ethers.id("ev");
      await submitEvidence(rid, digest, KIND_TEE, s);
      await c.connect(chal).verifyRequest(rid);
      const r = await c.getRequest(rid);
      expect(r.status).to.equal(2n);
      expect(r.evidenceDigest).to.equal(digest);
    });

    it("重复证据被拒", async function () {
      const s = scope();
      await submitEvidence(rid, ethers.id("ev"), KIND_TEE, s);
      await expect(
        submitEvidence(rid, ethers.id("ev2"), KIND_TEE, s)
      ).to.be.revertedWith("evidence exists");
    });
  });

  describe("批量提交", function () {
    it("重复批次根被拒", async function () {
      const br = ethers.id("batch-1");
      await c.submitBatch(br, 10);
      await expect(c.submitBatch(br, 10)).to.be.revertedWith("dup batch");
    });
  });

  describe("超时", function () {
    it("到期前不能 expire，到期后可以", async function () {
      const rid = ethers.id("r-exp");
      await c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"));
      await expect(c.expireRequest(rid)).to.be.revertedWith("not expired yet");
      await increaseTime(3601);
      await c.expireRequest(rid);
      const r = await c.getRequest(rid);
      expect(r.status).to.equal(5n); // Expired
    });
  });

  describe("争议仲裁", function () {
    let rid, reportDigest;
    beforeEach(async function () {
      rid = ethers.id("r-dsp");
      reportDigest = ethers.id("audit-report");
      await c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"));
      await submitEvidence(rid, ethers.id("ev"), KIND_TEE, scope());
      await c.verifyRequest(rid);
    });

    async function submitReport(shift) {
      const n = 25;
      const alpha = 100;
      const sig = await signAudit(rid, reportDigest, n, alpha, shift);
      await c.connect(ver).submitAuditReport(rid, reportDigest, n, alpha, shift, sig);
    }

    it("发起争议需质押", async function () {
      await expect(c.connect(chal).openDispute(rid))
        .to.be.revertedWith("stake too low");
    });

    it("非仲裁者不能裁决", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await increaseTime(3601);
      await expect(c.connect(chal).resolveDispute(rid, true))
        .to.be.revertedWith("not owner");
    });

    it("裁定服务商有责：需欺诈报告且罚没一半", async function () {
      await submitReport(true);
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await expect(c.resolveDispute(rid, true)).to.be.revertedWith("dispute active");
      await increaseTime(3601);
      const stakeBefore = (await c.getModel(ID)).stake;
      await c.resolveDispute(rid, true);
      const r = await c.getRequest(rid);
      const d = await c.getDispute(rid);
      const m = await c.getModel(ID);
      expect(r.status).to.equal(4n); // Resolved
      expect(d.resolved).to.equal(true);
      expect(d.providerFault).to.equal(true);
      expect(m.stake).to.equal(stakeBefore - stakeBefore / 2n);
    });

    it("无欺诈报告不能判有责", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await increaseTime(3601);
      await expect(c.resolveDispute(rid, true)).to.be.revertedWith("no fraud report");
    });

    it("裁定误报：挑战者损失质押", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await increaseTime(3601);
      await c.resolveDispute(rid, false);
      const d = await c.getDispute(rid);
      expect(d.providerFault).to.equal(false);
      expect(d.resolved).to.equal(true);
    });
  });
});
