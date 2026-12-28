# -*- coding: utf-8 -*-
"""下载 Qwen3-0.6B 到项目 models 目录。"""

import argparse
from pathlib import Path


BASE = Path(__file__).resolve().parent.parent
DEFAULT_DIR = BASE / "models" / "Qwen3-0.6B"
MODEL_ID = "Qwen/Qwen3-0.6B"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--local-dir", type=Path, default=DEFAULT_DIR)
    args = parser.parse_args()
    args.local_dir.mkdir(parents=True, exist_ok=True)

    errors = []
    try:
        from modelscope import snapshot_download

        result = snapshot_download(
            MODEL_ID,
            local_dir=str(args.local_dir),
        )
        print(f"ModelScope 下载完成: {result}")
        return
    except Exception as exc:
        errors.append(f"ModelScope: {exc}")

    try:
        from huggingface_hub import snapshot_download

        result = snapshot_download(
            repo_id=MODEL_ID,
            local_dir=str(args.local_dir),
        )
        print(f"Hugging Face 下载完成: {result}")
        return
    except Exception as exc:
        errors.append(f"Hugging Face: {exc}")

    raise SystemExit(
        "模型下载失败。请在可联网终端重试，或手动将 Qwen3-0.6B 放到 "
        f"{args.local_dir}。\n" + "\n".join(errors)
    )


if __name__ == "__main__":
    main()
