# -*- coding: utf-8 -*-
"""造演示数据（协议 v2）：一个已验证请求、一个争议中请求、一个待核验请求。"""
import time

from common import (connect, load_contract, send_tx, keccak_hex,
                    submit_evidence_signed, submit_audit_signed)

STAKE = 10**16
w3 = connect()
c = load_contract(w3)
acct = w3.eth.accounts[0]
run_id = int(time.time() * 1000)

model_id = keccak_hex("qwen3-0.6b-v1")
root = keccak_hex("weights-root-qwen3-0.6b")
manifest = keccak_hex("manifest-qwen3-0.6b-v1")
scope = (root, 3, 2, 3600, acct)

if not c.functions.getModel(model_id).call()[5]:
    send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1), acct,
            value=STAKE)
    print("模型已登记")

# 请求 1：走完 提交 → TEE 证据 → 核验 → 行为审计（未检出）
rid1 = keccak_hex("request-001")
if c.functions.getRequest(rid1).call()[6] == 0:
    send_tx(w3, c.functions.submitRequest(
        rid1, model_id, keccak_hex("input-demo"), keccak_hex("output-demo")), acct)
    submit_evidence_signed(w3, c, acct, rid1, keccak_hex("evidence-demo"), 2, scope)
    send_tx(w3, c.functions.verifyRequest(rid1), acct)
    submit_audit_signed(w3, c, acct, rid1, keccak_hex("audit-demo-no-shift"), 25, 100, False)
    print("request-001 已验证")

# 请求 2：已验证，锚定“检出偏移”的审计报告后发起挑战 → 争议中
rid2 = keccak_hex("request-002")
if c.functions.getRequest(rid2).call()[6] == 0:
    send_tx(w3, c.functions.submitRequest(
        rid2, model_id, keccak_hex("input-002"), keccak_hex("output-002")), acct)
    submit_evidence_signed(w3, c, acct, rid2, keccak_hex("evidence-002"), 2, scope)
    send_tx(w3, c.functions.verifyRequest(rid2), acct)
    submit_audit_signed(w3, c, acct, rid2, keccak_hex("audit-demo-shift"), 25, 100, True)
    send_tx(w3, c.functions.openDispute(rid2), acct, value=STAKE)
    print("request-002 争议中（需等挑战期后裁决）")

# 请求 3：只提交了请求，还没证据
rid3 = keccak_hex("request-003")
if c.functions.getRequest(rid3).call()[6] == 0:
    send_tx(w3, c.functions.submitRequest(
        rid3, model_id, keccak_hex("input-003"), keccak_hex("output-003")), acct)
    print("request-003 待提交证据")

print("完成，区块高度:", w3.eth.block_number)
