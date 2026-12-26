/** THROWAWAY (website pictures): segment 4, the access plugin's real pieces. */
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { shoot } from './zz-site-s4-shoot.ts';

const packageRoot = import.meta.dir;
const OUT = process.env.FY_TRIAL_DIR ?? '/tmp/trial';
let browser: Browser; const dirs: string[] = []; const servers: Record<string, { origin: string }> = {}; const toStop: ReturnType<typeof Bun.serve>[] = [];
const build = async (key: string, entry: string) => {
  const directory = await mkdtemp(join(tmpdir(), 'ferretry-s4a-')); dirs.push(directory);
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`build failed ${entry} ${code}\n${stderr}\n${stdout}`);
  const m = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(m.css, 'utf8'); const js = await readFile(m.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  const s = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => { const p = new URL(r.url).pathname; if (p === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } }); return new Response(page, { headers: { 'content-type': 'text/html' } }); } });
  toStop.push(s); servers[key] = { origin: s.url.origin };
};
beforeAll(async () => { browser = await sharedChromium(); await mkdir(OUT, { recursive: true }); await build('stepup', 'fixtures/zz-site-s4-stepup-scene.tsx'); await build('pair', 'fixtures/zz-site-s4-pair-scene.tsx'); }, 300_000);
afterAll(async () => { for (const s of toStop) s.stop(true); for (const d of dirs) await rm(d, { force: true, recursive: true }); });

const PIECES: { key: string; stem: string; query: string; ready: string; target: string }[] = [
  { key: 'stepup', stem: 's4-feat1-passkey', query: '', ready: '[data-step-up-dialog]', target: '[data-step-up-dialog]' },
  { key: 'pair', stem: 's4-feat2-pair', query: '&arrival=link&device=mobile', ready: '#root *', target: '#root > *' },
  { key: 'pair', stem: 'cand-pair-cold', query: '&arrival=cold&device=mobile', ready: '#root *', target: '#root > *' },
];
describe('segment 4 access pieces', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const piece of PIECES)
      it(`${piece.stem} ${scheme}`, async () => {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
        try {
          const page = await ctx.newPage();
          const errors: string[] = []; page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
          await page.goto(`${servers[piece.key]?.origin}/?theme=studio-${scheme}${piece.query}`);
          await page.waitForSelector(piece.ready);
          await page.waitForTimeout(700);
          const box = await page.locator(piece.target).first().boundingBox();
          console.log(`BOX ${piece.stem} ${scheme}: ${JSON.stringify(box)} errors ${errors.length} ${errors.join(' | ').slice(0, 300)}`);
          await shoot(ctx, page.locator(piece.target).first(), OUT, `${piece.stem}-390-${scheme}`);
        } finally { await ctx.close(); }
      }, 120_000);
});
