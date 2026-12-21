/**
 * THE CHAT ROWS (F8056/F8057, PR 1): what a person sees when they SEND to a ferret and when the ferret WRITES, on a slow link.
 *
 *   6a tap → the sent words are on screen        6b time they were NOT on screen after first showing, tap → ledger tick
 *   6c receipt words seen, in order; the daemon holds the message once      6d tap → the box is empty
 *   6c′ a blackout BEFORE the tap: the first receipt words, then the words after the signal is back, the daemon holds it once
 *   7a ferret writes a line → shown on the phone (200 B, 4 KB, 40 KB)       7b bytes per reply, and per 20-record turn
 *   7c a 30 s blackout mid-turn: every record written meanwhile shown after the restore, bytes re-sent against bytes missed
 *
 * Each run is a FRESH page over a conversation whose tail is the same size every time (`padTail`): the tail the phone reads is
 * the last 200 events, so what an earlier run wrote must not decide what this run costs. A run that cannot be measured is
 * recorded with its reason, never left blank. Every number is measured; none is estimated.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { loadCapMs } from './cap.ts';
import { goneTime, labelSequence, type SendSamples, watchPage } from './chat-probe.ts';
import { describeRoutes, routeBytes } from './phases.ts';
import { prepareKeeper, screenText } from './phone.ts';
import { emptyCell } from './results.ts';
import { TALK_FERRET, wordsOf } from './talk.ts';
import type { World } from './world.ts';

export type Mutable = ReturnType<typeof emptyCell>;
export type Out = Record<string, Mutable>;
export const cell = (table: Out, key: string, kind: Mutable['kind']): Mutable => (table[key] ??= emptyCell(kind));

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

interface ChatOptions {
  readonly runs: number;
  readonly blackoutMs: number;
  readonly log: (line: string) => void;
}

export interface Chat {
  readonly world: World;
  readonly context: BrowserContext;
  readonly options: ChatOptions;
}

/** The least a chat may take: a box that runs other agents has a busy first second (the cold open's 30 s floor was cut off by it once). */
const CHAT_FLOOR_MS = 60_000;
/** How many events the phone's tail holds, and how big each filler event is: the tail every run starts from. */
const TAIL_EVENTS = 200;
const TAIL_EVENT_BYTES = 450;
/** The tail's own bytes are not zero-cost to produce: a run waits this long for the daemon to have it. */
const TAIL_PROOF_MS = 15_000;

/**
 * How long the chat PAGE may take to open and be usable: the cold open's cap (the page's own code and the session reads ride the
 * same shaped links), derived from the link and never picked by hand. Setup, not a row: the rows start once the page is up (its own
 * time is the `chatOpen` cells).
 */
export const openCapMs = (world: World): number => Math.max(CHAT_FLOOR_MS, loadCapMs(world.siteShaper.profile()));

/** How long a send may take to settle and a line to show: the same cap as the open, derived from the link (a send that settles later than the page could open is not a measurement). */
const chatCapMs = (world: World): number => openCapMs(world);

export const chatUrl = (world: World): string =>
  `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${TALK_FERRET}/chat`;

export const talkOf = (world: World): NonNullable<World['talk']> => {
  if (world.talk === undefined) throw new Error('the talking ferret is not running in this world');
  return world.talk;
};

export const shortId = (): string => Math.random().toString(36).slice(2, 8);

/**
 * Brings the conversation to a known shape: the last `TAIL_EVENTS` events are filler of one size, ending in a marker the page
 * must show to count as loaded. Returns the marker and what the daemon serves as that tail (the bytes the phone reads).
 */
export const padTail = async (
  world: World,
  tag: string,
): Promise<{ readonly marker: string; readonly tailBytes: number }> => {
  const { transcript } = talkOf(world);
  const marker = `READY-${tag}-${shortId()}`;
  const filler = Array.from({ length: TAIL_EVENTS }, (_, index) =>
    wordsOf(TAIL_EVENT_BYTES, `Earlier line ${index + 1}.`, `end ${index + 1}`),
  );
  transcript.append([...filler, `${marker} the ferret is waiting for you`]);
  const deadline = performance.now() + TAIL_PROOF_MS;
  for (;;) {
    const page = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
    if (page.status === 200 && page.text.includes(marker)) return { marker, tailBytes: Buffer.byteLength(page.text) };
    if (performance.now() > deadline) throw new Error('the daemon did not serve the padded tail in time');
    await sleep(250);
  }
};

interface Opened {
  readonly ok: boolean;
  readonly reason: string;
}

/**
 * A fresh chat page, loaded when the marker is on screen. `typeReady`: also proves the composer lives, as a person does by
 * typing: a letter makes Send light up, then the box is emptied again (a page still reading its session has Send off).
 */
export const openChat = async (
  world: World,
  context: BrowserContext,
  marker: string,
  capMs: number,
  typeReady: boolean,
): Promise<{ readonly page: Page; readonly opened: Opened; readonly ms: number }> => {
  const page = await context.newPage();
  page.setDefaultTimeout(capMs);
  const started = performance.now();
  try {
    await page.goto(chatUrl(world), { waitUntil: 'commit', timeout: capMs });
    await page.waitForFunction(text => (document.body?.innerText ?? '').includes(text), marker, {
      timeout: Math.max(1000, capMs - (performance.now() - started)),
      polling: 100,
    });
    if (typeReady) {
      // A person whose first key was lost (the editor was still starting) types again: a letter, a beat, and again, until Send lights up.
      const editor = page.locator('[data-live-editor]').first();
      const deadline = started + capMs;
      for (let lit = false; !lit; ) {
        // Only an EMPTY box is typed into again: a letter that is there is waiting for the page (on a slow link Send lights up a few
        // round trips after the key), and typing over it would start that wait again.
        if (((await editor.textContent()) ?? '').trim() === '')
          await editor.fill('.', { timeout: Math.max(1000, deadline - performance.now()) });
        lit = await page
          .waitForFunction(
            () => !(document.querySelector('[data-composer-send]') as HTMLButtonElement | null)?.disabled,
            null,
            {
              timeout: Math.min(5000, Math.max(500, deadline - performance.now())),
              polling: 100,
            },
          )
          .then(() => true)
          .catch(() => false);
        if (!lit && performance.now() > deadline) throw new Error('Timeout: Send never lit up');
      }
      await editor.fill('');
      await sleep(1000);
    }
    return { page, opened: { ok: true, reason: '' }, ms: performance.now() - started };
  } catch (error) {
    const said = await screenText(page);
    const drawn = await page
      .evaluate(
        text =>
          `${document.body?.innerText.includes(text) === true ? 'marker drawn' : 'marker not drawn'}; ${document.querySelectorAll('[data-transcript-kind]').length} messages drawn`,
        marker,
      )
      .catch(() => 'page unreadable');
    const why = String(error instanceof Error ? error.message : error)
      .split('\n')[0]
      ?.includes('Timeout')
      ? 'timed out'
      : String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 80);
    return {
      page,
      ms: performance.now() - started,
      opened: {
        ok: false,
        reason: `the chat did not open in ${Math.round(capMs / 1000)} s (the cold-open cap of this link) (${why}; ${drawn}; page said: "${said}")`,
      },
    };
  }
};

/** Pushes the same failure into every named cell. */
export const failAll = (out: Out, keys: readonly (readonly [string, Mutable['kind']])[], reason: string): void => {
  for (const [key, kind] of keys) cell(out, key, kind).failures.push(reason);
};

/** How many messages the daemon's send ledger holds with these words. */
const heldTimes = async (world: World, token: string): Promise<number> => {
  const answer = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/sends`);
  if (answer.status !== 200) return -1;
  const sends = (JSON.parse(answer.text) as { sends: { message: string }[] }).sends;
  return sends.filter(send => send.message.includes(token)).length;
};

/** One second after a tap: the Send button's words, whether the box still holds the words, and any status line about sending, saving or the connection. */
const screenAfterTap = (page: Page): Promise<string> =>
  page
    .evaluate(() => {
      const button = document.querySelector('[data-composer-send]');
      const editor = document.querySelector('[data-live-editor]');
      const held = editor !== null && !editor.hasAttribute('data-empty') && (editor.textContent ?? '').trim() !== '';
      const said = [...document.querySelectorAll('[role=status],[role=alert]')]
        .map(node => (node.textContent ?? '').replace(/\s+/g, ' ').trim())
        .filter(text => text !== '' && /send|sav|queue|connect|offline|wait|device/i.test(text))
        .slice(0, 3)
        .map(text => text.slice(0, 80));
      return `button "${button?.getAttribute('aria-label') ?? 'none'}"; box ${held ? 'still holds the words' : 'empty'}; status lines: ${said.length === 0 ? 'none' : said.join(' | ')}`;
    })
    .catch(() => 'screen unreadable');

const timeline = (labels: readonly { at: number; label: string }[]): string =>
  labels.map(entry => `${Math.round(entry.at)} ms ${entry.label}`).join(' | ') || 'none';

const reportOf = (page: Page): Promise<SendSamples & { frames: { at: number; shown: boolean }[] }> =>
  page.evaluate(() => (window as unknown as { __fyRig: { report(): never } }).__fyRig.report());

const SEND_KEYS = [
  ['sendShown', 'ms'],
  ['sendGone', 'ms'],
  ['sendSettle', 'ms'],
  ['sendDelivered', 'ms'],
  ['sendLabels', 'text'],
  ['sendDaemon', 'text'],
  ['sendBoxEmpty', 'ms'],
] as const;

/** Types the words and taps Send, as a person does: the last key, a short beat, the tap. */
const typeAndTap = async (page: Page, words: string): Promise<number> => {
  await page.locator('[data-live-editor]').first().fill(words);
  await sleep(150);
  await page.locator('[data-composer-send]').click();
  return performance.now();
};

/** 6a–6d on a link as it is. */
export const sendRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world, options } = chat;
  const cap = chatCapMs(world);
  const profileName = world.siteShaper.profile().name;
  for (let run = 1; run <= options.runs; run += 1) {
    await prepareKeeper(world, chat.context, 'current');
    const { marker, tailBytes } = await padTail(world, `send-${profileName}-${run}`);
    cell(out, 'tailBytes', 'bytes').values.push(tailBytes);
    const { page, opened, ms: openedMs } = await openChat(world, chat.context, marker, openCapMs(world), true);
    if (opened.ok) cell(out, 'chatOpen', 'ms').values.push(openedMs);
    else cell(out, 'chatOpen', 'ms').failures.push(opened.reason);
    try {
      if (!opened.ok) {
        failAll(out, SEND_KEYS, opened.reason);
        options.log(`chat send run ${run}: failed ${opened.reason}`);
        continue;
      }
      const token = `SEND-${profileName}-${run}-${shortId()}`;
      await watchPage(page, token, cap, true);
      await typeAndTap(page, `Please ship ${token} when ready`);
      await page
        .waitForFunction(() => (window as unknown as { __fyRig: { done(): boolean } }).__fyRig.done(), null, {
          timeout: cap + 5000,
          polling: 100,
        })
        .catch(() => undefined);
      const report = await reportOf(page);
      if (report.shownAt === undefined) {
        failAll(out, SEND_KEYS, `the sent words never reached the screen in ${Math.round(cap / 1000)} s`);
        options.log(`chat send run ${run}: words never shown`);
        continue;
      }
      cell(out, 'sendShown', 'ms').values.push(report.shownAt);
      const until = report.settledAt ?? report.endAt;
      const gone = goneTime(report.frames, until);
      if (report.settledAt !== undefined) {
        cell(out, 'sendGone', 'ms').values.push(gone);
        cell(out, 'sendSettle', 'ms').values.push(report.settledAt);
      } else {
        const why = `no ledger tick in ${Math.round(cap / 1000)} s (the words were off screen ${Math.round(gone)} ms of ${Math.round(report.endAt)} ms)`;
        cell(out, 'sendGone', 'ms').failures.push(why);
        cell(out, 'sendSettle', 'ms').failures.push(why);
      }
      if (report.deliveredAt !== undefined) cell(out, 'sendDelivered', 'ms').values.push(report.deliveredAt);
      else
        cell(out, 'sendDelivered', 'ms').failures.push(
          `the receipt never said Delivered in ${Math.round(cap / 1000)} s`,
        );
      cell(out, 'sendLabels', 'text').values.push(labelSequence(report.labels));
      const held = await heldTimes(world, token);
      cell(out, 'sendDaemon', 'text').values.push(held < 0 ? 'ledger unreadable' : `daemon held it ${held}×`);
      if (report.boxEmptyAt !== undefined) cell(out, 'sendBoxEmpty', 'ms').values.push(report.boxEmptyAt);
      else
        cell(out, 'sendBoxEmpty', 'ms').failures.push(
          `the box still held the words after ${Math.round(report.endAt)} ms`,
        );
      options.log(
        `chat send run ${run}: shown ${Math.round(report.shownAt)} ms, gone ${Math.round(gone)} ms, ledger ${report.settledAt === undefined ? 'never' : `${Math.round(report.settledAt)} ms`}, box ${report.boxEmptyAt === undefined ? 'never' : `${Math.round(report.boxEmptyAt)} ms`}, labels ${timeline(report.labels)}`,
      );
    } catch (error) {
      failAll(
        out,
        SEND_KEYS,
        `run stopped: ${String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 120)}`,
      );
    } finally {
      world.endBlackout();
      await page.close().catch(() => undefined);
    }
  }
};

const BLACKOUT_KEYS = [
  ['blackoutShown', 'ms'],
  ['blackoutFirstLabel', 'ms'],
  ['blackoutLabels', 'text'],
  ['blackoutSettle', 'ms'],
  ['blackoutDelivered', 'ms'],
  ['blackoutDaemon', 'text'],
  ['blackoutScreen', 'text'],
] as const;

/**
 * Why a blackout run's words never showed, from what can still be read: whether the probe is still in the page (a reload
 * wipes it), whether the page's own text holds the words, and whether the daemon holds the message. Said in the failure.
 */
const vanishedWhy = async (world: World, page: Page, token: string, blackoutMs: number): Promise<string> => {
  const seen = await page
    .evaluate(
      (words: string) => ({
        probe: typeof (window as unknown as { __fyRig?: unknown }).__fyRig !== 'undefined',
        inPageText: (document.body?.innerText ?? '').includes(words),
        // Where the words are drawn outside the composer: in the viewport or not (a message out of view is not seen).
        places: [...document.querySelectorAll('body *')]
          .filter(
            node =>
              node.children.length === 0 &&
              (node.textContent ?? '').includes(words) &&
              node.closest('form, textarea, input, [contenteditable], [data-live-editor]') === null,
          )
          .slice(0, 3)
          .map(node => {
            const box = node.getBoundingClientRect();
            return `${box.bottom <= 0 || box.top >= window.innerHeight ? 'OUT of view' : 'in view'} (top ${Math.round(box.top)}, viewport ${window.innerHeight})`;
          }),
      }),
      token,
    )
    .catch(() => undefined);
  const held = await heldTimes(world, token);
  const page_ =
    seen === undefined
      ? 'page unreadable'
      : `probe ${seen.probe ? 'still in the page' : 'GONE (the page was reloaded)'}, words ${seen.inPageText ? `in the page text (${seen.places.join('; ') || 'only in the composer'})` : 'not in the page text'}`;
  return `the sent words never reached the screen (blackout ${blackoutMs / 1000} s; ${page_}; daemon held it ${held < 0 ? 'unreadable' : `${held}×`})`;
};

/** 6c′: the signal goes BEFORE the tap, for `blackoutMs`; then it returns. */
const blackoutSendRuns = async (chat: Chat, out: Out): Promise<void> => {
  const { world, options } = chat;
  const cap = chatCapMs(world);
  const settleCap = Math.max(60_000, cap);
  const profileName = world.siteShaper.profile().name;
  for (let run = 1; run <= options.runs; run += 1) {
    await prepareKeeper(world, chat.context, 'current');
    const { marker } = await padTail(world, `blackout-${profileName}-${run}`);
    const { page, opened, ms: openedMs } = await openChat(world, chat.context, marker, openCapMs(world), true);
    if (opened.ok) cell(out, 'chatOpen', 'ms').values.push(openedMs);
    else cell(out, 'chatOpen', 'ms').failures.push(opened.reason);
    try {
      if (!opened.ok) {
        failAll(out, BLACKOUT_KEYS, opened.reason);
        options.log(`chat blackout run ${run}: failed ${opened.reason}`);
        continue;
      }
      const token = `DARK-${profileName}-${run}-${shortId()}`;
      await watchPage(page, token, options.blackoutMs + settleCap + 5000, true);
      const dark = performance.now();
      world.blackout();
      const tapped = await typeAndTap(page, `Sent in a tunnel ${token}`);
      // What the person is looking at one second after the tap, in the page's own words.
      await sleep(1000);
      cell(out, 'blackoutScreen', 'text').values.push(await screenAfterTap(page));
      await sleep(Math.max(0, options.blackoutMs - (performance.now() - dark)));
      world.endBlackout();
      const restored = performance.now();
      await page
        .waitForFunction(() => (window as unknown as { __fyRig: { done(): boolean } }).__fyRig.done(), null, {
          timeout: settleCap,
          polling: 100,
        })
        .catch(() => undefined);
      const report = await reportOf(page);
      if (report.shownAt === undefined) {
        const why = await vanishedWhy(world, page, token, options.blackoutMs);
        failAll(out, BLACKOUT_KEYS, why);
        options.log(`chat blackout run ${run}: failed ${why}`);
        continue;
      }
      cell(out, 'blackoutShown', 'ms').values.push(report.shownAt);
      const first = report.labels[0];
      if (first !== undefined) cell(out, 'blackoutFirstLabel', 'ms').values.push(first.at);
      else cell(out, 'blackoutFirstLabel', 'ms').failures.push('no receipt words appeared');
      cell(out, 'blackoutLabels', 'text').values.push(labelSequence(report.labels));
      if (report.settledAt !== undefined)
        cell(out, 'blackoutSettle', 'ms').values.push(tapped + report.settledAt - restored);
      else
        cell(out, 'blackoutSettle', 'ms').failures.push(
          `no ledger tick in ${Math.round(settleCap / 1000)} s after the signal came back`,
        );
      if (report.deliveredAt !== undefined)
        cell(out, 'blackoutDelivered', 'ms').values.push(tapped + report.deliveredAt - restored);
      else
        cell(out, 'blackoutDelivered', 'ms').failures.push(
          `the receipt never said Delivered in ${Math.round(settleCap / 1000)} s after the signal came back`,
        );
      const held = await heldTimes(world, token);
      cell(out, 'blackoutDaemon', 'text').values.push(held < 0 ? 'ledger unreadable' : `daemon held it ${held}×`);
      options.log(
        `chat blackout run ${run}: shown ${Math.round(report.shownAt)} ms, labels ${timeline(report.labels)}, restore → ledger ${report.settledAt === undefined ? 'never' : `${Math.round(tapped + report.settledAt - restored)} ms`}, daemon held ${held}×`,
      );
    } catch (error) {
      failAll(
        out,
        BLACKOUT_KEYS,
        `run stopped: ${String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 120)}`,
      );
    } finally {
      world.endBlackout();
      await page.close().catch(() => undefined);
    }
  }
};

/** 6c′ alone: the dark-tap send (signal gone before the tap) — what `FY_BAD_NETWORK_ONLY=chatDark` runs, `FY_BAD_NETWORK_RUNS` times. */
export const chatDarkSends = blackoutSendRuns;

/** 6: everything about a send. */
export const chatSends = async (chat: Chat, out: Out): Promise<void> => {
  await sendRuns(chat, out);
  await blackoutSendRuns(chat, out);
};

const REOPEN_KEYS = [
  ['reopenCold', 'ms'],
  ['reopenPainted', 'ms'],
  ['reopenBytes', 'bytes'],
  ['reopenChatBytes', 'bytes'],
  ['reopenRoutes', 'text'],
] as const;

/** Companion/history HTTP reads. Live log bytes ride the shared sync socket, counted by the socket probes. */
const CHAT_ROUTES: ReadonlySet<string> = new Set([
  'GET /v1/ferrets/:ferretId/conversation-rows',
  'GET /v1/ferrets/:ferretId/conversation-rows/:recordId',
  'GET /v1/ferrets/:ferretId/sends',
  'GET /v1/ferrets/:ferretId/queue',
]);

/**
 * 7d (perf PR 5): the same chat opened a SECOND time on the same phone, the conversation unchanged. The first open reads it
 * live; the page is closed; the second open is what a person sees on coming back. `reopenPainted` is page up → the tail
 * (its marker) drawn, whatever drew it (a held copy or the live read), and `reopenBytes` / `reopenRoutes` are every
 * answer byte the daemon handed the phone from that navigation until the link was quiet again.
 */
export const chatReopen = async (chat: Chat, out: Out): Promise<void> => {
  const { world, options } = chat;
  const profileName = world.siteShaper.profile().name;
  for (let run = 1; run <= options.runs; run += 1) {
    await prepareKeeper(world, chat.context, 'current');
    const { marker, tailBytes } = await padTail(world, `reopen-${profileName}-${run}`);
    cell(out, 'tailBytes', 'bytes').values.push(tailBytes);
    const first = await openChat(world, chat.context, marker, openCapMs(world), false);
    let second: Awaited<ReturnType<typeof openChat>> | undefined;
    try {
      if (!first.opened.ok) {
        failAll(out, REOPEN_KEYS, first.opened.reason);
        options.log(`chat reopen run ${run}: first open failed ${first.opened.reason}`);
        continue;
      }
      cell(out, 'reopenCold', 'ms').values.push(first.ms);
      // The reads of the first open settle (and are held) before the page goes.
      await quiet(world, 3000, openCapMs(world));
      await first.page.close().catch(() => undefined);
      world.resetCounters();
      second = await openChat(world, chat.context, marker, openCapMs(world), false);
      if (!second.opened.ok) {
        failAll(out, REOPEN_KEYS.slice(1), second.opened.reason);
        options.log(`chat reopen run ${run}: second open failed ${second.opened.reason}`);
        continue;
      }
      cell(out, 'reopenPainted', 'ms').values.push(second.ms);
      await quiet(world, 3000, openCapMs(world));
      const link = world.counters().daemon;
      cell(out, 'reopenBytes', 'bytes').values.push(link.downWritten);
      const routes = routeBytes(world.routeEntries());
      cell(out, 'reopenChatBytes', 'bytes').values.push(
        routes.filter(row => CHAT_ROUTES.has(row.route)).reduce((sum, row) => sum + row.bytes, 0),
      );
      cell(out, 'reopenRoutes', 'text').values.push(describeRoutes(routes, 8));
      options.log(
        `chat reopen run ${run}: cold ${Math.round(first.ms)} ms, reopened ${Math.round(second.ms)} ms, ${link.downWritten} B down`,
      );
    } catch (error) {
      failAll(
        out,
        REOPEN_KEYS,
        `run stopped: ${String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 120)}`,
      );
    } finally {
      await first.page.close().catch(() => undefined);
      await second?.page.close().catch(() => undefined);
    }
  }
};

/**
 * Waits until the link is QUIET: fewer than `QUIET_BYTES` moved to the phone in the last `windowMs`. The app polls every few
 * seconds, so a link that moves nothing at all never comes; a read still in flight moves more than that every window.
 */
const QUIET_BYTES = 8 * 1024;
export const quiet = async (world: World, windowMs: number, capMs: number): Promise<void> => {
  const deadline = performance.now() + capMs;
  const samples: { at: number; down: number }[] = [];
  while (performance.now() < deadline) {
    const now = performance.now();
    const down = world.counters().daemon.down;
    samples.push({ at: now, down });
    const before = samples.find(sample => now - sample.at <= windowMs);
    if (before !== undefined && before.at <= now - windowMs + 500 && down - before.down < QUIET_BYTES) return;
    await sleep(500);
  }
};

const seenAt = (page: Page, token: string): Promise<number | undefined> =>
  page.evaluate(
    t => (window as unknown as { __fyRig: { seen(t: string): number | undefined } }).__fyRig.seen(t),
    token,
  );

/** Waits until a watched token is on screen; its epoch ms, or undefined at the cap. */
export const waitSeen = async (page: Page, token: string, capMs: number): Promise<number | undefined> => {
  await page
    .waitForFunction(
      t => (window as unknown as { __fyRig: { seen(t: string): number | undefined } }).__fyRig.seen(t) !== undefined,
      token,
      { timeout: capMs, polling: 50 },
    )
    .catch(() => undefined);
  return await seenAt(page, token);
};

export const watch = (page: Page, token: string): Promise<void> =>
  page.evaluate(t => (window as unknown as { __fyRig: { watch(t: string): void } }).__fyRig.watch(t), token);

const REPLY_SIZES = [
  ['reply200', 200],
  ['reply4k', 4096],
] as const;
const REPLY_KEYS: readonly (readonly [string, Mutable['kind']])[] = [
  ...['reply200', 'reply4k', 'reply40k'].flatMap(
    key =>
      [
        [key, 'ms'],
        [`${key}Down`, 'bytes'],
        [`${key}Up`, 'bytes'],
      ] as const,
  ),
  ['turnFirst', 'ms'],
  ['turnLast', 'ms'],
  ['turnDown', 'bytes'],
  ['turnUp', 'bytes'],
];

/** 7a + 7b: one line at a time (200 B, 4 KB, 40 KB) and a 20-record turn, each timed from the append and counted on the link. */
export const chatReplies = async (chat: Chat, out: Out): Promise<void> => {
  const { world, options } = chat;
  const { transcript } = talkOf(world);
  const cap = chatCapMs(world);
  const profileName = world.siteShaper.profile().name;
  for (let run = 1; run <= options.runs; run += 1) {
    await prepareKeeper(world, chat.context, 'current');
    const { marker, tailBytes } = await padTail(world, `reply-${profileName}-${run}`);
    cell(out, 'tailBytes', 'bytes').values.push(tailBytes);
    const { page, opened, ms: openedMs } = await openChat(world, chat.context, marker, openCapMs(world), false);
    if (opened.ok) cell(out, 'chatOpenRead', 'ms').values.push(openedMs);
    else cell(out, 'chatOpenRead', 'ms').failures.push(opened.reason);
    try {
      if (!opened.ok) {
        failAll(out, REPLY_KEYS, opened.reason);
        options.log(`chat reply run ${run}: failed ${opened.reason}`);
        continue;
      }
      await watchPage(page, null, cap);
      const one = async (key: string, bytes: number): Promise<void> => {
        await quiet(world, 3000, openCapMs(world));
        const token = `RPL-${key}-${profileName}-${run}-${shortId()}`;
        await watch(page, token);
        world.resetCounters();
        transcript.append([wordsOf(bytes, token, `END-${token}`)]);
        const written = Date.now();
        const seen = await waitSeen(page, token, cap);
        const link = world.counters().daemon;
        if (seen === undefined) {
          const why = `the line was not shown in ${Math.round(cap / 1000)} s (${link.downWritten} bytes reached the phone)`;
          failAll(
            out,
            [
              [key, 'ms'],
              [`${key}Down`, 'bytes'],
              [`${key}Up`, 'bytes'],
            ],
            why,
          );
          return;
        }
        cell(out, key, 'ms').values.push(seen - written);
        cell(out, `${key}Down`, 'bytes').values.push(link.downWritten);
        cell(out, `${key}Up`, 'bytes').values.push(link.upWritten);
        options.log(
          `chat reply run ${run} ${key}: ${seen - written} ms, ${link.downWritten} B down, ${link.upWritten} B up`,
        );
      };
      for (const [key, bytes] of REPLY_SIZES) await one(key, bytes);
      // A turn: 20 records of about 1 KB, one a second, as an agent that is busy writes them.
      await quiet(world, 3000, openCapMs(world));
      const tokens = Array.from({ length: 20 }, (_, index) => `TURN-${profileName}-${run}-${index + 1}-${shortId()}`);
      for (const token of tokens) await watch(page, token);
      world.resetCounters();
      let firstWritten = 0;
      let lastWritten = 0;
      for (const [index, token] of tokens.entries()) {
        const started = performance.now();
        transcript.append([wordsOf(1024, token, `END-${token}`)]);
        if (index === 0) firstWritten = Date.now();
        lastWritten = Date.now();
        await sleep(Math.max(0, 1000 - (performance.now() - started)));
      }
      const lastSeen = await waitSeen(page, tokens[19] as string, cap);
      const link = world.counters().daemon;
      const firstSeen = await seenAt(page, tokens[0] as string);
      if (lastSeen === undefined) {
        failAll(
          out,
          REPLY_KEYS.filter(([key]) => key.startsWith('turn')),
          `the last record of the turn was not shown in ${Math.round(cap / 1000)} s`,
        );
      } else {
        if (firstSeen !== undefined) cell(out, 'turnFirst', 'ms').values.push(firstSeen - firstWritten);
        cell(out, 'turnLast', 'ms').values.push(lastSeen - lastWritten);
        cell(out, 'turnDown', 'bytes').values.push(link.downWritten);
        cell(out, 'turnUp', 'bytes').values.push(link.upWritten);
      }
      options.log(
        `chat reply run ${run} turn: last record ${lastSeen === undefined ? 'never shown' : `${lastSeen - lastWritten} ms after it was written`}, ${link.downWritten} B down`,
      );
      await one('reply40k', 40 * 1024);
    } catch (error) {
      failAll(
        out,
        REPLY_KEYS,
        `run stopped: ${String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 120)}`,
      );
    } finally {
      world.endBlackout();
      await page.close().catch(() => undefined);
    }
  }
};

const RESUME_KEYS = [
  ['resumeShown', 'ms'],
  ['resumeBytes', 'bytes'],
  ['resumeMissed', 'bytes'],
  ['resumeRatio', 'text'],
  ['resumeRoutes', 'text'],
] as const;

/** 7c: a 30 s blackout in the middle of a turn: what is written meanwhile, and what the phone then pays to catch up. */
export const chatResume = async (chat: Chat, out: Out): Promise<void> => {
  const { world, options } = chat;
  const { transcript } = talkOf(world);
  const cap = chatCapMs(world);
  const waitCap = Math.max(120_000, cap);
  const profileName = world.siteShaper.profile().name;
  for (let run = 1; run <= options.runs; run += 1) {
    await prepareKeeper(world, chat.context, 'current');
    const { marker, tailBytes } = await padTail(world, `resume-${profileName}-${run}`);
    cell(out, 'tailBytes', 'bytes').values.push(tailBytes);
    const { page, opened, ms: openedMs } = await openChat(world, chat.context, marker, openCapMs(world), false);
    if (opened.ok) cell(out, 'chatOpenRead', 'ms').values.push(openedMs);
    else cell(out, 'chatOpenRead', 'ms').failures.push(opened.reason);
    try {
      if (!opened.ok) {
        failAll(out, RESUME_KEYS, opened.reason);
        options.log(`chat resume run ${run}: failed ${opened.reason}`);
        continue;
      }
      await watchPage(page, null, cap);
      // The turn is under way and live: one line is shown before the signal goes.
      const warm = `WARM-${profileName}-${run}-${shortId()}`;
      await watch(page, warm);
      transcript.append([wordsOf(1024, warm, `END-${warm}`)]);
      if ((await waitSeen(page, warm, cap)) === undefined) {
        failAll(out, RESUME_KEYS, `the line written before the blackout was not shown in ${Math.round(cap / 1000)} s`);
        continue;
      }
      await quiet(world, 3000, openCapMs(world));
      const tokens = Array.from({ length: 10 }, (_, index) => `MISSED-${profileName}-${run}-${index + 1}-${shortId()}`);
      for (const token of tokens) await watch(page, token);
      world.blackout();
      const dark = performance.now();
      let missed = 0;
      for (const token of tokens) {
        missed += transcript.append([wordsOf(2048, token, `END-${token}`)]);
        await sleep(2000);
      }
      await sleep(Math.max(0, options.blackoutMs - (performance.now() - dark)));
      world.endBlackout();
      world.resetCounters();
      const restored = Date.now();
      let shown = 0;
      let lastSeen = 0;
      for (const token of tokens) {
        const seen = await waitSeen(page, token, Math.max(1000, waitCap - (Date.now() - restored)));
        if (seen !== undefined) {
          shown += 1;
          lastSeen = Math.max(lastSeen, seen);
        }
      }
      const link = world.counters().daemon;
      // WHO spent the bytes: every request answered since the signal came back, by route (the chat's own reads, or other surfaces').
      cell(out, 'resumeRoutes', 'text').values.push(describeRoutes(routeBytes(world.routeEntries()), 8));
      cell(out, 'resumeMissed', 'bytes').values.push(missed);
      if (shown === tokens.length) {
        cell(out, 'resumeShown', 'ms').values.push(lastSeen - restored);
        cell(out, 'resumeBytes', 'bytes').values.push(link.downWritten);
        cell(out, 'resumeRatio', 'text').values.push(`${(link.downWritten / missed).toFixed(1)}× the missed records`);
      } else {
        const why = `${shown} of ${tokens.length} records written in the blackout were shown ${Math.round(waitCap / 1000)} s after the signal came back (${link.downWritten} bytes reached the phone)`;
        cell(out, 'resumeShown', 'ms').failures.push(why);
        cell(out, 'resumeBytes', 'bytes').failures.push(why);
        cell(out, 'resumeRatio', 'text').failures.push(why);
      }
      options.log(
        `chat resume run ${run}: ${shown}/${tokens.length} shown, ${link.downWritten} B down for ${missed} B missed`,
      );
    } catch (error) {
      failAll(
        out,
        RESUME_KEYS,
        `run stopped: ${String(error instanceof Error ? error.message : error)
          .split('\n')[0]
          ?.slice(0, 120)}`,
      );
    } finally {
      world.endBlackout();
      await page.close().catch(() => undefined);
    }
  }
};
