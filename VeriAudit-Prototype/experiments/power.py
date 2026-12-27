"""Exploratory resampling of paired prompt pools, never a prospective power guarantee."""
import csv
import json
from collections import defaultdict
import numpy as np
from e3_detection import PROMPTS, ROOT, block


def main():
    folder = ROOT/"results"/"real"
    pools = defaultdict(list)
    for line in (folder/"samples.jsonl").read_text(encoding="utf8").splitlines():
        row = json.loads(line)
        pools[row["kind"], row["prompt"]].extend(row["outputs"])
    rng = np.random.default_rng(42)
    kinds = sorted({k for k,_ in pools} - {"reference"})
    runs = 100
    rows = []
    for kind in kinds:
        for n in [5,10]:
            hits = 0
            for _ in range(runs):
                stats = np.mean([block(*[rng.choice(pools[k,p],n,replace=False).tolist()
                                      for k in ("reference",kind)],rng,499)
                                 for p in PROMPTS],axis=0)
                hits += (1+np.sum(stats[1:]>=stats[0]-1e-12))*len(kinds)/500 < .05
            rows.append(dict(kind=kind,n=n*len(PROMPTS),runs=runs,rejections=hits,rate=hits/runs))
    with (folder/"power.csv").open("w",newline="") as f:
        writer = csv.DictWriter(f,fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()
