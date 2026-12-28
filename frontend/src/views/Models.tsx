import { useEffect, useMemo, useState } from "react";
import {
  ArchiveX,
  CheckCircle2,
  Database,
  FileKey2,
  GitCompareArrows,
  Layers3,
  RefreshCcw,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import { api, ApiError } from "../api";
import { PageHeader } from "../components/Shell";
import { Badge, Button, Drawer, EmptyState, ErrorNotice, Field, Hash, Modal, Panel, cx } from "../components/ui";
import { useApp } from "../context";
import type { ModelInfo, ModelsResponse } from "../types";
import { formatEth, formatIso, shortAddress, shortHex } from "../utils";

export function ModelCenter() {
  const { role, notify, health, refreshHealth } = useApp();
  const [data, setData] = useState<ModelsResponse | null>(null);
  const [files, setFiles] = useState<{ root: string; files: Record<string, string>; directory: string; expectedFiles: string[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<ModelInfo | null>(null);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [version, setVersion] = useState(1);
  const [name, setName] = useState("qwen3-0.6b");
  const [rehashing, setRehashing] = useState(false);
  const [verifierBusy, setVerifierBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"revoke" | "release" | null>(null);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState("");

  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const [models, fileData] = await Promise.all([api.models(), api.modelFiles()]);
      setData(models);
      setFiles(fileData);
      const maxVersion = models.models.filter((item) => item.name === "qwen3-0.6b").reduce((max, item) => Math.max(max, item.version), 0);
      setVersion(Math.max(1, maxVersion + 1));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法读取模型中心");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const versionRows = useMemo(() => data?.models ?? [], [data]);
  const modelVersions = versionRows.filter((item) => item.name === "qwen3-0.6b").sort((a, b) => b.version - a.version);
  const selectedFiles = selected ? Object.entries(files?.files ?? {}) : [];

  const rehash = async () => {
    setRehashing(true);
    setError("");
    try {
      const result = await api.rehashModels();
      notify("success", "模型清单已从真实文件重新计算", `root ${String(result.root).slice(0, 18)}…`);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "模型清单重算失败");
    } finally {
      setRehashing(false);
    }
  };

  const toggleVerifier = async () => {
    if (!health?.verifier) return;
    setVerifierBusy(true);
    setError("");
    try {
      const next = !health.verifierAuthorized;
      await api.setVerifier({ address: health.verifier, allowed: next }, role);
      await refreshHealth();
      notify("success", next ? "验证者授权已恢复" : "验证者授权已撤销", "该操作受管理员角色与合约 onlyOwner 双重检查");
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "验证者授权操作失败");
    } finally {
      setVerifierBusy(false);
    }
  };

  const register = async () => {
    setBusy(true);
    setModalError("");
    try {
      await api.registerModel(name, version, role);
      setRegisterOpen(false);
      notify("success", "模型版本已登记", `${name} v${version}`);
      await load();
    } catch (reason) {
      setModalError(reason instanceof Error ? reason.message : "登记模型失败");
    } finally {
      setBusy(false);
    }
  };

  const act = async () => {
    if (!selected || !confirmAction) return;
    setBusy(true);
    setModalError("");
    try {
      if (confirmAction === "revoke") await api.revokeModel(selected.name, selected.version, role);
      if (confirmAction === "release") await api.releaseStake(selected.name, selected.version, role);
      notify("success", confirmAction === "revoke" ? "模型版本已撤销" : "质押已直接提取", `${selected.name} v${selected.version}`);
      setConfirmAction(null);
      await load();
    } catch (reason) {
      setModalError(reason instanceof ApiError ? reason.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) return <div className="content-loading"><span className="spinner" />正在读取模型版本与真实清单…</div>;

  return (
    <div className="view-stack">
      <PageHeader
        eyebrow="MODEL REGISTRY"
        title="模型身份不是模型名字符串"
        description="v2.1 模型中心固定名称、版本、清单根、清单摘要、发布者质押与 provider 授权；请求只认链上 modelId。"
        actions={
          <>
            <Button variant="secondary" icon={<RefreshCcw size={15} />} onClick={() => void load()} loading={loading}>刷新</Button>
            <Button variant="primary" icon={<Layers3 size={15} />} onClick={() => setRegisterOpen(true)}>登记新版本</Button>
          </>
        }
      />

      {error && <ErrorNotice message={error} onRetry={() => void load()} />}

      <div className="model-summary-grid">
        <div className="summary-tile"><span className="summary-icon"><Database size={18} /></span><span>已登记版本</span><strong>{versionRows.length}</strong><small>每个版本独立质押与根哈希</small></div>
        <div className="summary-tile"><span className="summary-icon"><ShieldCheck size={18} /></span><span>最低质押</span><strong>{formatEth(data?.minStake)}</strong><small>请求提交前要求质押充足</small></div>
        <div className="summary-tile"><span className="summary-icon"><FileKey2 size={18} /></span><span>真实清单文件</span><strong>{Object.keys(files?.files ?? {}).length}</strong><small>权重 + 配置 + tokenizer</small></div>
        <div className="summary-tile"><span className="summary-icon"><CheckCircle2 size={18} /></span><span>当前网络</span><strong>chain {health?.chainId ?? 31337}</strong><small>{health?.codeMatches ? "合约已校验" : "等待部署"}</small></div>
      </div>

      <div className="two-column models-columns">
        <div className="view-stack">
          <Panel title="模型版本" subtitle="从真实模型目录生成的清单根；版本号相同不能覆盖。" action={<Badge tone="teal">{modelVersions.length} 个版本</Badge>}>
            {modelVersions.length ? (
              <div className="model-list">
                {modelVersions.map((model) => (
                  <button type="button" key={model.key} className="model-row" onClick={() => setSelected(model)}>
                    <span className="model-row-mark"><ShieldCheck size={19} /></span>
                    <span className="model-row-main">
                      <span className="model-row-title"><strong>{model.name}</strong><Badge tone={model.active ? "success" : "neutral"}>{model.active ? "激活" : "已撤销"}</Badge></span>
                      <small>v{model.version} · root {shortHex(model.root, 10, 6)} · {shortAddress(model.publisher)}</small>
                    </span>
                    <span className="model-row-meta"><strong>{formatEth(model.stake)}</strong><small>质押</small></span>
                    <span className="model-row-arrow">查看</span>
                  </button>
                ))}
              </div>
            ) : <EmptyState icon={<Layers3 size={22} />} title="还没有模型版本">点击“登记新版本”把真实模型清单写入链上。</EmptyState>}
          </Panel>

          <Panel title="模型版本时间线" subtitle="版本追加历史来自 ModelRegistered 事件与当前模型状态。">
            <div className="version-timeline">
              {modelVersions.map((model, index) => (
                <div className="version-step" key={model.key}>
                  <span className="version-dot"><span>{index === 0 ? "latest" : `v${model.version}`}</span></span>
                  <div><strong>v{model.version} {model.active ? "激活" : "已撤销"}</strong><p>{model.name} · 发布者 {shortAddress(model.publisher)} · 区块 #{model.blockNumber}</p><small>登记交易 {shortHex(model.transactionHash, 12, 8)}</small></div>
                </div>
              ))}
              {!modelVersions.length && <p className="muted">登记后将在这里形成版本时间线。</p>}
            </div>
          </Panel>
        </div>

        <div className="view-stack">
          <Panel title="真实模型清单" subtitle="当前 results/model.json 的文件级 SHA-256 与清单根" action={<><Badge tone="teal">真实文件</Badge><Button variant="ghost" size="sm" icon={<RefreshCcw size={14} />} loading={rehashing} onClick={() => void rehash()}>重算清单</Button></>}>
            <div className="manifest-head">
              <div><span>当前清单根</span><Hash value={data?.manifest.root} head={14} tail={10} /></div>
              <div><span>模型目录</span><code>{files?.directory || "—"}</code></div>
            </div>
            <div className="file-list">
              {(files?.expectedFiles || Object.keys(files?.files ?? {})).map((filename) => (
                <div className="file-row" key={filename}>
                  <FileKey2 size={15} />
                  <span>{filename}</span>
                  <code title={files?.files[filename]}>{shortHex(files?.files[filename] || "未记录", 10, 6)}</code>
                </div>
              ))}
            </div>
            <p className="form-footnote">清单根覆盖文件级 SHA-256；它证明模型文件一致，不证明某次推理真实加载了这些权重。</p>
          </Panel>

          <Panel title="版本对比" subtitle="比较不同模型版本的根、状态与质押">
            <div className="compare-grid">
              {modelVersions.slice(0, 2).map((model) => (
                <button type="button" key={model.key} className={cx("compare-card", selected?.key === model.key && "active")} onClick={() => setSelected(model)}>
                  <span className="compare-version">v{model.version}</span>
                  <Hash value={model.root} head={8} tail={6} />
                  <small>{model.active ? "激活" : "撤销"} · {formatEth(model.stake)}</small>
                </button>
              ))}
              {modelVersions.length < 2 && <p className="muted">登记第二个版本后，这里可以并排比较。</p>}
            </div>
          </Panel>

          <Panel title="验证者授权" subtitle="只有白名单验证者可以签名出证；由管理员角色切换" >
            <div className="verifier-card">
              <div className="verifier-head">
                <span className="verifier-icon"><ShieldCheck size={18} /></span>
                <div><strong>授权验证者账户</strong><Hash value={health?.verifier} head={12} tail={8} /></div>
                <Badge tone={health?.verifierAuthorized ? "success" : "warning"}>{health?.verifierAuthorized ? "已授权" : "已撤销"}</Badge>
              </div>
              <p className="form-footnote">撤销后，新的证据提交会被合约以 unauthorized verifier 拒绝；历史证据不回溯改变。当前角色：{role === "admin" ? "平台管理员 / 仲裁者" : "非管理员"}。</p>
              <div className="verifier-actions">
                <Button variant={health?.verifierAuthorized ? "danger" : "primary"} size="sm" loading={verifierBusy} disabled={role !== "admin"} onClick={() => void toggleVerifier()}>{health?.verifierAuthorized ? "撤销验证者授权" : "恢复验证者授权"}</Button>
                <Button variant="ghost" size="sm" onClick={() => void refreshHealth()}>刷新当前状态</Button>
              </div>
            </div>
          </Panel>
        </div>
      </div>

      <Drawer
        open={Boolean(selected)}
        title={selected ? `${selected.name} · v${selected.version}` : "模型版本"}
        subtitle="版本详情、真实清单与链上登记"
        onClose={() => setSelected(null)}
        footer={selected ? (
          <div className="drawer-actions">
            <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>关闭</Button>
            <Button variant="secondary" size="sm" icon={<FileKey2 size={14} />} onClick={() => { if (selected) { void navigator.clipboard.writeText(selected.root).then(() => notify("success", "模型根哈希已复制")); } }}>复制根哈希</Button>
            <Button variant="danger" size="sm" icon={<ArchiveX size={14} />} disabled={role !== "publisher" || !selected.active} onClick={() => { setModalError(""); setConfirmAction("revoke"); }}>撤销版本</Button>
            <Button variant="secondary" size="sm" icon={<Unlock size={14} />} disabled={role !== "publisher" || selected.active} onClick={() => { setModalError(""); setConfirmAction("release"); }}>提取质押</Button>
          </div>
        ) : undefined}
      >
        {selected && (
          <div className="view-stack">
            <div className="drawer-status-row"><Badge tone={selected.active ? "success" : "neutral"}>{selected.active ? "激活" : "已撤销"}</Badge><span className="muted">发布者 {shortAddress(selected.publisher)}</span></div>
            <div className="detail-grid">
              <div><span>模型标识</span><code>{selected.name}</code></div>
              <div><span>版本</span><code>v{selected.version}</code></div>
              <div><span>发布者</span><Hash value={selected.publisher} head={10} tail={8} /></div>
              <div><span>质押</span><strong>{formatEth(selected.stake)}</strong></div>
              <div><span>争议数</span><strong>{selected.disputes}</strong></div>
              <div><span>注册区块</span><strong>#{selected.blockNumber}</strong></div>
            </div>
            <div className="detail-section"><h3>模型根</h3><Hash value={selected.root} full /></div>
            <div className="detail-section"><h3>登记交易</h3><div className="tx-line"><Hash value={selected.transactionHash} full /><Badge tone="neutral">ModelRegistered</Badge></div></div>
            <div className="detail-section">
              <h3>清单文件</h3>
              <div className="file-list">
                {selectedFiles.map(([filename, digest]) => (
                  <div className="file-row" key={filename}><FileKey2 size={15} /><span>{filename}</span><code title={digest}>{shortHex(digest, 12, 8)}</code></div>
                ))}
              </div>
            </div>
            <div className="notice notice-warning"><ShieldCheck size={16} /><div><strong>v2.1 模型标识不可覆盖</strong><p>注册模型时会写入 root 与 manifestHash，并自动授权服务商账户；如需更新模型，必须登记新的模型版本。</p></div></div>
            {modalError && <ErrorNotice message={modalError} />}
          </div>
        )}
      </Drawer>

      <Modal
        open={registerOpen}
        title="登记模型版本"
        subtitle="登记会写入 v2.1 modelId、root、manifestHash，并缴纳 0.01 ETH 质押；随后自动授权服务商账户。"
        onClose={() => !busy && setRegisterOpen(false)}
        footer={<><Button variant="ghost" onClick={() => setRegisterOpen(false)} disabled={busy}>取消</Button><Button variant="primary" loading={busy} onClick={() => void register()}>确认登记</Button></>}
      >
        <div className="form-stack">
          <Field label="模型标识" hint="v2.1 modelId = keccak(name, version)；模型名称本身不是身份。"><input className="input" value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <Field label="模型版本" hint="同一版本已存在时不会被覆盖。"><input className="input" type="number" min={1} value={version} onChange={(event) => setVersion(Math.max(1, Number(event.target.value)))} /></Field>
          <div className="form-hint-box"><ShieldCheck size={16} /><span>当前清单根 {shortHex(data?.manifest.root || "", 16, 10)}；登记后版本根将固定。</span></div>
          {role !== "publisher" && <div className="notice notice-warning"><ShieldCheck size={16} /><div>当前角色不是模型发布者。后端和合约都会拒绝此操作。</div></div>}
          {modalError && <ErrorNotice message={modalError} />}
        </div>
      </Modal>

      <Modal
        open={Boolean(confirmAction)}
        title={confirmAction === "revoke" ? "确认撤销模型版本" : "确认提取质押"}
        onClose={() => !busy && setConfirmAction(null)}
        footer={<><Button variant="ghost" onClick={() => setConfirmAction(null)} disabled={busy}>取消</Button><Button variant={confirmAction === "revoke" ? "danger" : "primary"} loading={busy} onClick={() => void act()}>确认</Button></>}
      >
        <div className="confirm-summary">
          <div><span>模型版本</span><strong>{selected?.name} v{selected?.version}</strong></div>
          <div><span>影响</span><strong>{confirmAction === "revoke" ? "停止新请求并保留历史根；活跃争议期间质押仍然锁定" : "剩余质押直接转账到发布者账户"}</strong></div>
        </div>
        {confirmAction === "release" && <div className="form-hint-box"><Unlock size={16} /><span>v2.1：版本必须已撤销且没有活跃争议，才能提取剩余质押；提取时直接转账。</span></div>}
        {modalError && <ErrorNotice message={modalError} />}
      </Modal>
    </div>
  );
}
