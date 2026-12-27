/**
 * THE WORDS SAID ARE KEPT WHEN THE PAGE IS LEFT MID-TAKE, in the real signed app with a real sandbox daemon, at 390 px (a phone).
 *
 * The speech engine is a stand-in for the BROWSER's recognition that is SILENT WHILE IT HEARS (as the on-device engine is) and gives all its words
 * seconds after Stop. A dictation runs in a ferret's chat box; the person leaves the page (an in-app step) before the engine has answered; they come
 * back. Right: the microphone was closed when the page was left, the words stand in the box ONCE behind what was typed, nothing listens again.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);

let world: World;
let page: Page;

/** A recognition engine that shows nothing while it hears and answers 2 s after Stop with words numbered by the take (so a take's words can be told from an earlier one's); it counts what it was asked. */
const STAND_IN = `
(() => {
  const log = { starts: 0, stops: 0, aborts: 0 };
  window.__rec = log;
  class Recognition {
    constructor() { this.continuous = true; this.interimResults = true; this.lang = 'en-US'; }
    start() {
      log.starts += 1;
      // Numbered across reloads of the page (a full reload starts the counts again).
      this.take = Number(sessionStorage.getItem('take') || 0) + 1;
      sessionStorage.setItem('take', String(this.take));
      setTimeout(() => this.onstart && this.onstart(), 20);
    }
    stop() {
      log.stops += 1;
      setTimeout(() => {
        const result = { 0: { transcript: 'answer number ' + this.take, confidence: 0.9 }, isFinal: true, length: 1 };
        this.onresult && this.onresult({ resultIndex: 0, results: [result] });
        this.onend && this.onend();
      }, 2000);
    }
    abort() { log.aborts += 1; }
  }
  window.webkitSpeechRecognition = Recognition;
  delete window.SpeechRecognition;
  localStorage.setItem('fy:voice:stt-settings', JSON.stringify({ format: 1, enabled: true, engine: 'browser', afterDictation: 'review' }));
})();
`;

beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  ({ page } = await world.phone());
  await page.addInitScript(STAND_IN);
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});

afterAll(async () => {
  await world?.stop();
});

const counts = async (): Promise<{ starts: number; stops: number; aborts: number }> =>
  await page.evaluate(() => (window as unknown as { __rec: { starts: number; stops: number; aborts: number } }).__rec);

/** An in-app step to another address (the router listens to `popstate`), as a press on a link does. */
const step = async (to: string): Promise<void> => {
  await page.evaluate(path => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, to);
};

describe('a dictation left mid-take at 390 px', () => {
  test('the page is left before the silent engine answers: the microphone is closed at once, the words stand once behind the typed ones', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(chatUrl(world));
    const editor = page.locator('[data-live-editor]').first();
    await editor.waitFor({ timeout: 90_000 });
    await editor.click();
    await page.keyboard.type('typed before');

    // Begin a dictation in the box.
    await page.locator('button[aria-label="Dictate a message"]').first().click();
    await page.waitForFunction(() => (window as unknown as { __rec: { starts: number } }).__rec.starts === 1, null, {
      timeout: 30_000,
    });

    // Leave the page by an in-app step, before the engine has said a word.
    const away = `/d/${encodeURIComponent(world.daemonId)}`;
    await step(away);
    await page.waitForFunction(() => document.querySelector('[data-live-editor]') === null, null, { timeout: 30_000 });
    // The microphone is closed inside the leaving, not after the engine's seconds.
    const closed = await counts();
    expect(closed.stops).toBe(1);
    expect(closed.aborts).toBe(0);

    // The engine answers 2 s later, with the box gone.
    await new Promise(resolve => setTimeout(resolve, 3_000));

    // Back to the chat (the way back): the words stand once behind the typed ones.
    await step(chatUrl(world).replace(world.siteOrigin, ''));
    const back = page.locator('[data-live-editor]').first();
    await back.waitFor({ timeout: 90_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-live-editor]')?.textContent ?? '').includes('answer number 1'),
      null,
      { timeout: 30_000 },
    );
    const shown = (await back.textContent()) ?? '';
    expect(shown.split('answer number 1').length).toBe(2);
    expect(shown).toContain('typed before');
    // Nothing started to listen again.
    expect((await counts()).starts).toBe(1);
  });
});

describe('a dictation left while its words wait in the review box (390 px)', () => {
  test('Stop pressed, the engine answered, the review box open, the page is left: the words stand once behind the typed ones', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(chatUrl(world));
    const editor = page.locator('[data-live-editor]').first();
    await editor.waitFor({ timeout: 90_000 });
    // The words of the row before stand in this box after a full reload (they were kept); this row starts from an empty box.
    await page.waitForFunction(
      () => (document.querySelector('[data-live-editor]')?.textContent ?? '').includes('answer number 1'),
      null,
      { timeout: 30_000 },
    );
    await editor.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('typed in review');
    const before = (await counts()).starts;
    await page.locator('button[aria-label="Dictate a message"]').first().click();
    await page.waitForFunction(
      expected => (window as unknown as { __rec: { starts: number } }).__rec.starts === expected,
      before + 1,
      { timeout: 30_000 },
    );
    await page.locator('button[aria-label^="Stop recording"]').first().click();
    // The engine answers 2 s after Stop: the words wait to be read.
    await page.locator('textarea[aria-label^="Dictated text"]').waitFor({ timeout: 30_000 });
    await step(`/d/${encodeURIComponent(world.daemonId)}`);
    await page.waitForFunction(() => document.querySelector('[data-live-editor]') === null, null, { timeout: 30_000 });
    await step(chatUrl(world).replace(world.siteOrigin, ''));
    const back = page.locator('[data-live-editor]').first();
    await back.waitFor({ timeout: 90_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-live-editor]')?.textContent ?? '').includes('answer number 2'),
      null,
      { timeout: 30_000 },
    );
    const shown = (await back.textContent()) ?? '';
    expect(shown.split('answer number 2').length).toBe(2);
    expect(shown).toContain('typed in review');
    expect(shown).not.toContain('answer number 1');
  });
});
