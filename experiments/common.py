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

BASE = Path(__file__).resolve().parent
RESULTS = Path(os.getenv("RESULTS_DIR", BASE.parent / "results"))
RESULTS.mkdir(parents=True, exist_ok=True)

RPC_URL = os.getenv("RPC_URL", "http://127.0.0.1:8545")
CONTRACT_ADDRESS = os.getenv("CONTRACT_ADDRESS", "")
ABI_PATH = Path(os.getenv("ABI_PATH", str(BASE / "abi.json")))
PRIVATE_KEY = os.getenv("PRIVATE_KEY", "")


def connect():
    """连接本地链（Hardhat / Anvil）"""
    if Web3 is None:
        raise RuntimeError("需要安装 web3：pip install web3")
    w3 = Web3(Web3.HTTPProvider(RPC_URL, request_kwargs={"timeout": 4}))
    if not w3.is_connected():
        raise RuntimeError(f"无法连接 {RPC_URL}，请先启动本地链")
    if w3.eth.chain_id != 31337:
        raise RuntimeError("当前仅支持 chainId 31337 的本地开发链")
    return w3


def load_contract(w3):
    meta = {}
    if not CONTRACT_ADDRESS:
        path = BASE / "contract.json"
        if not path.exists():
            raise RuntimeError("尚未部署，请运行 npm run deploy")
        meta = json.loads(path.read_text(encoding="utf-8"))
        if meta.get("chainId") != w3.eth.chain_id or "codeHash" not in meta:
            raise RuntimeError("部署信息已失效，请运行 npm run deploy")
        if (meta["blockNumber"] > w3.eth.block_number or
                Web3.to_hex(w3.eth.get_block(meta["blockNumber"]).hash) != meta["blockHash"]):
            raise RuntimeError("节点已重置，请运行 npm run deploy")
    address = Web3.to_checksum_address(CONTRACT_ADDRESS or meta["address"])
    code = w3.eth.get_code(address)
    if not code or (meta and Web3.to_hex(Web3.keccak(code)) != meta["codeHash"]):
        raise RuntimeError("合约代码缺失或版本不一致，请运行 npm run deploy")
    if not ABI_PATH.exists():
        raise RuntimeError("缺少 ABI，请运行 npm run deploy")
    abi = json.loads(ABI_PATH.read_text(encoding="utf-8"))
    contract = w3.eth.contract(address=address, abi=abi)
    if not hasattr(contract.functions, "checkScope"):
        raise RuntimeError("ABI 版本过旧，请重新部署")
    contract.functions.checkScope(bytes(32)).call()
    return contract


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
        h = w3.eth.send_raw_transaction(signed.raw_transaction)
    else:
        h = fn.transact({"from": account_addr, "value": value})
    receipt = w3.eth.wait_for_transaction_receipt(h, timeout=30)
    if receipt.status != 1:
        raise RuntimeError(f"交易失败：{Web3.to_hex(h)}")
    return receipt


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
