import json
import subprocess
import sys
import platform
from datetime import datetime, timezone
from pathlib import Path
from importlib.metadata import version

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.hash_model import manifest


def metadata(args, prompts):
    return dict(command=sys.argv, utc=datetime.now(timezone.utc).isoformat(),
                python=sys.version, platform=platform.platform(), prompts=prompts,
                git=subprocess.getoutput("git rev-parse HEAD"), dirty=bool(subprocess.getoutput("git status --short")),
                packages={k: version(k) for k in (["numpy"] if args.demo else ["numpy","torch","transformers"])},
                options=vars(args), model=manifest(args.model) if args.model else None,
                swap=manifest(args.swap_model) if args.swap_model else None)
