# -*- coding: utf-8 -*-
"""实验公共工具：连接链、加载合约、保存结果、Merkle 辅助"""
import json
import os
import csv
import time
from pathlib import Path

try:
    from web3 import Web3
except ImportError:  # 没装 web3 时，E3 demo 仍可运行
    Web3 = None

try:
    from web3.middleware import geth_poa_middleware
except Exception:  # web3 8.x 已移除该中间件
    geth_poa_middleware = None

BASE = Path(__file__).resolve().parent
RESULTS = BASE.parent / "results"
RESULTS.mkdir(exist_ok=True)

RPC_URL = os.getenv("RPC_URL", "http://127.0.0.1:8545")
CONTRACT_ADDRESS = os.getenv("CONTRACT_ADDRESS", "")
ABI_PATH = Path(os.getenv("ABI_PATH", str(BASE / "abi.json")))
PRIVATE_KEY = os.getenv("PRIVATE_KEY", "")


def connect():
    """连接本地链（Hardhat / Anvil）"""
    if Web3 is None:
        raise RuntimeError("需要安装 web3：pip install web3")
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    if not w3.is_connected():
        raise RuntimeError(f"无法连接 {RPC_URL}，请先启动本地链")
    # Hardhat 默认链 id 31337，若报 POA 错误可启用
    if geth_poa_middleware is not None:
        try:
            w3.middleware_onion.inject(geth_poa_middleware, layer=0)
        except Exception:
            pass
    return w3


def load_contract(w3):
    if not ABI_PATH.exists():
        raise RuntimeError(f"找不到 ABI 文件：{ABI_PATH}")
    abi = json.loads(ABI_PATH.read_text(encoding="utf-8"))
    if not CONTRACT_ADDRESS:
        raise RuntimeError("请设置环境变量 CONTRACT_ADDRESS")
    return w3.eth.contract(address=Web3.to_checksum_address(CONTRACT_ADDRESS), abi=abi)


def default_account(w3):
    if PRIVATE_KEY:
        return w3.eth.account.from_key(PRIVATE_KEY)
    return w3.eth.accounts[0]


def send_tx(w3, fn, account_addr, private_key=None, value=0):
    """发送交易并返回 receipt。
    account_addr: 发送方地址（本地链默认账户可免私钥）
    private_key: 若提供则本地签名，否则用节点解锁账户
    """
    if private_key:
        tx = fn.build_transaction({
            "from": account_addr,
            "nonce": w3.eth.get_transaction_count(account_addr),
            "value": value,
            "gas": 3_000_000,
        })
        signed = w3.eth.account.sign_transaction(tx, private_key)
        h = w3.eth.send_raw_transaction(signed.rawTransaction)
    else:
        h = fn.transact({"from": account_addr, "value": value})
    return w3.eth.wait_for_transaction_receipt(h)


def keccak_hex(s: str) -> bytes:
    return Web3.keccak(text=s)


def merkle_root(leaves):
    """简化版 Merkle 根：逐层两两 keccak 合并，奇数补自身"""
    if not leaves:
        return b"\x00" * 32
    layer = list(leaves)
    while len(layer) > 1:
        nxt = []
        for i in range(0, len(layer), 2):
            a = layer[i]
            b = layer[i + 1] if i + 1 < len(layer) else a
            nxt.append(Web3.keccak(a + b))
        layer = nxt
    return layer[0]


def save_csv(name, rows, header=None):
    path = RESULTS / name
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        if header:
            w.writerow(header)
        w.writerows(rows)
    print(f"已保存：{path}")
    return path


def save_json(name, obj):
    path = RESULTS / name
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"已保存：{path}")
    return path


def timer():
    return time.perf_counter()


# ---------------------------------------------------------------------------
# v2 协议：EIP-191 绑定签名与证据提交辅助（本地 Hardhat 演示账户 0）
# 真实部署请通过 PRIVATE_KEY 指定对应账户私钥。
# ---------------------------------------------------------------------------
HARDHAT_KEY0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"


def sign_binding(binding_hash, private_key=None):
    """对合约返回的 binding hash 做 personal_sign，返回 0x 签名。"""
    from eth_account import Account
    from eth_account.messages import encode_defunct
    key = private_key or os.getenv("PRIVATE_KEY") or HARDHAT_KEY0
    if isinstance(binding_hash, (bytes, bytearray)):
        binding_hash = Web3.to_hex(binding_hash)
    raw = bytes.fromhex(binding_hash.removeprefix("0x"))
    signed = Account.sign_message(encode_defunct(primitive=raw), private_key=key)
    return Web3.to_hex(signed.signature)


def submit_evidence_signed(w3, c, acct, request_id, digest, kind, scope,
                           private_key=None):
    """kind=1(ZK)/2(TEE)；env 必须匹配；返回交易回执。"""
    binding = c.functions.evidenceBindingHash(request_id, digest, kind, scope).call()
    sig = sign_binding(binding, private_key)
    return send_tx(w3, c.functions.submitEvidence(
        request_id, digest, kind, scope, sig), acct)


def submit_audit_signed(w3, c, acct, request_id, report_digest, n_samples,
                        alpha_bps, shift_detected, private_key=None):
    binding = c.functions.auditReportBindingHash(
        request_id, report_digest, int(n_samples), int(alpha_bps),
        bool(shift_detected)).call()
    sig = sign_binding(binding, private_key)
    return send_tx(w3, c.functions.submitAuditReport(
        request_id, report_digest, int(n_samples), int(alpha_bps),
        bool(shift_detected), sig), acct)
