/**
 * ONE BUBBLE PER MESSAGE, AT EVERY FRAME, in a real browser on a phone (390, light) (owner: "the double text box (right after
 * sending) still exists"). The scene (`fixtures/send-handover-scene.tsx`) is the real `Transcript` over the real `placeLedgerRows`,
 * fed a fake daemon whose transcript and ledger change on a timeline; it counts the reader-side bubbles that show the message after
 * every DOM mutation and on every animation frame. One direct send must show exactly one bubble the whole way, in the SAME element.
 */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

/** This file's folder: the scene paths below are relative to it, and the builder runs here. */
const packageRoot = import.meta.dir;

const SCENE_CSS = `
  html, body, #root { height: 100%; margin: 0; }
  .scene-chat { box-sizing: border-box; display: flex; flex-direction: column; inset: 0; position: fixed; }
  .scene-chat .fy-transcript-shell { flex: 1 1 auto; margin: 0 auto; max-width: 760px; padding: 0 16px; width: 100%; box-sizing: border-box; }
`;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-send-handover-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/send-handover-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the send hand-over scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  const { css, js } = await build();
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${SCENE_CSS}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

interface Probe {
  readonly stage: string;
  readonly stages: readonly string[];
  readonly checks: number;
  readonly frames: number;
  readonly checkedStages: readonly string[];
  readonly violations: readonly { readonly stage: string; readonly marker: string }[];
  readonly done: boolean;
}

const newContext = async (): Promise<BrowserContext> =>
  await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });

const errorsOf = new WeakMap<Page, string[]>();

const open = async (context: BrowserContext, query: string): Promise<Page> => {
  const origin = server?.url.origin ?? '';
  // Loopback only: the scene must never reach a daemon, a font host or anything else.
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const errors: string[] = [];
  errorsOf.set(tab, errors);
  tab.on('pageerror', error => errors.push(error.message));
  tab.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await tab.goto(`${origin}/?${query}`);
  await tab.waitForSelector('.fy-transcript-content');
  return tab;
};

const probeOf = async (tab: Page): Promise<Probe> =>
  await tab.evaluate(() => (window as unknown as { __handover: Probe }).__handover);

/** Plays one timeline to the end and answers what the probe saw. */
const play = async (query: string): Promise<{ probe: Probe; errors: readonly string[]; overflow: number }> => {
  const context = await newContext();
  try {
    const tab = await open(context, query);
    await tab.waitForFunction(() => (window as unknown as { __handover: Probe }).__handover.done, undefined, {
      timeout: 15_000,
    });
    const overflow = await tab.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    return { probe: await probeOf(tab), errors: errorsOf.get(tab) ?? [], overflow };
  } finally {
    await context.close();
  }
};

it('a direct send hands over to its transcript row in place: one bubble, one element, at every frame', async () => {
  const { probe, errors, overflow } = await play(
    'path=direct&harness=claude&order=transcript-first&land=120&gap=40&read=30',
  );
  expect(probe.stages.at(-1)).toBe('replied');
  // A check ran in EVERY stage the run reached.
  expect([...probe.checkedStages].sort()).toEqual([...new Set(probe.stages)].sort());
  expect(probe.violations).toEqual([]);
  expect(overflow, 'nothing scrolls sideways').toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
}, 60_000);
