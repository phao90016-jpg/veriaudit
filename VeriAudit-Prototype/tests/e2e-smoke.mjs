import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.VERIAUDIT_WEB || "http://127.0.0.1:8787";
const executablePath = process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const browser = await chromium.launch({ executablePath, headless: true });

async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => localStorage.setItem("veriaudit.currentTask", "demo-001"));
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
  ["/experiments", "实验看板不是装饰，是五组真实结果的阅读器"],
  ["/redteam", "服务商掉包对抗：最新远程红队结果"],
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

async function runScenario(index, name, waitMs) {
  const { context, page, errors } = await newPage();
  await page.goto(base, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /演示模式/ }).first().click();
  await page.waitForTimeout(250);
  await page.locator(".scenario-card").nth(index).click();
  await page.waitForTimeout(900);
  assert.equal(await page.getByRole("button", { name: /下一步/ }).count(), 1, `${name} starts at step 1`);
  await page.getByRole("button", { name: /自动演示/ }).click();
  await page.getByRole("button", { name: /打开审计报告/ }).waitFor({ timeout: waitMs });
  assert.match(await page.locator(".demo-progress-label").innerText(), /演示完成/, `${name} completes`);
  assert.equal(await page.locator(".demo-complete").count(), 1, `${name} completion card`);
  assert.deepEqual(errors, [], `${name} should not produce console errors`);
  const task = await page.locator(".demo-status-row strong").innerText();
  console.log(JSON.stringify({ result: `${name}_OK`, task: task.trim() }));
  await context.close();
}

await runScenario(0, "SCENARIO_A", 60000);
await runScenario(1, "SCENARIO_B", 60000);
await runScenario(2, "SCENARIO_C", 90000);
await browser.close();
console.log(JSON.stringify({ result: "E2E_SMOKE_OK" }));
