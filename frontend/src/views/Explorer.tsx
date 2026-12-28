import { useEffect, useMemo, useState } from "react";
import {
  Blocks,
  Copy,
  FileJson2,
  Filter,
  Search,
  ShieldCheck,
  Terminal,
  Timer,
} from "lucide-react";
import { api } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, Drawer, EmptyState, ErrorNotice, Hash, Panel, cx } from "../components/ui";
import { useApp } from "../context";
import type { ExplorerEvent, Health } from "../types";
import { EVENT_LABELS, EVENT_TONES, formatIso, formatNumber, shortAddress, shortHex } from "../utils";

const EVENT_FILTERS = ["全部", "ModelRegistered", "ProviderSet", "RequestSubmitted", "EvidenceSubmitted", "AuditReportSubmitted", "RequestVerified", "RequestRejected", "DisputeOpened", "DisputeResolved", "DisputeRefunded", "StakeWithdrawn"];

export function Explorer() {
  const { notify } = useApp();
  const [events, setEvents] = useState<ExplorerEvent[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [eventType, setEventType] = useState("全部");
  const [selected, setSelected] = useState<ExplorerEvent | null>(null);

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await api.explorer();
      setEvents(response.events);
      setHealth(response.health);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取链上事件");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return events.filter((event) => {
      if (eventType !== "全部" && event.event !== eventType) return false;
      if (!needle) return true;
      const haystack = [event.event, event.tx, event.actor, String(event.block), event.modelName, JSON.stringify(event.args)].join(" ").toLowerCase();
      return haystack.includes(needle);
    });
  }, [events, eventType, query]);

  const modelCount = events.filter((item) => item.event === "ModelRegistered").length;
  const requestCount = events.filter((item) => item.event === "RequestSubmitted").length;
  const evidenceCount = events.filter((item) => item.event === "EvidenceSubmitted").length;
  const disputeCount = events.filter((item) => item.event === "DisputeOpened").length;

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="AUDIT EXPLORER"
        title="所有记录都来自本地链，不是演示文案"
        description="查看 v2.1 模型登记、请求、执行证据、行为报告、争议与退款事件；交易哈希、区块号与日志参数可以逐项展开。"
        actions={<Button variant="secondary" icon={<Blocks size={15} />} onClick={() => void load()} loading={loading}>刷新链上事件</Button>}
      />

      {error && <ErrorNotice message={error} onRetry={() => void load()} />}

      <div className="explorer-summary">
        <div className="summary-tile"><span className="summary-icon"><Blocks size={18} /></span><span>最新区块</span><strong>#{health?.blockNumber ?? "—"}</strong><small>chain {health?.chainId ?? 31337}</small></div>
        <div className="summary-tile"><span className="summary-icon"><ShieldCheck size={18} /></span><span>模型登记</span><strong>{modelCount}</strong><small>ModelRegistered</small></div>
        <div className="summary-tile"><span className="summary-icon"><Terminal size={18} /></span><span>推理请求</span><strong>{requestCount}</strong><small>RequestSubmitted</small></div>
        <div className="summary-tile"><span className="summary-icon"><FileJson2 size={18} /></span><span>证据 / 争议</span><strong>{evidenceCount} / {disputeCount}</strong><small>Evidence / Dispute</small></div>
      </div>

      <Panel title="事件记录" subtitle={`共 ${events.length} 条事件；显示 ${filtered.length} 条`} className="explorer-panel">
        <div className="explorer-toolbar">
          <div className="search-box"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索请求编号、模型名、交易哈希、区块、账户地址…" /></div>
          <div className="filter-row"><Filter size={14} /><select className="input select-compact" value={eventType} onChange={(event) => setEventType(event.target.value)}>{EVENT_FILTERS.map((item) => <option key={item} value={item}>{item === "全部" ? "全部事件" : EVENT_LABELS[item] || item}</option>)}</select></div>
        </div>
        {filtered.length ? (
          <div className="explorer-table">
            <div className="explorer-table-head"><span>事件</span><span>区块 / 时间</span><span>交易</span><span>调用者</span><span>状态</span></div>
            {filtered.map((event) => (
              <button type="button" key={`${event.tx}-${event.event}-${event.block}`} className="explorer-row" onClick={() => setSelected(event)}>
                <span className="explorer-event"><i className={cx("event-dot", `event-${EVENT_TONES[event.event] || "neutral"}`)} /><strong>{EVENT_LABELS[event.event] || event.event}</strong><small>{event.modelName || (event.event === "ModelRegistered" ? shortHex(String(event.args.key ?? ""), 10, 6) : shortHex(String(event.args.id ?? event.args.challenge ?? ""), 10, 6))}</small></span>
                <span><strong>#{event.block}</strong><small>{formatIso(event.time)}</small></span>
                <span className="mono explorer-tx">{shortHex(event.tx, 12, 8)}</span>
                <span className="mono explorer-actor">{event.actor ? shortAddress(event.actor) : "—"}</span>
                <span><Badge tone={EVENT_TONES[event.event] || "neutral"}>{event.event}</Badge></span>
              </button>
            ))}
          </div>
        ) : <EmptyState icon={<Search size={22} />} title="没有匹配的事件">尝试换一个搜索关键词，或切换到“全部事件”。</EmptyState>}
      </Panel>

      <Drawer
        open={Boolean(selected)}
        title={selected ? EVENT_LABELS[selected.event] || selected.event : "事件详情"}
        subtitle="完整交易信息与原始 JSON"
        onClose={() => setSelected(null)}
        footer={<><Button variant="ghost" onClick={() => { if (selected) void navigator.clipboard.writeText(JSON.stringify(selected, null, 2)).then(() => notify("success", "已复制事件 JSON")); }} icon={<Copy size={14} />}>复制 JSON</Button><Button variant="ghost" onClick={() => setSelected(null)}>关闭</Button></>}
      >
        {selected && (
          <div className="view-stack">
            <div className="detail-grid">
              <div><span>事件</span><strong>{selected.event}</strong></div>
              <div><span>区块</span><strong>#{selected.block}</strong></div>
              <div><span>时间</span><strong>{formatIso(selected.time)}</strong></div>
              <div><span>Gas</span><strong>{formatNumber(selected.gasUsed)}</strong></div>
              <div><span>合约</span><Hash value={selected.address} head={10} tail={8} /></div>
              <div><span>调用者</span><Hash value={selected.actor || "—"} head={10} tail={8} /></div>
            </div>
            <div className="detail-section"><h3>交易哈希</h3><Hash value={selected.tx} full /></div>
            {selected.modelName && <div className="detail-section"><h3>模型</h3><strong>{selected.modelName}</strong></div>}
            <div className="detail-section"><h3>事件参数</h3><pre className="json-view">{JSON.stringify(selected.args, null, 2)}</pre></div>
            <div className="detail-section"><h3>原始 JSON</h3><pre className="json-view">{JSON.stringify(selected, null, 2)}</pre></div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
