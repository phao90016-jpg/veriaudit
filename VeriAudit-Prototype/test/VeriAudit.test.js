const {expect} = require("chai");
const {ethers} = require("hardhat");
const {loadFixture,time} = require("@nomicfoundation/hardhat-network-helpers");
const {context,hash,model,key,root,stake} = require("../scripts/audit");
const id = hash("request"), other = hash("other");
async function setup() {
  const x = await context();
  await x.register();
  await x.request(id);
  return x;
}

describe("VeriAudit", function () {
  let x,c,pub,user;
  beforeEach(async function () {
    x = await loadFixture(setup);
    ({c,pub,user} = x);
  });
  const rejected = (tx,reason) => expect(tx).to.be.revertedWith(reason);
  it("rejects zero stake",()=>rejected(pub.registerModel(other,1,root),"stake too low"));
  it("immutable version",()=>rejected(user.registerModel(model,1,root,{value:stake}),"version exists"));
  it("publisher owns later versions",()=>rejected(user.registerModel(model,2,root,{value:stake}),"not publisher"));
  it("requires provider stake owner",()=>rejected(user.submitRequest(other,key,id,id,id),"not publisher"));
  it("unique request",()=>rejected(x.request(id),"duplicate request"));
  it("requires configuration",()=>rejected(x.request(other,id,id,ethers.ZeroHash),"empty commitment"));
  it("no requests after revocation",async()=>{
    await pub.revokeModel(key);
    await rejected(x.request(other),"inactive");
  });
  it("snapshot survives update and revocation",async()=>{
    await pub.registerModel(model,2,other,{value:stake});
    await pub.revokeModel(key);
    await x.submit(id);
    await expect(c.verifyRequest(id)).to.emit(c,"RequestVerified");
  });
  it("admin controls admission",()=>expect(user.setVerifier(x.challenger,true)).to.be.revertedWithCustomError(c,"OwnableUnauthorizedAccount"));
  it("rejects self attestation",()=>rejected(x.submit(id,{signer:x.challenger}),"not verifier"));
  it("supports relays and prospective revocation",async()=>{
    await user.submitEvidence(...await x.sign(id));
    await c.setVerifier(x.verifier,false);
    await c.verifyRequest(id);
    await x.request(other);
    await rejected(x.submit(other),"not verifier");
  });
  for (const [field,value] of Object.entries({digest:other,uri:"changed",kind:1,nonce:33})) {
    it("binds "+field,async()=>{
      const args = await x.sign(id);
      args[1][field] = value;
      await rejected(c.submitEvidence(...args),"signature mismatch");
    });
  }
  for (const [name,opts] of Object.entries({
    chain:{domain:{chainId:1}},contract:{domain:{verifyingContract:ethers.ZeroAddress}},
    request:{message:{requestId:other}},snapshot:{message:{requestHash:other}},scope:{message:{scopeHash:other}}
  })) it("binds "+name,()=>rejected(x.submit(id,opts),"signature mismatch"));
  it("rejects nonce reuse across kinds",async()=>{
    await x.submit(id,{fields:{nonce:1}});
    await rejected(x.submit(id,{fields:{kind:1,nonce:1}}),"nonce used");
  });
  it("supports multiple kinds once each",async()=>{
    await x.submit(id);
    await x.submit(id,{fields:{kind:2}});
    await rejected(x.submit(id),"duplicate evidence");
    expect((await c.getEvidence(id,2)).kind).to.equal(2);
  });
  it("requires evidence",()=>rejected(c.verifyRequest(id),"no pending evidence"));
  it("checks root",()=>rejected(x.submit(id,{scope:{modelRoot:other}}),"root mismatch"));
  it("checks coverage",()=>rejected(x.submit(id,{scope:{coverage:0}}),"scope mismatch"));
  it("caps skew",()=>rejected(x.submit(id,{scope:{maxSkew:3601}}),"invalid skew"));
  it("checks actual skew",()=>rejected(x.submit(id,{scope:{maxSkew:0}}),"invalid skew"));
  it("rejects stale signature",async()=>{
    const args = await x.sign(id);
    await time.increase(901);
    await rejected(c.submitEvidence(...args),"invalid time");
  });
  it("rejects future signature",async()=>rejected(x.submit(id,{fields:{issuedAt:await time.latest()+20}}),"invalid time"));
  it("allows timely evidence verified late",async()=>{
    await x.submit(id);
    await time.increase(3601);
    await rejected(c.expireRequest(id),"not expirable");
    await c.verifyRequest(id);
    expect((await c.getRequest(id)).status).to.equal(2);
  });
  it("timeout lifecycle",async()=>{
    await rejected(c.expireRequest(id),"not expirable");
    await time.increase(3601);
    await rejected(x.submit(id),"evidence late");
    await c.expireRequest(id);
    expect((await c.getRequest(id)).status).to.equal(5);
    await x.challenge(id);
  });
  it("forbids self challenge",async()=>{
    await x.submit(id);
    await rejected(pub.openDispute(id,id,{value:stake}),"self challenge");
  });
  it("closes challenges",async()=>{
    await x.submit(id);
    await time.increase(7201);
    await rejected(x.challenge(id),"window closed");
  });
  it("locks revoked stake through outstanding disputes",async()=>{
    await x.submit(id);
    await pub.revokeModel(key);
    await rejected(pub.releaseStake(key),"locked");
    await x.challenge(id);
    await time.increase(7201);
    await rejected(pub.releaseStake(key),"locked");
    await x.resolve(id);
    await pub.releaseStake(key);
    expect(await c.pendingWithdrawals(x.provider)).to.equal(stake/2n);
    await rejected(pub.releaseStake(key),"not releasable");
  });
  it("reserves judgment for arbiter after deadline",async()=>{
    await x.submit(id);
    await x.challenge(id);
    await rejected(c.resolveDispute(id,true,id),"not arbiter");
    await rejected(x.resolve(id),"early or missing reason");
    await time.increase(3600);
    await x.resolve(id,false);
    await rejected(x.resolve(id),"not disputed");
    await expect(pub.withdraw()).to.changeEtherBalance(x.provider,stake);
    await rejected(pub.withdraw(),"nothing due");
  });
  it("uncooperative recipient cannot block settlement or double collect",async()=>{
    const receiver = await ethers.deployContract("TestReceiver",[c]);
    await x.submit(id);
    await receiver.challenge(id,{value:stake});
    await time.increase(3601);
    await x.resolve(id);
    await rejected(receiver.collect(true),"transfer failed");
    await expect(receiver.collect(false)).to.changeEtherBalance(receiver,stake*3n/2n);
    expect(await c.pendingWithdrawals(receiver)).to.equal(0);
  });
  it("binds Merkle membership to provider and request",async()=>{
    await x.request(other);
    const a = await c.requestHash(id), b = await c.requestHash(other);
    const tree = ethers.keccak256(ethers.concat([a,b].sort()));
    await pub.submitBatch(tree,2);
    expect(await c.verifyBatchInclusion(tree,id,[b])).to.equal(true);
    expect(await c.verifyBatchInclusion(tree,other,[b])).to.equal(false);
    await rejected(pub.submitBatch(tree,2),"invalid batch");
    await user.submitBatch(a,1);
    expect(await c.verifyBatchInclusion(a,id,[])).to.equal(false);
  });
});
