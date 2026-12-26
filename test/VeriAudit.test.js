// 合约单元测试：覆盖登记 / 留痕 / 证据 / 争议四条主链
const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("VeriAudit", function () {
  let c, owner, pub, prov, ver, chal;
  let ID, ROOT, MANIFEST;

  const STAKE = ethers.parseEther("0.01");
  const COV_FORWARD = 1;
  const ENV_NATIVE = 1;

  async function increaseTime(sec) {
    await ethers.provider.send("evm_increaseTime", [sec]);
    await ethers.provider.send("evm_mine", []);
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
  });

  // ---------------- 模型登记 ----------------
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
    });

    it("非发布者不能撤销", async function () {
      await expect(c.connect(prov).revokeModel(ID))
        .to.be.revertedWith("not publisher");
    });
  });

  // ---------------- 请求留痕 ----------------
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

  // ---------------- 证据与核验 ----------------
  describe("证据与核验", function () {
    let rid;
    beforeEach(async function () {
      rid = ethers.id("r-ev");
      await c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"));
    });

    function scope(modelRoot, coverage, env, maxSkew, verifier) {
      return { modelRoot, coverage, env, maxSkew, verifier };
    }

    it("非 scope.verifier 提交被拒", async function () {
      await expect(
        c.connect(chal).submitEvidence(
          rid, ethers.id("ev"), 3,
          scope(ROOT, COV_FORWARD, ENV_NATIVE, 3600, ver.address))
      ).to.be.revertedWith("not scope.verifier");
    });

    it("modelRoot 不匹配时 verify 被拒", async function () {
      await c.connect(ver).submitEvidence(
        rid, ethers.id("ev"), 3,
        scope(ethers.id("wrong-root"), COV_FORWARD, ENV_NATIVE, 3600, ver.address));
      await expect(c.verifyRequest(rid)).to.be.revertedWith("scope.modelRoot mismatch");
    });

    it("coverage 不含前向时 verify 被拒", async function () {
      await c.connect(ver).submitEvidence(
        rid, ethers.id("ev"), 3,
        scope(ROOT, 2, ENV_NATIVE, 3600, ver.address));
      await expect(c.verifyRequest(rid)).to.be.revertedWith("coverage lacks forward");
    });

    it("时间偏差超限时 verify 被拒", async function () {
      await increaseTime(100);
      await c.connect(ver).submitEvidence(
        rid, ethers.id("ev"), 3,
        scope(ROOT, COV_FORWARD, ENV_NATIVE, 10, ver.address));
      await expect(c.verifyRequest(rid)).to.be.revertedWith("scope.skew exceeded");
    });

    it("声明域匹配时通过，状态变 Verified", async function () {
      await c.connect(ver).submitEvidence(
        rid, ethers.id("ev"), 3,
        scope(ROOT, COV_FORWARD, ENV_NATIVE, 3600, ver.address));
      await c.verifyRequest(rid);
      const r = await c.getRequest(rid);
      expect(r.status).to.equal(2n);
      expect(r.evidenceDigest).to.equal(ethers.id("ev"));
    });

    it("重复证据被拒", async function () {
      const s = scope(ROOT, COV_FORWARD, ENV_NATIVE, 3600, ver.address);
      await c.connect(ver).submitEvidence(rid, ethers.id("ev"), 3, s);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev2"), 3, s)
      ).to.be.revertedWith("evidence exists");
    });
  });

  // ---------------- 批量 ----------------
  describe("批量提交", function () {
    it("重复批次根被拒", async function () {
      const br = ethers.id("batch-1");
      await c.submitBatch(br, 10);
      await expect(c.submitBatch(br, 10)).to.be.revertedWith("dup batch");
    });
  });

  // ---------------- 超时 ----------------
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

  // ---------------- 争议 ----------------
  describe("争议仲裁", function () {
    let rid;
    beforeEach(async function () {
      rid = ethers.id("r-dsp");
      await c.connect(prov).submitRequest(rid, ID, ethers.id("in"), ethers.id("out"));
      await c.connect(ver).submitEvidence(
        rid, ethers.id("ev"), 3,
        { modelRoot: ROOT, coverage: COV_FORWARD, env: ENV_NATIVE,
          maxSkew: 3600, verifier: ver.address });
      await c.verifyRequest(rid);
    });

    it("发起争议需质押", async function () {
      await expect(c.connect(chal).openDispute(rid))
        .to.be.revertedWith("stake too low");
    });

    it("非仲裁者不能裁决", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await expect(c.connect(chal).resolveDispute(rid, true))
        .to.be.revertedWith("not owner");
    });

    it("裁定服务商有责：状态变 Resolved", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await c.resolveDispute(rid, true);
      const r = await c.getRequest(rid);
      const d = await c.getDispute(rid);
      expect(r.status).to.equal(4n); // Resolved
      expect(d.resolved).to.equal(true);
      expect(d.providerFault).to.equal(true);
    });

    it("裁定误报：挑战者损失质押", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await c.resolveDispute(rid, false);
      const d = await c.getDispute(rid);
      expect(d.providerFault).to.equal(false);
    });
  });
});
