/** Throwaway: the same invented page taken at three JPEG qualities (pictures for a look). */
import { it, setDefaultTimeout } from 'bun:test';
import { sharedChromium } from '../support/browser/chromium.ts';

setDefaultTimeout(120_000);
const html = `<body style="margin:0;font:15px sans-serif;background:#fff;color:#222">${Array.from({ length: 60 }, (_, i) => `<p style="margin:5px 8px">Line ${i}: an invented page with small text, the quick brown fox jumps over the lazy dog, 0123456789 (a) [b] {c}. <a href="#" style="color:#06c">a link</a> <code style="background:#eee">code()</code></p>`).join('')}</body>`;

it('three qualities of one page', async () => {
  const dir = process.env.FY_PICS_DIR ?? '/tmp/picsbs';
  const browser = await sharedChromium();
  for (const [name, width, height] of [
    ['390', 390, 844],
    ['1280', 1280, 800],
  ] as const) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.setContent(html);
    const cdp = await context.newCDPSession(page);
    for (const quality of [30, 50, 80]) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality, fromSurface: true });
      await Bun.write(`${dir}/text-${name}-q${quality}.jpg`, Buffer.from(shot.data, 'base64'));
      process.stdout.write(`SBS ${name} q${quality} ${Math.round((shot.data.length * 3) / 4 / 1024)} KB\n`);
    }
    await context.close();
  }
});
