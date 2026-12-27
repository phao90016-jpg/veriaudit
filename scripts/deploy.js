// 部署 VeriAudit，并把 ABI 导出到 experiments/abi.json 供 Python 使用
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  console.log("部署账户:", deployer.address);

  const Factory = await hre.ethers.getContractFactory("VeriAudit");
  const contract = await Factory.deploy();
  await contract.waitForDeployment();

  const receipt = await contract.deploymentTransaction().wait();
  const [, , , verifier] = await hre.ethers.getSigners();
  if (verifier) await (await contract.setVerifier(verifier.address, true)).wait();
  const address = await contract.getAddress();
  console.log("VeriAudit 地址:", address);

  // 导出 ABI
  const artifact = await hre.artifacts.readArtifact("VeriAudit");
  const outDir = path.join(__dirname, "..", "experiments");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "abi.json"),
    JSON.stringify(artifact.abi, null, 2)
  );
  fs.writeFileSync(
    path.join(outDir, "contract.json"),
    JSON.stringify({
      address,
      chainId: hre.network.config.chainId,
      blockNumber: receipt.blockNumber,
      blockHash: receipt.blockHash,
      codeHash: hre.ethers.keccak256(artifact.deployedBytecode),
    }, null, 2)
  );
  console.log("ABI 已导出到 experiments/abi.json");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
