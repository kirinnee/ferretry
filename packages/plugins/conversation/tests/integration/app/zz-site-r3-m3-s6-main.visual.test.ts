/** THROWAWAY (website pictures): segment 6 MAIN, round 3: the real chat and, UNDER it, the real sealed game panel in one narrow window, 460 css px wide
 * (the laptop picture: the page shows it at 500 to 560 px, so its text reads at 14 css px or more) and 390 (the phone picture), dpr 2, light + dark. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
const CSS = `html,body{margin:0}.scene-s6{--w:460px;--chat:auto;box-sizing:border-box;display:flex;flex-direction:column;gap:0;padding:0;width:100%;max-width:var(--w);margin:0 auto;background:var(--bg);color:var(--fg)}.scene-s6 .scene-chat{box-sizing:border-box;display:flex;flex-direction:column;height:var(--chat);min-height:0}.scene-s6 .scene-chat .fy-transcript-shell{flex:1 1 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box;min-height:0}.scene-s6 .scene-panel{box-sizing:border-box;width:100%;max-width:none;padding:12px}`;
let browser: Browser; let directory = ''; let server: ReturnType<typeof Bun.serve> | undefined;
const run = async (args: readonly string[]): Promise<string> => {
  const child = Bun.spawn([process.execPath, ...args], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`${args.join(' ')} failed (${code}):\n${stderr}\n${stdout}`);
  return stdout;
};
beforeAll(async () => {
  browser = await sharedChromium();
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'ferretry-s6-main-'));
  const built = await run([sceneBuilder, '--out', join(directory, 'scene'), '--entry', 'fixtures/zz-site-r3-m3-s6-scene.tsx']);
  const manifest = JSON.parse(built.trim().split('\n').at(-1) as string) as { css: string; js: string };
  await run([join(packageRoot, '../../../../../../packages/app/scripts/zz-site-r3-m3-s6-build.ts'), join(directory, 'parts')]);
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const frame = await readFile(join(directory, 'parts', 'plugin-frame.html'), 'utf8');
  const half = await readFile(join(directory, 'parts', 'game-half.js'), 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
    if (path === '/game-half.js') return new Response(half, { headers: { 'content-type': 'text/javascript' } });
    if (path === '/plugin-frame.html') return new Response(frame, { headers: { 'content-security-policy': "frame-ancestors 'self'; sandbox allow-scripts", 'content-type': 'text/html; charset=utf-8' } });
    return new Response(page, { headers: { 'content-type': 'text/html' } });
  } });
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory !== '') await rm(directory, { force: true, recursive: true }); });

/** [window width, file name] */
const SHOTS = [
  [460, 's6-main-r3-1280'],
  [390, 's6-main-r3-390'],
] as const;

describe('segment 6 main, round 3: the chat and a game panel under it', () => {
  for (const [width, name] of SHOTS)
    for (const scheme of ['light', 'dark'] as const)
      it(`${name} ${scheme}`, async () => {
        const touch = width < 600;
        const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme, deviceScaleFactor: 2, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
        const tab = await context.newPage();
        const errors: string[] = []; tab.on('pageerror', e => errors.push(String(e))); tab.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        try {
          await tab.goto(`${origin}/?theme=studio-${scheme}&w=${String(width)}`);
          await tab.waitForSelector('[data-transcript-kind]', { timeout: 30_000 });
          await tab.waitForSelector('iframe', { timeout: 30_000 });
          const handle = await tab.$('iframe');
          const frame = await handle?.contentFrame();
          if (frame === null || frame === undefined) throw new Error('no frame');
          await frame.waitForSelector('[data-cell="8"]', { timeout: 20_000 });
          // the moves are the button's own click, so no pointer ever rests on a square (no square shows a hover colour)
          for (const at of [0, 3, 4, 5]) { await frame.evaluate(cell => { (document.querySelector(`[data-cell="${String(cell)}"]`) as HTMLElement | null)?.click(); }, at); await tab.waitForTimeout(200); }
          await tab.mouse.move(2, 2);
          await tab.waitForTimeout(300);
          await tab.waitForFunction(() => (document.querySelector('iframe')?.getBoundingClientRect().height ?? 0) > 200, null, { timeout: 15_000 });
          await tab.evaluate(() => document.fonts.ready);
          await tab.waitForTimeout(1_200);
          const loc = tab.locator('[data-piece]');
          const box = await loc.boundingBox();
          const geometry = await tab.evaluate(() => {
            const rect = (selector: string): string => {
              const el = document.querySelector(selector);
              if (el === null) return 'none';
              const r = el.getBoundingClientRect();
              return `${String(Math.round(r.left))},${String(Math.round(r.top))} ${String(Math.round(r.width))}x${String(Math.round(r.height))}`;
            };
            const sizes = [...new Set([...document.querySelectorAll<HTMLElement>('.scene-chat *')].filter(el => (el.textContent ?? '').trim() !== '' && el.children.length === 0).map(el => `${(el.textContent ?? '').trim().slice(0, 18)}:${getComputedStyle(el).fontSize}`))];
            return `piece ${rect('[data-piece]')} chat ${rect('.scene-chat')} shell ${rect('.fy-transcript-shell')} panel ${rect('.scene-panel')} iframe ${rect('iframe')} sideways ${String(document.documentElement.scrollWidth - document.documentElement.clientWidth)} inter ${document.fonts.check('14px Inter')} textSizes ${sizes.join(' | ')} chatText ${JSON.stringify((document.querySelector('.scene-chat') as HTMLElement).innerText)}`;
          });
          const inside = await frame.evaluate(() => {
            const cell = document.querySelector('[data-cell="0"]') as HTMLElement;
            const r = cell.getBoundingClientRect();
            const pick = (el: Element | null): string => (el === null ? 'none' : `${getComputedStyle(el).fontSize} ${getComputedStyle(el).fontFamily.slice(0, 22)}`);
            const body = document.body.getBoundingClientRect();
            const board = (cell.parentElement as HTMLElement).getBoundingClientRect();
            return `cell ${String(Math.round(r.width))}x${String(Math.round(r.height))} font ${pick(cell)} status ${pick(document.querySelector('[data-status]'))} button ${pick(document.querySelector('button:not([data-cell])'))} board ${String(Math.round(board.width))}x${String(Math.round(board.height))} at ${String(Math.round(board.left))} body ${String(Math.round(body.width))} sideways ${String(document.documentElement.scrollWidth - document.documentElement.clientWidth)}`;
          });
          const png = await loc.screenshot();
          const conv = await context.newPage();
          const b64 = await conv.evaluate(async (data: string) => { const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d')!.drawImage(img, 0, 0); return c.toDataURL('image/webp', 0.92).split(',')[1] as string; }, png.toString('base64'));
          await conv.close();
          await writeFile(join(OUT, `${name}-${scheme}.png`), png);
          const webp = Buffer.from(b64, 'base64');
          await writeFile(join(OUT, `${name}-${scheme}.webp`), webp);
          console.log(`SHOT ${name} css ${String(Math.round(box?.width ?? 0))}x${String(Math.round(box?.height ?? 0))} webp ${String(webp.length)} errors ${JSON.stringify(errors)} status ${await frame.locator('[data-status]').textContent()}`);
          console.log(`GEOMETRY ${name} ${geometry}`);
          console.log(`INSIDE ${name} ${inside}`);
          if (errors.length > 0) throw new Error(errors.join('\n'));
        } finally { await context.close(); }
      }, 120_000);
});
