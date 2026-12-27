const {ethers:E, network} = require("hardhat");
const {time} = require("@nomicfoundation/hardhat-network-helpers");
const assert = require("node:assert/strict");
const fs = require("fs");
const {execFileSync} = require("child_process");
const {context,key,model,hash,root,stake} = require("../scripts/audit");
const txs = [];
const save = (file,obj) => fs.writeFileSync("results/"+file, JSON.stringify(obj,
  (_,v)=>typeof v==="bigint"?v.toString():v,2)+"\n");
function csv(file,rows) {
  const fields = Object.keys(rows[0]);
  fs.writeFileSync("results/"+file,[fields,...rows.map(r=>fields.map(k=>JSON.stringify(r[k])))].join("\n")+"\n");
}
async function tx(label, promise) {
  const receipt = await (await promise).wait();
  assert.equal(receipt.status,1);
  txs.push({label,hash:receipt.hash,block:receipt.blockNumber,gas:Number(receipt.gasUsed)});
  return receipt;
}
function tree(leaves) {
  const layers = [leaves];
  while (layers.at(-1).length>1) {
    const layer = layers.at(-1), next = [];
    for(let i=0;i<layer.length;i+=2)
      next.push(E.keccak256(E.concat([layer[i],layer[i+1]||layer[i]].sort())));
    layers.push(next);
  }
  return {root:layers.at(-1)[0],proof:i=>layers.slice(0,-1).map(layer=>{
    const sibling = layer[i^1] || layer[i];
    i >>= 1;
    return sibling;
  })};
}

async function gas(x) {
  const rows = [];
  for(const n of [1,4,16,64]) {
    const ids = Array.from({length:n},(_,i)=>hash("gas-"+n+"-"+i));
    let base=0, proofs=0;
    for(const id of ids) {
      for(const op of ["request","submit","verify"]) {
        const receipt = await tx("E1/"+n+"/"+id+"/"+op,op==="verify"?x.c.verifyRequest(id):x[op](id));
        base+=Number(receipt.gasUsed);
      }
    }
    const batch = tree(await Promise.all(ids.map(id=>x.c.requestHash(id))));
    const anchor = Number((await tx("E1/"+n+"/anchor",x.pub.submitBatch(batch.root,n))).gasUsed);
    for(const [i,id] of ids.entries()) {
      const args = [batch.root,id,batch.proof(i)];
      assert(await x.c.verifyBatchInclusion(...args));
      proofs+=Number((await tx("E1/"+n+"/"+id+"/proof",x.c.verifyBatchInclusion.send(...args))).gasUsed);
    }
    rows.push({n,anchor,anchor_per_record:anchor/n,base,proofs,full:base+anchor+proofs});
  }
  csv("e1_gas.csv",rows);
}
async function latency(x) {
  const rows=[],raw=[];
  for(const size of [1,10]) {
    const start = performance.now();
    const samples=[];
    for(let i=0;i<100;i+=size) {
      const queue=[];
      for(let j=0;j<size;j++) {
        const id=hash("latency-"+size+"-"+(i+j)), t=performance.now();
        await tx("E2/"+id+"/request",x.request(id));
        queue.push({id,t,ready:performance.now()});
      }
      for(const {id,t,ready} of queue) {
        const wait=performance.now()-ready;
        await tx("E2/"+id+"/evidence",x.submit(id));
        await tx("E2/"+id+"/verify",x.c.verifyRequest(id));
        const total=performance.now()-t;
        samples.push(total);
        raw.push({size,id,queue_ms:wait,total_ms:total});
      }
    }
    const elapsed=performance.now()-start;
    samples.sort((a,b)=>a-b);
    rows.push({size,n:samples.length,p50_ms:samples[49],p95_ms:samples[94],p99_ms:samples[98],rps:100000/elapsed});
  }
  csv("e2_latency.csv",rows);
  csv("e2_samples.csv",raw);
}
async function attacks(x) {
  const rows=[],id=hash("attack"), {c,user}=x;
  await x.request(id);
  const cases = ["duplicate request","immutable model version","provider-only request",
    "unauthorized attestation","model-root mismatch","maxSkew cap","cross-chain signature",
    "cross-request replay","duplicate evidence per kind","self-challenge","evidenced request cannot expire",
    "late evidence","early judgment","double judgment"];
  async function check(role,sequence,expected,fn) {
    await assert.rejects(fn,err=>c.interface.parseError(err.data).args[0]===expected);
    rows.push({test:cases[rows.length],role,sequence,expected,actual:"reverted: "+expected});
  }
  await check("provider","request twice","duplicate request",()=>x.request(id));
  await check("other","replace version","version exists",()=>user.registerModel(model,1,root,{value:stake}));
  await check("other","submit as provider","not publisher",()=>user.submitRequest(root,key,id,id,id));
  await check("other","self attest","not verifier",()=>x.submit(id,{signer:x.challenger}));
  await check("verifier","change root","root mismatch",()=>x.submit(id,{scope:{modelRoot:id}}));
  await check("verifier","inflate skew","invalid skew",()=>x.submit(id,{scope:{maxSkew:99999}}));
  await check("relay","other chain","signature mismatch",()=>x.submit(id,{domain:{chainId:1}}));
  const second=hash("second");
  await x.request(second);
  const [,e,sig]=await x.sign(id);
  await check("relay","reuse signature on second request","signature mismatch",()=>c.submitEvidence(second,e,sig));
  await x.submit(id);
  await check("verifier","duplicate evidence","duplicate evidence",()=>x.submit(id));
  await check("provider","self challenge","self challenge",()=>x.pub.openDispute(id,id,{value:stake}));
  await time.increase(3601);
  await check("other","expire evidenced request","not expirable",()=>c.expireRequest(id));
  await check("verifier","late evidence","evidence late",()=>x.submit(second));
  await x.challenge(id);
  await check("arbiter","judge early","early or missing reason",()=>x.resolve(id));
  await time.increase(3601);
  await x.resolve(id,false);
  await check("arbiter","judge twice","not disputed",()=>x.resolve(id));
  await x.pub.withdraw();
  assert.equal(rows.length,cases.length);
  csv("e4_attack.csv",rows);
}
async function disputes(x) {
  const rows=[],{c,judge,provider,challenger}=x;
  const status=async id=>Number((await c.getRequest(id)).status);
  for(const scenario of ["normal","false_alarm","timeout","fault"]) {
    const id=hash(scenario);
    await tx("E5/"+scenario+"/request",x.request(id));
    if(scenario==="timeout") {
      await time.increase(3601);
      await tx("E5/timeout",c.expireRequest(id));
      assert.equal(await status(id),5);
    } else {
      const report={observed:scenario==="fault"?hash("different output"):hash("output")};
      await tx("E5/"+scenario+"/evidence",x.submit(id,{fields:{digest:hash(JSON.stringify(report))}}));
      await tx("E5/"+scenario+"/verify",c.verifyRequest(id));
      assert.equal(await status(id),2);
      if(scenario!=="normal") {
        const fault=report.observed!==(await c.getRequest(id)).outputHash;
        const claim=hash(JSON.stringify(report));
        await tx("E5/challenge",x.user.openDispute(id,claim,{value:stake}));
        assert.equal(await status(id),3);
        await time.increaseTo((await c.disputes(id)).deadline);
        const receipt=await tx("E5/judge",x.resolve(id,fault));
        const payout=fault?stake*3n/2n:stake;
        const event=c.interface.parseLog(receipt.logs[0]);
        assert.equal(event.name,"DisputeResolved");
        assert.deepEqual([...event.args],[id,fault,payout,judge.address,hash("reason")]);
        assert.equal(await status(id),4);
        await assert.rejects(()=>x.resolve(id),err=>c.interface.parseError(err.data).args[0]==="not disputed");
        const recipient=fault?challenger:provider;
        assert.equal(await c.pendingWithdrawals(recipient),payout);
        const before=await E.provider.getBalance(recipient);
        const withdrawal=await tx("E5/withdraw",c.connect(recipient).withdraw());
        assert.equal(await E.provider.getBalance(recipient),before+payout-withdrawal.fee);
        rows.push({scenario,id,status:4,report,claim,payout,recipient:recipient.address});
        continue;
      }
    }
    rows.push({scenario,id,status:await status(id)});
  }
  save("e5_dispute.json",rows);
}
function git(args, fallback = "") {
  try {
    return execFileSync("git", args, {stdio:["ignore","pipe","ignore"]}).toString().trim();
  } catch {
    return fallback;
  }
}
async function main() {
  assert.equal(network.name,"hardhat");
  const x=await context();
  await tx("register",x.register());
  const roles=Object.fromEntries(["owner","provider","verifier","challenger","judge"].map(k=>[k,x[k].address]));
  assert.equal(new Set(Object.values(roles)).size,5);
  for(const run of [gas,latency,attacks,disputes]) {
    console.log(run.name);
    await run(x);
  }
  save("transactions.json",txs);
  save("manifest.json",{utc:new Date(),command:"npm run bench",node:process.version,
    chainId:(await E.provider.getNetwork()).chainId,contract:await x.c.getAddress(),roles,root,
    git:git(["rev-parse","HEAD"],"unversioned"),
    dirty:Boolean(git(["status","--short"],"")),
    sources:Object.fromEntries(["contracts/VeriAudit.sol","contracts/IVeriAudit.sol","scripts/audit.js","experiments/bench.js","package-lock.json"].map(f=>[f,E.sha256(fs.readFileSync(f))]))});
}
main().catch(err=>{console.error(err);process.exitCode=1});
