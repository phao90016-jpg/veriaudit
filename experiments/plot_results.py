# -*- coding: utf-8 -*-
"""把 E1–E5 的结果画成报告可用的图，输出到 results/figures/"""
import csv
import json
from common import RESULTS as RES

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams["font.sans-serif"] = ["PingFang SC", "Microsoft YaHei", "SimHei", "STHeiti", "Songti SC", "Arial Unicode MS", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False

FIG = RES / "figures"
FIG.mkdir(exist_ok=True)

NAVY = "#1B3A5C"
TEAL = "#0E7C86"
ORANGE = "#C8641E"


def read_csv(name):
    with open(RES / name, encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


# ---------------- E1 ----------------
def fig_e1():
    rows = read_csv("e1_gas.csv")
    ns = [int(r["N"]) for r in rows]
    single = [float(r["single_per_req"]) for r in rows]
    batch = [float(r["batch_per_req"]) for r in rows]

    fig, ax = plt.subplots(figsize=(7, 4.2))
    x = range(len(ns))
    ax.bar([i - 0.2 for i in x], single, width=0.4, label="单请求上链", color=NAVY)
    ax.bar([i + 0.2 for i in x], batch, width=0.4, label="批量 Merkle 根", color=TEAL)
    ax.set_xticks(list(x))
    ax.set_xticklabels([str(n) for n in ns])
    ax.set_xlabel("每批请求数 N")
    ax.set_ylabel("单请求平均 gas")
    ax.set_title("E1  单请求 vs 批量：单请求平均 gas 成本")
    ax.legend()
    ax.grid(axis="y", alpha=0.3)
    fig.tight_layout()
    fig.savefig(FIG / "e1_gas.png", dpi=160)
    plt.close(fig)


# ---------------- E2 ----------------
def fig_e2():
    rows = read_csv("e2_latency.csv")
    labels = ["同步", "异步批量"]
    p50 = [float(r["p50_ms"]) for r in rows]
    mean = [float(r["mean_ms"]) for r in rows]

    fig, ax = plt.subplots(figsize=(6, 4))
    x = range(len(labels))
    ax.bar([i - 0.2 for i in x], p50, width=0.4, label="p50", color=NAVY)
    ax.bar([i + 0.2 for i in x], mean, width=0.4, label="mean", color=TEAL)
    ax.set_xticks(list(x))
    ax.set_xticklabels(labels)
    ax.set_ylabel("端到端延迟 (ms)")
    ax.set_title("E2  同步 vs 异步：端到端延迟")
    for i, v in enumerate(p50):
        ax.text(i - 0.2, v, f"{v:.1f}", ha="center", va="bottom", fontsize=9)
    ax.legend()
    ax.grid(axis="y", alpha=0.3)
    fig.tight_layout()
    fig.savefig(FIG / "e2_latency.png", dpi=160)
    plt.close(fig)


# ---------------- E3 ----------------
def fig_e3():
    synthetic = not (RES / "e3_detection.csv").exists()
    name = "e3_synthetic" if synthetic else "e3_detection"
    rows = read_csv(name + ".csv")
    names = [r["distortion"] for r in rows]
    mmd = [float(r["mmd2"]) for r in rows]
    pval = [float(r["p_value"]) for r in rows]

    fig, ax = plt.subplots(figsize=(6.5, 4))
    colors = [TEAL if p < 0.05 else ORANGE for p in pval]
    bars = ax.bar(names, mmd, color=colors)
    for b, v, p in zip(bars, mmd, pval):
        ax.text(b.get_x() + b.get_width() / 2, v, f"p={p:.3f}",
                ha="center", va="bottom", fontsize=9)
    ax.axhline(0, color="black", linewidth=0.8)
    ax.set_ylabel("MMD²")
    ax.set_title(("E3 合成数据  " if synthetic else "E3  ") + "行为层检出：MMD² 与 p 值（绿=检出，橙=未检出）")
    ax.grid(axis="y", alpha=0.3)
    fig.tight_layout()
    fig.savefig(FIG / (name + ".png"), dpi=160)
    plt.close(fig)


# ---------------- E4 ----------------
def fig_e4():
    rows = read_csv("e4_attack.csv")
    names = [r["attack"] for r in rows]
    blocked = [1 if r["blocked"].lower() in ("true", "1") else 0 for r in rows]

    fig, ax = plt.subplots(figsize=(7, 3.6))
    ax.barh(names, blocked, color=[TEAL if b else ORANGE for b in blocked])
    ax.set_xlim(0, 1.2)
    ax.set_xlabel("是否被拦截（1=是）")
    ax.set_title("E4  六类攻击的拦截结果")
    for i, b in enumerate(blocked):
        ax.text(b + 0.02, i, "拦截" if b else "未拦截", va="center", fontsize=9)
    fig.tight_layout()
    fig.savefig(FIG / "e4_attack.png", dpi=160)
    plt.close(fig)


# ---------------- E5 ----------------
def fig_e5():
    data = json.loads((RES / "e5_dispute.json").read_text(encoding="utf-8"))
    cases = [("normal", "正常流程"), ("cheat", "作弊被发现"), ("false_alarm", "误报")]
    fig, ax = plt.subplots(figsize=(7, 3.6))
    for i, (key, label) in enumerate(cases):
        steps = data.get(key, [])
        total = max((s["t_ms"] for s in steps), default=0)
        ax.barh(label, total, color=NAVY if key == "normal" else
                (ORANGE if key == "cheat" else TEAL))
        ax.text(total, i, f"{total:.0f} ms", va="center", fontsize=9)
    ax.set_xlabel("端到端耗时 (ms)")
    ax.set_title("E5  三种争议流程的端到端耗时")
    fig.tight_layout()
    fig.savefig(FIG / "e5_dispute.png", dpi=160)
    plt.close(fig)


if __name__ == "__main__":
    for plot in (fig_e1, fig_e2, fig_e3, fig_e4, fig_e5):
        plot()
    print("图表已生成：", FIG)
    for p in sorted(FIG.glob("*.png")):
        print(" ", p.name)
