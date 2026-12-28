import { useMemo, useState, type ReactNode } from "react";
import { Check, Clipboard, Copy, X } from "lucide-react";
import { useApp } from "../context";
import { shortHex } from "../utils";

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cx("brand", compact && "brand-compact")}>
      <span className="brand-mark" aria-hidden="true">
        <img src="/veriaudit-mark.svg" alt="" />
      </span>
      <span className="brand-copy">
        <strong>VERIAUDIT</strong>
        {!compact && <small>可信 AI 推理审计</small>}
      </span>
    </div>
  );
}

export type Tone = "success" | "info" | "warning" | "danger" | "neutral" | "teal";

export function Badge({ tone = "neutral", children, dot = false }: { tone?: Tone; children: ReactNode; dot?: boolean }) {
  return (
    <span className={cx("badge", `badge-${tone}`)}>
      {dot && <span className="badge-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export function Panel({ children, className, title, subtitle, action, padded = true }: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  padded?: boolean;
}) {
  return (
    <section className={cx("panel", padded && "panel-padded", className)}>
      {(title || subtitle || action) && (
        <div className="panel-head">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {action && <div className="panel-action">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Button({
  children,
  variant = "secondary",
  size = "md",
  icon,
  loading = false,
  className,
  ...props
}: {
  children: ReactNode;
  variant?: "primary" | "secondary" | "ghost" | "danger" | "teal" | "demo" | "ghost-light";
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
  loading?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={cx("btn", `btn-${variant}`, `btn-${size}`, className)} {...props} disabled={props.disabled || loading}>
      {loading ? <span className="spinner" aria-hidden="true" /> : icon}
      <span>{children}</span>
    </button>
  );
}

export function IconButton({
  label,
  children,
  className,
  ...props
}: { label: string; children: ReactNode; className?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={cx("icon-btn", className)} aria-label={label} title={label} {...props}>{children}</button>;
}

export function CopyButton({ value, label = "复制" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const { notify } = useApp();
  const copy = async (event: React.MouseEvent) => {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      notify("success", "已复制", value.length > 30 ? shortHex(value) : value);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      notify("error", "复制失败", "浏览器未授予剪贴板权限");
    }
  };
  return (
    <button type="button" className="copy-btn" onClick={(event) => void copy(event)} title={label} aria-label={label}>
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

export function Hash({ value, head = 10, tail = 6, full = false }: { value?: string | null; head?: number; tail?: number; full?: boolean }) {
  if (!value) return <span className="mono muted">—</span>;
  return (
    <span className="hash">
      <span className="mono" title={value}>{full ? value : shortHex(value, head, tail)}</span>
      <CopyButton value={value} />
    </span>
  );
}

export function Drawer({ open, title, subtitle, onClose, children, footer, width = "wide" }: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: "wide" | "normal";
}) {
  if (!open) return null;
  return (
    <div className="overlay" role="presentation" onMouseDown={onClose}>
      <aside className={cx("drawer", `drawer-${width}`)} role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton label="关闭" onClick={onClose}><X size={18} /></IconButton>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </aside>
    </div>
  );
}

export function Modal({ open, title, subtitle, onClose, children, footer, size = "md" }: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: "md" | "lg";
}) {
  if (!open) return null;
  return (
    <div className="overlay" role="presentation" onMouseDown={onClose}>
      <div className={cx("modal", `modal-${size}`)} role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton label="关闭" onClick={onClose}><X size={18} /></IconButton>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, hint, children, required }: { label: string; hint?: string; children: ReactNode; required?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">{label}{required && <em>*</em>}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorNotice({ message, raw, onRetry }: { message: string; raw?: string; onRetry?: () => void }) {
  return (
    <div className="notice notice-danger">
      <div>
        <strong>操作没有完成</strong>
        <p>{message}</p>
        {raw && (
          <details>
            <summary>查看原始技术错误</summary>
            <pre>{raw}</pre>
          </details>
        )}
      </div>
      {onRetry && <Button size="sm" variant="ghost" onClick={onRetry}>重试</Button>}
    </div>
  );
}

export function ToastViewport() {
  const { toasts, dismissToast } = useApp();
  if (!toasts.length) return null;
  return (
    <div className="toast-viewport" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={cx("toast", `toast-${toast.tone}`)}>
          <div>
            <strong>{toast.title}</strong>
            {toast.detail && <p>{toast.detail}</p>}
          </div>
          <IconButton label="关闭提示" onClick={() => dismissToast(toast.id)}><X size={14} /></IconButton>
        </div>
      ))}
    </div>
  );
}

export function useCopy() {
  const { notify } = useApp();
  return useMemo(() => async (text: string, label = "内容") => {
    try {
      await navigator.clipboard.writeText(text);
      notify("success", `已复制${label}`);
    } catch {
      notify("error", "复制失败");
    }
  }, [notify]);
}

export function ClipboardLabel({ children }: { children: ReactNode }) {
  return <span className="clipboard-label"><Clipboard size={13} />{children}</span>;
}
