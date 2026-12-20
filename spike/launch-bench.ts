// SPIKE: cost of N browsers vs one browser with N contexts. Each "unit" opens a page, renders a styled document,
// takes a screenshot (skipped on CDP browsers without screenshot support) and closes. usage: bun spike/launch-bench.ts browsers|contexts [n]
import { type Browser, chromium } from 'playwright-core';

const mode = process.argv[2] ?? 'contexts';
const n = Number(process.argv[3] ?? '5');
const html = `<style>body{font:16px system-ui;background:linear-gradient(#123,#456)} .c{box-shadow:0 4px 20px #0008;border-radius:12px;padding:20px;margin:10px;background:#fff}</style>${'<div class=c>card <b>bold</b> <input> <button>go</button></div>'.repeat(40)}`;
const launch = async (): Promise<Browser> => {
  const cdp = process.env.FY_TEST_CDP_URL;
  if (cdp) return chromium.connectOverCDP(cdp);
  const executablePath = process.env.FY_TEST_CHROME_BIN || Bun.which('google-chrome') || undefined;
  const args = (process.env.FY_TEST_CHROME_ARGS ?? '').split(' ').filter(Boolean);
  return chromium.launch({ executablePath, headless: true, args });
};
const unit = async (browser: Browser): Promise<void> => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.setContent(html);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 300))));
  if (!process.env.FY_TEST_CDP_URL) await page.screenshot();
  await context.close();
};
if (mode === 'browsers') {
  for (let i = 0; i < n; i++) {
    const b = await launch();
    await unit(b);
    await b.close();
  }
} else {
  const b = await launch();
  for (let i = 0; i < n; i++) await unit(b);
  await b.close();
}
console.log(`1 pass (${mode} x${n})`);
