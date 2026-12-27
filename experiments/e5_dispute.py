# -*- coding: utf-8 -*-
"""E5 争议流程（协议 v2）：正常 / 作弊 / 误报 三种 case 的端到端时间线。

v2 变化：
  - 每个 case 使用独立模型，避免罚没影响后续 case；
  - “作弊”case 必须先有 shiftDetected=true 的审计报告，owner 才能在争议截止期后判有责；
  - “误报”case 有 shiftDetected=false 报告，判无责时挑战者质押归发布者。

产出：results/e5_dispute.json（含每步时间戳与交易哈希）
"""
import time
import json

from common import (connect, load_contract, send_tx, keccak_hex,
                    submit_evidence_signed, submit_audit_signed, save_json)

STAKE = 10**16


def run():
    w3 = connect()
    c = load_contract(w3)
    acct = w3.eth.accounts[0]
    run_id = int(time.time() * 1000)
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    period = int(c.functions.challengePeriod().call())

    def new_model(tag):
        mid = keccak_hex(f"e5-{tag}-{run_id}")
        send_tx(w3, c.functions.registerModel(mid, root, manifest, 1),
                acct, value=STAKE)
        return mid

    timeline = {}

    def rec(case, step, t0, extra=None):
        timeline.setdefault(case, []).append({
            "step": step,
            "t_ms": round((time.perf_counter() - t0) * 1000, 2),
            "extra": extra or {},
        })

    def adv(seconds):
        w3.provider.make_request("evm_increaseTime", [seconds])
        w3.provider.make_request("evm_mine", [])

    # ---------- Case A：正常流程 ----------
    t0 = time.perf_counter()
    mid = new_model("normal")
    rid = keccak_hex(f"e5-normal-{run_id}")
    r = send_tx(w3, c.functions.submitRequest(
        rid, mid, keccak_hex("in"), keccak_hex("out")), acct)
    rec("normal", "submitRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = submit_evidence_signed(w3, c, acct, rid, keccak_hex("ev"), 2,
                               (root, 3, 2, 3600, acct))
    rec("normal", "submitEvidence", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.verifyRequest(rid), acct)
    rec("normal", "verifyRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = submit_audit_signed(w3, c, acct, rid, keccak_hex("audit-normal"), 25, 100, False)
    rec("normal", "submitAuditReport(false)", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    rec("normal", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    # ---------- Case B：作弊被发现 ----------
    t0 = time.perf_counter()
    mid = new_model("cheat")
    rid = keccak_hex(f"e5-cheat-{run_id}")
    r = send_tx(w3, c.functions.submitRequest(
        rid, mid, keccak_hex("in-b"), keccak_hex("out-b")), acct)
    rec("cheat", "submitRequest", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    # 行为审计检出偏移，报告锚定；请求不会因此变为 Verified
    r = submit_audit_signed(w3, c, acct, rid, keccak_hex("audit-cheat-true"), 25, 100, True)
    rec("cheat", "submitAuditReport(true)", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    r = send_tx(w3, c.functions.openDispute(rid), acct, value=STAKE)
    rec("cheat", "openDispute", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    adv(period + 5)
    r = send_tx(w3, c.functions.resolveDispute(rid, True), acct)
    rec("cheat", "resolveDispute(providerFault=true)", t0,
        {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    rec("cheat", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    # ---------- Case C：误报（挑战失败） ----------
    t0 = time.perf_counter()
    mid = new_model("false")
    rid = keccak_hex(f"e5-false-{run_id}")
    send_tx(w3, c.functions.submitRequest(
        rid, mid, keccak_hex("in-c"), keccak_hex("out-c")), acct)
    rec("false_alarm", "submitRequest", t0)
    submit_evidence_signed(w3, c, acct, rid, keccak_hex("ev-c"), 2,
                           (root, 3, 2, 3600, acct))
    rec("false_alarm", "submitEvidence", t0)
    send_tx(w3, c.functions.verifyRequest(rid), acct)
    rec("false_alarm", "verifyRequest", t0)
    submit_audit_signed(w3, c, acct, rid, keccak_hex("audit-false"), 25, 100, False)
    rec("false_alarm", "submitAuditReport(false)", t0)
    r = send_tx(w3, c.functions.openDispute(rid), acct, value=STAKE)
    rec("false_alarm", "openDispute", t0, {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    adv(period + 5)
    r = send_tx(w3, c.functions.resolveDispute(rid, False), acct)
    rec("false_alarm", "resolveDispute(providerFault=false)", t0,
        {"tx": r.transactionHash.hex(), "gas": r.gasUsed})
    rec("false_alarm", "final_status", t0,
        {"status": c.functions.getRequest(rid).call()[6]})

    save_json("e5_dispute.json", timeline)
    print(json.dumps(timeline, ensure_ascii=False, indent=2)[:800])
    return timeline


if __name__ == "__main__":
    run()
