import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowDownToLine,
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
import { STATE_LABELS, formatEth, formatTime, shortHex } from "../utils";

export function DisputeCenter() {
  const { currentTask, state, role, notify, refresh } = useApp();
  const navigate = useNavigate();
  const [claim, setClaim] = useState("报告摘要与输出承诺存在差异");
  const [reason, setReason] = useState("仲裁者裁定服务商有责");
  const [fault, setFault] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [raw, setRaw] = useState("");

  if (!currentTask || !state) {
    return <EmptyState icon={<Scale size={24} />} title="请先选择审计任务" action={<Button onClick={() => navigate("/tasks")}>选择任务</Button>}>争议必须绑定到一个已核验或已过期的请求。</EmptyState>;
  }

  const dispute = state.dispute;
  const status = state.status;
  const canChallenge = [2, 5, 6].includes(status) && !dispute;
  const remaining = dispute ? Math.max(0, dispute.deadline - state.timestamp) : 0;
  const isOpen = status === 3;
  const resolved = status === 4;
  const providerPending = state.pending.provider !== "0";
  const challengerPending = state.pending.challenger !== "0";
  const challengeStake = dispute ? 10_000_000_000_000_000n : 0n;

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
        description="挑战者质押、挑战期、独立仲裁、服务商罚没与拉取支付都有明确状态和链上记录。"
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
              <div><span>服务商</span><span className="mono">{shortHex(state.request.provider, 12, 8)}</span></div>
              <div><span>证据</span><strong>{state.evidence.length} 份</strong></div>
            </div>
            <div className="evidence-link-row">
              <Button variant="secondary" size="sm" onClick={() => navigate("/evidence")}>查看证据材料</Button>
              <Button variant="ghost" size="sm" onClick={() => navigate("/report")}>查看审计报告</Button>
            </div>
          </Panel>

          {!dispute && (
            <Panel title="发起挑战" subtitle="在挑战窗口内质押 0.01 ETH，并提交挑战依据">
              {!canChallenge && <div className="notice notice-info"><Clock3 size={16} /><div><strong>当前状态不能发起挑战</strong><p>只有已核验、待核验或已过期，且尚未裁决的请求可以挑战。</p></div></div>}
              <div className="form-stack">
                <Field label="挑战依据" hint="挑战依据会以 keccak256 写入链上，原文请保存在审计材料中。"><textarea className="input textarea" rows={3} value={claim} onChange={(event) => setClaim(event.target.value)} disabled={!canChallenge} /></Field>
                <div className="challenge-row">
                  <div><span>挑战质押</span><strong>0.01 ETH</strong><small>由挑战者账户支付</small></div>
                  <div><span>挑战窗口</span><strong>证据截止后 1 小时</strong><small>到期后仲裁者可裁决</small></div>
                </div>
                {role !== "challenger" && <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>当前角色不是挑战者</strong><p>切换为“挑战者”后提交；后端与合约会校验角色和质押。</p></div></div>}
                <Button variant="danger" icon={<Scale size={15} />} loading={busy === "发起挑战"} disabled={!canChallenge || role !== "challenger"} onClick={() => void invoke("发起挑战", () => api.challenge({ name: currentTask.id, claim }, role))}>质押 0.01 ETH 并发起挑战</Button>
              </div>
            </Panel>
          )}

          {dispute && (
            <Panel title="挑战方陈述与证据" subtitle="挑战材料是人工提交的声明，不等于最终裁决">
              <div className="statement-card"><span className="statement-icon"><Scale size={18} /></span><div><strong>{dispute.challenger === state.request.provider ? "争议记录" : "挑战者"}</strong><p className="mono">{dispute.challenger}</p><small>挑战理由摘要 <Hash value={dispute.reason} head={10} tail={8} /></small></div></div>
              <div className="two-note-grid">
                <div className="mini-note"><strong>争议时间线</strong><p>发起：{formatTime(state.timeline.find((item) => item.event === "DisputeOpened")?.timestamp)}</p><p>裁决：{resolved ? formatTime(state.timeline.find((item) => item.event === "DisputeResolved")?.timestamp) : "尚未裁决"}</p></div>
                <div className="mini-note"><strong>责任判定</strong><p>{resolved ? (dispute.providerFault ? "服务商有责" : "误报 / 服务商无责") : "等待独立仲裁者"}</p><p>{resolved ? "已写入 DisputeResolved 事件" : "尚未写入最终责任"}</p></div>
              </div>
              {!resolved && role !== "judge" && <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>当前角色不是仲裁者</strong><p>推进时间与裁决需要独立仲裁者账户；页面的“推进时间”只对本地测试链生效。</p></div></div>}
              {!resolved && (
                <div className="form-stack judge-form">
                  <div className="form-section-label">仲裁操作</div>
                  <Field label="裁决理由" hint="理由会以 keccak256 写入链上；empty 理由会被合约拒绝。"><textarea className="input textarea" rows={2} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
                  <label className="checkbox-row"><input type="checkbox" checked={fault} onChange={(event) => setFault(event.target.checked)} /><span>服务商有责（罚没模型质押的一半，挑战者获得 0.015 ETH 待提取余额）</span></label>
                  <div className="judge-actions">
                    <Button variant="secondary" icon={<TimerReset size={15} />} loading={busy === "推进挑战期"} disabled={role !== "judge" && role !== "admin" || remaining > 0} onClick={() => void invoke("推进挑战期", () => api.advance({ name: currentTask.id }, role))}>推进到裁决时间（仅本地链）</Button>
                    <Button variant="primary" icon={<Gavel size={15} />} loading={busy === "仲裁裁决"} disabled={role !== "judge"} onClick={() => void invoke("仲裁裁决", () => api.resolve({ name: currentTask.id, fault, reason }, role))}>仲裁裁决</Button>
                  </div>
                  <p className="form-footnote">本地演示会调用 Hardhat 的 evm_setNextBlockTimestamp 与 evm_mine；该操作影响整条本地测试链。</p>
                </div>
              )}
            </Panel>
          )}

          {resolved && (
            <Panel title="裁决与归档" subtitle="争议结束后，状态不会回到已核验">
              <div className="resolution-card"><CheckCircle2 size={22} /><div><strong>{state.dispute?.providerFault ? "服务商有责" : "误报 / 服务商无责"}</strong><p>{state.dispute?.providerFault ? `模型质押已减半；挑战者结算额度 0.015 ETH${challengerPending ? "，当前仍在待提取余额中。" : "，已由挑战者提取。"}` : `挑战者质押 0.01 ETH 归服务商${providerPending ? "，当前待服务商提取。" : "，已由服务商提取。"}`}</p></div></div>
              <div className="evidence-link-row"><Button variant="primary" icon={<ArrowRight size={15} />} onClick={() => navigate("/report")}>查看最终审计报告</Button></div>
            </Panel>
          )}
        </div>

        <aside className="view-stack">
          <Panel title="挑战倒计时" subtitle="本地链时间；演示可推进">
            <div className="countdown-card">
              <span className="countdown-icon"><Clock3 size={18} /></span>
              {dispute ? (
                <>
                  <strong>{remaining > 0 ? formatCountdown(remaining) : "挑战期已结束"}</strong>
                  <p>截止 {formatTime(dispute.deadline)}</p>
                  <div className="mini-progress"><span style={{ width: `${remaining > 0 ? Math.min(100, Math.max(8, (remaining / 3600) * 100)) : 100}%` }} /></div>
                  {resolved && <Badge tone="info">已裁决</Badge>}
                </>
              ) : <><strong>尚未发起</strong><p>发起争议后开始计算 1 小时挑战期。</p></>}
            </div>
          </Panel>

          <Panel title="资金流向" subtitle="质押、罚没与待提取余额">
            <div className="funds-panel">
              <div className="fund-row"><span>模型剩余质押</span><strong>{formatEth(state.registered.stake)}</strong><small>{state.dispute?.providerFault ? "已扣罚一半" : "当前版本质押"}</small></div>
              <div className="fund-row"><span>挑战者质押</span><strong>{dispute ? formatEth(challengeStake) : "—"}</strong><small>{dispute ? "挑战交易时锁定" : "尚未发起"}</small></div>
              <div className="fund-row"><span>服务商待提取</span><strong>{formatEth(state.pending.provider)}</strong><small>{providerPending ? "可提取" : "暂无余额"}</small></div>
              <div className="fund-row"><span>挑战者待提取</span><strong>{formatEth(state.pending.challenger)}</strong><small>{challengerPending ? "可提取" : "暂无余额"}</small></div>
            </div>
            <div className="withdraw-actions">
              <Button variant="secondary" size="sm" icon={<ArrowDownToLine size={14} />} loading={busy === "服务商提取"} disabled={!providerPending || role !== "provider"} onClick={() => void invoke("服务商提取", () => api.withdraw({ name: currentTask.id }, "provider"))}>服务商提取</Button>
              <Button variant="secondary" size="sm" icon={<ArrowDownToLine size={14} />} loading={busy === "挑战者提取"} disabled={!challengerPending || role !== "challenger"} onClick={() => void invoke("挑战者提取", () => api.withdraw({ name: currentTask.id }, "challenger"))}>挑战者提取</Button>
            </div>
            <div className="notice notice-warning"><AlertTriangle size={16} /><div><strong>拉取支付</strong><p>裁决只更新待提取余额；余额必须由收款方自己调用 withdraw，合约不主动推送。</p></div></div>
          </Panel>

          <Panel title="争议事件" subtitle="来自当前请求的真实日志">
            <div className="event-list compact">
              {state.timeline.filter((item) => ["DisputeOpened", "DisputeResolved", "Withdrawn"].includes(item.event)).map((event) => (
                <div className="event-row" key={`${event.tx}-${event.event}`}>
                  <span className={`event-icon event-${event.event === "DisputeResolved" ? "danger" : "warning"}`}><Gavel size={14} /></span>
                  <div className="event-copy"><strong>{event.event === "DisputeOpened" ? "争议发起" : event.event === "DisputeResolved" ? "争议裁决" : "资金提取"}</strong><span>区块 #{event.block} · {formatTime(event.timestamp)}</span></div>
                  <Hash value={event.tx} head={8} tail={6} />
                </div>
              ))}
              {!state.timeline.some((item) => ["DisputeOpened", "DisputeResolved"].includes(item.event)) && <p className="muted">还没有争议事件。</p>}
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
