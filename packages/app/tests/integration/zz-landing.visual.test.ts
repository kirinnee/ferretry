/**
 * SCRATCH (throwaway, never for the product): the landing-page pictures of the REAL app in the look a fresh browser starts on
 * (Paint with Watercolour), over MADE-UP data (`fixtures/zz-landing-scene.tsx`; no daemon, no network, nothing from a real
 * machine). Each picture shows something happening; nothing in it is drawn by hand.
 *
 *   FY_LANDING_SHOTS_DIR=<dir>   keeps `<name>-<desktop|phone>-<light|dark>.png`
 *                                 phone 330x714 at 2x (660x1428) · desktop 1280x800 at 2x (2560x1600)
 *
 * The only things faked are the machine (an in-page transport), the dev server's log bytes, the page inside the remote
 * browser pane (a made-up docs page, drawn by this browser to a JPEG) and, for the voice picture, the microphone (a made-up
 * sound source in place of a device).
 */
import { describe, it, setDefaultTimeout } from 'bun:test';
import type { Browser, Page } from 'playwright-core';
import { settled, sharedChromium, visualScene, waitFor, type VisualRun } from '../support/browser/index.ts';
import { DEV_SERVER_ID, PAGE } from './fixtures/zz-landing-panes.ts';
import { DOCS_PAGE_HTML } from './fixtures/zz-landing-page.ts';

setDefaultTimeout(240_000);

const scene = visualScene({ entry: 'fixtures/zz-landing-scene.tsx', from: import.meta.dir, shots: 'LANDING' });

const PHONE = { width: 330, height: 714 } as const;
const DESKTOP = { width: 1280, height: 800 } as const;
type Mode = 'light' | 'dark';
type Shape = 'phone' | 'desktop';

/** A made-up microphone: a noisy sound source whose loudness rises and falls like speech, in place of a device. */
const FAKE_MIC = `(() => {
  const make = () => {
    const ctx = new AudioContext();
    const dest = ctx.createMediaStreamDestination();
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 700;
    band.Q.value = 0.6;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    noise.connect(band);
    band.connect(gain);
    gain.connect(dest);
    noise.start();
    const speech = t => 0.1 + 0.55 * Math.max(0, Math.sin(t * 6.1)) * (0.55 + 0.45 * Math.sin(t * 1.7));
    setInterval(() => gain.gain.setTargetAtTime(speech(ctx.currentTime), ctx.currentTime, 0.04), 40);
    void ctx.resume();
    return dest.stream;
  };
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => make();
})();`;

interface Drive {
  readonly sockets: () => string[];
  readonly unanswered: () => string[];
  readonly termSize: (id: string) => { readonly cols: number; readonly rows: number } | null;
  readonly devServerLog: (id: string) => string;
  readonly browserFrame: (pageId: string, jpegBase64: string, quarters?: number) => string;
  readonly pageViewport: () => { width: number; height: number; scale?: number };
}
const snapOf = (page: Page, termId = '') =>
  page.evaluate(id => {
    const fy = (window as unknown as { __fy: Drive }).__fy;
    return { sockets: fy.sockets(), unanswered: fy.unanswered(), termSize: id === '' ? null : fy.termSize(id), pageViewport: fy.pageViewport() };
  }, termId);
type Snap = Awaited<ReturnType<typeof snapOf>>;

/** What the page says about itself, for the log: the look it wears, its size, anything drawn over it, its first words. */
const look = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    const squash = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alert"], [aria-modal="true"]')].map(
      element => `${element.tagName.toLowerCase()}: ${squash(element.textContent).slice(0, 160)}`,
    );
    return {
      axes: [root.dataset.style, root.dataset.palette, root.dataset.mode, root.dataset.theme],
      viewport: [window.innerWidth, window.innerHeight],
      scroll: [root.scrollWidth, root.scrollHeight],
      paper: getComputedStyle(root).getPropertyValue('--bg').trim(),
      dialogs,
      text: squash(document.body.textContent).slice(0, 700),
    };
  });

/** Opens one page of the app in the look asked and waits until it has drawn and stopped moving. */
const open = async (page: Page, run: VisualRun, path: string, mode: Mode, ready: string): Promise<void> => {
  await run.goto(`${path}${path.includes('?') ? '&' : '?'}mode=${mode}`);
  await page.waitForSelector(ready, { timeout: 90_000 });
  await settled(page, { within: 30_000 });
};

/** Keeps the picture and writes what the page says about itself to the log. */
const shot = async (page: Page, run: VisualRun, name: string): Promise<void> => {
  await settled(page, { within: 8_000 }).catch((error: unknown) => console.log(`SETTLE ${name}: ${String(error).slice(0, 400)}`));
  const fy = await snapOf(page);
  const info = await look(page);
  const report = { ...info, unanswered: fy.unanswered, sockets: fy.sockets, errors: run.errors };
  console.log(`PIC ${name}: ${JSON.stringify(report)}`);
  await run.shot(page, name);
};

/** Waits until the page's own drive hook says `what`. */
const until = (page: Page, what: string, read: (snap: Snap) => boolean, within = 40_000, termId = ''): Promise<void> =>
  waitFor(
    async () => (read(await snapOf(page, termId)) ? true : undefined),
    what,
    { within, pollMs: 200, evidence: async () => (await snapOf(page)).sockets.join(' | ') },
  );

const streamOpen = (part: string) => (snap: Snap): boolean => snap.sockets.some(line => line.startsWith('o ') && line.includes(part));

/** The made-up docs page, drawn by this browser at the size the pane's viewer asked the machine for. */
const docsJpeg = async (browser: Browser, width: number, height: number, scale: number): Promise<string> => {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  try {
    const tab = await context.newPage();
    await tab.setContent(DOCS_PAGE_HTML, { waitUntil: 'load' });
    await tab.evaluate(() => document.fonts.ready);
    return Buffer.from(await tab.screenshot({ type: 'jpeg', quality: 90 })).toString('base64');
  } finally {
    await context.close();
  }
};

/** Opens mika's chat with its side column showing (a desk opens the column first; a phone shows panels as chips). */
const mika = async (page: Page, run: VisualRun, mode: Mode, shape: Shape, extra = ''): Promise<void> => {
  await open(page, run, `/d/ws/ferrets/mika/chat${extra}`, mode, '[data-composer-send], [data-phone-tab-row] [role="tab"], [data-side-toggle]');
  if (shape === 'desktop') {
    const shown = await page.locator('[data-ferret-side] [role="tablist"]').first().isVisible().catch(() => false);
    if (!shown) await page.locator('[data-side-toggle]').click();
    await page.waitForSelector('[data-ferret-side] [role="tablist"]', { timeout: 30_000 });
  }
};

/** The tab (a desk's side row or a phone's chip row) whose name matches. */
const tab = (page: Page, shape: Shape, name: RegExp) =>
  page.locator(shape === 'desktop' ? '[data-ferret-side] [role="tab"]' : '[data-phone-tab-row] [role="tab"]').filter({ hasText: name });

const showTerminal = async (page: Page, run: VisualRun, mode: Mode, shape: Shape): Promise<void> => {
  await mika(page, run, mode, shape, '?terms=1');
  await tab(page, shape, /dev server/).click();
  await until(page, 'the terminal to say its size', snap => snap.termSize !== null, 40_000, DEV_SERVER_ID);
  const size = (await snapOf(page, DEV_SERVER_ID)).termSize;
  console.log(`TERMINAL ${shape}: ${JSON.stringify(size)}`);
  await page.waitForSelector('.xterm', { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(1_500);
  const logText = await page.evaluate(id => (window as unknown as { __fy: { devServerLog: (id: string) => string } }).__fy.devServerLog(id), DEV_SERVER_ID);
  console.log("TERMWRITE " + (await page.evaluate(([id, text]) => (window as unknown as { __fy: { terminalWrite: (id: string, text: string) => string } }).__fy.terminalWrite(id as string, text as string), [DEV_SERVER_ID, logText])));
  // The terminal draws its rows on its own clock; give it a moment to put the log on screen.
  await page.waitForTimeout(1_200);
};

const showBrowser = async (page: Page, run: VisualRun, mode: Mode, shape: Shape, browser: Browser): Promise<void> => {
  await mika(page, run, mode, shape, '?terms=1&pages=1');
  await tab(page, shape, /Rate limits|Harbor/).click();
  await until(page, 'the browser stream to open', streamOpen('/browser/stream'));
  // The screen says the size it wants for the page; the machine keeps it (as a real one does).
  await until(page, 'the page size the viewer asked for', snap => snap.pageViewport.width !== 720 || snap.pageViewport.height !== 900, 20_000).catch(
    (error: unknown) => console.log(`VIEWPORT ${shape}: no size asked (${String(error).slice(0, 160)})`),
  );
  const viewport = (await snapOf(page)).pageViewport;
  const scale = viewport.scale ?? 2;
  console.log(`VIEWPORT ${shape}: ${JSON.stringify(viewport)}`);
  const jpeg = await docsJpeg(browser, viewport.width, viewport.height, scale);
  const answered = await page.evaluate(
    ({ id, jpeg, quarters }) => (window as unknown as { __fy: Drive }).__fy.browserFrame(id, jpeg, quarters),
    { id: PAGE.id, jpeg, quarters: Math.round(scale * 4) },
  );
  console.log(`FRAME ${shape}: ${answered}`);
  await page.waitForFunction(
    () => [...document.querySelectorAll('img')].some(image => (image as HTMLImageElement).naturalWidth > 400),
    undefined,
  ).catch(() => console.log("FRAME: no img wider than 400 found; taking the picture anyway"));
  await page.waitForTimeout(1_500);
  await page.waitForTimeout(500);
};

type Picture = { readonly name: string; readonly shapes: readonly Shape[]; readonly show: (page: Page, run: VisualRun, mode: Mode, shape: Shape, browser: Browser) => Promise<void> };

const PICTURES: readonly Picture[] = [
  {
    name: 'list',
    shapes: ['desktop', 'phone'],
    show: async (page, run, mode, shape) => {
      if (shape === 'desktop') {
        await open(page, run, '/d/ws/ferrets/theo/chat', mode, '[data-composer-send]');
        await page.addStyleTag({ content: '[data-side-toggle-count]{display:none !important}' });
        await page.getByText('Review: webhook').first().waitFor({ timeout: 30_000 });
        // The person is answering theo's question: a whole sentence, typed and not sent yet.
        await page.locator('.fy-composer-input-layer [contenteditable="true"], .fy-composer-input-layer textarea').first().click();
        await page.keyboard.type('Three retries, and log every give-up so we can see who hits it.');
      } else await open(page, run, '/d/ws/ferrets', mode, '[data-sbar-session]');
    },
  },
  {
    name: 'voice',
    shapes: ['phone'],
    show: async (page, run, mode, shape) => {
      await page.context().addInitScript(FAKE_MIC);
      await open(page, run, '/d/ws/ferrets/mika/chat?terms=0', mode, '[data-composer-send]');
      await page.locator('[data-voice-mode-start]').click();
      await page.waitForSelector('[data-voice-mode-controls]', { timeout: 30_000 });
      await until(page, 'the voice stream to open', streamOpen('/v1/voice/stream'), 8_000).catch((error: unknown) => console.log('VOICE: no stream ' + String(error).slice(0, 200)));
      await page.waitForTimeout(900);
      await page.evaluate(
        text =>
          (window as unknown as { __voice: { hearing: (text: string) => void } }).__voice.hearing(text),
        'Also add a test for two keys sharing one bucket',
      );
      // The waveform keeps about three seconds of sound: let it fill.
      await page.waitForTimeout(3_600);
    },
  },
  { name: 'cross', shapes: ['desktop', 'phone'], show: async (page, run, mode) => {
    await open(page, run, '/d/ws/ferrets/kai/chat?terms=0', mode, '[data-composer-send]');
    await page.getByText('Sent to').first().waitFor({ timeout: 30_000 });
  } },
  { name: 'browser', shapes: ['desktop', 'phone'], show: async (page, run, mode, shape, browser) => {
    await showBrowser(page, run, mode, shape, browser);
  } },
  { name: 'terminal', shapes: ['desktop', 'phone'], show: async (page, run, mode, shape) => {
    await showTerminal(page, run, mode, shape);
  } },
  {
    name: 'reliable',
    shapes: ['phone'],
    show: async (page, run, mode) => {
      await open(page, run, '/d/ws/ferrets/mika/chat?terms=0', mode, '[data-composer-send]');
      await page.locator('[data-phone-new-tab]').click();
      await page.locator('[data-context-menu] [role="menuitem"]').filter({ hasText: /^Queue$/ }).click();
      await page.getByText('Inbox', { exact: true }).waitFor({ timeout: 30_000 });
    },
  },
  { name: 'plugins', shapes: ['desktop', 'phone'], show: async (page, run, mode) => {
    await open(page, run, '/d/ws/find?list=mine', mode, 'text=pr-babysitter');
  } },
  { name: 'insights', shapes: ['desktop', 'phone'], show: async (page, run, mode) => {
    await open(page, run, '/d/ws/insights', mode, '[data-fold-toggle]');
  } },
  {
    name: 'passkey',
    shapes: ['phone'],
    show: async (page, run, mode) => {
      await open(page, run, '/d/ws/ferrets/mika/chat?terms=0&unlock=1', mode, '[data-passkey-bar]');
      // The unlock sheet opens by itself; when this build only shows the bar, its Unlock button opens the sheet.
      await page
        .getByText('with your passkey')
        .first()
        .waitFor({ timeout: 8_000 })
        .catch(async () => {
          await page.locator('[data-passkey-bar-press]').click();
          await page.getByText('with your passkey').first().waitFor({ timeout: 20_000 });
        });
      await page.waitForTimeout(600);
    },
  },
  { name: 'done', shapes: ['desktop', 'phone'], show: async (page, run, mode) => {
    await open(page, run, '/d/ws/ferrets/mika/chat?terms=0&done=1', mode, '[data-composer-send]');
    await page.getByText('Rate limiting added, tests pass').first().waitFor({ timeout: 30_000 });
  } },
];

describe('landing pictures', () => {
  for (const picture of PICTURES)
    for (const shape of picture.shapes)
      for (const mode of ['light', 'dark'] as const)
        it(`${picture.name} ${shape} ${mode}`, async () => {
          const browser = await sharedChromium();
          await scene.open(
            { ...(shape === 'phone' ? PHONE : DESKTOP), scheme: mode },
            async (page, run) => {
              page.setDefaultTimeout(30_000);
              await picture.show(page, run, mode, shape, browser);
              await shot(page, run, `${picture.name}-${shape}-${mode}`);
            },
            { context: { deviceScaleFactor: 2, locale: 'en-US', timezoneId: 'America/Los_Angeles', permissions: ['microphone'] } },
          );
        });
});
