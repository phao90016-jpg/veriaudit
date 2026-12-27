"""Generate plots only from v2 measurements."""
import csv
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

RES = Path(__file__).resolve().parents[1]/"results"
FIG = RES/"figures"
FIG.mkdir(exist_ok=True)
navy, teal, gold = "#183450", "#007C78", "#C55929"


def rows(path):
    with (RES/path).open(encoding="utf8") as f:
        return list(csv.DictReader(f))


def panel(title, ylabel):
    fig, ax = plt.subplots(figsize=(8,4.3),layout="constrained")
    ax.set_title(title,loc="left",weight="bold",color=navy,pad=14)
    ax.set_ylabel(ylabel)
    ax.spines[["top","right"]].set_visible(False)
    ax.set_axisbelow(True)
    ax.grid(axis="y",alpha=.18)
    return ax


def save(name):
    plt.savefig(FIG/(name+".png"),dpi=170)
    plt.close()


gas = rows("e1_gas.csv")
ax = panel("E1   Cost per record by batch size","Gas per record · log scale")
for key,label,color in [("anchor","Root only",gold),("base","Request + evidence + verification",navy),
                        ("full","Same path + anchor + inclusion",teal)]:
    ax.plot([r["n"] for r in gas],[int(r[key])/int(r["n"]) for r in gas],marker="o",label=label,color=color)
ax.set_yscale("log")
ax.legend(frameon=False)
save("e1_gas")

ax = panel("E2   Time to verification on local Hardhat","Milliseconds")
for i,r in enumerate(rows("e2_latency.csv")):
    bars = ax.bar([j+i*.37 for j in range(3)],[float(r[k+"_ms"]) for k in ("p50","p95","p99")],
                  width=.35,label="Queue size "+r["size"],color=[navy,teal][i])
    ax.bar_label(bars,fmt="%.1f",padding=2)
ax.set_xticks([.185,1.185,2.185],["p50","p95","p99"])
ax.margins(y=.15)
ax.legend(frameon=False)
save("e2_latency")

if (RES/"real/e3_detection.csv").exists():
    ax = panel("E3   Effect by trial with 95% prompt bootstrap intervals","Mean within-prompt MMD²")
    data = rows("real/e3_detection.csv")
    kinds = list(dict.fromkeys(r["kind"] for r in data))
    for r in data:
        v = float(r["mmd2"])
        ax.errorbar(kinds.index(r["kind"])+.14*(int(r["trial"])-1),v,
                    yerr=[[v-float(r["low"])],[float(r["high"])-v]],fmt="o",capsize=4,color=teal)
    ax.axhline(0,color=navy,lw=1)
    ax.set_xticks(range(len(kinds)),kinds)
    save("e3_detection")

data = rows("e4_attack.csv")
ax = panel("E4   Expected rejections by caller","Checks passed")
roles = sorted({r["role"] for r in data})
ax.bar_label(ax.bar(roles,[sum(r["role"]==role and r["actual"]=="reverted: "+r["expected"]
                               for r in data) for role in roles],color=teal))
ax.margins(y=.15)
save("e4_attack")

data = json.loads((RES/"e5_dispute.json").read_text())
ax = panel("E5   Settlement credits including returned challenge bond","ETH")
ax.bar_label(ax.bar(["Verified","False alarm\nProvider","Expired","Fault\nChallenger"],
                    [int(r.get("payout",0))/1e18 for r in data],color=[navy,teal,navy,gold]))
ax.margins(y=.15)
save("e5_dispute")
