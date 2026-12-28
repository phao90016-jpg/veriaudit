import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Gavel,
  LockKeyhole,
  Scale,
  ShieldCheck,
  TimerReset,
} from "lucide-react";
import { api, ApiError } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, EmptyState, ErrorNotice, Field, Hash, Panel } from "../components/ui";
import { useApp } from "../context";
import { STATE_LABELS, formatEth, formatTime } from "../utils";

export function DisputeCenter() {
  const { currentTask, state, role, notify, refresh } = useApp();
  const navigate = useNavigate();
  const [claim, setClaim] = useState("链下备注：请求、证据或行为审计存在争议");
  const [reason, setReason] = useState("owner 裁决备注（链下，不写入合约）");
  const [fault, setFault] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [raw, setRaw] = useState("");

  if (!currentTask || !state) {
    return <EmptyState icon={<Scale size={24} />} title="请先选择审计任务" action={<Button onClick={() => navigate("/tasks")}>选择任务</Button>}>争议必须绑定到一个已提交或声明匹配的请求。</EmptyState>;
  }

  const dispute = state.dispute;
  const status = state.status;
  const canChallenge = [1, 2].includes(status) && !dispute && state.timestamp <= state.request.deadline;
  const remaining = dispute ? Math.max(0, dispute.deadline - state.timestamp) : 0;
  const isOpen = status === 3;
  const resolved = [4, 6].includes(status);
  const refunded = status === 6;
  const audit = state.auditReport;

  const invoke = async (name: string, call: () => Promise<unknown>) => {
    setBusy(name);
    setError("");
    setRaw("");
    try {
      await call();
      await refresh();
      notify("success", "交易已确认", name);
    } catch (reasonError) {
      setError(reasonError instanceof Error ? reasonError.message : "操作失败");
      setRaw(reasonError instanceof ApiError ? reasonError.raw : "");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="DISPUTE & ARBITRATION"
        title="争议不是删除记录，而是建立一个可裁决的新状态"
        description="v2.1：挑战者在请求截止前质押 0.01 ETH；owner 在仲裁窗口内裁决；有责必须有 shiftDetected=true 的行为报告，误报时挑战金归发布者，超时则退款。"
        actions={<><Badge tone={resolved ? "info" : isOpen ? "warning" : "neutral"}>{STATE_LABELS[status]}</Badge><Button variant="secondary" icon={<ShieldCheck size={15} />} onClick={() => navigate("/verification")}>查看核验依据</Button></>}
      />

      {error && <ErrorNotice message={error} raw={raw} />}

      <div className="dispute-grid">
        <div className="view-stack">
          <Panel title="争议基本信息" subtitle="当前请求与证据材料">
            <div className="detail-grid">
              <div><span>请求编号</span><Hash value={state.id} head={10} tail={8} /></div>
              <div><span>请求状态</span><Badge tone={resolved ? "info" : isOpen ? "warning" : "neutral"}>{STATE_LABELS[status]}</Badge></div>
              <div><span>模型版本</span><code>{currentTask.model_name} v{currentTask.version}</code></div>
              <div><span>请求摘要</span><Hash value={state.requestHash} head={10} tail={8} /></div>
              <div><span>服务商</span><span className="mono">{state.request.provider}</span></div>
              <div><span>执行证据</span><strong>{state.evidence.length} 份</strong></div>
            </div>
            <div className="evidence-link-row">
              <Button variant="secondary" size="sm" onClick={() => navigate("/evidence")}>查看证据材料</Button>
              <Button variant="ghost" size="sm" onClick={() => navigate("/report")}>查看审计报告</Button>
            </div>
          </Panel>

          {!dispute && (
            <Panel title="发起挑战" subtitle="必须在请求截止前；质押 0.01 ETH。挑战依据不写入合约，仅作链下备注。">
              {!canChallenge && <div className="notice notice-info"><Clock3 size={16} /><div><strong>当前状态不能发起挑战</strong><p>只有待出证或声明匹配、尚未发起争议且在请求截止前的请求可以挑战。</p></div></div>}
              <div className="form-stack">
                <Field label="链下备注" hint="v2.1 openDispute 只接收挑战金，不接收 claim 哈希；备注仅作链下材料。"><textarea className="input textarea" rows={3} value={claim} onChange={(event) => setClaim(event.target.value)} disabled={!canChallenge} /></Field>
                <div className="challenge-row">
                  <div><span>挑战质押</span><strong>0.01 ETH</strong><small>由挑战者账户支付</small></div>
                  <div><span>挑战窗口</span><strong>请求 deadline 前</strong><small>争议开启后进入 1 小时仲裁期</small></div>
                </div>
                {role !== "challenger" && <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>当前角色不是挑战者</strong><p>切换为“挑战者”后提交；后端与合约会校验角色、请求截止时间和质押。</p></div></div>}
                <Button variant="danger" icon={<Scale size={15} />} loading={busy === "发起挑战"} disabled={!canChallenge || role !== "challenger"} onClick={() => void invoke("发起挑战", () => api.challenge({ name: currentTask.id, claim }, role))}>质押 0.01 ETH 并发起挑战</Button>
              </div>
            </Panel>
          )}

          {dispute && (
            <Panel title="挑战与仲裁窗口" subtitle="v2.1 的仲裁者是 owner；没有独立仲裁者或多签陪审。">
              <div className="statement-card"><span className="statement-icon"><Scale size={18} /></span><div><strong>挑战者</strong><p className="mono">{dispute.challenger}</p><small>关联行为报告摘要 <Hash value={dispute.reportDigest || dispute.reason} head={10} tail={8} /></small></div></div>
              <div className="two-note-grid">
                <div className="mini-note"><strong>时间线</strong><p>发起：{formatTime(state.timeline.find((item) => item.event === "DisputeOpened")?.timestamp)}</p><p>裁决：{resolved ? formatTime(state.timeline.find((item) => item.event === "DisputeResolved" || item.event === "DisputeRefunded")?.timestamp) : "尚未处理"}</p></div>
                <div className="mini-note"><strong>责任判定</strong><p>{status === 4 ? (dispute.providerFault ? "服务商有责" : "误报 / 服务商无责") : status === 6 ? "仲裁超时，挑战金已退款" : "等待 owner 裁决"}</p><p>{status === 4 ? "已写入 DisputeResolved 事件" : status === 6 ? "未作责任判定" : "尚未写入最终责任"}</p></div>
              </div>
              {!resolved && role !== "admin" && <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>当前角色不是管理员 / 仲裁者</strong><p>推进时间与裁决需要 owner 账户；页面的“推进时间”只对本地测试链生效。</p></div></div>}
              {!resolved && role === "admin" && (
                <div className="form-stack judge-form">
                  <div className="form-section-label">owner 仲裁操作</div>
                  <div className="form-hint-box"><AlertTriangle size={16} /><span>判有责前必须已有 shiftDetected=true 的行为报告；存在该报告时不得判无责。否则合约会直接拒绝。</span></div>
                  <Field label="裁决备注（链下）" hint="v2.1 resolveDispute 只接收 providerFault，不接收 reason。"><textarea className="input textarea" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
                  <label className="checkbox-row"><input type="checkbox" checked={fault} onChange={(event) => setFault(event.target.checked)} /><span>服务商有责（罚没模型质押的一半；直接转账给挑战者）</span></label>
                  <div className="judge-actions">
                    <Button variant="secondary" icon={<TimerReset size={15} />} loading={busy === "推进仲裁期"} disabled={role !== "admin" || remaining <= 1} onClick={() => void invoke("推进仲裁期", () => api.advance({ name: currentTask.id }, role))}>推进到裁决时间（仅本地链）</Button>
                    <Button variant="primary" icon={<Gavel size={15} />} loading={busy === "仲裁裁决"} disabled={role !== "admin"} onClick={() => void invoke("仲裁裁决", () => api.resolve({ name: currentTask.id, fault, reason }, role))}>仲裁裁决</Button>
                  </div>
                  {remaining <= 1 && <Button variant="ghost" size="sm" loading={busy === "超时退款"} disabled={role !== "admin"} onClick={() => void invoke("超时退款", () => api.refund({ name: currentTask.id }, role))}>超过仲裁窗口后：退还挑战金</Button>}
                  <p className="form-footnote">本地演示会调用 Hardhat 的 evm_setNextBlockTimestamp 与 evm_mine；该操作影响整条本地测试链。v2.1 在裁决时直接转账，不存在拉取支付余额。</p>
                </div>
              )}
            </Panel>
          )}

          {resolved && (
            <Panel title="裁决与归档" subtitle="争议结束后，状态不会回到声明匹配">
              <div className="resolution-card"><CheckCircle2 size={22} /><div><strong>{refunded ? "超时退款" : state.dispute?.providerFault ? "服务商有责" : "误报 / 服务商无责"}</strong><p>{refunded ? "仲裁窗口内未裁决；挑战者质押 0.01 ETH 已直接退回。" : state.dispute?.providerFault ? "模型质押已减半；挑战者获得挑战金加罚没金额，资金在裁决交易中直接转账。" : "挑战者质押 0.01 ETH 直接归模型发布者。"}</p></div></div>
              <div className="evidence-link-row"><Button variant="primary" icon={<ArrowRight size={15} />} onClick={() => navigate("/report")}>查看最终审计报告</Button></div>
            </Panel>
          )}
        </div>

        <aside className="view-stack">
          <Panel title="仲裁倒计时" subtitle="本地链时间；owner 可推进">
            <div className="countdown-card">
              <span className="countdown-icon"><Clock3 size={18} /></span>
              {dispute ? (
                <>
                  <strong>{remaining > 0 ? formatCountdown(remaining) : "仲裁窗口已结束"}</strong>
                  <p>截止 {formatTime(dispute.deadline)}</p>
                  <div className="mini-progress"><span style={{ width: `${remaining > 0 ? Math.min(100, Math.max(8, (remaining / 3600) * 100)) : 100}%` }} /></div>
                  {resolved && <Badge tone="info">已处理</Badge>}
                </>
              ) : <><strong>尚未发起</strong><p>发起争议后开始计算 1 小时仲裁期。</p></>}
            </div>
          </Panel>

          <Panel title="行为报告与裁决条件" subtitle="没有欺诈报告不能判有责">
            <div className="funds-panel">
              <div className="fund-row"><span>行为报告</span><strong>{audit?.exists ? "已锚定" : "未锚定"}</strong><small>{audit?.exists ? `shiftDetected=${audit.shiftDetected}` : "owner 不能判服务商有责"}</small></div>
              <div className="fund-row"><span>模型剩余质押</span><strong>{formatEth(state.registered.stake)}</strong><small>{status === 4 && state.dispute?.providerFault ? "已扣罚一半" : "当前版本质押"}</small></div>
              <div className="fund-row"><span>挑战者质押</span><strong>{dispute ? formatEth(dispute.stake || "0") : "—"}</strong><small>{dispute ? "挑战交易时锁定" : "尚未发起"}</small></div>
              <div className="fund-row"><span>结算方式</span><strong>直接转账</strong><small>v2.1 不使用 pull payment 待提取余额</small></div>
            </div>
          </Panel>

          <Panel title="争议事件" subtitle="来自当前请求的真实日志">
            <div className="event-list compact">
              {state.timeline.filter((item) => ["DisputeOpened", "DisputeResolved", "DisputeRefunded"].includes(item.event)).map((event) => (
                <div className="event-row" key={`${event.tx}-${event.event}`}>
                  <span className={`event-icon event-${event.event === "DisputeResolved" ? "danger" : "warning"}`}><Gavel size={14} /></span>
                  <div className="event-copy"><strong>{event.event === "DisputeOpened" ? "争议发起" : event.event === "DisputeResolved" ? "争议裁决" : "争议退款"}</strong><span>区块 #{event.block} · {formatTime(event.timestamp)}</span></div>
                  <Hash value={event.tx} head={8} tail={6} />
                </div>
              ))}
              {!state.timeline.some((item) => ["DisputeOpened", "DisputeResolved", "DisputeRefunded"].includes(item.event)) && <p className="muted">还没有争议事件。</p>}
            </div>
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function formatCountdown(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return `${String(hours).padStart(2, "0")} : ${String(minutes).padStart(2, "0")} : ${String(remainder).padStart(2, "0")}`;
}
