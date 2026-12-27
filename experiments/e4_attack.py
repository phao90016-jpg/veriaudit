# -*- coding: utf-8 -*-
"""E4 攻击场景：系统能否拦住

测什么：六类攻击下，合约/核验流程是否按预期拒绝
产出：results/e4_attack.csv
"""
from web3.exceptions import Web3Exception
from uuid import uuid4
from common import (connect, load_contract, send_tx, keccak_hex, save_csv)


def run():
    run_id = uuid4().hex
    w3 = connect()
    c = load_contract(w3)
    acct = w3.eth.accounts[0]

    model_id = keccak_hex(f"{run_id}-qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    if c.functions.getModel(model_id).call()[5] is False:
        send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1),
                acct, value=w3.to_wei(0.01, "ether"))

    results = []

    # ---- 攻击 1：重复提交同一请求 ----
    rid = keccak_hex(f"{run_id}-e4-dup")
    send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in"), keccak_hex("out")), acct)
    ok = True
    try:
        send_tx(w3, c.functions.submitRequest(
            rid, model_id, keccak_hex("in"), keccak_hex("out")), acct)
        ok = False
    except (ValueError, Web3Exception) as exc:
        if "dup request" not in str(exc):
            raise
        ok = True
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击1 重复请求被拒")
    results.append(["replay_request", ok])

    # ---- 攻击 2：声明域 modelRoot 不匹配 ----
    rid2 = keccak_hex(f"{run_id}-e4-scope")
    send_tx(w3, c.functions.submitRequest(
        rid2, model_id, keccak_hex("in2"), keccak_hex("out2")), acct)
    bad_scope = (keccak_hex("wrong-root"), 1, 1, 3600, acct)
    send_tx(w3, c.functions.submitEvidence(
        rid2, keccak_hex("ev"), 3, bad_scope), acct)
    ok = True
    try:
        send_tx(w3, c.functions.verifyRequest(rid2), acct)
        ok = False
    except (ValueError, Web3Exception) as exc:
        if "scope.modelRoot mismatch" not in str(exc):
            raise
        ok = True
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击2 声明域不匹配被拒")
    results.append(["scope_mismatch", ok])

    # ---- 攻击 3：旧版本 / 已撤销模型 ----
    model_id2 = keccak_hex(f"{run_id}-qwen3-0.6b-old")
    if c.functions.getModel(model_id2).call()[5] is False:
        send_tx(w3, c.functions.registerModel(model_id2, root, manifest, 1),
                acct, value=w3.to_wei(0.01, "ether"))
        send_tx(w3, c.functions.revokeModel(model_id2), acct)
    ok = True
    try:
        send_tx(w3, c.functions.submitRequest(
            keccak_hex(f"{run_id}-e4-old"), model_id2, keccak_hex("in"), keccak_hex("out")), acct)
        ok = False
    except (ValueError, Web3Exception) as exc:
        if "model inactive" not in str(exc):
            raise
        ok = True
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击3 已撤销模型被拒")
    results.append(["revoked_model", ok])

    # ---- 攻击 4：证据重复提交 ----
    rid3 = keccak_hex(f"{run_id}-e4-evdup")
    send_tx(w3, c.functions.submitRequest(
        rid3, model_id, keccak_hex("in3"), keccak_hex("out3")), acct)
    good_scope = (root, 1, 1, 3600, acct)
    send_tx(w3, c.functions.submitEvidence(
        rid3, keccak_hex("ev3"), 3, good_scope), acct)
    ok = True
    try:
        send_tx(w3, c.functions.submitEvidence(
            rid3, keccak_hex("ev3b"), 3, good_scope), acct)
        ok = False
    except (ValueError, Web3Exception) as exc:
        if "evidence exists" not in str(exc):
            raise
        ok = True
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击4 重复证据被拒")
    results.append(["duplicate_evidence", ok])

    # ---- 攻击 5：超时未提交证据 ----
    rid4 = keccak_hex(f"{run_id}-e4-timeout")
    send_tx(w3, c.functions.submitRequest(
        rid4, model_id, keccak_hex("in4"), keccak_hex("out4")), acct)
    # 只推进这条请求的等待时间。此实验应运行在独立节点上。
    for method, params in [("evm_increaseTime", [7200]), ("evm_mine", [])]:
        response = w3.provider.make_request(method, params)
        if "error" in response:
            raise RuntimeError(response["error"])
    send_tx(w3, c.functions.expireRequest(rid4), acct)
    ok = c.functions.getRequest(rid4).call()[6] == 5
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击5 超时未提交证据被标记过期")
    results.append(["timeout", ok])

    # ---- 攻击 6：未质押就登记模型 ----
    ok = True
    try:
        send_tx(w3, c.functions.registerModel(
            keccak_hex(f"{run_id}-e4-nostake"), root, manifest, 1), acct)
        ok = False
    except (ValueError, Web3Exception) as exc:
        if "stake too low" not in str(exc):
            raise
        ok = True
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击6 无质押登记被拒")
    results.append(["no_stake", ok])

    save_csv("e4_attack.csv", results, header=["attack", "blocked"])
    if not all(ok for _, ok in results):
        raise AssertionError(results)
    return results


if __name__ == "__main__":
    run()
