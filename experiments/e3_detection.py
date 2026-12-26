# -*- coding: utf-8 -*-
"""E3 行为层检出率：MMD 双样本检验

测什么：给定参考模型与一组失真模型，用输出分布的双样本检验判断
        能否检出「API 背后的模型变了」。
产出：results/e3_detection.csv

用法：
  python e3_detection.py --demo        # 用合成数据跑通流程（无需模型）
  python e3_detection.py               # 接真实模型（需 transformers）

参考：Gao, Liang, Guestrin. Model Equality Testing, ICLR 2025.
"""
import argparse
import numpy as np

from common import save_csv

# ---------------------------------------------------------------
# 核心：MMD 双样本检验
# ---------------------------------------------------------------
def ngrams(s, n=3):
    s = s.replace(" ", "")
    if len(s) < n:
        return {s}
    return {s[i:i + n] for i in range(len(s) - n + 1)}


def kernel_matrix(xs, ys, n=3):
    X = [ngrams(s, n) for s in xs]
    Y = [ngrams(s, n) for s in ys]
    K = np.zeros((len(X), len(Y)), dtype=np.float64)
    for i, a in enumerate(X):
        for j, b in enumerate(Y):
            if not a or not b:
                continue
            K[i, j] = len(a & b) / len(a | b)
    return K


def mmd2_unbiased(xs, ys, n=3):
    Kxx = kernel_matrix(xs, xs, n)
    Kyy = kernel_matrix(ys, ys, n)
    Kxy = kernel_matrix(xs, ys, n)
    m, k = Kxx.shape[0], Kyy.shape[0]
    if m < 2 or k < 2:
        return 0.0
    txx = (Kxx.sum() - np.trace(Kxx)) / (m * (m - 1))
    tyy = (Kyy.sum() - np.trace(Kyy)) / (k * (k - 1))
    return float(txx + tyy - 2 * Kxy.mean())


def permutation_test(xs, ys, n_perm=500, n=3, seed=0):
    """返回 (统计量, p 值)"""
    obs = mmd2_unbiased(xs, ys, n)
    pool = list(xs) + list(ys)
    rng = np.random.default_rng(seed)
    cnt = 0
    for _ in range(n_perm):
        idx = rng.permutation(len(pool))
        a = [pool[i] for i in idx[:len(xs)]]
        b = [pool[i] for i in idx[len(xs):]]
        if mmd2_unbiased(a, b, n) >= obs:
            cnt += 1
    return obs, (cnt + 1) / (n_perm + 1)


# ---------------------------------------------------------------
# 采样：真实模型走 e3_distort，demo 走合成数据
# ---------------------------------------------------------------
PROMPTS = [
    "用一句话解释什么是哈希。",
    "区块链为什么能防篡改？",
    "什么是零知识证明？",
    "模型权重文件为什么需要校验？",
    "简单说说什么是数字签名。",
]


def sample_demo(kind="ref", n=50, seed=0):
    """合成数据：仅用于跑通统计流程，不能当实验结果"""
    rng = np.random.default_rng(seed)
    vocab = ["哈希", "区块", "签名", "证明", "模型", "验证", "数据", "链上",
             "密钥", "随机", "权重", "审计", "输入", "输出", "计算"]
    if kind == "ref":
        return ["".join(rng.choice(vocab, size=rng.integers(4, 9))) for _ in range(n)]
    if kind == "swap":       # 换模型：词表分布明显不同
        vocab2 = ["海洋", "气候", "植物", "诗歌", "音乐", "绘画", "电影", "旅行"]
        return ["".join(rng.choice(vocab2, size=rng.integers(4, 9))) for _ in range(n)]
    if kind == "template":   # 改模板：加固定前缀
        return ["根据系统设定，" + "".join(rng.choice(vocab, size=rng.integers(4, 9)))
                for _ in range(n)]
    if kind == "quantize":   # 量化：轻微扰动
        base = sample_demo("ref", n, seed + 1)
        return [s[:-1] + "啊" if rng.random() < 0.2 else s for s in base]
    raise ValueError(kind)


# ---------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------
DISTORTIONS = ["swap", "template", "quantize"]


def run(model_path=None, n_per_prompt=10, n_perm=500, swap_path=None):
    rows = []
    if model_path is None:
        ref = sample_demo("ref", 50, seed=0)
        for d in DISTORTIONS:
            xs = sample_demo(d, 50, seed=1)
            stat, p = permutation_test(ref, xs, n_perm=n_perm)
            rows.append([d, round(stat, 4), round(p, 4), int(p < 0.05)])
            print(f"{d:10s} MMD²={stat:.4f}  p={p:.4f}  {'检出' if p < 0.05 else '未检出'}")
    else:
        from e3_distort import make_sampler
        ref_fn = make_sampler(model_path, None)
        ref = ref_fn(PROMPTS, n_per_prompt=n_per_prompt, seed=0)
        for d in DISTORTIONS:
            if d == "swap" and not swap_path:
                print("swap      跳过（未提供 --swap-model）")
                continue
            fn = make_sampler(model_path, d, swap_path=swap_path)
            xs = fn(PROMPTS, n_per_prompt=n_per_prompt, seed=1)
            stat, p = permutation_test(ref, xs, n_perm=n_perm)
            rows.append([d, round(stat, 4), round(p, 4), int(p < 0.05)])
            print(f"{d:10s} MMD²={stat:.4f}  p={p:.4f}  {'检出' if p < 0.05 else '未检出'}")

    save_csv("e3_detection.csv", rows,
             header=["distortion", "mmd2", "p_value", "detected"])
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--demo", action="store_true", help="用合成数据跑通流程")
    ap.add_argument("--model", default=None, help="本地模型目录")
    ap.add_argument("--swap-model", default=None, help="swap 失真用的对照模型目录")
    ap.add_argument("--n-per-prompt", type=int, default=10)
    ap.add_argument("--n-perm", type=int, default=500)
    args = ap.parse_args()
    run(model_path=None if args.demo else args.model,
        n_per_prompt=args.n_per_prompt, n_perm=args.n_perm,
        swap_path=args.swap_model)
