/**
 * VOICE MODE WORKS INLINE, in a real browser (`fixtures/voice-mode-panel-scene.tsx`), over a fake machine, on a phone (390, light):
 * a reply is spoken by the machine's voice, talking over it stops it and hushes the machine (and tells it where the person's
 * ears were), and Stop then ends it all. No console error, no sideways overflow. And every line that can stand above the composer is whole and
 * can be pressed while the speaker lock says something in the same place.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { buildOpusWorker, OPUS_WORKER_URL } from '../../support/app/opus-worker.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-mode-inline-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/voice-mode-panel-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code, worker] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
    buildOpusWorker(),
  ]);
  if (code !== 0) throw new Error(`the voice mode scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  units: number;
  closed: unknown[];
  micStopped: number;
  micMuted: boolean;
  loudUnits: number;
  loudWhileMuted: number;
  reads: number;
  installs: number;
  lines: string[];
  hushes: number;
  suspends: number;
  deliver?: (text: string) => void;
  cuts: ({ id: number; samples: number } | null)[];
  sent: string[];
  composed: { words: string; files: string[] }[];
  sounds: number;
  clock: number;
  pressed: string[];
}

describe('Voice mode inline', () => {
  it("the speaker lock's note and question cover no line above the composer: each is whole and a real press lands on its button (390 and 1280)", async () => {
    const DEVICE = '[data-voice-mode-device-reads]';
    const HEAR = '[data-voice-mode-hear]';
    const RESUME = '[data-voice-mode-resume-notice]';
    const NOTE = '[data-speaker-note]';
    const ASK = '[data-speaker-ask]';
    const context = await browser.newContext({ viewport: { width: 1280, height: 844 }, reducedMotion: 'reduce' });
    const origin = server?.url.origin ?? '';
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    /** What something else lies on, of each element: looked at in nine places from edge to edge, and in the middle of each of its buttons. */
    const covered = async (...selectors: string[]): Promise<string[]> =>
      await tab.evaluate(
        all =>
          all.flatMap(selector => {
            const element = document.querySelector(selector);
            if (element === null) return [`${selector} is not there`];
            const free = (of: Element, x: number, y: number): boolean => {
              const box = of.getBoundingClientRect();
              return of.contains(document.elementFromPoint(box.left + box.width * x, box.top + box.height * y));
            };
            return [
              ...[0.03, 0.5, 0.97].flatMap(x =>
                [0.1, 0.5, 0.9].flatMap(y => (free(element, x, y) ? [] : [`${selector} at ${x},${y}`])),
              ),
              ...[...element.querySelectorAll('button')].flatMap(button =>
                free(button, 0.5, 0.5) ? [] : [`${selector}: the button ${button.textContent}`],
              ),
            ];
          }),
        selectors,
      );
    /**
     * Another width, and the lines at rest: the page lays them out in two steps a frame apart, and a press between them lands where the button
     * was. At rest is ten frames in a row with every line in its place.
     */
    const widthOf = async (width: number, ...selectors: string[]): Promise<void> => {
      await tab.setViewportSize({ width, height: 844 });
      await tab.evaluate(async all => {
        const places = (): string =>
          all
            .map(selector => {
              const box = document.querySelector(selector)?.getBoundingClientRect();
              return `${box?.top} ${box?.left} ${box?.width} ${box?.height}`;
            })
            .join();
        for (let last = places(), same = 0; same < 10; ) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const now = places();
          same = now === last ? same + 1 : 0;
          last = now;
        }
      }, selectors);
    };
    const press = async (selector: string): Promise<void> => {
      const box = await tab.locator(selector).first().boundingBox();
      if (box === null) throw new Error(`no ${selector}`);
      await tab.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    const fakeOf = async (): Promise<Fake> =>
      await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake as Fake);
    try {
      await tab.goto(`${origin}/?theme=studio-light&talk=lines`);
      await tab.locator('[data-voice-mode-start]').click();
      for (const each of [DEVICE, HEAR, RESUME, NOTE]) await tab.locator(each).waitFor({ state: 'visible' });
      for (const width of [1280, 390]) {
        await widthOf(width, DEVICE, HEAR, RESUME, NOTE);
        expect({ width, covered: await covered(DEVICE, HEAR, RESUME, NOTE) }).toEqual({ width, covered: [] });
        await press('[data-voice-mode-hear-reply]');
        await press('[data-voice-mode-resume]');
      }
      expect((await fakeOf()).pressed).toEqual(['hear', 'resume', 'hear', 'resume']);
      await press('[data-speaker-note-dismiss]');
      await tab.locator(NOTE).waitFor({ state: 'detached' });
      // The lock's question lies in the same place as its note.
      await tab.evaluate(() => (window as unknown as { __ask: () => void }).__ask());
      await tab.locator(ASK).waitFor({ state: 'visible' });
      for (const width of [390, 1280]) {
        await widthOf(width, DEVICE, HEAR, RESUME, ASK);
        expect({ width, covered: await covered(DEVICE, HEAR, RESUME, ASK) }).toEqual({ width, covered: [] });
      }
      await press('[data-speaker-answer]');
      await tab.locator(ASK).waitFor({ state: 'detached' });
      await press('[data-voice-mode-anyway]');
      await tab.waitForFunction(() =>
        (window as unknown as { __fake: Fake }).__fake.starts.some(start => start.includes('machine_anyway')),
      );
    } finally {
      await context.close();
    }
  });

  it("a reply is spoken by the machine's voice, and talking over it stops it and hushes the machine; Stop then ends it all (390, light)", async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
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
    const fakeOf = async (): Promise<Fake> =>
      (await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake)) as Fake;
    const overflow = async (): Promise<number> =>
      await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    try {
      await tab.goto(`${origin}/?theme=studio-light&talk=speaking&phone=1`);
      await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
      await tab.locator('[data-voice-mode-start]').click();
      await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
      await tab.evaluate(() => (window as unknown as { __read: () => void }).__read());
      // The reply was read before the stream opened: its line reaches the machine once it has, after the start record.
      await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.lines.length > 0);
      expect((await fakeOf()).lines).toEqual(['Let me check the build.']);
      expect(await overflow()).toBeLessThanOrEqual(0);
      // The detector judges speech against the room's own quietest level, so the room is heard quiet for a second first.
      await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.units >= 25);
      // And the reply's first sound must be scheduled: a person cannot talk over sound that has not started.
      await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.sounds > 0, undefined, {
        timeout: 30_000,
      });
      await tab.evaluate(() => {
        (window as unknown as { __loud: boolean }).__loud = true;
      });
      // Sound only PAUSES the reply in place: the machine is told nothing and the reply is still being read.
      await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.suspends >= 1);
      expect((await fakeOf()).hushes).toBe(0);
      expect(await tab.evaluate(() => (window as unknown as { __reading: () => string }).__reading())).toBe('reading');
      // The machine's words prove it was speech (two real words): now it is stopped and the machine is hushed.
      await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake.deliver?.('please change that'));
      await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.hushes === 1);
      expect(await tab.evaluate(() => (window as unknown as { __reading: () => string }).__reading())).toBe('stopped');
      // The person's own stop tells the machine where their ears were: line 0, and some of its sound had played.
      const { cuts } = await fakeOf();
      expect(cuts).toHaveLength(1);
      expect(cuts[0]?.id).toBe(0);
      // "Some of its sound had played" needs a running audio clock; a headless Chromium with no audio output keeps it at 0.
      if ((await fakeOf()).clock > 0) expect(cuts[0]?.samples).toBeGreaterThan(0);
      expect(await overflow()).toBeLessThanOrEqual(0);
      // A second reply, then Stop: the stream is told and the voice stops with it.
      await tab.evaluate(() => (window as unknown as { __read: () => void }).__read());
      await tab.locator('[data-voice-mode-start]').click();
      await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'detached' });
      expect(await tab.evaluate(() => (window as unknown as { __reading: () => string }).__reading())).not.toBe(
        'reading',
      );
      // And the machine and the microphone are really let go: the stream is closed and the microphone stopped, once each.
      const ended = await fakeOf();
      expect({ closed: ended.closed.length, micStopped: ended.micStopped }).toEqual({ closed: 1, micStopped: 1 });
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
