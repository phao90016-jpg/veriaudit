# -*- coding: utf-8 -*-
"""VeriAudit —— 可验证 AI 推理审计层（Streamlit 演示界面，协议 v2）

启动：
    streamlit run app.py

依赖本地 Hardhat 节点与已部署的 VeriAudit 合约（见 README / `npm run test:e2e`）。
本地演示使用 Hardhat 默认账户 0（同时充当 owner / verifier / publisher / provider）；
真实部署请用 `PRIVATE_KEY` 配置对应账户，并通过合约分权。
"""
import datetime
import json
import os
from pathlib import Path

import streamlit as st
from eth_account import Account
from eth_account.messages import encode_defunct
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
KIND_TEXT = {1: "ZK 证明", 2: "TEE 报告", 3: "行为检验（不能验单请求）"}
ENV_TEXT = {1: "原生", 2: "TEE", 4: "ZK"}
COV_TEXT = {1: "前向", 2: "采样", 4: "工具调用", 8: "行为审计"}

# Hardhat 默认助记词派生的账户 0 私钥；仅本地演示使用，勿用于真实网络。
HARDHAT_DEV_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
HARDHAT_DEV_ADDR = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
ZERO_ADDR = "0x" + "0" * 40


def hx(v) -> str:
    """bytes / HexBytes / str 统一成 0x 十六进制字符串。"""
    if isinstance(v, (bytes, bytearray)):
        return Web3.to_hex(v)
    return str(v)


def k32(text: str) -> str:
    return Web3.to_hex(Web3.keccak(text=text))


def is_bytes32(s: str) -> bool:
    s = (s or "").strip()
    return s.startswith("0x") and len(s) == 66 and all(c in "0123456789abcdefABCDEF" for c in s[2:])


def fmt_ts(ts: int) -> str:
    try:
        return datetime.datetime.fromtimestamp(int(ts)).strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return "—"


def signing_key(acct: str) -> str:
    key = os.getenv("PRIVATE_KEY", "").strip()
    if key:
        return key
    if RPC_URL.startswith(("http://127.0.0.1", "http://localhost")) and \
            acct.lower() == HARDHAT_DEV_ADDR:
        return HARDHAT_DEV_KEY
    raise RuntimeError("未找到签名私钥：本地演示请使用 Hardhat 默认账户 0，或设置 PRIVATE_KEY")


def sign_binding(binding_hash: str, key: str) -> str:
    digest = bytes.fromhex(binding_hash.removeprefix("0x"))
    signed = Account.sign_message(encode_defunct(primitive=digest), private_key=key)
    return Web3.to_hex(signed.signature)


@st.cache_resource
def get_ctx():
    abi = json.loads((BASE / "experiments" / "abi.json").read_text(encoding="utf-8"))
    meta = json.loads((BASE / "experiments" / "contract.json").read_text(encoding="utf-8"))
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    contract = w3.eth.contract(
        address=Web3.to_checksum_address(meta["address"]), abi=abi)
    return w3, contract, meta["address"]


def send(w3, fn, acct, value=0):
    h = fn.transact({"from": acct, "value": value})
    return w3.eth.wait_for_transaction_receipt(h)


def status_badge(s: int) -> str:
    return f"{STATUS_ICON.get(s, '')} {STATUS_TEXT.get(s, str(s))}"


def make_scope(model_root: str, coverage: int, env: int, max_skew: int, verifier: str):
    return (model_root, coverage, env, int(max_skew), verifier)


def submit_evidence_core(w3, c, acct, key, rid, digest, kind, scope):
    binding = c.functions.evidenceBindingHash(rid, digest, kind, scope).call()
    sig = sign_binding(hx(binding), key)
    return send(w3, c.functions.submitEvidence(rid, digest, kind, scope, sig), acct)


def submit_audit_core(w3, c, acct, key, rid, report_digest, n_samples, alpha_bps, shift):
    binding = c.functions.auditReportBindingHash(
        rid, report_digest, int(n_samples), int(alpha_bps), bool(shift)).call()
    sig = sign_binding(hx(binding), key)
    return send(w3, c.functions.submitAuditReport(
        rid, report_digest, int(n_samples), int(alpha_bps), bool(shift), sig), acct)


# ============================================================
st.set_page_config(page_title="VeriAudit · 可验证 AI 推理审计", layout="wide")

if not (BASE / "experiments" / "abi.json").exists() or not (BASE / "experiments" / "contract.json").exists():
    st.error("未找到 experiments/abi.json / contract.json。请先启动本地链并部署：`npx hardhat node` → `npx hardhat run scripts/deploy.js --network localhost`。")
    st.stop()

try:
    w3, c, addr = get_ctx()
    acct = w3.eth.accounts[0]
    key = signing_key(acct)
except Exception as e:
    st.error(f"初始化失败：{e}")
    st.stop()

st.title("VeriAudit")
st.caption("可验证 AI 推理的区块链审计层 · 模型登记 / 请求留痕 / 证据 Scope / 行为审计 / 争议")

# ---------------- 侧栏：链状态 ----------------
with st.sidebar:
    st.header("链状态")
    st.metric("区块高度", w3.eth.block_number)
    st.write("合约地址")
    st.code(addr, language=None)
    st.write("默认账户（本地演示：owner / verifier / publisher / provider 同一账户）")
    st.code(acct, language=None)
    st.divider()
    st.caption("流程：登记模型 → 提交请求 → 提交执行证据（TEE/ZK）→ 核验 → 行为审计 → 争议")

    if st.button("▶ 一键演示完整流程", use_container_width=True):
        try:
            model_id = k32("qwen3-0.6b-v1")
            root = k32("weights-root-qwen3-0.6b")
            manifest = k32("manifest-qwen3-0.6b-v1")
            m = c.functions.getModel(model_id).call()
            if not m[5]:
                r = send(w3, c.functions.registerModel(model_id, root, manifest, 1),
                         acct, value=w3.to_wei(0.01, "ether"))
                st.sidebar.success(f"模型已登记 · gas {r.gasUsed}")
            rid = k32("demo-request-001")
            if c.functions.getRequest(rid).call()[6] == 0:
                send(w3, c.functions.submitRequest(
                    rid, model_id, k32("demo-input"), k32("demo-output")), acct)
            ev = c.functions.getEvidence(rid).call()
            if not ev[5]:
                scope = make_scope(root, 3, 2, 3600, acct)
                submit_evidence_core(w3, c, acct, key, rid,
                                     k32("demo-tee-attestation"), 2, scope)
            if c.functions.getRequest(rid).call()[6] == 1:
                r = send(w3, c.functions.verifyRequest(rid), acct)
                st.sidebar.success(f"核验通过 · gas {r.gasUsed}")
            ar = c.functions.getAuditReport(rid).call()
            if not ar[8]:
                submit_audit_core(w3, c, acct, key, rid,
                                  k32("demo-behavior-audit-no-shift"), 25, 100, False)
            st.sidebar.success("演示完成：请求 Verified，行为审计报告已锚定（演示占位数据）")
            st.session_state["rid"] = rid
        except Exception as e:
            st.sidebar.error(f"演示失败：{str(e)[:300]}")

# ---------------- 主区 ----------------
tab1, tab2, tab3, tab4, tab5 = st.tabs(
    ["① 模型登记", "② 请求与证据", "③ 核验", "④ 审计与争议", "⑤ 审计查询"])

# ============ ① 模型登记 ============
with tab1:
    st.subheader("模型登记")
    st.caption("发布者把模型根、清单哈希写进链上并质押。真实部署请填权重/清单的真实哈希；默认值为演示占位。")
    col1, col2 = st.columns(2)
    with col1:
        model_name = st.text_input("模型标识", "qwen3-0.6b-v1", key="m_name")
        version = st.number_input("版本号", min_value=1, value=1, key="m_ver")
    with col2:
        stake = st.number_input("质押 (ETH)", min_value=0.01, value=0.01, step=0.01, key="m_stake")
        st.caption("每模型至少质押 0.01 ETH；争议期间锁定。")
    if model_name == "qwen3-0.6b-v1":
        root_default = k32("weights-root-qwen3-0.6b")
        manifest_default = k32("manifest-qwen3-0.6b-v1")
    else:
        root_default = k32(f"weights-root-{model_name}")
        manifest_default = k32(f"manifest-{model_name}")
    root = st.text_input("模型根 modelRoot (bytes32)", root_default, key="m_root")
    manifest = st.text_input("清单哈希 manifestHash (bytes32)", manifest_default, key="m_manifest")
    model_id = k32(model_name)

    if st.button("登记模型", key="btn_reg"):
        try:
            if not is_bytes32(root) or not is_bytes32(manifest):
                raise ValueError("modelRoot / manifestHash 必须是 0x 开头的 32 字节十六进制")
            r = send(w3, c.functions.registerModel(
                model_id, root, manifest, int(version)), acct, value=w3.to_wei(stake, "ether"))
            st.success(f"登记成功 · 交易 {hx(r.transactionHash)[:18]}… · gas {r.gasUsed}")
        except Exception as e:
            st.error(f"登记失败：{str(e)[:300]}")

    st.divider()
    st.subheader("当前模型")
    m = c.functions.getModel(model_id).call()
    cols = st.columns(4)
    cols[0].metric("状态", "激活" if m[5] else "未登记")
    cols[1].metric("版本", m[6])
    cols[2].metric("质押 (ETH)", round(w3.from_wei(m[4], "ether"), 4))
    cols[3].metric("登记时间", fmt_ts(m[3]))
    st.code(f"modelId  : {hx(model_id)}\nroot     : {hx(m[0])}\nmanifest : {hx(m[1])}\npublisher: {m[2]}", language=None)
    st.caption("模型只能由原发布者在撤销后重新登记；任何其他账户尝试覆盖都会被合约拒绝。")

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
            st.error(f"提交失败：{str(e)[:300]}")

    st.divider()
    st.subheader("执行证据提交（含声明域 Scope）")
    st.caption("只有白名单 verifier 提交的 ZK / TEE 执行证据可以使请求 Verified。行为检验报告是分布级证据，在“④ 审计与争议”中单独提交。")
    col1, col2, col3 = st.columns(3)
    with col1:
        ev_name = st.text_input("对应请求标识", "request-001", key="e_req")
        ev_digest = st.text_input("证据摘要", "evidence-demo", key="e_digest")
    with col2:
        kind = st.selectbox("证据类型", [2, 1],
                            format_func=lambda x: KIND_TEXT[x], key="e_kind")
        coverage = st.multiselect("覆盖范围", ["前向", "采样", "工具调用"],
                                  default=["前向", "采样"], key="e_cov")
    with col3:
        env = st.selectbox("执行环境", [2, 4],
                           format_func=lambda x: ENV_TEXT[x], key="e_env")
        max_skew = st.number_input("最大时间偏差 (秒)", min_value=1, max_value=3600,
                                   value=3600, key="e_skew")

    cov_bits = {"前向": 1, "采样": 2, "工具调用": 4}
    cov_mask = sum(cov_bits[x] for x in coverage)

    if st.button("提交证据", key="btn_ev"):
        try:
            ev_rid = k32(ev_name)
            ev_model = c.functions.getRequest(ev_rid).call()[0]
            m_ev = c.functions.getModel(ev_model).call()
            if not m_ev[5]:
                raise ValueError("请求所属模型未激活")
            scope = make_scope(hx(m_ev[0]), cov_mask, int(env), int(max_skew), acct)
            r = submit_evidence_core(w3, c, acct, key, ev_rid, k32(ev_digest), int(kind), scope)
            st.success(f"证据已提交 · gas {r.gasUsed} · 签名已绑定请求/模型根/输入输出/Scope")
        except Exception as e:
            st.error(f"提交失败：{str(e)[:300]}")

# ============ ③ 核验 ============
with tab3:
    st.subheader("声明域核验")
    st.caption("verifyRequest 只接受 ZK/TEE 执行证据；行为审计报告不能使单请求 Verified。")
    q = st.text_input("要核验的请求标识", "request-001", key="v_req")
    qid = k32(q)
    r = c.functions.getRequest(qid).call()
    ev = c.functions.getEvidence(qid).call()
    st.write(f"当前状态：{status_badge(r[6])}")
    can_verify = int(r[6]) == 1 and bool(ev[5])
    if st.button("执行核验", key="btn_verify", disabled=not can_verify):
        try:
            rec = send(w3, c.functions.verifyRequest(qid), acct)
            st.success(f"核验通过 · gas {rec.gasUsed}")
        except Exception as e:
            st.error(f"核验被拒：{str(e)[:300]}")
    if int(r[6]) == 1 and not bool(ev[5]):
        st.info("还没有执行证据；请先在“② 请求与证据”提交 TEE/ZK 证据。")

    st.divider()
    st.subheader("请求详情")
    st.code(
        f"modelId    : {hx(r[0])}\n"
        f"inputHash  : {hx(r[1])}\n"
        f"outputHash : {hx(r[2])}\n"
        f"provider   : {r[3]}\n"
        f"submitted  : {fmt_ts(r[4])}\n"
        f"deadline   : {fmt_ts(r[5])}\n"
        f"status     : {STATUS_TEXT.get(r[6], r[6])}\n"
        f"evidence   : {hx(r[7])}",
        language=None)
    if bool(ev[5]):
        st.write("**证据详情**")
        st.code(
            f"kind      : {KIND_TEXT.get(ev[1], ev[1])}\n"
            f"digest    : {hx(ev[0])}\n"
            f"modelRoot : {hx(ev[2][0])}\n"
            f"coverage  : {ev[2][1]}    env: {ENV_TEXT.get(ev[2][2], ev[2][2])}\n"
            f"maxSkew   : {ev[2][3]} 秒\n"
            f"verifier  : {ev[2][4]}\n"
            f"submitted : {fmt_ts(ev[3])}",
            language=None)

# ============ ④ 审计与争议 ============
with tab4:
    st.subheader("行为审计报告（分布级证据）")
    st.caption("独立审计员对服务商 API 黑盒采样做 MMD 检验，把报告摘要与结论锚定到请求。报告只能用于争议裁决，不能把请求变成 Verified。当前界面使用演示账户签名。")
    col_a, col_b = st.columns(2)
    with col_a:
        a_req = st.text_input("审计请求标识", "request-001", key="a_req")
        a_digest = st.text_input("报告摘要 (bytes32)", k32("audit-report-demo"), key="a_digest")
    with col_b:
        a_n = st.number_input("样本数 nSamples", min_value=4, value=25, key="a_n")
        a_alpha = st.number_input("显著性阈值 alpha (bps，100=0.01)", min_value=1, max_value=10000,
                                  value=100, key="a_alpha")
        a_shift = st.checkbox("检出行为偏移 shiftDetected", value=False, key="a_shift")
    if st.button("提交审计报告", key="btn_audit"):
        try:
            if not is_bytes32(a_digest):
                raise ValueError("报告摘要必须是 bytes32")
            r = submit_audit_core(w3, c, acct, key, k32(a_req), a_digest,
                                  int(a_n), int(a_alpha), bool(a_shift))
            st.success(f"审计报告已锚定 · gas {r.gasUsed}")
        except Exception as e:
            st.error(f"提交失败：{str(e)[:300]}")

    st.divider()
    st.subheader("争议仲裁")
    col1, col2 = st.columns(2)
    with col1:
        d_req = st.text_input("争议请求标识", "request-001", key="d_req")
        d_stake = st.number_input("挑战质押 (ETH)", min_value=0.01, value=0.01,
                                  step=0.01, key="d_stake")
        if st.button("发起挑战", key="btn_dispute"):
            try:
                rec = send(w3, c.functions.openDispute(k32(d_req)), acct,
                           value=w3.to_wei(d_stake, "ether"))
                st.success(f"挑战已发起 · gas {rec.gasUsed}")
            except Exception as e:
                st.error(f"发起失败：{str(e)[:300]}")
    with col2:
        fault = st.checkbox("裁定服务商有责（需 shiftDetected=true 的报告）", value=True, key="d_fault")
        if st.button("仲裁裁决", key="btn_resolve"):
            try:
                rec = send(w3, c.functions.resolveDispute(k32(d_req), fault), acct)
                st.success(f"裁决完成 · gas {rec.gasUsed}")
            except Exception as e:
                st.error(f"裁决失败：{str(e)[:300]}")
        if st.button("本地演示：快进挑战期", key="btn_fast"):
            try:
                period = int(c.functions.challengePeriod().call())
                w3.provider.make_request("evm_increaseTime", [period + 5])
                w3.provider.make_request("evm_mine", [])
                st.success(f"已快进 {period + 5} 秒（仅本地链）")
            except Exception as e:
                st.error(f"快进失败：{str(e)[:200]}")

    st.caption("裁决必须在争议截止期后；有欺诈报告不得判无责；无欺诈报告不得判有责；活跃争议期间不能提取模型质押。")

    d = c.functions.getDispute(k32(d_req)).call()
    ar = c.functions.getAuditReport(k32(d_req)).call()
    if str(d[0]).lower() != ZERO_ADDR:
        st.write("**争议详情**")
        st.code(
            f"challenger   : {d[0]}\nstake        : {w3.from_wei(d[1], 'ether')} ETH\n"
            f"openedAt     : {fmt_ts(d[2])}\ndeadline     : {fmt_ts(d[3])}\n"
            f"resolved     : {d[4]}\nproviderFault: {d[5]}\n"
            f"reportDigest : {hx(d[6])}\nreporter     : {d[7]}",
            language=None)
    if bool(ar[8]):
        st.write("**审计报告**")
        st.code(
            f"digest       : {hx(ar[0])}\nauditor      : {ar[3]}\n"
            f"nSamples     : {ar[5]}\nalphaBps     : {ar[6]}\n"
            f"shiftDetected: {ar[7]}\nsubmitted    : {fmt_ts(ar[4])}",
            language=None)

# ============ ⑤ 审计查询 ============
with tab5:
    st.subheader("审计查询")
    st.caption("输入请求标识，查看链上记录、执行证据、行为审计报告与争议状态。")
    q = st.text_input("请求标识", "request-001", key="q_req")
    qid = k32(q)

    r = c.functions.getRequest(qid).call()
    ev = c.functions.getEvidence(qid).call()
    ar = c.functions.getAuditReport(qid).call()
    d = c.functions.getDispute(qid).call()

    cols = st.columns(5)
    cols[0].metric("请求状态", STATUS_TEXT.get(r[6], "—"))
    cols[1].metric("执行证据", KIND_TEXT.get(ev[1], "—") if ev[5] else "无")
    cols[2].metric("审计报告", "有" if ar[8] else "无")
    cols[3].metric("行为偏移", "检出" if (ar[8] and ar[7]) else ("未检出" if ar[8] else "—"))
    cols[4].metric("争议", "有" if str(d[0]).lower() != ZERO_ADDR else "无")

    st.write("**证据声明域**")
    st.code(
        f"modelRoot : {hx(ev[2][0])}\n"
        f"coverage  : {ev[2][1]}  (1=前向 2=采样 4=工具 8=行为)\n"
        f"env       : {ev[2][2]}  (1=原生 2=TEE 4=ZK)\n"
        f"maxSkew   : {ev[2][3]} 秒\n"
        f"verifier  : {ev[2][4]}\n"
        f"exists    : {bool(ev[5])}",
        language=None)

    st.write("**请求记录**")
    st.code(
        f"modelId    : {hx(r[0])}\n"
        f"inputHash  : {hx(r[1])}\n"
        f"outputHash : {hx(r[2])}\n"
        f"provider   : {r[3]}\n"
        f"submitted  : {fmt_ts(r[4])}\n"
        f"deadline   : {fmt_ts(r[5])}\n"
        f"status     : {STATUS_TEXT.get(r[6], r[6])}\n"
        f"evidence   : {hx(r[7])}",
        language=None)

    if bool(ar[8]):
        st.write("**行为审计报告**")
        st.code(
            f"digest       : {hx(ar[0])}\nmodelId      : {hx(ar[1])}\n"
            f"modelRoot    : {hx(ar[2])}\nauditor      : {ar[3]}\n"
            f"nSamples     : {ar[5]}\nalphaBps     : {ar[6]}\n"
            f"shiftDetected: {ar[7]}\nsubmitted    : {fmt_ts(ar[4])}",
            language=None)

    if str(d[0]).lower() != ZERO_ADDR:
        st.write("**争议**")
        st.code(
            f"challenger   : {d[0]}\nstake        : {w3.from_wei(d[1], 'ether')} ETH\n"
            f"deadline     : {fmt_ts(d[3])}\nresolved     : {d[4]}\n"
            f"providerFault: {d[5]}\nreportDigest : {hx(d[6])}",
            language=None)
