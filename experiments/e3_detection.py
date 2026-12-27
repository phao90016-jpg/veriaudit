# -*- coding: utf-8 -*-
"""E3 行为层检出率：MMD 双样本检验

测什么：给定参考模型与一组失真模型，用输出分布的双样本检验判断
        能否检出「API 背后的模型变了」。
产出：results/e3_detection.csv

用法：
  python e3_detection.py --demo        # 用合成数据跑通流程（无需模型）
  python e3_detection.py --model PATH  # 接真实模型（需 transformers）

参考：Gao, Liang, Guestrin. Model Equality Testing, ICLR 2025.
"""
import argparse
from pathlib import Path
import numpy as np

from common import save_csv, save_json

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


def permutation_test(xs, ys, n_perm=500, n=3, seed=0, group_size=None):
    """返回 (统计量, p 值)"""
    m, k = len(xs), len(ys)
    if min(m, k) < 2 or n_perm < 1:
        raise ValueError("每组至少需要两个样本，置换次数必须大于零")
    pool = list(xs) + list(ys)
    matrix = kernel_matrix(pool, pool, n)
    np.fill_diagonal(matrix, 0)

    def statistic(indices):
        a, b = indices[:m], indices[m:]
        within_a = matrix[np.ix_(a, a)].sum() / (m * (m - 1))
        within_b = matrix[np.ix_(b, b)].sum() / (k * (k - 1))
        return float(within_a + within_b - 2 * matrix[np.ix_(a, b)].mean())

    obs = statistic(np.arange(m + k))
    rng = np.random.default_rng(seed)
    # 相同提示下的样本可交换，不跨提示打乱组别。
    if group_size is not None:
        if group_size < 1 or m != k or m % group_size:
            raise ValueError("分层置换要求两侧每个提示的样本数相同")
        pairs = np.arange(m + k).reshape(2, -1, group_size)

    def shuffle():
        if group_size is None:
            return rng.permutation(m + k)
        groups = [rng.permutation(pair.ravel()) for pair in pairs.transpose(1, 0, 2)]
        return np.stack(groups, axis=1).ravel()

    cnt = sum(statistic(shuffle()) >= obs - 1e-12 for _ in range(n_perm))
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


def run(model_path=None, n_per_prompt=10, n_perm=500, swap_path=None, seed=0, repeats=1):
    if n_per_prompt < 1 or n_perm < 1:
        raise ValueError("样本数和置换次数必须为正")
    if swap_path and (not model_path or Path(model_path).resolve() == Path(swap_path).resolve()):
        raise ValueError("请提供两个不同的模型目录")
    if repeats < 1:
        raise ValueError("复跑轮数必须为正")
    skipped = []
    conditions = ["ref"] + list(DISTORTIONS)
    if model_path:
        for directory in (model_path, swap_path):
            if directory and not Path(directory).is_dir():
                raise ValueError(f"找不到本地模型目录：{directory}")
        from e3_distort import make_sampler
        if not swap_path:
            skipped.append("swap")
            conditions.remove("swap")
            print("swap 跳过（未提供 --swap-model）")

    def samples(kind, seeds):
        if not model_path:
            return [sample_demo(kind, len(PROMPTS) * n_per_prompt, seed=s) for s in seeds]
        sampler = make_sampler(model_path, None if kind == "ref" else kind, swap_path=swap_path)
        return [sampler(PROMPTS, n_per_prompt=n_per_prompt, seed=s) for s in seeds]

    seeds = [seed + 2 * i for i in range(repeats)]
    reference = samples("ref", seeds)
    rows = []
    trials = {}
    for kind in conditions:
        observed = samples(kind, [s + 1 for s in seeds])
        trials[kind] = []
        for s, ref, xs in zip(seeds, reference, observed, strict=True):
            if len(xs) != len(ref) or len(xs) != len(PROMPTS) * n_per_prompt:
                raise ValueError("采样长度与配置不符")
            stat, p = permutation_test(ref, xs, n_perm=n_perm, seed=s,
                                       group_size=n_per_prompt if model_path else None)
            trials[kind].append({"seed": s, "mmd2": stat, "p_value": p, "detected": p < 0.05})
        first = trials[kind][0]
        rows.append([kind, round(first["mmd2"], 6), round(first["p_value"], 6), int(first["detected"])])
        print(f"{kind:10s} {sum(t['detected'] for t in trials[kind])}/{repeats} 次检出")
    name = "e3_detection" if model_path else "e3_synthetic"
    save_csv(name + ".csv", rows, header=["distortion", "mmd2", "p_value", "detected"])
    save_json(name + ".json", {
        "source": "local" if model_path else "synthetic", "base": model_path,
        "swap": swap_path, "skipped": skipped, "seed": seed,
        "repeats": repeats, "trials": trials, "alpha": 0.05,
        "rates": {d: sum(t["detected"] for t in group) / repeats for d, group in trials.items()},
        "samples_per_group": len(reference[0]), "permutations": n_perm,
        "prompts": PROMPTS if model_path else [],
    })
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    source = ap.add_mutually_exclusive_group(required=True)
    source.add_argument("--demo", action="store_true", help="合成数据")
    source.add_argument("--model", help="本地模型目录")
    ap.add_argument("--swap-model", help="替换模型目录")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--n-per-prompt", type=int, default=10)
    ap.add_argument("--n-perm", type=int, default=500)
    ap.add_argument("--repeats", type=int, default=1)
    args = ap.parse_args()
    run(model_path=None if args.demo else args.model,
        n_per_prompt=args.n_per_prompt, n_perm=args.n_perm,
        swap_path=args.swap_model, seed=args.seed, repeats=args.repeats)
