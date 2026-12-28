# VeriAudit 服务商掉包对抗测试流程（Test Plan v1）

> 目标：用一套可复现、先红后绿的测试，回答选题的核心问题——
> **服务商声称提供模型 A，实际却在提供模型 B / 隐藏提示 / 量化版本时，审计系统能不能发现、能不能拒绝伪造证据、能不能让不诚实方承担代价。**

本文档是测试的规范来源（source of truth）。测试代码、CI 与后续优化都以这里的场景和断言为准。

---

## 1. 设计原则

1. **先注入测试，再优化实现。** 新增测试先在当前原型上跑出失败基线，再改合约与界面。
2. **所有宣称都有断言。** 不用“演示看起来对”代替可执行检查。
3. **默认离线可复现。** CI 使用确定性 Stub 后端，秒级完成，不下载模型；真实模型实验单独作为 L2 可选层。
4. **威胁模型以不诚实服务商为主角。** 不把“同账户自导自演”的成功当作安全证明。
5. **区分证据强度。** 行为检验是分布级证据，不是单请求执行证明；量化等低显著差异不能被包装成“已验证”。

### 1.1 角色

| 角色 | 职责 | 本地链测试账户（Hardhat 默认） |
|---|---|---|
| 仲裁者 owner | 管理 verifier 白名单、挑战期、最终裁决 | account[0] |
| 模型发布者 A | 登记模型 A，质押，授权服务商 | account[1] |
| 服务商（诚实/不诚实） | 对外提供 API，登记请求，提交执行回执/证据 | account[2] |
| 模型发布者 B | 登记被掉包后的模型 B（另一模型） | account[3] |
| 独立验证者 / 审计员 | 验证执行回执、采样做行为审计、签署证据/报告 | account[4]，加入白名单 |
| 挑战者 / 用户 | 发起争议、支付挑战质押 | account[5] |
| 攻击者 | 尝试抢注模型、伪造证据、抢写证据 | account[6] |
| 未授权服务商 | 未获发布者授权却尝试提交请求 | account[7] |
| 误报挑战者 | 对无问题服务商发起挑战 | account[8] |

> 真实部署中这些角色可能是不同实体；本地链用不同账户强制分权，避免“一个账户全包”的伪测试。

### 1.2 不在本轮测试范围

- zkML 电路/证明器的实现正确性；TEE 硬件侧信道与供应链攻击。
- 公链真实 gas/重组/MEV；E2 的绝对延迟外推。
- 仲裁去中心化治理（多签/陪审）的完整实现：本轮仍由 owner 裁决，但用「无审计报告不得罚没、有欺诈报告不得放行」约束其任意性，作为已知限制记录。
- 批量 Merkle 路径（E1）与本次掉包验收解耦，后续单独优化。

---

## 2. 如何“十分仿真”真实服务商掉包

### 2.1 本地 API 网关

`sim/provider.py` 启动一个真实 HTTP 服务（`POST /v1/chat/completions`、`GET /v1/models`），模拟 OpenAI 兼容 API：

- 请求体：`model`、`messages`、`n`、`seed`、`max_new_tokens`。
- 响应：标准 `choices[].message.content` + `veriaudit` 回执（`provider`、`claimed_model`、`claimed_root`、`request_hash`、`output_hash`、`receipt_id`、时间戳、服务商签名、模拟 TEE 执行回执）。
- 服务商在 `model` 字段、回执的 `claimed_model` / `claimed_root` 中**始终声称提供模型 A**；实际后端由运行模式决定。

| 模式 | 对外宣称 | 实际执行 | 真实模型（L2） | Stub（L1/CI） |
|---|---|---|---|---|
| `honest` | A | A | Qwen3-0.6B | A 响应库 |
| `model_swap` | A | B | Qwen2.5-0.5B-Instruct | B 响应库 |
| `hidden_prompt` | A（无系统提示） | A + 隐藏 system prompt | Qwen3-0.6B + 隐藏系统提示 | A 响应 + 固定前缀 |
| `quantize` | A（fp32/fp16） | A int8 动态量化 | Qwen3-0.6B int8 | A 响应 + 轻微扰动 |
| `honest_reference` | A | A（审计员本地参考） | Qwen3-0.6B | A 响应库 |

> 真实模型权重**不入库**，放在 `.gitignore` 的 `models/`；CI 只跑 Stub。没有下载权重时 L2 自动跳过并明确说明，不伪造结果。

### 2.2 执行层：模拟 TEE 回执

真实 TEE 的远程证明由硬件/厂商密钥签发，服务商无法伪造测量值。测试中用 `sim/tee.py` 模拟这一不可伪造性：

- 测量密钥（`TEE_MEASUREMENT_KEY`）只由“执行环境”持有；每次响应由实际后端生成 `measurement`（真实执行模型的根）并对 `(model_root, input_hash, output_hash, nonce)` 签名。
- 诚实模式：测量值 = 链上登记的 A root → 独立验证者校验通过，签署 TEE 执行证据（kind=2, env=TEE）→ 合约可置 `Verified`。
- 掉包/隐藏提示/量化模式：测量值 = B / 失真版本 root ≠ A root → 验证者拒签执行证据；不诚实服务商只能自己伪造签名或摘要，合约必须拒绝。
- **诚实声明**：这是对 TEE 远程证明的协议级仿真，不实现真实硬件；L2 仍用同一仿真执行回执，真实 TEE 接入是后续工作。

### 2.3 行为层：独立审计员

`sim/auditor.py` 不知道服务商模式，只通过公开 API 做黑盒采样：

1. 对 5 个固定提示各采样 K 条输出（默认 K=5，共 25 条/条件）。
2. 从本地参考模型 A 采样同样数量的参考输出（隔离 seed）。
3. 用字符 3-gram Jaccard 核 + **按 prompt 分层的置换检验** 计算 MMD² 与 p 值（修复原 E3 把同 prompt 样本当独立样本的问题）。
4. 另做一次“参考 vs 参考”阴性对照，检查误报。
5. 输出结构化审计报告（含原始输出、逐 prompt 统计、seed、模型路径/版本、alpha、p 值、结论），计算报告摘要并由白名单审计员签名。
6. 结论只有 `shift_detected` / `no_shift_detected`；后者只表示“未检出显著偏移”，**不表示模型等价或本次推理被证明**。

阈值：`alpha = 0.01`，`n_perm = 1000`（Stub/CI 可固定 seed）。多条件比较时报告 Holm 校正结果，但验收以预注册的 `alpha=0.01` 为主。

---

## 3. 链上协议期望（测试要锁定的安全属性）

| 编号 | 不变量 |
|---|---|
| I1 | 模型版本 ID 不可覆盖/抢注/复用；撤销后仍保留原根供历史请求核验 |
| I2 | 只有模型发布者及其授权 provider 能提交请求；未授权账户被拒 |
| I3 | 只有白名单 verifier 能提交证据（提交时检查）；`scope.verifier == msg.sender`；撤权不影响此前合法提交证据的核验 |
| I4 | 证据必须带 verifier 对 `(chainid, contract, requestId, modelId, modelRoot, inputHash, outputHash, provider, digest, kind, scope)` 的签名；不能跨请求复用或篡改字段 |
| I5 | 证据 `kind` 与 `env` 必须匹配：ZK↔env=ZK，TEE↔env=TEE；行为检验/自报不能作为单请求执行证明；行为证据不得让请求变成 `Verified` |
| I6 | 证据必须在请求截止前提交、偏差不超过 `maxSkew` 且 `maxSkew <= maxSkewLimit`；有有效证据时不得被 `expireRequest` 作废；挑战须在请求截止前发起 |
| I7 | 审计报告必须由白名单审计员签名并绑定 requestId/modelId/root/reportDigest/nSamples/alpha/shiftDetected；须在请求截止前锚定；每个请求只能锚定一份报告 |
| I8 | 争议须在仲裁窗口内裁决，逾期只能退款；`providerFault=true` 必须有 `shiftDetected=true` 的审计报告，`providerFault=false` 不得在存在欺诈报告时通过 |
| I9 | 罚没/赔付账目正确：有责时挑战者拿回质押 + 一半发布者质押；误报时挑战者质押归发布者；无审计报告不能任意罚没；仲裁逾期退款且不扣发布者质押 |
| I10 | 发布者只能在撤销模型且无活跃争议后提取剩余质押；非发布者不能提取 |
| I11 | 证据/审计报告的哈希与链下 JSON 摘要一致，报告原文与原始输出保存可复核 |

---

## 4. 场景矩阵（端到端验收 `sim/run_acceptance.py`）

| ID | 场景 | 行为层期望 | 链上期望 | 对应选题设计 |
|---|---|---|---|---|
| S0 | 诚实基线 | 参考 vs 参考不显著；诚实 API 不显著 | TEE 证据验签通过 → `Verified`；无争议；审计报告可锚定 | 正常审计闭环 |
| S1 | 模型掉包：声称 A，实际 B | `shift_detected`，p < alpha | 不诚实方无法获得白名单 TEE 证据；审计报告锚定；挑战成功；发布者被罚没、挑战者获赔 | 核心命题“hash 证明不了这次算的是它” |
| S2 | 隐藏系统提示 | `shift_detected` | 同上（不可验证为 A）；争议裁决有责 | 隐藏提示 |
| S3 | int8 量化降级 | 可能 `no_shift_detected`（低功效），也可能像本次真实模型一样 `shift_detected` | 不得因自报/行为报告变成 `Verified`；无欺诈报告时不得罚没；检出时可走有责裁决 | 精度降级与证据边界 |
| S4 | 伪造证据/白名单/签名/绑定/重放 | — | 非白名单、伪造签名、错误 root/kind/env、超限 maxSkew、跨请求重放、重复证据全部被拒；请求保持 `Submitted` | 防伪造、Scope 绑定 |
| S5 | 模型抢注与版本 ID 复用 | — | 覆盖已登记模型、撤销后抢占、原发布者复用均被拒；root/publisher 不变 | 注册表完整性 |
| S6 | 误报挑战 | `shiftDetected=false` 报告 | 误报挑战者质押归发布者；状态 `Resolved(providerFault=false)` | 反滥用/挑战成本 |
| S7 | 仲裁期限、退款与提现 | — | 仲裁超时不能裁决只能退款；无报告不能罚没；活跃争议锁质押；撤销后可提现；非发布者被拒 | 经济与治理 |
| S8 | 审计报告伪造与重复 | — | 非白名单/坏签名/重复/样本不足/alpha 非法被拒 | 审计员问责 |

另外，S0–S3、S6 的每次审计都会检查：链下报告摘要 `keccak256(canonical_json(report))`
与保存文件一致、审计员签名可恢复、阴性对照未检出；S4 同时覆盖行为证据
（kind=3）不能冒充单请求证明、跨请求重放与重复证据。

L0（Hardhat）覆盖 I1–I11 的单元级断言；L1（Python+链）覆盖上表完整流程；L2（真实模型）用真实 Qwen 权重运行全部 S0–S8（其中 S0–S3、S6 调真实模型，S4/S5/S7/S8 为快速链上对抗）并输出 `results/sim/` 报告。

---

## 5. 测试入口与注入流程

```bash
# 0) 安装
npm ci
python3 -m venv --system-site-packages .venv
.venv/bin/pip install -r requirements.txt -r requirements-sim.txt

# 1) 合约单元 + 对抗测试（L0）
npm test                       # hardhat test

# 1b) 应用/统计测试（离线 4 项通过；本机节点工作流 6 项默认跳过）
python -m unittest discover -s test -v

# 2) 端到端 Stub 验收（L1，CI 必跑，无需下载模型）
npm run test:e2e               # 启本地链 → 部署 → 跑 sim/run_acceptance.py --mode stub

# 3) 可选：真实模型审计（L2）
#    先下载 Qwen3-0.6B 与 Qwen2.5-0.5B-Instruct 到 models/（见 README）
.venv/bin/python sim/run_acceptance.py --mode real --save-report

# 4) 原有实验回归
cd experiments && python e1_gas.py ...  # 需本地链已启动并部署
```

注入点：
- 测试代码：`test/Adversarial.test.js`（Hardhat）、`sim/`（端到端）、`sim/tests/`（纯 Python 单测）。
- 运行入口：`package.json` scripts（`test` / `test:sim` / `test:e2e` / `test:workflow`）、`scripts/run_e2e.js`（跨平台启动本地链+部署+Python）、`scripts/start.py`（一键启动工作台）。
- CI：`.github/workflows/tests.yml`，每次 push/PR 跑 L0 + 仿真单测 + 离线应用测试 + L1 + 专用本机节点 AppTest 工作流；L2 为手动触发/本地。
- 结果产物：`results/sim/acceptance_stub.json`、`results/sim/acceptance_real.json`、`results/sim/reports/*.json`（Stub 运行结果入库供审计；真实模型运行也保存报告）。

---

## 6. 失败基线（优化前，已记录）

基线时间：2026-12-28；旧合约提交：`0e35cdc`。

- **红队基线** `results/sim/baseline_before_optimization.json`：对旧合约复现
  **7/7** 攻击路径——模型重注册覆盖、非白名单自封 verifier + 空壳证据
  `Verified`、撤销后模型抢占、未授权 provider 提交请求、无报告立即罚没、
  无提现函数、批量根无消费方。
- **端到端基线** `results/sim/acceptance_stub_before_optimization.json`：
  9/9 场景失败（旧合约缺少 `setProvider`、审计报告、签名绑定等协议能力）。
- **新增仿真模块单测**（不依赖旧合约）：7/7 通过；其中 Stub 的
  `model_swap`、`hidden_prompt` 被 MMD 检出（p=0.002），`quantize` 未检出
  （阴性结果，如实记录），reference-vs-reference 阴性对照不显著。

> 上述基线先于任何合约/界面修改产生；后续优化以同一套测试转绿为准。

> 优化完成后同一命令必须全绿；若场景本身设计有误，先修测试规范并有记录地更新本文档，不得为了让实现通过而放宽断言。

---

## 7. 完成定义（Definition of Done）

1. L0 全部 Hardhat 测试通过（含原有用例与新对抗用例）。
2. L1 Stub 验收全部场景通过，报告写明每项 p 值、状态、余额与 tx hash。
3. L2 真实模型（Qwen3-0.6B vs Qwen2.5-0.5B-Instruct）跑出报告：swap/template 检出、reference-vs-reference 不误报；quantize 检出或未检出都必须如实记录；未检出时系统不能因此判 `Verified` 或罚没。
4. README 明确更新为“审计层证据登记与争议协议”，删除“证明没调包”的过度宣称，说明信任假设与仍未实现部分。
5. 提交并推送分支，CI 通过。

### 7.1 当前状态（2026-12-28）

- L0：`npm test` → **62 passing**（基础 18 + 对抗 28 + 生命周期 16）。
- L1：`npm run test:e2e` → **9/9 场景通过**（Stub；见 `results/sim/acceptance_stub.json`）。
- 应用/统计：`python -m unittest discover -s test` 离线 4 通过 + 6 跳过；`AUDIT_LOCAL_TEST=1` 8/8 通过（专用本机节点）。
- L2：`npm run test:e2e:real` → **9/9 场景通过**（Qwen3-0.6B vs Qwen2.5-0.5B-Instruct；
  swap/template/int8 均检出，诚实与阴性对照未检出；见 `results/sim/acceptance_real.json` 与 `results/sim/reports/`）。
- E1–E5 已按 v2 语义重写/复跑（E1/E2 口径已纠偏；E3 分层检验；E4/E5 新协议）；
  结果见 `results/` 与 `results/figures/`。
- README 已改为「审计层」诚实定位，并补充信任假设、低功效边界与已知限制。
- 合并说明：已合入 PR #1（audit.py 读模型、工作台、Lifecycle/AppTest、start.py 等）并适配到 v2 协议；模型版本 ID 不可复用、争议在仲裁窗口内裁决、超时退款。
- 备注：L2 真实模型权重不入库；CI 跑 L0 + 仿真单测 + 离线应用测试 + L1；分支推送与 CI 状态以 GitHub 为准。
