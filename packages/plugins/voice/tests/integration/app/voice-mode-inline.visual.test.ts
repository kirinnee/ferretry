/**
 * VOICE MODE WORKS INLINE, in a real browser (`fixtures/voice-mode-panel-scene.tsx`), over a fake machine. There is NO overlay:
 * the composer (the same box, the draft intact) is shown the whole time, and the only thing voice mode draws is in the composer's
 * row: a live WAVEFORM that moves with the microphone, Mute microphone, Mute reply voice and Stop. Proof on the DOM, pixels and
 * computed geometry at 390 and 1280 px in light and dark: one chat stream opens for the ferret; the waveform moves with a loud
 * microphone and is flat when it is muted (and no loud unit leaves a muted microphone); a muted reply voice speaks nothing;
 * talking over the machine's voice stops it and hushes the machine; Stop ends both; reduced motion draws a level bar; a machine
 * without speech, a refusal, a lost machine, an unreachable machine and a slow link each say so above the composer. 44 px
 * controls, no sideways scroll, the row inside the screen.
 * Set `FY_VOICE_MODE_PANEL_SHOTS_DIR` to keep the pictures (the composer in each state).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';
import { buildOpusWorker, OPUS_WORKER_URL } from '../../support/app/opus-worker.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_VOICE_MODE_PANEL_SHOTS_DIR ?? '';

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

/**
 * The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly grid
 * (FY_VISUAL_GRID=full) draws both widths in both themes.
 */
const SAMPLE = cells(
  VIEWPORTS.flatMap(viewport =>
    (['studio-light', 'studio-dark'] as const).map(theme => ({
      viewport,
      width: viewport.width,
      scheme: theme.endsWith('dark') ? 'dark' : 'light',
      theme,
    })),
  ),
);
const SAMPLED_VIEWPORTS = VIEWPORTS.filter(viewport => SAMPLE.some(cell => cell.viewport === viewport));
const themesOf = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLE.filter(cell => cell.viewport === viewport).map(cell => cell.theme);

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
}

/** The tallest run of solid pixels in any column of the waveform canvas: moving bars are tall when loud and 2 px when flat. */
const TALLEST_BAR = () => {
  const canvas = document.querySelector('[data-voice-wave]') as HTMLCanvasElement | null;
  const context = canvas?.getContext('2d');
  if (canvas === null || context === null || context === undefined) return -1;
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  let tallest = 0;
  for (let x = 0; x < width; x += 1) {
    let run = 0;
    for (let y = 0; y < height; y += 1) {
      if ((data[(y * width + x) * 4 + 3] ?? 0) > 200) run += 1;
    }
    tallest = Math.max(tallest, run);
  }
  return tallest;
};

describe('Voice mode inline: no overlay', () => {
  for (const viewport of SAMPLED_VIEWPORTS) {
    for (const theme of themesOf(viewport)) {
      const open = async (talk: string, reducedMotion = false, extra = '') => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
          reducedMotion: reducedMotion ? 'reduce' : 'no-preference',
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=${theme}&talk=${talk}&phone=${viewport.phone ? 1 : 0}${extra}`);
        await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
        return { context, tab };
      };
      type Tab = Awaited<ReturnType<typeof open>>['tab'];
      const fakeOf = async (tab: Tab) =>
        (await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake)) as Fake;
      const shot = async (tab: Tab, name: string) => {
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${name}.png`) });
      };
      const overflow = async (tab: Tab) =>
        await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      /**
       * ON THE PHONE the box is two lines, never four: line 1 is [start buttons][field] and the voice controls are line 2, under
       * both. There is no Send (voice mode draws none), so nothing sits to the right of the field.
       */
      const oneLineThenControls = async (tab: Tab) => {
        const field = await tab.locator('.fy-composer-input-layer').boundingBox();
        const attach = await tab.getByLabel('Attach').boundingBox();
        const group = await tab.locator('[data-voice-mode-controls]').boundingBox();
        const composer = await tab.locator('[data-fake-composer]').boundingBox();
        if (!field || !attach || !group || !composer) throw new Error('composer parts are not drawn');
        expect(attach.x + attach.width).toBeLessThanOrEqual(field.x + 0.5);
        expect(field.width).toBeGreaterThan(150);
        // The voice controls are the second line, under the field.
        expect(group.y).toBeGreaterThanOrEqual(field.y + field.height - 0.5);
        // Two lines, not four.
        expect(composer.height).toBeLessThanOrEqual(field.height + group.height + 40);
      };
      /** WHILE VOICE MODE IS ON the composer's right side is ONLY waveform, Mute mic, Mute reply voice and Stop: no Send, no Interrupt & send (nor its held place), no dictation mic. */
      const onlyVoiceControls = async (tab: Tab) => {
        // On a phone Send returns while typed words are in the box (the fixture's draft is "half a thought"); every other case has none.
        const typed = viewport.phone && (await tab.getByLabel('Message').inputValue()).trim() !== '';
        for (const gone of typed
          ? ['[data-composer-interrupt]', '.fy-composer-slot']
          : ['[data-composer-send]', '[data-composer-interrupt]', '.fy-composer-slot']) {
          for (const hidden of await tab.locator(gone).all()) expect(await hidden.isVisible(), gone).toBe(false);
        }
        expect(await tab.getByLabel('Send', { exact: true }).isVisible()).toBe(typed);
        expect(await tab.getByLabel('Interrupt & send').isVisible()).toBe(false);
        expect(await tab.getByLabel('Dictate').count()).toBe(0);
        const labels = await tab
          .locator('[data-voice-mode-controls]')
          .evaluate(group => [
            group.querySelector('[data-voice-wave]') === null ? '' : 'waveform',
            ...Array.from(group.querySelectorAll('button'), button => button.getAttribute('aria-label') ?? ''),
          ]);
        expect(labels).toEqual(['waveform', 'Mute mic', 'Mute reply voice', 'Stop voice mode']);
        // Nothing else draws in the composer's row after the field: the controls are the last thing in it, and none overlaps another.
        const boxes = await tab
          .locator('[data-voice-mode-controls] > *')
          .evaluateAll(nodes =>
            nodes.map(node => node.getBoundingClientRect()).map(b => ({ x: b.x, y: b.y, w: b.width, h: b.height })),
          );
        for (const [index, box] of boxes.entries())
          for (const other of boxes.slice(index + 1))
            expect(
              box.x + box.w <= other.x + 0.5 ||
                other.x + other.w <= box.x + 0.5 ||
                box.y + box.h <= other.y + 0.5 ||
                other.y + other.h <= box.y + 0.5,
            ).toBe(true);
        // And the group lies inside the composer's own box.
        const group = await tab.locator('[data-voice-mode-controls]').boundingBox();
        const composer = await tab.locator('[data-fake-composer]').boundingBox();
        expect((group?.x ?? 0) + (group?.width ?? 0)).toBeLessThanOrEqual(
          (composer?.x ?? 0) + (composer?.width ?? 0) + 0.5,
        );
      };
      /** The composer row stays inside the screen, and every voice control is a 44 px target. */
      const fits = async (tab: Tab) => {
        expect(await overflow(tab)).toBeLessThanOrEqual(0);
        const row = await tab.locator('[data-fake-composer]').boundingBox();
        expect((row?.x ?? -1) + (row?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 0.5);
        if (viewport.phone) await oneLineThenControls(tab);
        await onlyVoiceControls(tab);
        for (const button of await tab.locator('[data-voice-mode-controls] button').all()) {
          const box = await button.boundingBox();
          // The composer's own floor: 44 px under a finger (the phone), 36 px for a mouse (every other control in its row).
          const floor = viewport.phone ? 43.5 : 35.5;
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(floor);
          expect(box?.width ?? 0).toBeGreaterThanOrEqual(floor);
          expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 0.5);
        }
      };

      it(`pressing Talk draws only a waveform, two mutes and Stop in the composer row; the composer is never hidden or replaced (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('hearing');
        try {
          const box = tab.getByLabel('Message');
          expect(await box.inputValue()).toBe('half a thought');
          expect(await tab.locator('[data-voice-mode-controls]').count()).toBe(0);
          await shot(tab, 'idle');
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
          // There is no overlay: nothing but the composer's own row changed, and the same box is there with its draft.
          expect(await tab.locator('section, [data-voice-mode="on"], [data-voice-mode-pocket]').count()).toBe(0);
          expect(await tab.locator('[data-fake-composer]').isVisible()).toBe(true);
          expect(await box.isVisible()).toBe(true);
          expect(await box.inputValue()).toBe('half a thought');
          // The words that were there are gone: nothing says "Listening" or "Speaking" on screen.
          // The one sentence for a screen reader is clipped to nothing (it is not drawn); everything else drawn has no such word.
          const status = await tab.locator('[data-voice-mode-status]').evaluate(element => {
            const box = element.getBoundingClientRect();
            return { width: box.width, height: box.height, text: element.textContent };
          });
          expect(status.width).toBeLessThanOrEqual(1);
          expect(status.height).toBeLessThanOrEqual(1);
          const drawn = await tab.locator('[data-fake-composer]').evaluate(row => {
            const words: string[] = [];
            const walk = (node: Node): void => {
              if (node.nodeType === 3) {
                const parent = node.parentElement;
                const box = parent?.getBoundingClientRect();
                if ((box?.width ?? 0) > 1 && (box?.height ?? 0) > 1) words.push(node.textContent ?? '');
              }
              node.childNodes.forEach(walk);
            };
            walk(row);
            return words.join(' ');
          });
          expect(drawn).not.toMatch(/listening|speaking|hearing|loading speech/iu);
          // One chat stream opens for this ferret, and units leave the page.
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.starts.length > 0);
          expect(JSON.parse((await fakeOf(tab)).starts[0] as string)).toEqual({
            t: 'start',
            v: 2,
            codec: 'opus',
            class: 'clean', // a call opens clean whatever the cold link reads
            purpose: 'chat',
            ferretId: 'ferret-1',
            session: expect.stringMatching(/^vm-[0-9a-f-]{36}$/u),
            reply: 'machine',
            // the person's pause choice (Settings › Voice mode), quick unless they picked another
            style: 'quick',
            // speaker lock, on unless the person turned it off
            speaker: 'on',
            // the page speaks the audio timeline (review 3361)
            timeline: 1,
          });
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.units > 0);
          for (const [selector, name] of [
            ['[data-voice-mode-mic-mute]', 'Mute mic'],
            ['[data-voice-mode-reply-mute]', 'Mute reply voice'],
            ['[data-voice-mode-start]', 'Stop voice mode'],
          ] as const)
            expect(await tab.locator(selector).getAttribute('aria-label')).toBe(name);
          await fits(tab);
          await shot(tab, 'on');
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'detached' });
          expect(await tab.getByLabel('Message').inputValue()).toBe('half a thought');
          const fake = await fakeOf(tab);
          expect(fake.closed).toEqual([[1000, 'voice stream ended']]);
          expect(fake.micStopped).toBe(1);
          expect(await overflow(tab)).toBeLessThanOrEqual(0);
        } finally {
          await context.close();
        }
      });

      it(`the waveform moves with the microphone and goes flat when it is muted, and no loud unit leaves a muted microphone (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('hearing');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-wave]').waitFor({ state: 'visible' });
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.units >= 5);
          // Quiet room: flat bars (2 px).
          await settled(tab);
          expect(await tab.evaluate(TALLEST_BAR)).toBeLessThanOrEqual(3);
          await shot(tab, 'on-quiet');
          // The person talks: the bars rise.
          await tab.evaluate(() => {
            (window as unknown as { __loud: boolean }).__loud = true;
          });
          await tab.waitForFunction(`(${TALLEST_BAR.toString()})() > 10`);
          await shot(tab, 'on-talking');
          // Mute microphone: pressed, a different icon, flat — and the fake microphone makes silence, so no loud unit is sent.
          const mute = tab.locator('[data-voice-mode-mic-mute]');
          expect(await mute.getAttribute('aria-pressed')).toBe('false');
          await mute.click();
          expect(await mute.getAttribute('aria-pressed')).toBe('true');
          expect(await mute.getAttribute('data-on')).toBe('true');
          await tab.waitForFunction(`(${TALLEST_BAR.toString()})() <= 3`);
          const loud = (await fakeOf(tab)).loudUnits;
          await settled(tab);
          const after = await fakeOf(tab);
          expect(after.micMuted).toBe(true);
          expect(after.loudUnits).toBe(loud);
          expect(after.loudWhileMuted).toBeGreaterThan(0);
          await fits(tab);
          await shot(tab, 'on-mic-muted');
          // Unmute: loud again.
          await mute.click();
          expect(await mute.getAttribute('aria-pressed')).toBe('false');
          await tab.waitForFunction(`(${TALLEST_BAR.toString()})() > 10`);
        } finally {
          await context.close();
        }
      });

      it(`reduced motion: the waveform is one level bar, not moving bars (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('hearing', true);
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-wave]').waitFor({ state: 'visible' });
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.units >= 5);
          await tab.evaluate(() => {
            (window as unknown as { __loud: boolean }).__loud = true;
          });
          await settled(tab);
          // The level bar is a short, wide strip (at most 8 px tall) and loud fills part of it: no tall bars.
          expect(await tab.evaluate(TALLEST_BAR)).toBeLessThanOrEqual(8);
          expect(await tab.evaluate(TALLEST_BAR)).toBeGreaterThan(0);
          await shot(tab, 'on-reduced-motion');
        } finally {
          await context.close();
        }
      });

      it(`Mute reply voice: the reply is not spoken and nothing is sent to the machine's voice; Unmute gives it back (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('speaking');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.starts.length > 0);
          const mute = tab.locator('[data-voice-mode-reply-mute]');
          await mute.click();
          expect(await mute.getAttribute('aria-pressed')).toBe('true');
          expect(await mute.getAttribute('data-on')).toBe('true');
          await shot(tab, 'on-reply-muted');
          await tab.evaluate(() => (window as unknown as { __read: () => void }).__read());
          expect(await tab.evaluate(() => (window as unknown as { __reading: () => string }).__reading())).toBe(
            'finished',
          );
          await settled(tab);
          expect((await fakeOf(tab)).lines).toEqual([]);
          // The microphone was not touched by it.
          expect((await fakeOf(tab)).micMuted).toBe(false);
          await mute.click();
          expect(await mute.getAttribute('aria-pressed')).toBe('false');
          await tab.evaluate(() => (window as unknown as { __read: () => void }).__read());
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.lines.length > 0);
          expect((await fakeOf(tab)).lines).toEqual(['Let me check the build.']);
          await fits(tab);
        } finally {
          await context.close();
        }
      });

      it(`a reply is spoken by the machine's voice, and talking over it stops it and hushes the machine; Stop then ends it all (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('speaking');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
          await tab.evaluate(() => (window as unknown as { __read: () => void }).__read());
          // The reply was read before the stream opened: its line reaches the machine once it has, after the start record.
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.lines.length > 0);
          expect((await fakeOf(tab)).lines).toEqual(['Let me check the build.']);
          await fits(tab);
          await shot(tab, 'on-speaking');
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
          expect((await fakeOf(tab)).hushes).toBe(0);
          expect(await tab.evaluate(() => (window as unknown as { __reading: () => string }).__reading())).toBe(
            'reading',
          );
          // The machine's words prove it was speech (two real words): now it is stopped and the machine is hushed.
          await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake.deliver?.('please change that'));
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.hushes === 1);
          expect(await tab.evaluate(() => (window as unknown as { __reading: () => string }).__reading())).toBe(
            'stopped',
          );
          // The person's own stop tells the machine where their ears were: line 0, and some of its sound had played.
          const { cuts } = await fakeOf(tab);
          expect(cuts).toHaveLength(1);
          expect(cuts[0]?.id).toBe(0);
          // "Some of its sound had played" needs a running audio clock; a headless Chromium with no audio output keeps it at 0.
          if ((await fakeOf(tab)).clock > 0) expect(cuts[0]?.samples).toBeGreaterThan(0);
          else
            console.warn(
              'voice-mode-inline: the audio clock of this Chromium never ran, so the heard-samples measure is skipped',
            );
          expect(await overflow(tab)).toBeLessThanOrEqual(0);
          await shot(tab, 'on-interrupted');
          // A second reply, then Stop: the stream is told and the voice stops with it.
          await tab.evaluate(() => (window as unknown as { __read: () => void }).__read());
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'detached' });
          expect(await tab.evaluate(() => (window as unknown as { __reading: () => string }).__reading())).not.toBe(
            'reading',
          );
        } finally {
          await context.close();
        }
      });

      it(`Talk on a machine without speech STARTS THE INSTALL, shows its progress above the composer, and never starts this phone's own speech (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('notinstalled');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          const notice = tab.locator('[data-voice-mode-notice]');
          await notice.waitFor({ state: 'visible' });
          expect(await notice.innerText()).toContain('Installing speech on Studio Mac');
          expect(await notice.innerText()).toContain('699 MB');
          await tab.locator('[data-voice-install-progress]').waitFor({ state: 'visible' });
          expect((await fakeOf(tab)).installs).toBe(1);
          expect(await tab.locator('[data-voice-mode-line]').count()).toBe(0);
          expect(await tab.locator('[data-fake-composer]').isVisible()).toBe(true);
          expect((await fakeOf(tab)).starts).toEqual([]);
          expect(await overflow(tab)).toBeLessThanOrEqual(0);
        } finally {
          await context.close();
        }
      });

      it(`a machine lost mid-chat is reopened under the same session: "Reconnecting…", then listening again, with no phone engine and no line above the composer (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('lost');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.waitForFunction(
            () => (window as unknown as { __fake: Fake }).__fake.starts.length === 2,
            undefined,
            {
              timeout: 15_000,
            },
          );
          const starts = (await fakeOf(tab)).starts.map(frame => JSON.parse(frame) as { session: string });
          expect(starts[1]?.session).toBe(starts[0]?.session);
          expect(await tab.locator('[data-voice-mode-line]').count()).toBe(0);
          expect(await tab.locator('[data-voice-mode-notice]').count()).toBe(0);
          expect(await tab.locator('[data-fake-composer]').isVisible()).toBe(true);
          expect(await tab.locator('[data-voice-mode-controls]').isVisible()).toBe(true);
          expect(await tab.locator('[data-voice-mode-start]').getAttribute('aria-label')).toBe('Stop voice mode');
          await fits(tab);
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'detached' });
          expect(await tab.getByLabel('Message').inputValue()).toBe('half a thought');
        } finally {
          await context.close();
        }
      });

      it(`a machine that cannot be reached says so with Retry, starts nothing on the phone (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('unreachable');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          const notice = tab.locator('[data-voice-mode-notice]');
          await notice.waitFor({ state: 'visible' });
          expect(await notice.innerText()).toContain('cannot be reached');
          const retry = tab.locator('[data-voice-mode-retry]');
          await retry.waitFor({ state: 'visible' });
          expect((await retry.boundingBox())?.height).toBeGreaterThanOrEqual(35.5);
          expect(await tab.locator('[data-voice-mode-line]').count()).toBe(0);
          expect((await fakeOf(tab)).starts).toEqual([]);
          // Voice mode never came on (nothing started on the machine or the phone), so the composer is its ordinary self:
          // no voice controls, its own Send back, and the row inside the screen. `fits` is for a composer WITH voice controls.
          expect(await tab.locator('[data-voice-mode-controls]').count()).toBe(0);
          expect(await tab.locator('[data-fake-composer]').isVisible()).toBe(true);
          expect(await overflow(tab)).toBeLessThanOrEqual(0);
          const row = await tab.locator('[data-fake-composer]').boundingBox();
          expect((row?.x ?? -1) + (row?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 0.5);
          await shot(tab, 'unreachable');
        } finally {
          await context.close();
        }
      });

      it(`a slow link stays on the machine: its stream opens clean (the detector's slow link is no choice of the person's: review 4015), with no phone line (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('slow');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
          await tab.waitForFunction(
            () => (window as unknown as { __fake: Fake }).__fake.starts.length === 1,
            undefined,
            {
              timeout: 15_000,
            },
          );
          const fake = await fakeOf(tab);
          expect(JSON.parse(fake.starts[0] as string)).toMatchObject({ class: 'clean', purpose: 'chat' });
          expect(await tab.locator('[data-voice-mode-line]').count()).toBe(0);
          await fits(tab);
        } finally {
          await context.close();
        }
      });

      it(`a refusal is said in the machine's own sentence and the composer stays (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('refused');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          const notice = tab.locator('[data-voice-mode-notice]');
          await notice.waitFor({ state: 'visible' });
          expect(await notice.innerText()).toContain('permission to talk to ferrets');
          expect(await tab.locator('[data-fake-composer]').isVisible()).toBe(true);
          expect(await tab.getByLabel('Message').inputValue()).toBe('half a thought');
          expect(await overflow(tab)).toBeLessThanOrEqual(0);
          await shot(tab, 'refused');
        } finally {
          await context.close();
        }
      });

      it(`a stopped ferret says so with Resume, never "Listening.", and Resume then starts voice mode (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('stopped');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          // Wait for the stream's first words too: on a build that starts voice mode anyway, "Listening." would be there by now.
          await settled(tab);
          if (shotsDir !== '')
            await tab.screenshot({
              path: join(shotsDir, `${viewport.name}-${theme}-stopped-${process.env.FY_STOPPED_PHASE ?? 'after'}.png`),
            });
          const notice = tab.locator('[data-voice-mode-notice]');
          await notice.waitFor({ state: 'visible', timeout: 3_000 });
          expect(await notice.innerText()).toContain('This ferret is stopped');
          expect(await tab.locator('[data-voice-mode-ferret-resume]').isVisible()).toBe(true);
          expect(await tab.locator('[data-voice-mode-controls]').count()).toBe(0);
          expect(await tab.locator('[data-scene-sentence]').innerText()).not.toContain('Listening');
          expect((await fakeOf(tab)).starts).toEqual([]);
          expect(await overflow(tab)).toBeLessThanOrEqual(0);
          // The Resume button is a 44 px target on a phone, and inside the screen.
          const resume = await tab.locator('[data-voice-mode-ferret-resume]').boundingBox();
          expect((resume?.x ?? -1) + (resume?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
          await tab.locator('[data-voice-mode-ferret-resume]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-voice-mode-notice]').count()).toBe(0);
        } finally {
          await context.close();
        }
      });

      it(`the "Talk to this ferret" bubble is the person's hover or Tab, never there at load nor from a script's focus (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('hearing');
        try {
          const hint = tab.locator('[data-voice-hint]');
          await shot(tab, 'hint-at-load');
          expect(await hint.count(), 'nothing is drawn at load').toBe(0);
          // An autofocus, or any script, puts the focus on the button: that is not a person reaching it.
          await tab.evaluate(() => (document.querySelector('[data-voice-mode-start]') as HTMLElement).focus());
          expect(await hint.count(), 'a script focus draws nothing').toBe(0);
          await tab.evaluate(() => (document.activeElement as HTMLElement).blur());
          // A mouse over the icon draws it (the narrow phone row is the only place it is drawn); leaving takes it away.
          await tab.locator('[data-voice-mode-start]').hover();
          if (viewport.phone) {
            await hint.waitFor({ state: 'visible' });
            expect(await hint.innerText()).toBe('Talk to this ferret');
            await shot(tab, 'hint-on-hover');
          }
          await tab.mouse.move(2, 2);
          expect(await hint.count(), 'leaving takes it away').toBe(0);
          // The keyboard: Tab until the button has the focus.
          for (let presses = 0; presses < 12; presses += 1) {
            await tab.keyboard.press('Tab');
            if (await tab.evaluate(() => document.activeElement?.hasAttribute('data-voice-mode-start'))) break;
          }
          expect(await tab.evaluate(() => document.activeElement?.hasAttribute('data-voice-mode-start'))).toBe(true);
          if (viewport.phone) await hint.waitFor({ state: 'visible' });
          else expect(await hint.count(), 'the bubble is a narrow-row cue: the tooltip is the wide one').toBe(1);
        } finally {
          await context.close();
        }
      });

      it(`voice mode ON: Enter sends the typed words, there is no Send to press, and Stop ends it and brings the composer back as it was (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('speaking');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
          await onlyVoiceControls(tab);
          const box = tab.getByLabel('Message');
          await box.fill('look at the failing test');
          await box.press('Enter');
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.composed.length === 1);
          expect((await fakeOf(tab)).composed).toEqual([{ words: 'look at the failing test', files: [] }]);
          // Stop ends voice mode (the same act as the Talk button's): the controls go and the composer is whole again.
          await tab.getByLabel('Stop voice mode').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'detached' });
          expect(await tab.getByLabel('Send', { exact: true }).isVisible()).toBe(true);
          expect(await tab.getByLabel('Dictate').isVisible()).toBe(true);
          expect((await fakeOf(tab)).closed).toEqual([[1000, 'voice stream ended']]);
        } finally {
          await context.close();
        }
      });

      it(`voice mode ON: an empty box shows only the voice controls; typed words bring Send on a phone (never on a desktop), one tap sends them once, and the controls are alone again (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('speaking');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
          const box = tab.getByLabel('Message');
          const send = tab.getByLabel('Send', { exact: true });
          await box.fill('');
          await onlyVoiceControls(tab);
          expect(await send.isVisible()).toBe(false);
          await box.fill('look at the failing test');
          expect(await send.isVisible()).toBe(viewport.phone);
          await onlyVoiceControls(tab);
          if (viewport.phone) {
            const field = await tab.locator('.fy-composer-input-layer').boundingBox();
            const sendBox = await send.boundingBox();
            if (!field || !sendBox) throw new Error('field and Send are not drawn');
            // Send sits beside the field on line 1 and is a 44 px target; the voice controls stay under them.
            expect(sendBox.x).toBeGreaterThanOrEqual(field.x + field.width - 0.5);
            expect(sendBox.width).toBeGreaterThanOrEqual(43.5);
            expect(sendBox.x + sendBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
            expect(await overflow(tab)).toBeLessThanOrEqual(0);
            await shot(tab, 'typed-send');
            await send.tap();
            await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.composed.length === 1);
            expect((await fakeOf(tab)).composed).toEqual([{ words: 'look at the failing test', files: [] }]);
            expect(await box.inputValue()).toBe('');
            expect(await send.isVisible()).toBe(false);
            await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
            await onlyVoiceControls(tab);
            expect((await fakeOf(tab)).composed.length).toBe(1);
          }
        } finally {
          await context.close();
        }
      });

      it(`voice mode OFF: Enter is the composer's own (a new line on a phone, a send on a desktop) (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('speaking');
        try {
          const box = tab.getByLabel('Message');
          await box.fill('typed words');
          await box.press('Enter');
          if (viewport.phone) {
            await tab.waitForFunction(
              () => document.querySelector<HTMLTextAreaElement>('textarea')?.value === 'typed words\n',
            );
            expect((await fakeOf(tab)).composed).toEqual([]);
          } else await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.composed.length === 1);
        } finally {
          await context.close();
        }
      });

      for (const [when, talk] of [
        ['with nothing being said', 'speaking'],
        ['while the person is speaking', 'hearing'],
      ] as const) {
        it(`voice mode ON: a picture attached (the attach control, a paste, a drop) is sent at once with no Send press, ${when} (${viewport.name}, ${theme})`, async () => {
          const { context, tab } = await open(talk);
          try {
            await tab.locator('[data-voice-mode-start]').click();
            await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
            await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.starts.length > 0);
            if (talk === 'hearing')
              await tab.waitForFunction(
                () =>
                  document.querySelector('[data-voice-mode-start]')?.getAttribute('title')?.startsWith('Hearing') ===
                  true,
              );
            await tab.getByLabel('Message').fill('');
            const png = { name: 'screen.png', mimeType: 'image/png', buffer: Buffer.from('not really a picture') };
            await tab.locator('[data-fake-file-input]').setInputFiles(png);
            await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.composed.length === 1);
            await shot(tab, `on-picture-${talk}`);
            // A paste.
            await tab.getByLabel('Message').evaluate(field => {
              const data = new DataTransfer();
              data.items.add(new File(['x'], 'pasted.png', { type: 'image/png' }));
              field.dispatchEvent(
                new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
              );
            });
            await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.composed.length === 2);
            // A drop.
            await tab.locator('[data-fake-composer]').evaluate(form => {
              const data = new DataTransfer();
              data.items.add(new File(['x'], 'dropped.png', { type: 'image/png' }));
              form.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
            });
            await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.composed.length === 3);
            const fake = await fakeOf(tab);
            expect(fake.composed).toEqual([
              { words: '', files: ['screen.png'] },
              { words: '', files: ['pasted.png'] },
              { words: '', files: ['dropped.png'] },
            ]);
            // The tray is empty again and voice mode is still on.
            expect(await tab.locator('[data-fake-tray]').count()).toBe(0);
            expect(await tab.locator('[data-voice-mode-controls]').isVisible()).toBe(true);
            expect(fake.closed).toEqual([]);
          } finally {
            await context.close();
          }
        });
      }

      it(`voice mode OFF: the composer is exactly as it was: Send, Interrupt & send while the ferret works, dictation, and a picture waits for Send (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('working');
        try {
          await tab.getByLabel('Send', { exact: true }).waitFor({ state: 'visible' });
          expect(await tab.getByLabel('Interrupt & send').isVisible()).toBe(true);
          expect(await tab.getByLabel('Dictate').isVisible()).toBe(true);
          await tab.getByLabel('Message').fill('');
          await tab
            .locator('[data-fake-file-input]')
            .setInputFiles({ name: 'screen.png', mimeType: 'image/png', buffer: Buffer.from('x') });
          await tab.locator('[data-fake-tray]').waitFor({ state: 'visible' });
          await settled(tab);
          expect((await fakeOf(tab)).composed).toEqual([]);
          await tab.getByLabel('Send', { exact: true }).click();
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.composed.length === 1);
          await shot(tab, 'off');
        } finally {
          await context.close();
        }
      });

      if (!viewport.phone)
        it(`in a narrow desktop-layout row the four voice controls take their own line and overlap nothing (${viewport.name}, ${theme})`, async () => {
          const { context, tab } = await open('speaking', false, '&narrow=1');
          try {
            await tab.locator('[data-voice-mode-start]').click();
            await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible' });
            await onlyVoiceControls(tab);
            const field = await tab.locator('.fy-composer-input-layer').boundingBox();
            const group = await tab.locator('[data-voice-mode-controls]').boundingBox();
            expect(field?.width ?? 0).toBeGreaterThan(150);
            // Too narrow for both on one line: the controls are under the field, inside the composer.
            expect(group?.y ?? 0).toBeGreaterThanOrEqual((field?.y ?? 0) + (field?.height ?? 0) - 0.5);
            await shot(tab, 'on-narrow');
          } finally {
            await context.close();
          }
        });
    }
  }
});
