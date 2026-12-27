"""Local Qwen3-0.6B inference for the VeriAudit prototype.

JSON goes in on stdin; JSON comes out on stdout. This script only runs when a
Python interpreter with torch + transformers is available. It is intentionally
kept separate from the Hardhat/Node process.
"""
import argparse
import json
import os
import sys
import time

parser = argparse.ArgumentParser()
parser.add_argument("--model-dir", default=os.path.join(os.path.dirname(__file__), "..", "..", "模型文件"))
args = parser.parse_args()

query = json.load(sys.stdin)
model_dir = os.path.abspath(query.get("modelDir") or args.model_dir)
if not os.path.isdir(model_dir):
    raise SystemExit(f"模型目录不存在：{model_dir}")

import torch  # noqa: E402
from transformers import AutoModelForCausalLM, AutoTokenizer  # noqa: E402

started = time.time()
load_started = time.time()
tokenizer = AutoTokenizer.from_pretrained(model_dir, trust_remote_code=False)
model = AutoModelForCausalLM.from_pretrained(
    model_dir,
    dtype=torch.float32,
    low_cpu_mem_usage=True,
    trust_remote_code=False,
)
model.eval()
load_seconds = time.time() - load_started

system = query.get("system", "你是 VeriAudit 的教学演示助手。")
user = query.get("user", "")
messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
try:
    prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)
except TypeError:
    prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
inputs = tokenizer(prompt, return_tensors="pt")
max_new_tokens = max(1, min(int(query.get("maxNewTokens", 64)), 256))
temperature = float(query.get("temperature", 0.2))
top_p = float(query.get("topP", 0.9))
seed = int(query.get("seed", 42))
torch.manual_seed(seed)

generate_started = time.time()
with torch.no_grad():
    generated = model.generate(
        **inputs,
        max_new_tokens=max_new_tokens,
        do_sample=temperature > 0,
        temperature=max(temperature, 0.01),
        top_p=max(0.01, min(1.0, top_p)),
        pad_token_id=tokenizer.eos_token_id,
    )
generation_seconds = time.time() - generate_started
text = tokenizer.decode(generated[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()

print(json.dumps({
    "output": text,
    "model": "qwen3-0.6b",
    "source": "local_qwen3",
    "device": "cpu",
    "loadSeconds": round(load_seconds, 2),
    "generationSeconds": round(generation_seconds, 2),
    "totalSeconds": round(time.time() - started, 2),
    "maxNewTokens": max_new_tokens,
    "temperature": temperature,
    "topP": top_p,
    "seed": seed,
}, ensure_ascii=False))
