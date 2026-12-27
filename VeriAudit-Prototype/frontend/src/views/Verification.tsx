import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  Clock3,
  Info,
  LockKeyhole,
  Play,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { api, ApiError } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, EmptyState, ErrorNotice, Hash, Panel } from "../components/ui";
import { useApp } from "../context";
import type { VerificationCheck, VerificationStatus } from "../types";
import { STATE_LABELS, formatIso } from "../utils";
import { useState } from "react";

const STATUS_META: Record<VerificationStatus, { label: string; tone: "success" | "danger" | "neutral" | "warning" | "info"; icon: React.ReactNode }> = {
  pass: { label: "已通过", tone: "success", icon: <CheckCircle2 size={16} /> },
  fail: { label: "未通过", tone: "danger", icon: <XCircle size={16} /> },
  unchecked: { label: "未检查", tone: "neutral", icon: <CircleSlash size={16} /> },
  warn: { label: "需要复核", tone: "warning", icon: <AlertTriangle size={16} /> },
  claim: { label: "仅为验证者声明", tone: "info", icon: <Info size={16} /> },
};

export function VerificationCenter() {
  const { currentTask, state, verification, role, refresh, notify } = useApp();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [raw, setRaw] = useState("");

  if (!currentTask || !state || !verification) {
    return <EmptyState icon={<ShieldCheck size={24} />} title="请先选择审计任务" action={<Button onClick={() => navigate("/tasks")}>选择任务</Button>}>核验结果绑定到当前推理请求与证据。{!verification && state ? " 当前任务还没有可读取的核验数据。" : ""}</EmptyState>;
  }

  const passCount = verification.checks.filter((item) => item.status === "pass").length;
  const failCount = verification.checks.filter((item) => item.status === "fail").length;
  const uncheckedCount = verification.checks.filter((item) => item.status === "unchecked").length;
  const generatedAt = verification.generatedAt;
  const canVerify = state.status === 6 && role !== "observer";

  const verify = async () => {
    setBusy(true);
    setError("");
    setRaw("");
    try {
      await api.verify({ name: currentTask.id, modelName: currentTask.model_name, version: currentTask.version }, role);
      await refresh();
      notify("success", "联合核验已执行", "请求进入已核验状态");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "执行核验失败");
      setRaw(reason instanceof ApiError ? reason.raw : "");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="JOINT VERIFICATION"
        title="逐项核验，不用一个“通过”掩盖没验证的事"
        description="十项协议条件分别展示；签名、请求绑定、Scope、时间与 Nonce 都有对应合约依据。"
        actions={<><Badge tone={state.status === 2 ? "success" : state.status === 6 ? "teal" : "neutral"}>{STATE_LABELS[state.status]}</Badge><Button variant="primary" icon={<Play size={15} />} loading={busy} disabled={!canVerify} onClick={() => void verify()}>执行联合核验</Button></>}
      />

      <div className="verify-summary">
        <div className="verify-ring">
          <strong>{passCount}<small>/ {verification.checks.length}</small></strong>
          <span>协议检查通过</span>
        </div>
        <div className="verify-summary-copy">
          <div className="verify-summary-top">
            <Badge tone={failCount ? "danger" : state.evidence.length ? "success" : "neutral"} dot>{failCount ? "存在未通过项" : state.evidence.length ? "证据来源与请求绑定核验通过" : "尚未提交证据"}</Badge>
            <span className="muted">核验读取时间 {formatIso(generatedAt)}</span>
          </div>
          <h2>{failCount ? "至少一项协议条件未通过，不能把它当成已核验。" : state.evidence.length ? "证据信封与请求绑定通过；真实执行仍依赖可信验证者。" : "当前只完成了前置条件，尚未产生可核验的证据。"}</h2>
          <div className="verify-counts">
            <span><i className="count-dot count-pass" />已通过 {passCount}</span>
            <span><i className="count-dot count-fail" />未通过 {failCount}</span>
            <span><i className="count-dot count-unchecked" />未检查 {uncheckedCount}</span>
          </div>
        </div>
      </div>

      {!canVerify && state.status !== 2 && !error && (
        <div className="notice notice-info"><Info size={16} /><div><strong>现在还不能执行联合核验</strong><p>{state.status === 6 ? "当前角色只读；切换为可发送交易的角色后再执行。" : state.status === 1 ? "请先让验证者提交证据，请求会进入“待核验”。" : "请先完成模型登记、请求提交和证据提交。"}</p></div></div>
      )}
      {error && <ErrorNotice message={error} raw={raw} />}

      <div className="two-column verify-columns">
        <Panel title="十项协议检查" subtitle="点击任一项展开核验目的、预期值、实际值与合约依据。" className="checks-panel">
          <div className="check-list">
            {verification.checks.map((check) => <CheckRow key={check.id} check={check} state={state} />)}
          </div>
        </Panel>

        <div className="view-stack">
          <Panel title="证据与请求绑定" subtitle="这些字段是协议能够直接验证的部分">
            <div className="detail-grid">
              <div><span>请求编号</span><Hash value={state.id} head={10} tail={8} /></div>
              <div><span>模型版本键</span><Hash value={state.key} head={10} tail={8} /></div>
              <div><span>请求摘要</span><Hash value={state.requestHash} head={10} tail={8} /></div>
              <div><span>证据数量</span><strong>{state.evidence.length} / 3</strong></div>
              <div><span>最新证据</span><strong>{state.evidence[0] ? `类型 ${state.evidence[0].kind}` : "—"}</strong></div>
              <div><span>当前核验状态</span><Badge tone={state.status === 2 ? "success" : state.status === 3 ? "warning" : "neutral"}>{STATE_LABELS[state.status]}</Badge></div>
            </div>
            <div className="evidence-link-row"><Button variant="secondary" size="sm" icon={<ShieldCheck size={14} />} onClick={() => navigate("/evidence")}>查看证据详情</Button><Button variant="ghost" size="sm" onClick={() => navigate("/report")}>查看审计报告</Button></div>
          </Panel>

          <Panel title="信任边界" subtitle="不要把协议通过误读成“模型真实执行已证明”" className="trust-panel">
            <div className="trust-boundary"><LockKeyhole size={20} /><div><strong>可信验证者模式</strong><p>{verification.trustBoundary}</p></div></div>
            <div className="claim-row"><span className="claim-icon"><AlertTriangle size={15} /></span><div><strong>模型真实执行过程</strong><p>当前只能依赖验证者声明与 Scope；没有独立重算推理、TEE quote 或 zk 证明。</p></div><Badge tone="info">仅为验证者声明</Badge></div>
            <div className="claim-row"><span className="claim-icon"><Clock3 size={15} /></span><div><strong>核验时点的授权</strong><p>白名单显示当前状态；提交时的授权由合约检查，后续撤销不会回溯改变历史。</p></div><Badge tone="neutral">当前状态</Badge></div>
            <div className="claim-row"><span className="claim-icon"><Info size={15} /></span><div><strong>签名原文</strong><p>合约只保存证据摘要；签名在提交时验证，不公开存储。</p></div><Badge tone="neutral">提交时验签</Badge></div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function CheckRow({ check, state }: { check: VerificationCheck; state: { evidence: unknown[] } }) {
  const meta = STATUS_META[check.status];
  return (
    <details className="check-row" open={check.status === "fail"}>
      <summary>
        <span className={`check-icon check-${check.status}`}>{meta.icon}</span>
        <span className="check-title"><strong>{check.title}</strong><small>{check.detail}</small></span>
        <Badge tone={meta.tone}>{meta.label}</Badge>
        <ChevronDown size={16} className="check-chevron" />
      </summary>
      <div className="check-body">
        <div><span>预期</span><code>{check.expected}</code></div>
        <div><span>实际</span><code>{check.actual}</code></div>
        <div><span>核验依据</span><code>{check.basis}</code></div>
        <div><span>关联证据</span><code>{state.evidence.length ? "见证据中心 / 链上 Evidence Submitted 事件" : "尚无证据"}</code></div>
      </div>
    </details>
  );
}
