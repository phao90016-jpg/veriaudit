# -*- coding: utf-8 -*-
"""真实 Qwen3-0.6B 聊天与局部张量提取。

输出两种结果：
  --inspect  只读取第 0 层 MLP gate_proj 的左上 8×8 实际权重；
  --message  运行真实 Qwen3-0.6B 生成聊天回复，并通过 forward hook 捕获
             该层实际输入激活的前 8 维，供局部有限域 ZK 证明使用。

证明范围严格限定为该 8×8 权重子块与 8 维激活切片的矩阵乘法，
不覆盖完整 gate_proj、28 层 Transformer 或最终聊天回复。
"""

import argparse
import glob
import json
import os
import sys
import time
from pathlib import Path


BASE = Path(__file__).resolve().parent.parent
DEFAULT_MODEL = BASE / "models" / "Qwen3-0.6B"
WEIGHT_KEY = "model.layers.0.mlp.gate_proj.weight"
SLICE_ROWS = 8
SLICE_COLS = 8
WEIGHT_SCALE = 1 << 20
INPUT_SCALE = 1 << 12
TOKEN_LIMIT = 100
MAX_NEW_TOKENS = 24
RESULT_PREFIX = "QWEN_RESULT="


def configure_utf8_stdio():
    """Keep the JSON protocol identical regardless of Windows code pages."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="backslashreplace")


def resolve_model_path(model_path):
    candidates = [
        Path(model_path),
        Path(os.environ.get("QWEN_MODEL_PATH", DEFAULT_MODEL)),
        DEFAULT_MODEL,
    ]
    for candidate in candidates:
        if (candidate / "config.json").exists():
            return candidate.resolve()
    raise FileNotFoundError(
        "未找到 Qwen3-0.6B。请先运行 npm run model:download，"
        f"预期目录为 {DEFAULT_MODEL}"
    )


def find_weight_file(model_dir):
    index_file = model_dir / "model.safetensors.index.json"
    if index_file.exists():
        index = json.loads(index_file.read_text(encoding="utf-8"))
        shard = index.get("weight_map", {}).get(WEIGHT_KEY)
        if shard:
            candidate = model_dir / shard
            if candidate.exists():
                return candidate
    for pattern in ["*.safetensors", "**/*.safetensors"]:
        for filename in glob.glob(str(model_dir / pattern), recursive=True):
            candidate = Path(filename)
            try:
                from safetensors import safe_open

                with safe_open(candidate, framework="pt", device="cpu") as handle:
                    if WEIGHT_KEY in handle.keys():
                        return candidate
            except Exception:
                continue
    raise FileNotFoundError(f"未找到权重张量 {WEIGHT_KEY}")


def inspect_qwen_slice(model_path):
    model_dir = resolve_model_path(model_path)
    weight_file = find_weight_file(model_dir)
    from safetensors import safe_open

    with safe_open(weight_file, framework="pt", device="cpu") as handle:
        full_shape = list(handle.get_slice(WEIGHT_KEY).get_shape())
        tensor = handle.get_slice(WEIGHT_KEY)[:SLICE_ROWS, :SLICE_COLS]
        weights = [
            [int(round(float(value) * WEIGHT_SCALE)) for value in row]
            for row in tensor.to("cpu").float().tolist()
        ]
    return {
        "modelPath": str(model_dir),
        "weightFile": weight_file.name,
        "weightKey": WEIGHT_KEY,
        "fullTensorShape": full_shape,
        "slice": {"rows": [0, SLICE_ROWS], "cols": [0, SLICE_COLS]},
        "quantization": {
            "weightScale": WEIGHT_SCALE,
            "inputScale": INPUT_SCALE,
            "description": "round(float * scale)，随后进入 secp256k1 标量域",
        },
        "weights": weights,
    }


def generate_with_local_slice(model_path, message):
    model_dir = resolve_model_path(model_path)
    spec = inspect_qwen_slice(model_dir)
    started = time.time()

    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(
        model_dir,
        local_files_only=True,
        trust_remote_code=True,
    )
    model = AutoModelForCausalLM.from_pretrained(
        model_dir,
        local_files_only=True,
        trust_remote_code=True,
        dtype=torch.float16,
        device_map="auto",
        low_cpu_mem_usage=True,
        attn_implementation="sdpa",
    )
    model.eval()

    raw_ids = tokenizer.encode(str(message), add_special_tokens=False)
    used_ids = raw_ids[:TOKEN_LIMIT]
    truncated = len(raw_ids) > TOKEN_LIMIT
    truncated_text = tokenizer.decode(used_ids, skip_special_tokens=True)
    messages = [{"role": "user", "content": truncated_text}]
    try:
        prompt = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
            enable_thinking=False,
        )
    except TypeError:
        prompt = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
        )

    encoded = tokenizer(prompt, return_tensors="pt", add_special_tokens=False)
    input_device = next(model.parameters()).device
    encoded = {key: value.to(input_device) for key, value in encoded.items()}

    captured = {}

    def capture_first_gate_input(_module, args):
        if captured or not args:
            return
        hidden = args[0].detach()
        # hidden: [batch, sequence, hidden_size]；取首请求的首 token 前 8 维。
        captured["hidden"] = hidden[0, 0, :SLICE_COLS].to("cpu", dtype=torch.float32)

    handle = model.model.layers[0].mlp.gate_proj.register_forward_pre_hook(
        capture_first_gate_input
    )
    try:
        with torch.inference_mode():
            output_ids = model.generate(
                **encoded,
                max_new_tokens=MAX_NEW_TOKENS,
                do_sample=False,
                temperature=None,
                top_p=None,
                top_k=None,
                pad_token_id=tokenizer.eos_token_id,
            )
    finally:
        handle.remove()

    if "hidden" not in captured:
        raise RuntimeError("forward hook 未捕获到 gate_proj 输入")
    input_slice = [
        int(round(float(value) * INPUT_SCALE))
        for value in captured["hidden"].tolist()
    ]
    generated = output_ids[0, encoded["input_ids"].shape[1] :]
    response = tokenizer.decode(generated, skip_special_tokens=True).strip()
    return {
        **spec,
        "message": str(message),
        "usedMessage": truncated_text,
        "originalTokenCount": len(raw_ids),
        "usedTokenCount": len(used_ids),
        "tokenLimit": TOKEN_LIMIT,
        "truncated": truncated,
        "inputSlice": input_slice,
        "response": response,
        "generatedTokenCount": int(generated.shape[0]),
        "device": str(input_device),
        "elapsedSeconds": round(time.time() - started, 3),
    }


def main():
    configure_utf8_stdio()
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default=str(DEFAULT_MODEL))
    parser.add_argument("--inspect", action="store_true")
    parser.add_argument("--message")
    args = parser.parse_args()
    try:
        if args.inspect:
            result = {"ok": True, "mode": "inspect", **inspect_qwen_slice(args.model)}
        elif args.message is not None:
            result = {
                "ok": True,
                "mode": "chat",
                **generate_with_local_slice(args.model, args.message),
            }
        else:
            raise ValueError("必须指定 --inspect 或 --message")
        # ASCII escapes make the transport independent of console encoding.
        print(RESULT_PREFIX + json.dumps(result, ensure_ascii=True))
    except Exception as exc:
        print(
            RESULT_PREFIX
            + json.dumps(
                {"ok": False, "error": str(exc)},
                ensure_ascii=True,
            )
        )
        raise


if __name__ == "__main__":
    main()
