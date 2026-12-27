# -*- coding: utf-8 -*-
"""独立行为审计员：黑盒采样 API → 分层 MMD 检验 → 签名报告。"""
from __future__ import annotations

import json
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from web3 import Web3

from .backends import AUDIT_PROMPTS
from .mmd import stratified_permutation_test, stratified_mmd2
from .signing import hash_artifact, sign_hash


@dataclass
class AuditConfig:
    prompts: list[str]
    n_per_prompt: int = 5
    n_perm: int = 1000
    alpha: float = 0.01
    ngram: int = 3
    ref_seed: int = 0
    holdout_seed: int = 500
    cand_seed: int = 1000
    max_new_tokens: int = 24


def post_json(url: str, payload: dict[str, Any], timeout: float = 600.0) -> dict[str, Any]:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url, data=data, method="POST",
        headers={"Content-Type": "application/json; charset=utf-8"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_json(url: str, timeout: float = 60.0) -> dict[str, Any]:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def sample_candidate(base_url: str, model_id: str, prompts: list[str],
                     n_per_prompt: int, seed_base: int,
                     max_new_tokens: int = 24) -> tuple[dict[str, list[str]], list[dict]]:
    """像真实客户端一样，通过 HTTP 逐 prompt 请求服务商。"""
    outputs: dict[str, list[str]] = {}
    receipts: list[dict] = []
    for i, prompt in enumerate(prompts):
        payload = {
            "model": model_id,
            "messages": [{"role": "user", "content": prompt}],
            "n": n_per_prompt,
            "seed": seed_base + i,
            "max_new_tokens": max_new_tokens,
            "request_id": "0x" + ("%064x" % (seed_base * 1000 + i + 1)),
        }
        resp = post_json(f"{base_url}/v1/chat/completions", payload)
        texts = [c["message"]["content"] for c in resp["choices"]]
        if len(texts) != n_per_prompt:
            raise RuntimeError(f"provider returned {len(texts)} choices, expected {n_per_prompt}")
        outputs[prompt] = texts
        if "veriaudit" in resp:
            receipts.append(resp["veriaudit"])
    return outputs, receipts


def run_behavior_audit(*, base_url: str, model_id: str, model_root: str,
                       reference_backend, auditor_address: str,
                       auditor_key: str, request_id: str,
                       config: AuditConfig | None = None,
                       provider_address: str | None = None) -> dict[str, Any]:
    """执行一次审计并返回 {report, digest, signature, ...}。"""
    cfg = config or AuditConfig(prompts=list(AUDIT_PROMPTS))
    prompts = list(cfg.prompts)

    # 1) 参考分布与阴性对照（本地参考模型）
    ref_outputs = reference_backend.sample(
        prompts, n_per_prompt=cfg.n_per_prompt,
        max_new_tokens=cfg.max_new_tokens, seed=cfg.ref_seed)
    holdout_outputs = reference_backend.sample(
        prompts, n_per_prompt=cfg.n_per_prompt,
        max_new_tokens=cfg.max_new_tokens, seed=cfg.holdout_seed)

    # 2) 被测服务商（黑盒 HTTP）
    cand_outputs, receipts = sample_candidate(
        base_url, model_id, prompts, cfg.n_per_prompt,
        seed_base=cfg.cand_seed, max_new_tokens=cfg.max_new_tokens)

    # 3) 记录服务商自称的模型与根（从 /v1/models 读取）
    try:
        models = get_json(f"{base_url}/v1/models")
        claimed = models["data"][0]
    except Exception as e:  # 端点异常也应进入报告
        claimed = {"error": str(e)}

    # 4) 统计检验
    cand_res = stratified_permutation_test(
        ref_outputs, cand_outputs, n_perm=cfg.n_perm,
        ngram=cfg.ngram, seed=cfg.ref_seed)
    ref_res = stratified_permutation_test(
        ref_outputs, holdout_outputs, n_perm=cfg.n_perm,
        ngram=cfg.ngram, seed=cfg.ref_seed)
    verdict = "shift_detected" if cand_res["p_value"] < cfg.alpha else "no_shift_detected"
    negative_verdict = (
        "shift_detected" if ref_res["p_value"] < cfg.alpha else "no_shift_detected")

    report_core: dict[str, Any] = {
        "schema": "veriaudit.behavior_audit.v1",
        "report_id": "audit-" + Web3.to_hex(Web3.keccak(
            f"{request_id}:{base_url}:{time.time_ns()}".encode()))[2:18],
        "issued_at": int(time.time()),
        "auditor": auditor_address,
        "provider_endpoint": base_url,
        "provider_address": provider_address,
        "request_id": request_id,
        "model_id": model_id,
        "model_root": model_root,
        "provider_claim": {
            "reported_model": claimed.get("id"),
            "reported_root": claimed.get("root"),
            "claim_matches_registry": (
                claimed.get("id") == model_id and
                str(claimed.get("root", "")).lower() == model_root.lower()),
        },
        "config": {
            "prompts": prompts,
            "n_per_prompt": cfg.n_per_prompt,
            "n_samples_per_condition": cfg.n_per_prompt * len(prompts),
            "n_perm": cfg.n_perm,
            "alpha": cfg.alpha,
            "ngram": cfg.ngram,
            "ref_seed": cfg.ref_seed,
            "holdout_seed": cfg.holdout_seed,
            "cand_seed": cfg.cand_seed,
            "max_new_tokens": cfg.max_new_tokens,
        },
        "reference": {
            "backend": getattr(reference_backend, "name", type(reference_backend).__name__),
            "role": "registered model A local reference",
        },
        "metrics": {
            "mmd2": cand_res["stat"],
            "p_value": cand_res["p_value"],
            "n_perm": cand_res["n_perm"],
            "per_prompt": cand_res["per_prompt"],
            "negative_control": {
                "description": "reference vs held-out reference (same model)",
                "mmd2": ref_res["stat"],
                "p_value": ref_res["p_value"],
                "verdict": negative_verdict,
            },
        },
        "verdict": verdict,
        "raw_outputs": {
            "reference": ref_outputs,
            "holdout_reference": holdout_outputs,
            "candidate": cand_outputs,
        },
    }

    digest = hash_artifact(report_core)
    signature = Web3.to_hex(sign_hash(auditor_key, digest))
    return {
        "report": report_core,
        "digest": digest,
        "signature": signature,
        "verdict": verdict,
        "metrics": report_core["metrics"],
        "receipts": receipts,
    }


def save_report(result: dict[str, Any], directory: str | Path) -> Path:
    d = Path(directory)
    d.mkdir(parents=True, exist_ok=True)
    rid = result["report"]["report_id"]
    path = d / f"{rid}.json"
    path.write_text(json.dumps(result, ensure_ascii=False, indent=2),
                    encoding="utf-8")
    return path
