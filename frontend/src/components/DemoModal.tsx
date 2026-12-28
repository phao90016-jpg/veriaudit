import { useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Gavel, Sparkles } from "lucide-react";
import { api, ApiError } from "../api";
import { Badge, Button, Modal } from "./ui";

type Scenario = "normal" | "abnormal" | "dispute";
type DemoResult = { taskId: string; version: number; status: number; stateLabel: string; steps: Array<{ title: string; detail: string }> };

const SCENARIOS: Array<{ id: Scenario; title: string; description: string; outcome: string; tone: "teal" | "amber" | "blue"; icon: React.ReactNode }> = [
  {
    id: "normal",
    title: "场景 A · 正常推理审计",
    description: "发布者登记模型，服务商提交请求，验证者提交 TEE 执行证据，合约核验，行为审计独立锚定。",
    outcome: "结束状态：声明匹配 + 行为报告已锚定",
    tone: "teal",
    icon: <CheckCircle2 size={19} />,
  },
  {
    id: "abnormal",
    title: "场景 B · 异常证据拦截",
    description: "先故意提交错误 root 的执行证据，由合约拒绝；再提交合法 TEE 证据并完成核验。",
    outcome: "重点：错误证据不能污染请求状态",
    tone: "amber",
    icon: <AlertTriangle size={19} />,
  },
  {
    id: "dispute",
    title: "场景 C · 争议仲裁与结算",
    description: "行为报告 shiftDetected=true，挑战者质押 0.01 ETH，owner 推进仲裁期并裁决有责；v2.1 直接转账。",
    outcome: "结束状态：已裁决；不需要 Pull Payment 提取",
    tone: "blue",
    icon: <Gavel size={19} />,
  },
];

export function DemoModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [busy, setBusy] = useState<Scenario | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DemoResult | null>(null);

  const run = async (scenario: Scenario) => {
    setBusy(scenario);
    setError("");
    setResult(null);
    try {
      setResult(await api.runDemo(scenario));
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : reason instanceof Error ? reason.message : "演示运行失败");
    } finally {
      setBusy(null);
    }
  };

  const openTask = () => {
    if (!result) return;
    localStorage.setItem("veriaudit.currentTask", result.taskId);
    localStorage.setItem("veriaudit.role", "observer");
    window.location.href = "/";
  };

  return (
    <Modal
      open={open}
      title={<span className="demo-title"><Sparkles size={19} />v2.1 一键演示</span>}
      subtitle="真实调用本地链与后端；每个场景自动创建独立任务和新模型版本，不覆盖 demo-001。"
      onClose={() => { if (!busy) { setResult(null); setError(""); onClose(); } }}
      footer={result ? <Button variant="primary" icon={<ArrowRight size={15} />} onClick={openTask}>打开演示任务</Button> : <Button variant="ghost" onClick={onClose} disabled={Boolean(busy)}>关闭</Button>}
    >
      <div className="view-stack">
        {!result && (
          <>
            <div className="demo-note"><Sparkles size={16} /><div><strong>与旧原型的区别</strong><p>v2.1 的执行证据只接受 ZK/TEE；行为报告独立锚定；仲裁者是 owner；争议裁决直接转账，不存在拉取支付余额。</p></div></div>
            <div className="scenario-grid">
              {SCENARIOS.map((scenario) => (
                <button key={scenario.id} type="button" className={`scenario-card scenario-${scenario.tone}`} disabled={Boolean(busy)} onClick={() => void run(scenario.id)}>
                  <span className="scenario-top"><span className="scenario-icon">{scenario.icon}</span><Badge tone={scenario.tone === "teal" ? "success" : scenario.tone === "amber" ? "warning" : "info"}>{scenario.id === "normal" ? "A" : scenario.id === "abnormal" ? "B" : "C"}</Badge></span>
                  <h3>{scenario.title}</h3>
                  <p>{scenario.description}</p>
                  <span className="scenario-outcome"><CheckCircle2 size={13} />{scenario.outcome}</span>
                  <span className="scenario-start">{busy === scenario.id ? "正在上链执行…" : "点击运行场景"} <ArrowRight size={14} /></span>
                </button>
              ))}
            </div>
            {error && <div className="notice notice-warning"><AlertTriangle size={16} /><div><strong>演示运行失败</strong><p>{error}</p></div></div>}
          </>
        )}
        {result && (
          <div className="view-stack">
            <div className="demo-status-row">
              <div><strong>{result.taskId}</strong><small>v2.1 · 模型 v{result.version} · {result.stateLabel}</small></div>
              <div className="demo-status-right"><Badge tone="success">演示完成</Badge><span className="demo-progress-label done">链上状态：{result.stateLabel}</span></div>
            </div>
            <ul className="demo-steps">
              {result.steps.map((step, index) => (
                <li className="demo-step done" key={`${step.title}-${index}`}>
                  <span className="demo-step-index">{index + 1}</span>
                  <span><strong>{step.title}</strong><small>{step.detail}</small></span>
                  <span className="demo-step-status done">已完成</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  );
}
