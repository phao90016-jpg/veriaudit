# -*- coding: utf-8 -*-
"""E2 端到端延迟：同步上链 vs 异步批量

测什么：
  同步：请求 → 证据 → 核验，每步一次交易，逐请求完成
  异步：请求先上链，证据由后台队列批量提交，按批结算
产出：results/e2_latency.csv
"""
import time
import statistics

from uuid import uuid4
from common import (connect, load_contract, send_tx, keccak_hex,
                    merkle_root, save_csv, submit_evidence_signed,
                    private_key_for)

N_REQUESTS = 50
BATCH_SIZE = 10


def run():
    run_id = uuid4().hex
    w3 = connect()
    c = load_contract(w3)
    owner, publisher, provider, verifier, challenger = w3.eth.accounts[:5]
    verifier_key = private_key_for(verifier)

    model_id = keccak_hex(f"{run_id}-qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    if c.functions.getModel(model_id).call()[5] is False:
        send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1),
                publisher, value=w3.to_wei(0.01, "ether"))
        send_tx(w3, c.functions.setProvider(model_id, provider, True), publisher)

    # ---------- 同步路径 ----------
    sync_lat = []
    for i in range(N_REQUESTS):
        t0 = time.perf_counter()
        rid = keccak_hex(f"{run_id}-sync-{i}")
        send_tx(w3, c.functions.submitRequest(
            rid, model_id, keccak_hex(f"in-{i}"), keccak_hex(f"out-{i}")), provider)
        scope = (root, 1, 2, 3600, verifier)
        submit_evidence_signed(w3, c, verifier, rid, keccak_hex(f"ev-{i}"),
                               2, scope, private_key=verifier_key)
        send_tx(w3, c.functions.verifyRequest(rid), provider)
        sync_lat.append((time.perf_counter() - t0) * 1000)  # ms

    # ---------- 异步路径 ----------
    async_lat = []
    for start in range(0, N_REQUESTS, BATCH_SIZE):
        leaves = []
        starts = []
        for i in range(start, min(start + BATCH_SIZE, N_REQUESTS)):
            starts.append(time.perf_counter())
            rid = keccak_hex(f"{run_id}-async-{i}")
            send_tx(w3, c.functions.submitRequest(
                rid, model_id, keccak_hex(f"ain-{i}"), keccak_hex(f"aout-{i}")), provider)
            leaves.append(keccak_hex(f"ev-{rid.hex()}"))
        send_tx(w3, c.functions.submitBatch(merkle_root(leaves), len(leaves)), provider)
        finished = time.perf_counter()
        async_lat.extend((finished - t) * 1000 for t in starts)

    def stat(xs):
        return [round(min(xs), 2), round(statistics.median(xs), 2),
                round(max(xs), 2), round(statistics.mean(xs), 2)]

    rows = [
        ["sync", len(sync_lat)] + stat(sync_lat),
        ["async", len(async_lat)] + stat(async_lat),
    ]
    save_csv("e2_latency.csv", rows,
             header=["mode", "n", "min_ms", "p50_ms", "max_ms", "mean_ms"])
    return rows


if __name__ == "__main__":
    run()
