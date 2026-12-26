/**
 * ONE PRESS TO THE FAST VOICE in a real browser (`fixtures/voice-fast-voice-scene.tsx`): the row of Settings › Voice mode and the notice
 * above the composer, offering, switching and failing, at 390 and 1280, light and dark. Nothing sideways, the one button is a 44 px
 * target, the sentence is plain. Pictures are written to FY_VOICE_PICTURES when it is set (a folder; made-up words only).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-fast-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-fast-voice-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the fast voice scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      if (new URL(request.url).pathname === '/app.js')
        return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '390', width: 390, height: 700, touch: true },
  { name: '1280', width: 1280, height: 700, touch: false },
] as const;

describe('One press to the fast voice', () => {
  for (const viewport of VIEWPORTS) {
    for (const mode of ['light', 'dark'] as const) {
      it(`row and notice, ${viewport.name} px, ${mode}: offer, switching, one part failed`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          hasTouch: viewport.touch,
          isMobile: viewport.touch,
          reducedMotion: 'reduce',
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
        const pictures = process.env.FY_VOICE_PICTURES;
        if (pictures !== undefined) await mkdir(pictures, { recursive: true });
        try {
          for (const part of ['row', 'notice'] as const) {
            const root = part === 'row' ? '[data-fast-voice]' : '[data-fast-voice-notice]';
            for (const state of ['offer', 'switching', 'failed'] as const) {
              await tab.goto(`${origin}/?part=${part}&state=${state}&theme=studio-${mode}`);
              await tab.locator(root).waitFor({ state: 'visible' });
              if (state !== 'offer') {
                await tab.locator('[data-fast-voice-switch]').click();
                if (state === 'switching')
                  await tab.locator('[data-fast-voice-progress]').waitFor({ state: 'visible' });
                else await tab.locator('[data-fast-voice-sentence]').filter({ hasText: 'Could not switch' }).waitFor();
              }
              const sentence = await tab.locator('[data-fast-voice-sentence]').innerText();
              if (state === 'offer') expect(sentence).toContain('This computer uses the slow voice.');
              if (state === 'switching') expect(sentence).toContain('Downloading the fast voice');
              if (state === 'switching' && part === 'notice') expect(sentence).toContain('Hearing pauses for a moment');
              if (state === 'failed') expect(sentence).toBe('Could not switch. The slow voice keeps working.');
              expect(
                await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
              ).toBeLessThanOrEqual(0);
              const button = tab.locator('[data-fast-voice-switch]');
              if (viewport.touch && (await button.count()) > 0)
                expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
              if (part === 'notice' && state !== 'switching') {
                // The notice's two buttons stand on one line (they wrap under each other only when the line is too narrow).
                const [one, two] = await Promise.all([
                  tab.locator('[data-fast-voice-switch]').boundingBox(),
                  tab.locator('[data-fast-voice-not-now]').boundingBox(),
                ]);
                if (viewport.name === '1280') expect(Math.abs((one?.y ?? 0) - (two?.y ?? 99))).toBeLessThan(4);
              }
              if (pictures !== undefined)
                await tab.screenshot({ path: join(pictures, `fast-${part}-${state}-${viewport.name}-${mode}.png`) });
            }
          }
          expect(problems).toEqual([]);
        } finally {
          await context.close();
        }
      });
    }
  }
});
