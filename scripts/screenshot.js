// 对正在运行的本机界面做只读检查，可通过 CHROME_PATH 指定浏览器。
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright-core");

async function capture(width) {
  const options = process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: "chrome" };
  const browser = await chromium.launch({ ...options, headless: true });
  const dir = path.resolve(process.env.SHOT_DIR || "screenshots");
  fs.mkdirSync(dir, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width, height: 920 } });
    await page.goto("http://127.0.0.1:8501", { waitUntil: "domcontentloaded" });
    const save = async (name) => {
      if (await page.locator('[data-testid="stException"]').count()) {
        throw Error("界面加载异常");
      }
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) {
        throw Error("页面出现水平溢出");
      }
      await page.screenshot({ path: path.join(dir, name + "-" + width + ".png"), fullPage: true });
      console.log(name, width);
    };
    await page.getByText("请求审计", { exact: true }).first().waitFor();
    const tabs = page.getByRole("tab");
    await page.getByText(/最近请求|暂无请求/).first().waitFor();
    await save("audit");
    for (const [label, name] of [["争议处理", "dispute"], ["记录与导出", "export"]]) {
      if (await tabs.count()) {
        await page.getByRole("tab", { name: label }).click();
        await save(name);
      }
    }
    await page.getByText("模型与新请求", { exact: true }).first().click();
    await page.getByText("登记模型版本", { exact: true }).waitFor();
    await save("registry");
  } finally {
    await browser.close();
  }
}

capture(Number(process.env.SHOT_WIDTH || 1440)).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
