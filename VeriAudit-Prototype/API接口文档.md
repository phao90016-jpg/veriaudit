# VeriAudit API 接口文档

Base URL：`http://127.0.0.1:8787/api`

请求体为 JSON。写操作通过请求头传递角色：

```text
X-Veriaudit-Role: admin | provider | verifier | challenger | judge | observer
```

也可以使用 body 中的 `actor`；请求头优先。读操作不需要角色。

## 1. 健康与任务

### `GET /api/health`

返回本地链、合约、角色、验证者白名单、区块高度、字节码校验。

```json
{
  "ok": true,
  "rpc": "http://127.0.0.1:8547",
  "chainId": 31337,
  "blockNumber": 26,
  "contract": "0x5FbDB2315678afecb367f032d93F642f64180aa3",
  "codeMatches": true,
  "roles": {"admin": {"label": "平台管理员", "address": "0xf39F...", "readOnly": false}},
  "verifier": "0x3C44...",
  "verifierAuthorized": true,
  "arbiter": "0x15d3...",
  "periodSeconds": 3600
}
```

### `GET /api/tasks`

返回 SQLite 中的任务元数据。

### `POST /api/tasks`

创建任务元数据（链下），不代表提交请求。

```json
{"id": "audit-001", "title": "客服回答审计", "modelName": "qwen3-0.6b", "version": 1, "source": "manual"}
```

### `GET /api/tasks/:id/state?modelName=&version=`

返回当前真实链上状态：请求、模型、证据、争议、待提取余额、事件时间线。若请求已绑定另一模型版本，返回 409 与可读说明。

### `GET /api/tasks/:id/verification?modelName=&version=`

返回十项协议检查。状态为 `pass / fail / unchecked / warn`。

### `GET /api/tasks/:id/report?modelName=&version=`

返回完整审计报告 JSON（任务、状态、核验、信任边界）。

## 2. 模型

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/models` | 任意 | 链上模型版本、当前质押、清单 |
| GET | `/api/models/files` | 任意 | `results/model.json` 与期望文件 |
| POST | `/api/models/register` | 服务商 | 登记版本并质押 0.01 ETH |
| POST | `/api/models/revoke` | 服务商 | 撤销版本，停止新请求 |
| POST | `/api/models/release` | 服务商 | 解锁后释放质押到待提取余额 |
| POST | `/api/models/rehash` | 任意 | 重新扫描真实模型文件并计算清单根 |

`/api/models/rehash` 会调用 `scripts/hash_model.py`，读取真实 `模型文件/`。

## 3. 请求与证据

### `POST /api/requests`（服务商）

```json
{
  "name": "audit-001",
  "modelName": "qwen3-0.6b",
  "version": 1,
  "input": {"system": "...", "user": "...", "tools": []},
  "output": "...",
  "config": {"temperature": 0.2, "top_p": 0.9, "max_tokens": 256, "seed": 42}
}
```

后端规范化后计算 keccak 承诺并提交真实交易。响应包含 `requestHash` 与三个承诺。

### `POST /api/evidence`（验证者）

```json
{
  "name": "audit-001",
  "modelName": "qwen3-0.6b",
  "version": 1,
  "kind": 3,
  "report": "{\"schema\":\"veriaudit.report.v1\"}",
  "invalid": false
}
```

- `kind`：1 ZK 声明、2 TEE 声明、3 行为检验；
- `invalid: true` 是演示专用：故意将 Scope 的模型根写成 0，实际发送交易，由合约拒绝；接口以 `{rejected: true, error, raw}` 返回，方便教学展示；
- 正常提交会保存报告原文到 `backend/data/reports/<digest>.json`。

### `GET /api/reports/:digest`

读取本机保存的报告原文。摘要必须匹配 `0x` + 64 位十六进制。

## 4. 动作

| 方法 | 路径 | 角色 | 合约动作 |
|---|---|---|---|
| POST | `/api/actions/verify` | 管理/服务商/验证者/挑战者/仲裁者 | `verifyRequest` |
| POST | `/api/actions/expire` | 同上 | `expireRequest` |
| POST | `/api/actions/challenge` | 挑战者 | `openDispute` + 0.01 ETH |
| POST | `/api/actions/advance` | 仲裁者/管理员 | 本地 `evm_setNextBlockTimestamp` + `evm_mine` |
| POST | `/api/actions/resolve` | 仲裁者 | `resolveDispute` |
| POST | `/api/actions/withdraw` | 服务商/挑战者 | `withdraw` |

`advance` 只影响本地 Hardhat 测试链，界面必须明确标注。

## 5. 浏览器、实验、推理

### `GET /api/explorer`

返回最近事件与健康状态。事件包含区块、时间、交易、调用者、Gas、参数、模型名（登记事件）。

### `GET /api/redteam`

返回远程 v2.1 红队验收结果（只读）：

- `stub` / `real`：9 个场景的通过情况、检查数、行为审计摘要；
- `baseline`：优化前旧合约 7 条红队攻击路径；
- `before`：优化前 Stub 验收 0/9；
- `testPlanUrl`：`/docs/TEST_PLAN_v2.md`；
- `caveat`：明确这些结果不属于当前 EIP-712 主协议。

### `GET /api/experiments`

返回：

- `e1`：4 行 Gas 数据；
- `e2`：2 行延迟/吞吐；
- `e2samples`：排队样本；
- `e3`：12 行 MMD 检测；
- `power`：功效表；
- `e4`：14 行异常拒绝；
- `e5`：4 个争议场景；
- `generated`：manifest 与模型清单。

### `POST /api/infer`

服务商/任意只读调用均可，用于本地真实 Qwen3 推理（不写链）。请求：

```json
{"system": "...", "user": "...", "maxNewTokens": 64, "temperature": 0.2, "topP": 0.9, "seed": 42}
```

响应：

```json
{"output": "...", "model": "qwen3-0.6b", "source": "local_qwen3", "device": "cpu", "loadSeconds": 1.2, "generationSeconds": 1.3, "totalSeconds": 2.6}
```

需要后端检测到安装 `torch` 和 `transformers` 的 Python；否则返回 503，页面仍可使用教学示例输入。

## 6. 错误格式

```json
{
  "ok": false,
  "error": "当前角色不能执行该操作；允许的角色：provider",
  "code": "permission_denied",
  "raw": "可选原始技术错误"
}
```

常见错误：

| 合约原因 | 界面解释 |
|---|---|
| `inactive` | 模型版本未激活，或质押低于 0.01 ETH |
| `not publisher` | 当前账户不是发布者 |
| `duplicate request` | 请求编号已存在且不可重绑定 |
| `root mismatch` | 证据模型根与登记版本不一致 |
| `evidence late` | 超过出证截止时间 |
| `signature mismatch` | EIP-712 签名与证据不匹配 |
| `not verifier` | 不在验证者白名单 |
| `nonce used` | nonce 重放 |
| `not arbiter` | 只有独立仲裁者可以裁决 |
| `nothing due` | 没有待提取余额 |

前端保留原始错误，支持在提示中展开。
