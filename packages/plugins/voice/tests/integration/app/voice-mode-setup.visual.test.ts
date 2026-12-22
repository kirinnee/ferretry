/**
 * "INSTALL SPEECH NOW?" IN THE NEW MACHINE SETUP, in a real browser over a fake machine (`fixtures/voice-step-scene.tsx` with
 * `?machine=1`, the machine itself in `fixtures/fake-machine.ts`), on a phone (390, light): one question, no download until
 * Next on "Install speech now", ONE install, every control 44 px. No console error, no sideways overflow.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-setup-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-step-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the Voice step scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Machine {
  installs: number;
  replyInstalls: number;
  hearStarts: number;
}
interface Fake {
  writes: unknown[];
  commits: number;
}

describe('"Install speech now?" in the new machine setup', () => {
  it('a fresh machine: one question, nothing downloads until Next on "Install speech now", then ONE install; every control 44 px on a phone (390, light)', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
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
    const machineOf = async () =>
      (await tab.evaluate(() => (window as unknown as { __machine: Machine }).__machine)) as Machine;
    const sideways = () =>
      tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    try {
      await tab.goto(`${origin}/?theme=studio-light&machine=1&phone=1`);
      await tab.locator('[data-voice-machine-step]').waitFor({ state: 'visible' });
      await tab.locator('[data-voice-machine-privacy]').waitFor({ state: 'visible' });
      const text = await tab.locator('[data-voice-machine-step]').innerText();
      expect(text).toContain('Install speech now');
      expect(text).toContain('Not now');
      expect(text).toContain(
        'Your voice goes only to Studio Mac, encrypted end to end, and is turned into words there.',
      );
      expect(text).toContain('More voice settings');
      expect(text).not.toContain('ElevenLabs');
      expect(await sideways()).toBeLessThanOrEqual(0);
      expect((await machineOf()).installs).toBe(0);
      const small = await tab.evaluate(() =>
        [
          ...document.querySelectorAll(
            '[data-voice-machine-step] a, [data-voice-machine-step] button, [data-voice-machine-step] label',
          ),
        ]
          .map(el => ({ words: (el.textContent ?? '').trim().slice(0, 30), height: el.getBoundingClientRect().height }))
          .filter(item => item.height > 0 && item.height < 44),
      );
      expect(small).toEqual([]);

      await tab.locator('label', { hasText: 'Install speech now' }).first().click();
      expect((await machineOf()).installs, 'a pick is not a download').toBe(0);
      await tab.locator('[data-step-next]').click();
      await tab.locator('[data-next-page]').waitFor({ state: 'visible' });
      expect((await machineOf()).installs).toBe(1);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
