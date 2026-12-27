const {ethers: E} = require("hardhat");
const abi = E.AbiCoder.defaultAbiCoder();
const hash = E.id, stake = E.parseEther("0.01");
const keyOf = (id, version) => E.keccak256(abi.encode(["bytes32","uint32"],[id,version]));
const model = hash("qwen3-0.6b"), key = keyOf(model,1);
const root = require("../results/model.json").root;
const config = hash(JSON.stringify({max_tokens:16,seed:0,temperature:0.7,tools:[],top_p:0.9}));
const types = {Evidence: [
  ["requestId","bytes32"],["requestHash","bytes32"],["digest","bytes32"],["kind","uint8"],
  ["scopeHash","bytes32"],["issuedAt","uint64"],["nonce","uint256"],["uri","string"]
].map(([name,type])=>({name,type}))};

async function context(address, name="qwen3-0.6b", version=1) {
  const model = hash(name), key = keyOf(model,version);
  const [owner,provider,verifier,challenger,judge] = await E.getSigners();
  const factory = await E.getContractFactory("VeriAudit");
  const c = address ? factory.attach(address) : await factory.deploy(judge.address);
  await c.waitForDeployment();
  if (!address) await (await c.setVerifier(verifier.address,true)).wait();
  const pub = c.connect(provider), arb = c.connect(judge), user = c.connect(challenger);
  const register = () => pub.registerModel(model,version,root,{value:stake});
  const request = (id,input=hash("input"),output=hash("output"),cfg=config) =>
    pub.submitRequest(id,key,input,output,cfg);
  async function sign(id, opts={}) {
    const signer = opts.signer || verifier;
    const scope = {modelRoot:root,coverage:1,env:1,maxSkew:3600,verifier:signer.address,...opts.scope};
    const e = {digest:hash("demo"),kind:3,issuedAt:(await E.provider.getBlock("latest")).timestamp,
      nonce:E.hexlify(E.randomBytes(32)),uri:"",...opts.fields,scope};
    const domain = {name:"VeriAudit",version:"2",chainId:(await E.provider.getNetwork()).chainId,
      verifyingContract:await c.getAddress(),...opts.domain};
    const scopeHash = E.keccak256(abi.encode(["bytes32","uint8","uint8","uint64","address"],Object.values(scope)));
    const message = {...e,scopeHash,requestId:id,requestHash:await c.requestHash(id),...opts.message};
    return [id,e,await signer.signTypedData(domain,types,message)];
  }
  const submit = async (id,opts) => c.submitEvidence(...await sign(id,opts));
  const challenge = id => user.openDispute(id,hash("claim"),{value:stake});
  const resolve = (id,fault=true) => arb.resolveDispute(id,fault,hash("reason"));
  return {model,key,owner,provider,verifier,challenger,judge,c,pub,user,arb,register,request,sign,submit,challenge,resolve};
}
module.exports = {context,keyOf,model,key,root,hash,stake,config};
