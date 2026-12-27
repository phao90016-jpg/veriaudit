# -*- coding: utf-8 -*-
"""E2 本地链各阶段交易延迟分解（v2）。

原 v1 把「同步三步全流程」与「异步仅请求+批量根」对比并宣称延迟 1/19，
两者执行的操作不同，不能作为端到端结论。v2 改为测量同一套完整流程中
每个链上阶段的真实耗时，用于定位瓶颈；不再宣称异步加速比。

产出：results/e2_latency.csv（stage,n,min_ms,p50_ms,max_ms,mean_ms）
"""
import statistics
import time

from common import (connect, load_contract, send_tx, keccak_hex,
                    submit_evidence_signed, submit_audit_signed, save_csv)

N = 20
STAKE = 10**16


def run():
    w3 = connect()
    c = load_contract(w3)
    acct = w3.eth.accounts[0]

    model_id = keccak_hex("qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    if not c.functions.getModel(model_id).call()[5]:
        send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1),
                acct, value=STAKE)

    stages = {k: [] for k in (
        "submit_request", "submit_evidence", "verify_request",
        "submit_audit_report", "open_dispute", "resolve_dispute")}

    def timed(stage, fn):
        t0 = time.perf_counter()
        rec = fn()
        stages[stage].append((time.perf_counter() - t0) * 1000)
        return rec

    rids = []
    for i in range(N):
        rid = keccak_hex(f"e2-{int(time.time() * 1000)}-{i}")
        rids.append(rid)
        timed("submit_request", lambda: send_tx(
            w3, c.functions.submitRequest(
                rid, model_id, keccak_hex(f"in-{i}"), keccak_hex(f"out-{i}")), acct))
        scope = (root, 3, 2, 3600, acct)
        timed("submit_evidence", lambda: submit_evidence_signed(
            w3, c, acct, rid, keccak_hex(f"ev-{i}"), 2, scope))
        timed("verify_request", lambda: send_tx(
            w3, c.functions.verifyRequest(rid), acct))
        # 行为审计报告（false）绑定到请求，用于完整流程延迟
        timed("submit_audit_report", lambda: submit_audit_signed(
            w3, c, acct, rid, keccak_hex(f"audit-{i}"), 25, 100, False))
        timed("open_dispute", lambda: send_tx(
            w3, c.functions.openDispute(rid), acct, value=STAKE))

    # 争议截止期后统一裁决（false：挑战失败，本账户即挑战者与发布者，资金不变量另行测试）
    w3.provider.make_request("evm_increaseTime", [3605])
    w3.provider.make_request("evm_mine", [])
    for rid in rids:
        timed("resolve_dispute", lambda: send_tx(
            w3, c.functions.resolveDispute(rid, False), acct))

    def stat(xs):
        return [round(min(xs), 2), round(statistics.median(xs), 2),
                round(max(xs), 2), round(statistics.mean(xs), 2)]

    rows = []
    for stage, xs in stages.items():
        rows.append([stage, len(xs)] + stat(xs))
        print(f"{stage:20s} n={len(xs):2d} p50={stat(xs)[1]:8.2f} ms  mean={stat(xs)[3]:8.2f} ms")

    save_csv("e2_latency.csv", rows,
             header=["stage", "n", "min_ms", "p50_ms", "max_ms", "mean_ms"])
    return rows


if __name__ == "__main__":
    run()
