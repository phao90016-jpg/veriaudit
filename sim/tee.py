# -*- coding: utf-8 -*-
"""模拟 TEE 测量回执。

协议级仿真：执行环境持有独立的测量密钥，对“实际模型/运行时配置”的
measurement 与请求/输出哈希签名。服务商可以篡改对外声称的 model 字段，
但无法伪造测量值签名——这与真实 TEE 远程证明的安全假设一致。

measurement 覆盖模型文件根 + 运行策略（隐藏提示 / 量化），对应选题中的
“模型、精度、隐藏提示”。真实部署应替换为 NVIDIA CC / TDX 等远程证明。
"""
from __future__ import annotations

import time
from typing import Any

from web3 import Web3

from .signing import hash_artifact, keccak_hex, recover_hash, sign_hash


TEE_AUTHORITY_KEY = keccak_hex("veriaudit-simulated-tee-authority-key-v1")
TEE_AUTHORITY_ADDRESS = Web3().eth.account.from_key(TEE_AUTHORITY_KEY).address


def profile_root(base_root: str, distortion: str | None) -> str:
    """实际执行配置的测量根：诚实 = 模型根；失真 = 模型根 + 策略标签。"""
    if distortion in (None, "none", "honest", "reference"):
        return base_root
    return keccak_hex(f"{base_root}|distortion={distortion}")


class TeeSimulator:
    def __init__(self, private_key: str = TEE_AUTHORITY_KEY):
        self.private_key = private_key
        from eth_account import Account
        self.address = Account.from_key(private_key).address

    def quote(self, measurement: str, request_id: str, input_hash: str,
              output_hash: str, nonce: str | None = None,
              timestamp: int | None = None) -> dict[str, Any]:
        payload = {
            "kind": "veriaudit.simulated_tee_quote.v1",
            "authority": self.address,
            "measurement": measurement,
            "request_id": request_id,
            "input_hash": input_hash,
            "output_hash": output_hash,
            "nonce": nonce or keccak_hex(f"{request_id}:{time.time_ns()}"),
            "timestamp": int(timestamp if timestamp is not None else time.time()),
        }
        digest = hash_artifact(payload)
        signature = sign_hash(self.private_key, digest)
        return {"payload": payload, "digest": digest,
                "signature": Web3.to_hex(signature)}

    @staticmethod
    def verify_quote(quote: dict[str, Any]) -> dict[str, Any]:
        payload = quote["payload"]
        digest = hash_artifact(payload)
        if str(digest).lower() != str(quote["digest"]).lower():
            raise ValueError("TEE quote digest mismatch")
        signer = recover_hash(digest, quote["signature"])
        if signer.lower() != payload["authority"].lower():
            raise ValueError("TEE quote signer mismatch")
        if payload["kind"] != "veriaudit.simulated_tee_quote.v1":
            raise ValueError("TEE quote kind mismatch")
        return payload

    @staticmethod
    def measurement_for(base_root: str, distortion: str | None) -> str:
        return profile_root(base_root, distortion)
