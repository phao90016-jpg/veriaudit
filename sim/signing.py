# -*- coding: utf-8 -*-
"""签名、摘要与规范 JSON 工具。

所有签名使用 EIP-191 personal_sign（32 字节原语），与 Solidity 端
`ecrecover(keccak256("\\x19Ethereum Signed Message:\\n32" || hash), ...)` 对齐。
"""
from __future__ import annotations

import json
from typing import Any

from eth_account import Account
from eth_account.messages import encode_defunct
from web3 import Web3


# Hardhat 默认助记词 "test test ... junk" 派生的前 9 个开发账户私钥。
# 仅用于本地链测试；不要用于任何真实网络。
HARDHAT_KEYS = [
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
    "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
    "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
    "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
    "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
    "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
    "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
]


def account(i: int) -> Account:
    return Account.from_key(HARDHAT_KEYS[i])


def canonical_json(obj: Any) -> bytes:
    """稳定序列化：排序 key、无多余空格、UTF-8。"""
    return json.dumps(obj, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":")).encode("utf-8")


def keccak_hex(data: bytes | str) -> str:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return Web3.to_hex(Web3.keccak(data))


def sign_hash(private_key: str, hash_hex: str) -> bytes:
    """对 32 字节 hash 做 personal_sign，返回 65 字节签名。"""
    digest = _digest_bytes(hash_hex)
    msg = encode_defunct(primitive=digest)
    signed = Account.sign_message(msg, private_key=private_key)
    return bytes(signed.signature)


def recover_hash(hash_hex: str, signature: bytes | str) -> str:
    digest = _digest_bytes(hash_hex)
    msg = encode_defunct(primitive=digest)
    return Account.recover_message(msg, signature=signature)


def _digest_bytes(hash_hex: str | bytes) -> bytes:
    if isinstance(hash_hex, (bytes, bytearray)):
        raw = bytes(hash_hex)
        return raw[1:] if len(raw) == 33 and raw[0] == 0 else raw
    s = str(hash_hex)
    if s.startswith("0x"):
        s = s[2:]
    raw = bytes.fromhex(s)
    if len(raw) != 32:
        raise ValueError(f"expected 32-byte digest, got {len(raw)} bytes")
    return raw


def hash_artifact(obj: Any) -> str:
    """链下工件摘要 = keccak256(canonical_json)。"""
    return keccak_hex(canonical_json(obj))
