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
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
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

interface Fake {
  starts: string[];
  units: number;
  closed: unknown[];
  micStopped: number;
  micMuted: boolean;
  loudUnits: number;
  loudWhileMuted: number;
  reads: number;
  lines: string[];
  hushes: number;
  cuts: ({ id: number; samples: number } | null)[];
  sent: string[];
  sounds: number;
  clock: number;
  entries: { ferretId: string; session: string }[];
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
  for (const viewport of VIEWPORTS) {
    for (const theme of ['studio-light', 'studio-dark'] as const) {
      const open = async (talk: string, reducedMotion = false) => {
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
        await tab.goto(`${origin}/?theme=${theme}&talk=${talk}&phone=${viewport.phone ? 1 : 0}`);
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
       * ON THE PHONE the box is two lines, never four: line 1 is [start buttons][field][Send] with Send to the RIGHT of the field and
       * level with it, and the voice controls are line 2, under both (review of #3290: a field that took a whole line orphaned Send).
       */
      const oneLineThenControls = async (tab: Tab) => {
        const field = await tab.locator('.fy-composer-input-layer').boundingBox();
        const send = await tab.getByLabel('Send').boundingBox();
        const attach = await tab.getByLabel('Attach').boundingBox();
        const group = await tab.locator('[data-voice-mode-controls]').boundingBox();
        const composer = await tab.locator('[data-fake-composer]').boundingBox();
        if (!field || !send || !attach || !group || !composer) throw new Error('composer parts are not drawn');
        // One line: Send overlaps the field's height, and sits to its right; the start buttons sit to its left.
        expect(send.y).toBeLessThan(field.y + field.height);
        expect(field.y).toBeLessThan(send.y + send.height);
        expect(send.x).toBeGreaterThanOrEqual(field.x + field.width - 0.5);
        expect(attach.x + attach.width).toBeLessThanOrEqual(field.x + 0.5);
        expect(field.width).toBeGreaterThan(150);
        // The voice controls are the second line, under the field and Send.
        expect(group.y).toBeGreaterThanOrEqual(Math.max(field.y + field.height, send.y + send.height) - 0.5);
        // Two lines, not four: the whole box is shorter than the field, Send and the group stacked with more between.
        expect(composer.height).toBeLessThanOrEqual(field.height + group.height + 40);
      };
      /** The composer row stays inside the screen, and every voice control is a 44 px target. */
      const fits = async (tab: Tab) => {
        expect(await overflow(tab)).toBeLessThanOrEqual(0);
        const row = await tab.locator('[data-fake-composer]').boundingBox();
        expect((row?.x ?? -1) + (row?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 0.5);
        if (viewport.phone) await oneLineThenControls(tab);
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
            class: 'a',
            purpose: 'chat',
            ferretId: 'ferret-1',
            session: expect.stringMatching(/^vm-[0-9a-f-]{36}$/u),
            reply: 'machine',
            // the person's pause choice (Settings › Voice mode), quick unless they picked another
            style: 'quick',
          });
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.units > 0);
          for (const [selector, name] of [
            ['[data-voice-mode-mic-mute]', 'Mute microphone'],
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
          await tab.waitForTimeout(300);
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
          await tab.waitForTimeout(400);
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
          await tab.waitForTimeout(400);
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
          await tab.waitForTimeout(600);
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

      it(`a machine without speech leaves the composer and offers to install it (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('notinstalled');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          const notice = tab.locator('[data-voice-mode-notice]');
          await notice.waitFor({ state: 'visible' });
          expect(await notice.innerText()).toContain('Studio Mac has no speech installed');
          const install = tab.locator('[data-voice-install]');
          expect(await install.innerText()).toContain('Install speech (699 MB) on Studio Mac');
          expect((await install.boundingBox())?.height).toBeGreaterThanOrEqual(44);
          expect(await tab.locator('[data-fake-composer]').isVisible()).toBe(true);
          expect((await fakeOf(tab)).starts).toEqual([]);
          expect(await overflow(tab)).toBeLessThanOrEqual(0);
        } finally {
          await context.close();
        }
      });

      it(`a machine lost mid-chat hands over to the phone's engine, says why in one line, and the controls and the loop carry on (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('lost');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          const banner = tab.locator('[data-voice-mode-banner]');
          await banner.waitFor({ state: 'visible' });
          expect(await banner.innerText()).toContain('Lost Studio Mac');
          expect(await banner.innerText()).toContain("this phone's own speech");
          expect(await tab.locator('[data-voice-mode-notice]').count()).toBe(0);
          expect(await tab.locator('[data-fake-composer]').isVisible()).toBe(true);
          expect((await fakeOf(tab)).micStopped).toBe(1);
          expect(await tab.locator('[data-voice-mode-controls]').isVisible()).toBe(true);
          expect(await tab.locator('[data-voice-mode-start]').getAttribute('aria-label')).toBe('Stop voice mode');
          await fits(tab);
          await shot(tab, 'phone');
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.sent.length > 0, undefined, {
            timeout: 15_000,
          });
          // The phone asks the machine to tell the ferret ONCE; what it sent to the ferret is the utterance alone.
          expect((await fakeOf(tab)).sent).toEqual(['(voice) Please check the build']);
          expect((await fakeOf(tab)).entries).toEqual([
            { ferretId: 'ferret-1', session: expect.stringMatching(/^vm-/u) },
          ]);
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'detached' });
          expect(await tab.getByLabel('Message').inputValue()).toBe('half a thought');
        } finally {
          await context.close();
        }
      });

      it(`a machine that cannot be reached starts voice mode on the phone with a banner (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('unreachable');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-banner]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-voice-mode-banner]').innerText()).toContain('cannot be reached');
          expect((await fakeOf(tab)).starts).toEqual([]);
          await fits(tab);
          await shot(tab, 'phone-unreachable');
        } finally {
          await context.close();
        }
      });

      it(`a slow link starts voice mode on the phone with its banner, and the speech-engine probe and the stream are never made (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('slow');
        try {
          await tab.locator('[data-voice-mode-start]').click();
          await tab.locator('[data-voice-mode-banner]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-voice-mode-banner]').innerText()).toContain(
            "Slow connection: using this phone's speech",
          );
          const fake = await fakeOf(tab);
          expect(fake.starts).toEqual([]);
          expect(fake.reads).toBe(0);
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
    }
  }
});
