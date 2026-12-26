/**
 * VOICE MODE BELONGS TO ONE FERRET, in a real browser (`fixtures/voice-two-ferrets-scene.tsx`): the plugin's real call host, board and
 * panel with two ferrets' chats and a page with no chat, at 390 (phone) and 1280 (desktop), light. Owner 2026-12-25: opening another
 * ferret's chat ends the call there and then (stream closed, microphone released), one plain sentence says so on the new page, Talk
 * there starts it with one press and no question, going back starts nothing, and Home leaves the call on with the call bar.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { buildOpusWorker, OPUS_WORKER_URL } from '../../support/app/opus-worker.ts';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-two-ferrets-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-two-ferrets-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code, worker] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
    buildOpusWorker(),
  ]);
  if (code !== 0) throw new Error(`the two-ferrets scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const { pathname } = new URL(request.url);
      if (pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (pathname === OPUS_WORKER_URL) return new Response(worker, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Fake {
  starts: string[];
  closed: unknown[];
  micStarted: number;
  micStopped: number;
}

const SENTENCE = 'Voice mode ended, because you opened another ferret.';

describe('Voice mode belongs to one ferret', () => {
  it.each([
    ['phone', 390, 844, true],
    ['desktop', 1280, 800, false],
  ] as const)(
    '%s (%ipx): opening another ferret ends the call, says so, and Talk there is one press',
    async (_name, width, height, touch) => {
      const context = await browser.newContext({
        viewport: { width, height },
        hasTouch: touch,
        isMobile: touch,
        reducedMotion: 'no-preference',
      });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      const problems: string[] = [];
      tab.on('pageerror', error => problems.push(String(error)));
      tab.on('console', message => {
        if (message.type() === 'error') problems.push(message.text());
      });
      const fake = async (): Promise<Fake> =>
        (await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake)) as Fake;
      const go = async (to: 'a' | 'b' | 'home'): Promise<void> => {
        await tab.evaluate(target => (window as unknown as { __go: (to: string) => void }).__go(target), to);
      };
      /** How many streams were closed and how many times the microphone was stopped, as the page counted them. */
      const released = async (): Promise<[number, number]> =>
        await tab.evaluate(() => {
          const seen = (window as unknown as { __fake: Fake }).__fake;
          return [seen.closed.length, seen.micStopped] as [number, number];
        });
      const overflow = async (): Promise<number> =>
        await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const count = async (selector: string): Promise<number> => await tab.locator(selector).count();
      try {
        await tab.goto(`${origin}/?theme=studio-light`);
        await tab.locator('[data-chat="ferret-a"] [data-voice-mode-start]').waitFor({ state: 'visible' });
        // A call with ferret A.
        await tab.locator('[data-voice-mode-start]').click();
        await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
        await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.micStarted === 1);
        expect((await fake()).starts).toHaveLength(1);

        // Home does NOT end it: the stream stays, the microphone stays, the call bar is drawn.
        await go('home');
        await tab.locator('[data-call-bar]').waitFor({ state: 'visible' });
        expect(
          JSON.stringify(await released()) +
            ' ' +
            (await tab.locator('body').innerText()).slice(0, 300) +
            JSON.stringify(problems),
        ).toBe('[0,0]');
        expect(await overflow()).toBeLessThanOrEqual(0);

        // Another ferret's chat ends it there and then, and the new page says so.
        await go('b');
        await tab.locator('[data-chat="ferret-b"]').waitFor({ state: 'visible' });
        await tab.locator('[data-voice-mode-notice]').waitFor({ state: 'visible' });
        expect(await tab.locator('[data-voice-mode-notice]').innerText()).toContain(SENTENCE);
        await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.micStopped === 1);
        expect(JSON.stringify(await released())).toBe('[1,1]');
        expect(await count('[data-call-bar]')).toBe(0);
        expect(await count('[data-voice-mode-controls]')).toBe(0);
        expect((await fake()).starts).toHaveLength(1);
        expect(await overflow()).toBeLessThanOrEqual(0);

        // Talk on the new ferret: one press, no question, and the sentence is gone.
        await tab.locator('[data-chat="ferret-b"] [data-voice-mode-start]').click();
        await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
        expect(await count('[data-call-ask]')).toBe(0);
        expect(await count('[data-voice-mode-notice]')).toBe(0);
        await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.starts.length === 2);

        // Back to the first ferret: this call ends too and nothing starts there by itself; the sentence stands, dismissable.
        await go('a');
        await tab.locator('[data-chat="ferret-a"] [data-voice-mode-start]').waitFor({ state: 'visible' });
        expect(await tab.locator('[data-voice-mode-notice]').innerText()).toContain(SENTENCE);
        expect(await count('[data-voice-mode-controls]')).toBe(0);
        await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.micStopped === 2);
        expect((await fake()).starts).toHaveLength(2);
        await tab.locator('[data-voice-mode-notice] button').click();
        expect(await count('[data-voice-mode-notice]')).toBe(0);
        expect(await overflow()).toBeLessThanOrEqual(0);
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    },
  );
});
