# -*- coding: utf-8 -*-
"""E3 行为层检出率（v2）：按 prompt 分层的 MMD 置换检验。

v2 修复：
  - 不再把同一 prompt 的 K 条输出当作独立样本；采用 sim/mmd.py 的分层置换检验；
  - 三种失真都跑：swap（换模型）/ template（隐藏系统提示）/ quantize（int8）；
  - 明确区分 --stub（确定性合成数据，仅用于流程自测）与 --model（真实模型）；
    不带参数时不再静默跑合成数据；
  - 报告额外保存阴性对照（参考 vs 参考）p 值、样本数与随机种子，结果可复核。

真实模型用法（需 requirements-sim.txt 与模型权重）：
  python e3_detection.py --model models/Qwen3-0.6B \
      --swap-model models/Qwen2.5-0.5B-Instruct --n-per-prompt 5 --n-perm 1000
Stub 用法（CI/快速自测，不可当真实实验结果）：
  python e3_detection.py --stub
产出：results/e3_detection.csv
"""
import argparse
import gc
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from common import save_csv  # noqa: E402
from sim.backends import AUDIT_PROMPTS, HFBackend, StubBackend  # noqa: E402
from sim.mmd import (holm_bonferroni, stratified_permutation_test)  # noqa: E402


def run(stub=False, model=None, swap_model=None, n_per_prompt=5,
        n_perm=1000, alpha=0.01, max_new_tokens=24):
    if not stub and not model:
        raise SystemExit("请指定 --model <模型目录>（真实模型）或 --stub（合成自测）")
    def make_candidate(name):
        if stub:
            return {
                "swap": StubBackend("B"),
                "template": StubBackend("A", "template"),
                "quantize": StubBackend("A", "quantize"),
            }[name]
        if name == "swap":
            if not swap_model:
                return None
            return HFBackend(model, distortion="swap", swap_path=swap_model,
                             max_new_tokens=max_new_tokens)
        return HFBackend(model, distortion=name, max_new_tokens=max_new_tokens)

    ref = StubBackend("A") if stub else HFBackend(model, max_new_tokens=max_new_tokens)
    ref_label = "stub:A" if stub else model

    prompts = list(AUDIT_PROMPTS)
    ref_out = ref.sample(prompts, n_per_prompt=n_per_prompt,
                         max_new_tokens=max_new_tokens, seed=0)
    hold_out = ref.sample(prompts, n_per_prompt=n_per_prompt,
                          max_new_tokens=max_new_tokens, seed=500)
    neg = stratified_permutation_test(ref_out, hold_out, n_perm=n_perm, seed=0)
    print(f"阴性对照 参考vs参考: MMD²={neg['stat']:.4f} p={neg['p_value']:.4f}")

    rows = []
    pvals = {}
    for name in ("swap", "template", "quantize"):
        backend = make_candidate(name)
        if backend is None:
            print("swap 跳过：未提供 --swap-model")
            continue
        cand_out = backend.sample(prompts, n_per_prompt=n_per_prompt,
                                  max_new_tokens=max_new_tokens, seed=1)
        res = stratified_permutation_test(ref_out, cand_out, n_perm=n_perm, seed=0)
        detected = int(res["p_value"] < alpha)
        pvals[name] = res["p_value"]
        rows.append([
            name, round(res["stat"], 4), round(res["p_value"], 4), detected,
            round(neg["p_value"], 4), n_per_prompt * len(prompts), n_perm,
            alpha, ref_label, backend.name,
        ])
        print(f"{name:10s} MMD²={res['stat']:.4f}  p={res['p_value']:.4f}  "
              f"{'检出' if detected else '未检出'}")
        del backend
        gc.collect()

    if len(pvals) > 1:
        holm = holm_bonferroni(pvals, alpha)
        print("Holm 校正:", holm)
    save_csv("e3_detection.csv", rows,
             header=["distortion", "mmd2", "p_value", "detected",
                     "negative_control_p", "n_samples_per_condition",
                     "n_perm", "alpha", "reference", "candidate_backend"])
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--stub", action="store_true", help="确定性合成数据（仅流程自测）")
    ap.add_argument("--model", default=None, help="本地参考模型目录")
    ap.add_argument("--swap-model", default=None, help="swap 失真用的对照模型目录")
    ap.add_argument("--n-per-prompt", type=int, default=5)
    ap.add_argument("--n-perm", type=int, default=1000)
    ap.add_argument("--alpha", type=float, default=0.01)
    ap.add_argument("--max-new-tokens", type=int, default=24)
    args = ap.parse_args()
    run(stub=args.stub, model=args.model, swap_model=args.swap_model,
        n_per_prompt=args.n_per_prompt, n_perm=args.n_perm,
        alpha=args.alpha, max_new_tokens=args.max_new_tokens)
