# -*- coding: utf-8 -*-
"""VeriAudit —— 可验证 AI 推理的区块链审计原型（Streamlit 界面）

启动：
    streamlit run app.py
依赖本地 Hardhat 节点与已部署的 VeriAudit 合约（见 README）。
"""
import json
import os
from pathlib import Path

import streamlit as st
from web3 import Web3

BASE = Path(__file__).resolve().parent
RPC_URL = os.getenv("RPC_URL", "http://127.0.0.1:8545")

STATUS_TEXT = {
    0: "—",
    1: "已提交",
    2: "已验证",
    3: "争议中",
    4: "已裁决",
    5: "已过期",
}
STATUS_ICON = {0: "⬜", 1: "🟡", 2: "🟢", 3: "🟠", 4: "🔵", 5: "⚫"}
KIND_TEXT = {1: "ZK 证明", 2: "TEE 报告", 3: "行为检验"}


@st.cache_resource
def get_ctx():
    abi = json.loads((BASE / "experiments" / "abi.json").read_text(encoding="utf-8"))
    meta = json.loads((BASE / "experiments" / "contract.json").read_text(encoding="utf-8"))
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    contract = w3.eth.contract(
        address=Web3.to_checksum_address(meta["address"]), abi=abi)
    return w3, contract, meta["address"]


def k32(text: str) -> str:
    return "0x" + Web3.keccak(text=text).hex()


def send(w3, fn, acct, value=0):
    h = fn.transact({"from": acct, "value": value})
    return w3.eth.wait_for_transaction_receipt(h)


def status_badge(s: int) -> str:
    return f"{STATUS_ICON.get(s, '')} {STATUS_TEXT.get(s, str(s))}"


# ============================================================
st.set_page_config(page_title="VeriAudit · 可验证 AI 推理审计", layout="wide")

w3, c, addr = get_ctx()
acct = w3.eth.accounts[0]

st.title("VeriAudit")
st.caption("可验证 AI 推理的区块链审计原型 · 模型登记 / 请求留痕 / 证据核验 / 争议仲裁")

# ---------------- 侧栏：链状态 ----------------
with st.sidebar:
    st.header("链状态")
    st.metric("区块高度", w3.eth.block_number)
    st.write("合约地址")
    st.code(addr, language=None)
    st.write("默认账户")
    st.code(acct, language=None)
    st.divider()
    st.caption("流程：登记模型 → 提交请求 → 提交证据 → 核验 → 争议")

    if st.button("▶ 一键演示完整流程", use_container_width=True):
        try:
            model_id = k32("qwen3-0.6b-v1")
            root = k32("weights-root-qwen3-0.6b")
            manifest = k32("manifest-v1")

            m = c.functions.getModel(model_id).call()
            if not m[5]:
                r = send(w3, c.functions.registerModel(model_id, root, manifest, 1),
                         acct, value=w3.to_wei(0.01, "ether"))
                st.sidebar.success(f"模型已登记 · gas {r.gasUsed}")

            rid = k32("demo-request-001")
            if c.functions.getRequest(rid).call()[6] == 0:
                send(w3, c.functions.submitRequest(
                    rid, model_id, k32("input-demo"), k32("output-demo")), acct)

            ev = c.functions.getEvidence(rid).call()
            if not ev[5]:
                scope = (root, 1, 1, 3600, acct)
                send(w3, c.functions.submitEvidence(
                    rid, k32("evidence-demo"), 3, scope), acct)

            r = send(w3, c.functions.verifyRequest(rid), acct)
            st.sidebar.success(f"核验通过 · gas {r.gasUsed}")
            st.session_state["rid"] = rid
        except Exception as e:
            st.sidebar.error(f"演示失败：{e}")

# ---------------- 主区 ----------------
tab1, tab2, tab3, tab4, tab5 = st.tabs(
    ["① 模型登记", "② 请求与证据", "③ 核验", "④ 争议", "⑤ 审计查询"])

# ============ ① 模型登记 ============
with tab1:
    st.subheader("模型登记")
    st.caption("发布者把模型根与清单哈希写进链上，并质押保证金。")
    col1, col2 = st.columns(2)
    with col1:
        model_name = st.text_input("模型标识", "qwen3-0.6b-v1", key="m_name")
        version = st.number_input("版本号", min_value=1, value=1, key="m_ver")
    with col2:
        stake = st.number_input("质押 (ETH)", min_value=0.01, value=0.01,
                                step=0.01, key="m_stake")
        st.caption("模型根 = keccak('weights-root-' + 模型标识)")

    model_id = k32(model_name)
    root = k32(f"weights-root-{model_name}")
    manifest = k32(f"manifest-{model_name}")

    if st.button("登记模型", key="btn_reg"):
        try:
            r = send(w3, c.functions.registerModel(model_id, root, manifest, int(version)),
                     acct, value=w3.to_wei(stake, "ether"))
            st.success(f"登记成功 · 交易 {r.transactionHash.hex()[:18]}… · gas {r.gasUsed}")
            st.session_state.setdefault("models", []).append(model_name)
        except Exception as e:
            st.error(f"登记失败：{e}")

    st.divider()
    st.subheader("当前模型")
    m = c.functions.getModel(model_id).call()
    cols = st.columns(4)
    cols[0].metric("状态", "激活" if m[5] else "未登记")
    cols[1].metric("版本", m[6])
    cols[2].metric("质押 (ETH)", round(w3.from_wei(m[4], "ether"), 4))
    cols[3].metric("登记时间", m[3] if m[3] else "—")  # 区块时间戳（秒）
    st.code(f"modelId  : {model_id}\nroot     : {m[0].hex()}\nmanifest : {m[1].hex()}", language=None)

# ============ ② 请求与证据 ============
with tab2:
    st.subheader("请求留痕")
    col1, col2 = st.columns(2)
    with col1:
        req_name = st.text_input("请求标识", "request-001", key="r_name")
        in_text = st.text_input("输入摘要", "input-demo", key="r_in")
    with col2:
        model_name2 = st.text_input("所属模型", "qwen3-0.6b-v1", key="r_model")
        out_text = st.text_input("输出摘要", "output-demo", key="r_out")

    rid = k32(req_name)
    if st.button("提交请求", key="btn_req"):
        try:
            r = send(w3, c.functions.submitRequest(
                rid, k32(model_name2), k32(in_text), k32(out_text)), acct)
            st.success(f"请求已上链 · gas {r.gasUsed} · {rid[:18]}…")
            st.session_state["rid"] = rid
        except Exception as e:
            st.error(f"提交失败：{e}")

    st.divider()
    st.subheader("证据提交（含声明域 Scope）")
    st.caption("声明域决定这份证据能证明什么——模型根、覆盖范围、执行环境、时间偏差。")
    col1, col2, col3 = st.columns(3)
    with col1:
        ev_name = st.text_input("对应请求标识", "request-001", key="e_req")
        ev_digest = st.text_input("证据摘要", "evidence-demo", key="e_digest")
    with col2:
        kind = st.selectbox("证据类型", [1, 2, 3],
                            format_func=lambda x: KIND_TEXT[x], key="e_kind")
        coverage = st.multiselect("覆盖范围", ["前向", "采样", "工具调用"],
                                  default=["前向"], key="e_cov")
    with col3:
        env = st.multiselect("执行环境", ["原生", "TEE", "ZK"],
                             default=["原生"], key="e_env")
        max_skew = st.number_input("最大时间偏差 (秒)", min_value=1, value=3600,
                                   key="e_skew")

    cov_bits = {"前向": 1, "采样": 2, "工具调用": 4}
    env_bits = {"原生": 1, "TEE": 2, "ZK": 4}
    cov_mask = sum(cov_bits[x] for x in coverage)
    env_mask = sum(env_bits[x] for x in env)

    if st.button("提交证据", key="btn_ev"):
        try:
            scope = (k32(f"weights-root-{model_name2}"), cov_mask, env_mask,
                     int(max_skew), acct)
            r = send(w3, c.functions.submitEvidence(
                k32(ev_name), k32(ev_digest), int(kind), scope), acct)
            st.success(f"证据已提交 · gas {r.gasUsed}")
        except Exception as e:
            st.error(f"提交失败：{e}")

# ============ ③ 核验 ============
with tab3:
    st.subheader("声明域核验")
    st.caption("检查证据的 modelRoot / coverage / env / maxSkew 是否与请求一致。")
    q = st.text_input("要核验的请求标识", "request-001", key="v_req")
    qid = k32(q)
    r = c.functions.getRequest(qid).call()
    st.write(f"当前状态：{status_badge(r[6])}")

    if st.button("执行核验", key="btn_verify"):
        try:
            rec = send(w3, c.functions.verifyRequest(qid), acct)
            st.success(f"核验通过 · gas {rec.gasUsed}")
        except Exception as e:
            st.error(f"核验被拒：{e}")

    st.divider()
    st.subheader("请求详情")
    st.code(
        f"modelId    : {r[0].hex()}\n"
        f"inputHash  : {r[1].hex()}\n"
        f"outputHash : {r[2].hex()}\n"
        f"provider   : {r[3]}\n"
        f"deadline   : {r[5]}\n"
        f"status     : {STATUS_TEXT.get(r[6], r[6])}\n"
        f"evidence   : {r[7].hex()}",
        language=None)

# ============ ④ 争议 ============
with tab4:
    st.subheader("争议仲裁")
    col1, col2 = st.columns(2)
    with col1:
        d_req = st.text_input("争议请求标识", "request-002", key="d_req")
        d_stake = st.number_input("挑战质押 (ETH)", min_value=0.01, value=0.01,
                                  step=0.01, key="d_stake")
        if st.button("发起挑战", key="btn_dispute"):
            try:
                rec = send(w3, c.functions.openDispute(k32(d_req)), acct,
                           value=w3.to_wei(d_stake, "ether"))
                st.success(f"挑战已发起 · gas {rec.gasUsed}")
            except Exception as e:
                st.error(f"发起失败：{e}")
    with col2:
        fault = st.checkbox("裁定服务商有责", value=True, key="d_fault")
        if st.button("仲裁裁决", key="btn_resolve"):
            try:
                rec = send(w3, c.functions.resolveDispute(k32(d_req), fault), acct)
                st.success(f"裁决完成 · gas {rec.gasUsed}")
            except Exception as e:
                st.error(f"裁决失败：{e}")

    st.divider()
    d = c.functions.getDispute(k32(d_req)).call()
    if d[0] != "0x" + "0" * 40:
        st.code(
            f"challenger   : {d[0]}\nstake        : {w3.from_wei(d[1], 'ether')} ETH\n"
            f"deadline     : {d[3]}\nresolved     : {d[4]}\nproviderFault: {d[5]}",
            language=None)

# ============ ⑤ 审计查询 ============
with tab5:
    st.subheader("审计查询")
    st.caption("输入请求标识，查看链上记录与证据状态。")
    q = st.text_input("请求标识", "request-001", key="q_req")
    qid = k32(q)

    r = c.functions.getRequest(qid).call()
    ev = c.functions.getEvidence(qid).call()
    d = c.functions.getDispute(qid).call()

    cols = st.columns(4)
    cols[0].metric("请求状态", STATUS_TEXT.get(r[6], "—"))
    cols[1].metric("证据类型", KIND_TEXT.get(ev[1], "—"))
    cols[2].metric("证据存在", "是" if ev[5] else "否")
    cols[3].metric("争议", "有" if d[0] != "0x" + "0" * 40 else "无")

    st.write("**证据声明域**")
    st.code(
        f"modelRoot : {ev[2][0].hex()}\n"
        f"coverage  : {ev[2][1]}  (1=前向 2=采样 4=工具)\n"
        f"env       : {ev[2][2]}  (1=原生 2=TEE 4=ZK)\n"
        f"maxSkew   : {ev[2][3]} 秒\n"
        f"verifier  : {ev[2][4]}",
        language=None)

    st.write("**请求记录**")
    st.code(
        f"modelId    : {r[0].hex()}\n"
        f"inputHash  : {r[1].hex()}\n"
        f"outputHash : {r[2].hex()}\n"
        f"provider   : {r[3]}\n"
        f"submitted  : {r[4]}\n"
        f"deadline   : {r[5]}\n"
        f"status     : {STATUS_TEXT.get(r[6], r[6])}",
        language=None)
