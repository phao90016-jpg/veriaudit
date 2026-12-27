import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock3,
  FileCheck2,
  Gavel,
  LoaderCircle,
  ShieldCheck,
} from "lucide-react";
import type { ReactNode } from "react";
import type { State, TimelineEvent } from "../types";
import { formatTime, shortHex } from "../utils";
import { cx } from "./ui";

type RailState = "done" | "active" | "waiting" | "blocked" | "idle";
type Node = {
  id: string;
  title: string;
  state: RailState;
  label: string;
  time: string;
  role: string;
  route: string;
  tx: string;
  hint: string;
  icon: ReactNode;
};

const STATE_LABEL: Record<RailState, string> = {
  done: "已完成",
  active: "处理中",
  waiting: "等待处理",
  blocked: "核验异常",
  idle: "未开始",
};

function findEvent(timeline: TimelineEvent[], names: string[]) {
  return [...timeline].reverse().find((event) => names.includes(event.event));
}

function nodeStateClass(state: RailState) {
  return `rail-node rail-${state}`;
}

export function AuditRail({ state }: { state: State }) {
  const navigate = useNavigate();
  const hasModel = state.registered.publisher !== "0x0000000000000000000000000000000000000000";
  const status = state.status;
  const event = (names: string[]) => findEvent(state.timeline, names);

  const modelEvent = event(["ModelRegistered"]);
  const requestEvent = event(["RequestSubmitted"]);
  const evidenceEvent = event(["EvidenceSubmitted"]);
  const verifyEvent = event(["RequestVerified"]);
  const disputeEvent = event(["DisputeResolved"]);
  const modelState: RailState = !hasModel ? "idle" : state.registered.active ? "done" : "blocked";
  const modelLabel = !hasModel ? "未开始" : state.registered.active ? "已完成" : "核验异常";
  const requestState: RailState = status >= 1 ? "done" : hasModel ? "waiting" : "idle";
  const evidenceState: RailState = state.evidence.length > 0 ? "done" : status === 1 ? "waiting" : status === 5 ? "blocked" : "idle";
  const evidenceLabel = state.evidence.length > 0 ? "已完成" : status === 1 ? "等待处理" : status === 5 ? "已过期" : "未开始";
  const verifyState: RailState = [2, 3, 4].includes(status) ? "done" : status === 6 ? "active" : status === 5 ? "blocked" : status === 1 ? "waiting" : "idle";
  const verifyLabel = [2, 3, 4].includes(status) ? "已完成" : status === 6 ? "处理中" : status === 5 ? "已过期" : status === 1 ? "等待处理" : "未开始";
  const archiveState: RailState = [2, 4].includes(status) ? "done" : status === 3 ? "waiting" : "idle";
  const archiveLabel = status === 4 ? "已归档" : status === 2 ? "已完成" : status === 3 ? "等待处理" : "未开始";
  const disputeState: RailState = status === 3 ? "active" : status === 4 ? "done" : "idle";
  const disputeLabel = status === 3 ? "争议中" : status === 4 ? "已裁决" : "未开始";

  const nodes: Node[] = [
    {
      id: "model",
      title: "模型登记",
      state: modelState,
      label: modelLabel,
      time: modelEvent ? formatTime(modelEvent.timestamp) : "—",
      role: "发布者 / 服务商",
      route: "/models",
      tx: modelEvent?.tx || "",
      hint: hasModel ? (state.registered.active ? "查看版本根与质押" : "版本已撤销，查看原因") : "登记模型清单根",
      icon: <ShieldCheck size={17} />,
    },
    {
      id: "request",
      title: "推理请求",
      state: requestState,
      label: requestState === "done" ? "已完成" : STATE_LABEL[requestState],
      time: requestEvent ? formatTime(requestEvent.timestamp) : "—",
      role: "服务商",
      route: "/tasks/new",
      tx: requestEvent?.tx || "",
      hint: requestState === "done" ? "查看请求承诺" : "填写推理参数并提交",
      icon: <FileCheck2 size={17} />,
    },
    {
      id: "evidence",
      title: "证据提交",
      state: evidenceState,
      label: evidenceLabel,
      time: evidenceEvent ? formatTime(evidenceEvent.timestamp) : "—",
      role: "授权验证者",
      route: "/evidence",
      tx: evidenceEvent?.tx || "",
      hint: state.evidence.length > 0 ? "查看签名信封与 Scope" : status === 1 ? "上传报告并签名出证" : "等待请求进入待出证",
      icon: <Gavel size={17} />,
    },
    {
      id: "verify",
      title: "联合核验",
      state: verifyState,
      label: verifyLabel,
      time: verifyEvent ? formatTime(verifyEvent.timestamp) : "—",
      role: "任意审计方",
      route: "/verification",
      tx: verifyEvent?.tx || "",
      hint: status === 6 ? "逐项检查十项协议条件" : status === 2 ? "查看核验依据" : "等待证据提交",
      icon: <CheckCircle2 size={17} />,
    },
    {
      id: "archive",
      title: "审计归档",
      state: archiveState,
      label: archiveLabel,
      time: status === 4 && disputeEvent ? formatTime(disputeEvent.timestamp) : verifyEvent ? formatTime(verifyEvent.timestamp) : "—",
      role: "审计方",
      route: "/report",
      tx: status === 4 ? disputeEvent?.tx || "" : verifyEvent?.tx || "",
      hint: status === 2 ? "导出审计报告" : status === 4 ? "查看最终结算与报告" : "核验完成后归档",
      icon: <FileCheck2 size={17} />,
    },
  ];

  const renderNode = (node: Node) => {
    const icon = node.state === "active" ? <LoaderCircle size={17} className="spin" /> : node.state === "blocked" ? <AlertTriangle size={17} /> : node.state === "idle" ? <Circle size={17} /> : node.icon;
    return (
      <button
        key={node.id}
        type="button"
        className={nodeStateClass(node.state)}
        onClick={() => navigate(node.route)}
        title={`${node.title} · ${node.label} · ${node.hint}`}
      >
        <span className="rail-icon">{icon}</span>
        <span className="rail-copy">
          <span className="rail-top"><strong>{node.title}</strong><span className="rail-time">{node.time !== "—" ? node.time.slice(5, 16) : "—"}</span></span>
          <span className="rail-label"><i />{node.label}</span>
          <span className="rail-sub">{node.role}</span>
          <span className="rail-sub rail-hint">{node.hint}</span>
        </span>
      </button>
    );
  };

  return (
    <section className="audit-rail-card" aria-label="推理审计线路">
      <div className="rail-head">
        <div>
          <span className="eyebrow">AUDIT RAIL</span>
          <h2>推理审计线路</h2>
        </div>
        <div className="rail-legend">
          <span><i className="legend-dot legend-done" />已完成</span>
          <span><i className="legend-dot legend-waiting" />等待</span>
          <span><i className="legend-dot legend-blocked" />异常</span>
          <span className="rail-note">业务进度来自链上状态，与当前浏览页面无关</span>
        </div>
      </div>
      <div className="rail-track">
        {nodes.map((node, index) => (
          <div className="rail-segment" key={node.id}>
            {renderNode(node)}
            {index < nodes.length - 1 && <span className={cx("rail-connector", nodes[index + 1].state === "done" && "rail-connector-done")} aria-hidden="true" />}
          </div>
        ))}
      </div>
      <div className="rail-branch">
        <span className="rail-branch-line" aria-hidden="true" />
        <button type="button" className={cx("rail-node", "rail-branch-node", `rail-${disputeState}`)} onClick={() => navigate("/dispute")} title={`争议仲裁 · ${disputeLabel}`}>
          <span className="rail-icon"><Gavel size={17} /></span>
          <span className="rail-copy">
            <span className="rail-top"><strong>争议仲裁</strong><span className="rail-time">{formatTime(event(["DisputeOpened", "DisputeResolved"])?.timestamp)}</span></span>
            <span className="rail-label"><i />{disputeLabel}</span>
            <span className="rail-sub">挑战者 → 独立仲裁者</span>
            <span className="rail-sub rail-hint">{status === 3 ? "等待挑战期结束" : status === 4 ? "查看裁决与资金结算" : "核验后若有异议可发起"}</span>
          </span>
        </button>
        <span className="rail-branch-caption">核验后分支</span>
      </div>
    </section>
  );
}
