import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Activity,
  BarChart3,
  Blocks,
  Boxes,
  ChevronDown,
  FileCheck2,
  FileText,
  FlaskConical,
  Gavel,
  LayoutDashboard,
  ListChecks,
  Menu,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Swords,
  X,
} from "lucide-react";
import { useApp } from "../context";
import { ROLE_LABELS, ROLE_ORDER, type RoleId } from "../types";
import { shortAddress } from "../utils";
import { Badge, Brand, Button, Hash, IconButton, Modal, ToastViewport, cx } from "./ui";
import { DemoModal } from "./DemoModal";

const NAV = [
  { to: "/", label: "审计工作台", hint: "当前任务与下一步", icon: LayoutDashboard, end: true },
  { to: "/tasks", label: "审计任务", hint: "创建与切换", icon: ListChecks },
  { to: "/models", label: "模型中心", hint: "版本与质押", icon: Boxes },
  { to: "/evidence", label: "证据中心", hint: "三层证据", icon: FileCheck2 },
  { to: "/verification", label: "联合核验", hint: "十项条件", icon: ShieldCheck },
  { to: "/dispute", label: "争议仲裁", hint: "挑战与结算", icon: Gavel },
  { to: "/experiments", label: "实验分析", hint: "E1–E5 数据", icon: BarChart3 },
  { to: "/redteam", label: "红队验收", hint: "v2.1 掉包结果", icon: Swords },
  { to: "/explorer", label: "审计浏览器", hint: "交易与事件", icon: Blocks },
  { to: "/report", label: "审计报告", hint: "导出与归档", icon: FileText },
];

const PAGE_TITLES: Record<string, string> = {
  "/": "审计工作台",
  "/tasks": "审计任务",
  "/tasks/new": "创建推理请求",
  "/models": "模型中心",
  "/evidence": "证据中心",
  "/verification": "联合核验",
  "/explorer": "区块链审计浏览器",
  "/dispute": "争议仲裁中心",
  "/experiments": "实验分析中心",
  "/redteam": "红队验收",
  "/report": "审计报告",
};

export function Shell() {
  const { health, role, setRole, tasks, currentTaskId, selectTask, refresh, refreshing, stateError } = useApp();
  const [mobileNav, setMobileNav] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const pageTitle = PAGE_TITLES[location.pathname] || "审计工作台";
  const currentRole = health?.roles?.[role];
  const connected = Boolean(health?.ok);

  useEffect(() => {
    setMobileNav(false);
  }, [location.pathname]);

  useEffect(() => {
    const open = () => setDemoOpen(true);
    window.addEventListener("veriaudit:demo", open);
    return () => window.removeEventListener("veriaudit:demo", open);
  }, []);

  return (
    <div className="app-shell">
      <aside className={cx("sidebar", mobileNav && "sidebar-open")}>
        <div className="sidebar-top">
          <button type="button" className="brand-button" onClick={() => navigate("/")} aria-label="返回审计工作台">
            <Brand />
          </button>
          <div className="sidebar-context">
            <span className="sidebar-context-label">CURRENT AUDIT</span>
            <strong>{tasks.find((task) => task.id === currentTaskId)?.title || "尚无审计任务"}</strong>
            <small>{tasks.find((task) => task.id === currentTaskId)?.id || "—"}</small>
          </div>
          <nav className="nav" aria-label="主导航">
            {NAV.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => cx("nav-item", isActive && "active")}>
                  <Icon size={18} />
                  <span><strong>{item.label}</strong><small>{item.hint}</small></span>
                </NavLink>
              );
            })}
          </nav>
        </div>
        <div className="sidebar-bottom">
          <div className={cx("network-card", connected ? "network-online" : "network-offline")}>
            <div className="network-head"><span className="network-dot" /><strong>{connected ? "本地链已连接" : "本地链未连接"}</strong></div>
            <div className="network-row"><span>Chain ID</span><code>{health?.chainId ?? "—"}</code></div>
            <div className="network-row"><span>最新区块</span><code>{health ? `#${health.blockNumber}` : "—"}</code></div>
            <div className="network-row"><span>合约</span><code>{health ? shortAddress(health.contract) : "—"}</code></div>
          </div>
          <div className="sidebar-version"><span>VeriAudit v2.1</span><span>React UI</span></div>
        </div>
      </aside>
      {mobileNav && <button type="button" className="mobile-scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}

      <div className="main-shell">
        <header className="topbar">
          <div className="topbar-left">
            <IconButton label="打开导航" className="mobile-menu" onClick={() => setMobileNav(true)}><Menu size={19} /></IconButton>
            <div className="topbar-brand-mobile"><Brand compact /></div>
            <div className="topbar-title">
              <span className="topbar-eyebrow">VERIAUDIT / WORKSPACE</span>
              <strong>{pageTitle}</strong>
            </div>
            <div className="task-picker">
              <span>当前审计任务</span>
              <div className="select-wrap">
                <select value={currentTaskId} onChange={(event) => selectTask(event.target.value)} aria-label="切换当前审计任务">
                  {tasks.map((task) => <option key={task.id} value={task.id}>{task.title} · {task.id}</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
            </div>
          </div>
          <div className="topbar-right">
            <div className={cx("chain-pill", connected ? "online" : "offline")} title={health?.rpc || "本地 RPC 未连接"}>
              <span className="status-dot" />
              <span>{connected ? `chain ${health?.chainId}` : "未连接"}</span>
              {connected && <small>#{health?.blockNumber}</small>}
            </div>
            <div className="role-picker">
              <span className="role-kicker">当前角色</span>
              <div className="select-wrap role-select-wrap">
                <select value={role} onChange={(event) => setRole(event.target.value as RoleId)} aria-label="切换演示角色">
                  {ROLE_ORDER.map((id) => <option key={id} value={id}>{ROLE_LABELS[id]}</option>)}
                </select>
                <ChevronDown size={14} />
              </div>
              <span className="role-address" title={currentRole?.address}>{currentRole ? shortAddress(currentRole.address) : "—"}</span>
            </div>
            <IconButton label="刷新本地链状态" onClick={() => void refresh()} disabled={refreshing}><RefreshCw size={17} className={refreshing ? "spin" : ""} /></IconButton>
            <IconButton label="系统设置" className="settings-btn" onClick={() => setSettingsOpen(true)}><Settings size={17} /></IconButton>
            <Button variant="demo" size="sm" icon={<Sparkles size={15} />} onClick={() => setDemoOpen(true)}>演示</Button>
          </div>
        </header>

        <div className="mobile-task-bar">
          <span>当前任务</span>
          <div className="select-wrap">
            <select value={currentTaskId} onChange={(event) => selectTask(event.target.value)} aria-label="切换当前审计任务">
              {tasks.map((task) => <option key={task.id} value={task.id}>{task.id}</option>)}
            </select>
            <ChevronDown size={14} />
          </div>
        </div>

        <main className="main-content">
          {stateError && (
            <div className="notice notice-warning task-error-banner">
              <AlertGlyph />
              <div><strong>当前任务无法读取</strong><p>{stateError}</p></div>
              <Button variant="ghost" size="sm" onClick={() => navigate("/tasks")}>切换任务</Button>
            </div>
          )}
          <Outlet />
        </main>
      </div>
      <DemoModal open={demoOpen} onClose={() => setDemoOpen(false)} />
      <Modal open={settingsOpen} title="系统设置" subtitle="本地运行环境、合约部署与原型边界" onClose={() => setSettingsOpen(false)} footer={<Button variant="ghost" onClick={() => setSettingsOpen(false)}>关闭</Button>}>
        <div className="view-stack">
          <div className="detail-grid">
            <div><span>本地 RPC</span><code>{health?.rpc || "—"}</code></div>
            <div><span>Chain ID</span><strong>{health?.chainId ?? "—"}</strong></div>
            <div><span>最新区块</span><strong>#{health?.blockNumber ?? "—"}</strong></div>
            <div><span>合约字节码</span><span><Badge tone={health?.codeMatches ? "success" : "danger"}>{health?.codeMatches ? "与部署记录一致" : "不一致"}</Badge></span></div>
            <div><span>合约地址</span><Hash value={health?.contract} head={12} tail={8} /></div>
            <div><span>仲裁者 / owner</span><Hash value={health?.arbiter} head={12} tail={8} /></div>
          </div>
          <div className="notice notice-info"><ShieldCheck size={16} /><div><strong>产品边界</strong><p>v2.1 使用 EIP-191、白名单验证者和 Scope 绑定；行为审计报告独立锚定，只用于争议。仲裁者仍为 owner；不包含真实 zkML 证明器或真实 TEE 硬件。</p></div></div>
          <div className="settings-note">
            <strong>文档与运行资产</strong>
            <p>后端 API：<code>http://127.0.0.1:8787/api</code>；前端静态资源：<code>frontend/dist</code>；链下任务库：<code>backend/data/veriaudit.db</code>；模型清单：<code>results/model.json</code>；实验数据：<code>results/</code>。</p>
            <p>本次启动会部署新合约并清理旧链下任务，避免旧任务与新链状态错位。</p>
          </div>
          <div className="settings-links">
            <Button variant="secondary" size="sm" onClick={() => { setSettingsOpen(false); navigate("/explorer"); }}>打开审计浏览器</Button>
            <Button variant="secondary" size="sm" onClick={() => { setSettingsOpen(false); navigate("/experiments"); }}>打开实验分析</Button>
            <Button variant="secondary" size="sm" onClick={() => { setSettingsOpen(false); navigate("/report"); }}>打开审计报告</Button>
          </div>
        </div>
      </Modal>
      <ToastViewport />
    </div>
  );
}

function AlertGlyph() {
  return <span className="notice-glyph"><Activity size={17} /></span>;
}

export function PageHeader({ eyebrow, title, description, actions, meta }: {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: React.ReactNode;
  meta?: React.ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
        {meta && <div className="page-meta">{meta}</div>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
