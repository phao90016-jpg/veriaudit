const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const { context } = require("./audit");

async function main() {
  if (network.name !== "localhost" || (await ethers.provider.getNetwork()).chainId !== 31337n) {
    throw new Error("只支持本地 Hardhat 链（chainId 31337）");
  }
  const { c } = await context();
  const address = await c.getAddress();
  const codeHash = ethers.keccak256(await ethers.provider.getCode(address));
  const dir = path.resolve("backend", "data");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "contract.json"), JSON.stringify({ address, chainId: 31337, codeHash }, null, 2));
  fs.writeFileSync(path.join(dir, "abi.json"), c.interface.formatJson());
  console.log("VeriAudit", address);
  console.log("Contract metadata written to backend/data/contract.json");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
