# -*- coding: utf-8 -*-
"""VeriAudit 双窗口聊天演示。

同一个 Streamlit 服务提供两个独立窗口：
  * ?view=user     用户聊天窗口：AI 气泡 + 详细验证消息
  * ?view=provider 服务商窗口：把下一轮路由切换到模型 A 或模型 B

两个窗口通过 .workbench/state.json 共享路由与对话历史。密码学证明、公开复验、
EIP-712 签名、链上确认、争议和罚没都由 scripts/workbench_action.js 执行。
"""

import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

import streamlit as st

BASE = Path(__file__).resolve().parent
STATE_PATH = BASE / ".workbench" / "state.json"
META_PATH = BASE / "experiments" / "contract.json"
RPC_URL = os.getenv("RPC_URL", "http://127.0.0.1:9545")
RESULT_PREFIX = "VERIAUDIT_RESULT="


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def rpc_block_number():
    payload = json.dumps(
        {"jsonrpc": "2.0", "method": "eth_blockNumber", "params": [], "id": 1}
    ).encode("utf-8")
    request = urllib.request.Request(
        RPC_URL,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=3) as response:
        return int(json.loads(response.read().decode("utf-8"))["result"], 16)


def short(value, left=18, right=8):
    text = str(value)
    if len(text) <= left + right + 1:
        return text
    return f"{text[:left]}…{text[-right:]}"


def run_node_action(action, **payload):
    node_env = os.environ.copy()
    node_env["PYTHON"] = os.getenv("PYTHON") or sys.executable
    node_env["VERIAUDIT_ACTION"] = json.dumps(
        {"action": action, **payload}, ensure_ascii=False
    )
    node = shutil.which("node.exe") or shutil.which("node") or "node"
    hardhat_cli = BASE / "node_modules" / "hardhat" / "internal" / "cli" / "bootstrap.js"
    completed = subprocess.run(
        [
            node,
            str(hardhat_cli),
            "run",
            "scripts/workbench_action.js",
            "--network",
            "localhost",
        ],
        cwd=BASE,
        env=node_env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
        check=False,
    )
    result_line = next(
        (
            line[len(RESULT_PREFIX) :]
            for line in reversed(completed.stdout.splitlines())
            if line.startswith(RESULT_PREFIX)
        ),
        None,
    )
    if completed.returncode != 0 or result_line is None:
        detail = (completed.stderr or completed.stdout or "Node 后端没有返回结果").strip()
        raise RuntimeError(detail[-4000:])
    return json.loads(result_line)


def render_launcher():
    st.markdown(
        """
        <style>
        .launch-wrap {max-width: 860px; margin: 3rem auto;}
        .launch-title {font-size: 2.2rem; font-weight: 700; margin-bottom: .4rem;}
        .launch-sub {color: #667085; margin-bottom: 2rem;}
        .launch-card {
            border: 1px solid #d0d5dd; border-radius: 14px; padding: 1.5rem;
            min-height: 190px; background: #ffffff;
        }
        .launch-card h3 {margin-top: 0;}
        .launch-card a {font-weight: 650; text-decoration: none;}
        </style>
        """,
        unsafe_allow_html=True,
    )
    st.markdown('<div class="launch-wrap">', unsafe_allow_html=True)
    st.markdown(
        '<div class="launch-title">VeriAudit 双窗口演示</div>'
        '<div class="launch-sub">打开两个浏览器窗口：用户负责对话，服务商负责替换模型路由。</div>',
        unsafe_allow_html=True,
    )
    user_col, provider_col = st.columns(2)
    with user_col:
        st.markdown(
            """
            <div class="launch-card">
              <h3>用户窗口</h3>
              <p>与真实 Qwen3-0.6B 聊天。每条回答下方都会出现局部张量 ZK 验证消息。</p>
              <a href="?view=user" target="_blank">打开用户窗口 ↗</a>
            </div>
            """,
            unsafe_allow_html=True,
        )
    with provider_col:
        st.markdown(
            """
            <div class="launch-card">
              <h3>服务商窗口</h3>
              <p>选择下一轮实际执行路由。可把真实 Qwen3-0.6B 替换成替身路由。</p>
              <a href="?view=provider" target="_blank">打开服务商窗口 ↗</a>
            </div>
            """,
            unsafe_allow_html=True,
        )
    st.write("")
    st.caption("请分别点击一次，浏览器会打开两个独立标签页。")
    st.markdown("</div>", unsafe_allow_html=True)


def render_sidebar(role, state, rpc_ready, meta):
    with st.sidebar:
        st.header("演示环境")
        st.markdown(f"**当前窗口：{'用户' if role == 'user' else '服务商'}**")
        if rpc_ready:
            st.metric("区块高度", rpc_block_number())
        else:
            st.error("Hardhat 本地链未启动")
            st.code("npm run node", language="powershell")

        if meta:
            st.write("合约地址")
            st.code(short(meta["address"], 24, 12), language=None)
        else:
            st.warning("尚未部署合约")
            st.code("npm run deploy", language="powershell")

        st.divider()
        if st.button(
            "① 载入 Qwen3-0.6B 并登记局部承诺",
            type="primary",
            use_container_width=True,
            disabled=not rpc_ready or not meta,
        ):
            with st.spinner("登记模型承诺与服务商质押…"):
                try:
                    response = run_node_action("setup")
                    st.success("两个模型已就绪")
                    st.rerun()
                except Exception as exc:
                    st.error("初始化失败")
                    st.code(str(exc))

        if state:
            st.caption(f"共享路由文件已更新：{state.get('updatedAt', '—')}")
        st.caption("聊天由真实 Qwen3-0.6B 生成；ZK 只证明第 0 层 gate_proj 的 8×8 权重切片。")


def verification_card(result):
    valid = result["verification"]["valid"]
    chain = result["chain"]
    scope = result["scope"]
    promised = result["promised"]
    actual = result["actual"]
    proof = result["proof"]

    with st.container(border=True):
        st.markdown("#### 验证消息")
        if valid:
            st.success(
                "✅ **局部 ZK 证明通过** · 实际 hidden 与 Qwen3-0.6B gate_proj 8×8 权重切片一致。"
            )
        else:
            st.error(
                "❌ **局部 ZK 证明失败** · 服务商切换了替换路由，未使用承诺的 Qwen 权重切片。"
            )
            st.markdown(f"**公开验证器原因：** `{result['verification']['reason']}`")

        col1, col2, col3, col4 = st.columns(4)
        col1.metric("订单承诺", promised["label"])
        col2.metric("实际模型", actual["label"])
        col3.metric("证明大小", f"{proof['sizeBytes']} B")
        col4.metric("链上状态", chain["finalStatusText"])

        if not valid:
            st.markdown("**承诺模型说明**")
            st.info(result["expectedAssistantMessage"]["text"])

        with st.expander("查看完整验证详情", expanded=False):
            st.write("**请求与截断**")
            user_message = result["userMessage"]
            st.code(
                f"原始 token 数 : {user_message['originalTokenCount']}\n"
                f"使用 token 数 : {user_message['usedTokenCount']} / {user_message['tokenLimit']}\n"
                f"是否截断      : {user_message['truncated']}\n"
                f"提示类别      : {user_message['category']}",
                language=None,
            )
            st.write("**Scope**")
            st.code(
                f"modelRoot : {scope['modelRoot']}\n"
                f"coverage  : {scope['coverage']} (确定性前向计算)\n"
                f"env       : {scope['env']} (ZK)\n"
                f"maxSkew   : {scope['maxSkew']} 秒\n"
                f"verifier  : {scope['verifier']}",
                language=None,
            )
            proof_scope = result.get("proofScope")
            if proof_scope:
                st.write("**本次零知识证明范围**")
                st.warning(
                    f"{proof_scope['model']} · `{proof_scope['tensor']}` "
                    f"的行 {proof_scope['slice']['rows']}、列 {proof_scope['slice']['cols']}。\n\n"
                    f"命题：{proof_scope['statement']}。\n\n"
                    f"量化：权重缩放 {proof_scope['quantization']['weightScale']}，"
                    f"激活缩放 {proof_scope['quantization']['inputScale']}。\n\n"
                    f"不证明：{proof_scope['doesNotProve']}。"
                )
            qwen_runtime = result.get("qwenRuntime")
            if qwen_runtime:
                st.write("**真实 Qwen 推理记录**")
                st.code(
                    f"device                : {qwen_runtime['device']}\n"
                    f"elapsed               : {qwen_runtime['elapsedSeconds']} s\n"
                    f"generated token count : {qwen_runtime['generatedTokenCount']}",
                    language=None,
                )
            st.write("**密码学与链上位置**")
            st.code(
                f"requestId    : {chain['requestId']}\n"
                f"proofDigest  : {chain['evidenceDigest']}\n"
                f"statement    : {result['proof']['statementHash']}\n"
                f"proofURI     : {proof['uri']}",
                language=None,
            )
            if not valid:
                st.write("**服务商质押结算**")
                st.code(
                    f"争议前 : {chain['providerStakeBefore']} ETH\n"
                    f"裁决后 : {chain['providerStakeAfter']} ETH",
                    language=None,
                )

        with st.expander("查看证明流水线", expanded=False):
            for index, step in enumerate(result["steps"], start=1):
                icon = {"pass": "✅", "fail": "❌", "warn": "⚠️"}.get(
                    step.get("status"), "•"
                )
                st.markdown(f"**{index}. {step['title']}** · {icon}")
                st.caption(step.get("detail", ""))
                if step.get("tx"):
                    st.code(
                        f"tx  {step['tx']['hash']}\ngas {step['tx']['gas']}",
                        language=None,
                    )


def render_user_window(state, rpc_ready, meta):
    render_sidebar("user", state, rpc_ready, meta)
    st.title("用户窗口 · VeriAudit Chat")
    st.caption(
        "正常输入问题。每条 AI 回答下方都会附带局部张量 ZK 消息；"
        "该证明不覆盖完整聊天回复。"
    )

    if not state:
        st.info("等待服务商窗口完成模型初始化。初始化后本窗口即可聊天。")
        return

    runs = list(reversed(state.get("runs", [])))
    if not runs:
        with st.chat_message("assistant", avatar="🤖"):
            st.write("你好，这里连接的是已登记的 Qwen3-0.6B 路由。请开始提问。")

    for run in runs:
        user_message = run["userMessage"]
        with st.chat_message("user"):
            st.write(user_message["original"])
            caption = (
                f"{user_message['originalTokenCount']} token，"
                f"已截断为前 {user_message['usedTokenCount']} token"
                if user_message["truncated"]
                else f"{user_message['originalTokenCount']} token"
            )
            st.caption(caption)
        with st.chat_message("assistant", avatar="🤖"):
            st.write(run["assistantMessage"]["text"])
            verification_card(run)

    prompt = st.chat_input(
        "输入消息，超过 100 token 的部分会直接截断…",
        key="user_chat_input",
    )
    if prompt:
        with st.spinner("服务商生成回答、证明，第三方正在复验并写入链上…"):
            try:
                run_node_action("chat", message=prompt)
                st.rerun()
            except Exception as exc:
                st.error("发送失败")
                st.code(str(exc))


def render_provider_window(state, rpc_ready, meta):
    render_sidebar("provider", state, rpc_ready, meta)
    st.title("服务商窗口 · 模型路由")
    st.caption("用户订单固定承诺 Qwen3-0.6B 的局部权重承诺。这里控制下一轮实际执行路由。")

    if not state:
        st.info("先点击左侧“载入并登记模型 A / B”。")
        return

    current = state.get("route", "A")
    if current == "A":
        st.success("当前路由：模型 A · 真实 Qwen3-0.6B")
    else:
        st.error("当前路由：模型 B · 下一轮将替换真实 Qwen 路由")

    choose = st.radio(
        "选择下一轮实际执行模型",
        options=["A", "B"],
        index=0 if current == "A" else 1,
        horizontal=True,
        format_func=lambda key: (
            "模型 A · 真实 Qwen3-0.6B" if key == "A" else "模型 B · 替换路由"
        ),
        key=f"provider_route_choice_{current}",
    )
    expected = (
        "用户会收到真实 Qwen3-0.6B 的回答；局部张量 ZK 证明应通过。"
        if choose == "A"
        else "用户会收到模型 B 的回答，但订单仍承诺 A。验证消息会显示失败并进入争议。"
    )
    st.info(expected)

    if st.button(
        "应用下一轮模型路由",
        type="primary",
        disabled=choose == current,
        use_container_width=True,
    ):
        with st.spinner("更新服务商路由…"):
            try:
                run_node_action("set_route", route=choose)
                st.rerun()
            except Exception as exc:
                st.error("路由替换失败")
                st.code(str(exc))

    st.divider()
    st.subheader("已载入的两个模型")
    for key in ["A", "B"]:
        model = state["models"][key]
        with st.container(border=True):
            title = (
                f"### 模型 {key} · {'当前路由' if key == current else '备用路由'}"
            )
            st.markdown(title)
            st.write(model["description"])
            st.code(
                f"modelId   : {short(model['modelId'])}\n"
                f"modelRoot : {short(model['root'])}\n"
                f"公开文件  : {short(model['artifactURI'], 30, 24)}",
                language=None,
            )

    if state.get("runs"):
        st.divider()
        st.subheader("最近服务记录")
        for run in state["runs"][:8]:
            status = "通过" if run["verification"]["valid"] else "失败"
            st.write(
                f"- 实际模型 {run['actual']['key']} · 验证{status} · "
                f"{run['chain']['finalStatusText']} · `{short(run['chain']['requestId'])}`"
            )


st.set_page_config(page_title="VeriAudit 双窗口演示", layout="wide")
view = st.query_params.get("view", "")
if view not in ("user", "provider"):
    render_launcher()
    st.stop()

state = read_json(STATE_PATH)
if not state or state.get("version") != 4:
    # 旧的工作台数值演示状态与新聊天结构不兼容，等待重新初始化覆盖。
    state = None
meta = read_json(META_PATH)
try:
    rpc_block_number()
    rpc_ready = True
except Exception:
    rpc_ready = False

if view == "user":
    render_user_window(state, rpc_ready, meta)
else:
    render_provider_window(state, rpc_ready, meta)
