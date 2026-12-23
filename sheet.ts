// THROWAWAY: one contact sheet (JPEG, long side <= 1600) of the round pictures of one build and width, made on the server.
import { readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
const [dir = '/home/kirin/rig-round', sha = 'sha', width = '390'] = process.argv.slice(2);
const files = readdirSync(dir).filter(f => f.startsWith(`${sha}-`) && f.endsWith(`-${width}.jpg`)).sort();
if (files.length === 0) { console.log('SHEET|no pictures'); process.exit(0); }
const wide = Number(width) > 600;
const cell = wide ? 780 : Number(width);
const perRow = wide ? 2 : 4;
const html = `<html><body style="margin:0;background:#fff;font:12px sans-serif;width:${perRow * (cell + 10)}px"><div style="display:flex;flex-wrap:wrap;gap:10px">${files.map(f => `<div style="width:${cell}px"><div>${f.replace(`${sha}-`, '').replace(`-${width}.jpg`, '')}</div><img style="width:${cell}px;border:1px solid #999" src="data:image/jpeg;base64,${readFileSync(`${dir}/${f}`).toString('base64')}"></div>`).join('')}</div></body></html>`;
writeFileSync(`${dir}/sheet-${sha}-${width}.html`, html);
const browser = await chromium.launch({ executablePath: process.env.RIG_CHROME ?? Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: perRow * (cell + 10), height: 600 } });
await page.setContent(html);
await page.screenshot({ path: `${dir}/sheet-${sha}-${width}.jpg`, type: 'jpeg', quality: 80, fullPage: true });
await browser.close();
console.log(`SHEET|${files.length} pictures -> ${dir}/sheet-${sha}-${width}.jpg`);
