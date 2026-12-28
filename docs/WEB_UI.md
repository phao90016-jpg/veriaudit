# VeriAudit v2.1 · React Web 工作台

本文件说明主 UI（`frontend/` + `backend/`）与 v2.1 主协议的对应关系。

## 启动

```powershell
.\启动.ps1          # 等价于 启动_Web.ps1
# http://127.0.0.1:8787
.\停止.ps1
```

- 本地链：8545，chainId 31337
- API / 静态前端：8787
- Streamlit 备用：`启动_Streamlit.ps1`（8501）

## 角色

| 角色 | Hardhat 账户 | 链上权限 |
|---|---|---|
| 平台管理员 / 仲裁者 | #0 owner | 管理验证者/期限、裁决争议、退款 |
| 模型发布者 | #1 | 登记/撤销模型、设置 provider、提取质押 |
| 授权服务商 | #2 | 提交请求（登记模型后自动授权） |
| 授权验证者 | #3 | 提交 EIP-191 执行证据与行为审计报告 |
| 挑战者 | #4 | 在请求 deadline 前质押并挑战 |
| 只读观察者 | #5 | 只读 |

## 主流程

1. **模型中心**（发布者）：登记模型 `modelId = keccak(name, version)`、`root`、`manifestHash`、版本，缴纳 0.01 ETH；自动 `setProvider(服务商, true)`。
2. **创建请求**（服务商）：提交 `modelId`、`inputHash`、`outputHash`。v2.1 不承诺 `configHash`；配置字段只作链下说明。
3. **证据中心**（验证者）：
   - **执行证据**：ZK/TEE，`kind` 与 `env` 匹配，EIP-191 绑定请求/模型根/输入输出/kind/Scope；每个请求只能一份。
   - **行为审计报告**：独立锚定，`shiftDetected`、`nSamples`、`alphaBps`，不能使单请求变为 Verified。
4. **联合核验**：十项 v2.1 检查；`checkScope` 为空后 `verifyRequest` → `声明匹配`。
5. **争议仲裁**：挑战者在请求 deadline 前质押 0.01 ETH；owner 在仲裁窗口内裁决；判有责必须有 `shiftDetected=true` 的行为报告；裁决/退款直接转账，没有 pull payment 余额。
6. **审计报告**：在线预览、JSON 导出、打印 PDF。

## 页面

审计工作台、审计任务、模型中心、证据中心、联合核验、争议仲裁、实验分析、红队验收、审计浏览器、审计报告。

## 自动验收

```powershell
npm test                 # v2.1 合约：62 passing
npm run test:web-api     # API：模型/请求/证据/行为报告/争议/红队
npm run test:web-e2e     # 11 路由 + 浏览器主流程
```

演示模式：右上角 **演示**，三个场景（正常/异常证据/争议）由后端真实上链执行，各自创建独立任务与模型版本。

定稿截图位于 `screenshots/v21-web/`。

## 边界

- 不包含真实 zk 证明器或真实 TEE 硬件；
- 行为审计是分布级证据，不能证明单请求实际使用了哪个模型；
- 仲裁者仍是 owner；
- v2.1 没有 configHash、拉取支付、独立仲裁者；
- Streamlit 工作台保留作为备用。
