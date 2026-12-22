import { expect, it } from 'bun:test';
import { chromium, type CDPSession, type Page } from 'playwright-core';
import { readPairingScreen } from '../../../daemon/target/lib/pairing-screen.ts';
import type { InputCdpSession } from '../../../daemon/target/lib/fields.ts';
import { BrowserCapture } from '../../../daemon/worker/capture/index.ts';

async function withCapture(work: (page: Page, session: CDPSession, capture: BrowserCapture) => Promise<void>) {
  const browser = await chromium.launch({
    executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
    headless: true,
    args: ['--no-sandbox', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => route.abort());
    const page = await context.newPage();
    await page.setContent('<!doctype html><input id="field" type="text">');
    const sessions = new Map<Page, CDPSession>();
    const capture = new BrowserCapture(
      async target => {
        let session = sessions.get(target);
        if (!session) {
          session = await context.newCDPSession(target);
          sessions.set(target, session);
        }
        return session;
      },
      async () => {
        throw new Error('a stale native frame must be withheld');
      },
      // The worker's own bound: a page that cannot be frozen, measured and drawn in time is withheld.
      work =>
        Promise.race([
          work,
          Bun.sleep(2_000).then(() => {
            throw new Error('the page did not answer in time');
          }),
        ]),
      () => Date.now(),
      milliseconds => Bun.sleep(milliseconds),
    );
    const session = await context.newCDPSession(page);
    sessions.set(page, session);
    await work(page, session, capture);
  } finally {
    await browser.close();
  }
}

it('withholds a rendered transient secret even after the field is cleared before receipt', async () => {
  await withCapture(async (page, session, capture) => {
    // Prime a clean scan before the transient state, as a preceding screencast frame would.
    await capture.frame(page, 'preceding-frame', Date.now() / 1000).catch(() => undefined);
    await page.evaluate(() => {
      const field = document.querySelector('input');
      if (!field) throw new Error('fixture field missing');
      field.type = 'password';
      field.value = 'synthetic-vault-transient-482913';
      field.type = 'text';
    });
    const image = await session.send('Page.captureScreenshot', { format: 'jpeg' });
    const renderedAt = Date.now() / 1000;
    await page.locator('input').fill('');
    // The later selector scan is clean, but cannot authorize these earlier rendered pixels: the field WAS a password, so the page is guarded
    // now, and what may be sent is the guard's own later picture or nothing.
    const answer = await capture.frame(page, image.data, renderedAt).catch(() => 'withheld');
    expect(answer === image.data).toBe(false);
    expect(capture.paintsOwnPixels(page)).toBe(true);
  });
}, 15_000);

it('primes before the first real screencast frame of a static clean page', async () => {
  await withCapture(async (page, session, capture) => {
    // Chrome stamps a frame with its own render clock, which on a loaded runner can precede the moment the prime scan
    // completed. The guard withholds such a frame by design (capture/frame-window.ts) and the worker's CastRearm restarts
    // the cast — stop, prime, start — until one passes. The test models that same bounded restart: it asserts the primed
    // static page yields an accepted native frame within the re-arm budget, not that attempt one always wins the race.
    const MAX_ATTEMPTS = 8;
    for (let attempt = 1; ; attempt++) {
      await capture.prepareFrames(page);
      const first = new Promise<{ data: string; sessionId: number; metadata: { timestamp?: number } }>(resolve => {
        session.once('Page.screencastFrame', resolve);
      });
      await session.send('Page.startScreencast', { format: 'jpeg', quality: 50 });
      const event = await first;
      try {
        expect(await capture.frame(page, event.data, event.metadata.timestamp)).toBe(event.data);
        return;
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS) throw error;
      } finally {
        await session.send('Page.screencastFrameAck', { sessionId: event.sessionId });
        await session.send('Page.stopScreencast');
      }
    }
  });
}, 15_000);

for (const read of [false, true]) {
  it(`sees a field that is a password for a moment ${read ? "after something else read the page's document over the page's own session" : 'on a page nothing else reads'}`, async () => {
    await withCapture(async (page, session, capture) => {
      await capture.prepareFrames(page);
      await Bun.sleep(100);
      expect(await capture.frame(page, 'before', Date.now() / 1000)).toBe('before');
      // Every description of a page starts with this read. Chrome's DOM.getDocument makes its session forget every element it reported on.
      if (read)
        expect(await readPairingScreen(session as unknown as InputCdpSession)).toEqual({ marked: false, seen: 0 });
      await page.evaluate(() => {
        const field = document.querySelector('input');
        if (!field) throw new Error('fixture field missing');
        field.type = 'password';
        field.type = 'text';
      });
      // Long enough after it that no date margin covers the picture: only the events of the flip can tell
      await Bun.sleep(150);
      const answer = await capture.frame(page, 'after', Date.now() / 1000).catch(() => 'withheld');
      expect({ answer: answer === 'after' ? 'SENT' : 'not sent', guarded: capture.paintsOwnPixels(page) }).toEqual({
        answer: 'not sent',
        guarded: true,
      });
    });
  }, 15_000);
}
