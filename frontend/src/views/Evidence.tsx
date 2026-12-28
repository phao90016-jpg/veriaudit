import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Clock3,
  FileCheck2,
  FileJson2,
  Fingerprint,
  LockKeyhole,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { api, ApiError } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, Drawer, EmptyState, ErrorNotice, Field, Hash, Panel } from "../components/ui";
import { useApp } from "../context";
import type { EvidenceItem } from "../types";
import { EVIDENCE_KIND_OPTIONS, EVIDENCE_KINDS, STATE_LABELS } from "../types";
import { formatTime, shortHex } from "../utils";

function makeDefaultReport(task: string, version: number) {
  return JSON.stringify({
    schema: "veriaudit.execution.v2.1",
    request: task,
    model: { id: "qwen3-0.6b", version },
    kind: "TEE",
    assertion: "教学示例：验证者声明本次执行证据绑定到请求、模型根、输入输出与 Scope。",
    source: "teaching-demo",
    limitations: "这是教学示例报告，不是真实 TEE 硬件证明，也不代表本原型执行了真实 zkML 验证。",
  }, null, 2);
}

function makeDefaultAuditReport(task: string, version: number) {
  return JSON.stringify({
    schema: "veriaudit.audit.v1",
    request: task,
    model: { id: "qwen3-0.6b", version },
    assertion: "教学示例：独立审计员对输出行为做 MMD 检验。",
    behavior: { mmd2: 0.062, p_value: 0.002, shiftDetected: true, sample_size: 25 },
    source: "teaching-demo",
    limitations: "行为审计是分布级证据，只用于争议；不能单独把单请求变成 Verified。",
  }, null, 2);
}

export function EvidenceCenter() {
  const { currentTask, state, role, notify, refresh } = useApp();
  const navigate = useNavigate();
  const [report, setReport] = useState("");
  const [kind, setKind] = useState(2);
  const [auditReportText, setAuditReportText] = useState("");
  const [auditSamples, setAuditSamples] = useState(25);
  const [auditAlphaBps, setAuditAlphaBps] = useState(100);
  const [auditShift, setAuditShift] = useState(true);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditError, setAuditError] = useState("");
  const [previewDigest, setPreviewDigest] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [raw, setRaw] = useState("");
  const [uploadedName, setUploadedName] = useState("");
  const [selected, setSelected] = useState<EvidenceItem | null>(null);
  const [selectedReport, setSelectedReport] = useState("");
  const [reportLoading, setReportLoading] = useState(false);
  const [behaviorReport, setBehaviorReport] = useState<Record<string, unknown> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const existingKinds = useMemo(() => new Set(state?.evidence.map((item) => item.kind) ?? []), [state]);
  const auditReport = state?.auditReport ?? null;
  const hasRequest = (state?.status ?? 0) > 0;

  useEffect(() => {
    if (currentTask) {
      setReport(makeDefaultReport(currentTask.id, currentTask.version));
      setAuditReportText(makeDefaultAuditReport(currentTask.id, currentTask.version));
      setKind(2);
      setPreviewDigest("");
      setUploadedName("");
      setAuditError("");
    }
  }, [currentTask?.id, currentTask?.version]);

  useEffect(() => {
    let active = true;
    const compute = async () => {
      if (!report) {
        setPreviewDigest("");
        return;
      }
      try {
        const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(report));
        const hex = Array.from(new Uint8Array(buffer)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
        if (active) setPreviewDigest(`0x${hex}`);
      } catch {
        if (active) setPreviewDigest("");
      }
    };
    void compute();
    return () => { active = false; };
  }, [report]);

  useEffect(() => {
    if (!auditReport?.exists) {
      setBehaviorReport(null);
      return;
    }
    let active = true;
    void api.evidenceReport(auditReport.digest).then((data) => { if (active) setBehaviorReport(data); }).catch(() => { if (active) setBehaviorReport(null); });
    return () => { active = false; };
  }, [auditReport?.digest, auditReport?.exists]);

  if (!currentTask || !state) {
    return <EmptyState icon={<FileCheck2 size={24} />} title="请先选择审计任务" action={<Button onClick={() => navigate("/tasks")}>选择任务</Button>}>证据必须绑定到一条具体的推理请求。</EmptyState>;
  }

  const sign = async () => {
    setBusy(true);
    setError("");
    setRaw("");
    try {
      const result = await api.submitEvidence({ name: currentTask.id, modelName: currentTask.model_name, version: currentTask.version, kind, report }, role);
      notify("success", "证据已签名并上链", `digest ${String(result.digest).slice(0, 18)}…`);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "提交证据失败");
      setRaw(reason instanceof ApiError ? reason.raw : "");
    } finally {
      setBusy(false);
    }
  };

  const signAudit = async () => {
    setAuditBusy(true);
    setAuditError("");
    try {
      const result = await api.submitAuditReport({
        name: currentTask.id,
        report: auditReportText,
        nSamples: auditSamples,
        alphaBps: auditAlphaBps,
        shiftDetected: auditShift,
      }, role);
      notify("success", "行为审计报告已锚定", `digest ${String(result.digest).slice(0, 18)}…`);
      await refresh();
    } catch (reason) {
      setAuditError(reason instanceof Error ? reason.message : "提交行为报告失败");
    } finally {
      setAuditBusy(false);
    }
  };

  const openEvidence = async (item: EvidenceItem) => {
    setSelected(item);
    setSelectedReport("");
    setReportLoading(true);
    try {
      const payload = await api.evidenceReport(item.digest);
      setSelectedReport(JSON.stringify(payload, null, 2));
    } catch (reason) {
      setSelectedReport(reason instanceof Error ? `无法读取报告原文：${reason.message}` : "无法读取报告原文");
    } finally {
      setReportLoading(false);
    }
  };

  const upload = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setError("报告文件超过 1 MB，请缩小后再上传。");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      setReport(text);
      setUploadedName(file.name);
      setError("");
    };
    reader.onerror = () => setError("读取 JSON 文件失败。");
    reader.readAsText(file);
  };

  const canSign = state.status === 1 && role === "verifier" && state.evidence.length === 0;
  const canAudit = [1, 2].includes(state.status) && role === "verifier" && !auditReport?.exists;
  const behavior = behaviorReport?.behavior as Record<string, unknown> | undefined;

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="EVIDENCE CENTER"
        title="三层证据，分别回答不同问题"
        description="v2.1 把执行证据与行为审计分开：ZK/TEE 执行证据使用 EIP-191 与 Scope 绑定；行为 MMD 报告独立锚定，只能用于争议。"
        actions={<><Badge tone={state.status === 2 ? "success" : state.status === 6 ? "teal" : "neutral"}>{STATE_LABELS[state.status]}</Badge><Button variant="secondary" icon={<ShieldCheck size={15} />} onClick={() => navigate("/verification")}>联合核验 <ArrowRight size={14} /></Button></>}
      />

      <div className="evidence-layer-strip">
        <div className="layer-strip-item"><span className="layer-strip-icon"><Fingerprint size={18} /></span><div><strong>第一层 · 静态身份</strong><p>{state.registered.publisher === "0x0000000000000000000000000000000000000000" ? "模型版本尚未登记" : "模型根与真实清单已登记"}</p></div><Badge tone={state.registered.publisher === "0x0000000000000000000000000000000000000000" ? "warning" : "success"}>{state.registered.publisher === "0x0000000000000000000000000000000000000000" ? "待补充" : "已具备"}</Badge></div>
        <div className="layer-strip-item"><span className="layer-strip-icon"><LockKeyhole size={18} /></span><div><strong>第二层 · 执行证据</strong><p>{state.evidence.length ? "ZK/TEE 执行证据已上链" : "等待授权验证者签名出证"}</p></div><Badge tone={state.evidence.length ? "success" : "warning"}>{state.evidence.length ? "已具备" : "待补充"}</Badge></div>
        <div className="layer-strip-item"><span className="layer-strip-icon"><Activity size={18} /></span><div><strong>第三层 · 行为审计</strong><p>{auditReport?.exists ? "行为审计报告已独立锚定" : "尚未锚定 MMD 行为报告"}</p></div><Badge tone={auditReport?.exists ? "success" : "warning"}>{auditReport?.exists ? "已具备" : "待补充"}</Badge></div>
      </div>

      <div className="two-column evidence-columns">
        <div className="view-stack">
          <Panel title="执行证据" subtitle="每个请求只接受一份 ZK/TEE 执行证据；点击查看 Scope、签名者与报告原文。" action={<Badge tone="neutral">{state.evidence.length} / 1</Badge>}>
            {state.evidence.length ? (
              <div className="evidence-list">
                {state.evidence.map((item) => (
                  <button key={item.kind} type="button" className="evidence-row" onClick={() => void openEvidence(item)}>
                    <span className="evidence-icon"><FileJson2 size={18} /></span>
                    <span className="evidence-copy"><strong>{EVIDENCE_KINDS[item.kind] || `类型 ${item.kind}`}</strong><small>{shortHex(item.digest, 14, 8)} · {formatTime(item.issuedAt)}</small></span>
                    <span className="evidence-meta"><Badge tone={item.authorizedNow ? "success" : "warning"}>{item.authorizedNow ? "验证者当前授权" : "授权已撤销"}</Badge><ChevronIcon /></span>
                  </button>
                ))}
              </div>
            ) : <EmptyState icon={<FileCheck2 size={22} />} title="当前请求还没有证据">在右侧粘贴或上传 JSON 报告，切换为验证者角色后签名出证。</EmptyState>}
          </Panel>

          <Panel title="行为审计报告摘要" subtitle={auditReport?.exists ? "行为审计报告独立锚定；只用于争议，不改变执行证据状态。" : "提交行为审计报告后，这里显示报告摘要与统计。"}>
            {behavior ? (
              <div className="behavior-grid">
                <div><span>MMD²</span><strong>{String(behavior.mmd2 ?? "—")}</strong></div>
                <div><span>p 值</span><strong>{String(behavior.p_value ?? "—")}</strong></div>
                <div><span>样本量</span><strong>{String(behavior.sample_size ?? "—")}</strong></div>
                <div><span>置信区间</span><strong>{Array.isArray(behavior.confidence) ? `[${behavior.confidence.join(", ")}]` : "—"}</strong></div>
              </div>
            ) : <p className="muted">当前还没有行为审计报告。行为报告是分布级证据，不能单独使请求 Verified。</p>}
            {auditReport?.exists && <div className="detail-grid" style={{ marginTop: 10 }}><div><span>报告摘要</span><Hash value={auditReport.digest} head={14} tail={10} /></div><div><span>样本数 / alpha</span><strong>{auditReport.nSamples} / {auditReport.alphaBps} bps</strong></div><div><span>shiftDetected</span><Badge tone={auditReport.shiftDetected ? "danger" : "success"}>{String(auditReport.shiftDetected)}</Badge></div><div><span>审计员</span><Hash value={auditReport.auditor} head={10} tail={8} /></div></div>}
            <div className="notice notice-warning"><ShieldCheck size={16} /><div><strong>可信验证者边界</strong><p>行为审计是分布级证据，只用于争议；当前系统没有独立执行模型或真实 TEE/zk 证明器。</p></div></div>
          </Panel>
        </div>

        <Panel title="签名并提交执行证据" subtitle="先切换为授权验证者角色；每个请求只能提交一份 ZK/TEE 执行证据。" className="evidence-submit-panel">
          <div className="form-stack">
            {state.status !== 1 && <div className="notice notice-warning"><Clock3 size={16} /><div><strong>当前不能出证</strong><p>v2.1 只有“待出证”状态可以提交执行证据；当前状态为 {STATE_LABELS[state.status]}。</p></div></div>}
            {role !== "verifier" && <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>当前角色不是验证者</strong><p>请在顶部切换为“授权验证者”。后端会用验证者账户签名，合约也会检查白名单。</p></div></div>}
            <Field label="证据类型" hint="v2.1 只接受 ZK/TEE 执行证据；kind 与 env 必须匹配。行为审计使用独立表单。">
              <select className="input" value={kind} onChange={(event) => setKind(Number(event.target.value))}>
                {EVIDENCE_KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}{existingKinds.has(option.value) ? "（已提交）" : ""}</option>)}
              </select>
            </Field>
            <Field label="执行证据报告 JSON" hint="报告会由后端计算 SHA-256 摘要；链上只保存 digest、kind 与 Scope。">
              <textarea className="input textarea code-area" rows={13} value={report} onChange={(event) => { setReport(event.target.value); setUploadedName(""); }} spellCheck={false} />
            </Field>
            <div className="upload-row">
              <input ref={fileRef} className="hidden-input" type="file" accept="application/json,.json" onChange={(event) => { upload(event.target.files?.[0]); event.target.value = ""; }} />
              <Button variant="secondary" size="sm" icon={<Upload size={14} />} onClick={() => fileRef.current?.click()}>上传 JSON 报告</Button>
              <Button variant="ghost" size="sm" onClick={() => { setReport(makeDefaultReport(currentTask.id, currentTask.version)); setUploadedName(""); setKind(2); }}>恢复教学示例</Button>
              {uploadedName && <span className="file-picked"><FileJson2 size={13} />{uploadedName}</span>}
            </div>
            <div className="digest-preview">
              <span>自动计算的报告摘要（SHA-256）</span>
              <Hash value={previewDigest} head={16} tail={10} />
            </div>
            {error && <ErrorNotice message={error} raw={raw} />}
            <Button variant="primary" size="lg" icon={<Fingerprint size={16} />} loading={busy} disabled={!canSign} onClick={() => void sign()}>使用验证者私钥签名并出证</Button>
            {!canSign && <p className="form-footnote">{!hasRequest ? "请先提交推理请求。" : state.status !== 1 ? "当前请求状态不能提交执行证据。" : role !== "verifier" ? "需要切换为授权验证者。" : "该请求已经有一份执行证据。"}</p>}
          </div>
        </Panel>
      </div>

      <Panel title="独立行为审计报告" subtitle="由授权验证者/审计员签名锚定；只用于争议，不能使单请求 Verified。必须在请求 deadline 前提交。">
        <div className="form-stack">
          <div className="form-grid-4">
            <Field label="样本数 nSamples" hint="v2.1 要求 ≥ 4"><input className="input" type="number" min={4} value={auditSamples} onChange={(event) => setAuditSamples(Math.max(4, Number(event.target.value)))} /></Field>
            <Field label="显著性 alphaBps" hint="100 bps = 0.01"><input className="input" type="number" min={1} max={10000} value={auditAlphaBps} onChange={(event) => setAuditAlphaBps(Math.max(1, Number(event.target.value)))} /></Field>
            <Field label="shiftDetected" hint="检出行为分布偏移"><select className="input" value={String(auditShift)} onChange={(event) => setAuditShift(event.target.value === "true")}><option value="true">true · 检出偏移</option><option value="false">false · 未检出</option></select></Field>
            <Field label="当前状态"><div className="form-hint-box" style={{ marginTop: 0 }}><span>{auditReport?.exists ? "报告已锚定，不可重复覆盖" : "未锚定"}</span></div></Field>
          </div>
          <Field label="行为审计报告 JSON" hint="后端会计算 keccak256 报告摘要并保存原文；只有该报告用于争议，不参与执行证据核验。">
            <textarea className="input textarea code-area" rows={7} value={auditReportText} onChange={(event) => setAuditReportText(event.target.value)} spellCheck={false} />
          </Field>
          {auditError && <ErrorNotice message={auditError} />}
          <div className="form-actions">
            <Button variant="ghost" size="sm" onClick={() => { if (currentTask) setAuditReportText(makeDefaultAuditReport(currentTask.id, currentTask.version)); }}>恢复教学示例</Button>
            <Button variant="primary" icon={<Activity size={15} />} loading={auditBusy} disabled={!canAudit} onClick={() => void signAudit()}>签名并锚定行为审计报告</Button>
          </div>
          {!canAudit && <p className="form-footnote">{!hasRequest ? "请先提交推理请求。" : auditReport?.exists ? "该请求已锚定行为报告。" : ![1, 2].includes(state.status) ? "只有待出证或声明匹配状态可提交行为报告。" : role !== "verifier" ? "需要切换为授权验证者。" : "当前不能提交行为报告。"}</p>}
        </div>
      </Panel>

      <Drawer
        open={Boolean(selected)}
        title={selected ? `${EVIDENCE_KINDS[selected.kind] || "证据"} · ${shortHex(selected.digest, 12, 8)}` : "证据详情"}
        subtitle="证据信封、Scope、签名者与链上绑定"
        onClose={() => setSelected(null)}
        footer={<Button variant="ghost" onClick={() => setSelected(null)}>关闭</Button>}
      >
        {selected && (
          <div className="view-stack">
            <div className="detail-grid">
              <div><span>报告摘要</span><Hash value={selected.digest} full /></div>
              <div><span>证据类型</span><strong>{EVIDENCE_KINDS[selected.kind] || selected.kind}</strong></div>
              <div><span>验证者（Scope）</span><Hash value={selected.scope.verifier} head={10} tail={8} /></div>
              <div><span>当前授权状态</span><Badge tone={selected.authorizedNow ? "success" : "warning"}>{selected.authorizedNow ? "当前授权" : "当前已撤销"}</Badge></div>
              <div><span>签发时间</span><strong>{formatTime(selected.issuedAt)}</strong></div>
              <div><span>Nonce</span><code>v2.1 不存 nonce</code></div>
              <div><span>覆盖范围</span><strong>coverage={selected.scope.coverage} · env={selected.scope.env}</strong></div>
              <div><span>最大时间偏差</span><strong>{selected.scope.maxSkew} 秒</strong></div>
            </div>
            <div className="detail-section"><h3>模型根（Scope）</h3><Hash value={selected.scope.modelRoot} full /></div>
            <div className="detail-section"><h3>报告 URI</h3><div className="tx-line"><Hash value={selected.uri} full /><Badge tone="neutral">链下保存</Badge></div></div>
            <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>签名验证方式</strong><p>v2.1 使用 EIP-191 personal_sign；合约在提交时恢复签名者并检查白名单。链上保存 digest、kind、Scope 与提交时间，不保存签名原文。</p></div></div>
            <div className="detail-section">
              <h3>报告原文 <span className="section-hint">{reportLoading ? "读取中…" : "本机报告文件"}</span></h3>
              <pre className="json-view">{selectedReport || (reportLoading ? "正在读取报告原文…" : "本机没有保存这份报告原文")}</pre>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}

function ChevronIcon() {
  return <ArrowRight size={16} />;
}
