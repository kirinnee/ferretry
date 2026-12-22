/**
 * VOICE MODE'S SET-UP INSIDE THE FIRST-RUN VOICE STEP, in a real browser over a fake machine (`fixtures/voice-step-scene.tsx`
 * with `?machine=1`, the machine itself in `fixtures/fake-machine.ts`), on a phone (390, light): a fresh machine says the set-up
 * is optional, Install is ONE call per voice and follows the machine to Ready, "Hear it" speaks through the machine, and none of it
 * writes anything to this device or touches Next's commit. No console error, no sideways overflow.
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

describe('Voice mode set-up in the first-run Voice step', () => {
  it('a fresh machine: optional, installs the engine and the reply voice to Ready, writes nothing to the device (390, light)', async () => {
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
    const deviceOf = async () => (await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake)) as Fake;
    const sideways = () =>
      tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    try {
      await tab.goto(`${origin}/?theme=studio-light&machine=1&phone=1`);
      await tab.locator('[data-voice-mode-setup]').waitFor({ state: 'visible' });
      const text = await tab.locator('[data-voice-mode-setup]').innerText();
      expect(text).toContain('Optional');
      expect(text).toContain('Finish later in Settings');
      const commits = (await deviceOf()).commits;
      expect(await sideways()).toBeLessThanOrEqual(0);
      expect((await machineOf()).installs).toBe(0);

      await tab.getByRole('button', { name: 'Install on Studio Mac (699 MB)' }).click();
      await tab.locator('[data-voice-engine-progress]').waitFor({ state: 'visible' });
      await tab.locator('[data-voice-engine-ready]').waitFor({ state: 'visible', timeout: 15_000 });
      expect((await machineOf()).installs).toBe(1);

      await tab.getByRole('button', { name: 'Install on Studio Mac (164 MB)' }).click();
      await tab.locator('[data-voice-reply-ready]').waitFor({ state: 'visible', timeout: 15_000 });
      expect((await machineOf()).replyInstalls).toBe(1);
      await tab.getByRole('button', { name: 'Hear it' }).click();
      await tab.locator('[data-voice-first-sound], [data-voice-by-device]').first().waitFor({ state: 'visible' });
      expect((await machineOf()).hearStarts).toBe(1);
      expect(await sideways()).toBeLessThanOrEqual(0);

      // None of it was a choice this device had to keep: nothing written, and Next's commit is what it was.
      const after = await deviceOf();
      expect(after.writes).toEqual([]);
      expect(after.commits).toBe(commits);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
