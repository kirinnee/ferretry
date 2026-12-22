/**
 * SPEAKER LOCK on the page, in a real browser (`fixtures/speaker-lock-scene.tsx`), at 390 and 1280 px, light and dark: the lock's
 * mark, the dismissable "cannot run" note, the question's card (three 44 px buttons, a tap sends the answer and hides the
 * card), the not-sent chip, and Settings › Voice mode › Speaker lock. Nothing sticks out sideways.
 * Set `FY_SPEAKER_LOCK_SHOTS_DIR` to keep the pictures.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

/**
 * THE SAMPLE. The default run draws ONE phone-light and ONE desktop-dark cell (every STATE below runs in both); the nightly
 * grid (FY_VISUAL_GRID=full) draws every width in both schemes.
 */
type Sized = number | { readonly width: number } | { readonly viewport: { readonly width: number } };
const widthOf = (entry: Sized): number =>
  typeof entry === 'number' ? entry : 'width' in entry ? entry.width : entry.viewport.width;
const sampleGrid = (entries: readonly Sized[]) =>
  cells(entries.flatMap(entry => (['light', 'dark'] as const).map(scheme => ({ width: widthOf(entry), scheme }))));
const sampledEntries = <Entry extends Sized>(entries: readonly Entry[]): readonly Entry[] => {
  const picked = sampleGrid(entries);
  return entries.filter(entry => picked.some(cell => cell.width === widthOf(entry)));
};
const schemesAt = (entries: readonly Sized[], entry: Sized): readonly ('light' | 'dark')[] =>
  sampleGrid(entries)
    .filter(cell => cell.width === widthOf(entry))
    .map(cell => cell.scheme);
const asStudio = (schemes: readonly ('light' | 'dark')[]) => schemes.map(scheme => `studio-${scheme}` as const);

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SPEAKER_LOCK_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-speaker-lock-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/speaker-lock-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the speaker lock scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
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
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

interface Fake {
  starts: string[];
  answers: { t: string; ask: number; answer: string }[];
}
type Hear = (patch: Record<string, unknown>) => void;

describe('Speaker lock on the page', () => {
  for (const viewport of sampledEntries(VIEWPORTS)) {
    for (const theme of asStudio(schemesAt(VIEWPORTS, viewport))) {
      const open = async (view: 'panel' | 'settings') => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=${theme}&view=${view}`);
        if (view === 'panel') await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
        return { context, tab };
      };
      type Tab = Awaited<ReturnType<typeof open>>['tab'];
      const hear = async (tab: Tab, patch: Record<string, unknown>) => {
        await tab.evaluate(given => (window as unknown as { __hear: Hear }).__hear(given), {
          state: 'listening',
          turn: 0,
          ...patch,
        });
      };
      const fakeOf = async (tab: Tab) =>
        (await tab.evaluate(() => (window as unknown as { __fake: Fake }).__fake)) as Fake;
      const shot = async (tab: Tab, name: string) => {
        if (shotsDir === '') return;
        await settled(tab); // the bubble fades in over 120 ms: shoot it settled
        await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${name}.png`) });
      };
      const fits = async (tab: Tab) => {
        expect(
          await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBeLessThanOrEqual(0);
      };

      it(`the lock mark, the question card and a dropped turn’s chip (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('panel');
        try {
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.starts.length > 0);
          expect(JSON.parse((await fakeOf(tab)).starts[0] as string)).toMatchObject({ speaker: 'on' });
          // Nothing about the lock until the machine says something.
          expect(await tab.locator('.fy-speaker').count()).toBe(0);
          await hear(tab, { speaker: { lock: 'learning' } });
          await tab.locator('[data-speaker-mark="learning"]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-speaker-status]').textContent()).toBe('Learning your voice…');
          await shot(tab, 'learning');
          await hear(tab, { speaker: { lock: 'locked' } });
          await tab.locator('[data-speaker-mark="locked"]').waitFor({ state: 'visible' });
          expect(await tab.locator('[data-speaker-status]').textContent()).toBe('Locked to your voice');
          await shot(tab, 'locked');

          // Another voice: its words are a chip with the reason. Never a chat message.
          await hear(tab, {
            speaker: { lock: 'locked', verdict: 'other' },
            state: 'hearing',
            words: { turn: 0, rev: 1, offset: 0, total: 32, text: 'and tonight it will rain heavily', final: true },
          });
          await hear(tab, {
            speaker: { lock: 'locked' },
            turn: 1,
            last: { turn: 0, outcome: 'dropped', code: 'other_speaker' },
          });
          const bubble = tab.locator('.fy-voice-chip');
          await bubble.waitFor({ state: 'visible' });
          expect(await bubble.locator('.fy-voice-chip__why').textContent()).toBe('· not sent, another voice');
          expect(
            await bubble.locator('.fy-voice-chip__words').evaluate(node => getComputedStyle(node).textDecorationLine),
          ).toBe('line-through');
          await shot(tab, 'dropped');

          // The question: three answers, each a 44 px target, one tap answers and hides the card.
          await hear(tab, { speaker: { lock: 'locked', ask: 0 } });
          const card = tab.locator('[data-speaker-ask]');
          await card.waitFor({ state: 'visible' });
          expect(await card.locator('p').textContent()).toBe('Someone else is talking. Is that you?');
          const buttons = await card.locator('button').all();
          expect(await Promise.all(buttons.map(button => button.textContent()))).toEqual([
            "It's me",
            'Let them in',
            'Ignore them',
          ]);
          for (const button of buttons) {
            const box = await button.boundingBox();
            expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
            expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 0.5);
            expect(box?.x ?? 0).toBeGreaterThanOrEqual(-0.5);
          }
          await fits(tab);
          await shot(tab, 'ask');
          await tab.locator('[data-speaker-answer="ignore"]').click();
          await card.waitFor({ state: 'detached' });
          expect((await fakeOf(tab)).answers).toEqual([{ t: 'speaker', ask: 0, answer: 'ignore' }]);
          // The composer was never hidden.
          expect(await tab.getByLabel('Message').inputValue()).toBe('half a thought');
        } finally {
          await context.close();
        }
      });

      it(`a machine that cannot run the lock says so once, and the note can be dismissed (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('panel');
        try {
          await tab.waitForFunction(() => (window as unknown as { __fake: Fake }).__fake.starts.length > 0);
          await hear(tab, { speaker: { lock: 'unavailable' } });
          const note = tab.locator('[data-speaker-note]');
          await note.waitFor({ state: 'visible' });
          expect(await note.locator('span').textContent()).toBe(
            "Speaker lock can't run on this machine, so every voice is heard.",
          );
          const dismiss = await tab.locator('[data-speaker-note-dismiss]').boundingBox();
          expect(dismiss?.height ?? 0).toBeGreaterThanOrEqual(43.5);
          expect(dismiss?.width ?? 0).toBeGreaterThanOrEqual(43.5);
          await fits(tab);
          await shot(tab, 'unavailable');
          await tab.locator('[data-speaker-note-dismiss]').click();
          await note.waitFor({ state: 'detached' });
          await hear(tab, { speaker: { lock: 'unavailable' } });
          expect(await tab.locator('[data-speaker-note]').count()).toBe(0);
        } finally {
          await context.close();
        }
      });

      it(`Settings › Voice mode has a Speaker lock switch, on, with one line of help (${viewport.name}, ${theme})`, async () => {
        const { context, tab } = await open('settings');
        try {
          const row = tab.locator('[data-setting-id="voice-mode-speaker-lock"]');
          await row.waitFor({ state: 'visible' });
          expect(await row.textContent()).toContain('Speaker lock');
          expect(await row.textContent()).toContain('Only your voice is sent. Other voices, like a TV, are ignored.');
          expect(await row.locator('[role="switch"]').getAttribute('aria-checked')).toBe('true');
          await fits(tab);
          await shot(tab, 'settings');
          await row.locator('[role="switch"]').click();
          expect(await row.locator('[role="switch"]').getAttribute('aria-checked')).toBe('false');
        } finally {
          await context.close();
        }
      });
    }
  }
});
