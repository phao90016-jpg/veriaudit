# VeriAudit

> 在本地链上核对模型登记、推理请求和证据声明，追踪争议结算。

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

提交证据时合约检查验证者授权和请求期限。只读 `checkScope` 和写入状态的 `verifyRequest` 复用相同规则，比较模型根、覆盖范围、执行环境、时间偏差。区块时间以实际交证时为准。撤销授权后，原先合法接收的证据仍可核验。

---

## 架构

```
┌──────────────────────────────────────────────┐
│  Streamlit 界面（模型登记 / 请求审计 / 证据核验 / 争议 / 记录导出） │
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

## 安装与运行

建议使用 Node.js 22 或 24、Python 3.12。在项目根目录执行以下命令。

```bash
npm ci
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npx hardhat test
python scripts/start.py
```

打开 http://127.0.0.1:8501。Windows 可在虚拟环境中运行 `python scripts/start.py`。启动器编译合约，按需拉起 Hardhat 并检查部署。退出时会关闭由它启动的临时节点。保留节点可用下面的独立进程方式。

| 终端 | 命令 | 作用 |
| --- | --- | --- |
| A | `npm run node -- --hostname 127.0.0.1` | 启动本地链，关闭时内存状态丢失 |
| B | `npm run deploy` | 新建部署，导出 ABI、区块与代码哈希，授权本地验证者 |
| B | `python experiments/seed_demo.py` | 可选，添加三条预设请求 |
| B | `python -m streamlit run app.py --server.address=127.0.0.1` | 启动审计工作台 |

更换合约后需重新部署。地址默认来自 `experiments/contract.json`。手动指定合约可设置 `CONTRACT_ADDRESS` 和 `ABI_PATH`。自动启动使用本地 127.0.0.1:8545，支持的链号为 31337。节点断开时先恢复 RPC，再重新连接。节点重置时重新部署。首次安装需要网络，编译器由 npm 锁文件提供。

## 请求审计

1. 从「模型与新请求」登记唯一的版本标识。输入文本会去除首尾空白并按 UTF-8 取 Keccak，已有摘要可填 0x 加 64 个十六进制字符。模型撤销后仍保留历史依据。
2. 输入请求标识、输入与输出，提交后自动选中对应记录。也可用侧栏创建匹配样例。样例使用文本摘要。
3. 验证者在截止前提交唯一证据。工作台展示登记根、声明根、覆盖范围、环境和交证偏差。预检通过后点击「执行核验」，交易确认后状态更新。
4. 挑战期从请求登记开始，默认 3600 秒。截止时仍可交证和挑战。到期后未交证可标记过期，声明不符可标记拒绝，及时提交的有效声明仍可核验。
5. 争议期间冻结证据。仲裁者在独立期限内裁决。服务商有责时挑战者获得挑战金与模型当前质押的一半，误报时发布者获得挑战金。仲裁逾期可退还挑战金。
6. 最近列表显示 30 条链上记录。更早记录可用原始请求名称或完整 ID 查询。「记录与导出」提供事件、交易哈希和 JSON 快照。

本地节点前五个账户分别模拟仲裁者、发布者、服务商、验证者、挑战者。界面可以操作所有角色，仅限可信本机使用。声明匹配依赖授权验证者，未对证明文件或实际执行过程做独立验证。

## 回归测试

```bash
npx hardhat test
python -m unittest discover -s test
# 在已部署的专用本地节点上额外运行会写入状态的界面用例
AUDIT_LOCAL_TEST=1 python -m unittest discover -s test -v
# 本机 Chrome 读取正在运行的工作台
SHOT_DIR=cache/screens node scripts/screenshot.js
```

## 实验复现

在专用节点上运行。E4 推进整个节点的时间，会改变其他请求的有效期。选择独立目录可保留仓库原始结果。以下为 Bash 命令。

```bash
export RESULTS_DIR="$PWD/cache/run-01"
python experiments/e1_gas.py
python experiments/e2_latency.py
python experiments/e5_dispute.py
python experiments/e4_attack.py
python experiments/e3_detection.py --demo --seed 0 --repeats 10
python experiments/plot_results.py
```

| 实验 | 测量与解释 |
| --- | --- |
| E1 | 对比独立请求登记总 Gas 和批次根提交 Gas。后者只存根与计数，链下仍需维护逐条材料 |
| E2 | 同步路径计至逐请求核验回执，异步路径含每条请求等待批次根确认的时间。两者处理内容不同 |
| E3 | 用 MMD 置换检验比较输出。合成流程写入 e3_synthetic，真实采样写入 e3_detection。单次 p 值不能直接解释为检出率 |
| E4 | 检查重复请求、声明不符、版本撤销、重复证据、过期和质押不足 |
| E5 | 记录核验通过、服务商有责和误报三种流程的交易与终态 |

E3 每轮使用独立种子生成参考样本和同源对照，按条件记录 MMD²、p 值及检出标记。CSV 和图表展示首轮，JSON 的 trials 和 rates 保存全部轮次及各条件的检出比例。ref 是同源对照。真实采样在每个提示内部置换标签。合成数据只用于检验统计程序。

真实采样需另装兼容的 PyTorch 和 Transformers，并准备本地模型目录。缺少对照时会标注跳过 swap。结果目录下的 JSON 保存模式、种子、置换次数和来源。仓库 results/ 为历史测量，旧版 E2 没有计入每个请求的完整排队时间。

```bash
python experiments/e3_detection.py --model /path/base --swap-model /path/other --n-per-prompt 5 --seed 0
```

---

## 已知限制

1. **不做真实 zk 验证**：合约只存证据摘要，验证在链下完成。
2. **仲裁中心化**：`resolveDispute` 只有 owner 能调，后续可换多签或陪审。
3. **罚没简化**：罚没发布者质押的一半。
4. **E2 延迟依赖本地链**：Hardhat 自动出块，绝对数值不可外推到公链，只能做相对比较。
5. **历史 E3 样本量有限**：25 条/条件；`swap` 因缺对照模型未跑。
6. **批量提交不逐条存证**：`submitBatch` 只存 Merkle 根，逐条记录在链下。
7. **质押退出**：当前质押没有主动赎回入口，资金仅用于本地结算。合约收款方拒收 ETH 会使支付回滚。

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
