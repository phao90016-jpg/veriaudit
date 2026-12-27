// 用本机 Chrome 给 Streamlit 界面截图
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

const CHROME = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
].filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) {
  console.error("未找到 Chrome，请设置 CHROME_PATH 环境变量");
  process.exit(1);
}
const URL = process.env.APP_URL || "http://localhost:8501";
const OUT = path.join(__dirname, "..", "screenshots");

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });

  page.on("console", (m) => {
    if (m.type() === "error") console.log("[console]", m.text().slice(0, 200));
  });

  await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector("text=VeriAudit", { timeout: 60000 });
  await page.waitForTimeout(6000);

  const shot = async (name) => {
    const file = path.join(OUT, name);
    await page.screenshot({ path: file, fullPage: true });
    console.log("saved", file);
  };

  await shot("01_模型登记.png");

  const tabs = [
    ["② 请求与证据", "02_请求与证据.png"],
    ["③ 核验", "03_核验.png"],
    ["④ 审计与争议", "04_争议.png"],
    ["⑤ 审计查询", "05_审计查询.png"],
  ];
  for (const [label, file] of tabs) {
    try {
      await page.getByText(label, { exact: false }).first().click({ timeout: 15000 });
      await page.waitForTimeout(2500);
      await shot(file);
    } catch (e) {
      console.log("tab failed", label, e.message.slice(0, 120));
    }
  }

  await browser.close();
})();
