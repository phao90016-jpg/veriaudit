# -*- coding: utf-8 -*-
"""E3 失真构造：把同一个基座模型变成几种「行为不同」的服务

四种失真：
  template  改系统提示（模板替换）
  quantize  int8 动态量化 Linear 层（CPU 可跑）
  swap      换成另一个模型（需 --swap-model 指定路径）
  sample    改采样参数（温度/采样策略）

用法：
  python e3_distort.py --base "C:/.../模型文件" --distortion template --prompts 5
"""
import argparse
import torch

DISTORTIONS = ["template", "quantize", "swap", "sample"]

DEFAULT_SYSTEM = None
TEMPLATE_SYSTEM = "你是一个只回答一句话的助手，不要展开解释。"


def load_model(path):
    from transformers import AutoTokenizer, AutoModelForCausalLM
    tok = AutoTokenizer.from_pretrained(path)
    model = AutoModelForCausalLM.from_pretrained(path, torch_dtype=torch.float32)
    model.eval()
    return tok, model


def quantize_model(model):
    """int8 动态量化：只量化 Linear 层，CPU 可跑"""
    import torch.ao.quantization as tq
    return tq.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8)


def make_sampler(base_path, distortion=None, swap_path=None):
    """返回一个 sample(prompts, n_per_prompt, max_new_tokens, seed) 函数"""
    torch.set_num_threads(6)
    tok, model = load_model(swap_path if distortion == "swap" else base_path)

    if distortion == "quantize":
        model = quantize_model(model)
    elif distortion == "swap":
        if not swap_path:
            raise ValueError("swap 失真需要指定 --swap-model")


    def sample(prompts, n_per_prompt=5, max_new_tokens=24, seed=0):
        torch.manual_seed(seed)
        prompts_text = []
        for p in prompts:
            msgs = []
            if distortion == "template":
                msgs.append({"role": "system", "content": TEMPLATE_SYSTEM})
            msgs.append({"role": "user", "content": p})
            try:
                prompt = tok.apply_chat_template(
                    msgs, tokenize=False, add_generation_prompt=True,
                    enable_thinking=False)
            except TypeError:
                prompt = tok.apply_chat_template(
                    msgs, tokenize=False, add_generation_prompt=True)
            prompts_text.extend([prompt]*n_per_prompt)
        tok.padding_side = "left"
        if tok.pad_token is None:
            tok.pad_token = tok.eos_token
        out = []
        for start in range(0,len(prompts_text),50):
            ids = tok(prompts_text[start:start+50], padding=True, return_tensors="pt")
            with torch.inference_mode():
                gen = model.generate(**ids, max_new_tokens=max_new_tokens, do_sample=True,
                                     temperature=1.2 if distortion=="sample" else 0.7,
                                     top_p=0.95 if distortion=="sample" else 0.9)
            out.extend(tok.batch_decode(gen[:,ids.input_ids.shape[1]:],skip_special_tokens=True))
        return out

    return sample
if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--distortion", choices=DISTORTIONS + ["none"], default="none")
    ap.add_argument("--swap-model", default=None)
    ap.add_argument("--prompts", type=int, default=3)
    ap.add_argument("--n-per-prompt", type=int, default=2)
    ap.add_argument("--max-new-tokens", type=int, default=16)
    args = ap.parse_args()

    prompts = [
        "用一句话解释什么是哈希。",
        "区块链为什么能防篡改？",
        "什么是零知识证明？",
        "模型权重文件为什么需要校验？",
        "简单说说什么是数字签名。",
    ][:args.prompts]

    fn = make_sampler(args.base,
                      None if args.distortion == "none" else args.distortion,
                      args.swap_model)
    for s in fn(prompts, args.n_per_prompt, args.max_new_tokens):
        print("-", s)
