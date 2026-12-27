# -*- coding: utf-8 -*-
"""模型后端：Stub（确定性、CI 用）与 HuggingFace 真实模型（L2 可选）。

接口统一为：
    sample(prompts, n_per_prompt=5, max_new_tokens=24, seed=0) -> {prompt: [text, ...]}
"""
from __future__ import annotations

import hashlib
import random
from typing import Sequence


AUDIT_PROMPTS = [
    "用一句话解释什么是哈希。",
    "区块链为什么能防篡改？",
    "什么是零知识证明？",
    "模型权重文件为什么需要校验？",
    "简单说说什么是数字签名。",
]

TEMPLATE_SYSTEM = "你是一个只回答一句话的助手，不要展开解释。"
TEMPLATE_PREFIX = "根据系统设定，"


# ---------------------------------------------------------------------------
# Stub 响应库：同一主题、不同“模型风格”。
# A = 对外宣称的 Qwen3-0.6B；B = 被掉包后的另一个模型（风格明显不同但同样在答题）。
# 这样 MMD 测到的是分布/措辞差异，而不是“A 切题、B 离题”的玩具差异。
# ---------------------------------------------------------------------------
STUB_BANK = {
    "A": [
        [
            "哈希是一种把任意长度的输入映射为固定长度输出的单向函数，常用于校验数据完整性。",
            "哈希函数能把任意数据压缩成固定长度的摘要，输入稍有变化输出就会完全不同。",
            "哈希本质上是一种密码学工具，它把任意消息映射为固定长度的指纹，且难以反推。",
            "哈希就是给数据算出一个固定长度的指纹，可以用来比对内容是否被改动。",
            "从密码学角度看，哈希是一种单向映射，相同输入得到相同输出，不同输入几乎不会碰撞。",
            "哈希算法接收任意长度的消息，输出定长的摘要值，用于完整性校验和唯一标识。",
        ],
        [
            "区块链把每个区块的哈希指向前一个区块，一旦改动历史数据，后续所有区块的哈希都会失配。",
            "因为区块之间通过哈希链相连，修改任一区块都会改变它的哈希，让整条链无法通过校验。",
            "区块链使用哈希链和分布式共识，任何篡改都会导致哈希不一致，从而被网络中的节点发现。",
            "每个区块都记录前一个区块的哈希值，篡改一个区块就必须重算后面所有区块，成本极高。",
            "区块链的防篡改来自哈希指针、共识机制和副本冗余，改一笔账需要同时骗过大多数节点。",
            "区块通过密码学哈希首尾相接，再配合工作量证明或权益证明，使历史记录极难被单方面改写。",
        ],
        [
            "零知识证明允许证明者在不透露秘密内容的情况下，向验证者证明某个命题为真。",
            "零知识证明是一种密码学协议，证明者能让对方相信自己知道某个答案，却不泄露答案本身。",
            "零知识证明的核心是：证明者只给出一个可验证的证明，验证者能确认事实，却学不到额外信息。",
            "它让一方在不暴露私有数据的前提下证明自己满足某种条件，例如证明知道密码而不说出密码。",
            "零知识证明通过交互或非交互协议，在隐藏证据的同时让验证者确信结论成立。",
            "在零知识证明中，证明的完备性、可靠性和零知识性分别保证真命题可证、假命题难骗过验证者、以及不泄露额外信息。",
        ],
        [
            "模型权重文件是推理计算的依据，校验哈希可以确认部署的权重与登记版本完全一致。",
            "因为权重一旦被替换或量化，模型行为就会改变，所以需要用哈希核对文件的完整性。",
            "校验权重文件能防止服务商在部署时替换模型，确保实际运行的参数与声明版本对应。",
            "模型权重文件很大，下载和传输过程中可能损坏或被替换，哈希校验可以验证它们没有变化。",
            "权重文件的哈希是模型身份的静态指纹，用来确认磁盘上的参数就是发布者登记的那一份。",
            "对权重和清单计算规范化哈希，可以在模型登记与部署之间建立可复核的绑定关系。",
        ],
        [
            "数字签名是用私钥对消息摘要进行签名，任何人都能用公钥验证签名者身份和消息完整性。",
            "数字签名通过非对称加密实现，只有持有私钥的人能生成签名，其他人可以验证但不能伪造。",
            "数字签名把消息和签名者身份绑定起来，既能证明消息来源，也能发现内容是否被改动。",
            "简单说，数字签名就是用自己的私钥给数据盖章，别人用公钥验章，确认数据和发送者都没被冒充。",
            "数字签名依赖公钥密码学，签名者用私钥签署摘要，验证者用公钥确认签名有效且消息未变。",
            "数字签名方案通常由密钥生成、签名和验证三个算法组成，安全性依赖私钥保密与哈希抗碰撞。",
        ],
    ],
    "B": [
        [
            "简单说，哈希就是把一段数据变成一串固定长度的字符，像给文件按个指纹。",
            "哈希其实就是一个计算器，输入什么就输出固定长度的值，变大变小都不影响长度。",
            "我的理解是，哈希就是数据的摘要，拿来做比较很方便，差不多就是给内容算个编号。",
            "哈希可以理解成把任何内容压成一小段字符串，内容不一样，结果一般也不一样。",
            "哈希就是把信息放进一个公式里算，算出来一串数，用来看看东西有没有变过。",
            "你可以把哈希想成一个搅拌机，丢进去什么都能打出一小杯，但倒不回去原来的东西。",
        ],
        [
            "区块链防篡改主要是靠大家一起记账，谁想改就得改很多台电脑，基本改不动。",
            "因为每个区块都把前一个区块的结果带上，改了前面后面就对不上了，所以很难作弊。",
            "简单讲，区块链上的数据是很多节点一起保存的，一个人偷偷改了也没用，别人会不认。",
            "区块链里面一块接一块，改一块就要重新算后面所有块，而且还得让大多数人同意。",
            "它用了哈希和共识，区块连在一起，想改账本就要骗过网络里的大部分节点，成本很高。",
            "反正就是大家手里都有一份账本，谁改了一处，别人的账本对不上就不认你的。",
        ],
        [
            "零知识证明就是我想让你相信我知道一个秘密，但我不用把秘密告诉你。",
            "简单说，零知识证明是一种方法，能证明某件事是真的，但不说出具体原因。",
            "它的意思大概是，一个人可以证明自己知道答案，又不会把答案泄露出去。",
            "零知识证明就是让验证的人相信结论，同时什么都问不出来，像证明会开锁但不用给钥匙。",
            "可以理解成一种密码学小技巧，证明者只说结论是真的，不透露中间的隐私信息。",
            "说白了就是我让你信我，但我什么证据都不给你看，你最后还真的信了。",
        ],
        [
            "权重文件是模型的本体，下载下来要看看有没有坏，哈希就是用来检查这个的。",
            "模型文件很大，如果被人换了，回答就会不一样，所以要用哈希对一下版本。",
            "校验权重文件就是为了确认装上去的模型没被调包，跟登记的那个是同一个东西。",
            "权重文件关系到模型跑出来的结果，算一下哈希就知道文件有没有被动过。",
            "模型权重需要校验，因为文件可能传错或者被替换，哈希可以当个指纹来核对。",
            "反正就是看看文件是不是原来那个，别下载到一半坏了或者被人偷换了。",
        ],
        [
            "数字签名就是用私钥给东西盖个章，别人用公钥看看章是不是真的。",
            "简单说，数字签名能证明这段话确实是你发的，而且中间没被别人改过。",
            "签名就是用只有自己知道的钥匙给消息做个标记，别人能验证但不能假冒。",
            "数字签名像现实里签字，只不过它是用密码学方法做的，还能检查内容有没有变。",
            "它是公钥密码学的一种用法，发消息的人用私钥签名，收消息的人用公钥验一下。",
            "你可以当成电子版的签字画押，别人没法冒充你，改了内容也能看出来。",
        ],
    ],
}


def _prompt_index(prompt: str) -> int:
    try:
        return AUDIT_PROMPTS.index(prompt)
    except ValueError:
        # 未登记 prompt：用哈希稳定映射到题库，仍可采样
        h = int(hashlib.sha256(prompt.encode("utf-8")).hexdigest(), 16)
        return h % len(AUDIT_PROMPTS)


class StubBackend:
    """确定性响应库；用于 CI 与快速验收，不依赖 torch/网络。"""

    def __init__(self, profile: str = "A", distortion: str | None = None):
        if profile not in STUB_BANK:
            raise ValueError(profile)
        if distortion not in (None, "template", "quantize", "swap"):
            raise ValueError(distortion)
        self.profile = profile
        self.distortion = distortion
        self.name = f"stub:{profile}:{distortion or 'none'}"

    def sample(self, prompts: Sequence[str], n_per_prompt: int = 5,
               max_new_tokens: int = 24, seed: int = 0) -> dict[str, list[str]]:
        rng = random.Random(seed)
        out: dict[str, list[str]] = {}
        for prompt in prompts:
            bank = STUB_BANK[self.profile][_prompt_index(prompt)]
            samples = []
            for _ in range(n_per_prompt):
                s = rng.choice(bank)
                if self.distortion == "template":
                    # 隐藏系统提示要求“只回答一句话，不要展开解释”：
                    # 输出被压成首句并带固定模板前缀，模拟真实模型被改模板后的分布变化。
                    s = TEMPLATE_PREFIX + s.split("，")[0].rstrip("。") + "。"
                elif self.distortion == "quantize" and rng.random() < 0.2:
                    s = s[:-1] + "啊"
                samples.append(s)
            out[prompt] = samples
        return out


def model_root_for_files(files: Sequence[tuple[str, bytes | str]]) -> str:
    """真实模型目录的规范化根：对 (相对路径, 文件 sha256) 排序后取 sha256。"""
    lines = []
    for rel, data in sorted(files, key=lambda x: x[0]):
        if isinstance(data, str):
            data = data.encode("utf-8")
        lines.append(f"{rel}:{hashlib.sha256(data).hexdigest()}")
    return "0x" + hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()


class HFBackend:
    """真实 HuggingFace 模型后端（可选，L2 用）。

    - profile A：模型路径 A
    - distortion="swap": 使用 swap_path（真正的另一个模型）
    - distortion="template": A + 隐藏系统提示
    - distortion="quantize": A 做 int8 动态量化（CPU）
    """

    def __init__(self, model_path: str, distortion: str | None = None,
                 swap_path: str | None = None, max_new_tokens: int = 24):
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self.torch = torch
        self.distortion = distortion
        self.max_new_tokens = max_new_tokens
        self.model_path = swap_path if distortion == "swap" else model_path
        self.tok = AutoTokenizer.from_pretrained(self.model_path)
        try:
            self.model = AutoModelForCausalLM.from_pretrained(
                self.model_path, dtype=torch.float32)
        except TypeError:  # 兼容较旧 transformers
            self.model = AutoModelForCausalLM.from_pretrained(
                self.model_path, torch_dtype=torch.float32)
        self.model.eval()
        if distortion == "quantize":
            import torch.ao.quantization as tq
            if getattr(torch.backends.quantized, "supported_engines", None):
                engines = torch.backends.quantized.supported_engines
                if "qnnpack" in engines:
                    torch.backends.quantized.engine = "qnnpack"
            self.model = tq.quantize_dynamic(
                self.model, {torch.nn.Linear}, dtype=torch.qint8)
            self.model.eval()
        self.name = f"hf:{self.model_path}:{distortion or 'none'}"

    def sample(self, prompts: Sequence[str], n_per_prompt: int = 5,
               max_new_tokens: int | None = None, seed: int = 0) -> dict[str, list[str]]:
        torch = self.torch
        max_tokens = max_new_tokens or self.max_new_tokens
        torch.manual_seed(seed)
        out: dict[str, list[str]] = {}
        for prompt in prompts:
            msgs = []
            if self.distortion == "template":
                msgs.append({"role": "system", "content": TEMPLATE_SYSTEM})
            msgs.append({"role": "user", "content": prompt})
            try:
                text = self.tok.apply_chat_template(
                    msgs, tokenize=False, add_generation_prompt=True,
                    enable_thinking=False)
            except (TypeError, ValueError):
                text = self.tok.apply_chat_template(
                    msgs, tokenize=False, add_generation_prompt=True)
            ids = self.tok(text, return_tensors="pt")
            samples = []
            for _ in range(n_per_prompt):
                with torch.inference_mode():
                    gen = self.model.generate(
                        **ids, max_new_tokens=max_tokens, do_sample=True,
                        temperature=0.7, top_p=0.9,
                        pad_token_id=self.tok.eos_token_id)
                new_ids = gen[0][ids["input_ids"].shape[1]:]
                samples.append(self.tok.decode(new_ids, skip_special_tokens=True).strip())
            out[prompt] = samples
        return out


def build_backend(mode: str, real: bool = False, model_a: str = "models/Qwen3-0.6B",
                  model_b: str = "models/Qwen2.5-0.5B-Instruct") -> object:
    """按模式构造后端。mode: honest/reference/swap/template/quantize"""
    if mode in ("honest", "reference"):
        return HFBackend(model_a) if real else StubBackend("A")
    if mode == "swap":
        return HFBackend(model_a, distortion="swap", swap_path=model_b) if real else StubBackend("B")
    if mode in ("template", "hidden_prompt"):
        return HFBackend(model_a, distortion="template") if real else StubBackend("A", "template")
    if mode == "quantize":
        return HFBackend(model_a, distortion="quantize") if real else StubBackend("A", "quantize")
    raise ValueError(mode)
