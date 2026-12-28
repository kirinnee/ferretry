/**
 * The Requests notification group (point 180): a machine's open Requests as ONE stack line, "N requests wait". The lock screen says a number and
 * no name; a new Request of another act sounds; the same one again does not; a clear takes only its own tag out.
 */
import { describe, expect, it } from 'bun:test';
import type { PushClear, PushShow } from '@ferretry/kernel/contract/push-envelope';
import { machineShow, shownTag } from '../../../src/worker/notify-group.ts';
import {
  applyClear,
  type ClearRegistration,
  closeShownTags,
  RecentlyCleared,
  type ShownNotification,
} from '../../../src/worker/push-clear.ts';
import { REQUEST_STACK_TAG, showRequest, STACK_BODY, stackAfterTap } from '../../../src/worker/request-stack.ts';

const ORIGIN = 'https://ferretry.example.test';
const WORK = { daemonId: 'sha256:work/one', label: 'Work laptop' };
const HOME = { daemonId: 'home', label: 'Home' };
const FCM = 'https://fcm.googleapis.com/fcm/send/abc';
const APPLE = 'https://web.push.apple.com/QGuEdBdHVcw';
const WORDS = { title: 'A ferret needs your approval', body: 'Tap to open it in Ferretry.' };

/** A registration that behaves like a browser's: one line per tag (a new one replaces), a clock, closing removes. */
class Browser implements ClearRegistration {
  readonly log: { title: string; options: NotificationOptions & { renotify?: boolean } }[] = [];
  readonly lines: { tag: string; title: string; data: unknown; timestamp: number; close(): void }[] = [];
  #clock = 1_000;
  readonly pushManager: ClearRegistration['pushManager'];
  constructor(endpoint = FCM) {
    this.pushManager = { getSubscription: async () => ({ endpoint }) };
  }

  async getNotifications(options?: { tag: string }): Promise<readonly ShownNotification[]> {
    return this.lines.filter(line => options === undefined || line.tag === options.tag);
  }

  async showNotification(title: string, options: NotificationOptions & { renotify?: boolean } = {}): Promise<void> {
    this.log.push({ title, options });
    const tag = options.tag ?? `untagged-${this.lines.length}`;
    const at = this.lines.findIndex(line => line.tag === tag);
    if (at >= 0) this.lines.splice(at, 1);
    this.#clock += 10;
    const line = {
      tag,
      title,
      data: options.data,
      timestamp: this.#clock,
      close: () => {
        const index = this.lines.indexOf(line);
        if (index >= 0) this.lines.splice(index, 1);
      },
    };
    this.lines.push(line);
  }

  get tags(): string[] {
    return this.lines.map(line => line.tag);
  }
}

const request = (tag: string, over: Partial<PushShow> = {}) =>
  machineShow(
    { ...WORDS, tag, kind: 'request', url: `/ferrets/f1/chat?ask=A${tag.slice(1)}`, ...over } as PushShow,
    WORK,
    ORIGIN,
  );
const clear = (tags: readonly string[]): PushClear => ({ kind: 'clear', tags: [...tags] });
const stackLine = (browser: Browser) => browser.lines.find(line => line.tag === shownTag(REQUEST_STACK_TAG, WORK));
const stackOf = (browser: Browser) =>
  stackLine(browser)?.data as { count: number; url: string; tag: string; members: { tag: string }[] };

describe("a machine's open Requests as one stack", () => {
  it('the first Request is its own plain line, as before', async () => {
    const browser = new Browser();
    expect(await showRequest(browser, request('r1'), WORK, 5_000)).toBe('shown');
    expect(browser.tags).toEqual([shownTag('r1', WORK)]);
    expect(browser.lines[0]?.title).toBe('Work laptop · A ferret needs your approval');
  });

  it('the second of another act makes ONE line "2 requests wait", sounds, and takes the plain lines down', async () => {
    const browser = new Browser();
    await showRequest(browser, request('r1'), WORK, 5_000);
    await showRequest(browser, request('r2'), WORK, 6_000);
    expect(browser.tags).toEqual([shownTag(REQUEST_STACK_TAG, WORK)]);
    const last = browser.log.at(-1);
    expect(last?.title).toBe('Work laptop · 2 requests wait');
    expect(last?.options.body).toBe(STACK_BODY);
    expect(last?.options.renotify).toBe(true);
    expect(last?.options.silent).toBe(false);
    expect(last?.options.requireInteraction).toBe(true);
  });

  it('the lock screen says a number and no name: nothing of a ferret, account, site or command is in the line', async () => {
    const browser = new Browser();
    await showRequest(browser, request('r1', { url: '/requests/secret-site.example' }), WORK, 5_000);
    await showRequest(browser, request('r2'), WORK, 6_000);
    const last = browser.log.at(-1);
    expect(`${last?.title} ${last?.options.body}`).toBe(`Work laptop · 2 requests wait ${STACK_BODY}`);
  });

  it('the same Request again is a twin: nothing is shown, nothing sounds', async () => {
    const browser = new Browser();
    await showRequest(browser, request('r1'), WORK, 5_000);
    await showRequest(browser, request('r2'), WORK, 6_000);
    const before = browser.log.length;
    expect(await showRequest(browser, request('r2'), WORK, 7_000)).toBe('duplicate');
    expect(await showRequest(browser, request('r1'), WORK, 7_000)).toBe('duplicate');
    expect(browser.log).toHaveLength(before);
  });

  it('counts what stands after its own line is up: two in a row say 2 and then 3, never both 2', async () => {
    const browser = new Browser();
    await showRequest(browser, request('r1'), WORK, 5_000);
    await showRequest(browser, request('r2'), WORK, 5_001);
    await showRequest(browser, request('r3'), WORK, 5_001);
    expect(browser.log.filter(entry => entry.title.includes('requests wait')).map(entry => entry.title)).toEqual([
      'Work laptop · 2 requests wait',
      'Work laptop · 3 requests wait',
    ]);
    expect(stackOf(browser).count).toBe(3);
  });

  it('a press opens the OLDEST one that still waits', async () => {
    const browser = new Browser();
    await showRequest(browser, request('r1'), WORK, 5_000);
    await showRequest(browser, request('r2'), WORK, 6_000);
    await showRequest(browser, request('r3'), WORK, 7_000);
    const stack = stackOf(browser);
    expect(stack.tag).toBe('r1');
    expect(stack.url).toBe(`${ORIGIN}/d/sha256%3Awork%2Fone/ferrets/f1/chat?ask=A1`);
  });

  it("another machine's Requests never join this machine's stack", async () => {
    const browser = new Browser();
    await showRequest(browser, request('r1'), WORK, 5_000);
    const other = machineShow({ ...WORDS, tag: 'o1', kind: 'request', url: '/requests/o1' } as PushShow, HOME, ORIGIN);
    await showRequest(browser, other, HOME, 6_000);
    expect(browser.tags.sort()).toEqual([shownTag('o1', HOME), shownTag('r1', WORK)].sort());
  });
});

describe('answered on one device: only its own tag leaves the stack', () => {
  const three = async (endpoint?: string) => {
    const browser = new Browser(endpoint);
    for (const [tag, at] of [
      ['r1', 5_000],
      ['r2', 6_000],
      ['r3', 7_000],
    ] as const)
      await showRequest(browser, request(tag), WORK, at);
    return browser;
  };

  it('three open, one answered elsewhere = "2 requests wait", silently, and the other two untouched', async () => {
    const browser = await three();
    await applyClear(browser, clear(['r2']), WORK, ORIGIN);
    const last = browser.log.at(-1);
    expect(last?.title).toBe('Work laptop · 2 requests wait');
    expect(last?.options.silent).toBe(true);
    expect(last?.options.renotify).toBe(false);
    expect(stackOf(browser).members.map(member => member.tag)).toEqual(['r1', 'r3']);
    expect(stackOf(browser).tag).toBe('r1');
    // no quiet "Handled" line was added for a push that put a line up itself
    expect(browser.log.some(entry => entry.title.includes('Handled'))).toBe(false);
  });

  it('on a push service that needs every push to show something, the silent count is that something', async () => {
    const browser = await three(APPLE);
    await applyClear(browser, clear(['r1']), WORK, ORIGIN);
    expect(browser.log.some(entry => entry.title.includes('Handled'))).toBe(false);
    expect(stackOf(browser).count).toBe(2);
    expect(stackOf(browser).tag).toBe('r2');
  });

  it('one left = its own plain line again, with its own words, and the stack is gone', async () => {
    const browser = await three();
    await applyClear(browser, clear(['r1', 'r3']), WORK, ORIGIN);
    expect(browser.tags).toEqual([shownTag('r2', WORK)]);
    expect(browser.lines[0]?.title).toBe('Work laptop · A ferret needs your approval');
  });

  it('none left: the stack is closed (a push service that lets a push show nothing)', async () => {
    const browser = await three(FCM);
    await applyClear(browser, clear(['r1', 'r2', 'r3']), WORK, ORIGIN);
    expect(browser.tags).toEqual([]);
  });

  it('none left on Apple: the stack is replaced by the one quiet line, never nothing', async () => {
    const browser = await three(APPLE);
    await applyClear(browser, clear(['r1', 'r2', 'r3']), WORK, ORIGIN);
    // The quiet line REPLACES the stack under the stack's own tag (today's way for a closed line): never a count that is not true.
    const handled = browser.log.at(-1)?.title ?? '';
    expect(handled).toContain('Handled on another device');
    expect(browser.lines.map(line => line.title)).toEqual([handled]);
    expect(stackLine(browser)?.title).not.toContain('requests wait');
  });

  it('a clear of something that is not in the stack leaves the stack alone', async () => {
    const browser = await three();
    const before = browser.log.length;
    await applyClear(browser, clear(['attention-x:1']), WORK, ORIGIN);
    expect(stackOf(browser).count).toBe(3);
    expect(browser.log.slice(before).some(entry => entry.title.includes('requests wait'))).toBe(false);
  });

  it("answered on THIS device (the page's close) takes only that one out, too", async () => {
    const browser = await three();
    await closeShownTags(browser, ['r3'], WORK);
    expect(stackOf(browser).members.map(member => member.tag)).toEqual(['r1', 'r2']);
    expect(stackOf(browser).count).toBe(2);
  });

  it("the page's close leaves a Request that came after the open: it is newer than what the owner saw", async () => {
    const browser = await three();
    await closeShownTags(browser, ['r3'], WORK, 6_500);
    expect(stackOf(browser).count).toBe(3);
  });

  it('a new Request of another act after one was answered sounds again, into the stack', async () => {
    const browser = await three();
    await applyClear(browser, clear(['r2']), WORK, ORIGIN);
    await showRequest(browser, request('r4'), WORK, 8_000);
    const last = browser.log.at(-1);
    expect(last?.title).toBe('Work laptop · 3 requests wait');
    expect(last?.options.renotify).toBe(true);
  });
});

describe('a tap on the stack takes the others away (the one must of the first read)', () => {
  const tap = async (browser: Browser) => {
    const line = stackLine(browser);
    if (line === undefined) throw new Error('no stack');
    const data = line.data;
    line.close();
    await stackAfterTap(browser, WORK, data);
  };
  const three = async () => {
    const browser = new Browser();
    for (const [tag, at] of [
      ['r1', 5_000],
      ['r2', 6_000],
      ['r3', 7_000],
    ] as const)
      await showRequest(browser, request(tag), WORK, at);
    return browser;
  };

  it('three open, a tap opens the oldest, and "2 requests wait" stands again, silently', async () => {
    const browser = await three();
    await tap(browser);
    const last = browser.log.at(-1);
    expect(last?.title).toBe('Work laptop · 2 requests wait');
    expect(last?.options.silent).toBe(true);
    expect(last?.options.renotify).toBe(false);
    expect(stackOf(browser).members.map(member => member.tag)).toEqual(['r2', 'r3']);
    expect(stackOf(browser).tag).toBe('r2');
  });

  it('tap again: one is left, and it is its own plain line with its own words', async () => {
    const browser = await three();
    await tap(browser);
    await tap(browser);
    expect(browser.tags).toEqual([shownTag('r3', WORK)]);
    expect(browser.lines[0]?.title).toBe('Work laptop · A ferret needs your approval');
    expect(browser.log.at(-1)?.options.silent).toBe(true);
  });

  it('a Request answered elsewhere in the moment between the tap and the new stack is not put up again', async () => {
    const browser = await three();
    const recent = new RecentlyCleared(() => 10_000);
    const place = recent.arrived();
    const line = stackLine(browser);
    const data = line?.data;
    line?.close();
    // the clear arrives after the tap, before the stack is put back
    recent.remember([shownTag('r2', WORK)], recent.arrived());
    await stackAfterTap(browser, WORK, data, tag => recent.verdict(shownTag(tag, WORK), place) === 'cleared');
    expect(browser.tags).toEqual([shownTag('r3', WORK)]);
  });

  it('a tap on a plain line, or on any other kind of line, puts nothing up', async () => {
    const browser = new Browser();
    await showRequest(browser, request('r1'), WORK, 5_000);
    const before = browser.log.length;
    await stackAfterTap(browser, WORK, browser.lines[0]?.data);
    await stackAfterTap(browser, WORK, { url: '/x' });
    await stackAfterTap(browser, WORK, undefined);
    expect(browser.log).toHaveLength(before);
  });
});

describe('a stack longer than it can hold keeps its number honest', () => {
  it('51 open says "50+", and each answered one lowers it ("49+") instead of claiming 49', async () => {
    const browser = new Browser();
    for (let index = 1; index <= 51; index += 1) await showRequest(browser, request(`r${index}`), WORK, 5_000 + index);
    expect(browser.log.at(-1)?.title).toBe('Work laptop · 50+ requests wait');
    await applyClear(browser, clear(['r1']), WORK, ORIGIN);
    expect(browser.log.at(-1)?.title).toBe('Work laptop · 49+ requests wait');
  });
});
