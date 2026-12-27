"""VeriAudit 服务商掉包对抗仿真包。

模块：
  backends.py  确定性 Stub 与真实 HuggingFace 模型后端
  tee.py       模拟 TEE 测量回执（协议级仿真，非真实硬件）
  provider.py  本地 OpenAI 兼容 API 服务商（诚实 / 掉包 / 隐藏提示 / 量化）
  mmd.py       按 prompt 分层的 MMD 置换检验
  auditor.py   黑盒行为审计员：采样、检验、报告签名
  signing.py   Hardhat 账户密钥、EIP-191 签名与规范 JSON
"""

__all__ = [
    "backends",
    "tee",
    "provider",
    "mmd",
    "auditor",
    "signing",
]
