# Legacy v1 experiments

本目录保留的是旧版 VeriAudit 协调层实验脚本和原始结果。旧版合约只处理证据摘要
与 Scope，没有真实密码学证明；这些脚本不能作为 v2 可验证推理闭环的测试。

v2 的运行与验证入口为：

```powershell
npm run test:proof
npm test
npm run demo:zk
```

旧结果可以继续用于讨论批量存证、行为层 MMD 和争议状态机的历史实验，但不应在
答辩中表述为“zkLLM 证明生成或验证性能”。
