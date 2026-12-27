# -*- coding: utf-8 -*-
"""按 prompt 分层的 MMD 双样本检验。

与原 `experiments/e3_detection.py` 的区别：
  - 原实现把 5 个 prompt × K 条输出当成 25 个独立样本，忽略同 prompt 相关性；
  - 本实现先计算每个 prompt 内参考/候选的 MMD²，再对 prompt 取平均；
  - 置换时在每个 prompt 内交换参考/候选标签（分层置换），
    原假设是“同一 prompt 下两组输出可交换”，不跨 prompt 混合；
  - 另提供参考 vs 参考的阴性对照，用于监测误报。
"""
from __future__ import annotations

from typing import Sequence

import numpy as np


def ngrams(s: str, n: int = 3) -> set[str]:
    s = s.replace(" ", "")
    if len(s) < n:
        return {s}
    return {s[i:i + n] for i in range(len(s) - n + 1)}


def kernel_matrix(xs: Sequence[str], ys: Sequence[str], n: int = 3) -> np.ndarray:
    X = [ngrams(s, n) for s in xs]
    Y = [ngrams(s, n) for s in ys]
    K = np.zeros((len(X), len(Y)), dtype=np.float64)
    for i, a in enumerate(X):
        for j, b in enumerate(Y):
            if not a or not b:
                continue
            K[i, j] = len(a & b) / len(a | b)
    return K


def _mmd2_from_kernel(Kxx: np.ndarray, Kyy: np.ndarray, Kxy: np.ndarray) -> float:
    m, k = Kxx.shape[0], Kyy.shape[0]
    if m < 2 or k < 2:
        return 0.0
    txx = (Kxx.sum() - np.trace(Kxx)) / (m * (m - 1))
    tyy = (Kyy.sum() - np.trace(Kyy)) / (k * (k - 1))
    return float(txx + tyy - 2.0 * Kxy.mean())


def mmd2_unbiased(xs: Sequence[str], ys: Sequence[str], n: int = 3) -> float:
    Kxx = kernel_matrix(xs, xs, n)
    Kyy = kernel_matrix(ys, ys, n)
    Kxy = kernel_matrix(xs, ys, n)
    return _mmd2_from_kernel(Kxx, Kyy, Kxy)


def stratified_mmd2(ref_groups: dict[str, list[str]],
                    cand_groups: dict[str, list[str]],
                    n: int = 3) -> float:
    """每个 prompt 内算 MMD²，再对 prompt 取平均。"""
    vals = []
    for p in ref_groups:
        x = ref_groups[p]
        y = cand_groups[p]
        if len(x) < 2 or len(y) < 2:
            continue
        vals.append(mmd2_unbiased(x, y, n))
    return float(np.mean(vals)) if vals else 0.0


def _pooled_statistic(pooled_kernels: list[np.ndarray],
                      split_masks: list[np.ndarray]) -> float:
    vals = []
    for K, mask in zip(pooled_kernels, split_masks):
        k = int(mask.sum())
        if k < 2 or K.shape[0] - k < 2:
            continue
        a = np.flatnonzero(mask)
        b = np.flatnonzero(~mask)
        vals.append(_mmd2_from_kernel(K[np.ix_(a, a)], K[np.ix_(b, b)],
                                      K[np.ix_(a, b)]))
    return float(np.mean(vals)) if vals else 0.0


def stratified_permutation_test(ref_groups: dict[str, list[str]],
                                cand_groups: dict[str, list[str]],
                                n_perm: int = 1000,
                                ngram: int = 3,
                                seed: int = 0) -> dict:
    """返回 {stat, p_value, per_prompt, n_perm, ngram}。

    每个 prompt 内参考/候选样本数需相等；否则按最小数量截断并记录。
    """
    prompts = list(ref_groups.keys())
    pooled = []
    masks_obs = []
    per_prompt = {}
    for p in prompts:
        x = list(ref_groups[p])
        y = list(cand_groups[p])
        k = min(len(x), len(y))
        if k < 2:
            raise ValueError(f"prompt 样本不足: {p!r}")
        x, y = x[:k], y[:k]
        Kxx = kernel_matrix(x, x, ngram)
        Kyy = kernel_matrix(y, y, ngram)
        Kxy = kernel_matrix(x, y, ngram)
        stat_p = _mmd2_from_kernel(Kxx, Kyy, Kxy)
        per_prompt[p] = {"mmd2": round(stat_p, 6), "n_ref": k, "n_cand": k}
        pool = x + y
        K = kernel_matrix(pool, pool, ngram)
        pooled.append(K)
        mask = np.zeros(2 * k, dtype=bool)
        mask[:k] = True
        masks_obs.append(mask)

    obs = _pooled_statistic(pooled, masks_obs)
    rng = np.random.default_rng(seed)
    ge = 0
    for _ in range(n_perm):
        masks = []
        for mask in masks_obs:
            size = mask.shape[0]
            idx = rng.permutation(size)
            m = np.zeros(size, dtype=bool)
            m[idx[: int(mask.sum())]] = True
            masks.append(m)
        if _pooled_statistic(pooled, masks) >= obs:
            ge += 1
    p_value = (ge + 1) / (n_perm + 1)
    return {
        "stat": round(obs, 6),
        "p_value": round(p_value, 6),
        "n_perm": n_perm,
        "ngram": ngram,
        "n_prompts": len(prompts),
        "alpha": None,  # 由调用方填
        "per_prompt": per_prompt,
    }


def holm_bonferroni(p_values: dict[str, float], alpha: float = 0.01) -> dict:
    """返回 Holm 校正后的显著集合与调整 p 值，供多条件报告使用。"""
    items = sorted(p_values.items(), key=lambda kv: kv[1])
    m = len(items)
    adjusted = {}
    rejected = {}
    prev = 0.0
    for i, (name, p) in enumerate(items):
        adj = min(1.0, max(prev, p * (m - i)))
        prev = adj
        adjusted[name] = round(adj, 6)
        rejected[name] = bool(adj < alpha)
    return {"adjusted_p": adjusted, "rejected": rejected}
