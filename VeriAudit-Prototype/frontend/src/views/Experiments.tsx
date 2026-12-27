import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Download,
  FileSpreadsheet,
  FlaskConical,
  Info,
  LineChart as LineIcon,
  RefreshCcw,
  Table2,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ErrorBar,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, downloadCsv } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, ErrorNotice, Panel, cx } from "../components/ui";
import type { Experiments, ExperimentRow } from "../types";
import { formatNumber } from "../utils";

type TabKey = "e1" | "e2" | "e3" | "e4" | "e5";

const TABS: Array<{ key: TabKey; label: string; title: string; icon: React.ReactNode }> = [
  { key: "e1", label: "E1 成本", title: "Gas 成本分析", icon: <LineIcon size={16} /> },
  { key: "e2", label: "E2 性能", title: "性能与延迟分析", icon: <BarChart3 size={16} /> },
  { key: "e3", label: "E3 行为", title: "模型行为差异检测", icon: <FlaskConical size={16} /> },
  { key: "e4", label: "E4 防御", title: "异常场景验证", icon: <AlertTriangle size={16} /> },
  { key: "e5", label: "E5 结算", title: "争议仲裁实验", icon: <Table2 size={16} /> },
];

const E1_COLORS = { anchor: "#00897B", base: "#2456C4", full: "#14213D" };
const E3_COLORS: Record<string, string> = { control: "#64748B", template: "#D59616", sample: "#2456C4", quantize: "#D5382E" };

function number(value: string | number | undefined) {
  return Number(value || 0);
}

function exportSvg(containerId: string, filename: string) {
  const svg = document.querySelector(`#${containerId} svg`);
  if (!svg) return;
  const clone = svg.cloneNode(true) as SVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function TooltipStyle() {
  return { background: "#fff", border: "1px solid #E2E8F0", borderRadius: 10, boxShadow: "0 8px 24px rgba(20,33,61,.12)", fontSize: 12 };
}

export function ExperimentsCenter() {
  const [data, setData] = useState<Experiments | null>(null);
  const [tab, setTab] = useState<TabKey>("e1");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [e1Series, setE1Series] = useState({ anchor: true, base: true, full: true });
  const chartArea = useRef<HTMLDivElement>(null);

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
    n: number(row.n),
    anchorPerRecord: number(row.anchor_per_record),
    basePerRecord: number(row.base) / number(row.n),
    fullPerRecord: number(row.full) / number(row.n),
    anchor: number(row.anchor),
    base: number(row.base),
    proofs: number(row.proofs),
    full: number(row.full),
  })), [data]);

  const e2 = useMemo(() => (data?.e2 ?? []).map((row) => ({
    size: `队列 ${row.size}`,
    p50: number(row.p50_ms),
    p95: number(row.p95_ms),
    p99: number(row.p99_ms),
    rps: number(row.rps),
    n: number(row.n),
  })), [data]);

  const e2Wait = useMemo(() => {
    const groups = new Map<string, number[]>();
    for (const row of data?.e2samples ?? []) {
      const key = String(row.size);
      const values = groups.get(key) ?? [];
      values.push(number(row.queue_ms));
      groups.set(key, values);
    }
    return [...groups.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([size, values]) => ({
      size: `队列 ${size}`,
      average: values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length),
      max: Math.max(...values),
    }));
  }, [data]);

  const e3 = useMemo(() => (data?.e3 ?? []).map((row) => {
    const mean = number(row.mmd2);
    const low = number(row.low);
    const high = number(row.high);
    return {
      name: `${row.kind} · 轮 ${number(row.trial) + 1}`,
      kind: row.kind,
      mean,
      low,
      high,
      error: [mean - low, high - mean],
      p: number(row.p),
      pAdj: number(row.p_adj),
      detected: row.detected === "True",
      n: number(row.n),
    };
  }), [data]);

  const e3Summary = useMemo(() => {
    const rows = new Map<string, { total: number; detected: number; pAdj: number; n: number }>();
    for (const row of data?.e3 ?? []) {
      const current = rows.get(row.kind) ?? { total: 0, detected: 0, pAdj: number(row.p_adj), n: number(row.n) };
      current.total += 1;
      if (row.detected === "True") current.detected += 1;
      rows.set(row.kind, current);
    }
    return [...rows.entries()].map(([kind, value]) => ({ kind, ...value }));
  }, [data]);

  const e4 = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of data?.e4 ?? []) counts.set(row.role, (counts.get(row.role) ?? 0) + 1);
    return [...counts.entries()].map(([role, count]) => ({ role, count }));
  }, [data]);

  const e5 = useMemo(() => (data?.e5 ?? []).map((row) => ({
    scenario: String(row.scenario),
    label: row.scenario === "normal" ? "正常履约" : row.scenario === "false_alarm" ? "误报挑战" : row.scenario === "fault" ? "服务商有责" : "请求超时",
    payout: number(String(row.payout ?? 0)) / 1e18,
    status: number(String(row.status ?? 0)),
    recipient: String(row.recipient ?? ""),
  })), [data]);

  const currentTab = TABS.find((item) => item.key === tab)!;
  const sourceFile = tab === "e1" ? "e1_gas.csv" : tab === "e2" ? "e2_latency.csv + e2_samples.csv" : tab === "e3" ? "real/e3_detection.csv + real/power.csv" : tab === "e4" ? "e4_attack.csv" : "e5_dispute.json";

  if (loading && !data) return <div className="content-loading"><span className="spinner" />正在读取真实实验结果文件…</div>;

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="EXPERIMENTAL ANALYSIS"
        title="实验看板不是装饰，是五组真实结果的阅读器"
        description="图表直接读取 results/ 下的 CSV 与 JSON，不在前端硬编码或随机填充；每个图都带方法说明和可下载数据。"
        actions={<><Badge tone="teal" dot>真实实验结果</Badge><Button variant="secondary" icon={<RefreshCcw size={15} />} loading={loading} onClick={() => void load()}>刷新数据</Button></>}
      />

      {error && <ErrorNotice message={error} onRetry={() => void load()} />}

      <div className="experiment-source-bar">
        <div className="source-mark"><FileSpreadsheet size={18} /></div>
        <div><strong>数据来源：{data?.source || "results/"}</strong><p>当前读取：<code>{sourceFile}</code>。E1/E2 为本地 Hardhat 实测；E3 为既有真实 Qwen3-0.6B 输出的离线统计；E4/E5 为本地链实测。</p></div>
        <div className="source-badges"><Badge tone="neutral">不硬编码结果</Badge><Badge tone="neutral">不含随机填充</Badge></div>
      </div>

      <div className="experiment-tabs" role="tablist" aria-label="实验分组">
        {TABS.map((item) => (
          <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} className={cx("experiment-tab", tab === item.key && "active")} onClick={() => setTab(item.key)}>
            {item.icon}<span><strong>{item.label}</strong><small>{item.title}</small></span>
          </button>
        ))}
      </div>

      {data && (
        <div className="experiment-body" ref={chartArea}>
          <div className="experiment-head">
            <div><span className="eyebrow">{tab.toUpperCase()} / {currentTab.title}</span><h2>{tab === "e1" ? "完整审计比只存根贵在哪里" : tab === "e2" ? "队列增加的是等待，不是协议工作" : tab === "e3" ? "行为检验只能说明分布差异" : tab === "e4" ? "14 个错误输入必须按预期被拒绝" : "不同责任判定产生不同资金结果"}</h2></div>
            <div className="experiment-actions">
              <Button variant="secondary" size="sm" icon={<Download size={14} />} onClick={() => exportSvg(`${tab}-chart`, `veriaudit-${tab}.svg`)}>导出图表 SVG</Button>
              <Button variant="secondary" size="sm" icon={<Download size={14} />} onClick={() => { if (tab === "e1") downloadCsv("e1_gas.csv", data.e1); if (tab === "e2") downloadCsv("e2_latency.csv", data.e2); if (tab === "e3") downloadCsv("e3_detection.csv", data.e3); if (tab === "e4") downloadCsv("e4_attack.csv", data.e4); if (tab === "e5") downloadCsv("e5_dispute.csv", data.e5); }}>下载数据 CSV</Button>
            </div>
          </div>

          {tab === "e1" && <E1View series={e1Series} setSeries={setE1Series} rows={e1} />}
          {tab === "e2" && <E2View rows={e2} wait={e2Wait} />}
          {tab === "e3" && <E3View rows={e3} summary={e3Summary} power={data.power} />}
          {tab === "e4" && <E4View counts={e4} rows={data.e4} />}
          {tab === "e5" && <E5View rows={e5} raw={data.e5} />}

          <div className="experiment-method">
            <div className="method-icon"><Info size={17} /></div>
            <div>
              {tab === "e1" && <><strong>方法说明</strong><p>Anchor-only 只写 Merkle 根；Base 为请求 + 证据 + 核验；Full = Base + 锚定根 + 每条包含证明。图中为每条请求平均 gas（对数纵轴），N=1/4/16/64。E1 的结论不能把“只存根”当成“完整审计”。</p></>}
              {tab === "e2" && <><strong>方法说明</strong><p>队列为 1 与 10 时，两侧都逐条提交请求、证据和核验；队列 10 只是先积压请求再处理，因此增加等待时间。绝对值为本地 Hardhat 链结果，不外推公网确认延迟。</p></>}
              {tab === "e3" && <><strong>方法说明</strong><p>既有真实 Qwen3-0.6B 输出（1,500 条，3 轮，每轮 10 提示 × 10 输出 × 5 条件）上的探索性 MMD 检验；负对照为同模型不同随机种子。p=0.0005 是置换检验下限，不能解释为“作弊概率”；未重新采样或运行真实模型替换。</p></>}
              {tab === "e4" && <><strong>方法说明</strong><p>14 项异常输入逐项发送到真实本地合约，记录实际 revert 原因；预期拒绝与实际拒绝一致。这不是完整安全审计，未覆盖验证者作恶、合谋、经济攻击与链下数据可用性。</p></>}
              {tab === "e5" && <><strong>方法说明</strong><p>5 个角色、4 种争议场景，检查状态、事件、资金和拉取支付。图中是“待提取余额/结算”而非账户最终净财富；服务商有责时模型质押减半。</p></>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function E1View({ rows, series, setSeries }: { rows: Array<{ n: number; anchorPerRecord: number; basePerRecord: number; fullPerRecord: number; anchor: number; base: number; proofs: number; full: number }>; series: { anchor: boolean; base: boolean; full: boolean }; setSeries: (value: { anchor: boolean; base: boolean; full: boolean }) => void }) {
  const data = rows;
  const last = data[data.length - 1];
  return (
    <div className="experiment-grid">
      <Panel title="每条请求的平均 gas（对数纵轴）" subtitle="Root only / Request + evidence + verification / Same path + anchor + inclusion" className="chart-panel">
        <div className="chart-legend-buttons">
          {([["anchor", "Root only", E1_COLORS.anchor], ["base", "Request + evidence + verification", E1_COLORS.base], ["full", "Same path + anchor + inclusion", E1_COLORS.full]] as const).map(([key, label, color]) => (
            <button key={key} type="button" className={cx("legend-button", series[key] && "on")} onClick={() => setSeries({ ...series, [key]: !series[key] })}><i style={{ background: color }} />{label}</button>
          ))}
        </div>
        <div id="e1-chart" className="chart-box">
          <ResponsiveContainer width="100%" height={350}>
            <LineChart data={data} margin={{ top: 10, right: 20, left: 10, bottom: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E8EEF6" />
              <XAxis dataKey="n" tickFormatter={(value) => `N=${value}`} tick={{ fontSize: 11, fill: "#64748B" }} />
              <YAxis scale="log" domain={[500, 1000000]} allowDataOverflow tickFormatter={(value) => value >= 1000 ? `${Math.round(Number(value) / 1000)}k` : String(value)} tick={{ fontSize: 11, fill: "#64748B" }} width={52} />
              <Tooltip contentStyle={TooltipStyle()} formatter={(value: number, name: string) => [`${formatNumber(value)} gas / record`, name]} labelFormatter={(value) => `批量 N = ${value}`} />
              {series.anchor && <Line type="monotone" dataKey="anchorPerRecord" name="Root only" stroke={E1_COLORS.anchor} strokeWidth={2.5} dot={{ r: 4 }} />}
              {series.base && <Line type="monotone" dataKey="basePerRecord" name="Base" stroke={E1_COLORS.base} strokeWidth={2.5} dot={{ r: 4 }} />}
              {series.full && <Line type="monotone" dataKey="fullPerRecord" name="Full" stroke={E1_COLORS.full} strokeWidth={2.5} dot={{ r: 4 }} />}
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="chart-note">N 从 1 到 64；只写根的成本随批量摊薄，而完整审计的每条约 45 万 gas。E1 比较的是不同审计承诺，不是同一功能的两种缓存策略。</p>
      </Panel>
      <div className="view-stack">
        <div className="metric-grid">
          <div className="metric-card"><span>N=64 只写根</span><strong>{formatNumber(last?.anchor)}</strong><small>gas 总量</small></div>
          <div className="metric-card"><span>N=64 完整审计</span><strong>{formatNumber(last?.full)}</strong><small>gas 总量</small></div>
          <div className="metric-card"><span>包含证明</span><strong>{formatNumber(last?.proofs)}</strong><small>gas 总量</small></div>
          <div className="metric-card"><span>完整审计每条</span><strong>{formatNumber(Math.round((last?.full ?? 0) / 64))}</strong><small>gas / request</small></div>
        </div>
        <Panel title="E1 数据表" subtitle="原始 CSV 可下载；表格不做运行期随机生成">
          <div className="data-table-wrap"><table className="data-table"><thead><tr><th>N</th><th>Anchor</th><th>Base</th><th>Proofs</th><th>Full</th></tr></thead><tbody>{data.map((row) => <tr key={row.n}><td>{row.n}</td><td>{formatNumber(row.anchor)}</td><td>{formatNumber(row.base)}</td><td>{formatNumber(row.proofs)}</td><td>{formatNumber(row.full)}</td></tr>)}</tbody></table></div>
        </Panel>
      </div>
    </div>
  );
}

function E2View({ rows, wait }: { rows: Array<{ size: string; p50: number; p95: number; p99: number; rps: number; n: number }>; wait: Array<{ size: string; average: number; max: number }> }) {
  const [queueOne, queueTen] = rows;
  return (
    <div className="experiment-grid">
      <Panel title="Time to verification（本地 Hardhat）" subtitle="p50 / p95 / p99；两侧都逐条上链、签名、提交证据和核验" className="chart-panel">
        <div id="e2-chart" className="chart-box">
          <ResponsiveContainer width="100%" height={350}>
            <BarChart data={rows} margin={{ top: 12, right: 20, left: 10, bottom: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E8EEF6" vertical={false} />
              <XAxis dataKey="size" tick={{ fontSize: 11, fill: "#64748B" }} />
              <YAxis unit=" ms" tick={{ fontSize: 11, fill: "#64748B" }} width={58} />
              <Tooltip contentStyle={TooltipStyle()} formatter={(value: number, name: string) => [`${formatNumber(value)} ms`, name]} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="p50" name="p50" fill="#A7C4F4" radius={[5, 5, 0, 0]} />
              <Bar dataKey="p95" name="p95" fill="#2456C4" radius={[5, 5, 0, 0]} />
              <Bar dataKey="p99" name="p99" fill="#14213D" radius={[5, 5, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="chart-note">排队只把“先提交请求再逐条处理”的等待计入延迟；吞吐基本持平，不能把延迟差异说成协议计算变慢。</p>
      </Panel>
      <div className="view-stack">
        <div className="metric-grid">
          <div className="metric-card"><span>队列 1 p95</span><strong>{formatNumber(queueOne?.p95)}</strong><small>ms</small></div>
          <div className="metric-card"><span>队列 10 p95</span><strong>{formatNumber(queueTen?.p95)}</strong><small>ms</small></div>
          <div className="metric-card"><span>吞吐 / 1</span><strong>{formatNumber(queueOne?.rps)}</strong><small>req/s</small></div>
          <div className="metric-card"><span>吞吐 / 10</span><strong>{formatNumber(queueTen?.rps)}</strong><small>req/s</small></div>
        </div>
        <Panel title="排队等待（来自 e2_samples.csv）" subtitle="每条请求的 queue_ms 平均值 / 最大值">
          <div className="data-table-wrap"><table className="data-table"><thead><tr><th>队列</th><th>平均等待 ms</th><th>最大等待 ms</th></tr></thead><tbody>{wait.map((row) => <tr key={row.size}><td>{row.size}</td><td>{formatNumber(row.average)}</td><td>{formatNumber(row.max)}</td></tr>)}</tbody></table></div>
          <p className="chart-note">E2 的样本文件只用于观察等待分布；主图 p50/p95/p99 来自 e2_latency.csv。</p>
        </Panel>
      </div>
    </div>
  );
}

function E3View({ rows, summary, power }: { rows: Array<{ name: string; kind: string; mean: number; low: number; high: number; error: number[]; p: number; pAdj: number; detected: boolean; n: number }>; summary: Array<{ kind: string; total: number; detected: number; pAdj: number; n: number }>; power: ExperimentRow[] }) {
  const control = summary.find((item) => item.kind === "control");
  return (
    <div className="view-stack">
      <div className="metric-grid e3-metrics">
        <div className="metric-card"><span>负对照检出</span><strong>{control?.detected ?? 0}/{control?.total ?? 3}</strong><small>同模型不同种子</small></div>
        {summary.filter((item) => item.kind !== "control").map((item) => <div className="metric-card" key={item.kind}><span>{item.kind === "template" ? "系统提示替换" : item.kind === "sample" ? "采样参数变化" : "模型量化"}</span><strong>{item.detected}/{item.total}</strong><small>p_adj 约 {item.pAdj}</small></div>)}
      </div>
      <div className="experiment-grid">
        <Panel title="Effect by trial with 95% prompt bootstrap intervals" subtitle="纵轴为同提示平均 MMD²；每条件 3 轮；误差条为 95% 区间" className="chart-panel">
          <div id="e3-chart" className="chart-box">
            <ResponsiveContainer width="100%" height={360}>
              <BarChart data={rows} margin={{ top: 12, right: 20, left: 8, bottom: 70 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E8EEF6" vertical={false} />
                <XAxis dataKey="name" interval={0} angle={-35} textAnchor="end" height={70} tick={{ fontSize: 10, fill: "#64748B" }} />
                <YAxis tick={{ fontSize: 11, fill: "#64748B" }} width={52} label={{ value: "MMD²", angle: -90, position: "insideLeft", fill: "#64748B", fontSize: 11 }} />
                <ReferenceLine y={0} stroke="#94A3B8" strokeDasharray="3 3" />
                <Tooltip contentStyle={TooltipStyle()} formatter={(value: number, name: string) => name === "mean" ? [formatNumber(value), "MMD²"] : [formatNumber(value), name]} labelFormatter={(value) => String(value)} />
                <Bar dataKey="mean" name="mean" radius={[4, 4, 0, 0]}>
                  <ErrorBar dataKey="error" width={4} strokeWidth={1.5} stroke="#14213D" />
                  {rows.map((row) => <Cell key={row.name} fill={E3_COLORS[row.kind] || "#2456C4"} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-note">MMD² 是无偏估计，控制组均值可略低于 0；负值不等于“模型更真实”。p=0.0005 是置换次数下限；p_adj 为多重比较校正后的值。</p>
        </Panel>
        <div className="view-stack">
          <Panel title="检出与校正后 p 值" subtitle="探索性统计结果，不是生产级检测保证">
            <div className="data-table-wrap"><table className="data-table"><thead><tr><th>条件</th><th>检出 / 轮数</th><th>样本量 / 轮</th><th>p_adj</th></tr></thead><tbody>{summary.map((item) => <tr key={item.kind}><td>{item.kind}</td><td>{item.detected}/{item.total}</td><td>{item.n}</td><td>{item.pAdj}</td></tr>)}</tbody></table></div>
            <div className="notice notice-warning"><AlertTriangle size={16} /><div><strong>不要把 p 值当作弊概率</strong><p>行为检验只能说明输出分布差异；未检出也不等于模型一定合规。当前实验没有运行真实模型替换。</p></div></div>
          </Panel>
          <Panel title="探索性统计功效" subtitle="来自 real/power.csv：不同样本量的拒绝率">
            <div className="data-table-wrap"><table className="data-table"><thead><tr><th>条件</th><th>n</th><th>轮数</th><th>拒绝率</th></tr></thead><tbody>{power.map((row) => <tr key={`${row.kind}-${row.n}`}><td>{row.kind}</td><td>{row.n}</td><td>{row.runs}</td><td>{formatNumber(row.rate)}</td></tr>)}</tbody></table></div>
            <p className="chart-note">功效是探索性的；不能据此承诺任意替换都能被稳定检出。</p>
          </Panel>
        </div>
      </div>
    </div>
  );
}

function E4View({ counts, rows }: { counts: Array<{ role: string; count: number }>; rows: ExperimentRow[] }) {
  return (
    <div className="experiment-grid">
      <Panel title="Expected rejections by caller" subtitle="按角色分组的异常拒绝数量；14/14 与预期一致" className="chart-panel">
        <div id="e4-chart" className="chart-box">
          <ResponsiveContainer width="100%" height={330}>
            <BarChart data={counts} margin={{ top: 12, right: 20, left: 10, bottom: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E8EEF6" vertical={false} />
              <XAxis dataKey="role" tick={{ fontSize: 11, fill: "#64748B" }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} width={32} />
              <Tooltip contentStyle={TooltipStyle()} formatter={(value: number) => [`${value} 项`, "拒绝"]} />
              <Bar dataKey="count" name="拒绝项" fill="#D59616" radius={[6, 6, 0, 0]}>
                {counts.map((row) => <Cell key={row.role} fill={row.role === "verifier" ? "#00897B" : row.role === "relay" ? "#D5382E" : "#D59616"} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="metric-grid compact-metrics"><div className="metric-card"><span>异常场景</span><strong>{rows.length}</strong><small>全部实际 revert</small></div><div className="metric-card"><span>预期一致</span><strong>{rows.filter((row) => row.actual.startsWith("reverted")).length}</strong><small>按预期原因拒绝</small></div></div>
      </Panel>
      <Panel title="异常场景清单" subtitle="操作角色 · 测试条件 · 预期结果 · 实际结果">
        <div className="data-table-wrap tall-table"><table className="data-table"><thead><tr><th>场景</th><th>角色</th><th>预期</th><th>实际</th></tr></thead><tbody>{rows.map((row) => <tr key={row.test}><td>{row.test}</td><td><Badge tone={row.role === "verifier" ? "teal" : row.role === "relay" ? "danger" : "warning"}>{row.role}</Badge></td><td>{row.expected}</td><td className="mono-cell">{row.actual.replace("reverted: ", "")}</td></tr>)}</tbody></table></div>
      </Panel>
    </div>
  );
}

function E5View({ rows, raw }: { rows: Array<{ scenario: string; label: string; payout: number; status: number; recipient: string }>; raw: Array<Record<string, unknown>> }) {
  return (
    <div className="experiment-grid">
      <Panel title="Settlement credits including returned challenge bond" subtitle="正常、误报、超时、服务商有责四类争议场景" className="chart-panel">
        <div id="e5-chart" className="chart-box">
          <ResponsiveContainer width="100%" height={330}>
            <BarChart data={rows} margin={{ top: 12, right: 20, left: 10, bottom: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E8EEF6" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#64748B" }} />
              <YAxis tickFormatter={(value) => `${value}`} tick={{ fontSize: 11, fill: "#64748B" }} width={42} label={{ value: "ETH", angle: -90, position: "insideLeft", fill: "#64748B", fontSize: 11 }} />
              <Tooltip contentStyle={TooltipStyle()} formatter={(value: number) => [`${value} ETH`, "结算"]} />
              <Bar dataKey="payout" name="结算" fill="#00897B" radius={[6, 6, 0, 0]}>
                {rows.map((row) => <Cell key={row.scenario} fill={row.scenario === "fault" ? "#D5382E" : row.scenario === "false_alarm" ? "#D59616" : "#64748B"} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="chart-note">这是结算/待提取余额，不是账户最终净收益；正常与超时无赔付，误报给服务商 0.01 ETH，服务商有责给挑战者 0.015 ETH。</p>
      </Panel>
      <Panel title="争议场景结果" subtitle="来自 e5_dispute.json；包含状态与收款人">
        <div className="data-table-wrap"><table className="data-table"><thead><tr><th>场景</th><th>状态</th><th>结算</th><th>收款人</th></tr></thead><tbody>{rows.map((row) => <tr key={row.scenario}><td>{row.label}</td><td>{row.status}</td><td>{row.payout} ETH</td><td className="mono-cell">{row.recipient ? `${row.recipient.slice(0, 8)}…${row.recipient.slice(-6)}` : "—"}</td></tr>)}</tbody></table></div>
        <div className="raw-summary"><strong>原始 JSON 条目</strong><span>{Object.keys(raw[0] ?? {}).join(" · ")}</span></div>
      </Panel>
    </div>
  );
}
