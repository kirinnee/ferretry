import { expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
setDefaultTimeout(400_000);
const OUT = process.env['KIRO_PICS'] as string;
it('pictures', async () => {
  await mkdir(OUT, { recursive: true });
  const directory = await mkdtemp(join(tmpdir(), 'ferretry-kiro-pics-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/kiro-scene.tsx'], { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build ${code}\n${stderr.slice(0, 3000)}\n${stdout.slice(0, 1000)}`);
  const made = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(made.css, 'utf8'); const js = await readFile(made.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => (new URL(r.url).pathname === '/app.js' ? new Response(js, { headers: { 'content-type': 'text/javascript' } }) : new Response(page, { headers: { 'content-type': 'text/html' } })) });
  const browser = await sharedChromium(); const bad: string[] = [];
  const themes = [...css.matchAll(/data-theme=["']?([a-z-]*paint[a-z-]*)/g)].map(m => m[1]); console.log('##THEMES ' + [...new Set(themes)].join(' '));
  for (const w of [390, 1280]) for (const [surface, name, press] of [['setup', 'signed-out', ''], ['setup', 'signed-out', 'another'], ['setup', 'waiting', ''], ['setup', 'aws', ''], ['setup', 'signed-in', ''], ['setup', 'already', ''], ['setup', 'after-end', ''], ['setup', 'elsewhere', ''], ['setup', 'failed', ''], ['login', 'signed-out', ''], ['login', 'waiting', '']] as const) {
    const context = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 800 }, deviceScaleFactor: 1, hasTouch: w === 390, isMobile: w === 390 });
    const tab = await context.newPage(); const id = `${w}-${surface}-${name}${press && '-' + press}`;
    tab.on('pageerror', e => bad.push(`${id}: ${e.message}`)); tab.on('console', m => { if (m.type() === 'error') bad.push(`${id}: ${m.text()}`); });
    await tab.goto(`${server.url.origin}/?surface=${surface}&case=${name}&theme=${process.env['KIRO_THEME'] ?? 'watercolour-light'}`);
    await tab.waitForSelector('[data-kiro-sign-in]:not([data-kiro-sign-in="looking"])', { timeout: 15_000 }).catch(() => bad.push(`${id}: no card`)); await tab.waitForTimeout(500);
    if (press) { await tab.click('[data-kiro-another-way]'); await tab.waitForTimeout(200); }
    const far = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (far > 0) bad.push(`${id}: sideways ${far}`);
    const small = await tab.$$eval('[data-kiro-sign-in] button, [data-kiro-sign-in] a', all => all.map(b => ({ t: b.textContent, h: b.getBoundingClientRect().height, r: b.getBoundingClientRect().right })));
    console.log(`##PIC ${id} ${small.map(s => `${s.t}:${Math.round(s.h)}`).join(' | ')}`);
    if (surface === 'login') await tab.$eval('[data-other-tool="kiro"]', n => n.scrollIntoView({ block: 'center' })).catch(() => undefined);
    await tab.screenshot({ path: join(OUT, `${id}.jpg`), type: 'jpeg', quality: 72 }); await context.close();
  }
  console.log('##BAD ' + (bad.join(' // ') || 'none')); server.stop(true); expect(bad).toEqual([]);
});
