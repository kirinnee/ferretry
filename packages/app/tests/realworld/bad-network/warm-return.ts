/**
 * THE WARM-RETURN CELL (`warmReturn`): the app is already installed and the phone already holds the chat; the person opens
 * the app on a bad link straight into that chat, and the only thing that changed is a few new messages.
 *
 * Owner's question: "on bad links, assume the full app is already loaded; between opens it's JUST messages; will that still
 * take 300+ s?"
 *
 *   1. The phone (already paired; the app shell already installed by `prepareKeeper`) opens the talking ferret's chat on the
 *      CLEAN link, so what the app holds for the chat is stored; the page is closed (the browser context and its storage stay).
 *   2. While the page is closed the ferret writes `N` new messages (N = 1 and N = 5), appended as `talk.ts` appends any reply.
 *   3. The link is set to the profile, and the chat is opened again, straight into the chat's address.
 *   4. Measured: (a) navigation → the held chat is drawn (its marker, the last line of the first open); (b) navigation → the
 *      LAST new message is drawn; (c) bytes: the daemon's request meter by route (what the daemon handed the session), and
 *      the shaper's OFFERED and DELIVERED counters, both when the last message showed and when the link went quiet.
 *
 * A message is "drawn" when its unique words are in the page's `innerText` (visible text, so a hidden node does not count). The
 * page-side eye is installed BEFORE the document exists (`addInitScript`), so the first paint is not missed. Times are the host
 * clock's epoch ms on both sides (one machine), like `phases.ts`.
 *
 * "From the held copy" is a CLAIM THE RIG CHECKS, not assumes: the marker counts as held when it was drawn before the daemon had
 * answered the chat's tail read (a route's time is when the DAEMON answered it, so a marker drawn after that answer is reported as
 * "not shown to be held", never as held).
 */
import type { BrowserContext, Page } from 'playwright-core';
import { CLEAN } from '../../../../../scripts/test/shaper/index.ts';
import {
  cell,
  type Chat,
  chatUrl,
  failAll,
  type Mutable,
  openChat,
  openCapMs,
  type Out,
  padTail,
  quiet,
  shortId,
  sleep,
  talkOf,
} from './chat.ts';
import { describeRoutes, observeSockets, type RouteEntry, routeBytes, type SocketMark } from './phases.ts';
import { prepareKeeper, readDropsSince, screenText } from './phone.ts';
import { wordsOf } from './talk.ts';
import type { World } from './world.ts';

/** How many new messages the ferret writes while the page is closed. */
export const WARM_COUNTS = [1, 5] as const;
/** Each new message's size: a plain 1 KB reply, as the 7c warm line is. */
const MESSAGE_BYTES = 1024;
/** The clean-link open that stores the held copy may take this long. */
const CLEAN_OPEN_MS = 60_000;
/** After the last message shows, the link is given this long to go quiet, for the "whole return" bytes. */
const QUIET_CAP_MS = 120_000;
/** The route whose answer is the chat's tail (the held copy's live counterpart). */
const TAIL_ROUTE = 'GET /v1/ferrets/:ferretId/log-page';

export const warmKeys = (count: number): readonly (readonly [string, Mutable['kind']])[] => [
  [`warmPaintN${count}`, 'ms'],
  [`warmFromN${count}`, 'text'],
  [`warmFirstN${count}`, 'ms'],
  [`warmLastN${count}`, 'ms'],
  [`warmOfferedN${count}`, 'bytes'],
  [`warmDeliveredN${count}`, 'bytes'],
  [`warmSiteDeliveredN${count}`, 'bytes'],
  [`warmRoutesN${count}`, 'text'],
  [`warmQuietOfferedN${count}`, 'bytes'],
  [`warmQuietDeliveredN${count}`, 'bytes'],
  [`warmQuietRoutesN${count}`, 'text'],
  [`warmSocketsN${count}`, 'text'],
  [`warmOrderN${count}`, 'text'],
  [`warmTailN${count}`, 'ms'],
];

/**
 * Whether the held chat was drawn BEFORE the daemon answered the chat's tail read: pure, so the rule is tested without a browser.
 * `markerAt` is when the marker was first drawn; `routes` are the requests the page's navigation caused.
 */
export const paintedFrom = (markerAt: number | undefined, routes: readonly RouteEntry[]): string => {
  if (markerAt === undefined) return 'the held chat was never drawn';
  const answered = routes.filter(entry => entry.route === TAIL_ROUTE).map(entry => entry.endedAt);
  if (answered.length === 0) return 'held (the daemon had not answered the chat tail read when it was drawn)';
  return markerAt < Math.min(...answered)
    ? 'held (drawn before the daemon answered the chat tail read)'
    : 'not shown to be held (drawn after the daemon answered the chat tail read)';
};

/**
 * What the page's sockets to the daemon had done at `atMs` (epoch), in one line: how many were dialled, how many had been heard from
 * (a sealed session answered), and the frame bytes the page received. When no route answered (the meter sees nothing), this is what
 * says WHERE the time went: the transport never delivered a byte, or it delivered and no route came back.
 */
export const describeSockets = (marks: readonly SocketMark[], navigatedAt: number, atMs: number): string => {
  const dialled = marks.filter(mark => mark.createdAt <= atMs);
  const heard = dialled.filter(mark => mark.firstFrameAt !== undefined && mark.firstFrameAt <= atMs);
  const first = heard.length === 0 ? undefined : Math.min(...heard.map(mark => mark.firstFrameAt as number));
  const bytes = dialled.reduce((sum, mark) => sum + mark.bytes, 0);
  const closed = dialled.filter(mark => mark.closedAt !== undefined && mark.closedAt <= atMs).length;
  return `${dialled.length} sockets dialled, ${heard.length} heard from${first === undefined ? '' : ` (first at ${first - navigatedAt} ms)`}, ${closed} closed, ${bytes} B of frames received`;
};

/**
 * Each route the open asked, once, in the order the daemon FIRST answered it: seconds from the navigation, the answer bytes and how
 * many answers (so thirty small answers are fifteen routes). A route's time is when the DAEMON answered it (the phone has it later),
 * so on a slow link this is an order and a lower bound, not what the phone saw.
 */
export const describeOrder = (routes: readonly RouteEntry[], navigatedAt: number): string => {
  const mine = routes.filter(entry => entry.startedAt >= navigatedAt).sort((a, b) => a.endedAt - b.endedAt);
  if (mine.length === 0) return 'no request answered';
  const byRoute = new Map<string, { first: number; bytes: number; count: number }>();
  for (const entry of mine) {
    const seen = byRoute.get(entry.route);
    byRoute.set(entry.route, {
      first: seen?.first ?? entry.endedAt,
      bytes: (seen?.bytes ?? 0) + entry.bytes,
      count: (seen?.count ?? 0) + 1,
    });
  }
  return [...byRoute]
    .map(
      ([route, row]) =>
        `${route.replace('GET /v1/', '')} ${((row.first - navigatedAt) / 1000).toFixed(1)} s (${Math.max(1, Math.round(row.bytes / 1024))} KB${row.count > 1 ? ` ×${row.count}` : ''})`,
    )
    .join('; ');
};

/** Milliseconds from the navigation until the daemon first answered the chat's tail read; undefined when it never did. */
export const tailAnsweredAt = (routes: readonly RouteEntry[], navigatedAt: number): number | undefined => {
  const answered = routes
    .filter(entry => entry.route === TAIL_ROUTE && entry.startedAt >= navigatedAt)
    .map(entry => entry.endedAt);
  return answered.length === 0 ? undefined : Math.min(...answered) - navigatedAt;
};

/** The page-side eye: serialised into the page BEFORE the document exists. Plain JavaScript on purpose (no imports at runtime). */
const installWarmProbe = ({ tokens }: { tokens: readonly string[] }): void => {
  const seen: Record<string, number> = {};
  const check = (): void => {
    const text = document.body?.innerText ?? '';
    for (const token of tokens) if (seen[token] === undefined && text.includes(token)) seen[token] = Date.now();
  };
  let queued = false;
  const queue = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      check();
    });
  };
  new MutationObserver(queue).observe(document, { childList: true, subtree: true, characterData: true });
  setInterval(check, 100);
  (window as unknown as Record<string, unknown>).__fyWarm = { seen: () => ({ ...seen }) };
};

const readSeen = (page: Page): Promise<Record<string, number>> =>
  page
    .evaluate(() => (window as unknown as { __fyWarm?: { seen(): Record<string, number> } }).__fyWarm?.seen() ?? {})
    .catch(() => ({}) as Record<string, number>);

/** Waits until every token is drawn, or the cap. Returns what was drawn. */
const waitDrawn = async (page: Page, tokens: readonly string[], capMs: number): Promise<Record<string, number>> => {
  await page
    .waitForFunction(
      names => {
        const seen = (window as unknown as { __fyWarm?: { seen(): Record<string, number> } }).__fyWarm?.seen() ?? {};
        return names.every(name => seen[name] !== undefined);
      },
      tokens,
      { timeout: capMs, polling: 50 },
    )
    .catch(() => undefined);
  return readSeen(page);
};

interface Snapshot {
  readonly offered: number;
  readonly delivered: number;
  readonly siteDelivered: number;
  readonly routes: string;
}

const snapshot = (world: World): Snapshot => {
  const { daemon, site } = world.counters();
  return {
    offered: daemon.down,
    delivered: daemon.downWritten,
    siteDelivered: site.downWritten,
    routes: describeRoutes(routeBytes(world.routeEntries()), 8),
  };
};

/** Step 1: the chat opened on the CLEAN link, so what the app holds for it is stored; then the page is closed. */
const storeHeldCopy = async (
  world: World,
  context: BrowserContext,
  marker: string,
): Promise<{ readonly ok: boolean; readonly reason: string }> => {
  world.setProfile(CLEAN);
  const first = await openChat(world, context, marker, CLEAN_OPEN_MS, false);
  try {
    if (!first.opened.ok) return first.opened;
    // The reads of this open settle, and the held copy is written, before the page goes.
    await quiet(world, 3000, CLEAN_OPEN_MS);
    await sleep(2000);
    return { ok: true, reason: '' };
  } finally {
    await first.page.close().catch(() => undefined);
  }
};

/** The warm return: `count` new messages, a shaped link, the chat opened straight into. */
export const warmReturn = async (chat: Chat, out: Out): Promise<void> => {
  const { world, context, options } = chat;
  const { transcript } = talkOf(world);
  const target = world.siteShaper.profile();
  const cap = openCapMs(world);
  for (const count of WARM_COUNTS) {
    const keys = warmKeys(count);
    for (let run = 1; run <= options.runs; run += 1) {
      // Everything below happens on the CLEAN link until the new messages are written; the profile comes back for the return.
      await prepareKeeper(world, context, 'current');
      let page: Page | undefined;
      try {
        const { marker, tailBytes } = await padTail(world, `warm-${target.name}-${count}-${run}`);
        cell(out, 'tailBytes', 'bytes').values.push(tailBytes);
        const stored = await storeHeldCopy(world, context, marker);
        if (!stored.ok) {
          world.setProfile(target);
          failAll(out, keys, `the chat could not be opened on the clean link first: ${stored.reason}`);
          options.log(`warm return N=${count} run ${run}: setup failed ${stored.reason}`);
          continue;
        }
        // The page is closed. ONLY now does the ferret write.
        const tokens = Array.from(
          { length: count },
          (_, index) => `NEW-${target.name}-${count}-${run}-${index + 1}-${shortId()}`,
        );
        for (const token of tokens) transcript.append([wordsOf(MESSAGE_BYTES, token, `END-${token}`)]);
        world.setProfile(target);
        world.resetCounters();
        page = await context.newPage();
        page.setDefaultTimeout(cap);
        await page.addInitScript(installWarmProbe, { tokens: [marker, ...tokens] });
        const sockets = observeSockets(page, new URL(world.daemonOrigin).port);
        const navigatedAt = Date.now();
        await page.goto(chatUrl(world), { waitUntil: 'commit', timeout: cap });
        const seen = await waitDrawn(page, [marker, ...tokens], cap);
        const atShown = snapshot(world);
        const shownAtMs = Date.now();
        const atShownRoutes: readonly RouteEntry[] = [...world.routeEntries()];
        const drawn = tokens.filter(token => seen[token] !== undefined);
        const markerAt = seen[marker];
        // The held chat's time is recorded whatever happens next: a run that never got the new messages still painted (or not).
        if (markerAt === undefined)
          cell(out, `warmPaintN${count}`, 'ms').failures.push(
            `the held chat was not drawn in ${Math.round(cap / 1000)} s`,
          );
        else cell(out, `warmPaintN${count}`, 'ms').values.push(markerAt - navigatedAt);
        cell(out, `warmFromN${count}`, 'text').values.push(paintedFrom(markerAt, atShownRoutes));
        const times = drawn.map(token => seen[token] as number);
        if (times.length > 0) cell(out, `warmFirstN${count}`, 'ms').values.push(Math.min(...times) - navigatedAt);
        if (drawn.length === tokens.length) {
          cell(out, `warmLastN${count}`, 'ms').values.push(Math.max(...times) - navigatedAt);
        } else {
          const why = `${drawn.length} of ${tokens.length} new messages drawn ${Math.round(cap / 1000)} s after the page opened (held chat ${markerAt === undefined ? 'not drawn' : 'drawn'}; page said: "${await screenText(page)}")`;
          cell(out, `warmLastN${count}`, 'ms').failures.push(why);
          if (drawn.length === 0) cell(out, `warmFirstN${count}`, 'ms').failures.push(why);
        }
        cell(out, `warmOfferedN${count}`, 'bytes').values.push(atShown.offered);
        cell(out, `warmDeliveredN${count}`, 'bytes').values.push(atShown.delivered);
        cell(out, `warmSiteDeliveredN${count}`, 'bytes').values.push(atShown.siteDelivered);
        cell(out, `warmRoutesN${count}`, 'text').values.push(atShown.routes);
        cell(out, `warmSocketsN${count}`, 'text').values.push(describeSockets(sockets, navigatedAt, shownAtMs));
        const tailAt = tailAnsweredAt(atShownRoutes, navigatedAt);
        if (tailAt === undefined)
          cell(out, `warmTailN${count}`, 'ms').failures.push('the daemon had not answered the chat tail read');
        else cell(out, `warmTailN${count}`, 'ms').values.push(tailAt);
        cell(out, `warmOrderN${count}`, 'text').values.push(describeOrder(atShownRoutes, navigatedAt));
        // The whole return: until the link is quiet again (or the cap), so what else the open asked for is counted too.
        await quiet(world, 3000, QUIET_CAP_MS);
        const whole = snapshot(world);
        cell(out, `warmQuietOfferedN${count}`, 'bytes').values.push(whole.offered);
        cell(out, `warmQuietDeliveredN${count}`, 'bytes').values.push(whole.delivered);
        cell(out, `warmQuietRoutesN${count}`, 'text').values.push(whole.routes);
        options.log(
          `warm return N=${count} run ${run}: held chat ${markerAt === undefined ? 'never' : `${markerAt - navigatedAt} ms`}, ${drawn.length}/${tokens.length} new shown${times.length === tokens.length ? ` at ${Math.max(...times) - navigatedAt} ms` : ''}, ${atShown.delivered} B delivered by then, ${whole.delivered} B when quiet`,
        );
        // What the app itself logged as an ACCEPTED session lost during this return (code, reason, purpose, seconds from the
        // navigation), so a held session the browser's own keepalive closed is seen rather than inferred from the bytes.
        const dropped = await readDropsSince(page, navigatedAt);
        options.log(
          `warm return N=${count} run ${run}: drop log ${JSON.stringify(dropped.map(drop => [drop.code, drop.reason, drop.purpose, Math.round((drop.at - navigatedAt) / 100) / 10]))}`,
        );
      } catch (error) {
        world.setProfile(target);
        failAll(
          out,
          keys,
          `run stopped: ${String(error instanceof Error ? error.message : error)
            .split('\n')[0]
            ?.slice(0, 120)}`,
        );
        options.log(`warm return N=${count} run ${run}: stopped ${String(error).split('\n')[0]?.slice(0, 120)}`);
      } finally {
        world.setProfile(target);
        await page?.close().catch(() => undefined);
      }
    }
  }
};
