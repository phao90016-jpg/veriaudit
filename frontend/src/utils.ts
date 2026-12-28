export function shortHex(value: string, head = 10, tail = 6) {
  if (!value) return "—";
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function shortAddress(value: string) {
  return shortHex(value, 8, 6);
}

export function formatTime(seconds: number | string | undefined) {
  if (!seconds) return "—";
  return new Date(Number(seconds) * 1000).toLocaleString("zh-CN", { hour12: false });
}

export function formatIso(value: string | undefined) {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

export function formatEth(wei: string | number | bigint | undefined | null) {
  if (wei === undefined || wei === null || wei === "") return "—";
  const value = Number(wei) / 1e18;
  if (!Number.isFinite(value)) return "—";
  return `${value.toFixed(4).replace(/\.?0+$/, "")} ETH`;
}

export function formatNumber(value: string | number | undefined) {
  const number = Number(value || 0);
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(number);
}

export const STATE_LABELS: Record<number, string> = {
  0: "未提交",
  1: "待出证",
  2: "声明匹配",
  3: "争议中",
  4: "已裁决",
  5: "已过期",
  6: "已退款",
  7: "已拒绝",
};

export const EVENT_LABELS: Record<string, string> = {
  VerifierUpdated: "验证者授权变更",
  ModelRegistered: "模型版本登记",
  ModelRevoked: "模型版本撤销",
  RequestSubmitted: "推理请求提交",
  EvidenceSubmitted: "证据提交",
  RequestVerified: "声明匹配",
  RequestExpired: "请求过期",
  RequestRejected: "请求拒绝",
  AuditReportSubmitted: "行为审计报告锚定",
  DisputeOpened: "争议发起",
  DisputeResolved: "争议裁决",
  DisputeRefunded: "争议退款",
  ProviderSet: "服务商授权",
  StakeWithdrawn: "质押提取",
  BatchSubmitted: "批量锚定",
};

export const EVENT_TONES: Record<string, "success" | "info" | "warning" | "danger" | "neutral"> = {
  ModelRegistered: "info",
  RequestSubmitted: "info",
  EvidenceSubmitted: "success",
  RequestVerified: "success",
  RequestExpired: "warning",
  RequestRejected: "danger",
  AuditReportSubmitted: "info",
  DisputeOpened: "warning",
  DisputeRefunded: "neutral",
  ProviderSet: "info",
  StakeWithdrawn: "neutral",
  DisputeResolved: "danger",
  ModelRevoked: "warning",
  Withdrawn: "neutral",
  BatchSubmitted: "neutral",
};

export const KIND_LABELS: Record<number, string> = {
  1: "ZK 执行证据",
  2: "TEE 执行证据",
  3: "行为审计",
};

export function actionHint(status: number, role: string, hasModel: boolean, evidenceCount: number): { title: string; detail: string; route: string; role: string } {
  if (!hasModel) return { title: "登记模型版本", detail: "模型版本尚未在链上登记；发布者先登记清单根、清单摘要并缴纳 0.01 ETH 质押。", route: "/models", role: "模型发布者" };
  if (status === 0) return { title: "提交推理请求", detail: "服务商提交输入与输出哈希；v2.1 请求不承诺 configHash。", route: "/tasks/new", role: "授权服务商" };
  if (status === 1 && evidenceCount === 0) return { title: "签名并提交执行证据", detail: "验证者使用 EIP-191 绑定 requestId、modelId、输入输出、kind 与 Scope；行为报告不能替代执行证据。", route: "/evidence", role: "验证者" };
  if (status === 1) return { title: "执行联合核验", detail: "检查模型根、执行证据、Scope、时间窗口、provider 与验证者授权；行为报告只作为争议依据。", route: "/verification", role: "验证者 / 任意审计方" };
  if (status === 2) return { title: "查看声明匹配结果", detail: "执行证据通过；可锚定行为报告、导出报告，或在挑战窗口内发起争议。", route: "/report", role: "任意审计方" };
  if (status === 3) return { title: "推进仲裁期并裁决", detail: "本地测试链可推进时间；owner 在到期前裁决，判有责必须存在 shiftDetected 报告。", route: "/dispute", role: "管理员 / 仲裁者" };
  if (status === 4) return { title: "查看裁决与归档", detail: "v2.1 在裁决时直接转账；不需要拉取支付。", route: "/report", role: "任意审计方" };
  if (status === 5) return { title: "超时请求", detail: "请求已过期；无证据时可由验证者标记 Expired。", route: "/dispute", role: "挑战者 / 验证者" };
  if (status === 6) return { title: "争议退款完成", detail: "仲裁超时，挑战金已退回挑战者。", route: "/report", role: "任意审计方" };
  if (status === 7) return { title: "请求被拒绝", detail: "请求截止后声明不一致，被合约拒绝；保留原始证据。", route: "/report", role: "任意审计方" };
  return { title: "继续审计", detail: `当前角色为 ${role}。`, route: "/verification", role: "任意" };
}
