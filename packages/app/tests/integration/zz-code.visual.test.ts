import { it, setDefaultTimeout } from 'bun:test';
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { MACHINE_A, pairLinkOf } from './fixtures/onboarding-e2e-daemon.ts';
import { pageSettled } from '../support/browser/index.ts';
import { settled, visualScene } from '../support/browser/index.ts';
setDefaultTimeout(1_500_000);
const here = new URL('./fixtures/', import.meta.url).pathname;
const packs = (k: string) => readdirSync(join(here, `../../../src/theme/packs/${k}`), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
const out = process.env.ZZ_OUT ?? '/tmp/zz'; mkdirSync(out, { recursive: true });
const log = (s: string) => appendFileSync(join(out, 'log.txt'), `${s}\n`);
const scene = visualScene({ entry: join(here, 'onboarding-e2e-scene.tsx') });
function png(b: Buffer) { let p = 8, w = 0, h = 0, ct = 0; const z: Buffer[] = []; while (p < b.length) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n); if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9] ?? 0; } if (t === 'IDAT') z.push(d); p += 12 + n; }
  const c = ct === 6 ? 4 : 3, r = inflateSync(Buffer.concat(z)), s = w * c, o = new Uint8Array(s * h);
  for (let y = 0; y < h; y++) { const f = r[y * (s + 1)], a = y * (s + 1) + 1, q = y * s; for (let x = 0; x < s; x++) { const L = x >= c ? o[q + x - c]! : 0, U = y ? o[q - s + x]! : 0, K = x >= c && y ? o[q - s + x - c]! : 0; let v = r[a + x]!; if (f === 1) v += L; else if (f === 2) v += U; else if (f === 3) v += (L + U) >> 1; else if (f === 4) { const e = L + U - K, i = Math.abs(e - L), j = Math.abs(e - U), k = Math.abs(e - K); v += i <= j && i <= k ? L : j <= k ? U : K; } o[q + x] = v; } } return { w, h, c, o }; }
const lin = Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
const LUM = (r: number, g: number, b: number) => 0.2126 * lin[r]! + 0.7152 * lin[g]! + 0.0722 * lin[b]!;
const cr = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
type T = { t: string; k: string; c: number[]; r: number[]; big: boolean };
const collect = () => { const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true })!; const rgba = (s: string) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = s; cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data]; };
  const res: { t: string; k: string; c: number[]; r: number[]; big: boolean }[] = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n: Node | null;
  while ((n = w.nextNode())) { const t = (n.textContent ?? '').trim(); const e = n.parentElement; if (t === '' || e === null || /^(STYLE|SCRIPT)$/.test(e.tagName)) continue; const s = getComputedStyle(e); if (s.visibility !== 'visible' || s.display === 'none') continue; let op = 1; for (let p: Element | null = e; p; p = p.parentElement) op *= Number(getComputedStyle(p).opacity); if (e.closest('.fy-sp-progress__label, .sr-only') !== null || op < 0.9 || e.closest(':disabled,[aria-disabled="true"],[data-disabled]')) continue;
    const g = document.createRange(); g.selectNodeContents(n); for (const b of g.getClientRects()) { const x = Math.max(0, b.x), y = Math.max(0, b.y), X = Math.min(innerWidth, b.right), Y = Math.min(innerHeight, b.bottom); if (X - x < 3 || Y - y < 3) continue; const hit = document.elementFromPoint((x + X) / 2, (y + Y) / 2); if (hit === null || !(e.contains(hit) || hit.contains(e))) continue; const fs = parseFloat(s.fontSize); let k = ''; for (let p: Element | null = e; p && k === ''; p = p.parentElement) k = (p as HTMLElement).classList?.[0] ?? ''; res.push({ t: t.slice(0, 28), k, c: rgba(s.color), r: [x, y, X, Y], big: fs >= 24 || (fs >= 18.66 && Number(s.fontWeight) >= 700) }); } } return res; };
async function measure(page: any, tag: string, dpr: number, shot?: string) {
  const list: T[] = await page.evaluate(collect); if (shot) await page.screenshot({ path: join(out, shot) });
  const h = await page.addStyleTag({ content: '*,*::before,*::after,*::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important}svg{visibility:hidden!important}' });
  const { w, c, o, h: H } = png(await page.screenshot()); await h.evaluate((e: Element) => e.remove());
  const bad: string[] = []; let mM = 99, mW = 99, m9 = '', wW = ''; const by = new Map<string, number[]>();
  for (const x of list) { const [x0, y0, x1, y1] = x.r.map(v => Math.round(v * dpr)) as [number, number, number, number]; const a = x.c[3]! / 255; let worst = 99, low = 99; const at = (X: number, Y: number) => { const i = (Y * w + X) * c; const R = o[i]!, G = o[i + 1]!, B = o[i + 2]!; const f = LUM(Math.round(x.c[0]! * a + R * (1 - a)), Math.round(x.c[1]! * a + G * (1 - a)), Math.round(x.c[2]! * a + B * (1 - a))); return [f, LUM(R, G, B)] as const; };
    for (let Y = y0; Y < Math.min(y1, H); Y++) for (let X = x0; X < Math.min(x1, w); X++) { const [f, b] = at(X, Y); const v = cr(f, b); if (v < worst) worst = v; if ((Y - y0) % 2 === 0 && (X - x0) % 2 === 0 && X > x0 && Y > y0 && X < x1 - 1 && Y < y1 - 1 && X + 1 < w && Y + 1 < H) { let s = 0; for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) s += at(X + i, Y + j)[1]; const q = cr(f, s / 9); if (q < low) low = q; } }
    const bar = x.big ? 3 : 4.5; const id = `${x.k}|${x.t}`; if (low < mM) { mM = low; m9 = id; } if (worst < mW) { mW = worst; wW = id; } if (low < bar || worst < 3) bad.push(`${id} m${low.toFixed(2)} w${worst.toFixed(2)}`); const p = by.get(x.k); by.set(x.k, [Math.min(p?.[0] ?? 99, low), Math.min(p?.[1] ?? 99, worst)]); }
  log(`ZC ${tag} n${list.length} mean ${mM.toFixed(2)} (${m9}) worst ${mW.toFixed(2)} (${wW}) bad${bad.length} ${JSON.stringify(bad.slice(0, 14))}`); return { list, by };
}


for (const [pal, mode, width] of [['briefing', 'light', 390], ['briefing', 'light', 1280], ['briefing', 'dark', 390], ['watercolour', 'light', 1280], ['watercolour', 'light', 390]] as const) it('C ' + pal + mode + width, () => scene.open({ width, scheme: mode }, async (page, run) => { const dpr = width === 390 ? 2 : 1;
 await run.goto('/pair?style=paint&palette=' + pal + '&mode=' + mode); await page.waitForSelector('.fy-main'); await page.evaluate(() => { history.pushState(null, '', '/'); dispatchEvent(new PopStateEvent('popstate')); }); await page.waitForSelector('[data-pairing-stage="browse"]'); await pageSettled(page); await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}' });
 for (const wait of [0, 2500]) { await page.waitForTimeout(wait); await measure(page, 'C ' + pal + ' ' + mode + ' ' + width + ' after ' + wait, dpr, undefined); }
 log('ZP ' + pal + ' ' + mode + ' ' + width + ' ' + JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('pre')].map(p => { let b: Element | null = p; const bg: string[] = []; for (let i = 0; i < 4 && b; i++, b = b.parentElement) bg.push(getComputedStyle(b).backgroundColor); const r = p.getBoundingClientRect(); return { h: Math.round(r.height), top: Math.round(r.top), sw: p.scrollWidth, cw: p.clientWidth, col: getComputedStyle(p).color, bg, kids: [...p.querySelectorAll('span')].slice(0, 6).map(x => x.textContent + ' ' + getComputedStyle(x).color) }; }))));
 await page.screenshot({ path: join(out, 'code-' + pal + '-' + mode + '-' + width + '.jpg'), type: 'jpeg', quality: 35, scale: 'css' }); }, { context: { reducedMotion: 'reduce' } } as never));
