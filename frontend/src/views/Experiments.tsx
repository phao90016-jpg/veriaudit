import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, Download, FlaskConical, Info, LineChart as LineIcon, RefreshCcw, Table2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend, Bar as BarSeries, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, downloadCsv } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, ErrorNotice, Panel, cx } from "../components/ui";
import type { Experiments } from "../types";

type TabKey = "e1" | "e2" | "e3" | "e4" | "e5";
type E5Case = { step: string; t_ms: number; extra?: { tx?: string; gas?: number; status?: number } };

const TABS: Array<{ key: TabKey; label: string; title: string; icon: React.ReactNode }> = [
  { key: "e1", label: "E1 成本", title: "请求提交 Gas 成本", icon: <LineIcon size={16} /> },
  { key: "e2", label: "E2 延迟", title: "同步 vs 异步路径", icon: <BarChart3 size={16} /> },
  { key: "e3", label: "E3 行为", title: "行为 MMD 检出", icon: <FlaskConical size={16} /> },
  { key: "e4", label: "E4 防御", title: "基础攻击拒绝", icon: <AlertTriangle size={16} /> },
  { key: "e5", label: "E5 争议", title: "争议与直接结算", icon: <Table2 size={16} /> },
];

const tipStyle = { background: "#fff", border: "1px solid #E2E8F0", borderRadius: 10, boxShadow: "0 8px 24px rgba(20,33,61,.12)", fontSize: 12 };
const n = (value: unknown) => Number(value || 0);

export function ExperimentsCenter() {
  const [data, setData] = useState<Experiments | null>(null);
  const [tab, setTab] = useState<TabKey>("e1");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      setData(await api.experiments());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取实验数据");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const e1 = useMemo(() => (data?.e1 ?? []).map((row) => ({
    n: n(row.N),
    singleTotal: n(row.single_total_gas),
    batchTotal: n(row.batch_gas),
    singlePerReq: n(row.single_per_req),
    batchPerReq: n(row.batch_per_req),
    saving: n(row.saving_ratio),
  })), [data]);
  const e2 = useMemo(() => (data?.e2 ?? []).map((row) => ({ mode: String(row.mode), n: n(row.n), min: n(row.min_ms), p50: n(row.p50_ms), max: n(row.max_ms), mean: n(row.mean_ms) })), [data]);
  const e3 = useMemo(() => (data?.e3 ?? []).map((row) => ({ distortion: String(row.distortion), mmd2: n(row.mmd2), p: n(row.p_value), detected: row.detected === "1" || row.detected === "True" })), [data]);
  const e4 = useMemo(() => (data?.e4 ?? []).map((row) => ({ attack: String(row.attack), blocked: String(row.blocked).toLowerCase() === "true" || row.blocked === "1" })), [data]);
  const e5 = useMemo(() => (data?.e5 && !Array.isArray(data.e5) ? data.e5 : {}) as Record<string, E5Case[]>, [data]);

  const current = TABS.find((item) => item.key === tab)!;
  const blocked = e4.filter((row) => row.blocked).length;
  const detected = e3.filter((row) => row.detected).length;

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="EXPERIMENT LAB"
        title="实验看板：v2.1 的真实数据与边界"
        description="所有图表从 results/ 的 v2.1 实验文件读取；不把统计检出当作执行证明，也不把批量根当成完整审计。"
        actions={<Button variant="secondary" icon={<RefreshCcw size={15} />} loading={loading} onClick={() => void load()}>刷新数据</Button>}
      />

      {error && <ErrorNotice message={error} onRetry={() => void load()} />}

      <div className="experiment-source-bar">
        <FlaskConical size={18} />
        <div><strong>数据来源</strong><p>{data?.source || "results/ 下的 v2.1 实验文件"}；E1–E5 为本地 Hardhat 与行为实验的结果。</p></div>
        <Badge tone="teal">v2.1</Badge>
      </div>

      <div className="experiment-tabs">
        {TABS.map((item) => (
          <button key={item.key} type="button" className={cx("experiment-tab", tab === item.key && "active")} onClick={() => setTab(item.key)}>
            {item.icon}<span><strong>{item.label}</strong><small>{item.title}</small></span>
          </button>
        ))}
      </div>

      <div className="experiment-head"><div><span className="eyebrow">{tab.toUpperCase()} / {current.title}</span><h2>{tab === "e1" ? "批量根只省请求提交，不等于完整审计降本" : tab === "e2" ? "异步路径处理的内容更少，不能当作完整加速比" : tab === "e3" ? "行为 MMD 只能说明分布差异" : tab === "e4" ? "基础攻击必须按预期被拒绝" : "v2.1 争议直接结算，不使用 Pull Payment"}</h2></div>
        <div className="experiment-actions"><Badge tone="neutral">v2.1 数据</Badge></div>
      </div>

      {tab === "e1" && (
        <div className="experiment-grid">
          <Panel title="单请求 vs 批量根" subtitle="gas 随 N 的变化；注意批量根当前没有逐条包含证明" className="chart-panel">
            <div className="chart-box" style={{ height: 300 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={e1} margin={{ top: 8, right: 18, left: 8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e7edf5" /><XAxis dataKey="n" /><YAxis tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`} /><Tooltip contentStyle={tipStyle} /><Legend />
                  <Line type="monotone" dataKey="singleTotal" name="逐条请求 gas" stroke="#2456C4" strokeWidth={2} />
                  <Line type="monotone" dataKey="batchTotal" name="批量根 gas" stroke="#00897B" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <p className="chart-note">只比较“请求提交”这一步；批量根没有包含证明/逐条查询消费方，不能外推到完整审计成本。</p>
          </Panel>
          <Panel title="E1 数据表" subtitle="来自 results/e1_gas.csv" action={<Button variant="ghost" size="sm" icon={<Download size={14} />} onClick={() => downloadCsv("v2-e1-gas.csv", data?.e1 ?? [])}>CSV</Button>}>
            <div className="data-table-wrap"><table className="data-table"><thead><tr><th>N</th><th>逐条总额</th><th>批量根</th><th>逐条/请求</th><th>批量/请求</th><th>节省倍数</th></tr></thead><tbody>{e1.map((row) => <tr key={row.n}><td>{row.n}</td><td>{row.singleTotal.toLocaleString()}</td><td>{row.batchTotal.toLocaleString()}</td><td>{row.singlePerReq.toLocaleString()}</td><td>{row.batchPerReq.toLocaleString()}</td><td><Badge tone="info">{row.saving}×</Badge></td></tr>)}</tbody></table></div>
            <div className="experiment-method"><Info size={16} /><div><strong>诚实口径</strong><p>E1 仅比较 submitRequest 与 submitBatch 的请求提交 gas；不是完整审计成本。</p></div></div>
          </Panel>
        </div>
      )}

      {tab === "e2" && (
        <div className="experiment-grid">
          <Panel title="同步 vs 异步路径延迟" subtitle="ms；异步只做请求+batch，并计入批次等待" className="chart-panel">
            <div className="chart-box" style={{ height: 300 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={e2} margin={{ top: 8, right: 18, left: 8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e7edf5" /><XAxis dataKey="mode" /><YAxis unit=" ms" /><Tooltip contentStyle={tipStyle} /><Legend />
                  <BarSeries dataKey="p50" name="P50" fill="#2456C4" radius={[4, 4, 0, 0]} /><BarSeries dataKey="mean" name="均值" fill="#00897B" radius={[4, 4, 0, 0]} /><BarSeries dataKey="max" name="最大" fill="#D59616" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="chart-note">同步路径含请求+证据+核验；异步路径只做请求+batch。两者处理内容不同，不能当作端到端加速比。</p>
          </Panel>
          <Panel title="E2 数据表" subtitle="来自 results/e2_latency.csv" action={<Button variant="ghost" size="sm" icon={<Download size={14} />} onClick={() => downloadCsv("v2-e2-latency.csv", data?.e2 ?? [])}>CSV</Button>}>
            <div className="data-table-wrap"><table className="data-table"><thead><tr><th>路径</th><th>N</th><th>最小</th><th>P50</th><th>最大</th><th>均值</th></tr></thead><tbody>{e2.map((row) => <tr key={row.mode}><td>{row.mode}</td><td>{row.n}</td><td>{row.min}</td><td>{row.p50}</td><td>{row.max}</td><td>{row.mean}</td></tr>)}</tbody></table></div>
            <div className="experiment-method"><Info size={16} /><div><strong>诚实口径</strong><p>本地 Hardhat 数值不可外推公链；异步路径等待批次根确认，且不等价于完整审计。</p></div></div>
          </Panel>
        </div>
      )}

      {tab === "e3" && (
        <div className="experiment-grid">
          <Panel title="行为 MMD²" subtitle={`${detected}/${e3.length} 个条件被检出；p 值不是作弊概率`} className="chart-panel">
            <div className="chart-box" style={{ height: 300 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={e3} margin={{ top: 8, right: 18, left: 8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e7edf5" /><XAxis dataKey="distortion" /><YAxis /><Tooltip contentStyle={tipStyle} /><Legend />
                  <BarSeries dataKey="mmd2" name="MMD²" fill="#2456C4" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="chart-note">行为检验是分布级证据；未检出并不等于模型一定合规，检出也不能证明某一个请求实际用了哪个模型。</p>
          </Panel>
          <Panel title="E3 数据表" subtitle="来自 results/e3_detection.csv / .json" action={<Button variant="ghost" size="sm" icon={<Download size={14} />} onClick={() => downloadCsv("v2-e3-detection.csv", data?.e3 ?? [])}>CSV</Button>}>
            <div className="data-table-wrap"><table className="data-table"><thead><tr><th>扭曲</th><th>MMD²</th><th>p 值</th><th>检出</th></tr></thead><tbody>{e3.map((row) => <tr key={row.distortion}><td>{row.distortion}</td><td>{row.mmd2}</td><td>{row.p}</td><td><Badge tone={row.detected ? "danger" : "success"}>{row.detected ? "检出" : "未检出"}</Badge></td></tr>)}</tbody></table></div>
            <div className="experiment-method"><Info size={16} /><div><strong>真实模型实验</strong><p>真实 Qwen3-0.6B vs Qwen2.5-0.5B-Instruct 的掉包/模板/int8 结果在红队验收页展示；本表是 E3 独立实验口径。</p></div></div>
          </Panel>
        </div>
      )}

      {tab === "e4" && (
        <div className="experiment-grid">
          <Panel title="攻击拒绝覆盖" subtitle={`${blocked}/${e4.length} 个基础攻击被拒绝`} className="chart-panel">
            <div className="behaviour-grid e4-grid">{e4.map((row) => <div className="behaviour-card" key={row.attack}><span><AlertTriangle size={16} /></span><strong>{row.attack}</strong><Badge tone={row.blocked ? "success" : "danger"}>{row.blocked ? "已拒绝" : "未拒绝"}</Badge></div>)}</div>
            <p className="chart-note">v2.1 E4 覆盖 6 类基础攻击：错误模型根、错误 kind、错误 env、伪造签名、超时证据、重复证据等；具体以 CSV 为准。</p>
          </Panel>
          <Panel title="E4 数据表" subtitle="来自 results/e4_attack.csv" action={<Button variant="ghost" size="sm" icon={<Download size={14} />} onClick={() => downloadCsv("v2-e4-attack.csv", data?.e4 ?? [])}>CSV</Button>}>
            <div className="data-table-wrap"><table className="data-table"><thead><tr><th>攻击</th><th>被拒绝</th></tr></thead><tbody>{e4.map((row) => <tr key={row.attack}><td>{row.attack}</td><td><Badge tone={row.blocked ? "success" : "danger"}>{row.blocked ? "是" : "否"}</Badge></td></tr>)}</tbody></table></div>
            <div className="experiment-method"><Info size={16} /><div><strong>v2.1 规则</strong><p>错误声明在证据提交时被拒绝；超时证据被拒绝且请求可标记过期；行为报告不能冒充执行证据。</p></div></div>
          </Panel>
        </div>
      )}

      {tab === "e5" && (
        <div className="experiment-grid">
          <Panel title="争议案件" subtitle="normal / cheat / false_alarm 的时间线" className="chart-panel">
            <div className="data-table-wrap"><table className="data-table"><thead><tr><th>案件</th><th>步骤</th><th>t (ms)</th><th>gas</th></tr></thead><tbody>
              {Object.entries(e5).flatMap(([caseName, steps]) => (steps ?? []).map((step, index) => <tr key={`${caseName}-${index}`}><td>{caseName}</td><td>{step.step}</td><td>{step.t_ms}</td><td>{step.extra?.gas ?? "—"}</td></tr>))}
            </tbody></table></div>
            <p className="chart-note">v2.1 在裁决时直接转账给胜方，没有 pull payment 待提取余额；误报时挑战金直接归发布者。</p>
          </Panel>
          <Panel title="E5 口径" subtitle="来自 results/e5_dispute.json">
            <div className="experiment-method"><Info size={16} /><div><strong>三个案件</strong><p>normal：正常流程；cheat：有 shiftDetected 报告的服务商有责；false_alarm：挑战者误报。每个案件独立模型，否则状态会相互影响。</p></div></div>
            <div className="experiment-method"><AlertTriangle size={16} /><div><strong>与旧实验的区别</strong><p>v2.1 没有拉取支付余额，因此 E5 不再展示“待提取”资金；裁决与退款在交易中直接完成。</p></div></div>
          </Panel>
        </div>
      )}
    </div>
  );
}

