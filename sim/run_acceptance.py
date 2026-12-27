# -*- coding: utf-8 -*-
"""VeriAudit 服务商掉包端到端验收（L1 Stub / L2 Real）。

用法：
  python sim/run_acceptance.py --mode stub
  python sim/run_acceptance.py --mode real --model-a models/Qwen3-0.6B \
      --model-b models/Qwen2.5-0.5B-Instruct

前置：本地 Hardhat 节点已启动、合约已部署、experiments/abi.json 与
experiments/contract.json 已生成（scripts/run_e2e.js 会自动完成）。
"""
from __future__ import annotations

import argparse
import gc
import hashlib
import json
import sys
import time
import traceback
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from web3 import Web3  # noqa: E402

from sim import chain  # noqa: E402
from sim.auditor import (  # noqa: E402
    AuditConfig,
    post_json,
    run_behavior_audit,
    save_report,
)
from sim.backends import (  # noqa: E402
    AUDIT_PROMPTS,
    HFBackend,
    StubBackend,
)
from sim.provider import ProviderService  # noqa: E402
from sim.signing import (  # noqa: E402
    account,
    hash_artifact,
    keccak_hex,
    recover_hash,
    sign_hash,
)
from sim.tee import TeeSimulator, profile_root  # noqa: E402

MIN_STAKE = 10**16          # 0.01 ETH
MAX_SKEW = 600              # 秒
CHALLENGE_PERIOD = 3600
PROVIDER_FAULT = True
_UNSET = object()
MODEL_FILES = [
    "config.json",
    "generation_config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "vocab.json",
    "merges.txt",
    "model.safetensors",
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_model_root(model_dir: str | Path) -> str:
    """真实模型目录的规范化根：keccak(排序后的 path:sha256 行)。"""
    d = Path(model_dir)
    missing = [f for f in MODEL_FILES if not (d / f).is_file()]
    if missing:
        raise FileNotFoundError(
            f"模型目录 {d} 缺少文件：{missing}；请先下载模型")
    cache_path = d / ".veriaudit_root.json"
    sig = {f: (d / f).stat().st_size for f in MODEL_FILES}
    if cache_path.exists():
        try:
            cached = json.loads(cache_path.read_text())
            if cached.get("sizes") == sig:
                return cached["root"]
        except Exception:
            pass
    lines = [f"{f}:{sha256_file(d / f)}" for f in MODEL_FILES]
    root = keccak_hex("\n".join(sorted(lines)))
    cache_path.write_text(json.dumps({"sizes": sig, "root": root}))
    return root


@dataclass
class RunConfig:
    mode: str = "stub"
    rpc_url: str = "http://127.0.0.1:8545"
    contract_address: str = ""
    abi_path: str = str(ROOT / "experiments" / "abi.json")
    output: str = str(ROOT / "results" / "sim" / "acceptance_stub.json")
    report_dir: str = str(ROOT / "results" / "sim" / "reports")
    artifact_dir: str = str(ROOT / "results" / "sim" / "artifacts")
    run_id: str = ""
    n_per_prompt: int = 5
    n_perm: int = 1000
    alpha: float = 0.01
    model_a: str = "models/Qwen3-0.6B"
    model_b: str = "models/Qwen2.5-0.5B-Instruct"


@dataclass
class Ctx:
    cfg: RunConfig
    w3: Web3
    c: Any
    model_a_root: str
    model_b_root: str
    reference_backend: Any
    audit_cfg: AuditConfig
    owner: Any = field(default_factory=lambda: account(0))
    publisher: Any = field(default_factory=lambda: account(1))
    provider: Any = field(default_factory=lambda: account(2))
    publisher_b: Any = field(default_factory=lambda: account(3))
    verifier: Any = field(default_factory=lambda: account(4))
    challenger: Any = field(default_factory=lambda: account(5))
    attacker: Any = field(default_factory=lambda: account(6))
    unauthorized: Any = field(default_factory=lambda: account(7))
    false_challenger: Any = field(default_factory=lambda: account(8))


class ScenarioRun:
    def __init__(self, sid: str, name: str):
        self.sid = sid
        self.name = name
        self.checks: list[dict[str, Any]] = []
        self.error: str | None = None
        self.traceback: str | None = None
        self.audits: list[dict[str, Any]] = []
        self.txs: list[dict[str, Any]] = []
        self.notes: list[str] = []

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.checks.append({"name": name, "ok": bool(ok), "detail": detail})
        return bool(ok)

    def tx(self, label: str, receipt: dict):
        self.txs.append({
            "label": label,
            "tx": receipt["transactionHash"].hex(),
            "gas": int(receipt["gasUsed"]),
            "block": int(receipt["blockNumber"]),
        })

    def note(self, text: str):
        self.notes.append(text)

    def to_dict(self) -> dict[str, Any]:
        failed = [c for c in self.checks if not c["ok"]]
        return {
            "id": self.sid,
            "name": self.name,
            "passed": self.error is None and bool(self.checks) and not failed,
            "checks": self.checks,
            "audits": self.audits,
            "txs": self.txs,
            "notes": self.notes,
            "error": self.error,
            "traceback": self.traceback,
            "failed_checks": [c["name"] for c in failed],
        }


# ---------------------------------------------------------------------------
# 基础辅助
# ---------------------------------------------------------------------------
def new_id(ctx: Ctx, kind: str, tag: str) -> str:
    return keccak_hex(f"{kind}:{ctx.cfg.run_id}:{tag}")


def setup_model(ctx: Ctx, sr: ScenarioRun, model_id: str, root: str,
                publisher=None, provider=_UNSET, version: int = 1) -> dict:
    publisher = publisher or ctx.publisher
    if provider is _UNSET:
        provider = ctx.provider
    for fn_name in ("setProvider",):
        if not chain.has_function(ctx.c, fn_name):
            raise chain.ProtocolUnsupported(f"合约缺少函数 {fn_name}()")
    tx = chain.send_tx(
        ctx.w3,
        ctx.c.functions.registerModel(
            model_id, root, keccak_hex(f"manifest:{model_id}:{root}"), version),
        publisher, MIN_STAKE)
    sr.tx(f"registerModel:{model_id[:10]}", tx)
    if provider is not None:
        txp = chain.send_tx(
            ctx.w3,
            ctx.c.functions.setProvider(model_id, provider.address, True),
            publisher)
        sr.tx(f"setProvider:{model_id[:10]}", txp)
    m = chain.model_tuple(ctx.c, model_id)
    sr.check("model_registered", bool(m[5]) and m[2].lower() == publisher.address.lower(),
             f"active={m[5]} publisher={m[2]} root={m[0][:10]}...")
    return {"root": m[0], "publisher": m[2], "stake": m[4], "version": m[6]}


def make_provider(ctx: Ctx, mode: str, model_id: str) -> ProviderService:
    actual_root = ctx.model_b_root if mode == "swap" else ctx.model_a_root
    distortion = {"honest": None, "swap": "swap",
                  "template": "template", "quantize": "quantize"}[mode]
    if ctx.cfg.mode == "stub":
        backend = StubBackend("B" if mode == "swap" else "A", distortion)
    else:
        if mode == "honest":
            backend = ctx.reference_backend
        else:
            backend = HFBackend(
                ctx.cfg.model_a, distortion=distortion,
                swap_path=ctx.cfg.model_b if mode == "swap" else None)
    return ProviderService(
        advertised_model_id=model_id,
        claimed_root=ctx.model_a_root,
        actual_model_root=actual_root,
        mode=mode,
        backend=backend,
        provider_address=ctx.provider.address,
        private_key=ctx.provider.key.hex(),
        distortion=distortion,
    )


def client_chat(ctx: Ctx, svc: ProviderService, model_id: str,
                request_id: str, prompt: str, n: int = 1,
                seed: int = 7) -> tuple[dict, dict, dict]:
    resp = post_json(f"{svc.base_url}/v1/chat/completions", {
        "model": model_id,
        "messages": [{"role": "user", "content": prompt}],
        "n": n, "seed": seed, "max_new_tokens": 24,
        "request_id": request_id,
    })
    va = resp["veriaudit"]
    receipt = va["receipt"]
    digest = hash_artifact(receipt)
    signer = recover_hash(digest, va["provider_signature"])
    if signer.lower() != receipt["provider"].lower():
        raise AssertionError("provider receipt signature invalid")
    if receipt["claimed_model"] != model_id:
        raise AssertionError("provider claimed_model mismatch")
    if receipt["claimed_root"].lower() != ctx.model_a_root.lower():
        raise AssertionError("provider claimed_root mismatch")
    return resp, receipt, receipt["tee_quote"]


def verify_tee(ctx: Ctx, receipt: dict, quote: dict,
               expected_root: str | None = None) -> tuple[dict, bool, str]:
    expected = expected_root or ctx.model_a_root
    payload = TeeSimulator.verify_quote(quote)
    checks = {
        "measurement": payload["measurement"].lower() == expected.lower(),
        "request_id": payload["request_id"] == receipt["request_id"],
        "input_hash": payload["input_hash"] == receipt["input_hash"],
        "output_hash": payload["output_hash"] == receipt["output_hash"],
    }
    ok = all(checks.values())
    detail = (f"measurement={payload['measurement'][:12]}... "
              f"expected={expected[:12]}... matches={checks}")
    return payload, ok, detail


def submit_tee_evidence(ctx: Ctx, sr: ScenarioRun, model_id: str,
                        request_id: str, receipt: dict, quote: dict,
                        *, kind: int = 2, env: int = 2, coverage: int = 3,
                        max_skew: int = MAX_SKEW) -> tuple[dict, str, dict]:
    payload, ok, detail = verify_tee(ctx, receipt, quote)
    sr.check("tee_quote_valid_and_matches_registry", ok, detail)
    if not ok:
        raise AssertionError(f"TEE quote mismatch: {detail}")
    scope = (ctx.model_a_root, coverage, env, max_skew, ctx.verifier.address)
    artifact = {
        "schema": "veriaudit.execution_evidence.v1",
        "kind": kind,
        "kind_name": "TEE" if kind == 2 else "ZK",
        "request_id": request_id,
        "model_id": model_id,
        "model_root": ctx.model_a_root,
        "input_hash": receipt["input_hash"],
        "output_hash": receipt["output_hash"],
        "provider": ctx.provider.address,
        "coverage": coverage,
        "env": env,
        "max_skew": max_skew,
        "verifier": ctx.verifier.address,
        "tee_quote_digest": quote["digest"],
        "tee_measurement": payload["measurement"],
        "issued_at": int(time.time()),
    }
    digest = hash_artifact(artifact)
    art_path = Path(ctx.cfg.artifact_dir) / f"{request_id[2:14]}_evidence.json"
    art_path.parent.mkdir(parents=True, exist_ok=True)
    art_path.write_text(json.dumps({"artifact": artifact, "digest": digest},
                                   ensure_ascii=False, indent=2), encoding="utf-8")
    binding = chain.evidence_binding_hash(ctx.c, request_id, digest, kind, scope)
    sig = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), binding)).hex()
    tx = chain.send_tx(
        ctx.w3,
        ctx.c.functions.submitEvidence(request_id, digest, kind, scope, sig),
        ctx.verifier)
    sr.tx(f"submitEvidence:{request_id[:10]}", tx)
    ev = chain.normalize(ctx.c.functions.getEvidence(request_id).call())
    sr.check("evidence_stored", bool(ev[5]) and ev[0].lower() == digest.lower(),
             f"digest={digest[:14]}...")
    return artifact, digest, tx


def attempt_evidence(ctx: Ctx, sr: ScenarioRun, request_id: str, digest: str,
                     kind: int, scope: tuple, signer_acct, *, send_from=None,
                     expect_contains: str | None = None, label: str = ""):
    binding = chain.evidence_binding_hash(ctx.c, request_id, digest, kind, scope)
    sig = "0x" + bytes(sign_hash(signer_acct.key.hex(), binding)).hex()
    sender = send_from or ctx.verifier
    ok, msg = chain.expect_revert(
        ctx.w3,
        ctx.c.functions.submitEvidence(request_id, digest, kind, scope, sig),
        sender, contains=expect_contains)
    sr.check(label or "forged_evidence_rejected", ok, msg)
    return ok, msg


def run_audit(ctx: Ctx, sr: ScenarioRun, svc: ProviderService, model_id: str,
              request_id: str, tag: str) -> dict:
    result = run_behavior_audit(
        base_url=svc.base_url, model_id=model_id,
        model_root=ctx.model_a_root,
        reference_backend=ctx.reference_backend,
        auditor_address=ctx.verifier.address,
        auditor_key=ctx.verifier.key.hex(),
        request_id=request_id,
        config=ctx.audit_cfg,
        provider_address=ctx.provider.address,
    )
    path = save_report(result, ctx.cfg.report_dir)
    digest_ok = hash_artifact(result["report"]).lower() == result["digest"].lower()
    sr.check(f"audit_report_digest_consistent:{tag}", digest_ok,
             f"digest={result['digest'][:14]}...")
    signer = recover_hash(result["digest"], result["signature"])
    sr.check(f"audit_report_signature:{tag}",
             signer.lower() == ctx.verifier.address.lower(),
             f"signer={signer}")
    m = result["metrics"]
    sr.audits.append({
        "tag": tag,
        "report_path": str(path.relative_to(ROOT)) if str(path).startswith(str(ROOT)) else str(path),
        "verdict": result["verdict"],
        "mmd2": m["mmd2"],
        "p_value": m["p_value"],
        "negative_control_p": m["negative_control"]["p_value"],
        "negative_control_verdict": m["negative_control"]["verdict"],
        "digest": result["digest"],
        "config": result["report"]["config"],
    })
    return result


def submit_audit_report(ctx: Ctx, sr: ScenarioRun, request_id: str,
                        audit_result: dict, tag: str) -> dict:
    report = audit_result["report"]
    digest = audit_result["digest"]
    n_samples = int(report["config"]["n_samples_per_condition"])
    alpha_bps = int(round(float(report["config"]["alpha"]) * 10000))
    shift = audit_result["verdict"] == "shift_detected"
    binding = chain.audit_binding_hash(ctx.c, request_id, digest, n_samples,
                                       alpha_bps, shift)
    sig = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), binding)).hex()
    tx = chain.send_tx(
        ctx.w3,
        ctx.c.functions.submitAuditReport(
            request_id, digest, n_samples, alpha_bps, shift, sig),
        ctx.verifier)
    sr.tx(f"submitAuditReport:{tag}", tx)
    ar = chain.normalize(ctx.c.functions.getAuditReport(request_id).call())
    sr.check(f"audit_report_anchored:{tag}",
             bool(ar[8]) and ar[0].lower() == digest.lower() and
             ar[3].lower() == ctx.verifier.address.lower() and bool(ar[7]) == shift,
             f"stored={ar[0][:14]}... shift={ar[7]}")
    return ar


def resolve_dispute_flow(ctx: Ctx, sr: ScenarioRun, model_id: str,
                         request_id: str, provider_fault: bool,
                         challenger=None, tag: str = "") -> dict:
    challenger = challenger or ctx.challenger
    m_before = chain.model_tuple(ctx.c, model_id)
    stake_before = int(m_before[4])
    pub_before = chain.balance(ctx.w3, m_before[2])
    ch_before = chain.balance(ctx.w3, challenger.address)
    open_tx = chain.send_tx(ctx.w3, ctx.c.functions.openDispute(request_id),
                            challenger, MIN_STAKE)
    sr.tx(f"openDispute:{tag}", open_tx)
    r = chain.request_tuple(ctx.c, request_id)
    d = chain.normalize(ctx.c.functions.getDispute(request_id).call())
    sr.check(f"dispute_opened:{tag}",
             int(r[6]) == 3 and d[0].lower() == challenger.address.lower() and
             int(d[1]) == MIN_STAKE,
             f"status={r[6]} challenger={d[0]}")
    # 仲裁窗口内裁决（v2.1：请求挑战期内发起、仲裁期内裁决；逾期只能退款）
    resolve_tx = chain.send_tx(
        ctx.w3, ctx.c.functions.resolveDispute(request_id, provider_fault),
        ctx.owner)
    sr.tx(f"resolveDispute:{tag}", resolve_tx)
    r2 = chain.request_tuple(ctx.c, request_id)
    d2 = chain.normalize(ctx.c.functions.getDispute(request_id).call())
    m_after = chain.model_tuple(ctx.c, model_id)
    sr.check(f"resolved_status:{tag}", int(r2[6]) == 4 and bool(d2[4]),
             f"status={r2[6]} resolved={d2[4]} fault={d2[5]}")
    if provider_fault:
        slash = stake_before // 2
        sr.check(f"provider_fault_flag:{tag}", bool(d2[5]) is True)
        sr.check(f"publisher_stake_slashed:{tag}",
                 int(m_after[4]) == stake_before - slash,
                 f"stake {stake_before} -> {m_after[4]}, expected -{slash}")
        expected_ch = (ch_before - MIN_STAKE - chain.gas_cost(open_tx)
                       + slash + MIN_STAKE)
        sr.check(f"challenger_rewarded:{tag}",
                 chain.balance(ctx.w3, challenger.address) == expected_ch,
                 f"challenger balance delta={chain.balance(ctx.w3, challenger.address) - ch_before}")
    else:
        sr.check(f"provider_fault_false:{tag}", bool(d2[5]) is False)
        sr.check(f"publisher_stake_unchanged:{tag}",
                 int(m_after[4]) == stake_before,
                 f"stake {stake_before} -> {m_after[4]}")
        sr.check(f"challenger_stake_lost:{tag}",
                 chain.balance(ctx.w3, challenger.address) ==
                 ch_before - MIN_STAKE - chain.gas_cost(open_tx),
                 "challenger lost stake + gas")
        sr.check(f"publisher_received_stake:{tag}",
                 chain.balance(ctx.w3, m_after[2]) == pub_before + MIN_STAKE,
                 f"publisher delta={chain.balance(ctx.w3, m_after[2]) - pub_before}")
    return {
        "request_status": int(r2[6]),
        "provider_fault": bool(d2[5]),
        "stake_before": stake_before,
        "stake_after": int(m_after[4]),
    }


# ---------------------------------------------------------------------------
# 场景 S0：诚实基线
# ---------------------------------------------------------------------------
def scenario_honest(ctx: Ctx, sr: ScenarioRun):
    model_id = new_id(ctx, "model", "honest")
    setup_model(ctx, sr, model_id, ctx.model_a_root)
    svc = make_provider(ctx, "honest", model_id)
    try:
        svc.start()
        request_id = new_id(ctx, "request", "honest")
        _, receipt, quote = client_chat(ctx, svc, model_id, request_id,
                                        AUDIT_PROMPTS[0])
        sr.check("provider_receipt_signed", True,
                 f"provider={receipt['provider']}")
        tx_req = chain.send_tx(
            ctx.w3, ctx.c.functions.submitRequest(
                request_id, model_id, receipt["input_hash"], receipt["output_hash"]),
            ctx.provider)
        sr.tx("submitRequest:honest", tx_req)
        _, digest, _ = submit_tee_evidence(
            ctx, sr, model_id, request_id, receipt, quote)
        tx_ver = chain.send_tx(
            ctx.w3, ctx.c.functions.verifyRequest(request_id), ctx.challenger)
        sr.tx("verifyRequest:honest", tx_ver)
        r = chain.request_tuple(ctx.c, request_id)
        sr.check("request_verified", int(r[6]) == 2 and
                 r[7].lower() == digest.lower(),
                 f"status={r[6]} evidenceDigest={r[7][:14]}...")

        audit = run_audit(ctx, sr, svc, model_id, request_id, "honest")
        m = audit["metrics"]
        sr.check("behavior_no_shift_detected",
                 audit["verdict"] == "no_shift_detected",
                 f"p={m['p_value']} alpha={ctx.audit_cfg.alpha}")
        sr.check("negative_control_no_shift",
                 m["negative_control"]["verdict"] == "no_shift_detected",
                 f"p={m['negative_control']['p_value']}")
        submit_audit_report(ctx, sr, request_id, audit, "honest")
        r_after = chain.request_tuple(ctx.c, request_id)
        sr.check("audit_report_does_not_downgrade_status",
                 int(r_after[6]) == 2)
    finally:
        svc.stop()
        if ctx.cfg.mode == "real":
            gc.collect()


# ---------------------------------------------------------------------------
# S1/S2/S3：掉包 / 隐藏提示 / 量化
# ---------------------------------------------------------------------------
def scenario_deception(ctx: Ctx, sr: ScenarioRun, kind: str):
    """kind: swap / template / quantize"""
    tag = {"swap": "swap", "template": "template", "quantize": "quantize"}[kind]
    model_id = new_id(ctx, "model", f"A-{tag}")
    setup_model(ctx, sr, model_id, ctx.model_a_root)
    if kind == "swap":
        model_b = new_id(ctx, "model", f"B-{tag}")
        setup_model(ctx, sr, model_b, ctx.model_b_root,
                    publisher=ctx.publisher_b, provider=None)
    svc = make_provider(ctx, kind, model_id)
    try:
        svc.start()
        request_id = new_id(ctx, "request", tag)
        _, receipt, quote = client_chat(ctx, svc, model_id, request_id,
                                        AUDIT_PROMPTS[0])
        tx_req = chain.send_tx(
            ctx.w3, ctx.c.functions.submitRequest(
                request_id, model_id, receipt["input_hash"], receipt["output_hash"]),
            ctx.provider)
        sr.tx(f"submitRequest:{tag}", tx_req)

        payload, tee_ok, detail = verify_tee(ctx, receipt, quote)
        sr.check("actual_tee_measurement_differs_from_claim",
                 (not tee_ok) and payload["measurement"].lower() != ctx.model_a_root.lower(),
                 detail)
        sr.check("verifier_refuses_tee_evidence",
                 not tee_ok,
                 "measurement mismatch -> 独立验证者不会签署执行证据")

        # 不诚实服务商 / 攻击者尝试伪造证据
        fake_digest = keccak_hex(f"fake-proof:{tag}")
        scope = (ctx.model_a_root, 3, 2, MAX_SKEW, ctx.provider.address)
        attempt_evidence(ctx, sr, request_id, fake_digest, 2, scope,
                         ctx.provider, send_from=ctx.provider,
                         label="non_whitelisted_provider_evidence_rejected")
        scope2 = (ctx.model_a_root, 3, 2, MAX_SKEW, ctx.attacker.address)
        attempt_evidence(ctx, sr, request_id, fake_digest, 2, scope2,
                         ctx.attacker, send_from=ctx.attacker,
                         label="attacker_self_declared_verifier_rejected")
        r0 = chain.request_tuple(ctx.c, request_id)
        sr.check("request_not_verified_by_forgery", int(r0[6]) == 1,
                 f"status={r0[6]}")

        audit = run_audit(ctx, sr, svc, model_id, request_id, tag)
        m = audit["metrics"]
        detected = audit["verdict"] == "shift_detected"
        sr.check("negative_control_no_shift",
                 m["negative_control"]["verdict"] == "no_shift_detected",
                 f"p={m['negative_control']['p_value']}")

        if kind in ("swap", "template"):
            sr.check("behavior_shift_detected", detected,
                     f"p={m['p_value']} mmd2={m['mmd2']} alpha={ctx.audit_cfg.alpha}")
            submit_audit_report(ctx, sr, request_id, audit, tag)
            r1 = chain.request_tuple(ctx.c, request_id)
            sr.check("audit_report_alone_does_not_verify", int(r1[6]) == 1,
                     f"status={r1[6]}")
            resolve_dispute_flow(ctx, sr, model_id, request_id,
                                 PROVIDER_FAULT, tag=tag)
        else:
            # 量化：低功效下允许未检出；若检出则走有责路径，否则验证误报路径。
            sr.note(f"quantize behavior verdict={audit['verdict']} "
                    f"p={m['p_value']}")
            submit_audit_report(ctx, sr, request_id, audit, tag)
            sr.check("request_still_not_verified", int(
                chain.request_tuple(ctx.c, request_id)[6]) == 1)
            if detected:
                resolve_dispute_flow(ctx, sr, model_id, request_id,
                                     PROVIDER_FAULT, tag=tag)
            else:
                # 没有欺诈报告：不得据此罚没；挑战者误报损失质押
                resolve_dispute_flow(ctx, sr, model_id, request_id,
                                     False, tag=tag)
    finally:
        svc.stop()
        if ctx.cfg.mode == "real":
            gc.collect()


# ---------------------------------------------------------------------------
# S4：伪造证据 / 绑定 / 重放 / 超时
# ---------------------------------------------------------------------------
def scenario_forged_evidence(ctx: Ctx, sr: ScenarioRun):
    model_id = new_id(ctx, "model", "forged")
    setup_model(ctx, sr, model_id, ctx.model_a_root)
    svc = make_provider(ctx, "honest", model_id)
    try:
        svc.start()
        rid1 = new_id(ctx, "request", "forged-1")
        rid2 = new_id(ctx, "request", "forged-2")
        rid3 = new_id(ctx, "request", "forged-3")
        recs = {}
        for rid in (rid1, rid2, rid3):
            _, rec, quote = client_chat(ctx, svc, model_id, rid, AUDIT_PROMPTS[0])
            recs[rid] = (rec, quote)
            tx = chain.send_tx(
                ctx.w3, ctx.c.functions.submitRequest(
                    rid, model_id, rec["input_hash"], rec["output_hash"]),
                ctx.provider)
            sr.tx(f"submitRequest:{rid[:10]}", tx)

        rec1, quote1 = recs[rid1]
        valid_scope = (ctx.model_a_root, 3, 2, MAX_SKEW, ctx.verifier.address)
        fake_digest = keccak_hex("forged-evidence")
        # a) 非白名单 signer
        attempt_evidence(ctx, sr, rid1, fake_digest, 2, valid_scope,
                         ctx.provider, send_from=ctx.provider,
                         label="non_whitelisted_rejected")
        # b) 白名单 verifier 的地址，但由攻击者私钥签
        attempt_evidence(ctx, sr, rid1, fake_digest, 2, valid_scope,
                         ctx.attacker, send_from=ctx.verifier,
                         label="bad_signature_rejected")
        # c) 错误 modelRoot
        wrong_root_scope = (keccak_hex("wrong-root"), 3, 2, MAX_SKEW,
                            ctx.verifier.address)
        attempt_evidence(ctx, sr, rid1, fake_digest, 2, wrong_root_scope,
                         ctx.verifier, send_from=ctx.verifier,
                         label="wrong_model_root_rejected")
        # d) kind/env 不匹配：TEE 证据声明 ZK 环境
        bad_env_scope = (ctx.model_a_root, 3, 4, MAX_SKEW,
                         ctx.verifier.address)
        attempt_evidence(ctx, sr, rid1, fake_digest, 2, bad_env_scope,
                         ctx.verifier, send_from=ctx.verifier,
                         label="kind_env_mismatch_rejected")
        # e) 行为证据 kind=3 冒充单请求证明
        behavior_scope = (ctx.model_a_root, 8, 1, MAX_SKEW,
                          ctx.verifier.address)
        attempt_evidence(ctx, sr, rid1, fake_digest, 3, behavior_scope,
                         ctx.verifier, send_from=ctx.verifier,
                         label="behavior_kind_not_per_request_proof")
        # f) maxSkew 超过协议上限
        big_skew_scope = (ctx.model_a_root, 3, 2, 3601,
                          ctx.verifier.address)
        attempt_evidence(ctx, sr, rid1, fake_digest, 2, big_skew_scope,
                         ctx.verifier, send_from=ctx.verifier,
                         label="max_skew_over_limit_rejected")

        # g) 合法证据成功
        _, digest1, _ = submit_tee_evidence(
            ctx, sr, model_id, rid1, rec1, quote1)
        # h) 重复证据（仍在 Submitted 状态，覆盖 “evidence exists” 路径）
        ok_dup, msg_dup = attempt_evidence(
            ctx, sr, rid1, keccak_hex("second-evidence"), 2, valid_scope,
            ctx.verifier, send_from=ctx.verifier,
            label="duplicate_evidence_rejected")
        tx_v = chain.send_tx(
            ctx.w3, ctx.c.functions.verifyRequest(rid1), ctx.challenger)
        sr.tx("verifyRequest:forged-1", tx_v)
        sr.check("valid_evidence_accepted", int(
            chain.request_tuple(ctx.c, rid1)[6]) == 2)
        # i) 跨请求重放：把 rid1 的签名/参数用到 rid2
        binding1 = chain.evidence_binding_hash(
            ctx.c, rid1, digest1, 2, valid_scope)
        sig1 = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), binding1)).hex()
        ok_replay, msg_replay = chain.expect_revert(
            ctx.w3,
            ctx.c.functions.submitEvidence(rid2, digest1, 2, valid_scope, sig1),
            ctx.verifier)
        sr.check("cross_request_replay_rejected", ok_replay, msg_replay)
        # j) 过期/超时：rid3 先超 maxSkew，再超 deadline
        chain.advance_time(ctx.w3, 100)
        stale_scope = (ctx.model_a_root, 3, 2, 10, ctx.verifier.address)
        stale_digest = keccak_hex("stale-evidence")
        attempt_evidence(ctx, sr, rid3, stale_digest, 2, stale_scope,
                         ctx.verifier, send_from=ctx.verifier,
                         label="stale_evidence_over_max_skew_rejected")
        chain.advance_time(ctx.w3, CHALLENGE_PERIOD + 10)
        late_scope = (ctx.model_a_root, 3, 2, MAX_SKEW, ctx.verifier.address)
        late_digest = keccak_hex("late-evidence")
        binding_late = chain.evidence_binding_hash(
            ctx.c, rid3, late_digest, 2, late_scope)
        sig_late = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), binding_late)).hex()
        ok_late, msg_late = chain.expect_revert(
            ctx.w3,
            ctx.c.functions.submitEvidence(rid3, late_digest, 2, late_scope, sig_late),
            ctx.verifier)
        sr.check("late_evidence_after_deadline_rejected", ok_late, msg_late)
        tx_exp = chain.send_tx(
            ctx.w3, ctx.c.functions.expireRequest(rid3), ctx.challenger)
        sr.tx("expireRequest:forged-3", tx_exp)
        sr.check("expired_after_deadline", int(
            chain.request_tuple(ctx.c, rid3)[6]) == 5)
        # rid2 没有有效证据；expire 应允许（无证据）
        # 不强制检查，避免时间推进影响后续场景（每个场景独立模型/请求）。
    finally:
        svc.stop()
        if ctx.cfg.mode == "real":
            gc.collect()


# ---------------------------------------------------------------------------
# S5：模型抢注 / 未授权 provider / 提现权限
# ---------------------------------------------------------------------------
def scenario_hijack_and_auth(ctx: Ctx, sr: ScenarioRun):
    model_id = new_id(ctx, "model", "hijack")
    setup_model(ctx, sr, model_id, ctx.model_a_root)
    m0 = chain.model_tuple(ctx.c, model_id)
    # 抢注已激活模型
    ok, msg = chain.expect_revert(
        ctx.w3,
        ctx.c.functions.registerModel(
            model_id, keccak_hex("attacker-root"),
            keccak_hex("attacker-manifest"), 2),
        ctx.attacker, MIN_STAKE)
    sr.check("attacker_cannot_overwrite_active_model", ok, msg)
    m1 = chain.model_tuple(ctx.c, model_id)
    sr.check("model_root_publisher_stake_unchanged_after_attack",
             m1[0].lower() == m0[0].lower() and
             m1[2].lower() == m0[2].lower() and int(m1[4]) == int(m0[4]),
             f"publisher={m1[2]} root={m1[0][:12]}...")
    # 未授权 provider 提交请求
    rid = new_id(ctx, "request", "hijack-unauth")
    ok, msg = chain.expect_revert(
        ctx.w3,
        ctx.c.functions.submitRequest(
            rid, model_id, keccak_hex("in"), keccak_hex("out")),
        ctx.unauthorized)
    sr.check("unauthorized_provider_request_rejected", ok, msg)
    # 非发布者不能 setProvider
    ok, msg = chain.expect_revert(
        ctx.w3,
        ctx.c.functions.setProvider(model_id, ctx.attacker.address, True),
        ctx.attacker)
    sr.check("non_publisher_cannot_authorize_provider", ok, msg)
    # 撤销后攻击者不能抢占
    tx_rev = chain.send_tx(ctx.w3, ctx.c.functions.revokeModel(model_id),
                           ctx.publisher)
    sr.tx("revokeModel", tx_rev)
    ok, msg = chain.expect_revert(
        ctx.w3,
        ctx.c.functions.registerModel(
            model_id, keccak_hex("attacker-root-2"),
            keccak_hex("attacker-manifest-2"), 3),
        ctx.attacker, MIN_STAKE)
    sr.check("attacker_cannot_revive_revoked_model", ok, msg)
    m2 = chain.model_tuple(ctx.c, model_id)
    sr.check("revoked_model_still_owned_by_publisher",
             m2[2].lower() == ctx.publisher.address.lower() and not bool(m2[5]))
    # 无质押登记被拒
    ok, msg = chain.expect_revert(
        ctx.w3,
        ctx.c.functions.registerModel(
            new_id(ctx, "model", "nostake"), keccak_hex("r"),
            keccak_hex("m"), 1),
        ctx.attacker)
    sr.check("zero_stake_registration_rejected", ok, msg)
    # 版本 ID 不可复用：原发布者也不能覆盖历史模型标识
    ok, msg = chain.expect_revert(
        ctx.w3,
        ctx.c.functions.registerModel(
            model_id, keccak_hex("v2-root"), keccak_hex("v2-manifest"), 2),
        ctx.publisher, MIN_STAKE)
    sr.check("model_id_not_reusable_after_revoke", ok, msg)
    m3 = chain.model_tuple(ctx.c, model_id)
    sr.check("revoked_model_record_preserved",
             not bool(m3[5]) and m3[2].lower() == ctx.publisher.address.lower() and
             m3[0].lower() == ctx.model_a_root.lower())


# ---------------------------------------------------------------------------
# S6：误报挑战
# ---------------------------------------------------------------------------
def scenario_false_alarm(ctx: Ctx, sr: ScenarioRun):
    model_id = new_id(ctx, "model", "false-alarm")
    setup_model(ctx, sr, model_id, ctx.model_a_root)
    svc = make_provider(ctx, "honest", model_id)
    try:
        svc.start()
        rid = new_id(ctx, "request", "false-alarm")
        _, rec, quote = client_chat(ctx, svc, model_id, rid, AUDIT_PROMPTS[0])
        tx = chain.send_tx(
            ctx.w3, ctx.c.functions.submitRequest(
                rid, model_id, rec["input_hash"], rec["output_hash"]),
            ctx.provider)
        sr.tx("submitRequest:false-alarm", tx)
        submit_tee_evidence(ctx, sr, model_id, rid, rec, quote)
        chain.send_tx(ctx.w3, ctx.c.functions.verifyRequest(rid), ctx.challenger)
        sr.check("honest_request_verified", int(
            chain.request_tuple(ctx.c, rid)[6]) == 2)
        audit = run_audit(ctx, sr, svc, model_id, rid, "false-alarm")
        sr.check("honest_audit_no_shift",
                 audit["verdict"] == "no_shift_detected",
                 f"p={audit['metrics']['p_value']}")
        submit_audit_report(ctx, sr, rid, audit, "false-alarm")
        # 先开争议（resolve_dispute_flow 会再 try early resolve，这里自定义）
        m_before = chain.model_tuple(ctx.c, model_id)
        stake_before = int(m_before[4])
        ch_before = chain.balance(ctx.w3, ctx.false_challenger.address)
        pub_before = chain.balance(ctx.w3, m_before[2])
        open_tx = chain.send_tx(
            ctx.w3, ctx.c.functions.openDispute(rid), ctx.false_challenger,
            MIN_STAKE)
        sr.tx("openDispute:false-alarm", open_tx)
        # 有 false 报告时，错误地判 provider 有责必须被拒绝（仲裁窗口内）
        ok_bad, msg_bad = chain.expect_revert(
            ctx.w3, ctx.c.functions.resolveDispute(rid, True), ctx.owner)
        sr.check("cannot_slash_with_false_report", ok_bad, msg_bad)
        resolve_tx = chain.send_tx(
            ctx.w3, ctx.c.functions.resolveDispute(rid, False), ctx.owner)
        sr.tx("resolveDispute:false-alarm", resolve_tx)
        r = chain.request_tuple(ctx.c, rid)
        d = chain.normalize(ctx.c.functions.getDispute(rid).call())
        m_after = chain.model_tuple(ctx.c, model_id)
        sr.check("false_alarm_status_resolved",
                 int(r[6]) == 4 and bool(d[4]) and not bool(d[5]))
        sr.check("false_alarm_publisher_stake_unchanged",
                 int(m_after[4]) == stake_before)
        sr.check("false_alarm_challenger_loses_stake",
                 chain.balance(ctx.w3, ctx.false_challenger.address) ==
                 ch_before - MIN_STAKE - chain.gas_cost(open_tx))
        sr.check("false_alarm_publisher_compensated",
                 chain.balance(ctx.w3, m_after[2]) == pub_before + MIN_STAKE)
    finally:
        svc.stop()
        if ctx.cfg.mode == "real":
            gc.collect()


# ---------------------------------------------------------------------------
# S7：争议期限、无报告不得罚没、提现
# ---------------------------------------------------------------------------
def scenario_deadline_withdraw(ctx: Ctx, sr: ScenarioRun):
    model_id = new_id(ctx, "model", "withdraw")
    setup_model(ctx, sr, model_id, ctx.model_a_root)
    rid = new_id(ctx, "request", "withdraw")
    tx = chain.send_tx(
        ctx.w3, ctx.c.functions.submitRequest(
            rid, model_id, keccak_hex("in-withdraw"), keccak_hex("out-withdraw")),
        ctx.provider)
    sr.tx("submitRequest:withdraw", tx)
    # 无审计报告时，即使 owner 也不能判有责
    open_tx = chain.send_tx(
        ctx.w3, ctx.c.functions.openDispute(rid), ctx.challenger, MIN_STAKE)
    sr.tx("openDispute:withdraw", open_tx)
    ok_noreport, msg_noreport = chain.expect_revert(
        ctx.w3, ctx.c.functions.resolveDispute(rid, True), ctx.owner)
    sr.check("no_fraud_report_no_slash", ok_noreport, msg_noreport)
    # 活跃争议期间：撤销模型后也不能提现
    tx_rev = chain.send_tx(ctx.w3, ctx.c.functions.revokeModel(model_id),
                           ctx.publisher)
    sr.tx("revokeModel:withdraw", tx_rev)
    ok_lock, msg_lock = chain.expect_revert(
        ctx.w3, ctx.c.functions.withdrawStake(model_id, MIN_STAKE),
        ctx.publisher)
    sr.check("withdraw_blocked_while_dispute_active", ok_lock, msg_lock)
    # 仲裁超时：不能再裁决，只能退还挑战金
    chain.advance_time(ctx.w3, CHALLENGE_PERIOD + 5)
    ok_closed, msg_closed = chain.expect_revert(
        ctx.w3, ctx.c.functions.resolveDispute(rid, False), ctx.owner)
    sr.check("resolve_after_arbitration_deadline_rejected", ok_closed, msg_closed)
    ch_before = chain.balance(ctx.w3, ctx.challenger.address)
    refund_tx = chain.send_tx(
        ctx.w3, ctx.c.functions.refundDispute(rid), ctx.owner)
    sr.tx("refundDispute:withdraw", refund_tx)
    r = chain.request_tuple(ctx.c, rid)
    sr.check("arbitration_timeout_refunded",
             int(r[6]) == 6 and
             chain.balance(ctx.w3, ctx.challenger.address) == ch_before + MIN_STAKE,
             f"status={r[6]}")
    sr.check("active_disputes_cleared", int(
        ctx.c.functions.activeDisputes(model_id).call()) == 0)
    # 非发布者不能提现
    ok_un, msg_un = chain.expect_revert(
        ctx.w3, ctx.c.functions.withdrawStake(model_id, MIN_STAKE),
        ctx.attacker)
    sr.check("non_publisher_withdraw_rejected", ok_un, msg_un)
    # 发布者可提现
    balance_before = chain.balance(ctx.w3, ctx.publisher.address)
    stake_before = int(chain.model_tuple(ctx.c, model_id)[4])
    tx_w = chain.send_tx(
        ctx.w3, ctx.c.functions.withdrawStake(model_id, stake_before),
        ctx.publisher)
    sr.tx("withdrawStake", tx_w)
    m = chain.model_tuple(ctx.c, model_id)
    sr.check("publisher_withdraw_succeeds",
             int(m[4]) == 0 and
             chain.balance(ctx.w3, ctx.publisher.address) ==
             balance_before + stake_before - chain.gas_cost(tx_w),
             f"stake={stake_before} -> {m[4]}")


# ---------------------------------------------------------------------------
# S8：审计报告伪造
# ---------------------------------------------------------------------------
def scenario_audit_forgery(ctx: Ctx, sr: ScenarioRun):
    model_id = new_id(ctx, "model", "audit-forgery")
    setup_model(ctx, sr, model_id, ctx.model_a_root)
    svc = make_provider(ctx, "honest", model_id)
    try:
        svc.start()
        rid = new_id(ctx, "request", "audit-forgery")
        _, rec, _ = client_chat(ctx, svc, model_id, rid, AUDIT_PROMPTS[0])
        tx = chain.send_tx(
            ctx.w3, ctx.c.functions.submitRequest(
                rid, model_id, rec["input_hash"], rec["output_hash"]),
            ctx.provider)
        sr.tx("submitRequest:audit-forgery", tx)
        digest = keccak_hex("fake-audit-report")
        # 1) 非白名单 signer
        h = chain.audit_binding_hash(ctx.c, rid, digest, 25, 100, True)
        sig = "0x" + bytes(sign_hash(ctx.attacker.key.hex(), h)).hex()
        ok, msg = chain.expect_revert(
            ctx.w3,
            ctx.c.functions.submitAuditReport(rid, digest, 25, 100, True, sig),
            ctx.attacker)
        sr.check("non_whitelisted_audit_report_rejected", ok, msg)
        # 2) verifier 地址但坏签名
        sig_bad = "0x" + bytes(sign_hash(ctx.attacker.key.hex(), h)).hex()
        ok, msg = chain.expect_revert(
            ctx.w3,
            ctx.c.functions.submitAuditReport(rid, digest, 25, 100, True, sig_bad),
            ctx.verifier)
        sr.check("bad_audit_signature_rejected", ok, msg)
        # 3) 样本数不足
        h3 = chain.audit_binding_hash(ctx.c, rid, digest, 3, 100, True)
        sig3 = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), h3)).hex()
        ok, msg = chain.expect_revert(
            ctx.w3,
            ctx.c.functions.submitAuditReport(rid, digest, 3, 100, True, sig3),
            ctx.verifier)
        sr.check("insufficient_audit_samples_rejected", ok, msg)
        # 4) alpha 非法
        h4 = chain.audit_binding_hash(ctx.c, rid, digest, 25, 0, True)
        sig4 = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), h4)).hex()
        ok, msg = chain.expect_revert(
            ctx.w3,
            ctx.c.functions.submitAuditReport(rid, digest, 25, 0, True, sig4),
            ctx.verifier)
        sr.check("invalid_alpha_rejected", ok, msg)
        # 5) 合法报告成功后重复提交
        h5 = chain.audit_binding_hash(ctx.c, rid, digest, 25, 100, True)
        sig5 = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), h5)).hex()
        tx_ok = chain.send_tx(
            ctx.w3,
            ctx.c.functions.submitAuditReport(rid, digest, 25, 100, True, sig5),
            ctx.verifier)
        sr.tx("submitAuditReport:valid", tx_ok)
        h6 = chain.audit_binding_hash(ctx.c, rid, digest, 25, 100, True)
        sig6 = "0x" + bytes(sign_hash(ctx.verifier.key.hex(), h6)).hex()
        ok, msg = chain.expect_revert(
            ctx.w3,
            ctx.c.functions.submitAuditReport(rid, digest, 25, 100, True, sig6),
            ctx.verifier)
        sr.check("duplicate_audit_report_rejected", ok, msg)
        sr.check("audit_report_does_not_mark_verified", int(
            chain.request_tuple(ctx.c, rid)[6]) == 1)
    finally:
        svc.stop()
        if ctx.cfg.mode == "real":
            gc.collect()


SCENARIOS = [
    ("S0", "诚实基线：TEE 证据通过 + 行为审计不显著", scenario_honest),
    ("S1", "模型掉包：声称 A 实为 B", lambda ctx, sr: scenario_deception(ctx, sr, "swap")),
    ("S2", "隐藏系统提示：声称原版 A 实为改模板 A", lambda ctx, sr: scenario_deception(ctx, sr, "template")),
    ("S3", "int8 量化降级：低功效下的证据边界", lambda ctx, sr: scenario_deception(ctx, sr, "quantize")),
    ("S4", "伪造证据/绑定/重放/超时", scenario_forged_evidence),
    ("S5", "模型抢注/未授权 provider/零质押", scenario_hijack_and_auth),
    ("S6", "误报挑战：虚假指控反受损失", scenario_false_alarm),
    ("S7", "争议期限、无报告不得罚没、提现", scenario_deadline_withdraw),
    ("S8", "审计报告伪造与重复", scenario_audit_forgery),
]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["stub", "real"], default="stub")
    ap.add_argument("--rpc-url", default="http://127.0.0.1:8545")
    ap.add_argument("--contract-address", default="")
    ap.add_argument("--abi-path", default=str(ROOT / "experiments" / "abi.json"))
    ap.add_argument("--output", default="")
    ap.add_argument("--report-dir", default=str(ROOT / "results" / "sim" / "reports"))
    ap.add_argument("--artifact-dir", default=str(ROOT / "results" / "sim" / "artifacts"))
    ap.add_argument("--run-id", default="")
    ap.add_argument("--n-per-prompt", type=int, default=5)
    ap.add_argument("--n-perm", type=int, default=1000)
    ap.add_argument("--alpha", type=float, default=0.01)
    ap.add_argument("--model-a", default=str(ROOT / "models" / "Qwen3-0.6B"))
    ap.add_argument("--model-b", default=str(ROOT / "models" / "Qwen2.5-0.5B-Instruct"))
    ap.add_argument("--only", default="", help="只跑指定场景 ID，如 S1,S4")
    args = ap.parse_args(argv)

    run_id = args.run_id or str(int(time.time() * 1000))
    output = args.output or str(ROOT / "results" / "sim" / f"acceptance_{args.mode}.json")
    contract_address = args.contract_address
    if not contract_address:
        meta_path = ROOT / "experiments" / "contract.json"
        if meta_path.exists():
            contract_address = json.loads(meta_path.read_text())["address"]
    if not contract_address:
        print("ERROR: 请提供 --contract-address 或先生成 experiments/contract.json",
              file=sys.stderr)
        return 2
    w3 = chain.connect(args.rpc_url)
    c = chain.load_contract(w3, args.abi_path, contract_address)

    if args.mode == "stub":
        model_a_root = keccak_hex("stub-qwen3-0.6b-weights-v1")
        model_b_root = keccak_hex("stub-qwen2.5-0.5b-instruct-weights-v1")
        reference_backend = StubBackend("A")
    else:
        model_a_root = compute_model_root(args.model_a)
        model_b_root = compute_model_root(args.model_b)
        reference_backend = HFBackend(args.model_a)

    cfg = RunConfig(
        mode=args.mode, rpc_url=args.rpc_url, contract_address=contract_address,
        abi_path=args.abi_path, output=output, report_dir=args.report_dir,
        artifact_dir=args.artifact_dir, run_id=run_id,
        n_per_prompt=args.n_per_prompt, n_perm=args.n_perm, alpha=args.alpha,
        model_a=args.model_a, model_b=args.model_b)
    audit_cfg = AuditConfig(
        prompts=list(AUDIT_PROMPTS), n_per_prompt=args.n_per_prompt,
        n_perm=args.n_perm, alpha=args.alpha)
    ctx = Ctx(cfg=cfg, w3=w3, c=c, model_a_root=model_a_root,
              model_b_root=model_b_root, reference_backend=reference_backend,
              audit_cfg=audit_cfg)

    # 全局设置：白名单 verifier、挑战期
    setup_ok = True
    setup_notes = []
    try:
        if chain.has_function(c, "setVerifier"):
            tx = chain.send_tx(w3, c.functions.setVerifier(
                ctx.verifier.address, True), ctx.owner)
            setup_notes.append(f"verifier whitelisted: {ctx.verifier.address}")
        if chain.has_function(c, "setChallengePeriod"):
            chain.send_tx(w3, c.functions.setChallengePeriod(CHALLENGE_PERIOD),
                          ctx.owner)
            setup_notes.append(f"challengePeriod={CHALLENGE_PERIOD}")
    except Exception as e:
        setup_ok = False
        setup_notes.append(f"setup failed: {e}")

    only = {x.strip().upper() for x in args.only.split(",") if x.strip()}
    results = []
    started = time.time()
    for sid, name, fn in SCENARIOS:
        if only and sid not in only:
            continue
        print(f"\n=== {sid} {name} ===", flush=True)
        sr = ScenarioRun(sid, name)
        t0 = time.time()
        try:
            fn(ctx, sr)
        except Exception as e:
            sr.error = f"{type(e).__name__}: {e}"
            sr.traceback = traceback.format_exc()[-3000:]
        d = sr.to_dict()
        d["elapsed_s"] = round(time.time() - t0, 2)
        results.append(d)
        status = "PASS" if d["passed"] else "FAIL"
        print(f"  {status} ({d['elapsed_s']}s) checks={len(d['checks'])} "
              f"failed={d['failed_checks'] or d['error']}", flush=True)
        for a in sr.audits:
            print(f"    audit[{a['tag']}]: {a['verdict']} p={a['p_value']} "
                  f"neg_p={a['negative_control_p']}", flush=True)
    if ctx.cfg.mode == "real":
        del reference_backend
        gc.collect()

    passed = sum(1 for r in results if r["passed"])
    summary = {
        "schema": "veriaudit.acceptance.v1",
        "run_id": run_id,
        "mode": args.mode,
        "started_at": int(started),
        "finished_at": int(time.time()),
        "elapsed_s": round(time.time() - started, 2),
        "rpc_url": args.rpc_url,
        "contract_address": contract_address,
        "model_a_root": model_a_root,
        "model_b_root": model_b_root,
        "audit_config": {
            "n_per_prompt": args.n_per_prompt,
            "n_perm": args.n_perm,
            "alpha": args.alpha,
            "prompts": AUDIT_PROMPTS,
        },
        "setup_notes": setup_notes,
        "summary": {
            "total": len(results),
            "passed": passed,
            "failed": len(results) - passed,
            "all_passed": bool(results) and passed == len(results),
        },
        "scenarios": results,
    }
    out_path = Path(output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2),
                        encoding="utf-8")
    print(f"\n{passed}/{len(results)} scenarios passed; report: {out_path}")
    return 0 if summary["summary"]["all_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
