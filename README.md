# VeriAudit

> 可验证 AI 推理的区块链**审计层**（v2 原型）—— 模型登记、Scope 证据绑定、行为审计与争议协议

**课程**：《区块链导论》专题研究

---

## 先说清楚：v2 能证明什么、不能证明什么

**核心论点（仍然成立）**：哈希只能证明「文件没变」，证明不了「这次算的是它」。

v2 对选题的落地方式是把「审计层」做成可信的**证据登记、绑定与争议协议**，而不是宣称原型自己完成了 zkML/TEE：

- **能**：登记真实模型清单哈希；把请求绑定到模型、输入输出与 provider；只接受白名单 verifier 对 Scope 与请求摘要签名的**执行证据**（ZK/TEE）；把独立审计员的行为 MMD 报告锚定到请求；在争议中依据「欺诈报告」罚没、依据误报没收挑战者质押；拒绝伪造/重放/过期证据与模型抢注。
- **不能**：原型不包含真实 zk 证明器或真实 TEE 硬件。测试中的 TEE 回执是**协议级仿真**（独立测量密钥对实际模型/运行策略签名）；真实部署需替换为 NVIDIA CC / TDX / zk verifier 等。行为 MMD 是**分布级**证据，不能证明某一个请求具体用了哪个模型；低功效条件下可能检不出（Stub 的 int8 量化未检出；本次真实 Qwen int8 被检出 p=0.001998），系统只能保证「不被误判为 Verified」，不能保证「一定发现」。

这比 v1 的「三层防线 / 证明没调包 / E4 6/6 全拦截」更保守，但每一条都有可执行测试支撑。设计依据见 [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md)。

---

## 这是什么

用户调用闭源大模型 API 时，只能看到 token 输出和账单，无法验证服务商实际运行的模型、精度、隐藏提示和推理预算。现实中的主要风险包括：

- **模型掉包**：声称提供模型 A，实际由模型 B 服务；
- **隐藏提示**：偷偷改系统提示、模板或安全策略；
- **精度降级**：用 int8/量化版冒充原精度；
- **证据伪造**：自己签“证明”、抢注模型、伪造请求或争议记录；
- **争议滥诉**：无证据指控、或用中心化裁决随意罚没。

VeriAudit 把「谁在什么时候、用什么模型、对什么输入算出了什么、由谁出具了什么强度的证据」记录到链上，并用**声明域 Scope**与**分层证据**约束「一份证据能证明什么」。

---

## 架构（v2）

```
┌─────────────────────────────────────────────────────────────┐
│ Streamlit 界面：模型登记 / 请求与证据 / 核验 / 审计与争议 / 查询 │
└──────────────────────────┬──────────────────────────────────┘
                           │ web3.py（本地账户签名）
┌──────────────────────────▼──────────────────────────────────┐
│ 本地链（Hardhat，chainId 31337）  VeriAudit.sol（v2）         │
│ ModelRegistry(owner+stake+providers) / RequestLog /          │
│ EvidenceStore(白名单签名+绑定) / AuditReport(行为报告) /       │
│ Dispute(期限+报告一致性+罚没+提现)                             │
└───────────────┬──────────────────────────┬──────────────────┘
                │                          │
      ┌─────────▼─────────┐      ┌─────────▼────────────────┐
      │ 独立验证者/审计员   │      │ 服务商 API 仿真器          │
      │ sim/auditor.py     │      │ sim/provider.py（真实 HTTP）│
      │ 分层 MMD + 签名     │      │ honest / swap / template / │
      │                    │      │ quantize                   │
      └────────────────────┘      └─────────┬────────────────┘
                                            │
                                  ┌─────────▼─────────┐
                                  │ Qwen3-0.6B（参考A）│
                                  │ Qwen2.5-0.5B（掉包B）│
                                  │ Stub 响应库（CI）   │
                                  └───────────────────┘
```

### 证据分级（关键设计）

| 证据 | 类型 | 绑定方式 | 链上效果 |
|---|---|---|---|
| ZK 执行证明 | `kind=1`，`env=ZK` | 白名单 verifier 对 `(chainid, contract, requestId, modelId, modelRoot, inputHash, outputHash, provider, digest, kind, coverage, env, maxSkew, verifier)` 签名 | 可 `verifyRequest` → `Verified` |
| TEE 远程证明 | `kind=2`，`env=TEE` | 同上 | 可 `verifyRequest` → `Verified` |
| 行为审计（MMD） | 链下报告 + `AuditReport` | 白名单审计员对 `(requestId, modelId, current root, reportDigest, nSamples, alphaBps, shiftDetected)` 签名；报告 JSON 摘要 = `keccak256(canonical_json)` | **仅锚定**；不能使单请求 Verified；是争议裁决依据 |
| 自报/空壳 digest | — | 未白名单或无签名 | 拒绝 |

### 声明域 Scope

```solidity
struct Scope {
    bytes32 modelRoot;   // 对应哪个模型版本
    uint8   coverage;    // 1=前向 2=采样 4=工具调用 8=行为审计
    uint8   env;         // 1=原生 2=TEE 4=ZK
    uint64  maxSkew;     // 证据与请求的最大时间偏差（秒），受协议上限约束
    address verifier;    // 白名单验证者
}
```

v2 中 `maxSkew` 不再是提交者任意填的数字：受 `maxSkewLimit` 上限约束，证据还必须在请求 `deadline` 前提交；已有及时证据的请求不会被 `expireRequest` 作废。

### 争议规则（v2）

1. 请求可以是 `Submitted` 或 `Verified`；挑战者质押 `minStake` 发起争议。
2. 争议有 `deadline`（`challengePeriod`），**截止期前 owner 也不能裁决**。
3. `providerFault=true` **必须**存在 `shiftDetected=true` 的行为审计报告；否则 revert `no fraud report`。
4. 存在 `shiftDetected=true` 报告时不得判 `providerFault=false`（`fraud report exists`）。
5. 判有责：罚没模型质押的一半 + 挑战者拿回质押；判误报：挑战者质押归发布者。
6. 活跃争议期间模型质押锁定；模型撤销后且无活跃争议才可提取剩余质押。
7. `setProvider` 只能由模型发布者调用；未授权 provider 不能提交请求。

> 仲裁者仍为 owner（中心化），但规则约束了其「无报告不得罚没、有报告不得放行」；多签/陪审是后续工作（见已知限制）。

---

## 测试流程：先注入红队测试，再优化实现

完整的威胁模型、统计方法、场景矩阵与验收标准见 **[`docs/TEST_PLAN.md`](docs/TEST_PLAN.md)**。测试分三层：

| 层 | 内容 | 运行方式 | 依赖 |
|---|---|---|---|
| L0 合约 | 基础流程 + 对抗不变量（46 个用例） | `npm test` | Node/Hardhat |
| L1 端到端 Stub | 真实本地链 + 真实 HTTP 服务商 + 独立审计员 + 争议；9 个场景 | `npm run test:e2e` | Python（不含 torch） |
| L2 真实模型 | Qwen3-0.6B 参考 vs Qwen2.5-0.5B-Instruct 掉包 / 隐藏提示 / int8 | `npm run test:e2e:real` | torch + 本地权重（不提交） |

### 真实服务商掉包怎么仿真

- `sim/provider.py` 启动真实 HTTP 服务（OpenAI 兼容 `/v1/chat/completions`、`/v1/models`），服务商在 `model`、回执与 `/v1/models` 中**始终声称提供 A**。
- 实际后端按模式：`honest`（A）、`model_swap`（B）、`hidden_prompt`（A+隐藏系统提示）、`quantize`（A int8）。
- 每次响应附带服务商签名回执与**模拟 TEE 测量回执**：独立测量密钥只对实际执行的测量值签名。诚实模式测量值=A root；任何掉包/改模板/量化模式测量值≠A root，独立验证者因此拒签执行证据。
- 独立审计员 `sim/auditor.py` 不知道模式，只通过公开 API 采样 5 个提示 × 5 条输出，与本地参考模型 A 做**按 prompt 分层的置换 MMD 检验**（修复 v1 把同 prompt 样本当独立样本的问题），报告原文、种子、逐 prompt 统计与阴性对照均落盘，并对报告摘要签名。
- 不诚实服务商还会尝试：抢注/覆盖模型、未授权提交请求、提交非白名单/伪造签名/错误 root/错误 kind-env/超限 maxSkew/过期/重放证据、无报告让 owner 罚没、伪造审计报告等。

### 场景矩阵（L1，stub 9/9 通过；L2 真实模型结果见下）

| ID | 场景 | 断言结果 |
|---|---|---|
| S0 | 诚实基线 | TEE 证据验签 → `Verified`；行为审计 `no_shift_detected`；阴性对照不显著；报告摘要与签名一致 |
| S1 | 模型掉包 A→B | 测量值≠A root，理论验证者拒签；伪造证据被拒；MMD `shift_detected`；报告锚定；挑战成功，发布者罚没一半，挑战者获赔 |
| S2 | 隐藏系统提示 | 同上，MMD `shift_detected`；争议有责 |
| S3 | int8 量化降级 | 测量值≠A root，不能 `Verified`；行为审计可能 `no_shift_detected`（低功效），也可能像本次真实模型一样 `shift_detected` |
| S4 | 证据伪造 | 非白名单、坏签名、错 root、kind/env 不匹配、超限 maxSkew、行为 kind 冒充、跨请求重放、重复证据、过期证据全部被拒 |
| S5 | 模型抢注与授权 | 覆盖已激活模型、撤销后抢占、未授权 provider、非发布者 setProvider、零质押均被拒 |
| S6 | 误报挑战 | 有 `shiftDetected=false` 报告时不能判有责；误报挑战者损失质押，发布者获赔 |
| S7 | 期限与提现 | 截止期前不能裁决；无报告不能罚没；活跃争议锁质押；撤销后原发布者可提现 |
| S8 | 审计报告伪造 | 非白名单/坏签名/样本不足/alpha 非法/重复/过期/错绑均被拒 |

### 优化前基线（已留存）

- 红队基线 `results/sim/baseline_before_optimization.json`：旧合约 **7/7** 攻击路径可复现（模型抢注覆盖、白名单失效+假证据 Verified、撤销后抢占、未授权 provider、无报告立即罚没、无提现、批量根无消费方）。
- 端到端基线 `results/sim/acceptance_stub_before_optimization.json`：旧合约 **0/9** 场景通过（协议能力缺失）。
- 优化后：`npm test` 46 passing；`npm run test:e2e` **9/9**；L2 真实模型 **9/9**，见 `results/sim/acceptance_real.json`。

### L2 真实模型结果（Qwen3-0.6B vs Qwen2.5-0.5B-Instruct）

**9/9 场景通过**，结果见 `results/sim/acceptance_real.json` 与 `results/sim/reports/`（含原始输出、seed、逐 prompt 统计）。每条件 25 条输出，`n_perm=1000`，`alpha=0.01`：

| 场景 | 行为审计（真实模型） | 链上/争议 |
|---|---|---|
| 诚实 S0 | `no_shift_detected`，p=0.6114 | Verified；无争议；报告锚定 |
| 模型掉包 S1 | `shift_detected`，p=0.000999 | 不诚实方无法 Verified；报告锚定；挑战成功，发布者被罚没 |
| 隐藏提示 S2 | `shift_detected`，p=0.000999 | 同上 |
| int8 量化 S3 | `shift_detected`，p=0.001998 | 不被判 Verified；报告锚定；有责裁决 |
| 阴性对照（参考 vs 参考） | `no_shift_detected`，p=0.06993 | — |

> Stub 的 `quantize` 是故意设计的低功效负例（`no_shift_detected`），用于验证「未检出时不能罚没、也不能 Verified」的边界；真实模型的 int8 结果说明检出率依赖模型与样本，不作为普适结论。

独立行为实验 **E3**（同模型、同 5 prompts × 5 samples、`n_perm=1000`）结果：`swap` p=0.001、`template` p=0.001、`quantize` p=0.003，Holm 校正后均显著（adjusted p=0.003）；阴性对照（参考 vs 参考）p=0.0699。见 `results/e3_detection.csv` 与 `results/e3_detection.png`。

> 模型权重约 2.5 GB，不入库；见下方下载与运行方式。CI 只跑 Stub；L2 为本地/手动验证。

---

## 快速开始

前置：Node.js 18+、Python 3.10+、npm。

```bash
# 1) 安装
npm ci
python3 -m venv --system-site-packages .venv
.venv/bin/pip install -r requirements.txt

# 2) 合约单测 + 对抗测试（L0）
npx hardhat compile
npx hardhat test

# 3) 端到端 Stub 验收（L1，自动启本地链/部署/仿真/报告）
npm run test:e2e

# 4) 启动界面（需本地链 + 已部署合约）
npx hardhat node                          # 终端 A
npx hardhat run scripts/deploy.js --network localhost   # 终端 B
cd experiments && python seed_demo.py && cd ..          # 造演示数据（可选）
streamlit run app.py                      # 打开 http://localhost:8501
```

> `启动.ps1` 为 Windows 一键启动脚本；macOS/Linux 按上面命令执行。
> `scripts/run_e2e.js` 默认使用 18545 端口，避免与手动 `hardhat node` 的 8545 冲突。

### 可选：真实模型 L2

```bash
.venv/bin/pip install -r requirements-sim.txt
# 将模型放到（目录已在 .gitignore）：
#   models/Qwen3-0.6B            （参考模型 A，约 1.5 GB）
#   models/Qwen2.5-0.5B-Instruct （掉包模型 B，约 1.0 GB）
# 可从 ModelScope 或 hf-mirror 获取；例如 ModelScope：
#   https://www.modelscope.cn/models/Qwen/Qwen3-0.6B
#   https://www.modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct
npm run test:e2e:real
# 或只跑行为层实验：
cd experiments && python e3_detection.py --model ../models/Qwen3-0.6B \
    --swap-model ../models/Qwen2.5-0.5B-Instruct --n-per-prompt 5 --n-perm 1000
```

> 真实模型 L2 会加载 fp32 模型并在 CPU 上采样，约需数分钟；结果写入 `results/sim/`。`quantize` 使用 torch 动态 int8（CPU qnnpack）。

---

## 界面

五个页签：① 模型登记 ② 请求与证据 ③ 核验 ④ 审计与争议 ⑤ 审计查询。
本地演示使用 Hardhat 默认账户 0 同时充当 owner / verifier / publisher / provider（便于一键演示；合约本身支持分权，`PRIVATE_KEY` 可指定签名私钥）。侧栏「▶ 一键演示完整流程」会完成：登记 → 请求 → 签名的 TEE 证据 → 核验 → 锚定演示行为报告。

![模型登记](screenshots/01_模型登记.png)
![审计查询](screenshots/05_审计查询.png)

---

## 实验 E1–E5（诚实口径）

| 编号 | 测什么 | v2 说明 | 结果文件 |
|---|---|---|---|
| E1 | 单请求逐条 `submitRequest` vs 批量 Merkle 根 | 数值可复现；仅比较「请求提交」gas，**不包含**证据、核验、行为报告；批量根当前无包含证明/查询消费方，不能代表完整审计流程的约 2,852× 节省（当前复跑值；v1 为 2,811×） | `results/e1_gas.csv` |
| E2 | 本地链各阶段交易延迟分解 | v2 重写：分阶段测量 `submit_request / submit_evidence / verify_request / submit_audit_report / open_dispute / resolve_dispute` 的 p50/mean；**不再宣称** v1 的「异步 1/19」（两者操作不等价），且本地 Hardhat 数值不可外推公链 | `results/e2_latency.csv` |
| E3 | 行为层 MMD 检出率 | v2 改用按 prompt 分层的置换检验，补齐 swap/template/quantize 并保存阴性对照、样本数、seed；`--stub` 为合成自测，真实模型需显式 `--model/--swap-model` | `results/e3_detection.csv` |
| E4 | 六类基础攻击是否被拒 | v2 按新合约语义验证（重复请求、错误 Scope、撤销模型、重复证据、超时、无质押）；完整对抗矩阵见 `test/Adversarial.test.js` 与 `sim/` | `results/e4_attack.csv` |
| E5 | 三种争议流程状态流转 | v2：每个 case 独立模型；作弊 case 必须先有 `shiftDetected=true` 报告且过争议截止期；误报 case 挑战者损失质押 | `results/e5_dispute.json` |

重新出图：`cd experiments && python plot_results.py`。

---

## 项目结构

```
veriaudit/
├── contracts/
│   ├── IVeriAudit.sol         接口（v2）
│   └── VeriAudit.sol          实现（v2）
├── test/
│   ├── VeriAudit.test.js      基础流程（18）
│   └── Adversarial.test.js    对抗与安全不变量（28）
├── sim/                       服务商掉包仿真与验收
│   ├── backends.py            Stub / HuggingFace 模型后端
│   ├── tee.py                 模拟 TEE 测量回执
│   ├── provider.py            OpenAI 兼容本地服务商（honest/swap/template/quantize）
│   ├── mmd.py                 分层 MMD 置换检验
│   ├── auditor.py             黑盒审计员与报告签名
│   ├── signing.py             Hardhat 密钥与 EIP-191 签名
│   ├── chain.py / run_acceptance.py / baseline_redteam.py
│   └── tests/                 仿真组件单测
├── docs/TEST_PLAN.md          威胁模型、测试流程、场景矩阵、基线、DoD
├── scripts/
│   ├── deploy.js / screenshot.js
│   ├── run_e2e.js             启动本地链+部署+Python 验收
│   └── run_baseline.js        旧合约红队基线复现
├── experiments/               E1–E5、seed_demo、plot_results
├── results/                   CSV/JSON/图表 + results/sim/ 验收报告
├── screenshots/               界面截图
├── app.py                     Streamlit 界面
├── requirements.txt / requirements-sim.txt
├── .github/workflows/tests.yml
├── hardhat.config.js / package.json
├── 启动.ps1
└── LICENSE
```

---

## 已知限制（不要忽略）

1. **真实 zk/TEE 未接入**：合约只验证白名单 verifier 的 EIP-191 签名与字段绑定；TEE 回执是协议级仿真。真实部署需要独立验证者验证真实 TEE quote / zk proof；"白名单 verifier" 是当前信任锚。
2. **行为审计是分布级证据**：MMD 不能证明单请求使用了哪个模型；`int8` 量化在 25 样本下可能检不出；对隐藏提示、模型替换、样本量、提示集和参考模型都敏感。阴性结果不是「模型等价」的证明。
3. **仲裁仍中心化**：owner 仍可决定裁决，但受「无欺诈报告不得有责、有欺诈报告不得放行」规则约束；多签/陪审/上诉未实现。
4. **撤销后提现的逃逸风险**：模型撤销且无活跃争议时发布者可提取质押；若其在历史请求被挑战前提取完，`openDispute` 会因 `model stake exhausted` 失败。后续需请求级担保、冷却期或信誉质押。
5. **批量路径未完成**：`submitBatch` 仅锚定 root/count，无 Merkle 包含证明/查询；E1 的约 2,850×（N=1000）只适用于狭义「请求提交」gas，不是完整审计成本。
6. **模型根的真实性依赖发布者填写**：界面默认是演示占位；真实 L2 用模型文件清单哈希，但仍未验证 HuggingFace commit/发布者身份/可复现构建。
7. **性能与公链成本未测**：E2 为本地 Hardhat；实际公链/L2 gas、证明生成时间（zkLLM/FlashProve 等）、数据可用性未纳入。
8. **隐私/合规**：输入输出哈希可能被字典/关联攻击；链上证据的法律效力需结合身份、证据链与管辖判断；生产应使用链下存储/DA + 链上承诺。
9. **界面演示账户**：本地默认一个账户包办所有角色；仅演示流程，不代表生产权限模型。

---

## 模型与参考

- **Qwen3-0.6B**（Apache 2.0）：<https://huggingface.co/Qwen/Qwen3-0.6B>
- **Qwen2.5-0.5B-Instruct**（Apache 2.0）：<https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct>

参考文献（已核对，2026-12）：

- Gao I, Liang P, Guestrin C. *Model Equality Testing: Which Model Is This API Serving?* ICLR 2025. <https://arxiv.org/abs/2410.20247>
- Sun H, Li J, Zhang H. *zkLLM: Zero Knowledge Proofs for Large Language Models.* ACM CCS 2024. <https://doi.org/10.1145/3658644.3670334>
- Song L. *FlashProve-Next: Verifiable Inference for Production LLM APIs.* arXiv:2611.33741, 2026（单作者预印本，未经同行评审）.<https://arxiv.org/abs/2611.33741>
- Conway K D, et al. *opML: Optimistic Machine Learning on Blockchain.* arXiv:2401.17555, 2024. <https://arxiv.org/abs/2401.17555>
- Zhu J, et al. *Confidential Computing on NVIDIA Hopper GPUs: A Performance Benchmark Study.* arXiv:2409.03992, 2024. <https://arxiv.org/abs/2409.03992>
- Ong I, et al. *RouteLLM: Learning to Route LLMs with Preference Data.* arXiv:2406.18665, 2024（仅作为多模型路由使后端更不透明的背景）.<https://arxiv.org/abs/2406.18665>
- *Verify, Don't Trust: A Blockchain-Based Framework for Verifiable AI Inference*（BRAINS 2025 demo，最接近的先行工作）.<https://ieeexplore.ieee.org/document/11302934>
- IETF RATS *Attested Inference Receipt* 草案（`model_hash / request_hash / response_hash / nonce / security_mode` 与 Scope 类似）.<https://datatracker.ietf.org/doc/draft-tsyrulnikov-rats-attested-inference-receipt/02/>
- Apple *Private Cloud Compute*（TEE + 透明日志，不依赖区块链的生产先例）.<https://security.apple.com/documentation/private-cloud-compute/>

**本项目相对已有工作的可能贡献（定位诚实）**：不是发明 MMD、TEE、zkML 或链上登记；而是把它们组装成「证据分级 + Scope 绑定 + 行为报告锚定 + 争议规则」的审计层协议，并用可复现的红队测试验证「哪些宣称成立、哪些不成立」。

---

## License

代码与文档采用 MIT License，见 [LICENSE](LICENSE)。引用的论文与模型版权归各自作者/发布者所有。
