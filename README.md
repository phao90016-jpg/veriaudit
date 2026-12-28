# VeriAudit

> 可验证 AI 推理的区块链**审计层**（v2.1 原型）—— 模型登记、Scope 证据绑定、行为审计与争议协议

**课程**：《区块链导论》专题研究

---

## 先说清楚：v2 能证明什么、不能证明什么

**核心论点（仍然成立）**：哈希只能证明「文件没变」，证明不了「这次算的是它」。

v2 对选题的落地方式是把「审计层」做成可信的**证据登记、绑定与争议协议**，而不是宣称原型自己完成了 zkML/TEE：

- **能**：登记模型清单哈希（版本 ID 不可覆盖）；授权服务商与白名单验证者；把请求绑定到模型、输入输出与 provider；只接受白名单 verifier 对 Scope 与请求摘要签名的 **ZK/TEE 执行证据**；把独立审计员的行为 MMD 报告锚定到请求；在争议中依据「欺诈报告」罚没、依据误报没收挑战者质押；拒绝伪造/重放/过期证据、模型抢注与未授权服务商；仲裁超时退还挑战金；撤销且无活跃争议后可提取质押。
- **不能**：原型不包含真实 zk 证明器或真实 TEE 硬件。测试中的 TEE 回执是**协议级仿真**（独立测量密钥对实际模型/运行策略签名）；真实部署需替换为 NVIDIA CC / TDX / zk verifier 等。行为 MMD 是**分布级**证据，不能证明某一个请求具体用了哪个模型；低功效条件下可能检不出（Stub 的 int8 量化未检出；本次真实 Qwen int8 被检出 p=0.001998），系统只能保证「不被误判为声明匹配」，不能保证「一定发现」。仲裁者仍为 owner，多签/陪审未实现。

界面把链上 `Verified` 显示为「**声明匹配**」：它只表示证据通过授权验证者签名且与登记/请求字段一致，不等于「本次推理已被密码学证明」。每一条宣称都有可执行测试支撑；设计依据见 [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md)。

---

## React Web 工作台（主 UI）

当前主 UI 是 `frontend/` + `backend/` 的 React/TypeScript 工作台，直接读写 v2.1 主协议：

```powershell
.\启动_Web.ps1
# http://127.0.0.1:8787
```

- 本地链：`http://127.0.0.1:8545`（chainId 31337）
- 后端/静态前端：`http://127.0.0.1:8787`
- 角色：管理员/owner 仲裁者、模型发布者、授权服务商、验证者、挑战者、只读观察者
- 页面：审计工作台、审计任务、模型中心、证据中心、联合核验、争议仲裁、实验分析、红队验收、审计浏览器、审计报告
- 核心流程：模型发布者登记 v2.1 模型（root + manifestHash + 质押）→ 授权服务商提交请求 → 验证者提交 EIP-191 绑定的 ZK/TEE 执行证据 → 联合核验 → 行为审计报告独立锚定 → 争议与直接结算
- 停止：`.\停止_Web.ps1`
- 右上角 **演示**：一键运行 v2.1 的三个场景（正常推理 / 异常证据拦截 / 争议仲裁），每个场景真实上链并创建独立任务。
- 详细 UI 说明见 [`docs/WEB_UI.md`](docs/WEB_UI.md)。
- 定稿截图：`screenshots/v21-web/`（工作台、模型、证据、核验、争议、实验、红队、报告与一键演示）。
- 原 Streamlit 工作台保留为备用：`启动_Streamlit.ps1`；当前主入口是 `启动.ps1`（同 `启动_Web.ps1`）。

> React UI 严格区分：执行证据（ZK/TEE）可以使请求“声明匹配”；行为 MMD 报告只用于争议，不能单独使请求 Verified。v2.1 也没有拉取支付余额，裁决与退款在交易中直接转账。

---

## 这是什么

用户调用闭源大模型 API 时，只能看到 token 输出和账单，无法验证服务商实际运行的模型、精度、隐藏提示和推理预算。现实风险包括：

- **模型掉包**：声称提供模型 A，实际由模型 B 服务；
- **隐藏提示**：偷偷改系统提示、模板或安全策略；
- **精度降级**：用 int8/量化版冒充原精度；
- **证据伪造**：自己签“证明”、抢注模型、伪造请求或争议记录；
- **争议滥诉**：无证据指控、或用中心化裁决随意罚没。

VeriAudit 把「谁在什么时候、用什么模型、对什么输入算出了什么、由谁出具了什么强度的证据」记录到链上，并用**声明域 Scope**与**分层证据**约束「一份证据能证明什么」。

---

## 架构（v2.1）

```
┌─────────────────────────────────────────────────────────────┐
│ React Web 工作台：审计工作台 / 模型 / 请求 / 执行证据 /         │
│ 行为审计报告 / 联合核验 / 争议 / 实验 / 红队 / 报告           │
└──────────────────────────┬──────────────────────────────────┘
                           │ Node/TypeScript API + ethers v6
┌──────────────────────────▼──────────────────────────────────┐
│ 本地链（Hardhat，chainId 31337）  VeriAudit.sol（v2.1）       │
│ 模型登记（唯一版本 ID、质押、provider 授权）                  │
│ 请求留痕 / 白名单签名证据（EIP-191 绑定）/ 行为审计报告 /      │
│ 争议（请求期挑战、仲裁期裁决、超时退款、罚没/提现）            │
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
| ZK 执行证明 | `kind=1`，`env=ZK` | 白名单 verifier 对 `(chainid, contract, requestId, modelId, modelRoot, inputHash, outputHash, provider, digest, kind, coverage, env, maxSkew, verifier)` 签名 | 可 `verifyRequest` → `Verified`（声明匹配） |
| TEE 远程证明 | `kind=2`，`env=TEE` | 同上 | 可 `verifyRequest` → `Verified`（声明匹配） |
| 行为审计（MMD） | 链下报告 + `AuditReport` | 白名单审计员对 `(requestId, modelId, current root, reportDigest, nSamples, alphaBps, shiftDetected)` 签名；报告 JSON 摘要 = `keccak256(canonical_json)` | **仅锚定**；不能使单请求 Verified；是争议裁决依据 |
| 自报/空壳 digest | — | 未白名单或无签名 | 提交时即拒绝 |

### 声明域 Scope

```solidity
struct Scope {
    bytes32 modelRoot;   // 对应哪个模型版本
    uint8   coverage;    // 1=前向 2=采样 4=工具调用（执行证据仅允许 1/2/4）
    uint8   env;         // 1=原生 2=TEE 4=ZK；v2 执行证据要求 env 与 kind 匹配
    uint64  maxSkew;     // 证据与请求的最大时间偏差（秒），受 maxSkewLimit 约束
    address verifier;    // 白名单验证者
}
```

v2 中 `maxSkew` 不再是提交者任意填的数字：默认协议上限 3600 秒，证据必须在请求 `deadline` 前提交；已有及时证据的请求不会被 `expireRequest` 作废。验证者授权在**提交证据时**检查；撤权不影响此前合法提交证据的核验（与 `checkScope`/`verifyRequest` 一致）。

### 模型登记与 service provider

- 每个模型版本使用唯一 `modelId`（文本按 Keccak 或 0x 32 字节）；**登记后不可覆盖/复用**，撤销后仍保留原根用于历史请求核验。
- 发布者登记时质押；只有发布者或其通过 `setProvider` 授权的 provider 能提交请求。
- 模型撤销后且无活跃争议时，发布者可 `withdrawStake` 提取剩余质押。
- 工作台本地演示用前五个 Hardhat 账户分别扮演仲裁者、发布者、服务商、验证者、挑战者；仅限可信本机使用。

### 争议规则（v2.1）

1. 挑战须在**请求挑战期**（`Request.deadline`）内发起；`openDispute` 需质押 `minStake`，模型须有可罚没质押。
2. 争议进入**仲裁窗口**（`openDispute` 后 `challengePeriod`）；`resolveDispute` 由 owner 在窗口内裁决，超过窗口只能 `refundDispute` 退还挑战金（状态 `Refunded`，不扣发布者）。
3. `providerFault=true` **必须**存在 `shiftDetected=true` 的行为审计报告；否则 revert `no fraud report`。
4. 存在 `shiftDetected=true` 报告时不得判 `providerFault=false`（`fraud report exists`）。
5. 判有责：罚没模型质押的一半 + 挑战者拿回质押；判误报：挑战者质押归发布者。
6. 活跃争议期间模型质押锁定；模型撤销且无活跃争议才可提取质押。
7. 行为审计报告须由白名单审计员签名，且在请求截止前锚定；报告不能使请求变为 `Verified`。

> 仲裁者仍为 owner（中心化），但规则约束了其「无报告不得罚没、有报告不得放行、逾期只能退款」；多签/陪审是后续工作。

---

## 测试流程：先注入红队测试，再优化实现

完整的威胁模型、统计方法、场景矩阵、基线与验收标准见 **[`docs/TEST_PLAN.md`](docs/TEST_PLAN.md)**。测试分四层：

| 层 | 内容 | 运行方式 | 依赖 |
|---|---|---|---|
| L0 合约 | 基础流程 + 对抗不变量 + 生命周期（62 个用例） | `npm test` | Node/Hardhat |
| L1 端到端 Stub | 真实本地链 + 真实 HTTP 服务商 + 独立审计员 + 争议；9 个场景 | `npm run test:e2e` | Python（不含 torch） |
| L2 真实模型 | Qwen3-0.6B 参考 vs Qwen2.5-0.5B-Instruct 掉包 / 隐藏提示 / int8 | `npm run test:e2e:real` | torch + 本地权重（不提交） |
| 应用/统计 | E3 统计、AppTest 工作流（离线 + 专用本机节点） | `python -m unittest discover -s test`；`AUDIT_LOCAL_TEST=1 …` | Streamlit testing |
| Web API | v2.1 模型/请求/执行证据/行为报告/争议/API 回归 | `npm run test:web-api` | 已启动的 Web 工作台 |
| Web E2E | 11 个路由 + 浏览器主流程（登记→请求→出证→核验→行为报告） | `npm run test:web-e2e` | Playwright + Chrome |

### 真实服务商掉包怎么仿真

- `sim/provider.py` 启动真实 HTTP 服务（OpenAI 兼容 `/v1/chat/completions`、`/v1/models`），服务商在 `model`、回执与 `/v1/models` 中**始终声称提供 A**。
- 实际后端按模式：`honest`（A）、`model_swap`（B）、`hidden_prompt`（A+隐藏系统提示）、`quantize`（A int8）。
- 每次响应附带服务商签名回执与**模拟 TEE 测量回执**：独立测量密钥只对实际执行的测量值签名。诚实模式测量值=A root；任何掉包/改模板/量化模式测量值≠A root，独立验证者因此拒签执行证据。
- 独立审计员 `sim/auditor.py` 不知道模式，只通过公开 API 采样 5 个提示 × 5 条输出，与本地参考模型 A 做**按 prompt 分层的置换 MMD 检验**（修复 v1 把同 prompt 样本当独立样本的问题），报告原文、种子、逐 prompt 统计与阴性对照均落盘，并对报告摘要签名。
- 不诚实服务商还会尝试：抢注/覆盖模型、未授权提交请求、提交非白名单/伪造签名/错误 root/错误 kind-env/超限 maxSkew/过期/重放证据、无报告让 owner 罚没、伪造审计报告、仲裁超时后退款等。

### 场景矩阵

| ID | 场景 | 断言结果 |
|---|---|---|
| S0 | 诚实基线 | TEE 证据验签 → `Verified`（声明匹配）；行为审计 `no_shift_detected`；阴性对照不显著；报告摘要与签名一致 |
| S1 | 模型掉包 A→B | 测量值≠A root，验证者拒签；伪造证据被拒；MMD `shift_detected`；报告锚定；挑战成功，发布者罚没一半，挑战者获赔 |
| S2 | 隐藏系统提示 | 同上，MMD `shift_detected`；争议有责 |
| S3 | int8 量化降级 | 测量值≠A root，不能 `Verified`；行为审计可能 `no_shift_detected`（低功效），也可能像本次真实模型一样 `shift_detected`；不会被误判为声明匹配 |
| S4 | 证据伪造 | 非白名单、坏签名、错 root、kind/env 不匹配、超限 maxSkew、行为 kind 冒充、跨请求重放、重复证据、过期证据全部被拒 |
| S5 | 模型抢注与授权 | 覆盖已激活模型、撤销后抢占、未授权 provider、非发布者 setProvider、零质押均被拒；撤销后模型 ID 仍不可复用 |
| S6 | 误报挑战 | 有 `shiftDetected=false` 报告时不能判有责；误报挑战者损失质押，发布者获赔 |
| S7 | 仲裁期限与提现 | 仲裁超时不能裁决只能退款；无报告不能罚没；活跃争议锁质押；撤销后原发布者可提现 |
| S8 | 审计报告伪造 | 非白名单/坏签名/样本不足/alpha 非法/重复/过期/错绑均被拒 |

### 优化前基线（已留存）

- 红队基线 `results/sim/baseline_before_optimization.json`：旧合约 `0e35cdc` **7/7** 攻击路径可复现（模型抢注覆盖、白名单失效+假证据 Verified、撤销后抢占、未授权 provider、无报告立即罚没、无提现、批量根无消费方）。
- 端到端基线 `results/sim/acceptance_stub_before_optimization.json`：旧合约 **0/9** 场景通过（协议能力缺失）。
- 新增仿真模块单测（先于合约修改）：7/7 通过；Stub 的 swap/template 被 MMD 检出、quantize 未检出、阴性对照不显著。

### 优化后结果

- **L0**：`npm test` → **62 passing**（基础 18 + 对抗 28 + 生命周期 16）。
- **L1**：`npm run test:e2e` → **9/9 场景通过**，见 `results/sim/acceptance_stub.json` 与 `results/sim/reports/`。
- **L2**：`npm run test:e2e:real` → **9/9 场景通过**，见 `results/sim/acceptance_real.json`；真实模型摘要：

| 场景 | 行为审计（Qwen3-0.6B vs Qwen2.5-0.5B-Instruct，每条件 25 条，n_perm=1000，alpha=0.01） | 链上/争议 |
|---|---|---|
| 诚实 S0 | `no_shift_detected`，p=0.6114 | 声明匹配；无争议；报告锚定 |
| 模型掉包 S1 | `shift_detected`，p=0.000999 | 不诚实方无法获得有效执行证据；报告锚定；有责裁决 |
| 隐藏提示 S2 | `shift_detected`，p=0.000999 | 同上 |
| int8 量化 S3 | `shift_detected`，p=0.001998 | 不入 `Verified`；报告锚定；有责裁决 |
| 阴性对照 | `no_shift_detected`，p=0.06993 | — |

> Stub 的 `quantize` 是刻意设计的低功效负例（`no_shift_detected`），用于验证「未检出时不能罚没、也不能声明匹配」的边界；真实模型的 int8 结果说明检出率依赖模型与样本，不作为普适结论。E3 独立实验（同模型、5 prompts × 5 samples，n_perm=1000，alpha=0.05，seed=0）：ref 0/1、swap p=0.000999、template p=0.000999、quantize p=0.002997，检出率均为 1/1；见 `results/e3_detection.csv` / `.json`。应用/统计测试：`python -m unittest discover -s test`（离线 4 通过、6 跳过），`AUDIT_LOCAL_TEST=1` 时 8/8 通过。

---

## 快速开始

建议 Node.js 22+、Python 3.11/3.12。项目根目录执行：

```bash
# 1) 安装
npm ci
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt

# 2) 合约单测 + 对抗 + 生命周期（L0）
npx hardhat test

# 3) 仿真单测 + 端到端 Stub 验收（L1，自动启本地链/部署/仿真/报告）
python -m unittest discover -s sim/tests -v
npm run test:e2e

# 4) 启动 React Web 工作台（自动构建、启动 8545 本地链、部署、启动 8787）
.\启动_Web.ps1
```

也可手动分终端运行（Web 工作台）：

| 终端 | 命令 | 作用 |
| --- | --- | --- |
| A | `npm run node -- --hostname 127.0.0.1 --port 8545` | 本地链（内存状态，关闭即丢失） |
| B | `npm run deploy` | 部署 v2.1 合约，导出 ABI、区块与代码哈希，授权本地验证者 |
| B | `npm run build:web` | 构建 Node 后端与 React 前端 |
| B | `npm run backend` | 启动 Node API，默认 8787 |

> Web 工作台使用前六个 Hardhat 账户模拟 owner/发布者/服务商/验证者/挑战者/观察者；仅限可信本机。`启动_Streamlit.ps1` 保留原 Streamlit 工作台（8501）作为备用。每次 Web 启动会重新部署合约并清理本地任务库。

### 可选：真实模型 L2

```bash
pip install -r requirements-sim.txt
# 权重不入库（目录 .gitignore）；放到：
#   models/Qwen3-0.6B            （参考模型 A，约 1.5 GB）
#   models/Qwen2.5-0.5B-Instruct （掉包模型 B，约 1.0 GB）
# 可从 ModelScope 或 hf-mirror 获取：
#   https://www.modelscope.cn/models/Qwen/Qwen3-0.6B
#   https://www.modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct
npm run test:e2e:real
# 单独跑行为层实验（写入 results/e3_detection.csv + JSON，含重复轮次与检出率）
cd experiments && python e3_detection.py --model ../models/Qwen3-0.6B \
    --swap-model ../models/Qwen2.5-0.5B-Instruct --n-per-prompt 5 --n-perm 1000 --seed 0
```

真实模型在 CPU 上采样约需数分钟；CI 只跑 L0 + L1（Stub），L2 为本地/手动验证。

---

## 审计工作台

- **模型与新请求**：登记唯一模型版本（标识/输入文本或 0x 摘要）；登记后自动授权本地服务商；可创建请求、撤销模型。
- **请求审计**：最近 30 条链上请求；展示状态、模型版本、证据类型、挑战窗口、声明域检查表；可提交证据、执行核验、标记拒绝/过期、发起挑战、提交行为审计报告、仲裁裁决/退款、查看事件与下载 JSON 审计记录。
- **行为审计报告**：在请求详情「争议处理」中锚定报告摘要、样本数、alpha、`shiftDetected`；报告只用于争议，不会改变请求的声明匹配状态。
- **验证者授权**：侧栏由 owner 管理本地验证者；撤权仅影响新证据，已合法提交的证据仍可核验。

![审计工作台](screenshots/audit-1440.png)
![争议处理](screenshots/dispute-1440.png)

---

## 实验 E1–E5（诚实口径）

| 编号 | 测什么 | v2 说明 | 结果文件 |
|---|---|---|---|
| E1 | 单请求逐条 `submitRequest` vs 批量 Merkle 根 | 仅比较「请求提交」gas，不含证据/核验/行为报告；批量根当前无包含证明/查询消费方；当前复跑 `N=1000` 约 2,852× 仅适用于该狭义口径，不能外推完整审计成本 | `results/e1_gas.csv` |
| E2 | 同步完整路径 vs 仅请求+批量根 | 同步路径含请求+证据+核验；异步路径只做请求+batch，且计入每条请求等待批次根确认的时间；**两者处理内容不同**，不能当作端到端加速比；本地 Hardhat 数值不可外推公链 | `results/e2_latency.csv` |
| E3 | 行为层 MMD 检出 | 主实验：按 prompt 分层置换、可多轮重复（首轮写 CSV，JSON 保存全部 trials/rates）；`--demo` 写 `e3_synthetic`，真实模型需显式 `--model/--swap-model`；`swap` 缺对照时明确跳过 | `results/e3_detection.csv` / `.json` |
| E4 | 六类基础攻击 | v2：错误声明在提交证据时即被拒；超时证据被拒且请求可标记过期；其余同前 | `results/e4_attack.csv` |
| E5 | 三种争议流程 | v2：每个 case 独立模型；作弊 case 须先有 `shiftDetected=true` 报告；误报 case 挑战者损失质押；仲裁在窗口内裁决 | `results/e5_dispute.json` |

复现实验（在专用本机节点上；E4 会推进整条链时间，建议单独运行；可用 `RESULTS_DIR` 保留原始结果）：

```bash
export RESULTS_DIR="$PWD/cache/run-01"
python experiments/e1_gas.py
python experiments/e2_latency.py
python experiments/e5_dispute.py
python experiments/e4_attack.py
python experiments/e3_detection.py --demo --seed 0 --repeats 10
python experiments/plot_results.py
```

> 真实 E3 采样：`python experiments/e3_detection.py --model <BASE> --swap-model <OTHER> --n-per-prompt 5 --seed 0`。

---

## 项目结构

```
veriaudit/
├── contracts/
│   ├── IVeriAudit.sol         接口（v2.1）
│   └── VeriAudit.sol          实现（v2.1）
├── test/
│   ├── VeriAudit.test.js      基础流程（18）
│   ├── Adversarial.test.js    对抗与安全不变量（28）
│   ├── Lifecycle.test.js      请求一致性/结算/退款/不可覆盖（16）
│   ├── test_statistics.py     E3 统计测试
│   └── test_workflow.py       AppTest 离线/本机工作流测试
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
├── audit.py                   链上读模型：快照、事件、scope 解释
├── app.py                     Streamlit 审计工作台（备用）
├── frontend/                  React 19 + TypeScript + Vite Web 工作台
├── backend/                   Node/TypeScript + Express + ethers + SQLite API
├── web-tests/                 Web API / 浏览器主流程验收
├── scripts/
│   ├── start-web.mjs / stop-web.mjs      Web 一键启动/停止
│   ├── start.py / deploy.js / screenshot.js
│   ├── run_e2e.js             启动本地链+部署+Python 验收
│   └── run_baseline.js        旧合约红队基线复现（针对 0e35cdc）
├── experiments/               E1–E5、seed_demo、plot_results、common
├── results/                   CSV/JSON/图表 + results/sim/ 验收报告
├── screenshots/               审计工作台截图
├── requirements.txt / requirements-sim.txt
├── .github/workflows/tests.yml
├── hardhat.config.js / package.json
├── 启动.ps1 / LICENSE
```

---

## 已知限制（不要忽略）

1. **真实 zk/TEE 未接入**：合约只验证白名单 verifier 的 EIP-191 签名与字段绑定；TEE 回执是协议级仿真。真实部署需要独立验证者验证真实 TEE quote / zk proof；「白名单 verifier」是当前信任锚。
2. **行为审计是分布级证据**：MMD 不能证明单请求使用了哪个模型；`int8` 量化在 25 样本下可能检不出；对隐藏提示、模型替换、样本量、提示集和参考模型都敏感。阴性结果不是「模型等价」的证明。
3. **仲裁仍中心化**：owner 可决定裁决且可管理验证者/期限；但受「无欺诈报告不得有责、有欺诈报告不得放行、仲裁超时只能退款」规则约束；多签/陪审/上诉未实现。
4. **撤销后提现的逃逸风险**：模型撤销且无活跃争议时发布者可提取质押；若其在历史请求被挑战前提取完，`openDispute` 会因 `model stake exhausted` 失败。后续需请求级担保、冷却期或信誉质押。
5. **批量路径未完成**：`submitBatch` 仅锚定 root/count，无 Merkle 包含证明/查询；E1 的约 2,850×（N=1000）只适用于狭义「请求提交」gas；E2 的异步路径不含证据/核验。
6. **模型根的真实性依赖发布者填写**：界面默认是演示占位（文本摘要）；真实 L2 用模型文件清单哈希，但仍未验证 HuggingFace commit/发布者身份/可复现构建。
7. **性能与公链成本未测**：E2 为本地 Hardhat；实际公链/L2 gas、证明生成时间（zkLLM/FlashProve 等）、数据可用性未纳入。
8. **隐私/合规**：输入输出哈希可能被字典/关联攻击；链上证据的法律效力需结合身份、证据链与管辖判断；生产应使用链下存储/DA + 链上承诺。界面「声明匹配」依赖授权验证者，未对证明文件或实际执行过程做独立验证。
9. **工作台账户模型**：本地节点前六个账户分别模拟 owner/发布者/服务商/验证者/挑战者/观察者，界面可操作全部角色，仅限可信本机演示。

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
