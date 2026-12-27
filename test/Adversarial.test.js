// 对抗测试：把「不诚实服务商 / 攻击者 / 恶意挑战者」的路径变成可执行断言。
const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("VeriAudit 对抗与安全不变量", function () {
  let c, owner, pub, prov, pubB, ver, chal, attacker, unauth, falseChal;
  const STAKE = ethers.parseEther("0.01");
  const ID = ethers.id("model-A");
  const ROOT = ethers.id("root-A");
  const MANIFEST = ethers.id("manifest-A");
  const ID_B = ethers.id("model-B");
  const ROOT_B = ethers.id("root-B");

  function scope(overrides = {}) {
    return {
      modelRoot: ROOT, coverage: 1, env: 2, maxSkew: 3600,
      verifier: ver.address, ...overrides,
    };
  }

  async function increaseTime(sec) {
    await ethers.provider.send("evm_increaseTime", [sec]);
    await ethers.provider.send("evm_mine", []);
  }

  async function signEvidence(requestId, digest, kind, s, signer = ver) {
    const h = await c.evidenceBindingHash(requestId, digest, kind, s);
    return signer.signMessage(ethers.getBytes(h));
  }

  async function submitEvidence(requestId, digest, kind = 2, s = scope(),
                                signer = ver) {
    const sig = await signEvidence(requestId, digest, kind, s, signer);
    return c.connect(signer).submitEvidence(requestId, digest, kind, s, sig);
  }

  async function signAudit(requestId, digest, nSamples, alphaBps, shift, signer = ver) {
    const h = await c.auditReportBindingHash(requestId, digest, nSamples, alphaBps, shift);
    return signer.signMessage(ethers.getBytes(h));
  }

  async function submitReport(requestId, shift, opts = {}) {
    const digest = opts.digest ?? ethers.id("audit-report");
    const n = opts.n ?? 25;
    const alpha = opts.alpha ?? 100;
    const signer = opts.signer ?? ver;
    const sender = opts.sender ?? ver;
    const sig = await signAudit(requestId, digest, n, alpha, shift, signer);
    return c.connect(sender).submitAuditReport(requestId, digest, n, alpha, shift, sig);
  }

  async function makeRequest(rid, modelId = ID, from = prov) {
    await c.connect(from).submitRequest(rid, modelId, ethers.id("in"), ethers.id("out"));
  }

  async function gasOf(receipt) {
    return receipt.gasUsed * (receipt.gasPrice ?? 0n);
  }

  beforeEach(async function () {
    [owner, pub, prov, pubB, ver, chal, attacker, unauth, falseChal] =
      await ethers.getSigners();
    const Factory = await ethers.getContractFactory("VeriAudit");
    c = await Factory.deploy();
    await c.waitForDeployment();
    await c.setVerifier(ver.address, true);
    await c.connect(pub).registerModel(ID, ROOT, MANIFEST, 1, { value: STAKE });
    await c.connect(pub).setProvider(ID, prov.address, true);
  });

  // ------------------------------------------------------------------
  // 登记与权限
  // ------------------------------------------------------------------
  describe("模型登记与授权", function () {
    it("攻击者不能覆盖已登记模型（抢注失败）", async function () {
      await expect(
        c.connect(attacker).registerModel(
          ID, ethers.id("evil-root"), ethers.id("evil-manifest"), 2, { value: STAKE })
      ).to.be.revertedWith("model exists");
      const m = await c.getModel(ID);
      expect(m.publisher).to.equal(pub.address);
      expect(m.root).to.equal(ROOT);
      expect(m.stake).to.equal(STAKE);
    });

    it("已撤销模型 ID 不可复用（防覆盖/历史根保留）", async function () {
      await c.connect(pub).revokeModel(ID);
      await expect(
        c.connect(attacker).registerModel(
          ID, ethers.id("evil-root"), ethers.id("evil-manifest"), 2, { value: STAKE })
      ).to.be.revertedWith("model exists");
      await expect(
        c.connect(pub).registerModel(
          ID, ethers.id("v2-root"), ethers.id("v2-manifest"), 2, { value: STAKE })
      ).to.be.revertedWith("model exists");
      const m = await c.getModel(ID);
      expect(m.active).to.equal(false);
      expect(m.root).to.equal(ROOT);
      expect(m.publisher).to.equal(pub.address);
    });

    it("零质押/零版本/零清单被拒", async function () {
      await expect(
        c.connect(pub).registerModel(ethers.id("m-nostake"), ROOT, MANIFEST, 1)
      ).to.be.revertedWith("stake too low");
      await expect(
        c.connect(pub).registerModel(ethers.id("m-v0"), ROOT, MANIFEST, 0, { value: STAKE })
      ).to.be.revertedWith("bad version");
      await expect(
        c.connect(pub).registerModel(ethers.id("m-m0"), ROOT, ethers.ZeroHash, 1, { value: STAKE })
      ).to.be.revertedWith("bad manifest");
    });

    it("未授权地址不能提交请求；发布者可授权多个 provider", async function () {
      await expect(
        c.connect(unauth).submitRequest(
          ethers.id("r-unauth"), ID, ethers.id("in"), ethers.id("out"))
      ).to.be.revertedWith("provider not authorized");
      await expect(
        c.connect(attacker).setProvider(ID, attacker.address, true)
      ).to.be.revertedWith("not publisher");
      await c.connect(prov).submitRequest(
        ethers.id("r-prov"), ID, ethers.id("in"), ethers.id("out"));
      await c.connect(pub).submitRequest(
        ethers.id("r-pub"), ID, ethers.id("in"), ethers.id("out"));
      await expect(
        c.connect(unauth).submitRequest(
          ethers.id("r-unauth2"), ID, ethers.id("in"), ethers.id("out"))
      ).to.be.revertedWith("provider not authorized");
    });

    it("发布者撤销 provider 授权后该 provider 不能提交", async function () {
      await c.connect(pub).setProvider(ID, prov.address, false);
      await expect(
        c.connect(prov).submitRequest(
          ethers.id("r-revoked-prov"), ID, ethers.id("in"), ethers.id("out"))
      ).to.be.revertedWith("provider not authorized");
    });
  });

  // ------------------------------------------------------------------
  // 证据伪造 / 绑定
  // ------------------------------------------------------------------
  describe("证据的真实性、绑定与 Scope", function () {
    let rid;
    beforeEach(async function () {
      rid = ethers.id("r-ev");
      await makeRequest(rid);
    });

    it("非白名单地址自封 verifier 被拒", async function () {
      const s = scope({ verifier: attacker.address });
      const sig = await signEvidence(rid, ethers.id("fake"), 2, s, attacker);
      await expect(
        c.connect(attacker).submitEvidence(rid, ethers.id("fake"), 2, s, sig)
      ).to.be.revertedWith("unauthorized verifier");
    });

    it("白名单 verifier 地址但由攻击者签名被拒（防伪造签名）", async function () {
      const s = scope();
      const sig = await signEvidence(rid, ethers.id("fake"), 2, s, attacker);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("fake"), 2, s, sig)
      ).to.be.revertedWith("bad signature");
    });

    it("Scope.verifier 必须等于提交者", async function () {
      const s = scope({ verifier: attacker.address });
      const sig = await signEvidence(rid, ethers.id("fake"), 2, s, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("fake"), 2, s, sig)
      ).to.be.revertedWith("not scope.verifier");
    });

    it("证据签名不能重放到另一请求", async function () {
      const rid2 = ethers.id("r-ev-2");
      await makeRequest(rid2);
      const s = scope();
      const sig = await signEvidence(rid, ethers.id("ev"), 2, s, ver);
      await expect(
        c.connect(ver).submitEvidence(rid2, ethers.id("ev"), 2, s, sig)
      ).to.be.revertedWith("bad signature");
    });

    it("修改 digest / kind 后原签名失效", async function () {
      const s = scope();
      const sig = await signEvidence(rid, ethers.id("ev"), 2, s, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev-changed"), 2, s, sig)
      ).to.be.revertedWith("bad signature");
      // kind=1 时 env 必须是 ZK；这里也会被 kind/env 检查先拒绝
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), 1, s, sig)
      ).to.be.revertedWith("kind/env mismatch");
    });

    it("错误 modelRoot / coverage / kind-env 被拒", async function () {
      const wrongRoot = scope({ modelRoot: ethers.id("wrong-root") });
      let sig = await signEvidence(rid, ethers.id("ev"), 2, wrongRoot, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), 2, wrongRoot, sig)
      ).to.be.revertedWith("scope.modelRoot mismatch");

      const noForward = scope({ coverage: 2 });
      sig = await signEvidence(rid, ethers.id("ev"), 2, noForward, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), 2, noForward, sig)
      ).to.be.revertedWith("coverage lacks forward");

      const zkKindTeeEnv = scope({ env: 2 });
      sig = await signEvidence(rid, ethers.id("ev"), 1, zkKindTeeEnv, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), 1, zkKindTeeEnv, sig)
      ).to.be.revertedWith("kind/env mismatch");
    });

    it("行为证据 kind=3 不能冒充单请求执行证明", async function () {
      const s = scope({ coverage: 8, env: 1 });
      const sig = await signEvidence(rid, ethers.id("behavior"), 3, s, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("behavior"), 3, s, sig)
      ).to.be.revertedWith("kind not execution proof");
    });

    it("maxSkew 超过协议上限或超过实际时间偏差被拒", async function () {
      const tooBig = scope({ maxSkew: 3601 });
      let sig = await signEvidence(rid, ethers.id("ev"), 2, tooBig, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), 2, tooBig, sig)
      ).to.be.revertedWith("bad maxSkew");

      await increaseTime(100);
      const tooSmall = scope({ maxSkew: 10 });
      sig = await signEvidence(rid, ethers.id("ev"), 2, tooSmall, ver);
      await expect(
        c.connect(ver).submitEvidence(rid, ethers.id("ev"), 2, tooSmall, sig)
      ).to.be.revertedWith("scope.skew exceeded");
    });

    it("超过请求 deadline 后不能再提交证据；到期前可 expire", async function () {
      // 用较短的 challengePeriod 让 deadline 先于 maxSkew 触发
      await c.setChallengePeriod(100);
      const ridLate = ethers.id("r-late");
      await makeRequest(ridLate);
      await increaseTime(101);
      const s = scope();
      const sig = await signEvidence(ridLate, ethers.id("ev"), 2, s, ver);
      await expect(
        c.connect(ver).submitEvidence(ridLate, ethers.id("ev"), 2, s, sig)
      ).to.be.revertedWith("evidence deadline passed");
      await c.expireRequest(ridLate);
      expect((await c.getRequest(ridLate)).status).to.equal(5n);
    });

    it("已有及时证据的请求不会被 expire 作废，超时后仍可 verify", async function () {
      await submitEvidence(rid, ethers.id("ev"));
      await increaseTime(3601);
      await expect(c.expireRequest(rid)).to.be.revertedWith("evidence exists");
      await c.verifyRequest(rid);
      expect((await c.getRequest(rid)).status).to.equal(2n);
    });

    it("重复证据被拒（不能覆盖第一条）", async function () {
      await submitEvidence(rid, ethers.id("ev1"));
      await expect(submitEvidence(rid, ethers.id("ev2")))
        .to.be.revertedWith("evidence exists");
      expect((await c.getEvidence(rid)).digest).to.equal(ethers.id("ev1"));
    });

    it("仅白名单 verifier 的 ZK/TEE 证据可以触发 Verified", async function () {
      await submitEvidence(rid, ethers.id("ev"));
      await c.connect(attacker).verifyRequest(rid);
      const r = await c.getRequest(rid);
      expect(r.status).to.equal(2n);
      expect(r.evidenceDigest).to.equal(ethers.id("ev"));
    });
  });

  // ------------------------------------------------------------------
  // 行为审计报告
  // ------------------------------------------------------------------
  describe("行为审计报告（分布级证据）", function () {
    let rid;
    beforeEach(async function () {
      rid = ethers.id("r-audit");
      await makeRequest(rid);
    });

    it("报告不能使请求变成 Verified", async function () {
      await submitReport(rid, true, { digest: ethers.id("rep-1") });
      const r = await c.getRequest(rid);
      expect(r.status).to.equal(1n); // 仍是 Submitted
      await expect(c.verifyRequest(rid)).to.be.revertedWith("no evidence");
      expect((await c.getAuditReport(rid)).shiftDetected).to.equal(true);
      expect((await c.getAuditReport(rid)).auditor).to.equal(ver.address);
    });

    it("非白名单 / 坏签名 / 样本不足 / alpha 非法被拒", async function () {
      const digest = ethers.id("rep");
      let sig = await signAudit(rid, digest, 25, 100, true, attacker);
      await expect(
        c.connect(attacker).submitAuditReport(rid, digest, 25, 100, true, sig)
      ).to.be.revertedWith("unauthorized verifier");

      await expect(
        c.connect(ver).submitAuditReport(rid, digest, 25, 100, true, sig)
      ).to.be.revertedWith("unauthorized verifier");

      const sigTooFew = await signAudit(rid, digest, 3, 100, true, ver);
      await expect(
        c.connect(ver).submitAuditReport(rid, digest, 3, 100, true, sigTooFew)
      ).to.be.revertedWith("too few samples");

      const sigAlpha0 = await signAudit(rid, digest, 25, 0, true, ver);
      await expect(
        c.connect(ver).submitAuditReport(rid, digest, 25, 0, true, sigAlpha0)
      ).to.be.revertedWith("bad alpha");
    });

    it("报告重复、报告过期、报告跨请求重放被拒", async function () {
      await submitReport(rid, false, { digest: ethers.id("rep-dup") });
      await expect(submitReport(rid, false, { digest: ethers.id("rep-dup") }))
        .to.be.revertedWith("report exists");

      const rid2 = ethers.id("r-audit-2");
      const rid3 = ethers.id("r-audit-3");
      await makeRequest(rid2);
      await makeRequest(rid3);
      const sig2 = await signAudit(rid2, ethers.id("rep-2"), 25, 100, true, ver);
      // 用 rid2 的签名去提交 rid3：绑定不同，恢复出的地址不是白名单审计员
      await expect(
        c.connect(ver).submitAuditReport(rid3, ethers.id("rep-2"), 25, 100, true, sig2)
      ).to.be.revertedWith("unauthorized verifier");

      const ridLate = ethers.id("r-audit-late");
      await makeRequest(ridLate);
      await increaseTime(3601);
      const sig3 = await signAudit(ridLate, ethers.id("rep-late"), 25, 100, true, ver);
      await expect(
        c.connect(ver).submitAuditReport(ridLate, ethers.id("rep-late"), 25, 100, true, sig3)
      ).to.be.revertedWith("audit after deadline");
    });

    it("报告字段与签名绑定：修改 shiftDetected 后原签名失效", async function () {
      const digest = ethers.id("rep-bind");
      const sig = await signAudit(rid, digest, 25, 100, true, ver);
      await expect(
        c.connect(ver).submitAuditReport(rid, digest, 25, 100, false, sig)
      ).to.be.revertedWith("unauthorized verifier");
    });
  });

  // ------------------------------------------------------------------
  // 争议裁决与资金流
  // ------------------------------------------------------------------
  describe("争议、罚没与赔付", function () {
    let rid;
    beforeEach(async function () {
      rid = ethers.id("r-dispute");
      await makeRequest(rid);
      await submitEvidence(rid, ethers.id("ev"));
      await c.verifyRequest(rid);
    });

    it("只有 owner 能裁决；仲裁超时后只能退款", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await expect(c.connect(chal).resolveDispute(rid, false))
        .to.be.revertedWith("not owner");
      await increaseTime(3601);
      await expect(c.resolveDispute(rid, false))
        .to.be.revertedWith("arbitration closed");
      const before = await ethers.provider.getBalance(chal.address);
      const tx = await c.connect(chal).refundDispute(rid);
      const receipt = await tx.wait();
      expect(await ethers.provider.getBalance(chal.address))
        .to.equal(before - await gasOf(receipt) + STAKE);
      expect((await c.getRequest(rid)).status).to.equal(6n);
      expect(await c.activeDisputes(ID)).to.equal(0n);
    });

    it("无欺诈报告不得判有责；误报时挑战者质押归发布者", async function () {
      const pubBefore = await ethers.provider.getBalance(pub.address);
      const chalBefore = await ethers.provider.getBalance(chal.address);
      const openTx = await c.connect(chal).openDispute(rid, { value: STAKE });
      const openReceipt = await openTx.wait();
      await expect(c.resolveDispute(rid, true)).to.be.revertedWith("no fraud report");
      await c.resolveDispute(rid, false);
      const pubAfter = await ethers.provider.getBalance(pub.address);
      const chalAfter = await ethers.provider.getBalance(chal.address);
      expect(pubAfter - pubBefore).to.equal(STAKE);
      expect(chalBefore - chalAfter).to.equal(STAKE + await gasOf(openReceipt));
      const d = await c.getDispute(rid);
      expect(d.providerFault).to.equal(false);
      expect(d.resolved).to.equal(true);
      expect(await c.activeDisputes(ID)).to.equal(0n);
      const m = await c.getModel(ID);
      expect(m.stake).to.equal(STAKE);
    });

    it("有欺诈报告不得判无责；判有责时罚没一半并赔付挑战者", async function () {
      await submitReport(rid, true, { digest: ethers.id("fraud-report") });
      const pubBefore = await ethers.provider.getBalance(pub.address);
      const chalBefore = await ethers.provider.getBalance(chal.address);
      const openTx = await c.connect(chal).openDispute(rid, { value: STAKE });
      const openReceipt = await openTx.wait();
      await expect(c.resolveDispute(rid, false)).to.be.revertedWith("fraud report exists");
      const stakeBefore = (await c.getModel(ID)).stake;
      await c.resolveDispute(rid, true);
      const m = await c.getModel(ID);
      const slash = stakeBefore / 2n;
      expect(m.stake).to.equal(stakeBefore - slash);
      expect(pubBefore - await ethers.provider.getBalance(pub.address)).to.equal(0n);
      const chalAfter = await ethers.provider.getBalance(chal.address);
      // 挑战者拿回自己的质押 + 罚没的一半；只支付了 openDispute 的 gas
      expect(chalAfter - chalBefore).to.equal(slash - await gasOf(openReceipt));
      const d = await c.getDispute(rid);
      expect(d.providerFault).to.equal(true);
      expect(d.reportDigest).to.equal(ethers.id("fraud-report"));
      expect(d.reporter).to.equal(ver.address);
    });

    it("同一请求不能重复开争议；模型未质押/无请求不能开", async function () {
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await expect(
        c.connect(chal).openDispute(rid, { value: STAKE })
      ).to.be.revertedWith("bad status");
      await expect(
        c.connect(chal).openDispute(ethers.id("no-such-request"), { value: STAKE })
      ).to.be.revertedWith("bad status");
    });
  });

  // ------------------------------------------------------------------
  // 质押提现
  // ------------------------------------------------------------------
  describe("质押与提现", function () {
    it("活跃模型不可提现；非发布者不可提现；撤销后可提现", async function () {
      await expect(c.connect(pub).withdrawStake(ID, STAKE))
        .to.be.revertedWith("model active");
      await c.connect(pub).revokeModel(ID);
      await expect(c.connect(attacker).withdrawStake(ID, STAKE))
        .to.be.revertedWith("not publisher");
      await expect(c.connect(pub).withdrawStake(ID, STAKE + 1n))
        .to.be.revertedWith("bad amount");
      const before = await ethers.provider.getBalance(pub.address);
      const tx = await c.connect(pub).withdrawStake(ID, STAKE);
      const receipt = await tx.wait();
      const after = await ethers.provider.getBalance(pub.address);
      expect(after - before).to.equal(STAKE - await gasOf(receipt));
      expect((await c.getModel(ID)).stake).to.equal(0n);
    });

    it("活跃争议期间不可提现；争议结束且撤销后可提现", async function () {
      const rid = ethers.id("r-withdraw");
      await makeRequest(rid);
      await c.connect(chal).openDispute(rid, { value: STAKE });
      await c.connect(pub).revokeModel(ID);
      await expect(c.connect(pub).withdrawStake(ID, STAKE))
        .to.be.revertedWith("dispute active");
      await c.resolveDispute(rid, false);
      await c.connect(pub).withdrawStake(ID, STAKE);
      expect((await c.getModel(ID)).stake).to.equal(0n);
    });
  });
});
