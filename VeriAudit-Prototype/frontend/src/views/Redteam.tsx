import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Crosshair,
  Download,
  ExternalLink,
  FileCode2,
  RefreshCcw,
  ShieldAlert,
  Swords,
} from "lucide-react";
import { api, downloadJson } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, ErrorNotice, Panel, cx } from "../components/ui";
import type { Redteam, RedteamRun, RedteamScenario } from "../types";
import { formatNumber } from "../utils";

function scenarioMap(run: RedteamRun) {
  return new Map(run.scenarios.map((scenario) => [scenario.id, scenario]));
}

export function RedteamCenter() {
  const [data, setData] = useState<Redteam | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setData(await api.redteam());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取 v2 红队验收结果");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const stubById = useMemo(() => scenarioMap(data?.stub ?? { scenarios: [] } as unknown as RedteamRun), [data]);
  const realById = useMemo(() => scenarioMap(data?.real ?? { scenarios: [] } as unknown as RedteamRun), [data]);
  const auditRows = useMemo(() => (data?.real.scenarios ?? []).flatMap((scenario) => scenario.audits.map((audit) => ({ scenario, audit }))), [data]);

  if (loading && !data) return <div className="content-loading"><span className="spinner" />正在读取远程 v2 红队验收结果…</div>;

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="V2.1 REDTEAM ACCEPTANCE"
        title="服务商掉包对抗：最新远程红队结果"
        description="远程 PR #2 的 v2.1 协议在真实 HTTP 服务商、模拟 TEE、独立行为审计员与链上争议之间做了 9 个场景的红队验收。这里只读展示结果与边界，不替换当前主协议。"
        actions={
          <>
            <Button variant="secondary" icon={<RefreshCcw size={15} />} loading={loading} onClick={() => void load()}>刷新结果</Button>
            <Button variant="secondary" icon={<Download size={15} />} onClick={() => { if (data) downloadJson("veriaudit-v2-redteam.json", data); }}>导出 JSON</Button>
            <Button variant="primary" icon={<ExternalLink size={15} />} onClick={() => { if (data) window.open(data.testPlanUrl, "_blank", "noopener,noreferrer"); }}>打开测试计划</Button>
          </>
        }
      />

      {error && <ErrorNotice message={error} onRetry={() => void load()} />}

      {data && (
        <>
          <div className="notice notice-warning redteam-caveat">
            <ShieldAlert size={18} />
            <div>
              <strong>这是远程 v2.1 协议的验收结果，不是当前 EIP-712 主协议的运行结果</strong>
              <p>{data.caveat} 数据来源：{data.source}；提交 <code>{data.commit}</code>；分支 <code>{data.branch}</code>。当前主协议的 37 项测试与 A/B/C 演示保持原样。</p>
            </div>
            <Badge tone="warning">只读参考</Badge>
          </div>

          <div className="redteam-stats">
            <StatCard label="Stub L1 验收" value={`${data.stub.summary.passed}/${data.stub.summary.total}`} detail="可复现的离线/CI 红队验收" tone="success" />
            <StatCard label="Real L2 验收" value={`${data.real.summary.passed}/${data.real.summary.total}`} detail="真实 Qwen3 vs Qwen2.5 掉包/模板/量化" tone="teal" />
            <StatCard label="旧合约攻击基线" value={`${data.baseline.summary.vulnerable}/${data.baseline.summary.total}`} detail="优化前旧合约可复现的攻击路径" tone="danger" />
            <StatCard label="优化前边缘验收" value={`${data.before.summary.passed}/${data.before.summary.total}`} detail="旧合约缺少 v2.1 协议能力" tone="neutral" />
          </div>

          <Panel title="v2.1 协议变化" subtitle="为什么这些能力不能直接叠在当前 EIP-712 主协议上" className="redteam-shift-panel">
            <div className="protocol-shift-grid">
              <div><span className="shift-icon"><FileCode2 size={18} /></span><strong>EIP-191 签名绑定</strong><p>执行证据绑定 chainId、contract、requestId、modelId/root、input/output、provider、kind、Scope；与当前 EIP-712 信封不同。</p></div>
              <div><span className="shift-icon"><Activity size={18} /></span><strong>证据强度分层</strong><p>只有 ZK/TEE 执行证据能让请求声明匹配；行为 MMD 报告单独锚定，仅用于争议，不能把单请求变成 Verified。</p></div>
              <div><span className="shift-icon"><Swords size={18} /></span><strong>红队对抗流程</strong><p>真实 HTTP 服务商、模拟 TEE 测量密钥、黑盒审计员与 9 个场景；验证者拒签、行为检测、争议罚没和退款形成闭环。</p></div>
              <div><span className="shift-icon"><Crosshair size={18} /></span><strong>协议规则收紧</strong><p>provider 授权、撤销后提现、仲裁窗口、超时退款、无欺诈报告不得罚没、有报告不得放行等规则。</p></div>
            </div>
          </Panel>

          <Panel title="场景矩阵" subtitle="远程 v2.1 的 9 个验收场景；当前页面读取 Stub 与 Real 两份结果" className="redteam-scenario-panel">
            <div className="redteam-table-wrap">
              <table className="redteam-table">
                <thead><tr><th>ID</th><th>场景</th><th>Stub</th><th>Real</th><th>Real 检查数</th><th>Real 备注</th></tr></thead>
                <tbody>
                  {data.real.scenarios.map((scenario) => {
                    const stub = stubById.get(scenario.id);
                    return (
                      <tr key={scenario.id}>
                        <td><code>{scenario.id}</code></td>
                        <td><strong>{scenario.name}</strong></td>
                        <td>{stub ? <ResultBadge passed={stub.passed} /> : "—"}</td>
                        <td><ResultBadge passed={scenario.passed} /></td>
                        <td>{scenario.checks}</td>
                        <td>{scenario.notes.length ? scenario.notes.join("；") : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>

          <div className="redteam-grid">
            <Panel title="真实行为审计摘要" subtitle="Real L2：每条件 25 条，n_perm=1000，alpha=0.01；行为报告只锚定，不单独通过执行证据">
              <div className="redteam-table-wrap">
                <table className="redteam-table">
                  <thead><tr><th>场景</th><th>报告类型</th><th>行为结论</th><th>MMD²</th><th>p 值</th><th>阴性对照 p</th></tr></thead>
                  <tbody>
                    {auditRows.map(({ scenario, audit }) => (
                      <tr key={`${scenario.id}-${audit.tag}`}>
                        <td>{scenario.id}</td>
                        <td><code>{audit.tag}</code></td>
                        <td><Badge tone={audit.verdict === "shift_detected" ? "danger" : "success"}>{audit.verdict === "shift_detected" ? "检出偏移" : "未检出偏移"}</Badge></td>
                        <td>{formatNumber(audit.mmd2)}</td>
                        <td>{audit.pValue}</td>
                        <td>{audit.negativeControlP}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="form-footnote">S3 的 Stub 量化是低功效负例（未检出），真实 Qwen3 int8 则检出；这说明检出率依赖模型与样本，不能把“未检出”当成“模型等价”。</p>
            </Panel>

            <Panel title="优化前攻击基线" subtitle="旧合约 0e35cdc 的可复现红队路径（历史基线，不是当前 EIP-712 合约）">
              <div className="exploit-list">
                {data.baseline.exploits.map((exploit) => (
                  <div className="exploit-row" key={exploit.id}>
                    <span className="exploit-icon"><AlertTriangle size={15} /></span>
                    <div><strong>{exploit.title}</strong><code>{exploit.id}</code></div>
                    <Badge tone="danger">可复现</Badge>
                  </div>
                ))}
              </div>
              <div className="note-box"><AlertTriangle size={15} /><p>优化前基线 7/7 可复现、Stub 验收 0/9；远程 v2.1 优化后达到 L0 62 项合约测试、L1/L2 9/9。这个页面是远程最新功能的验收证据，不是当前主协议的替代品。</p></div>
            </Panel>
          </div>

          <Panel title="如何阅读这页" subtitle="把 v2.1 红队结果与当前主协议分开看">
            <div className="redteam-reading">
              <div><span>1</span><p><strong>当前主协议仍是 EIP-712 线</strong>：模型版本键、多类型证据、独立仲裁者、拉取支付和 A/B/C 演示都保持不变。</p></div>
              <div><span>2</span><p><strong>v2.1 是另一条协议线</strong>：EIP-191、单执行证据 + 行为报告、owner 仲裁与退款规则；直接替换会让当前 UI/演示/37 项测试口径失配。</p></div>
              <div><span>3</span><p><strong>这页的价值</strong>：展示远程最新红队验收的完整证据链，以及“行为审计不能单独把请求变成 Verified”这一重要边界。</p></div>
            </div>
            <div className="redteam-actions">
              <a className="btn btn-secondary btn-sm" href="/docs/TEST_PLAN_v2.md" target="_blank" rel="noreferrer"><FileCode2 size={14} /><span>Test Plan v1</span><ArrowUpRight size={13} /></a>
              <Button variant="ghost" size="sm" onClick={() => { if (data) downloadJson("veriaudit-v2-redteam.json", data); }} icon={<Download size={14} />}>下载本页数据</Button>
            </div>
          </Panel>

          <div className="redteam-footer-note"><CheckCircle2 size={15} /> 远程 v2.1 验收：Stub 9/9、Real 9/9；当前主协议：37 项合约测试与本地演示不受影响。</div>
        </>
      )}
    </div>
  );
}

function ResultBadge({ passed }: { passed: boolean }) {
  return <Badge tone={passed ? "success" : "danger"}>{passed ? "通过" : "失败"}</Badge>;
}

function StatCard({ label, value, detail, tone }: { label: string; value: string; detail: string; tone: "success" | "teal" | "danger" | "neutral" }) {
  return (
    <div className={cx("redteam-stat", `stat-${tone}`)}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}
