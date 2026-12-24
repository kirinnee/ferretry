import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
const OUT = process.env.RL_PICS_DIR ?? '/tmp/rl-pics';
type Browser = Awaited<ReturnType<typeof sharedChromium>>;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  await mkdir(OUT, { recursive: true });
  directory = await mkdtemp(join(tmpdir(), 'rl-pics-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/remove-in-use-scene.tsx'], {
    cwd: packageRoot, stderr: 'pipe', stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const [css, js] = [await readFile(built.css, 'utf8'), await readFile(built.js, 'utf8')];
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: auto !important; min-height: 100%; margin: 0; overflow: visible !important; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
    return path === '/' ? new Response(page, { headers: { 'content-type': 'text/html' } }) : new Response('no', { status: 404 });
  } });
  browser = await sharedChromium();
}, 240_000);
afterAll(async () => { server?.stop(true); if (directory !== '') await rm(directory, { force: true, recursive: true }); });

const MATRIX = [
  { w: 390, h: 844, scheme: 'light', place: 'card' }, { w: 390, h: 844, scheme: 'dark', place: 'card' },
  { w: 1280, h: 800, scheme: 'light', place: 'card' }, { w: 1280, h: 800, scheme: 'dark', place: 'card' },
  { w: 390, h: 844, scheme: 'light', place: 'page' }, { w: 1280, h: 800, scheme: 'light', place: 'page' },
] as const;

for (const m of MATRIX) {
  it(`${m.place} ${m.w} ${m.scheme}`, async () => {
    const phone = m.w < 600;
    const context = await browser.newContext({ viewport: { width: m.w, height: m.h }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, colorScheme: m.scheme });
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
    const tab = await context.newPage();
    tab.setDefaultTimeout(10_000);
    const errors: string[] = [];
    tab.on('pageerror', e => errors.push(e.message));
    tab.on('console', x => { if (x.type() === 'error') errors.push(x.text()); });
    await tab.goto(`${origin}/?theme=studio-${m.scheme}`);
    const name = `${m.place}-${m.w}-${m.scheme}`;
    await tab.waitForSelector('[data-login-card-wrap]');
    if (m.place === 'page') {
      await tab.click('[data-login-row="claude-work"]');
      await tab.waitForSelector('[data-login-page]');
      await tab.click('[data-login-remove-ask]');
    } else {
      await tab.click('[data-login-card-remove="claude-work"]');
    }
    await tab.waitForSelector('[data-login-remove-in-use="choose"]');
    await tab.waitForTimeout(400);
    await tab.screenshot({ path: `${OUT}/${name}-1-asked.jpg`, type: 'jpeg', quality: 82, fullPage: true });
    const heights = async (step: string) => {
      const all = await tab.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-login-remove-in-use] button, [data-login-remove-in-use] [role="combobox"]')].map(b => ({ t: (b.textContent ?? '').trim().slice(0, 24), h: Math.round(b.getBoundingClientRect().height) })),
      );
      console.log('HEIGHTS ' + name + ' ' + step + ' ' + JSON.stringify(all));
      const env = await tab.evaluate(() => ({ coarse: matchMedia('(pointer: coarse)').matches, floor: getComputedStyle(document.documentElement).getPropertyValue('--target-floor'), rootClass: document.documentElement.className.slice(0, 60), rootData: Object.keys(document.documentElement.dataset).join(',') }));
      if (step === '1') console.log('ENV ' + name + ' ' + JSON.stringify(env));
    };
    await heights('1');
    const pick = async (runtime: string, label: string) => {
      await tab.click(`[data-login-remove-runtime="${runtime}"] [role="combobox"]`);
      await tab.click(`[role="option"]:has-text("${label}")`);
    };
    await pick('claude-docs', 'Move to');
    await pick('claude-review', 'Remove it with this login');
    await tab.waitForTimeout(300);
    await heights('2');
    await tab.screenshot({ path: `${OUT}/${name}-2-choice.jpg`, type: 'jpeg', quality: 82, fullPage: true });
    await tab.click('[data-login-remove-check]');
    await tab.waitForSelector('[data-login-remove-in-use="staged"]');
    await tab.waitForTimeout(1500);
    const cut = await tab.evaluate(() => {
      const b = document.querySelector<HTMLElement>('[data-change-submit]');
      if (b === null) return 'no button';
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, window.innerHeight - 1));
      return JSON.stringify({ top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), vh: window.innerHeight, sh: document.documentElement.scrollHeight, hitIsButton: hit === b || b.contains(hit) });
    });
    console.log('BUTTON ' + m.place + '-' + m.w + '-' + m.scheme + ' ' + cut);
    await tab.screenshot({ path: `${OUT}/${name}-3-consequences.jpg`, type: 'jpeg', quality: 82, fullPage: true });
    await heights('3');
    const measure = await tab.evaluate(() => {
      const wide = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      const small = [...document.querySelectorAll<HTMLElement>('[data-login-remove-in-use] button, [data-login-remove-in-use] [role="combobox"]')]
        .map(b => ({ t: (b.textContent ?? '').trim().slice(0, 24), h: Math.round(b.getBoundingClientRect().height) }))
        .filter(b => b.h < 44);
      return { wide, small };
    });
    console.log('MEASURE ' + name + ' ' + JSON.stringify(measure));
    expect(errors).toEqual([]);
    await context.close();
  });
}
