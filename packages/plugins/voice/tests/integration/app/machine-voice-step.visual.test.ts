/**
 * NEW MACHINE SETUP › "Voice on this machine" in a real browser over a fake machine (`fixtures/voice-step-scene.tsx` with
 * `?view=machine&machine=1`; the machine itself is `fixtures/fake-machine.ts`). B5-23 / B5-26. Proof on the DOM, the machine's
 * call log and geometry, at 390 and 1440 px, light and dark:
 *   - the step says voice mode listens on the machine, and draws the speech install, the reply voices (this
 *     machine's, the phone's own, ElevenLabs) and a test of each, with no heading of the optional section repeated;
 *   - Install shows the progress the machine reports; the phone's own voice needs no install and is this device's own choice;
 *   - the footer's primary is Done and its quiet action is Skip: Skip moves on and calls nothing on the machine;
 *   - no sideways scroll, every control 44 px, nothing outside its row.
 * Set `FY_VOICE_MACHINE_STEP_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { untilVisible } from './fixtures/page-clock.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_VOICE_MACHINE_STEP_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-machine-step-'));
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
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1440', width: 1_440, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

interface Machine {
  installs: number;
  replyInstalls: number;
}

describe('New machine setup › Voice on this machine', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ ...entry, scheme }))),
  )) {
    const theme = `studio-${viewport.scheme}`;
    const label = `${viewport.name}, ${theme}`;
    const open = async (fakeClock = false) => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.phone ? 2 : 1,
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
      });
      // A page clock that still runs by itself, for the install poll: see fixtures/page-clock.ts.
      if (fakeClock) await context.clock.install();
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const tab = await context.newPage();
      const logs: string[] = [];
      tab.on('pageerror', error => logs.push(String(error)));
      await tab.goto(`${origin}/?theme=${theme}&machine=1&view=machine${viewport.phone ? '&phone=1' : ''}`);
      await tab.locator('[data-voice-machine-step]').waitFor({ state: 'visible' });
      await tab.locator('[data-voice-mode-setup]').waitFor({ state: 'visible' });
      return { context, tab, logs };
    };
    type Tab = Awaited<ReturnType<typeof open>>['tab'];
    const machineOf = async (tab: Tab) =>
      (await tab.evaluate(() => (window as unknown as { __machine: Machine }).__machine)) as Machine;
    const geometry = async (tab: Tab) =>
      await tab.evaluate(() => {
        const step = document.querySelector('[data-voice-machine-step]') as Element;
        const box = step.getBoundingClientRect();
        return {
          scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          outside: [...step.querySelectorAll('button')].filter(
            el => el.getBoundingClientRect().right > box.right + 1 || el.scrollWidth > el.clientWidth + 1,
          ).length,
          short: [...document.querySelectorAll('button')]
            .filter(el => (el.textContent ?? '').trim() !== '')
            .map(el => el.getBoundingClientRect().height)
            .filter(height => height < 43.5).length,
        };
      });
    const shot = async (tab: Tab, name: string) => {
      if (shotsDir === '') return;
      await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${name}.png`), fullPage: true });
    };

    it(`a new machine: it says voice mode listens on the machine, and offers the speech, the reply voices and a test (${label})`, async () => {
      const { context, tab, logs } = await open();
      try {
        const text = await tab.locator('[data-voice-machine-step]').innerText();
        expect(text).toContain('Voice mode listens on this machine');
        expect(text).toContain('Install on Studio Mac (699 MB)');
        expect(await tab.locator('.fy-vm-setup-head').count()).toBe(0);
        const labels = await tab.locator('[data-voice-reply-source] [role="radiogroup"] label').allInnerTexts();
        expect(labels.map(l => l.trim())).toEqual(['On this machine', "Phone's own voice", 'ElevenLabs']);
        expect(await tab.getByRole('button', { name: 'Done' }).count()).toBe(1);
        expect(await tab.getByRole('button', { name: 'Skip' }).count()).toBe(1);
        expect(await geometry(tab)).toEqual({ scrollX: 0, outside: 0, short: 0 });
        expect(await machineOf(tab)).toMatchObject({ installs: 0, replyInstalls: 0 });
        await shot(tab, 'fresh');
        expect(logs).toEqual([]);
      } finally {
        await context.close();
      }
    });

    it(`the speech download shows its progress, and nothing is asked of the machine before a press (${label})`, async () => {
      const { context, tab } = await open(true);
      try {
        await tab.getByRole('button', { name: 'Install on Studio Mac (699 MB)' }).click();
        await tab.locator('[data-voice-engine-progress]').waitFor({ state: 'visible' });
        expect((await machineOf(tab)).installs).toBe(1);
        await shot(tab, 'installing');
        await untilVisible(tab, tab.locator('[data-voice-engine-ready]'));
        expect(await geometry(tab)).toEqual({ scrollX: 0, outside: 0, short: 0 });
      } finally {
        await context.close();
      }
    });

    it(`the phone's own voice is one press with nothing to install, and is kept on this device (${label})`, async () => {
      const { context, tab } = await open();
      try {
        await tab.getByRole('radio', { name: "Phone's own voice" }).check({ force: true });
        await tab.locator('[data-voice-reply-source="phone"]').waitFor({ state: 'visible' });
        expect(await tab.locator('[data-voice-phone-hear-it]').count()).toBe(1);
        expect(await machineOf(tab)).toMatchObject({ installs: 0, replyInstalls: 0 });
        const kept = await tab.evaluate(() => localStorage.getItem('fy:voice:live-settings'));
        expect(JSON.parse(kept ?? '{}')).toMatchObject({ replyOnPhone: true });
        await shot(tab, 'phone-voice');
      } finally {
        await context.close();
      }
    });

    it(`Skip moves on and calls nothing on the machine; Done answers the step (${label})`, async () => {
      const skipped = await open();
      try {
        await skipped.tab.getByRole('button', { name: 'Skip' }).click();
        await skipped.tab.locator('[data-next-page="skipped"]').waitFor({ state: 'visible' });
        expect(await machineOf(skipped.tab)).toMatchObject({ installs: 0, replyInstalls: 0 });
      } finally {
        await skipped.context.close();
      }
      const done = await open();
      try {
        await done.tab.getByRole('button', { name: 'Done' }).click();
        await done.tab.locator('[data-next-page="done"]').waitFor({ state: 'visible' });
      } finally {
        await done.context.close();
      }
    });
  }
});
