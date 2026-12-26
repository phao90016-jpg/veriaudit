# -*- coding: utf-8 -*-
"""造演示数据：一个已验证请求、一个争议中请求、一个待核验请求"""
import os
from common import connect, load_contract, send_tx, keccak_hex

w3 = connect()
c = load_contract(w3)
acct = w3.eth.accounts[0]

model_id = keccak_hex("qwen3-0.6b-v1")
root = keccak_hex("weights-root-qwen3-0.6b")
manifest = keccak_hex("manifest-qwen3-0.6b-v1")

if not c.functions.getModel(model_id).call()[5]:
    send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1), acct,
            value=w3.to_wei(0.01, "ether"))
    print("模型已登记")

scope = (root, 1, 1, 3600, acct)

# 请求 1：走完 提交 → 证据 → 核验
rid1 = keccak_hex("request-001")
if c.functions.getRequest(rid1).call()[6] == 0:
    send_tx(w3, c.functions.submitRequest(
        rid1, model_id, keccak_hex("input-demo"), keccak_hex("output-demo")), acct)
    send_tx(w3, c.functions.submitEvidence(
        rid1, keccak_hex("evidence-demo"), 3, scope), acct)
    send_tx(w3, c.functions.verifyRequest(rid1), acct)
    print("request-001 已验证")

# 请求 2：已提交证据，但被发起挑战
rid2 = keccak_hex("request-002")
if c.functions.getRequest(rid2).call()[6] == 0:
    send_tx(w3, c.functions.submitRequest(
        rid2, model_id, keccak_hex("input-002"), keccak_hex("output-002")), acct)
    send_tx(w3, c.functions.submitEvidence(
        rid2, keccak_hex("evidence-002"), 3, scope), acct)
    send_tx(w3, c.functions.verifyRequest(rid2), acct)
    send_tx(w3, c.functions.openDispute(rid2), acct, value=w3.to_wei(0.01, "ether"))
    print("request-002 争议中")

# 请求 3：只提交了请求，还没证据
rid3 = keccak_hex("request-003")
if c.functions.getRequest(rid3).call()[6] == 0:
    send_tx(w3, c.functions.submitRequest(
        rid3, model_id, keccak_hex("input-003"), keccak_hex("output-003")), acct)
    print("request-003 待提交证据")

print("完成，区块高度:", w3.eth.block_number)
