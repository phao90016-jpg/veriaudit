import fs from "node:fs";
import { chromium } from "playwright-core";

const base = process.env.VERIAUDIT_WEB || "http://127.0.0.1:8787";
const executablePath = process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const outRoot = "screenshots";
for (const dir of ["1920", "1440", "1366", "1280", "390", "demo"]) {
  fs.mkdirSync(`${outRoot}/${dir}`, { recursive: true });
}

const browser = await chromium.launch({ executablePath, headless: true });

async function openContext(viewport, task = "demo-001", role = "provider") {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addInitScript(({ task, role }) => {
    if (!localStorage.getItem("veriaudit.currentTask")) localStorage.setItem("veriaudit.currentTask", task);
    if (!localStorage.getItem("veriaudit.role")) localStorage.setItem("veriaudit.role", role);
  }, { task, role });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  return { context, page, errors };
}

async function setTask(page, task, role = "provider") {
  await page.evaluate(({ task, role }) => {
    localStorage.setItem("veriaudit.currentTask", task);
    localStorage.setItem("veriaudit.role", role);
  }, { task, role });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(500);
}

async function shot(page, path, fullPage = false) {
  await page.screenshot({ path, fullPage });
}

async function runDemo(page, index, name) {
  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: /演示模式/ }).first().click();
  await page.waitForTimeout(300);
  await page.locator(".scenario-card").nth(index).click();
  await page.waitForTimeout(1000);
  const task = (await page.locator(".demo-status-row strong").innerText()).trim();
  await page.getByRole("button", { name: /自动演示/ }).click();
  await page.getByRole("button", { name: /打开审计报告/ }).waitFor({ timeout: 90000 });
  if (name === "B") {
    await page.getByRole("button", { name: /提交不一致证据/ }).click();
    await page.waitForTimeout(400);
  }
  if (name === "C") {
    await page.getByRole("button", { name: /提取结算余额/ }).click();
    await page.waitForTimeout(400);
  }
  await shot(page, `${outRoot}/demo/场景${name}.png`);
  await page.locator(".drawer-head .icon-btn").click();
  await page.waitForTimeout(400);
  return task;
}

// 1920: initial state, then scenario A/B/C and the real pages.
const desktop = await openContext({ width: 1920, height: 1080 });
const page = desktop.page;
await page.goto(base, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await shot(page, `${outRoot}/1920/00_初始工作台.png`);
const taskA = await runDemo(page, 0, "A");
await setTask(page, taskA, "provider");
await page.goto(base, { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/01_审计工作台.png`);
await page.goto(base + "/evidence", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/04_证据中心.png`);
await page.goto(base + "/verification", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/05_联合核验.png`);
await page.goto(base + "/report", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/10_审计报告.png`, true);
await page.goto(base + "/explorer", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/09_审计浏览器.png`);
await page.goto(base + "/redteam", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await shot(page, `${outRoot}/1920/16_红队验收.png`);
await page.goto(base + "/experiments", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await shot(page, `${outRoot}/1920/07_实验分析_E1.png`);
await page.getByRole("tab", { name: /E3 行为/ }).click();
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/08_实验分析_E3.png`);

const taskB = await runDemo(page, 1, "B");
const taskC = await runDemo(page, 2, "C");
await setTask(page, taskC, "provider");
await page.goto(base + "/dispute", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/06_争议仲裁.png`);
await page.goto(base + "/models", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await shot(page, `${outRoot}/1920/02_模型中心.png`);
await page.goto(base + "/tasks", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await shot(page, `${outRoot}/1920/14_审计任务.png`);
await setTask(page, "demo-001", "provider");
await page.goto(base + "/tasks/new", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await shot(page, `${outRoot}/1920/03_创建推理请求.png`);
await page.getByRole("button", { name: "系统设置" }).click();
await page.waitForTimeout(300);
await shot(page, `${outRoot}/1920/13_系统设置.png`);
await page.keyboard.press("Escape");
await page.goto(base + "/models", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await shot(page, `${outRoot}/1920/15_模型版本与管理员.png`);
console.log(JSON.stringify({ desktopErrors: desktop.errors, taskA, taskB, taskC }));
await desktop.context.close();

// 390 mobile: completed task, full page and viewport.
const mobile = await openContext({ width: 390, height: 844 }, taskA);
await mobile.page.goto(base, { waitUntil: "networkidle" });
await mobile.page.waitForTimeout(700);
await shot(mobile.page, `${outRoot}/390/01_审计工作台.png`, true);
await mobile.page.goto(base + "/verification", { waitUntil: "networkidle" });
await mobile.page.waitForTimeout(700);
await shot(mobile.page, `${outRoot}/390/05_联合核验.png`, true);
console.log(JSON.stringify({ mobileErrors: mobile.errors, mobileOverflow: await mobile.page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth) }));
await mobile.context.close();

// Laptop resolutions: one key screen each.
for (const width of [1440, 1366, 1280]) {
  const laptop = await openContext({ width, height: width === 1440 ? 900 : 768 }, taskA);
  await laptop.page.goto(base, { waitUntil: "networkidle" });
  await laptop.page.waitForTimeout(700);
  await shot(laptop.page, `${outRoot}/${width}/01_审计工作台.png`);
  console.log(JSON.stringify({ width, errors: laptop.errors.length, overflow: await laptop.page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth) }));
  await laptop.context.close();
}

await browser.close();
console.log("SCREENSHOTS_OK");
