# -*- coding: utf-8 -*-
"""仿真组件纯单元测试（不需要本地链或模型权重）。"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from sim.auditor import AuditConfig, run_behavior_audit  # noqa: E402
from sim.backends import AUDIT_PROMPTS, StubBackend  # noqa: E402
from sim.provider import ProviderService  # noqa: E402
from sim.signing import account, hash_artifact, keccak_hex, recover_hash  # noqa: E402
from sim.tee import TeeSimulator, profile_root  # noqa: E402


A_ROOT = keccak_hex("stub-model-A-root-v1")
B_ROOT = keccak_hex("stub-model-B-root-v1")
MODEL_ID = keccak_hex("unit-model")


def _start(mode: str):
    actual = B_ROOT if mode == "swap" else A_ROOT
    distortion = {"honest": None, "swap": "swap",
                  "template": "template", "quantize": "quantize"}[mode]
    backend = StubBackend("B" if mode == "swap" else "A", distortion)
    provider = account(2)
    svc = ProviderService(
        advertised_model_id=MODEL_ID, claimed_root=A_ROOT,
        actual_model_root=actual, mode=mode, backend=backend,
        provider_address=provider.address, private_key=provider.key.hex(),
        distortion=distortion)
    svc.start()
    return svc


class TestTee(unittest.TestCase):
    def test_quote_roundtrip_and_tamper(self):
        tee = TeeSimulator()
        q = tee.quote(A_ROOT, keccak_hex("r"), keccak_hex("i"),
                      keccak_hex("o"), nonce="0x01", timestamp=123)
        payload = TeeSimulator.verify_quote(q)
        self.assertEqual(payload["measurement"], A_ROOT)
        self.assertEqual(payload["timestamp"], 123)
        q2 = {"payload": dict(q["payload"]), "digest": q["digest"],
              "signature": q["signature"]}
        q2["payload"]["measurement"] = B_ROOT
        with self.assertRaises(ValueError):
            TeeSimulator.verify_quote(q2)

    def test_distortion_changes_measurement(self):
        self.assertNotEqual(profile_root(A_ROOT, "template"), A_ROOT)
        self.assertNotEqual(profile_root(A_ROOT, "quantize"), A_ROOT)
        self.assertEqual(profile_root(A_ROOT, None), A_ROOT)


class TestAuditor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = AuditConfig(prompts=list(AUDIT_PROMPTS), n_per_prompt=5,
                              n_perm=500, alpha=0.01)
        cls.ref = StubBackend("A")
        cls.auditor = account(4)

    def _audit(self, mode: str):
        svc = _start(mode)
        try:
            return run_behavior_audit(
                base_url=svc.base_url, model_id=MODEL_ID, model_root=A_ROOT,
                reference_backend=self.ref,
                auditor_address=self.auditor.address,
                auditor_key=self.auditor.key.hex(),
                request_id=keccak_hex(f"req-{mode}"),
                config=self.cfg, provider_address=account(2).address)
        finally:
            svc.stop()

    def test_honest_no_shift(self):
        res = self._audit("honest")
        self.assertEqual(res["verdict"], "no_shift_detected")
        self.assertEqual(res["metrics"]["negative_control"]["verdict"],
                         "no_shift_detected")

    def test_swap_detected(self):
        res = self._audit("swap")
        self.assertEqual(res["verdict"], "shift_detected")
        self.assertLess(res["metrics"]["p_value"], 0.01)
        self.assertEqual(res["metrics"]["negative_control"]["verdict"],
                         "no_shift_detected")

    def test_template_detected(self):
        res = self._audit("template")
        self.assertEqual(res["verdict"], "shift_detected")
        self.assertLess(res["metrics"]["p_value"], 0.01)

    def test_quantize_may_not_be_detected(self):
        res = self._audit("quantize")
        # Stub 设计为低功效负例：不强制检出，但报告必须自洽且不能伪造检出
        self.assertIn(res["verdict"],
                      ("shift_detected", "no_shift_detected"))
        self.assertEqual(res["verdict"], "no_shift_detected")

    def test_report_signature_and_digest(self):
        res = self._audit("honest")
        self.assertEqual(hash_artifact(res["report"]), res["digest"])
        signer = recover_hash(res["digest"], res["signature"])
        self.assertEqual(signer.lower(), self.auditor.address.lower())
        self.assertEqual(res["report"]["request_id"], keccak_hex("req-honest"))
        self.assertEqual(res["report"]["provider_claim"]["claim_matches_registry"],
                         True)


if __name__ == "__main__":
    unittest.main()
