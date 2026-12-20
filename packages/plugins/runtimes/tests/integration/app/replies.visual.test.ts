/**
 * THE REPLIES CONTROL, in a real browser: the runtime page of a Codex runtime (two cards, the default marked, a pick sent and
 * shown), with Live replies off (Live held, the reason in words), and of a harness with nothing to switch (ONE plain line,
 * never a disabled Live). A phone (390) and a desktop (1280), light and dark. Nothing scrolls sideways.
 * Fake data over the real Runtimes tab; no daemon, never the owner's machine.
 *
 * Set `FY_REPLIES_SHOTS_DIR` to keep `replies-<viewport>-<scheme>-<runtime>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_REPLIES_SHOTS_DIR ?? '';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-replies-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/replies-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the replies scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const [css, js] = [await readFile(built.css, 'utf8'), await readFile(built.js, 'utf8')];
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: auto !important; min-height: 0 !important; overflow: visible !important; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const WINDOWS = [
  { name: 'desktop-1280', width: 1_280, height: 900, phone: false },
  { name: 'phone-390', width: 390, height: 844, phone: true },
] as const;

for (const size of WINDOWS)
  for (const mode of ['light', 'dark'] as const)
    describe(`the Replies control at ${size.name}, ${mode}`, () => {
      const open = async (runtime: string) => {
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          colorScheme: mode,
          deviceScaleFactor: size.phone ? 2 : 1,
          ...(size.phone ? { isMobile: true, hasTouch: true } : {}),
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        const problems: string[] = [];
        tab.on('pageerror', (error: Error) => problems.push(error.message));
        await tab.goto(`${origin}/?theme=studio-${mode}&runtime=${runtime}`);
        await tab.waitForSelector('[data-runtime-page]');
        const keep = async (): Promise<void> => {
          const widths = await tab.evaluate(() => ({
            scroll: document.documentElement.scrollWidth,
            window: window.innerWidth,
          }));
          expect(widths.scroll, 'nothing wider than the window').toBeLessThanOrEqual(widths.window);
          if (shotsDir !== '')
            await tab.screenshot({
              path: join(shotsDir, `replies-${size.name}-${mode}-${runtime}.png`),
              fullPage: true,
            });
        };
        return { tab, keep, problems, close: async () => await context.close() };
      };

      it('draws Live (default) and Normal for Codex, and a pick is sent and shown', async () => {
        const { tab, keep, problems, close } = await open('codex-live');
        try {
          await tab.waitForSelector('[data-runtime-replies]');
          expect(await tab.locator('[data-choice]').allTextContents()).toEqual([
            'Live (default)Words appear as the agent writes them (Codex app-server).',
            'NormalThe reply appears when it is finished.',
          ]);
          await keep();
          await tab.click('[data-choice="typed"]');
          await tab.waitForFunction(
            () => document.querySelector<HTMLInputElement>('[data-choice="typed"] input')?.checked,
          );
          await keep();
          expect(problems).toEqual([]);
        } finally {
          await close();
        }
      });

      it('words the default as conditional for Kiro: Live only when the workspace is trusted', async () => {
        const { tab, keep, close } = await open('kiro-trust');
        try {
          await tab.waitForSelector('[data-runtime-replies]');
          expect(await tab.locator('[data-choice]').allTextContents()).toEqual([
            'Live (default when trusted)Words appear as the agent writes them (its streaming protocol).',
            'Normal (default otherwise)The reply appears when it is finished.',
          ]);
          expect(await tab.locator('[data-runtime-replies-condition]').textContent()).toBe(
            'Kiro starts Live by default only when its workspace is trusted (trustWorkspace); otherwise it stays Normal.',
          );
          // The default is its own state: neither card is picked, and a click on Live is a real choice.
          expect(await tab.locator('[data-runtime-replies] input[type="radio"]:checked').count()).toBe(0);
          await keep();
          await tab.click('[data-choice="protocol"]');
          await tab.waitForFunction(
            () => document.querySelector<HTMLInputElement>('[data-choice="protocol"] input')?.checked,
          );
          await keep();
        } finally {
          await close();
        }
      });

      it('keeps Normal as the Copilot default and says what each route does about the folder approval', async () => {
        const { tab, keep, close } = await open('copilot-default');
        try {
          await tab.waitForSelector('[data-runtime-replies]');
          expect(await tab.locator('[data-choice]').allTextContents()).toEqual([
            "LiveWords appear as the agent writes them (its streaming protocol). No folder approval prompt: Copilot's native one is skipped.",
            "Normal (default)The reply appears when it is finished. Keeps Copilot's native folder approval.",
          ]);
          expect(await tab.locator('[data-choice="typed"] input').isChecked()).toBe(true);
          expect(await tab.locator('[data-runtime-replies-note]').textContent()).toBe(
            'Applies to new agents only. An existing agent keeps the route it started on.',
          );
          await keep();
        } finally {
          await close();
        }
      });

      it('holds Live while Live replies is off and says why in words', async () => {
        const { tab, keep, close } = await open('codex-off');
        try {
          await tab.waitForSelector('[data-runtime-replies]');
          expect(await tab.locator('[data-choice="protocol"] input').isDisabled()).toBe(true);
          expect(await tab.locator('[data-choice="protocol"]').textContent()).toContain(
            'Live replies is off for this machine. Turn it on in Settings › General › Plugins.',
          );
          expect(await tab.locator('[data-choice="typed"] input').isChecked()).toBe(true);
          expect(await tab.locator('[data-runtime-replies-settings]').textContent()).toBe('Open Settings');
          await keep();
        } finally {
          await close();
        }
      });

      it('shows Normal as chosen when the runtime asked for it', async () => {
        const { tab, keep, close } = await open('codex-normal');
        try {
          await tab.waitForSelector('[data-runtime-replies]');
          expect(await tab.locator('[data-choice="typed"] input').isChecked()).toBe(true);
          await keep();
        } finally {
          await close();
        }
      });

      for (const [runtime, words] of [
        ['claude-work', 'Claude Code shows live text from its screen; there is no protocol to switch.'],
        ['kiro-work', 'Kiro has no live route in Ferretry yet, so it runs normally.'],
        ['dsh-work', 'dsh sends its reply when it is finished.'],
        ['ferretry-work', 'Replies always stream live for this harness.'],
      ] as const)
        it(`says ONE plain line for ${runtime}, with no cards and no Live`, async () => {
          const { tab, keep, close } = await open(runtime);
          try {
            await tab.waitForSelector('[data-runtime-replies-line]');
            expect(await tab.locator('[data-runtime-replies-line]').textContent()).toBe(words);
            expect(await tab.locator('[data-runtime-replies] input[type="radio"]').count()).toBe(0);
            expect(await tab.locator('[data-runtime-page]').textContent()).not.toContain('Live (default)');
            await keep();
          } finally {
            await close();
          }
        });
    });
