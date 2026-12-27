import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Check, FilePlus2, ListChecks, ShieldAlert, Sparkles } from "lucide-react";
import { api, ApiError } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, EmptyState, ErrorNotice, Field, Modal, Panel } from "../components/ui";
import { useApp } from "../context";
import { STATE_LABELS, formatIso } from "../utils";

export function TasksView() {
  const { tasks, currentTaskId, selectTask, createTask, notify, role } = useApp();
  const navigate = useNavigate();
  const [id, setId] = useState(`audit-${Date.now().toString(36).slice(-5)}`);
  const [title, setTitle] = useState("新的 Qwen3 推理审计");
  const [modelName, setModelName] = useState("qwen3-0.6b");
  const [version, setVersion] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const task = await createTask({ id, title, modelName, version, source: "manual" });
      notify("success", "审计任务已创建", `${task.id} · ${task.model_name} v${task.version}`);
      navigate("/tasks/new");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "创建任务失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="AUDIT TASKS"
        title="一个任务，一条完整审计线路"
        description="任务元数据保存在本地 SQLite；请求、模型、证据和资金状态全部来自链上。选择一个任务后，工作台会围绕它展开。"
        actions={<Button variant="primary" icon={<FilePlus2 size={15} />} onClick={() => document.getElementById("new-task-form")?.scrollIntoView({ behavior: "smooth" })}>新建任务</Button>}
      />

      <div className="two-column">
        <div className="view-stack">
          <Panel title="审计任务" subtitle={`${tasks.length} 个任务 · 当前任务 ${currentTaskId || "—"}`}>
            <div className="task-table">
              {tasks.map((task) => (
                <button key={task.id} type="button" className={`task-table-row ${task.id === currentTaskId ? "active" : ""}`} onClick={() => { selectTask(task.id); navigate("/"); }}>
                  <span className="task-table-icon"><ListChecks size={17} /></span>
                  <span className="task-table-copy">
                    <strong>{task.title}</strong>
                    <small>{task.id} · {task.model_name} v{task.version}</small>
                  </span>
                  <span className="task-table-meta">
                    <Badge tone={task.source === "manual" ? "neutral" : "teal"}>{task.source === "manual" ? "手动" : "演示"}</Badge>
                    <small>{formatIso(task.created_at)}</small>
                  </span>
                  <ArrowRight size={16} />
                </button>
              ))}
              {!tasks.length && <EmptyState icon={<ListChecks size={22} />} title="还没有审计任务">使用右侧表单创建第一个任务。</EmptyState>}
            </div>
          </Panel>
          <div className="notice notice-info">
            <InfoGlyph />
            <div><strong>任务编号与请求编号是同一把钥匙</strong><p>请求编号会通过 keccak 生成 requestId；一旦提交，请求会永久绑定当时的模型版本，不能改绑。</p></div>
          </div>
        </div>

        <Panel title="新建审计任务" subtitle="为一次独立的推理审计建立任务上下文" className="form-panel">
          <div id="new-task-form" className="form-stack">
            <Field label="任务编号" hint="建议使用可读编号，例如 audit-001；创建后不可修改。" required>
              <input className="input" value={id} onChange={(event) => setId(event.target.value)} maxLength={64} />
            </Field>
            <Field label="任务名称" hint="这个名称会出现在工作台和审计报告中。">
              <input className="input" value={title} onChange={(event) => setTitle(event.target.value)} />
            </Field>
            <div className="form-row">
              <Field label="模型标识" required>
                <input className="input" value={modelName} onChange={(event) => setModelName(event.target.value)} />
              </Field>
              <Field label="模型版本" required>
                <input className="input" type="number" min={1} value={version} onChange={(event) => setVersion(Math.max(1, Number(event.target.value)))} />
              </Field>
            </div>
            <div className="form-hint-box">
              <ShieldAlert size={16} />
              <span>新任务不会自动登记模型。创建后请到“模型中心”登记该版本，或直接进入创建请求页。</span>
            </div>
            {error && <ErrorNotice message={error} />}
            <Button variant="primary" icon={<FilePlus2 size={15} />} loading={busy} onClick={() => void create()}>创建并进入请求页</Button>
            <p className="form-footnote">当前角色为 {role === "provider" ? "服务商" : "非服务商"}；创建任务本身是链下元数据，登记模型和提交请求需要服务商角色。</p>
          </div>
        </Panel>
      </div>
    </div>
  );
}

function InfoGlyph() {
  return <span className="notice-glyph"><ShieldAlert size={17} /></span>;
}

export function NewRequestView() {
  const { currentTask, state, role, notify, refresh } = useApp();
  const navigate = useNavigate();
  const [system, setSystem] = useState("你是 VeriAudit 的教学演示助手。");
  const [user, setUser] = useState("请说明你使用的模型版本、推理配置和本次输出的依据。");
  const [output, setOutput] = useState("本次回答来自声明模型版本，配置与请求承诺一致。");
  const [temperature, setTemperature] = useState(0.2);
  const [topP, setTopP] = useState(0.9);
  const [maxTokens, setMaxTokens] = useState(256);
  const [seed, setSeed] = useState(42);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [inferBusy, setInferBusy] = useState(false);
  const [inferError, setInferError] = useState("");
  const [inferRaw, setInferRaw] = useState("");
  const [outputSource, setOutputSource] = useState<"manual" | "local_qwen3">("manual");
  const [error, setError] = useState("");
  const [raw, setRaw] = useState("");

  const hasRequest = (state?.status ?? 0) > 0;
  const hasModel = Boolean(state?.registered && state.registered.publisher !== "0x0000000000000000000000000000000000000000");
  const modelName = currentTask?.model_name || "qwen3-0.6b";
  const version = currentTask?.version || 1;
  const requestPayload = useMemo(() => ({
    name: currentTask?.id || "",
    modelName,
    version,
    input: { system, user, tools: [] },
    output,
    config: { temperature, top_p: topP, max_tokens: maxTokens, seed, system, tools: [], generation_source: outputSource },
  }), [currentTask?.id, modelName, version, system, user, output, temperature, topP, maxTokens, seed, outputSource]);

  if (!currentTask || !state) {
    return <EmptyState icon={<ListChecks size={24} />} title="请先选择审计任务" action={<Button onClick={() => navigate("/tasks")}>选择任务</Button>}>当前没有可用的任务上下文。</EmptyState>;
  }

  const infer = async () => {
    setInferBusy(true);
    setInferError("");
    setInferRaw("");
    try {
      const result = await api.infer({ system, user, maxNewTokens: maxTokens, temperature, topP, seed });
      setOutput(result.output);
      setOutputSource("local_qwen3");
      notify("success", "本地 Qwen3 推理完成", `${result.totalSeconds}s · CPU · ${result.output.length} 字`);
    } catch (reason) {
      setInferError(reason instanceof Error ? reason.message : "本地模型推理失败");
      setInferRaw(reason instanceof ApiError ? reason.raw : "");
      notify("error", "本地模型暂不可用", reason instanceof Error ? reason.message : undefined);
    } finally {
      setInferBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    setRaw("");
    try {
      const result = await api.submitRequest(requestPayload, role);
      setConfirm(false);
      await refresh();
      notify("success", "请求承诺已上链", `requestHash ${String(result.requestHash || "").slice(0, 18)}…`);
      navigate("/evidence");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "提交请求失败");
      setRaw(reason instanceof ApiError ? reason.raw : "");
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="NEW INFERENCE REQUEST"
        title="创建推理请求"
        description="把一次推理的输入、输出与配置变成可核验的请求承诺，再交给验证者签名出证。"
        actions={<Badge tone={hasRequest ? "success" : "neutral"}>{hasRequest ? `请求已存在 · ${STATE_LABELS[state.status]}` : "尚未提交"}</Badge>}
      />

      {hasRequest && (
        <div className="notice notice-info">
          <InfoGlyph />
          <div><strong>当前任务已经有请求记录</strong><p>请求一旦提交不能覆盖。请直接查看请求与证据，或者新建独立任务再演示。</p></div>
          <Button size="sm" variant="ghost" onClick={() => navigate("/evidence")}>查看证据</Button>
        </div>
      )}

      {!hasModel && (
        <div className="notice notice-warning">
          <InfoGlyph />
          <div><strong>模型版本尚未登记</strong><p>需要先用服务商账号登记 {modelName} v{version}，否则提交请求会被合约以 inactive 拒绝。</p></div>
          <Button size="sm" variant="ghost" onClick={() => navigate("/models")}>去模型中心</Button>
        </div>
      )}

      <div className="two-column request-columns">
        <Panel title="请求与推理参数" subtitle="填写推理上下文；这些字段会在提交时被规范化并计算承诺。" className="request-form-panel">
          <div className="form-stack">
            <div className="model-context">
              <div><span>模型版本</span><strong>{modelName} <i>v{version}</i></strong></div>
              <Badge tone={hasModel ? "success" : "warning"}>{hasModel ? "已登记" : "未登记"}</Badge>
            </div>
            <Field label="系统提示词" hint="会同时进入 inputHash 与 configHash。">
              <textarea className="input textarea" rows={3} value={system} onChange={(event) => setSystem(event.target.value)} />
            </Field>
            <Field label="用户输入" hint="系统提示 + 用户输入 + 工具列表共同构成 inputHash 的原文。" required>
              <textarea className="input textarea" rows={4} value={user} onChange={(event) => setUser(event.target.value)} />
            </Field>
            <div className="field">
              <div className="field-label-row">
                <span className="field-label">服务商输出<em>*</em></span>
                <Badge tone={outputSource === "local_qwen3" ? "teal" : "neutral"} dot>{outputSource === "local_qwen3" ? "本地 Qwen3 真实推理" : "人工 / 教学示例输入"}</Badge>
              </div>
              <textarea className="input textarea" rows={3} value={output} onChange={(event) => { setOutput(event.target.value); setOutputSource("manual"); }} />
              <div className="infer-row">
                <Button variant="secondary" size="sm" icon={<Sparkles size={14} />} loading={inferBusy} disabled={!user.trim()} onClick={() => void infer()}>调用本地 Qwen3-0.6B 生成</Button>
                <span>CPU 推理，约数秒；失败时仍可手填示例输出。真实推理结果与教学示例会分别标注。</span>
              </div>
              {inferError && <ErrorNotice message={inferError} raw={inferRaw} />}
            </div>
            <div className="form-section-label">推理配置</div>
            <div className="form-grid-4">
              <Field label="Temperature"><input className="input" type="number" step="0.1" min={0} max={2} value={temperature} onChange={(event) => setTemperature(Number(event.target.value))} /></Field>
              <Field label="Top-p"><input className="input" type="number" step="0.05" min={0} max={1} value={topP} onChange={(event) => setTopP(Number(event.target.value))} /></Field>
              <Field label="Max tokens"><input className="input" type="number" min={1} max={4096} value={maxTokens} onChange={(event) => setMaxTokens(Number(event.target.value))} /></Field>
              <Field label="Seed"><input className="input" type="number" value={seed} onChange={(event) => setSeed(Number(event.target.value))} /></Field>
            </div>
            <div className="form-hint-box"><Check size={16} /><span>提交后，输入/输出/配置的原文保留在本地工作文件；链上保存 SHA/keccak 承诺。</span></div>
            {error && <ErrorNotice message={error} raw={raw} />}
            <div className="form-actions">
              <Button variant="ghost" onClick={() => navigate("/")}>返回工作台</Button>
              <Button variant="primary" disabled={hasRequest || !hasModel || role !== "provider"} icon={<ArrowRight size={15} />} onClick={() => setConfirm(true)}>检查并提交请求</Button>
            </div>
            {(!hasModel || hasRequest || role !== "provider") && (
              <p className="form-footnote">
                {hasRequest ? "当前请求已存在。" : !hasModel ? "请先登记模型版本。" : "切换为“模型发布者 / 服务商”角色后才能提交。"}
              </p>
            )}
          </div>
        </Panel>

        <div className="view-stack sticky-side">
          <Panel title="上链预览" subtitle="提交前检查这次请求会固定哪些内容">
            <div className="preview-block">
              <div className="preview-row"><span>requestId</span><code>{currentTask.id}</code></div>
              <div className="preview-row"><span>模型版本</span><code>{modelName} · v{version}</code></div>
              <div className="preview-row"><span>输入原文</span><code>{system.slice(0, 18)}… / {user.slice(0, 28)}…</code></div>
              <div className="preview-row"><span>输出原文</span><code>{output.slice(0, 42)}{output.length > 42 ? "…" : ""}</code></div>
              <div className="preview-row"><span>输出来源</span><code>{outputSource === "local_qwen3" ? "本地 Qwen3-0.6B 真实推理" : "人工 / 教学示例（不冒充真实模型运行）"}</code></div>
              <div className="preview-row"><span>配置</span><code>temp={temperature} · top_p={topP} · max={maxTokens} · seed={seed}</code></div>
            </div>
            <div className="preview-arrow"><ArrowRight size={15} />提交后由合约生成 requestHash</div>
            <div className="chain-preview-steps">
              <div><span>1</span><p><strong>请求提交</strong><small>记录 modelKey、inputHash、outputHash、configHash、deadline</small></p></div>
              <div><span>2</span><p><strong>验证者出证</strong><small>EIP-712 签名绑定 requestId 与 requestHash</small></p></div>
              <div><span>3</span><p><strong>联合核验</strong><small>逐项检查根、签名、Scope、时间和 Nonce</small></p></div>
            </div>
          </Panel>
          <Panel title="请求承诺说明" subtitle="为什么不能只存一句“模型名”">
            <p className="body-copy">模型名只是字符串；<code className="inline-code">modelKey</code> 才能把模型标识与版本固定下来，<code className="inline-code">requestHash</code> 则把请求内容与模型版本一起绑定。</p>
            <p className="body-copy">这能防止事后改输入、改输出、改配置或换模型版本；代价是链上只存哈希，原文需要另行保管和披露。</p>
          </Panel>
        </div>
      </div>

      <Modal
        open={confirm}
        title="确认提交推理请求"
        subtitle="提交后会发起真实 Hardhat 交易，交易确认后不能由前端撤销。"
        onClose={() => !busy && setConfirm(false)}
        footer={<><Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>再看看</Button><Button variant="primary" loading={busy} onClick={() => void submit()}>确认上链</Button></>}
      >
        <div className="confirm-summary">
          <div><span>任务</span><strong>{currentTask.id} · {currentTask.title}</strong></div>
          <div><span>模型</span><strong>{modelName} · v{version}</strong></div>
          <div><span>输入/输出/配置</span><strong>将生成三个哈希承诺，原文不写入链上</strong></div>
          <div><span>操作角色</span><strong>模型发布者 / 服务商</strong></div>
        </div>
        <div className="form-hint-box"><ShieldAlert size={16} /><span>请求会绑定当前模型版本；以后不能把同一个请求编号改到其他模型版本。</span></div>
      </Modal>
    </div>
  );
}
