# -*- coding: utf-8 -*-
"""E1 Gas 成本：单请求上链 vs 批量 Merkle 根

测什么：N 个请求分别上链，与聚成一个 Merkle 根只上链一次，
        总 gas 和单请求 gas 差多少。
产出：results/e1_gas.csv
"""
from uuid import uuid4
from common import (connect, load_contract, send_tx, keccak_hex,
                    merkle_root, save_csv)

N_LIST = [1, 10, 100, 1000]


def run():
    run_id = uuid4().hex
    w3 = connect()
    c = load_contract(w3)
    acct = w3.eth.accounts[0]

    # 注册一个模型（质押 0.01 ether，Hardhat 默认账户足够）
    model_id = keccak_hex(f"{run_id}-qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    if c.functions.getModel(model_id).call()[5] is False:  # active == False
        r = send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1),
                    acct, value=w3.to_wei(0.01, "ether"))
        print("注册模型 gas:", r.gasUsed)

    rows = []
    for n in N_LIST:
        # ---- 单请求逐个上链 ----
        single_gas = 0
        leaves = []
        for i in range(n):
            rid = keccak_hex(f"{run_id}-req-{n}-{i}")
            r = send_tx(w3, c.functions.submitRequest(
                rid, model_id, keccak_hex(f"in-{i}"), keccak_hex(f"out-{i}")), acct)
            single_gas += r.gasUsed
            leaves.append(rid)

        # ---- 批量：只提交一个 Merkle 根 ----
        broot = merkle_root(leaves)
        r = send_tx(w3, c.functions.submitBatch(broot, n), acct)
        batch_gas = r.gasUsed

        rows.append([
            n,
            single_gas,
            batch_gas,
            round(single_gas / n, 1),
            round(batch_gas / n, 1),
            round(single_gas / batch_gas, 2) if batch_gas else "",
        ])
        print(f"N={n:5d}  单请求总gas={single_gas:>10d}  批量gas={batch_gas:>8d}")

    save_csv("e1_gas.csv", rows,
             header=["N", "single_total_gas", "batch_gas",
                     "single_per_req", "batch_per_req", "saving_ratio"])
    return rows


if __name__ == "__main__":
    run()
