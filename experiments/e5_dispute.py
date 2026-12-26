# -*- coding: utf-8 -*-
"""E5 争议流程：正常 / 作弊 / 误报 三种 case 的端到端时间线

产出：results/e5_dispute.json（含每步时间戳与交易哈希）
"""
import time
import json

from common import (connect, load_contract, send_tx, keccak_hex, save_json)


def run():
    w3 = connect()
    c = load_contract(w3)
    acct = w3.eth.accounts[0]

    model_id = keccak_hex("qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    if c.functions.getModel(model_id).call()[5] is False:
        send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1),
                acct, value=w3.to_wei(0.01, "ether"))

    timeline = {}

    def rec(case, step, t0, extra=None):
        timeline.setdefault(case, []).append({
            "step": step,
            "t_ms": round((time.perf_counter() - t0) * 1000, 2),
            "extra": extra or {},
        })

    # ---------- Case A：正常流程 ----------
    t0 = time.perf_counter()
    rid = keccak_hex("e5-normal")
    r = send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in"), keccak_hex("out")), acct)
    rec("normal", "submitRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.submitEvidence(
        rid, keccak_hex("ev"), 3, (root, 1, 1, 3600, acct)), acct)
    rec("normal", "submitEvidence", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.verifyRequest(rid), acct)
    rec("normal", "verifyRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    status = c.functions.getRequest(rid).call()[6]
    rec("normal", "final_status", t0, {"status": status})

    # ---------- Case B：作弊被发现 ----------
    t0 = time.perf_counter()
    rid = keccak_hex("e5-cheat")
    send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in-b"), keccak_hex("out-b")), acct)
    rec("cheat", "submitRequest", t0)
    send_tx(w3, c.functions.submitEvidence(
        rid, keccak_hex("ev-b"), 3, (root, 1, 1, 3600, acct)), acct)
    rec("cheat", "submitEvidence", t0)
    # 链下核验失败 → 发起挑战
    r = send_tx(w3, c.functions.openDispute(rid), acct,
                value=w3.to_wei(0.01, "ether"))
    rec("cheat", "openDispute", t0, {"tx": r.transactionHash.hex()})
    r = send_tx(w3, c.functions.resolveDispute(rid, True), acct)
    rec("cheat", "resolveDispute(providerFault=true)", t0, {"tx": r.transactionHash.hex()})
    rec("cheat", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    # ---------- Case C：误报（挑战失败） ----------
    t0 = time.perf_counter()
    rid = keccak_hex("e5-false")
    send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in-c"), keccak_hex("out-c")), acct)
    rec("false_alarm", "submitRequest", t0)
    send_tx(w3, c.functions.submitEvidence(
        rid, keccak_hex("ev-c"), 3, (root, 1, 1, 3600, acct)), acct)
    rec("false_alarm", "submitEvidence", t0)
    send_tx(w3, c.functions.verifyRequest(rid), acct)
    rec("false_alarm", "verifyRequest", t0)
    r = send_tx(w3, c.functions.openDispute(rid), acct,
                value=w3.to_wei(0.01, "ether"))
    rec("false_alarm", "openDispute", t0, {"tx": r.transactionHash.hex()})
    r = send_tx(w3, c.functions.resolveDispute(rid, False), acct)
    rec("false_alarm", "resolveDispute(providerFault=false)", t0,
        {"tx": r.transactionHash.hex()})
    rec("false_alarm", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    save_json("e5_dispute.json", timeline)
    print(json.dumps(timeline, ensure_ascii=False, indent=2)[:800])
    return timeline


if __name__ == "__main__":
    run()
