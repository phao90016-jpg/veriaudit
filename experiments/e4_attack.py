# -*- coding: utf-8 -*-
"""E4 攻击场景（协议 v2）：六类攻击是否被拦截。

v2 语义：证据须由白名单 verifier 对绑定字段签名；错误声明域在提交证据时即被拒；
超时后证据被拒且请求可标记过期。完整对抗矩阵见 test/Adversarial.test.js 与
sim/run_acceptance.py。

产出：results/e4_attack.csv
"""
from uuid import uuid4
from web3.exceptions import Web3Exception
from common import (connect, load_contract, send_tx, keccak_hex,
                    submit_evidence_signed, private_key_for, save_csv)


def _reverts(fn, needle):
    try:
        fn()
    except (ValueError, Web3Exception, RuntimeError) as exc:
        if needle not in str(exc):
            raise
        return True
    return False


def run():
    run_id = uuid4().hex
    w3 = connect()
    c = load_contract(w3)
    owner, publisher, provider, verifier, challenger = w3.eth.accounts[:5]
    verifier_key = private_key_for(verifier)
    stake = w3.to_wei(0.01, "ether")

    model_id = keccak_hex(f"{run_id}-qwen3-0.6b-v1")
    root = keccak_hex("weights-root-qwen3-0.6b")
    manifest = keccak_hex("manifest-v1")
    send_tx(w3, c.functions.registerModel(model_id, root, manifest, 1),
            publisher, value=stake)
    send_tx(w3, c.functions.setProvider(model_id, provider, True), publisher)

    results = []

    def evidence(rid, digest, scope):
        return submit_evidence_signed(w3, c, verifier, rid, digest, 2, scope,
                                      private_key=verifier_key)

    # ---- 攻击 1：重复提交同一请求 ----
    rid = keccak_hex(f"{run_id}-e4-dup")
    send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in"), keccak_hex("out")), provider)
    ok = _reverts(lambda: send_tx(w3, c.functions.submitRequest(
        rid, model_id, keccak_hex("in"), keccak_hex("out")), provider), "dup request")
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击1 重复请求被拒")
    results.append(["replay_request", ok])

    # ---- 攻击 2：声明域 modelRoot 不匹配（v2 在提交时即拒绝） ----
    rid2 = keccak_hex(f"{run_id}-e4-scope")
    send_tx(w3, c.functions.submitRequest(
        rid2, model_id, keccak_hex("in2"), keccak_hex("out2")), provider)
    bad_scope = (keccak_hex("wrong-root"), 1, 2, 3600, verifier)
    ok = _reverts(lambda: evidence(rid2, keccak_hex("ev"), bad_scope),
                  "scope.modelRoot mismatch")
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击2 声明域不匹配被拒")
    results.append(["scope_mismatch", ok])

    # ---- 攻击 3：已撤销模型 ----
    model_id2 = keccak_hex(f"{run_id}-qwen3-0.6b-old")
    send_tx(w3, c.functions.registerModel(model_id2, root, manifest, 1),
            publisher, value=stake)
    send_tx(w3, c.functions.revokeModel(model_id2), publisher)
    ok = _reverts(lambda: send_tx(w3, c.functions.submitRequest(
        keccak_hex(f"{run_id}-e4-old"), model_id2,
        keccak_hex("in"), keccak_hex("out")), provider), "model inactive")
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击3 已撤销模型被拒")
    results.append(["revoked_model", ok])

    # ---- 攻击 4：证据重复提交 ----
    rid3 = keccak_hex(f"{run_id}-e4-evdup")
    send_tx(w3, c.functions.submitRequest(
        rid3, model_id, keccak_hex("in3"), keccak_hex("out3")), provider)
    good_scope = (root, 1, 2, 3600, verifier)
    evidence(rid3, keccak_hex("ev3"), good_scope)
    ok = _reverts(lambda: evidence(rid3, keccak_hex("ev3b"), good_scope),
                  "evidence exists")
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击4 重复证据被拒")
    results.append(["duplicate_evidence", ok])

    # ---- 攻击 5：超时未提交证据 ----
    rid4 = keccak_hex(f"{run_id}-e4-timeout")
    send_tx(w3, c.functions.submitRequest(
        rid4, model_id, keccak_hex("in4"), keccak_hex("out4")), provider)
    for method, params in [("evm_increaseTime", [7200]), ("evm_mine", [])]:
        response = w3.provider.make_request(method, params)
        if "error" in response:
            raise RuntimeError(response["error"])
    late_ok = _reverts(lambda: evidence(rid4, keccak_hex("ev4"), good_scope),
                       "evidence deadline passed")
    send_tx(w3, c.functions.expireRequest(rid4), provider)
    ok = late_ok and c.functions.getRequest(rid4).call()[6] == 5
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击5 超时证据被拒且请求被标记过期")
    results.append(["timeout", ok])

    # ---- 攻击 6：未质押就登记模型 ----
    ok = _reverts(lambda: send_tx(w3, c.functions.registerModel(
        keccak_hex(f"{run_id}-e4-nostake"), root, manifest, 1),
        publisher), "stake too low")
    print(f"[{'PASS' if ok else 'FAIL'}] 攻击6 无质押登记被拒")
    results.append(["no_stake", ok])

    save_csv("e4_attack.csv", results, header=["attack", "blocked"])
    if not all(blocked for _, blocked in results):
        raise AssertionError(results)
    return results


if __name__ == "__main__":
    run()
