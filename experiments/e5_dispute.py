# -*- coding: utf-8 -*-
"""E5 争议流程（协议 v2）：正常 / 作弊 / 误报 三种 case 的端到端时间线。

v2 变化：每个 case 使用独立模型；作弊 case 必须先有 shiftDetected=true 的
行为审计报告，owner 才能在仲裁窗口内判有责；误报 case 有 false 报告，
判无责时挑战者质押归发布者。

产出：results/e5_dispute.json（含每步时间戳、交易哈希与终态）
"""
import time
import json

from uuid import uuid4
from common import (connect, load_contract, send_tx, keccak_hex, save_json,
                    submit_evidence_signed, submit_audit_signed,
                    private_key_for)


def run():
    run_id = uuid4().hex
    w3 = connect()
    c = load_contract(w3)
    owner, publisher, provider, verifier, challenger = w3.eth.accounts[:5]
    verifier_key = private_key_for(verifier)
    stake = w3.to_wei(0.01, "ether")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")

    def new_model(tag):
        mid = keccak_hex(f"{run_id}-{tag}-qwen3-0.6b-v1")
        send_tx(w3, c.functions.registerModel(mid, root, manifest, 1),
                publisher, value=stake)
        send_tx(w3, c.functions.setProvider(mid, provider, True), publisher)
        return mid

    timeline = {}

    def rec(case, step, t0, extra=None):
        timeline.setdefault(case, []).append({
            "step": step,
            "t_ms": round((time.perf_counter() - t0) * 1000, 2),
            "extra": extra or {},
        })

    # ---------- Case A：正常流程 ----------
    t0 = time.perf_counter()
    mid = new_model("normal")
    rid = keccak_hex(f"{run_id}-e5-normal")
    r = send_tx(w3, c.functions.submitRequest(
        rid, mid, keccak_hex("in"), keccak_hex("out")), provider)
    rec("normal", "submitRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = submit_evidence_signed(w3, c, verifier, rid, keccak_hex("ev"), 2,
                               (root, 1, 2, 3600, verifier), private_key=verifier_key)
    rec("normal", "submitEvidence", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.verifyRequest(rid), provider)
    rec("normal", "verifyRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = submit_audit_signed(w3, c, verifier, rid, keccak_hex("audit-normal"),
                            25, 100, False, private_key=verifier_key)
    rec("normal", "submitAuditReport(false)", t0,
        {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    rec("normal", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    # ---------- Case B：作弊被发现 ----------
    t0 = time.perf_counter()
    mid = new_model("cheat")
    rid = keccak_hex(f"{run_id}-e5-cheat")
    r = send_tx(w3, c.functions.submitRequest(
        rid, mid, keccak_hex("in-b"), keccak_hex("out-b")), provider)
    rec("cheat", "submitRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    # 行为审计检出偏移并锚定；单靠报告不会使请求 Verified
    r = submit_audit_signed(w3, c, verifier, rid, keccak_hex("audit-cheat-true"),
                            25, 100, True, private_key=verifier_key)
    rec("cheat", "submitAuditReport(true)", t0,
        {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.openDispute(rid), challenger, value=stake)
    rec("cheat", "openDispute", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.resolveDispute(rid, True), owner)
    rec("cheat", "resolveDispute(providerFault=true)", t0,
        {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    rec("cheat", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    # ---------- Case C：误报（挑战失败） ----------
    t0 = time.perf_counter()
    mid = new_model("false")
    rid = keccak_hex(f"{run_id}-e5-false")
    send_tx(w3, c.functions.submitRequest(
        rid, mid, keccak_hex("in-c"), keccak_hex("out-c")), provider)
    rec("false_alarm", "submitRequest", t0)
    submit_evidence_signed(w3, c, verifier, rid, keccak_hex("ev-c"), 2,
                           (root, 1, 2, 3600, verifier), private_key=verifier_key)
    rec("false_alarm", "submitEvidence", t0)
    send_tx(w3, c.functions.verifyRequest(rid), provider)
    rec("false_alarm", "verifyRequest", t0)
    submit_audit_signed(w3, c, verifier, rid, keccak_hex("audit-false"),
                        25, 100, False, private_key=verifier_key)
    rec("false_alarm", "submitAuditReport(false)", t0)
    r = send_tx(w3, c.functions.openDispute(rid), challenger, value=stake)
    rec("false_alarm", "openDispute", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.resolveDispute(rid, False), owner)
    rec("false_alarm", "resolveDispute(providerFault=false)", t0,
        {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    rec("false_alarm", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    for case, expected in [("normal", 2), ("cheat", 4), ("false_alarm", 4)]:
        if timeline[case][-1]["extra"]["status"] != expected:
            raise AssertionError(timeline[case])
    save_json("e5_dispute.json", timeline)
    print(json.dumps(timeline, ensure_ascii=False, indent=2)[:800])
    return timeline


if __name__ == "__main__":
    run()
