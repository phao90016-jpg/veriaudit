const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");

describe("请求一致性与结算", function () {
  const id = ethers.id("immutable-v1");
  const root = ethers.id("root");
  const rid = ethers.id("audit");
  const stake = ethers.parseEther("0.01");

  async function setup() {
    const [owner, publisher, verifier, challenger] = await ethers.getSigners();
    const c = await ethers.deployContract("VeriAudit");
    await c.setVerifier(verifier.address, true);
    await c.connect(publisher).registerModel(id, root, root, 1, { value: stake });
    await c.submitRequest(rid, id, root, root);
    const { deadline } = await c.getRequest(rid);
    const submit = (who = verifier, coverage = 1, env = 1) =>
      c.connect(who).submitEvidence(rid, root, 3, [root, coverage, env, 3600, who.address]);
    const challenge = () => c.connect(challenger).openDispute(rid, { value: stake });
    return { c, publisher, challenger, deadline, submit, challenge, verifier, owner };
  }

  it("撤销后不能覆盖原登记，历史请求仍可核验", async () => {
    const { c, publisher, submit } = await loadFixture(setup);
    await c.connect(publisher).revokeModel(id);
    await expect(c.registerModel(id, rid, root, 2, { value: stake })).to.be.revertedWith("model exists");
    await submit();
    await c.verifyRequest(rid);
    expect((await c.getModel(id)).publisher).to.equal(publisher.address);
  });

  it("提交时检查授权，撤权后仍可核验之前的记录", async () => {
    const { c, challenger, submit, verifier } = await loadFixture(setup);
    await expect(submit(challenger)).to.be.revertedWith("unauthorized verifier");
    await submit();
    await c.setVerifier(verifier.address, false);
    await c.verifyRequest(rid);
  });

  for (const [coverage, env, reason] of [[9, 1, "invalid coverage"], [1, 8, "invalid environment"], [1, 0, "scope.env empty"]]) {
    it(reason, async () => {
      const { c, submit, verifier } = await loadFixture(setup);
      await submit(verifier, coverage, env);
      expect(await c.checkScope(rid)).to.equal(reason);
      await expect(c.verifyRequest(rid)).to.be.revertedWith(reason);
    });
  }

  it("截止时交证可延后核验，无法过期或逾期挑战", async () => {
    const { c, deadline, submit, challenge } = await loadFixture(setup);
    await time.setNextBlockTimestamp(deadline);
    await submit();
    await expect(c.expireRequest(rid)).to.be.revertedWith("evidence exists");
    await c.verifyRequest(rid);
    await expect(challenge()).to.be.revertedWith("challenge closed");
  });

  it("截止后一秒拒收，允许过期", async () => {
    const { c, deadline, submit } = await loadFixture(setup);
    await time.setNextBlockTimestamp(deadline + 1n);
    await expect(submit()).to.be.revertedWith("evidence deadline passed");
    await c.expireRequest(rid);
  });

  it("截止前一秒可交证，截止时可挑战", async () => {
    const { deadline, submit, challenge } = await loadFixture(setup);
    await time.setNextBlockTimestamp(deadline - 1n);
    await submit();
    await challenge();
  });

  it("冻结争议，仲裁超时退款且不扣款", async () => {
    const { c, submit, challenger, challenge } = await loadFixture(setup);
    await challenge();
    await expect(submit()).to.be.revertedWith("bad status");
    await expect(c.refundDispute(rid)).to.be.revertedWith("arbitration pending");
    await time.increaseTo((await c.getDispute(rid)).deadline + 1n);
    await expect(c.resolveDispute(rid, true)).to.be.revertedWith("arbitration closed");
    await expect(c.refundDispute(rid)).to.changeEtherBalance(challenger, stake);
    expect((await c.getRequest(rid)).status).to.equal(6);
    await expect(c.refundDispute(rid)).to.be.revertedWith("bad status");
  });

  for (const fault of [true, false]) {
    it(fault ? "挑战者收回本金和罚没额" : "发布者收到误报质押", async () => {
      const { c, publisher, challenger, challenge } = await loadFixture(setup);
      await challenge();
      const slash = fault ? stake / 2n : 0n;
      await expect(c.resolveDispute(rid, fault)).to.changeEtherBalance(
        fault ? challenger : publisher, stake + slash);
      expect((await c.getModel(id)).stake).to.equal(stake - slash);
      await expect(c.resolveDispute(rid, fault)).to.be.revertedWith("resolved");
    });
  }

  it("不匹配的声明仅能在挑战期后标记拒绝", async () => {
    const { c, submit, verifier, deadline } = await loadFixture(setup);
    await submit(verifier, 2, 1);
    await expect(c.rejectRequest(rid)).to.be.revertedWith("challenge pending");
    await time.increaseTo(deadline + 1n);
    await expect(c.rejectRequest(rid)).to.emit(c, "RequestRejected");
    expect((await c.getRequest(rid)).status).to.equal(7);
    expect((await c.getEvidence(rid)).exists).to.equal(true);
  });

  it("按时提交有效证据后不能错误终结", async () => {
    const { c, deadline, submit } = await loadFixture(setup);
    await submit();
    await time.increaseTo(deadline + 1n);
    await expect(c.rejectRequest(rid)).to.be.revertedWith("scope matches");
    await c.verifyRequest(rid);
  });

  it("验证者授权和挑战期限受管理员控制", async () => {
    const { c, publisher, verifier } = await loadFixture(setup);
    await expect(c.connect(publisher).setVerifier(verifier.address, false)).to.be.revertedWith("not owner");
    await expect(c.setVerifier(ethers.ZeroAddress, true)).to.be.revertedWith("bad verifier");
    await expect(c.setChallengePeriod(0)).to.be.revertedWith("bad period");
  });

  it("模型撤销不改变已登记请求的模型根", async () => {
    const { c, publisher, submit } = await loadFixture(setup);
    await submit();
    await c.connect(publisher).revokeModel(id);
    expect(await c.checkScope(rid)).to.equal("");
  });
});
