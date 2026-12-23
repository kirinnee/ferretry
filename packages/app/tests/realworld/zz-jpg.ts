/** Small JPEG copies of the wanted pictures of one folder: args <pictures folder>. */
import { chromium } from 'playwright-core'; import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
const dir = process.argv[2]!; mkdirSync(`${dir}-jpg`, { recursive: true });
const browser = await chromium.launch({ executablePath: (Bun.which('google-chrome') ?? Bun.which('chromium'))! });
for (const walk of readdirSync(dir)) for (const f of readdirSync(`${dir}/${walk}`)) { const name = /^\d+-(first|key|key-said|p3-asking|p3-works|p3-failed|after-reload)\.png$/.exec(f)?.[1]; if (name === undefined) continue;
  const wide = walk.endsWith('1280'); const [w, h] = wide ? [1280, 800] : [390, 844]; const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: wide ? 1 : 2 });
  await page.setContent(`<body style="margin:0"><img style="width:${w}px;display:block" src="data:image/png;base64,${readFileSync(`${dir}/${walk}/${f}`).toString('base64')}">`); await page.waitForTimeout(300);
  const out = `${dir}-jpg/${walk}-${name}.jpg`; await page.screenshot({ path: out, type: 'jpeg', quality: 84 }); console.log(out, statSync(out).size); await page.close(); }
await browser.close(); console.log('JPG DONE');
