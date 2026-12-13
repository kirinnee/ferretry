/**
 * VOICE MODE'S ON AND OFF MARKERS ARE ONLY THE QUIET CHIP, in a real browser (`fixtures/voice-marker-quiet-scene.tsx`): the
 * real `Transcript` over the real `placeLedgerRows`, the entry and exit messages in the daemon's log AND delivered in the send
 * ledger. Each draws as one quiet system row; neither is a bubble of the person's, so no "Voice mode on/off" text sits in a
 * user or ledger bubble and no delivery ticks follow it. At 390 and 1280, light and dark.
 * Set `FY_VOICE_QUIET_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_VOICE_QUIET_SHOTS_DIR ?? '';
const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; overflow: auto; }
  .scene-chat .fy-transcript-shell { flex: 1 1 auto; margin: 0 auto; max-width: 760px; padding: 0 16px; width: 100%; box-sizing: border-box; }
`;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-quiet-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-marker-quiet-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the voice marker scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('voice mode on and off in the chat', () => {
  for (const viewport of VIEWPORTS)
    for (const mode of ['light', 'dark'] as const)
      it(`is one quiet chip each, no bubble and no ticks (${viewport.name}, ${mode})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        try {
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${mode}`);
          await tab.waitForSelector('.fy-transcript-content');
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${mode}.png`) });
          const seen = await tab.evaluate(() => {
            const bubbles = [
              ...document.querySelectorAll('[data-transcript-kind="user"], [data-transcript-kind="ledger"]'),
            ].map(node => node.textContent ?? '');
            return {
              bubbles,
              quiet: [...document.querySelectorAll('[data-transcript-kind="system"]')].map(
                node => node.textContent ?? '',
              ),
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          // The person's own message stays a bubble; neither machine message is one.
          expect(seen.bubbles.some(text => text.includes('Please read the turn file'))).toBe(true);
          expect(seen.bubbles.filter(text => /voice mode/iu.test(text))).toEqual([]);
          expect(seen.quiet.filter(text => text.includes('Voice mode on'))).toHaveLength(1);
          expect(seen.quiet.filter(text => text.includes('Voice mode off'))).toHaveLength(1);
          expect(seen.overflow).toBeLessThanOrEqual(0);
        } finally {
          await context.close();
        }
      });
});
