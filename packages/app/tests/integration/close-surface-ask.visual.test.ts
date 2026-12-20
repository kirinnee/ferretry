/**
 * THE SHARED CLOSE ASK in a real browser over fake data (`fixtures/close-surface-ask-scene.tsx`: the real `Dialog` and
 * stylesheet), at 390 and 1280 px, light and dark. It is the one ask every closable surface shares, so it is proved once,
 * here: it fits the window, its two answers are 44 px targets, Keep it comes first and holds the focus (a stray Enter keeps),
 * and Close is the destructive one.
 *
 * Set `FY_LAYOUT_SHOTS_DIR` to keep `close-ask-<width>-<mode>.png` shots.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_LAYOUT_SHOTS_DIR ?? '';

let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-close-ask-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/close-surface-ask-scene.tsx'),
    ],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the close ask scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('the shared close ask', () => {
  for (const [width, height] of [
    [390, 844],
    [1_280, 800],
  ] as const)
    for (const mode of ['light', 'dark'] as const)
      it(`${width}, ${mode}: fits, has two 44px answers, Keep it first and focused`, async () => {
        const browser = await sharedChromium();
        const phone = width < 768;
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          isMobile: phone,
          reducedMotion: 'reduce',
        });
        const tab = await context.newPage();
        tab.setDefaultTimeout(15_000);
        try {
          await tab.goto(`${server?.url.origin}/?theme=studio-${mode}`);
          await tab.waitForSelector('.fy-dialog__panel');
          await tab.addStyleTag({
            content: '*,*::before,*::after{transition:none!important;animation:none!important}',
          });
          const seen = await tab.evaluate(() => {
            const box = (selector: string) => {
              const rect = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
              return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height };
            };
            const foot = [...document.querySelectorAll('.fy-dialog__foot button')].map(node => node.textContent);
            return {
              panel: box('.fy-dialog__panel'),
              keep: box('[data-close-ask-keep]'),
              close: box('[data-close-ask-close]'),
              foot,
              focused: document.activeElement?.hasAttribute('data-close-ask-keep') ?? false,
              words: document.querySelector('[data-close-ask-words]')?.textContent ?? '',
            };
          });
          expect(seen.panel.left, 'inside the window').toBeGreaterThanOrEqual(0);
          expect(seen.panel.right).toBeLessThanOrEqual(width);
          expect(seen.panel.bottom).toBeLessThanOrEqual(height);
          expect(seen.keep.height).toBeGreaterThanOrEqual(44);
          expect(seen.close.height).toBeGreaterThanOrEqual(44);
          expect(seen.foot, 'Keep it first, Close second').toEqual(['Keep it', 'Close']);
          expect(seen.focused, 'Keep it holds the focus').toBe(true);
          expect(seen.words).toBe('Kit is using this terminal. Closing stops its command.');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `close-ask-${width}-${mode}.png`) });
          await tab.click('[data-close-ask-close]');
          expect(await tab.textContent('[data-answer]')).toBe('close');
        } finally {
          await context.close();
        }
      });
});
