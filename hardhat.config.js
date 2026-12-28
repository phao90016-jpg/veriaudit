require("@nomicfoundation/hardhat-toolbox");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.20",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
  networks: {
    hardhat: {
      chainId: 31337,
    },
    localhost: {
      url: "http://127.0.0.1:9545",
      chainId: 31337,
      // Qwen 推理和局部 ZK 证明含数秒 CPU 计算；长连接在此期间空闲后，
      // Node/Undici 可能在下一次 RPC 复用时返回 ECONNRESET。本地演示统一用短连接。
      httpHeaders: {
        Connection: "close",
      },
    },
  },
};
