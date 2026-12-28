import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileText,
  Printer,
  ShieldCheck,
} from "lucide-react";
import { api, downloadJson } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, EmptyState, ErrorNotice, Hash, Panel } from "../components/ui";
import { useApp } from "../context";
import type { ReportPayload } from "../types";
import { EVENT_LABELS, STATE_LABELS, formatEth, formatIso, formatTime, shortHex } from "../utils";

export function ReportCenter() {
  const { currentTask, notify } = useApp();
  const navigate = useNavigate();
  const [report, setReport] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = async () => {
    if (!currentTask) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      setReport(await api.report(currentTask.id, currentTask.model_name, currentTask.version));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法生成审计报告");
      setReport(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [currentTask?.id, currentTask?.version]);

  if (loading && !report) return <div className="content-loading"><span className="spinner" />正在汇总审计报告…</div>;
  if (!currentTask) return <EmptyState icon={<FileText size={24} />} title="请先选择审计任务" action={<Button onClick={() => navigate("/tasks")}>选择任务</Button>} />;

  const state = report?.state;
  const verification = report?.verification;
  const riskItems = verification?.checks.filter((item) => item.status !== "pass") ?? [];
  const summary = state ? `${currentTask.title}：v2.1 状态 ${state.stateLabel}，执行证据 ${state.evidence.length} 份，行为报告${state.auditReport?.exists ? "已锚定" : "未锚定"}，核验通过 ${verification?.checks.filter((item) => item.status === "pass").length ?? 0}/${verification?.checks.length ?? 10} 项。` : "";

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="AUDIT REPORT"
        title="报告不是结论截图，而是可追溯的证据链"
        description="在线预览 v2.1 当前任务的模型身份、请求绑定、执行证据、行为审计、核验、争议和信任边界；支持 JSON 导出与打印为 PDF。"
        actions={<><Button variant="secondary" icon={<ClipboardCopy size={15} />} onClick={() => { void navigator.clipboard.writeText(summary).then(() => notify("success", "报告摘要已复制")); }}>复制摘要</Button><Button variant="secondary" icon={<Download size={15} />} onClick={() => { if (report) downloadJson(`veriaudit-${currentTask.id}.json`, report); }}>导出 JSON</Button><Button variant="primary" icon={<Printer size={15} />} onClick={() => window.print()}>打印 / 保存 PDF</Button></>}
      />

      {error && <ErrorNotice message={error} onRetry={() => void load()} />}

      {report && state && verification && (
        <article className="report-paper">
          <header className="report-cover">
            <div className="report-cover-mark"><img src="/veriaudit-logo.svg" alt="VeriAudit" /></div>
            <div className="report-cover-meta">
              <span className="eyebrow">VERIAUDIT · AUDIT REPORT</span>
              <h1>可验证 AI 推理审计报告</h1>
              <p>让每一次 AI 推理都有据可查</p>
            </div>
            <div className="report-cover-facts">
              <div><span>报告生成</span><strong>{formatIso(report.generatedAt)}</strong></div>
              <div><span>任务</span><strong>{state.name}</strong></div>
              <div><span>状态</span><Badge tone={state.status === 2 ? "success" : state.status === 4 ? "info" : "neutral"}>{STATE_LABELS[state.status]}</Badge></div>
            </div>
          </header>

          <section className="report-section">
            <div className="report-section-head"><span>01</span><h2>审计任务与模型身份</h2></div>
            <div className="report-meta-grid">
              <div><span>任务名称</span><strong>{currentTask.title}</strong></div>
              <div><span>任务编号</span><code>{currentTask.id}</code></div>
              <div><span>模型标识</span><code>{currentTask.model_name}</code></div>
              <div><span>模型版本</span><strong>v{currentTask.version}</strong></div>
              <div><span>模型根</span><Hash value={state.registered.root} head={18} tail={10} /></div>
              <div><span>发布者</span><Hash value={state.registered.publisher} head={12} tail={8} /></div>
              <div><span>当前质押</span><strong>{formatEth(state.registered.stake)}</strong></div>
              <div><span>清单摘要</span><Hash value={state.registered.manifestHash} head={14} tail={10} /></div>
              <div><span>版本状态</span><Badge tone={state.registered.active ? "success" : "neutral"}>{state.registered.active ? "激活" : "已撤销"}</Badge></div>
            </div>
          </section>

          <section className="report-section">
            <div className="report-section-head"><span>02</span><h2>推理请求承诺</h2></div>
            <div className="report-commitments">
              <div><span>模型 modelId</span><Hash value={state.request.modelKey} full /></div>
              <div><span>v2.1 请求指纹（本地）</span><Hash value={state.requestHash} full /></div>
              <div><span>输入承诺 inputHash</span><Hash value={state.request.inputHash} full /></div>
              <div><span>输出承诺 outputHash</span><Hash value={state.request.outputHash} full /></div>
              <div><span>服务商</span><Hash value={state.request.provider} head={16} tail={10} /></div>
              <div><span>提交 / 截止</span><strong>{formatTime(state.request.submittedAt)} → {formatTime(state.request.deadline)}</strong></div>
            </div>
            <p className="report-note">v2.1 不承诺 configHash；链上只保存 modelId、inputHash、outputHash、provider 与 deadline。请求指纹仅用于页面展示，不声称是合约字段。</p>
          </section>

          <section className="report-section">
            <div className="report-section-head"><span>03</span><h2>证据清单</h2></div>
            {state.evidence.length ? (
              <div className="report-table-wrap"><table className="report-table"><thead><tr><th>类型</th><th>报告摘要</th><th>验证者</th><th>签发时间</th><th>Scope</th><th>当前授权</th></tr></thead><tbody>{state.evidence.map((item) => (
                <tr key={item.kind}><td>{item.kind === 1 ? "ZK 执行证据" : "TEE 执行证据"}</td><td className="mono-cell">{shortHex(item.digest, 16, 8)}</td><td className="mono-cell">{shortHex(item.scope.verifier, 10, 8)}</td><td>{formatTime(item.issuedAt)}</td><td>coverage {item.scope.coverage} · env {item.scope.env} · skew {item.scope.maxSkew}s</td><td><Badge tone={item.authorizedNow ? "success" : "warning"}>{item.authorizedNow ? "当前授权" : "当前已撤权"}</Badge></td></tr>
              ))}</tbody></table></div>
            ) : <p className="report-empty">当前任务尚未提交执行证据。</p>}
            {state.auditReport?.exists && (
              <div className="report-table-wrap" style={{ marginTop: 12 }}><table className="report-table"><thead><tr><th>行为审计报告</th><th>报告摘要</th><th>审计员</th><th>样本 / alpha</th><th>shiftDetected</th><th>作用</th></tr></thead><tbody><tr><td>独立锚定</td><td className="mono-cell">{shortHex(state.auditReport.digest, 16, 8)}</td><td className="mono-cell">{shortHex(state.auditReport.auditor, 10, 8)}</td><td>{state.auditReport.nSamples} / {state.auditReport.alphaBps} bps</td><td><Badge tone={state.auditReport.shiftDetected ? "danger" : "success"}>{String(state.auditReport.shiftDetected)}</Badge></td><td>仅作争议依据</td></tr></tbody></table></div>
            )}
          </section>

          <section className="report-section">
            <div className="report-section-head"><span>04</span><h2>联合核验</h2></div>
            <div className="report-verification-summary"><strong>{verification.checks.filter((item) => item.status === "pass").length} / {verification.checks.length}</strong><span>项协议检查通过</span><Badge tone={riskItems.length ? "warning" : "success"}>{riskItems.length ? `${riskItems.length} 项待关注` : "全部通过"}</Badge></div>
            <div className="report-table-wrap"><table className="report-table"><thead><tr><th>检查项</th><th>结果</th><th>实际值</th><th>核验依据</th></tr></thead><tbody>{verification.checks.map((check) => (
              <tr key={check.id}><td>{check.title}</td><td><Badge tone={check.status === "pass" ? "success" : check.status === "fail" ? "danger" : check.status === "warn" ? "warning" : "neutral"}>{check.status === "pass" ? "已通过" : check.status === "fail" ? "未通过" : check.status === "warn" ? "需要复核" : check.status === "claim" ? "声明/展示" : "未检查"}</Badge></td><td className="mono-cell">{shortHex(check.actual, 26, 10)}</td><td>{check.basis}</td></tr>
            ))}</tbody></table></div>
            <div className="report-trust"><ShieldCheck size={18} /><div><strong>信任边界与风险提示</strong><p>{verification.trustBoundary}</p></div></div>
          </section>

          <section className="report-section">
            <div className="report-section-head"><span>05</span><h2>链上记录与时间线</h2></div>
            <div className="report-table-wrap"><table className="report-table"><thead><tr><th>时间</th><th>事件</th><th>区块</th><th>交易</th></tr></thead><tbody>{state.timeline.map((event) => (
              <tr key={`${event.tx}-${event.event}`}><td>{formatTime(event.timestamp)}</td><td>{EVENT_LABELS[event.event] || event.event}</td><td>#{event.block}</td><td className="mono-cell">{shortHex(event.tx, 16, 8)}</td></tr>
            ))}</tbody></table></div>
          </section>

          <section className="report-section report-final">
            <div className="report-section-head"><span>06</span><h2>信任假设与局限性</h2></div>
            <ul className="report-list">{report.trust.map((item) => <li key={item}><AlertTriangle size={15} />{item}</li>)}</ul>
            <div className="report-signature"><CheckCircle2 size={18} /><div><strong>报告生成方式</strong><p>本报告由 VeriAudit 本地原型读取当前 Hardhat 链与本地链下报告文件生成；链上数据未经中心化数据库改写。</p></div></div>
          </section>

          <footer className="report-footer"><span>VeriAudit · 可信 AI 推理审计平台</span><span>任务 {state.id} · 区块 #{state.blockNumber} · {formatIso(report.generatedAt)}</span></footer>
        </article>
      )}

      {!report && !loading && !error && (
        <EmptyState icon={<FileText size={24} />} title="暂无审计报告">当前任务还没有可生成的报告内容。</EmptyState>
      )}
    </div>
  );
}
