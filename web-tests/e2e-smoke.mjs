import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.VERIAUDIT_WEB || "http://127.0.0.1:8787";
const executablePath = process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath, headless: true });

async function newPage(taskId = "demo-001") {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await context.addInitScript((selectedTask) => localStorage.setItem("veriaudit.currentTask", selectedTask), taskId);
  const page = await context.newPage();
  const errors = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return { context, page, errors };
}

const routes = [
  ["/", "审计什么，下一步做什么"],
  ["/tasks", "一个任务，一条完整审计线路"],
  ["/tasks/new", "创建推理请求"],
  ["/models", "模型身份不是模型名字符串"],
  ["/evidence", "三层证据，分别回答不同问题"],
  ["/verification", "逐项核验，不用一个“通过”掩盖没验证的事"],
  ["/dispute", "争议不是删除记录，而是建立一个可裁决的新状态"],
  ["/experiments", "实验看板：v2.1 的真实数据与边界"],
  ["/redteam", "服务商掉包对抗：v2.1 红队验收"],
  ["/explorer", "所有记录都来自本地链，不是演示文案"],
  ["/report", "报告不是结论截图，而是可追溯的证据链"],
];

const routeCheck = await newPage();
for (const [route, title] of routes) {
  await routeCheck.page.goto(base + route, { waitUntil: "networkidle" });
  await routeCheck.page.waitForTimeout(350);
  assert.equal(await routeCheck.page.locator("h1").first().textContent(), title, `route ${route} title`);
  assert.equal(await routeCheck.page.locator(".topbar").count(), 1, `route ${route} shell`);
}
assert.deepEqual(routeCheck.errors, [], "route check should not produce console errors");
console.log(JSON.stringify({ result: "ROUTES_OK", routes: routes.length }));
await routeCheck.context.close();

const modelsBefore = await (await fetch(base + "/api/models")).json();
const flowVersion = Math.max(0, ...modelsBefore.models.filter((item) => item.name === "qwen3-0.6b").map((item) => item.version)) + 1;
const flowTaskId = `e2e-${Date.now().toString(36).slice(-6)}`;
await fetch(base + "/api/tasks", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ id: flowTaskId, title: "v2.1 浏览器主流程", modelName: "qwen3-0.6b", version: flowVersion, source: "e2e" }),
});
const flow = await newPage(flowTaskId);
const { page, errors } = flow;
async function setRole(role) {
  await page.locator('select[aria-label="切换演示角色"]').selectOption(role);
  await page.waitForTimeout(250);
}

await page.goto(base + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await setRole("publisher");
await page.goto(base + "/models", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.getByRole("button", { name: /登记新版本/ }).click();
await page.getByRole("button", { name: /确认登记/ }).click();
await page.locator(".model-row").first().waitFor({ timeout: 30000 });

await setRole("provider");
await page.goto(base + "/tasks/new", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.getByRole("button", { name: /检查并提交请求/ }).click();
await page.getByRole("button", { name: /确认上链/ }).click();
await page.waitForURL("**/evidence", { timeout: 30000 });

await setRole("verifier");
await page.getByRole("button", { name: /使用验证者私钥签名并出证/ }).click();
await page.getByRole("button", { name: /签名并锚定行为审计报告/ }).waitFor({ timeout: 30000 });

await page.goto(base + "/verification", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.getByRole("button", { name: /执行联合核验/ }).click();
await page.getByText("声明匹配", { exact: true }).first().waitFor({ timeout: 30000 });

await page.goto(base + "/evidence", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.getByRole("button", { name: /签名并锚定行为审计报告/ }).click();
await page.waitForTimeout(1500);
await page.goto(base + "/report", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const bodyText = await page.locator("body").innerText();
assert.match(bodyText, /行为审计报告/);
assert.match(bodyText, /行为审计报告独立锚定|行为审计报告/);
assert.deepEqual(errors, [], "main flow should not produce console errors");

const state = await (await fetch(`${base}/api/tasks/${flowTaskId}/state?modelName=qwen3-0.6b&version=${flowVersion}`)).json();
assert.equal(state.state.status, 2, "main flow should end at declaration matching");
assert.equal(state.state.auditReport.exists, true, "behavior report should be anchored");
assert.equal(state.state.evidence.length, 1, "one execution evidence");
console.log(JSON.stringify({ result: "MAIN_FLOW_OK", task: flowTaskId, version: flowVersion, status: state.state.stateLabel, audit: "anchored" }));
await flow.context.close();

await browser.close();
