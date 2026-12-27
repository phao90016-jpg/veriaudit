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
  2: "已核验",
  3: "争议中",
  4: "已裁决",
  5: "已过期",
  6: "待核验",
};

export const EVENT_LABELS: Record<string, string> = {
  VerifierUpdated: "验证者授权变更",
  ModelRegistered: "模型版本登记",
  ModelRevoked: "模型版本撤销",
  RequestSubmitted: "推理请求提交",
  EvidenceSubmitted: "证据提交",
  RequestVerified: "联合核验通过",
  RequestExpired: "请求过期",
  DisputeOpened: "争议发起",
  DisputeResolved: "争议裁决",
  BatchSubmitted: "批量锚定",
  Withdrawn: "资金提取",
};

export const EVENT_TONES: Record<string, "success" | "info" | "warning" | "danger" | "neutral"> = {
  ModelRegistered: "info",
  RequestSubmitted: "info",
  EvidenceSubmitted: "success",
  RequestVerified: "success",
  RequestExpired: "warning",
  DisputeOpened: "warning",
  DisputeResolved: "danger",
  ModelRevoked: "warning",
  Withdrawn: "neutral",
  BatchSubmitted: "neutral",
};

export const KIND_LABELS: Record<number, string> = {
  1: "ZK 声明",
  2: "TEE 声明",
  3: "行为检验",
};

export function actionHint(status: number, role: string, hasModel: boolean, evidenceCount: number): { title: string; detail: string; route: string; role: string } {
  if (!hasModel) return { title: "登记模型版本", detail: "模型版本尚未在链上登记，先登记权重清单根并缴纳质押。", route: "/models", role: "服务商" };
  if (status === 0) return { title: "提交推理请求", detail: "填写提示词、输出与推理配置，生成请求承诺。", route: "/tasks/new", role: "服务商" };
  if (status === 1) return { title: "签名并提交证据", detail: "验证者使用 EIP-712 签名，将报告绑定到本次请求。", route: "/evidence", role: "验证者" };
  if (status === 6) return { title: "执行联合核验", detail: "逐项检查模型版本、根哈希、签名、Scope、时间和 Nonce。", route: "/verification", role: "验证者 / 任意审计方" };
  if (status === 2 && evidenceCount > 0) return { title: "查看核验证据", detail: "核验通过，可导出审计报告；若发现异常，可发起争议。", route: "/report", role: "任意审计方" };
  if (status === 3) return { title: "推进挑战期并裁决", detail: "本地演示可推进测试链时间；由独立仲裁者在到期后裁决。", route: "/dispute", role: "仲裁者" };
  if (status === 4) return { title: "查看资金结算与审计归档", detail: "查看裁决、提取余额，并生成最终审计报告。", route: "/report", role: "服务商 / 挑战者" };
  if (status === 5) return { title: "处理过期请求", detail: "请求已经过期，可查看审计轨迹或发起争议。", route: "/dispute", role: "挑战者" };
  return { title: "继续审计", detail: `当前角色为 ${role}。`, route: "/verification", role: "任意" };
}
