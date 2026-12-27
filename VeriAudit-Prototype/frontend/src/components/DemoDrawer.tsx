import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleDot,
  FileText,
  Gauge,
  Pause,
  Play,
  RefreshCcw,
  Scale,
  Sparkles,
  TerminalSquare,
} from "lucide-react";
import { api, ApiError } from "../api";
import { useApp } from "../context";
import type { RoleId } from "../types";
import { Badge, Button, Drawer, cx } from "./ui";

type ScenarioId = "A" | "B" | "C";
type StepResult = { detail?: string; expectedFailure?: boolean; raw?: string };
type DemoStep = {
  id: string;
  title: string;
  role: RoleId;
  roleLabel: string;
  description: string;
  tip: string;
  action: () => Promise<StepResult>;
};

type DemoLog = {
  index: number;
  title: string;
  status: "done" | "expected" | "error";
  detail?: string;
  raw?: string;
  at: string;
};

const SCENARIOS: Array<{
  id: ScenarioId;
  title: string;
  label: string;
  summary: string;
  outcome: string;
  icon: React.ReactNode;
  tone: string;
}> = [
  {
    id: "A",
    title: "正常推理审计",
    label: "场景 A",
    summary: "登记模型 → 提交推理请求 → 签名出证 → 联合核验 → 审计归档。",
    outcome: "已核验 + 可导出报告",
    icon: <CheckCircle2 size={20} />,
    tone: "teal",
  },
  {
    id: "B",
    title: "异常证据识别",
    label: "场景 B",
    summary: "提交与模型根不一致的证据，观察合约拒绝原因，再提交符合要求的证据。",
    outcome: "合约拒绝 + 修正后核验",
    icon: <AlertTriangle size={20} />,
    tone: "amber",
  },
  {
    id: "C",
    title: "争议仲裁与资金结算",
    label: "场景 C",
    summary: "在核验后发起争议、推进挑战期、独立仲裁、提取余额并归档。",
    outcome: "已裁决 + 资金结算",
    icon: <Scale size={20} />,
    tone: "blue",
  },
];

const MODEL_NAME = "qwen3-0.6b";

function reportFor(task: string, version: number, scenario: ScenarioId) {
  return JSON.stringify({
    schema: "veriaudit.report.v1",
    request: task,
    model: { id: MODEL_NAME, version },
    kind: "behavior",
    assertion: scenario === "C" ? "教学案例：报告摘要与输出承诺存在差异。" : "教学示例：验证者声明本次输出与请求承诺一致。",
    behavior: {
      mmd2: 0.062,
      p_value: 0.002,
      confidence: [0.031, 0.098],
      sample_size: 100,
    },
    source: "teaching-demo",
    limitations: "这是教学示例报告，不是本次真实模型推理的独立证明，也不代表真实 MMD 检验结果。",
  }, null, 2);
}

function buildSteps(scenario: ScenarioId, task: string, version: number): DemoStep[] {
  const report = reportFor(task, version, scenario);
  const request = {
    name: task,
    modelName: MODEL_NAME,
    version,
    input: {
      system: "你是 VeriAudit 的教学演示助手。",
      user: "请说明你使用的模型版本、推理配置和本次输出的依据。",
      tools: [],
    },
    output: "本次回答来自声明模型版本，配置与请求承诺一致。",
    config: {
      temperature: 0.2,
      top_p: 0.9,
      max_tokens: 256,
      seed: 42,
      system: "你是 VeriAudit 的教学演示助手。",
      tools: [],
    },
  };
  const register: DemoStep = {
    id: "register",
    title: "登记模型版本",
    role: "provider",
    roleLabel: "发布者 / 服务商",
    description: "把模型清单根登记到模型注册表，并缴纳 0.01 ETH 质押。演示会使用新的模型版本，避免与历史任务绑定。",
    tip: "模型名 + 版本会生成唯一的 modelKey；请求绑定的是这个版本键，而不是模型名字符串。",
    action: async () => {
      const result = await api.registerModel(MODEL_NAME, version, "provider");
      return { detail: result.skipped ? "版本已存在，复用当前登记" : `版本 v${version} 已登记，根与小写清单一致` };
    },
  };
  const submitRequest: DemoStep = {
    id: "request",
    title: "提交推理请求",
    role: "provider",
    roleLabel: "服务商",
    description: "输入、输出、配置先规范化，再计算哈希并写入请求快照。请求同时绑定模型版本与出证截止时间。",
    tip: "链上只存哈希承诺，不存提示词和输出明文；任何字段变化都会改变 requestHash。",
    action: async () => {
      const result = await api.submitRequest(request, "provider");
      return { detail: `请求承诺已提交；inputHash ${String(result.inputHash).slice(0, 12)}…` };
    },
  };
  const evidence: DemoStep = {
    id: "evidence",
    title: "签名并提交证据",
    role: "verifier",
    roleLabel: "授权验证者",
    description: "验证者计算报告摘要，用 EIP-712 签名绑定 requestId、requestHash、Scope、时间和 Nonce；合约验签后进入待核验。",
    tip: "签名证明“谁为哪次请求出了哪份报告”，不证明报告内容为真。",
    action: async () => {
      const result = await api.submitEvidence({ name: task, modelName: MODEL_NAME, version, kind: 3, report }, "verifier");
      return { detail: `证据摘要 ${String(result.digest).slice(0, 12)}…；nonce 已写入链上 evidence` };
    },
  };
  const verify: DemoStep = {
    id: "verify",
    title: "联合核验",
    role: "verifier",
    roleLabel: "授权验证者",
    description: "核验请求进入已核验状态。页面会把协议可检查项逐项展开，同时明确标注可信验证者边界。",
    tip: "核验通过 = 签名、绑定、Scope 和时间满足协议；不等于模型真实执行已被独立证明。",
    action: async () => {
      await api.verify({ name: task, modelName: MODEL_NAME, version }, "verifier");
      return { detail: "请求状态已变为已核验" };
    },
  };
  const archive: DemoStep = {
    id: "archive",
    title: "审计归档",
    role: "observer",
    roleLabel: "审计观察者",
    description: "把模型身份、请求承诺、证据、核验项、链上事件和信任边界汇总成可导出的审计报告。",
    tip: "报告会明确写出：可信验证者、可信仲裁者、未实现真实 zkML/TEE。",
    action: async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      return { detail: "审计报告已可由报告页导出 JSON 或打印为 PDF" };
    },
  };

  if (scenario === "B") {
    return [
      register,
      submitRequest,
      {
        id: "invalid",
        title: "提交不一致证据",
        role: "verifier",
        roleLabel: "授权验证者",
        description: "故意把证据 Scope 的 modelRoot 改成全零，模拟验证者提交与登记模型根不一致的报告。",
        tip: "这不是前端拦截，而是真正把交易发给合约，由合约 revert；页面保留原始错误供展开查看。",
        action: async () => {
          const result = await api.submitEvidence({ name: task, modelName: MODEL_NAME, version, kind: 3, report, invalid: true }, "verifier") as {
            rejected?: boolean; error?: string; raw?: string;
          };
          if (result.rejected) {
            return { detail: `合约已拒绝：${result.error}`, expectedFailure: true, raw: String(result.raw || "") };
          }
          throw new Error("合约没有按预期拒绝不一致的证据");
        },
      },
      evidence,
      verify,
      archive,
    ];
  }

  if (scenario === "C") {
    return [
      register,
      submitRequest,
      evidence,
      verify,
      {
        id: "challenge",
        title: "发起争议",
        role: "challenger",
        roleLabel: "挑战者",
        description: "挑战者提交挑战依据并质押 0.01 ETH；请求进入争议状态，等待挑战期结束。",
        tip: "挑战不是“删除核验结果”，而是在链上建立一个新的争议状态。",
        action: async () => {
          const result = await api.challenge({ name: task, claim: "教学案例：报告摘要与输出承诺存在差异" }, "challenger");
          return { detail: `质押已锁定；争议交易 ${String(result.hash).slice(0, 12)}…` };
        },
      },
      {
        id: "advance",
        title: "推进挑战期",
        role: "judge",
        roleLabel: "独立仲裁者",
        description: "本地演示把测试链时间推进到争议截止时间。该操作会影响整条本地链，只用于教学演示。",
        tip: "这不是跳过仲裁，而是让本地链时间满足“到期后才能裁决”的合约条件。",
        action: async () => {
          const result = await api.advance({ name: task }, "judge");
          return { detail: `测试链已推进到区块 #${result.blockNumber}` };
        },
      },
      {
        id: "resolve",
        title: "独立仲裁裁决",
        role: "judge",
        roleLabel: "独立仲裁者",
        description: "仲裁者裁定服务商有责：模型质押减半，挑战者获得挑战金加一半质押的待提取余额。",
        tip: "合约只执行裁决结果和资金规则；仲裁者的判断仍然是可信假设。",
        action: async () => {
          const result = await api.resolve({ name: task, fault: true, reason: "教学案例：报告与输出承诺存在差异" }, "judge");
          return { detail: `裁决已上链；结算交易 ${String(result.hash).slice(0, 12)}…` };
        },
      },
      {
        id: "withdraw",
        title: "提取结算余额",
        role: "challenger",
        roleLabel: "挑战者",
        description: "挑战者提取 0.015 ETH 待提取余额，验证拉取支付；资金不会由合约直接推送到账户。",
        tip: "Pull payment：胜方主动调用 withdraw，避免合约向未知账户直接转账的风险。",
        action: async () => {
          await api.withdraw({ name: task }, "challenger");
          return { detail: "挑战者余额已提取；可继续查看裁决与资金记录" };
        },
      },
      archive,
    ];
  }

  return [register, submitRequest, evidence, verify, archive];
}

export function DemoDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { createTask, refresh, notify, setRole } = useApp();
  const navigate = useNavigate();
  const [scenario, setScenario] = useState<ScenarioId | null>(null);
  const [taskName, setTaskName] = useState("");
  const [version, setVersion] = useState(1);
  const [steps, setSteps] = useState<DemoStep[]>([]);
  const [index, setIndex] = useState(0);
  const [viewIndex, setViewIndex] = useState(0);
  const [logs, setLogs] = useState<DemoLog[]>([]);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(false);
  const [error, setError] = useState("");
  const [raw, setRaw] = useState("");
  const [started, setStarted] = useState(false);
  const [starting, setStarting] = useState(false);

  const finished = started && index >= steps.length && steps.length > 0;
  const activeStep = steps[viewIndex] ?? steps[Math.max(0, index - 1)] ?? steps[0];
  const activeLog = logs.find((item) => item.index === viewIndex);
  const selectedScenario = SCENARIOS.find((item) => item.id === scenario);

  useEffect(() => {
    if (!auto || busy || !started || index >= steps.length) return;
    const timer = window.setTimeout(() => {
      void runStep(index);
    }, 1050);
    return () => window.clearTimeout(timer);
    // runStep is intentionally recreated with the current task state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, busy, started, index, steps.length]);

  const reset = () => {
    setScenario(null);
    setTaskName("");
    setVersion(1);
    setSteps([]);
    setIndex(0);
    setViewIndex(0);
    setLogs([]);
    setError("");
    setRaw("");
    setAuto(false);
    setStarted(false);
    setBusy(false);
  };

  const start = async (id: ScenarioId) => {
    setStarting(true);
    setError("");
    setRaw("");
    try {
      setRole("provider");
      const modelData = await api.models();
      const maxVersion = modelData.models.filter((item) => item.name === MODEL_NAME).reduce((max, item) => Math.max(max, item.version), 0);
      const nextVersion = maxVersion + 1;
      const nextTask = `demo-${id.toLowerCase()}-${Date.now().toString(36).slice(-6)}`;
      const created = await createTask({
        id: nextTask,
        title: `演示 ${id} · ${SCENARIOS.find((item) => item.id === id)?.title}`,
        modelName: MODEL_NAME,
        version: nextVersion,
        source: `demo-${id}`,
      });
      setScenario(id);
      setTaskName(created.id);
      setVersion(nextVersion);
      setSteps(buildSteps(id, created.id, nextVersion));
      setIndex(0);
      setViewIndex(0);
      setLogs([]);
      setStarted(true);
      setAuto(false);
      if (id === "B") setRole("verifier");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法创建演示任务");
      notify("error", "演示初始化失败", reason instanceof Error ? reason.message : undefined);
    } finally {
      setStarting(false);
    }
  };

  async function runStep(stepIndex: number) {
    if (busy || stepIndex >= steps.length) return;
    const step = steps[stepIndex];
    if (!step) return;
    setBusy(true);
    setError("");
    setRaw("");
    setRole(step.role);
    setViewIndex(stepIndex);
    try {
      const result = await step.action();
      const newLog: DemoLog = {
        index: stepIndex,
        title: step.title,
        status: result.expectedFailure ? "expected" : "done",
        detail: result.detail,
        raw: result.raw,
        at: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      };
      setLogs((items) => [...items.filter((item) => item.index !== stepIndex), newLog]);
      const next = stepIndex + 1;
      setIndex(next);
      setViewIndex(next < steps.length ? next : stepIndex);
      await refresh();
      if (next >= steps.length) {
        setAuto(false);
        notify("success", "演示场景已完成", selectedScenario?.outcome);
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "演示步骤失败";
      const failure: DemoLog = {
        index: stepIndex,
        title: step.title,
        status: "error",
        detail: message,
        raw: reason instanceof ApiError ? reason.raw : "",
        at: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      };
      setLogs((items) => [...items.filter((item) => item.index !== stepIndex), failure]);
      setError(message);
      setRaw(failure.raw || "");
      setAuto(false);
      notify("error", `第 ${stepIndex + 1} 步未完成`, message);
    } finally {
      setBusy(false);
    }
  }

  const progress = steps.length ? Math.round((Math.min(index, steps.length) / steps.length) * 100) : 0;
  const canAuto = started && !finished && !busy;
  const scenarioBadge = selectedScenario ? <Badge tone="teal">{selectedScenario.label}</Badge> : null;

  return (
    <Drawer
      open={open}
      onClose={() => {
        setAuto(false);
        onClose();
      }}
      title={<span className="demo-title"><Sparkles size={19} />答辩演示模式</span>}
      subtitle="用真实链上交易讲完一条完整的推理审计线路；可单步、自动、暂停并回看记录。"
      footer={started ? (
        <div className="demo-footer">
          <span><CircleDot size={13} /> 当前步骤以链上真实状态为准</span>
          <div className="demo-footer-actions">
            <Button variant="ghost" size="sm" icon={<RefreshCcw size={14} />} onClick={reset} disabled={busy}>切换场景</Button>
            {finished ? (
              <Button variant="primary" size="sm" icon={<FileText size={14} />} onClick={() => { onClose(); navigate("/report"); }}>打开审计报告</Button>
            ) : (
              <>
                <Button variant="ghost" size="sm" icon={<ArrowLeft size={14} />} onClick={() => setViewIndex(Math.max(0, index - 1))} disabled={index === 0}>上一步查看</Button>
                <Button variant="secondary" size="sm" icon={auto ? <Pause size={14} /> : <Play size={14} />} onClick={() => setAuto((value) => !value)} disabled={!canAuto}>{auto ? "暂停自动" : "自动演示"}</Button>
                <Button variant="primary" size="sm" icon={<ArrowRight size={14} />} loading={busy} onClick={() => void runStep(index)} disabled={busy || finished}>下一步</Button>
              </>
            )}
          </div>
        </div>
      ) : undefined}
    >
      {!started && (
        <div className="demo-intro">
          <div className="demo-note">
            <Sparkles size={16} />
            <p>每个演示场景都会创建新的请求编号和模型版本，不复用已完成的请求，也不覆盖历史交易。已确认的链上记录不能通过前端“撤销”。</p>
          </div>
          <div className="scenario-grid">
            {SCENARIOS.map((item) => (
              <button key={item.id} className={cx("scenario-card", `scenario-${item.tone}`)} onClick={() => void start(item.id)} disabled={starting}>
                <div className="scenario-top">
                  <span className="scenario-icon">{item.icon}</span>
                  <Badge tone={item.id === "A" ? "success" : item.id === "B" ? "warning" : "info"}>{item.label}</Badge>
                </div>
                <h3>{item.title}</h3>
                <p>{item.summary}</p>
                <div className="scenario-outcome"><CheckCircle2 size={14} />{item.outcome}</div>
                <span className="scenario-start">{starting ? "正在创建独立任务…" : "开始演示"} <ArrowRight size={14} /></span>
              </button>
            ))}
          </div>
          <div className="demo-trust-note">
            <TerminalSquare size={16} />
            <span>演示使用的是本地 Hardhat 链与真实 VeriAudit 合约，不是前端假动画；但模型行为仍未真实执行。</span>
          </div>
        </div>
      )}

      {started && (
        <div className="demo-workspace">
          <div className="demo-status-row">
            <div>
              <span className="eyebrow">DEMO TASK</span>
              <strong>{taskName}</strong>
              <small>{MODEL_NAME} · v{version} · {selectedScenario?.title}</small>
            </div>
            <div className="demo-status-right">
              {scenarioBadge}
              <span className={cx("demo-progress-label", finished && "done")}>{finished ? "演示完成" : `${Math.min(index + 1, steps.length)} / ${steps.length} 步`}</span>
            </div>
          </div>
          <div className="progress-bar"><span style={{ width: `${progress}%` }} /></div>

          {error && (
            <div className="notice notice-danger demo-error">
              <div><strong>当前步骤未完成</strong><p>{error}</p>{raw && <details><summary>原始技术错误</summary><pre>{raw}</pre></details>}</div>
            </div>
          )}

          <div className="demo-columns">
            <ol className="demo-steps" aria-label="演示步骤">
              {steps.map((step, stepIndex) => {
                const log = logs.find((item) => item.index === stepIndex);
                const done = log?.status === "done" || log?.status === "expected";
                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      className={cx("demo-step", viewIndex === stepIndex && "selected", done && "done", log?.status === "error" && "error", stepIndex === index && "current")}
                      onClick={() => setViewIndex(stepIndex)}
                    >
                      <span className="demo-step-index">{done ? <CheckCircle2 size={15} /> : log?.status === "error" ? <AlertTriangle size={15} /> : stepIndex + 1}</span>
                      <span><strong>{step.title}</strong><small>{step.roleLabel}</small></span>
                      {log && <span className={cx("demo-step-status", log.status)}>{log.status === "expected" ? "合约拒绝" : log.status === "error" ? "失败" : "完成"}</span>}
                    </button>
                  </li>
                );
              })}
            </ol>

            <div className="demo-detail">
              {activeStep ? (
                <>
                  <div className="demo-detail-head">
                    <div>
                      <Badge tone={activeStep.role === "judge" ? "info" : activeStep.role === "challenger" ? "warning" : activeStep.role === "verifier" ? "teal" : "neutral"}>{activeStep.roleLabel}</Badge>
                      <h3>{activeStep.title}</h3>
                    </div>
                    {busy && <span className="working"><Gauge size={14} /> 正在等待本地链并更新视图</span>}
                  </div>
                  <p className="demo-desc">{activeStep.description}</p>
                  <div className="demo-tip"><Sparkles size={15} /><div><strong>答辩讲解提示</strong><p>{activeStep.tip}</p></div></div>
                  {activeLog && (
                    <div className={cx("demo-result", activeLog.status === "error" ? "result-error" : activeLog.status === "expected" ? "result-expected" : "result-done")}>
                      <div className="demo-result-head"><CheckCircle2 size={15} />{activeLog.status === "expected" ? "合约按预期拒绝" : activeLog.status === "error" ? "本步骤失败" : "步骤完成"}<span>{activeLog.at}</span></div>
                      {activeLog.detail && <p>{activeLog.detail}</p>}
                      {activeLog.raw && <details><summary>查看原始技术错误</summary><pre>{activeLog.raw}</pre></details>}
                    </div>
                  )}
                  {!activeLog && viewIndex < index && (
                    <div className="demo-result result-done"><p>该步骤已完成，点击“下一步”继续；已确认的链上交易不可通过前端撤销。</p></div>
                  )}
                  {finished && (
                    <div className="demo-complete">
                      <CheckCircle2 size={20} />
                      <div><strong>场景 {scenario} 已完成</strong><p>本次演示已产生独立任务、真实交易和可回看的步骤记录。可打开审计报告查看完整证据与信任边界。</p></div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </Drawer>
  );
}
