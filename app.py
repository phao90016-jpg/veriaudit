"""本地链审计工作台。"""
import json
from itertools import islice
from uuid import uuid4

import streamlit as st
from web3 import Web3
from web3.exceptions import Web3Exception

from audit import KINDS, REASONS, STATUS, history, identifier, record, timestamp
from experiments.common import (connect, load_contract, send_tx,
                                sign_binding, private_key_for)

st.set_page_config(page_title="VeriAudit · 推理审计", layout="wide")
st.markdown("""
<style>
.block-container {max-width: 1250px; padding-top: 2.7rem;}
[data-testid="stMetricValue"] {font-size:1.36rem; font-weight:600;}
[data-testid="stSidebar"] {border-right:1px solid #90a4ae40;}
h1,h2,h3 {letter-spacing:-.025em;}
</style>
""", unsafe_allow_html=True)
st.title("推理审计")
st.caption("VeriAudit　 /　 本地开发链　 ·　 声明匹配只核对链上字段。示例摘要由文本生成，未执行真实模型推理。")
hex32 = Web3.to_hex
state = st.session_state

try:
    w3 = connect()
    c = load_contract(w3)
    f = c.functions
    accounts = w3.eth.accounts
    if len(accounts) < 5 or accounts[0] != f.owner().call():
        raise RuntimeError("需要包含部署者及另外四个解锁账户的本地节点")
    owner, publisher, provider, verifier, challenger = accounts[:5]
    verifier_key = private_key_for(verifier)
    head = w3.eth.get_block("latest")
    deployment = (c.address, hex32(w3.eth.get_block(0).hash))
    if state.get("deployment") != deployment:
        for key in ("current", "pending", "receipt"):
            state.pop(key, None)
        state["deployment"] = deployment
    stake_min = f.minStake().call()
except (OSError, ValueError, KeyError, RuntimeError, Web3Exception) as exc:
    st.error(str(exc))
    st.code("npm run node   # 独立终端运行\nnpm run deploy", language="bash")
    st.button("重新连接")
    st.stop()


def send(fn, actor, value=0):
    receipt = send_tx(w3, fn, actor, value=value)
    state["receipt"] = (fn.fn_name, hex32(receipt.transactionHash), receipt.gasUsed)
    return receipt


def explain(exc):
    msg = str(exc)
    for key, value in REASONS.items():
        if key in msg:
            return value
    return msg


def commit(fn, actor, value=0, select=None):
    try:
        send(fn, actor, value)
    except Exception as exc:
        st.error(f"操作未完成 · {explain(exc)}")
        return
    if select:
        state["pending"] = hex32(select)
    st.rerun()


def commit_register(mid, root, manifest, version, amount):
    try:
        send(f.registerModel(mid, root, manifest, version), publisher, amount)
        # v2：服务商需由模型发布者授权后才能提交请求
        send(f.setProvider(mid, provider, True), publisher)
    except Exception as exc:
        st.error(f"操作未完成 · {explain(exc)}")
        return
    st.rerun()


def commit_evidence(rid, digest, kind, scope):
    try:
        h = f.evidenceBindingHash(rid, digest, kind, scope).call()
        sig = sign_binding(h, verifier_key)
        send(f.submitEvidence(rid, digest, kind, scope, sig), verifier)
    except Exception as exc:
        st.error(f"操作未完成 · {explain(exc)}")
        return
    st.rerun()


def commit_audit(rid, digest, n_samples, alpha_bps, shift_detected):
    try:
        h = f.auditReportBindingHash(
            rid, digest, int(n_samples), int(alpha_bps), bool(shift_detected)).call()
        sig = sign_binding(h, verifier_key)
        send(f.submitAuditReport(
            rid, digest, int(n_samples), int(alpha_bps), bool(shift_detected), sig),
            verifier)
    except Exception as exc:
        st.error(f"操作未完成 · {explain(exc)}")
        return
    st.rerun()


def example():
    mid = identifier("veriaudit-sample-v1")
    root = identifier("sample-weights")
    m = f.getModel(mid).call()
    if m[0] == bytes(32):
        send(f.registerModel(mid, root, identifier("sample-manifest"), 1), publisher, stake_min)
        send(f.setProvider(mid, provider, True), publisher)
    elif not m[5] or m[0] != root:
        raise ValueError("样例模型已撤销或登记内容不符，请使用自定义模型")
    if not f.providers(mid, provider).call():
        send(f.setProvider(mid, provider, True), publisher)
    rid = identifier(uuid4().hex)
    send(f.submitRequest(rid, mid, identifier("input"), identifier("output")), provider)
    state["pending"] = hex32(rid)
    scope = (root, 1, 2, 3600, verifier)
    digest = identifier("sample-evidence")
    h = f.evidenceBindingHash(rid, digest, 2, scope).call()
    sig = sign_binding(h, verifier_key)
    send(f.submitEvidence(rid, digest, 2, scope, sig), verifier)
    send(f.verifyRequest(rid), provider)


def registry():
    st.subheader("登记模型版本")
    st.caption("每个版本使用唯一标识。填写清单和模型根的原文或 0x 开头的 32 字节值。")
    name = st.text_input("模型标识", "qwen3-0.6b-v1")
    mid = identifier(name)
    model = f.getModel(mid).call()
    if model[0] == bytes(32):
        version = st.number_input("版本", 1, 2**32 - 1, 1)
        root = st.text_input("模型根", "weights-root-" + name)
        manifest = st.text_input("清单", "manifest-" + name)
        amount = st.number_input("发布质押（ETH）", min_value=0.01, value=0.01, step=0.01)
        if st.button("登记模型", type="primary"):
            commit_register(mid, identifier(root), identifier(manifest), version,
                            w3.to_wei(amount, "ether"))
    else:
        st.write(f"版本 {model[6]} · {'有效' if model[5] else '已撤销'} · 质押 {w3.from_wei(model[4], 'ether')} ETH")
        st.code(f"ID  {hex32(mid)}\n根  {hex32(model[0])}\n清单  {hex32(model[1])}\n发布者  {model[2]}")
        if model[5] and model[2] == publisher and st.checkbox("确认永久停用此版本"):
            if st.button("撤销模型"):
                commit(f.revokeModel(mid), publisher)
        if model[5]:
            st.divider()
            st.subheader("新建请求")
            req = st.text_input("新请求标识", "request-" + uuid4().hex[:12], key="new_name")
            left, right = st.columns(2)
            prompt = left.text_input("输入或输入哈希", "input")
            output = right.text_input("输出或输出哈希", "output")
            if st.button("提交请求", type="primary"):
                rid = identifier(req)
                commit(f.submitRequest(rid, mid, identifier(prompt), identifier(output)),
                       provider, select=rid)


def evidence_form(rid, model):
    st.subheader("提交证据")
    st.caption("每条请求只接收一份证据。v2 只接受白名单验证者签名的 ZK/TEE 执行证据；"
               "行为审计报告在「争议处理」中单独锚定。")
    digest = st.text_input("证据内容或摘要", key="digest-" + hex32(rid))
    root = st.text_input("证据声明的模型根", hex32(model["root"]), key="root-" + hex32(rid))
    a, b = st.columns(2)
    kind = a.selectbox("证据类型", (2, 1), format_func=KINDS.__getitem__)
    skew = b.number_input("最大时间偏差（秒）", 1, 3600, 3600)
    coverage = a.multiselect("覆盖范围", ["前向", "采样", "工具调用"], ["前向"])
    env_label = b.selectbox("执行环境", ["TEE", "ZK"], index=0)
    if st.button("提交证据", disabled=not f.verifiers(verifier).call() or not digest.strip() or not coverage, type="primary"):
        cov = sum({"前向": 1, "采样": 2, "工具调用": 4}[x] for x in coverage)
        flags = {"TEE": 2, "ZK": 4}[env_label]
        scope = (identifier(root), cov, flags, skew, verifier)
        commit_evidence(rid, identifier(digest), kind, scope)


def details(rid):
    data = record(w3, c, rid, 0, head)
    request = data["snapshot"]["request"]
    evidence = data["snapshot"]["evidence"]
    model = data["snapshot"]["model"]
    audit_report = data["snapshot"]["audit_report"]
    dispute_info = data["snapshot"]["dispute"]
    status = request['status']
    closed = head.timestamp > request['deadline']
    reason = data["scopeError"]
    label = STATUS[status]
    if status == 1:
        label = "待标记过期" if closed else "待交证"
        if evidence["exists"]:
            label = "声明不符" if reason else "待核验"
    window = "已关闭" if closed or status >= 3 else f"{request['deadline'] - head.timestamp} 秒"
    cols = st.columns(4)
    for col, title, value in zip(cols, ["请求状态", "模型版本", "证据类型", "挑战窗口"],
                                 [label, f"v{model['version']}", KINDS[evidence['kind']], window]):
        col.metric(title, value)
    if status == 1 and evidence['exists'] and closed and reason:
        st.warning("挑战期已结束，声明不匹配。可终结请求并保留原证据。")
        if st.button("标记拒绝"):
            commit(f.rejectRequest(rid), provider)
    st.caption(f"请求截止于 {timestamp(request['deadline'])}　 ·　 按最新区块时间计算")
    st.code(hex32(rid), language=None)
    flow, dispute, export = st.tabs(["证据与核验", "争议处理", "记录与导出"])
    with flow:
        with st.expander("请求输入与输出摘要"):
            st.code(f"模型 ID  {hex32(request['modelId'])}\n服务商  {request['provider']}\n"
                    f"输入  {hex32(request['inputHash'])}\n输出  {hex32(request['outputHash'])}",
                    language=None)
        if evidence['exists']:
            scope = evidence['scope']
            if reason:
                st.warning(REASONS.get(reason, reason))
            else:
                st.success("声明域检查通过" if status != 1 else "预检通过，等待提交核验交易")
            st.table([
                {"检查项": "模型根", "要求": hex32(model['root']), "实际": hex32(scope['modelRoot'])},
                {"检查项": "覆盖位图", "要求": "含前向位 1，合法位 1/2/4", "实际": str(scope['coverage'])},
                {"检查项": "执行环境", "要求": "原生 1 / TEE 2 / ZK 4，可组合", "实际": str(scope['env'])},
                {"检查项": "交证偏差", "要求": f"≤ {min(scope['maxSkew'], request['deadline']-request['submittedAt'])} 秒", "实际": f"{evidence['submittedAt']-request['submittedAt']} 秒"},
            ])
            st.code("证据摘要  " + hex32(evidence["digest"]), language=None)
            st.caption(f"提交者 {evidence['submitter']} · {timestamp(evidence['submittedAt'])}")
            if status == 1 and st.button("执行核验", type="primary", disabled=bool(reason)):
                commit(f.verifyRequest(rid), provider)
        elif status == 1 and not closed:
            evidence_form(rid, model)
        elif status == 1:
            if st.button("标记过期"):
                commit(f.expireRequest(rid), provider)
        else:
            st.info("该请求未提交证据")
    with dispute:
        st.subheader("行为审计报告（分布级证据）")
        st.caption("独立审计员对服务商 API 黑盒采样做 MMD 检验，报告可锚定到请求；"
                   "报告只作为争议裁决依据，不能使请求变为声明匹配。")
        if audit_report["exists"]:
            st.code(
                f"摘要  {hex32(audit_report['digest'])}\n"
                f"审计员  {audit_report['auditor']}\n"
                f"样本数  {audit_report['nSamples']} · alpha {audit_report['alphaBps']} bps\n"
                f"检出偏移  {bool(audit_report['shiftDetected'])}\n"
                f"提交于  {timestamp(audit_report['submittedAt'])}",
                language=None)
        elif status in (1, 2) and not closed:
            st.caption("尚未锚定行为审计报告。未检出时不得判服务商有责；检出后才可判有责。")
            adigest = st.text_input("审计报告内容或摘要", "audit-" + hex32(rid)[:10],
                                    key="audit-digest-" + hex32(rid))
            c1, c2, c3 = st.columns(3)
            nsamples = c1.number_input("样本数", 4, 100000, 25,
                                       key="audit-n-" + hex32(rid))
            alpha_bps = c2.number_input("alpha (bps, 100=0.01)", 1, 10000, 100,
                                        key="audit-alpha-" + hex32(rid))
            shift = c3.checkbox("检出行为偏移", key="audit-shift-" + hex32(rid))
            if st.button("提交审计报告", disabled=not adigest.strip() or
                         not f.verifiers(verifier).call()):
                commit_audit(rid, identifier(adigest), nsamples, alpha_bps, shift)
        else:
            st.info("当前状态不可再锚定行为审计报告。")
        if status in (1, 2) and not closed:
            amount = st.number_input("挑战质押（ETH）", min_value=0.01, value=0.01, step=0.01)
            if st.button("发起挑战"):
                commit(f.openDispute(rid), challenger, w3.to_wei(amount, "ether"))
        elif status in (3, 4, 6):
            st.write(f"挑战者 {dispute_info['challenger']} · 质押 {w3.from_wei(dispute_info['stake'], 'ether')} ETH")
            if status == 3:
                st.caption("仲裁截止于 " + timestamp(dispute_info['deadline']))
                if head.timestamp > dispute_info['deadline']:
                    if st.button("退还挑战金"):
                        commit(f.refundDispute(rid), challenger)
                else:
                    has_fraud = bool(audit_report["exists"] and audit_report["shiftDetected"])
                    options = ["服务商有责"] if has_fraud else ["挑战不成立"]
                    if not has_fraud:
                        st.caption("无 shiftDetected=true 的审计报告，不能判定服务商有责；"
                                   "仅可判挑战不成立，或等仲裁超时后退还挑战金。")
                    verdict = st.radio("仲裁结论", options, index=None)
                    if st.button("确认裁决", disabled=verdict is None):
                        commit(f.resolveDispute(rid, verdict == "服务商有责"), owner)
            elif status == 6:
                st.info("仲裁超时，挑战金已退回。")
            else:
                payout = next(x["args"]["payout"] for x in data["events"] if x["event"] == "DisputeResolved")
                st.write("服务商有责，挑战者收款" if dispute_info['providerFault'] else "挑战不成立，发布者收款")
                st.metric("结算金额（ETH）", str(w3.from_wei(payout, "ether")))
                st.caption(f"模型当前质押 {w3.from_wei(model['stake'], 'ether')} ETH · 结算额不含 Gas")
        else:
            st.info("挑战窗口已关闭")
    with export:
        for event in data["events"]:
            st.write(f"区块 {event['block']}　 {event['action']}")
            st.caption(f"{timestamp(event['timestamp'])} · {event['gasUsed']:,} Gas · {event['sender']}")
            st.code(event["transaction"], language=None)
        raw = json.dumps(data, ensure_ascii=False, indent=2, default=hex32)
        st.download_button("下载审计记录", raw, hex32(rid) + ".json", "application/json")
        with st.expander("查看链上原始字段"):
            st.json(raw)


def workspace():
    st.sidebar.header("VeriAudit")
    st.sidebar.caption(f"Hardhat　 /　31337　 /　区块 {head.number}")
    st.sidebar.code(c.address, language=None)
    with st.sidebar.expander("本地操作账户"):
        for role, account in zip(["仲裁者", "发布者", "服务商", "验证者", "挑战者"], accounts):
            st.caption(role)
            st.code(account, language=None)
    with st.sidebar.expander("验证者授权"):
        authorized = f.verifiers(verifier).call()
        st.caption("由部署账户管理本地验证者。撤权仅影响新证据。")
        st.code(verifier, language=None)
        if st.button("撤销验证权限" if authorized else "授权验证者"):
            commit(f.setVerifier(verifier, not authorized), owner)
    if st.sidebar.button("创建匹配样例", use_container_width=True, disabled=not authorized):
        example()
        st.rerun()
    if not authorized:
        st.sidebar.warning("当前验证者未授权，请由合约所有者授权。")
    st.sidebar.button("刷新链上状态", use_container_width=True)
    if "receipt" in state:
        fn, tx, gas = state.pop("receipt")
        st.success(f"{fn} 已确认 · {gas:,} Gas")
        st.code(tx, language=None)

    if "pending" in state:
        state.pop("new_name", None)
        state["current"] = state.pop("pending")
        state["section"] = "请求审计"
    section = st.radio("工作区", ["请求审计", "模型与新请求"], horizontal=True,
                       label_visibility="collapsed", key="section")
    if section == "模型与新请求":
        registry()
        return
    with st.sidebar.form("lookup"):
        query = st.text_input("请求名称或完整 ID")
        if st.form_submit_button("查询请求"):
            candidate = identifier(query)
            if not f.getRequest(candidate).call()[6]:
                st.error("未找到此请求")
            else:
                state["current"] = hex32(candidate)
                st.rerun()
    recent = list(islice(history(c, 0, head.number), 30))
    if not recent and "current" not in state:
        st.info("暂无请求。可以创建匹配样例，或在「模型与新请求」登记模型。")
        return
    current = state.get("current")
    if current and not f.getRequest(identifier(current)).call()[6]:
        state.pop("current", None)
        current = None
        if not recent:
            st.info("链上暂无请求")
            return
    if current and current not in recent:
        recent.insert(0, current)
    rid = st.selectbox("最近请求 · 最新 30 条", recent, key="current",
                       format_func=lambda x: x[:14] + "…" + x[-8:])
    details(identifier(rid))


try:
    workspace()
except (ValueError, RuntimeError, Web3Exception, OSError) as exc:
    st.error(f"操作未完成 · {exc}")
    st.caption("刷新链上状态后可从已有记录继续。节点重置后请重新部署。")
