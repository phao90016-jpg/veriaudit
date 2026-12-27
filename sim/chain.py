# -*- coding: utf-8 -*-
"""链上交互辅助：连接本地 Hardhat、发交易、验签、断言 revert。"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from web3 import Web3
from web3.contract import Contract

from .signing import HARDHAT_KEYS, account, hash_artifact, keccak_hex, sign_hash


class ProtocolUnsupported(RuntimeError):
    """目标协议需要的合约函数不存在（用于优化前基线）。"""


def connect(rpc_url: str) -> Web3:
    w3 = Web3(Web3.HTTPProvider(rpc_url))
    if not w3.is_connected():
        raise RuntimeError(f"无法连接本地链：{rpc_url}")
    return w3


def load_contract(w3: Web3, abi_path: str | Path, address: str) -> Contract:
    abi = json.loads(Path(abi_path).read_text(encoding="utf-8"))
    return w3.eth.contract(address=Web3.to_checksum_address(address), abi=abi)


def has_function(c: Contract, name: str) -> bool:
    try:
        getattr(c.functions, name)
        return True
    except AttributeError:
        return False


def require_function(c: Contract, name: str):
    fn = getattr(c.functions, name, None)
    if fn is None:
        raise ProtocolUnsupported(f"合约缺少函数 {name}()（优化前基线）")
    return fn


def send_tx(w3: Web3, fn, acct, value: int = 0) -> dict:
    tx = {"from": acct.address, "value": int(value)}
    h = fn.transact(tx)
    receipt = w3.eth.wait_for_transaction_receipt(h)
    if receipt["status"] != 1:
        raise RuntimeError(f"transaction failed: {receipt['transactionHash'].hex()}")
    return receipt


def expect_revert(w3: Web3, fn, acct, value: int = 0,
                  contains: str | None = None) -> tuple[bool, str]:
    """先 eth_call 模拟，再实际发送确认；返回 (是否按预期 revert, 说明)。"""
    try:
        fn.call({"from": acct.address, "value": int(value)})
    except Exception as e:
        msg = str(e)
        if contains and contains.lower() not in msg.lower():
            return False, f"reverted but missing {contains!r}: {msg[:240]}"
        return True, msg[:240]
    # call 没 revert：实际发交易看看是否仍不 revert
    try:
        send_tx(w3, fn, acct, value)
    except Exception as e:
        return True, str(e)[:240]
    return False, "call succeeded (no revert)"


def advance_time(w3: Web3, seconds: int):
    w3.provider.make_request("evm_increaseTime", [int(seconds)])
    w3.provider.make_request("evm_mine", [])


def balance(w3: Web3, address: str) -> int:
    return int(w3.eth.get_balance(Web3.to_checksum_address(address)))


def gas_cost(receipt: dict) -> int:
    price = receipt.get("effectiveGasPrice", 0)
    return int(receipt["gasUsed"]) * int(price)


def normalize(obj):
    """把 web3 返回的 bytes/HexBytes 递归转成 0x 字符串，便于比较与 JSON 序列化。"""
    if isinstance(obj, (bytes, bytearray)):
        return Web3.to_hex(obj)
    if isinstance(obj, tuple):
        return tuple(normalize(x) for x in obj)
    if isinstance(obj, list):
        return [normalize(x) for x in obj]
    if isinstance(obj, dict):
        return {k: normalize(v) for k, v in obj.items()}
    if obj.__class__.__name__ == "HexBytes":
        return Web3.to_hex(obj)
    return obj


def model_tuple(c: Contract, model_id: str):
    return normalize(c.functions.getModel(model_id).call())


def request_tuple(c: Contract, request_id: str):
    return normalize(c.functions.getRequest(request_id).call())


def evidence_binding_hash(c: Contract, request_id: str, digest: str,
                          kind: int, scope: tuple) -> str:
    fn = require_function(c, "evidenceBindingHash")
    return fn(request_id, digest, kind, scope).call()


def audit_binding_hash(c: Contract, request_id: str, report_digest: str,
                       n_samples: int, alpha_bps: int,
                       shift_detected: bool) -> str:
    fn = require_function(c, "auditReportBindingHash")
    return fn(request_id, report_digest, n_samples, alpha_bps,
              shift_detected).call()


def sign_binding(c: Contract, binding_fn, *args, private_key: str) -> tuple[str, str]:
    """返回 (binding_hash, signature_hex)。"""
    h = binding_fn(*args).call()
    sig = sign_hash(private_key, h)
    return h, "0x" + bytes(sig).hex()


def provider_evidence_hash(c: Contract, request_id: str, digest: str,
                           kind: int, scope: tuple) -> str:
    return evidence_binding_hash(c, request_id, digest, kind, scope)
