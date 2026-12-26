# VeriAudit

> 可验证 AI 推理的区块链审计原型 —— 如何证明服务商没有调包你的模型

**课程**：《区块链导论》专题研究  
**内容**：调研综述（30+ 页）+ 原型系统 + 实验数据

---

## 这是什么

用户调用闭源大模型 API 时，只能看到 token 输出和账单，无法验证服务商实际运行的模型、精度、隐藏提示和推理预算。

VeriAudit 把「谁在什么时候用了什么模型、算出了什么」记录上链，并用**声明域 Scope** 保证证据能和请求对得上。

**核心论点：哈希只能证明「文件没变」，证明不了「这次算的是它」。**

---

## 三层防线

| 层 | 回答什么 | 手段 |
|---|---|---|
| 静态层 | 文件是不是它 | 权重哈希 + 链上模型注册表 |
| 执行层 | 这次算的是不是它 | zkML、opML、TEE 远程证明 |
| 行为层 | 输出像不像它 | 输出分布检验（MMD）、模型指纹 |

本项目做的是**审计层**：不参与计算本身，只负责登记、留痕、核验和裁决。

---

## 核心设计：声明域 Scope

一份证据要能和某次请求「拼在一起」，必须同时满足：

```solidity
struct Scope {
    bytes32 modelRoot;   // 对应哪个模型版本
    uint8   coverage;    // 1=前向 2=采样 4=工具调用
    uint8   env;         // 1=原生 2=TEE 4=ZK
    uint64  maxSkew;     // 证据与请求的最大时间偏差（秒）
    address verifier;    // 谁出的证据
}
```

`verifyRequest` 做四项检查：模型根一致、覆盖含前向、环境非空、时间偏差不超限。任一项不满足，核验就不通过。

---

## 架构

```
┌──────────────────────────────────────────────┐
│  Streamlit 界面（模型登记 / 请求与证据 / 核验 / 争议 / 审计查询） │
└──────────────────────┬───────────────────────┘
                       │ web3.py
┌──────────────────────▼───────────────────────┐
│  本地链（Hardhat node，chainId 31337）          │
│  VeriAudit.sol                                 │
│  ModelRegistry / RequestLog /                  │
│  EvidenceStore / Dispute                       │
└──────────────────────┬───────────────────────┘
                       │
        ┌──────────────┴──────────────┐
        ▼                             ▼
  实验脚本（Python）              Qwen3-0.6B
  E1–E5 + 画图                   MMD 行为检验
```

---

## 快速开始

### 前置

- Node.js 18+
- Python 3.10+
- npm

### 1. 安装依赖

```bash
npm install --include=dev
pip install -r requirements.txt
```

### 2. 编译与测试

```bash
npx hardhat compile
npx hardhat test
```

18 个测试全部通过（登记 / 留痕 / 证据 / 批量 / 超时 / 争议）。

### 3. 启动本地链

```bash
npx hardhat node
```

保持运行。

### 4. 部署合约

另开一个终端：

```bash
npx hardhat run scripts/deploy.js --network localhost
```

会打印合约地址，并生成 `experiments/abi.json`。

### 5. 造演示数据

```bash
# PowerShell
$env:RPC_URL="http://127.0.0.1:8545"
$env:CONTRACT_ADDRESS="0x5FbDB2315678afecb367f032d93F642f64180aa3"
cd experiments
python seed_demo.py
```

### 6. 启动界面

```bash
cd ..
streamlit run app.py
```

打开 http://localhost:8501。

> Windows 可以直接运行 `.\启动.ps1`，脚本会自动完成上面几步。

---

## 界面

| 页签 | 做什么 |
|---|---|
| ① 模型登记 | 填模型标识、版本、质押 → 登记模型 |
| ② 请求与证据 | 提交请求；勾选声明域（覆盖范围 / 环境 / 时间偏差）→ 提交证据 |
| ③ 核验 | 检查声明域是否一致，显示请求详情 |
| ④ 争议 | 质押发起挑战、仲裁裁决 |
| ⑤ 审计查询 | 输入请求标识，查看状态、证据、声明域与请求记录 |

左侧栏有「▶ 一键演示完整流程」按钮。

![模型登记](screenshots/01_模型登记.png)
![审计查询](screenshots/05_审计查询.png)

---

## 实验

| 编号 | 测什么 | 结果 | 文件 |
|---|---|---|---|
| E1 | 单请求上链 vs 批量 Merkle 根的 gas | 143,709 vs 51,090；N=1000 省 2,811 倍 | `results/e1_gas.csv` |
| E2 | 同步 vs 异步的端到端延迟 | p50 164.29 ms vs 8.91 ms（约 1/19） | `results/e2_latency.csv` |
| E3 | 行为层 MMD 检出率 | 换系统提示检出（p=0.005）；int8 量化未检出（p=0.174） | `results/e3_detection.csv` |
| E4 | 六类攻击是否被拦截 | 6/6 全部拦截 | `results/e4_attack.csv` |
| E5 | 三种争议流程 | 正常 / 作弊 / 误报 状态流转正确 | `results/e5_dispute.json` |

重新出图：

```bash
cd experiments
python plot_results.py
```

E3 真实模型实验（需要 torch + transformers，较慢）：

```bash
python e3_detection.py --model "C:/path/to/Qwen3-0.6B" --n-per-prompt 5
```

---

## 项目结构

```
veriaudit/
├── contracts/
│   ├── IVeriAudit.sol      合约接口
│   └── VeriAudit.sol       实现
├── test/VeriAudit.test.js  18 个单元测试
├── scripts/
│   ├── deploy.js           部署 + 导出 ABI
│   └── screenshot.js       界面截图（playwright-core）
├── experiments/
│   ├── common.py           公共工具
│   ├── e1_gas.py … e5_dispute.py
│   ├── e3_distort.py       E3 失真构造
│   ├── plot_results.py     画图
│   └── seed_demo.py        造演示数据
├── results/                CSV / JSON / figures
├── screenshots/            界面截图
├── app.py                  Streamlit 界面
├── hardhat.config.js
├── package.json
├── requirements.txt
├── 启动.ps1
└── LICENSE
```

---

## 已知限制

1. **不做真实 zk 验证**：合约只存证据摘要，验证在链下完成。
2. **仲裁中心化**：`resolveDispute` 只有 owner 能调，后续可换多签或陪审。
3. **罚没简化**：罚没发布者质押的一半。
4. **E2 延迟依赖本地链**：Hardhat 自动出块，绝对数值不可外推到公链，只能做相对比较。
5. **E3 样本量有限**：25 条/条件；`swap` 因缺对照模型未跑。
6. **批量提交不逐条存证**：`submitBatch` 只存 Merkle 根，逐条记录在链下。

---

## 模型

- **Qwen3-0.6B**（Apache 2.0）：https://huggingface.co/Qwen/Qwen3-0.6B
- 权重不入库（1.4 GB），E3 实验时本地加载。

---

## 主要参考

- Gao I, Liang P, Guestrin C. *Model Equality Testing: Which Model Is This API Serving?* ICLR 2025. arXiv:2410.20247
- Sun H, Li J, Zhang H. *zkLLM: Zero Knowledge Proofs for Large Language Models.* ACM CCS 2024. DOI: 10.1145/3658644.3670334
- Song L. *FlashProve-Next: Verifiable Inference for Production LLM APIs.* arXiv:2611.33741, 2026
- Conway K D, et al. *opML: Optimistic Machine Learning on Blockchain.* arXiv:2401.17555, 2024
- Zhu J, et al. *Confidential Computing on NVIDIA Hopper GPUs: A Performance Benchmark Study.* arXiv:2409.03992, 2024
- Ong I, et al. *RouteLLM: Learning to Route LLMs with Preference Data.* arXiv:2406.18665, 2024

---

## License

代码采用 MIT License，见 [LICENSE](LICENSE)。综述文字与引用论文的版权归各自作者所有。
