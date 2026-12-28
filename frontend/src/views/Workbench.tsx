import { useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  Clock3,
  FileCheck2,
  FileText,
  Gauge,
  Plus,
  Server,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { AuditRail } from "../components/AuditRail";
import { PageHeader } from "../components/Shell";
import { Badge, Button, EmptyState, Hash, Panel, cx } from "../components/ui";
import { useApp } from "../context";
import type { State, TimelineEvent } from "../types";
import { EVENT_LABELS, EVENT_TONES, STATE_LABELS, actionHint, formatEth, formatTime, shortAddress, shortHex } from "../utils";

function stateTone(status: number) {
  if (status === 2) return "success" as const;
  if (status === 4) return "info" as const;
  if (status === 3) return "warning" as const;
  if (status === 5) return "danger" as const;
  if (status === 6) return "teal" as const;
  return "neutral" as const;
}

function eventTone(event: TimelineEvent) {
  return EVENT_TONES[event.event] || "neutral";
}

export function Workbench() {
  const { loading, state, verification, currentTask, health, tasks, selectTask, role } = useApp();
  const navigate = useNavigate();
  const currentRoleLabel = { admin: "管理员 / 仲裁者", publisher: "模型发布者", provider: "服务商", verifier: "验证者", challenger: "挑战者", observer: "只读观察者" }[role];
  const hasModel = state ? state.registered.publisher !== "0x0000000000000000000000000000000000000000" : false;
  const next = state ? actionHint(state.status, "", hasModel, state.evidence.length) : null;

  if (loading && !state) {
    return <div className="content-loading"><span className="spinner" />正在读取本地链与当前审计任务…</div>;
  }
  if (!state) {
    return (
      <EmptyState
        icon={<Gauge size={24} />}
        title="还没有可展示的审计任务"
        action={<Button variant="primary" onClick={() => navigate("/tasks")}>新建审计任务</Button>}
      >
        当前任务可能不存在或尚未创建。请选择已有任务，或在“审计任务”页创建新的推理请求。
      </EmptyState>
    );
  }

  const evidenceComplete = [hasModel, state.evidence.length > 0, Boolean(state.auditReport?.exists)];
  const completeCount = evidenceComplete.filter(Boolean).length;
  const latestEvents = [...state.timeline].slice(-5).reverse();

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="AUDIT WORKBENCH"
        title="审计什么，下一步做什么"
        description="围绕一个审计任务完成模型登记、推理请求、证据提交、联合核验与归档；所有进度来自真实合约状态。"
        actions={
          <>
            <Button variant="secondary" icon={<Plus size={15} />} onClick={() => navigate("/tasks")}>审计任务</Button>
            <Button variant="primary" icon={<FileText size={15} />} onClick={() => navigate("/report")}>查看审计报告</Button>
          </>
        }
      />

      <section className="workbench-hero">
        <div className="hero-copy">
          <div className="hero-kicker"><span className="hero-live-dot" /> CURRENT AUDIT TASK</div>
          <h2>{currentTask?.title || state.name}</h2>
          <div className="hero-meta">
            <Badge tone={stateTone(state.status)} dot>{state.stateLabel || STATE_LABELS[state.status]}</Badge>
            <span><BoxesIcon />{currentTask?.model_name || "qwen3-0.6b"} · v{currentTask?.version || 1}</span>
            <span><FileCheck2 size={14} />{state.evidence.length} 执行证据{state.auditReport?.exists ? " · 行为报告已锚定" : ""}</span>
            <span><Server size={14} />区块 #{state.blockNumber}</span>
          </div>
          <div className="hero-hints">
            <span><Clock3 size={14} />最近链上时间 {formatTime(state.timestamp)}</span>
            <span><ShieldCheck size={14} />{state.registered.active ? "模型版本已激活" : hasModel ? "模型版本已撤销" : "模型版本尚未登记"}</span>
          </div>
          <div className="hero-actions">
            <Button variant="teal" icon={<Plus size={15} />} onClick={() => navigate("/tasks/new")}>创建推理请求</Button>
            <Button variant="ghost-light" icon={<FileText size={15} />} onClick={() => navigate("/report")}>审计报告</Button>
          </div>
        </div>
        <div className="hero-stats">
          <div className="hero-stat">
            <span>审计证据完整度</span>
            <strong>{completeCount}<small> / 3</small></strong>
            <div className="mini-progress"><span style={{ width: `${(completeCount / 3) * 100}%` }} /></div>
            <small>静态身份 · 执行声明 · 行为检验</small>
          </div>
          <div className="hero-stat">
            <span>v2.1 请求指纹</span>
            <strong className="stat-mono">{state.requestHash ? shortHex(state.requestHash, 8, 6) : "未提交"}</strong>
            <small>{state.requestHash ? "本地展示指纹；链上绑定以合约字段为准" : "等待服务商提交"}</small>
          </div>
          <div className="hero-stat">
            <span>核验进度</span>
            <strong>{state.status === 2 ? "声明匹配" : state.status === 6 ? "已退款" : state.status === 7 ? "已拒绝" : state.status === 3 ? "争议中" : state.status === 4 ? "已裁决" : "待完成"}<small>{verification?.checks.filter((item) => item.status === "pass").length ?? 0}/10 项通过</small></strong>
            <small>v2.1 协议校验项，不含真实 zkML / TEE 硬件</small>
          </div>
        </div>
      </section>

      <AuditRail state={state} />

      <div className="workbench-grid">
        <div className="workbench-main">
          {next && (
            <section className="next-card">
              <div className="next-card-icon"><ArrowRight size={20} /></div>
              <div className="next-copy">
                <span className="eyebrow">NEXT ACTION</span>
                <h3>下一步：{next.title}</h3>
                <p>{next.detail}</p>
                <div className="next-meta"><Badge tone="neutral">建议角色：{next.role}</Badge><span>当前角色：{currentRoleLabel}</span></div>
              </div>
              <Button variant="primary" icon={<ArrowRight size={15} />} onClick={() => navigate(next.route)}>去处理</Button>
            </section>
          )}

          <Panel title="证据完整度" subtitle="把“证据齐全”拆成可核查的三层，而不是一个笼统的完成度。" action={<Button variant="ghost" size="sm" onClick={() => navigate("/evidence")}>打开证据中心 <ArrowRight size={14} /></Button>}>
            <div className="layer-grid">
              <LayerCard
                index="01"
                title="静态身份"
                done={hasModel}
                detail={hasModel ? "模型根与版本已登记" : "尚未登记模型版本"}
                note="回答：是哪一个模型版本？"
                icon={<ShieldCheck size={18} />}
              />
              <LayerCard
                index="02"
                title="执行证据"
                done={state.evidence.length > 0}
                detail={state.evidence.length > 0 ? "ZK/TEE 执行证据已签名" : "等待验证者签名出证"}
                note="回答：谁为哪次请求出证？"
                icon={<FileCheck2 size={18} />}
              />
              <LayerCard
                index="03"
                title="行为审计"
                done={Boolean(state.auditReport?.exists)}
                detail={state.auditReport?.exists ? "行为审计报告已独立锚定" : "尚未锚定行为报告"}
                note="回答：输出行为是否像声明模型？"
                icon={<Activity size={18} />}
              />
            </div>
            <div className="layer-note"><TriangleAlert size={14} />v2.1：行为审计报告只用于争议，不能单独把请求变成 Verified；执行证据仍需 ZK/TEE。</div>
          </Panel>

          <Panel title="最新链上事件" subtitle="事件按真实日志排列；点击可在审计浏览器中展开。" action={<Button variant="ghost" size="sm" onClick={() => navigate("/explorer")}>全部事件 <ArrowRight size={14} /></Button>}>
            {latestEvents.length ? (
              <div className="event-list">
                {latestEvents.map((event) => (
                  <div className="event-row" key={`${event.tx}-${event.event}`}>
                    <span className={cx("event-icon", `event-${eventTone(event)}`)}><EventIcon /></span>
                    <div className="event-copy">
                      <strong>{EVENT_LABELS[event.event] || event.event}</strong>
                      <span>区块 #{event.block} · {formatTime(event.timestamp)}</span>
                    </div>
                    <Hash value={event.tx} head={8} tail={6} />
                  </div>
                ))}
              </div>
            ) : <p className="muted">当前任务还没有链上事件。提交模型或请求后会出现在这里。</p>}
          </Panel>
        </div>

        <aside className="workbench-side">
          <Panel title="运行态势" subtitle="本地区块链与部署状态">
            <div className="network-summary">
              <div className={cx("status-line", health?.codeMatches ? "status-good" : "status-bad")}><span className="status-dot" />{health?.codeMatches ? "合约字节码与部署记录一致" : "合约字节码与部署记录不一致"}</div>
              <div className="kv-list">
                <div><span>网络</span><strong>Hardhat Local · {health?.chainId ?? 31337}</strong></div>
                <div><span>最新区块</span><strong>#{health?.blockNumber ?? state.blockNumber}</strong></div>
                <div><span>合约</span><Hash value={state.contract} head={8} tail={6} /></div>
                <div><span>模型最低质押</span><strong>{formatEth(health?.minStake || state.registered.stake)}</strong></div>
                <div><span>挑战期</span><strong>1 小时</strong></div>
              </div>
            </div>
          </Panel>

          <Panel title="最近审计任务" subtitle="任务元数据保存在本地 SQLite；链上状态以合约为准。" action={<Button variant="ghost" size="sm" onClick={() => navigate("/tasks")}>全部 <ArrowRight size={14} /></Button>}>
            <div className="task-list">
              {tasks.slice(0, 5).map((task) => (
                <button key={task.id} type="button" className={cx("task-row", task.id === state.name && "active")} onClick={() => { selectTask(task.id); navigate("/"); }}>
                  <span className="task-row-icon"><FileCheck2 size={16} /></span>
                  <span className="task-row-copy"><strong>{task.title}</strong><small>{task.id} · {task.model_name} v{task.version}</small></span>
                  <Badge tone={task.source === "manual" ? "neutral" : "teal"}>{task.source === "manual" ? "手动" : "演示"}</Badge>
                </button>
              ))}
            </div>
          </Panel>

          <div className="side-cta">
            <div className="side-cta-icon"><ShieldCheck size={18} /></div>
            <div><strong>v2.1 协议边界</strong><p>行为审计只锚定；仲裁者仍是 owner；不包含真实 zkML 或 TEE 硬件。</p></div>
            <Button variant="secondary" size="sm" onClick={() => navigate("/redteam")}>红队验收</Button>
          </div>
        </aside>
      </div>
    </div>
  );
}

function BoxesIcon() {
  return <CircleDashed size={14} />;
}

function EventIcon() {
  return <CheckCircle2 size={15} />;
}

function LayerCard({ index, title, done, detail, note, icon }: { index: string; title: string; done: boolean; detail: string; note: string; icon: React.ReactNode }) {
  return (
    <div className={cx("layer-card", done && "layer-done")}>
      <div className="layer-top"><span className="layer-index">{index}</span><span className="layer-icon">{icon}</span></div>
      <div className="layer-title"><strong>{title}</strong>{done ? <Badge tone="success">已具备</Badge> : <Badge tone="warning">待补充</Badge>}</div>
      <p>{detail}</p>
      <small>{note}</small>
    </div>
  );
}

