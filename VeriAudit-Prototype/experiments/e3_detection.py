"""Prompt-stratified two-sample test on character trigram similarity."""
import argparse
import csv
import json
import numpy as np
from common import ROOT, metadata

PROMPTS = ["解释哈希函数", "介绍共识机制", "如何验证签名", "什么是智能合约", "简述数据隐私",
           "描述区块结构", "介绍机器学习", "什么是推理", "解释采样", "简述模型量化"]


def block(x, y, rng, perms):
    n = len(x)
    grams = [{s[i:i+3] for i in range(max(1, len(s)-2))} for s in x+y]
    k = np.array([[len(a & b)/len(a | b) for a in grams] for b in grams])
    np.fill_diagonal(k, 0)
    signs = np.tile(np.repeat([1., -1.], n), (perms+1, 1))
    rng.permuted(signs[1:], axis=1, out=signs[1:])
    within = (np.sum((signs @ k)*signs, axis=1)+k.sum())/2
    return within/(n*(n-1)) - (k.sum()-within)/n**2


def test(x, y, seed, perms):
    rng = np.random.default_rng(seed)
    scores = np.array([block(list(a), list(b), rng, perms) for a,b in zip(x,y)])
    stats = scores.mean(axis=0)
    ci = np.quantile(rng.choice(scores[:,0], (2000,len(scores))).mean(axis=1), [.025,.975])
    return dict(mmd2=stats[0], low=ci[0], high=ci[1],
                p=(1+int(sum(stats[1:] >= stats[0]-1e-12)))/(perms+1))


def main():
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--demo", action="store_true")
    mode.add_argument("--model")
    ap.add_argument("--swap-model")
    ap.add_argument("--perms", type=int, default=1999)
    ap.add_argument("--seeds", type=int, default=3)
    ap.add_argument("--n", type=int, default=10)
    ap.add_argument("--tokens", type=int, default=16)
    args = ap.parse_args()
    if min(args.seeds,args.tokens,args.perms)<1 or args.n<2 or (args.demo and args.swap_model):
        ap.error("invalid sampling options")
    folder = ROOT/"results"/("demo" if args.demo else "real")
    folder.mkdir(exist_ok=True)
    meta = metadata(args, PROMPTS)
    if args.swap_model and meta["swap"]["root"] == meta["model"]["root"]:
        ap.error("identical swap model")
    kinds = ["reference","control","template","sample","quantize"]
    if args.swap_model or args.demo:
        kinds.append("swap")
    meta.update(conditions=kinds, complete=False)
    run = folder/"run_manifest.json"
    run.write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf8")
    data = {}
    with (folder/"samples.jsonl").open("w",encoding="utf8") as f:
        for i, kind in enumerate(kinds):
            print(kind,flush=True)
            if not args.demo:
                from e3_distort import make_sampler
                sample = make_sampler(args.model,kind,args.swap_model)
            for trial in range(args.seeds):
                seed = 100*trial+i
                if args.demo:
                    prefix = "base" if i<2 else kind
                    texts = [prefix+str(j) for j in np.random.default_rng(seed).integers(10,size=len(PROMPTS)*args.n)]
                else:
                    texts = sample(PROMPTS,args.n,args.tokens,seed)
                arr = np.array(texts).reshape(len(PROMPTS),args.n)
                data[kind,trial] = arr
                for prompt, group in zip(PROMPTS, arr):
                    f.write(json.dumps(dict(seed=seed,kind=kind,prompt=prompt,outputs=group.tolist()),ensure_ascii=False)+"\n")
                f.flush()
            if not args.demo:
                del sample
    rows = []
    for kind in kinds[1:]:
        group = []
        for t in range(args.seeds):
            result = test(data["reference",t],data[kind,t],t,args.perms)
            adj = min(1,result["p"]*(len(kinds)-1))
            group.append(dict(kind=kind,trial=t,n=args.n*len(PROMPTS),**result,p_adj=adj,detected=adj<.05))
        rate = sum(row["detected"] for row in group)/len(group)
        for row in group:
            row["FPR" if kind=="control" else "TPR"] = rate
        rows.extend(group)
    with (folder/"e3_detection.csv").open("w",newline="") as f:
        writer = csv.DictWriter(f,fieldnames=list(rows[0])+["TPR"])
        writer.writeheader()
        writer.writerows(rows)
    meta["complete"] = True
    run.write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding="utf8")


if __name__ == "__main__":
    main()
