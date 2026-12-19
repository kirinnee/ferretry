/**
 * r11 O3 — THE 300 ms WAIT GATE on Conversation's read statuses, in a real browser over the real components
 * (`fixtures/wait-gate-scene.tsx`): the composer's "Searching…" row and the session search's indexing spinner + line.
 * A read that answers in 250 ms paints none of them (sampled every frame); one that answers in 600 ms shows them from about
 * 300 ms (the control: the gate delays, it does not remove).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-wait-gate-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/wait-gate-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the wait gate scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** What the page reports about its wait status at one point on the gate's clock. */
interface Seen {
  readonly present: boolean;
  readonly visible: boolean;
}

interface Wait {
  readonly answer: () => void;
  readonly present: () => boolean;
  readonly visible: () => boolean;
}

/**
 * Open the scene with its read held, and hand back a way to put the page's animation clock at an exact time.
 *
 * The gate is a CSS delay on the page's animation clock, so the test drives THAT clock instead of waiting on the wall
 * clock: every animation is paused and set to `at` ms into the wait, then the status is read. A runner that is loaded
 * (one shared browser, other suites on the same cores) can stall the page for tens of ms; a real-time "250 ms read" was
 * then answered late by the page's own timer, after the gate had opened, and the status honestly showed. Here a read
 * "answers at 250 ms" because the clock is at 250, whatever the runner is doing.
 */
const withWait = async <T>(
  scene: string,
  theme: string,
  body: (at: (ms: number) => Promise<Seen>, answer: () => Promise<void>) => Promise<T>,
): Promise<T> => {
  const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  try {
    await tab.goto(`${origin}/?theme=${theme}&scene=${scene}`);
    // The status is in the DOM for as long as the read is held: without this, a status that never rendered would pass as "blank".
    await tab.waitForFunction(() => (window as unknown as { __wait: Wait }).__wait.present());
    const at = async (ms: number): Promise<Seen> => {
      const seen = await tab.evaluate(time => {
        const wait = (window as unknown as { __wait: Wait }).__wait;
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = time;
        }
        return { present: wait.present(), visible: wait.visible() };
      }, ms);
      console.log(`${scene} at ${ms}ms: present=${seen.present} visible=${seen.visible}`);
      return seen;
    };
    const answer = async (): Promise<void> => {
      await tab.evaluate(() => (window as unknown as { __wait: Wait }).__wait.answer());
      await tab.waitForFunction(() => !(window as unknown as { __wait: Wait }).__wait.present());
    };
    return await body(at, answer);
  } finally {
    await context.close();
  }
};

for (const scene of ['popover', 'search'] as const) {
  describe(`${scene}: the wait status holds back for 300 ms`, () => {
    it('a 250 ms read stays blank', async () => {
      await withWait(scene, 'studio-light', async (at, answer) => {
        for (const ms of [50, 150, 250, 299]) {
          const seen = await at(ms);
          expect(seen.present).toBe(true);
          expect(seen.visible).toBe(false);
        }
        await answer();
      });
    });
    it('a 600 ms read shows it from about 300 ms', async () => {
      await withWait(scene, 'studio-dark', async at => {
        expect((await at(295)).visible).toBe(false);
        expect((await at(420)).visible).toBe(true);
        expect((await at(600)).visible).toBe(true);
      });
    });
  });
}
