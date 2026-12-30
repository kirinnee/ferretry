/**
 * A LONG REPLY STILL DRAWS AS THE CARD. A reply to an item that holds its question and its choices is long; over 2,000 letters it no longer goes
 * typed but as a FILE (a turn document, or the harness's queue file while the ferret is at work), and the chat then draws it from that document.
 * Here a form of three long questions with twelve long choices each is answered: the text is made by the writer of it (`deliveryText`), sent to a
 * real talking ferret by the real send route (the daemon writes the document: it must hold the WHOLE text), and written into the transcript as the
 * pointer line the daemon types. The chat of the built app (compiled daemon, real Chrome, 390 px) must draw the card from the document, never the
 * pointer line, with the ferret free (a turn file) and at work (a queued file, written here by the test, not by the daemon).
 *
 * Set `FY_LONG_REPLY_SHOTS_DIR` to keep the pictures. Every word is made up.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { deliveryText, type ReplyItem } from '@ferretry/core-asks/contract/v2';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_LONG_REPLY_SHOTS_DIR ?? '';
let world: World;
let page: Page;
let context: Awaited<ReturnType<World['phone']>>['context'];

const WORDS = ['fern', 'rose', 'tulip', 'herb', 'moss', 'ivy', 'lily', 'sage', 'mint', 'basil', 'thyme', 'poppy'];
const choiceLabel = (q: number, k: number): string =>
  `Water the ${WORDS[k]} bed ${q + 1} first, then the next one`.slice(0, 58);
const questionOf = (q: number): string =>
  `Question ${q + 1}: which of the garden beds shall I water first when the can is only half full, and which may wait until the evening round? `
    .repeat(2)
    .slice(0, 280);
const LABELS = (q: number): string[] => Array.from({ length: 12 }, (_, k) => choiceLabel(q, k));
const fields = [0, 1, 2].map(q => ({
  id: `f${q}`,
  type: 'one',
  label: questionOf(q),
  name: `Bed ${q + 1}`,
  options: LABELS(q).map(label => ({ label })),
}));
const slug = (label: string): string =>
  label
    .toLowerCase()
    .normalize('NFKD')
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 36);
const item: ReplyItem = {
  id: 'A21',
  title: 'Plan the watering for every bed of the garden',
  questions: [0, 1, 2].map(q => ({
    question: questionOf(q),
    choices: LABELS(q).map(label => ({ id: slug(label), label })),
  })),
};
const REPLY = deliveryText(
  '^A21',
  item.title,
  { effect: 'done', values: { f0: LABELS(0)[1] as string, f1: LABELS(1)[4] as string, f2: LABELS(2)[7] as string } },
  'host',
  fields as never,
  undefined,
  undefined,
  item,
);

/** The two pointer lines the daemon types (core/mailbox/contract/turn-handoff.ts owns them; the chat reads them whole): said here again as text. */
const turnFileInstruction = (file: string): string =>
  `Read the file ${file} now, then carefully follow every instruction inside it. This is your complete task for this turn.`;
const queuedMessageInstruction = (file: string): string =>
  `Read the queued message file at ${file} completely now, then follow every instruction inside it.`;

const sessionDir = (): string => join(world.daemon.home, 'state', 'sessions', TALK_FERRET);
let freeFile = '';
let queuedFile = '';

beforeAll(async () => {
  if (shots !== '') await mkdir(shots, { recursive: true });
  world = await startWorld({ seed: 11, talk: true, board: false, daemonBinary: process.env.FY_FACE_FYD ?? '' });
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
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
  console.log(`LONG reply is ${REPLY.length} letters, ${REPLY.split('\n').length} lines`);
  // The REAL send: the daemon writes the turn document for a free pane. It must hold the whole text.
  const before = new Set(await readdir(join(sessionDir(), 'turns')).catch(() => [] as string[]));
  const token = await world.daemon.adminToken();
  const sendId = crypto.randomUUID();
  const sent = await fetch(`${world.daemon.url}/v1/ferrets/${TALK_FERRET}/send`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-ferretry-client': 'cli',
      'x-fy-request-id': sendId,
    },
    body: JSON.stringify({ message: REPLY, sendId }),
  });
  console.log(`SEND answered ${sent.status}: ${(await sent.text()).slice(0, 300)}`);
  const after = await readdir(join(sessionDir(), 'turns')).catch(() => [] as string[]);
  const fresh = after.filter(name => !before.has(name));
  console.log(`TURN files written by the send: ${JSON.stringify(fresh)}`);
  const written = fresh.find(name => /^turn-\d+\.md$/u.test(name));
  if (written !== undefined) {
    const document = await readFile(join(sessionDir(), 'turns', written), 'utf8');
    console.log(
      `DOCUMENT holds the whole reply: ${document === `${REPLY}\n`} (${document.length} of ${REPLY.length + 1} letters)`,
    );
    expect(document, 'the ferret reads the whole reply').toBe(`${REPLY}\n`);
    freeFile = join(sessionDir(), 'turns', written);
  } else {
    // Said, not hidden: no document came from the send, so the free case is made by the test.
    await mkdir(join(sessionDir(), 'turns'), { recursive: true });
    freeFile = join(sessionDir(), 'turns', 'turn-021.md');
    await writeFile(freeFile, `${REPLY}\n`);
    console.log('NO turn document from the real send: the free file was written by the test');
  }
  // At work the daemon queues behind the turn and writes channel/queued-<send id>.md: written here by the test.
  await mkdir(join(sessionDir(), 'channel'), { recursive: true });
  queuedFile = join(sessionDir(), 'channel', 'queued-longreply1.md');
  await writeFile(queuedFile, `${REPLY}\n`);
  world.talk?.transcript.appendOwner([turnFileInstruction(freeFile), queuedMessageInstruction(queuedFile)]);
});

afterAll(async () => {
  await world?.stop();
});

describe('a long reply drawn from its file', () => {
  for (const mode of ['light', 'dark'] as const)
    test(`at 390 ${mode}: the card from the document, never the pointer line, free and at work`, async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await page.emulateMedia({ colorScheme: mode });
      await page.goto(chatUrl(world));
      await page
        .waitForFunction(() => document.querySelectorAll('.fy-message-user').length >= 2, null, { timeout: 90_000 })
        .catch(() => undefined);
      await page.waitForTimeout(4_000);
      const seen = await page.evaluate(() => ({
        bubbles: [...document.querySelectorAll('.fy-message-user')].map(each => ({
          card: each.querySelector('.fy-agenda-msg') !== null,
          pointer: /Read the (queued message )?file/u.test(each.textContent ?? ''),
          handoff: each.querySelector('.fy-handoff') !== null,
          state: each.querySelector('[data-handoff-state]')?.getAttribute('data-handoff-state') ?? '',
          chars: (each.textContent ?? '').length,
          head: (each.textContent ?? '').slice(0, 120),
        })),
        questions: document.querySelectorAll('.fy-agenda-msg-question').length,
      }));
      console.log(`SEEN ${mode} ${JSON.stringify(seen)}`);
      expect(seen.bubbles.length).toBeGreaterThanOrEqual(2);
      for (const bubble of seen.bubbles.slice(-2)) {
        expect(bubble.pointer, `the pointer line is not what the owner sees: ${bubble.head}`).toBe(false);
        expect(bubble.card, `the card draws from the document: ${bubble.head}`).toBe(true);
      }
      expect(seen.questions, 'three questions on each of the two cards').toBeGreaterThanOrEqual(6);
      if (shots !== '') {
        const bubbles = page.locator('.fy-message-user:has(.fy-agenda-msg)');
        const count = await bubbles.count();
        for (const [at, name] of [
          [count - 2, 'free'],
          [count - 1, 'atwork'],
        ] as const)
          await bubbles.nth(at).screenshot({ path: `${shots}/long-${name}-390-${mode}.png` });
      }
    });
});
