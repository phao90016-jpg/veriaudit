# -*- coding: utf-8 -*-
"""E4 攻击场景（协议 v2）：六类攻击是否被拦截。

与 v1 不同：证据现在必须由白名单 verifier 对绑定字段签名，超时/撤销/重复等
均按 v2 合约语义验证；本脚本仅覆盖基础六类，完整对抗矩阵见
`test/Adversarial.test.js` 与 `sim/run_acceptance.py`。

产出：results/e4_attack.csv
"""
import time

from common import (connect, load_contract, send_tx, keccak_hex,
                    submit_evidence_signed, save_csv)

STAKE = 10**16


def _reverts(fn):
    try:
        fn()
        return False
    except Exception:
        return True


def run():
    w3 = connect()
    c = load_contract(w3)
    acct = w3.eth.accounts[0]
    run_id = int(time.time() * 1000)

    model_id = keccak_hex("qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    if not c.functions.getModel(model_id).call()[5]:
        send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1),
                acct, value=STAKE)

    results = []

    # ---- 攻击 1：重复提交同一请求 ----
    rid = keccak_hex(f"e4-dup-{run_id}")
    send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in"), keccak_hex("out")), acct)
    ok = _reverts(lambda: send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in"), keccak_hex("out")), acct))
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击1 重复请求被拒")
    results.append(["replay_request", ok])

    # ---- 攻击 2：声明域 modelRoot 不匹配 ----
    rid2 = keccak_hex(f"e4-scope-{run_id}")
    send_tx(w3, c.functions.submitRequest(
        rid2, model_id, keccak_hex("in2"), keccak_hex("out2")), acct)
    bad_scope = (keccak_hex("wrong-root"), 3, 2, 3600, acct)
    ok = _reverts(lambda: submit_evidence_signed(
        w3, c, acct, rid2, keccak_hex("ev"), 2, bad_scope))
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击2 声明域不匹配被拒")
    results.append(["scope_mismatch", ok])

    # ---- 攻击 3：已撤销模型 ----
    model_id2 = keccak_hex(f"qwen3-0.6b-old-{run_id}")
    send_tx(w3, c.functions.registerModel(
        model_id2, root, manifest, 1), acct, value=STAKE)
    send_tx(w3, c.functions.revokeModel(model_id2), acct)
    ok = _reverts(lambda: send_tx(w3, c.functions.submitRequest(
        keccak_hex(f"e4-old-{run_id}"), model_id2,
        keccak_hex("in"), keccak_hex("out")), acct))
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击3 已撤销模型被拒")
    results.append(["revoked_model", ok])

    # ---- 攻击 4：证据重复提交 ----
    rid3 = keccak_hex(f"e4-evdup-{run_id}")
    send_tx(w3, c.functions.submitRequest(
        rid3, model_id, keccak_hex("in3"), keccak_hex("out3")), acct)
    good_scope = (root, 3, 2, 3600, acct)
    submit_evidence_signed(w3, c, acct, rid3, keccak_hex("ev3"), 2, good_scope)
    ok = _reverts(lambda: submit_evidence_signed(
        w3, c, acct, rid3, keccak_hex("ev3b"), 2, good_scope))
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击4 重复证据被拒")
    results.append(["duplicate_evidence", ok])

    # ---- 攻击 5：超时未提交证据 ----
    rid4 = keccak_hex(f"e4-timeout-{run_id}")
    send_tx(w3, c.functions.submitRequest(
        rid4, model_id, keccak_hex("in4"), keccak_hex("out4")), acct)
    w3.provider.make_request("evm_increaseTime", [3605])
    w3.provider.make_request("evm_mine", [])
    late_rejected = _reverts(lambda: submit_evidence_signed(
        w3, c, acct, rid4, keccak_hex("ev4"), 2, good_scope))
    expired_ok = True
    try:
        send_tx(w3, c.functions.expireRequest(rid4), acct)
    except Exception:
        expired_ok = False
    ok = late_rejected and expired_ok and c.functions.getRequest(rid4).call()[6] == 5
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击5 超时证据被拒且请求被标记过期")
    results.append(["timeout", ok])

    # ---- 攻击 6：未质押就登记模型 ----
    ok = _reverts(lambda: send_tx(w3, c.functions.registerModel(
        keccak_hex(f"e4-nostake-{run_id}"), root, manifest, 1), acct))
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击6 无质押登记被拒")
    results.append(["no_stake", ok])

    save_csv("e4_attack.csv", results, header=["attack", "blocked"])
    return results


if __name__ == "__main__":
    run()
