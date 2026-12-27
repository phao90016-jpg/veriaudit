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
import { formatIso, formatTime, shortHex } from "../utils";

function makeDefaultReport(task: string, version: number) {
  return JSON.stringify({
    schema: "veriaudit.report.v1",
    request: task,
    model: { id: "qwen3-0.6b", version },
    kind: "behavior",
    assertion: "教学示例：验证者声明本次输出与请求承诺一致。",
    behavior: { mmd2: 0.062, p_value: 0.002, confidence: [0.031, 0.098], sample_size: 100 },
    source: "teaching-demo",
    limitations: "这是教学示例报告，不是本次真实模型推理的独立证明，也不代表真实 MMD 检验结果。",
  }, null, 2);
}

export function EvidenceCenter() {
  const { currentTask, state, role, notify, refresh } = useApp();
  const navigate = useNavigate();
  const [report, setReport] = useState("");
  const [kind, setKind] = useState(3);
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
  const behaviorEvidence = state?.evidence.find((item) => item.kind === 3);
  const hasRequest = (state?.status ?? 0) > 0;

  useEffect(() => {
    if (currentTask) {
      setReport(makeDefaultReport(currentTask.id, currentTask.version));
      setKind(3);
      setPreviewDigest("");
      setUploadedName("");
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
    if (!behaviorEvidence) {
      setBehaviorReport(null);
      return;
    }
    let active = true;
    void api.evidenceReport(behaviorEvidence.digest).then((data) => { if (active) setBehaviorReport(data); }).catch(() => { if (active) setBehaviorReport(null); });
    return () => { active = false; };
  }, [behaviorEvidence?.digest]);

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

  const canSign = [1, 6].includes(state.status) && role === "verifier" && !existingKinds.has(kind);
  const behavior = behaviorReport?.behavior as Record<string, unknown> | undefined;

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="EVIDENCE CENTER"
        title="三层证据，分别回答不同问题"
        description="静态身份、执行声明、行为检验不能互相替代。每一份证据都通过 EIP-712 信封绑定到当前请求。"
        actions={<><Badge tone={state.status === 2 ? "success" : state.status === 6 ? "teal" : "neutral"}>{STATE_LABELS[state.status]}</Badge><Button variant="secondary" icon={<ShieldCheck size={15} />} onClick={() => navigate("/verification")}>联合核验 <ArrowRight size={14} /></Button></>}
      />

      <div className="evidence-layer-strip">
        <div className="layer-strip-item"><span className="layer-strip-icon"><Fingerprint size={18} /></span><div><strong>第一层 · 静态身份</strong><p>{state.registered.publisher === "0x0000000000000000000000000000000000000000" ? "模型版本尚未登记" : "模型根与真实清单已登记"}</p></div><Badge tone={state.registered.publisher === "0x0000000000000000000000000000000000000000" ? "warning" : "success"}>{state.registered.publisher === "0x0000000000000000000000000000000000000000" ? "待补充" : "已具备"}</Badge></div>
        <div className="layer-strip-item"><span className="layer-strip-icon"><LockKeyhole size={18} /></span><div><strong>第二层 · 执行声明</strong><p>{state.evidence.length ? `${state.evidence.length} 份签名证据已上链` : "等待授权验证者签名出证"}</p></div><Badge tone={state.evidence.length ? "success" : "warning"}>{state.evidence.length ? "已具备" : "待补充"}</Badge></div>
        <div className="layer-strip-item"><span className="layer-strip-icon"><Activity size={18} /></span><div><strong>第三层 · 行为检验</strong><p>{behaviorEvidence ? "行为检验声明已绑定" : "尚未提交 MMD 行为声明"}</p></div><Badge tone={behaviorEvidence ? "success" : "warning"}>{behaviorEvidence ? "已具备" : "待补充"}</Badge></div>
      </div>

      <div className="two-column evidence-columns">
        <div className="view-stack">
          <Panel title="证据信封" subtitle="每类证据只能提交一份；点击查看 Scope、签名者与报告原文。" action={<Badge tone="neutral">{state.evidence.length} / 3</Badge>}>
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

          <Panel title="报告原文与行为统计" subtitle={behaviorEvidence ? "报告来自本机保存的证据原文；仅作验证者声明展示。" : "提交行为检验证据后，这里显示报告内容。"}>
            {behavior ? (
              <div className="behavior-grid">
                <div><span>MMD²</span><strong>{String(behavior.mmd2 ?? "—")}</strong></div>
                <div><span>p 值</span><strong>{String(behavior.p_value ?? "—")}</strong></div>
                <div><span>样本量</span><strong>{String(behavior.sample_size ?? "—")}</strong></div>
                <div><span>置信区间</span><strong>{Array.isArray(behavior.confidence) ? `[${behavior.confidence.join(", ")}]` : "—"}</strong></div>
              </div>
            ) : <p className="muted">当前还没有行为检验报告。这里不会用实验数据冒充本次推理的真实统计结果。</p>}
            <div className="notice notice-warning"><ShieldCheck size={16} /><div><strong>可信验证者边界</strong><p>签名只绑定“验证者为这份报告负责”；当前系统没有独立执行模型或验证 TEE/zk 证明。</p></div></div>
          </Panel>
        </div>

        <Panel title="签名并提交证据" subtitle="先切换为授权验证者角色；每类证据只能提交一次。" className="evidence-submit-panel">
          <div className="form-stack">
            {![1, 6].includes(state.status) && <div className="notice notice-warning"><Clock3 size={16} /><div><strong>当前不能出证</strong><p>只有“待出证”或“待核验”状态可以继续提交证据；当前状态为 {STATE_LABELS[state.status]}。</p></div></div>}
            {role !== "verifier" && <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>当前角色不是验证者</strong><p>请在顶部切换为“授权验证者”。后端会用验证者账户签名，合约也会检查白名单。</p></div></div>}
            <Field label="证据类型" hint="每类证据一份；ZK/TEE 是声明类型，不代表本原型执行了真实证明验证。">
              <select className="input" value={kind} onChange={(event) => setKind(Number(event.target.value))}>
                {EVIDENCE_KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}{existingKinds.has(option.value) ? "（已提交）" : ""}</option>)}
              </select>
            </Field>
            <Field label="证据报告 JSON" hint="报告会规范化后计算 SHA-256 摘要；链上只保存摘要和 URI。">
              <textarea className="input textarea code-area" rows={13} value={report} onChange={(event) => { setReport(event.target.value); setUploadedName(""); }} spellCheck={false} />
            </Field>
            <div className="upload-row">
              <input ref={fileRef} className="hidden-input" type="file" accept="application/json,.json" onChange={(event) => { upload(event.target.files?.[0]); event.target.value = ""; }} />
              <Button variant="secondary" size="sm" icon={<Upload size={14} />} onClick={() => fileRef.current?.click()}>上传 JSON 报告</Button>
              <Button variant="ghost" size="sm" onClick={() => { setReport(makeDefaultReport(currentTask.id, currentTask.version)); setUploadedName(""); setKind(3); }}>恢复教学示例</Button>
              {uploadedName && <span className="file-picked"><FileJson2 size={13} />{uploadedName}</span>}
            </div>
            <div className="digest-preview">
              <span>自动计算的报告摘要（SHA-256）</span>
              <Hash value={previewDigest} head={16} tail={10} />
            </div>
            {error && <ErrorNotice message={error} raw={raw} />}
            <Button variant="primary" size="lg" icon={<Fingerprint size={16} />} loading={busy} disabled={!canSign} onClick={() => void sign()}>使用验证者私钥签名并出证</Button>
            {!canSign && <p className="form-footnote">{!hasRequest ? "请先提交推理请求。" : ![1, 6].includes(state.status) ? "当前请求状态不能提交证据。" : role !== "verifier" ? "需要切换为授权验证者。" : "该类型证据已经提交。"}</p>}
          </div>
        </Panel>
      </div>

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
              <div><span>Nonce</span><code title={selected.nonce}>{shortHex(selected.nonce, 12, 8)}</code></div>
              <div><span>覆盖范围</span><strong>coverage={selected.scope.coverage} · env={selected.scope.env}</strong></div>
              <div><span>最大时间偏差</span><strong>{selected.scope.maxSkew} 秒</strong></div>
            </div>
            <div className="detail-section"><h3>模型根（Scope）</h3><Hash value={selected.scope.modelRoot} full /></div>
            <div className="detail-section"><h3>报告 URI</h3><div className="tx-line"><Hash value={selected.uri} full /><Badge tone="neutral">链下保存</Badge></div></div>
            <div className="notice notice-warning"><LockKeyhole size={16} /><div><strong>签名验证方式</strong><p>EIP-712 签名在提交时由合约 ECDSA.recover 验证；链上只保存证据摘要、Scope、时间与 Nonce，不保存签名原文。</p></div></div>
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
