import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { SEND_UNCONFIRMED_CODE, type SendRecord } from '@ferretry/core-mailbox/contract';
import { composerQuoteTarget, DaemonCallError, daemonFerretScope, writeMdComposePref } from '@ferretry/app';
import {
  ensureDom,
  installManualClock,
  type ManualClock,
  render,
  run,
  runAsync,
  settleUntil,
} from '@ferretry/app/testing';
import type { ReactElement } from 'react';
import { Composer } from '../../../../app/composer/composer.tsx';
import { composerApi } from '../../../../app/composer/composer-api.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { MemoryOutboxBackend, type OutboxSender } from '../../../../app/composer/send-outbox.ts';
import {
  createDaemonOutbox,
  type DaemonOutbox,
  SendOutboxProvider,
} from '../../../../app/composer/send-outbox-wiring.ts';

ensureDom();

/**
 * A SEND THE DAEMON IS NOT SURE OF is read again before it is believed (fermin, 2026-12-29: the machine's first "no" came 0.6 s
 * before the agent's own record, the page gave the words back, and the same send was delivered a moment later). Two ends:
 * the plain API call (`composerApi().send`) reads the send a few seconds before it fails; and a notice that stands anyway
 * reads it, slowly, and takes exactly the given-back words out when it lands.
 */
let clock: ManualClock;
beforeEach(() => {
  writeMdComposePref('off');
  ensureDom(); // registering the DOM swaps the page's timers: it comes first, then the clock
  clock = installManualClock();
});
afterEach(() => {
  clock.restore();
  writeMdComposePref('on');
});
/** The page's clock moves by `ms`; the turns that follow are real ones, nothing really waits. */
const advance = async (ms: number): Promise<void> => {
  await runAsync(async () => {
    clock.advance(ms);
    await new Promise<void>(resolve => setImmediate(resolve));
  });
};

const SEND_ID = 'send-unsure-1';
const unconfirmed = (sendId = SEND_ID): DaemonCallError =>
  new DaemonCallError(409, SEND_UNCONFIRMED_CODE, 'the message was typed into the agent’s box', {
    error: 'the message was typed into the agent’s box',
    code: SEND_UNCONFIRMED_CODE,
    sendId,
  });

const record = (fate: SendRecord['fate'], extra: Partial<SendRecord> = {}): SendRecord =>
  ({
    v: 1,
    sendId: SEND_ID,
    acceptedAt: '2026-12-30T00:00:00.000Z',
    acceptedTurn: 1,
    path: 'direct',
    message: 'go on',
    attachmentIds: [],
    fate,
    ...extra,
  }) as SendRecord;

/** The plain API over a client that answers each call by its route, with a clock held by hand. */
const apiOver = (
  answers: {
    readonly post: () => unknown;
    readonly get: () => unknown;
  },
  ids: () => string = () => SEND_ID,
  readLimitMs?: number,
) => {
  const signals: AbortSignal[] = [];
  const postSignals: AbortSignal[] = [];
  const postIds: string[] = [];
  let clockMs = 0;
  const calls: { readonly route: string; readonly body?: unknown; readonly quiet?: unknown }[] = [];
  const waits: number[] = [];
  const client = {
    call: async (
      route: string,
      input?: {
        readonly body?: unknown;
        readonly quiet?: unknown;
        readonly signal?: AbortSignal;
        readonly headers?: Readonly<Record<string, string>>;
      },
    ) => {
      if (route.startsWith('POST') && input?.signal !== undefined) postSignals.push(input.signal);
      if (route.startsWith('POST')) postIds.push(input?.headers?.['x-fy-request-id'] ?? '');
      if (route.startsWith('GET') && input?.signal !== undefined) signals.push(input.signal);
      calls.push({
        route,
        ...(input?.body === undefined ? {} : { body: input.body }),
        ...(input?.quiet === undefined ? {} : { quiet: input.quiet }),
      });
      if (route.startsWith('POST')) return await Promise.resolve().then(answers.post);
      if (route.startsWith('GET')) return await Promise.resolve().then(answers.get);
      throw new Error(`unexpected ${route}`);
    },
  };
  const api = composerApi(client as never, {
    requestId: ids,
    nowMs: () => clockMs,
    ...(readLimitMs === undefined ? {} : { readLimitMs }),
    wait: async ms => {
      waits.push(ms);
      clockMs += ms;
    },
  });
  return {
    api,
    calls,
    waits,
    signals,
    postSignals,
    postIds,
    posts: () => calls.filter(call => call.route.startsWith('POST')),
  };
};

describe('the plain send, when the computer never answers it', () => {
  test('after 90 seconds the page stops waiting: the request is let go, the send fails as one with no answer, and it goes again under its id', async () => {
    let answered = false;
    const { api, postSignals, postIds } = apiOver({
      post: () =>
        answered
          ? { ferret: 's1', disposition: 'delivered', sendId: SEND_ID, fate: 'delivered' }
          : new Promise(() => undefined),
      get: () => record('delivered'),
    });
    const first = api.send('s1', { message: 'go on' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await advance(89_000);
    expect(postSignals[0]?.aborted).toBe(false);
    await advance(1_500);
    const failure = await first;
    expect(failure).toMatchObject({ name: 'SendNoAnswerError' });
    expect(postSignals[0]?.aborted).toBe(true);
    // The same send again carries the same id: the computer answers a repeat from its first record.
    answered = true;
    await expect(api.send('s1', { message: 'go on' })).resolves.toMatchObject({ sendId: SEND_ID });
    expect(postIds).toEqual([SEND_ID, SEND_ID]);
  });
});

describe('the plain send, when the daemon is not sure', () => {
  test('no, then delivered 0.6 s later: answered as the delivered send it is, one POST, no second', async () => {
    let looks = 0;
    const { api, calls, waits, posts } = apiOver({
      post: () => {
        throw unconfirmed();
      },
      get: () =>
        ++looks < 2 ? record('unaccounted', { unaccountedReason: 'landing_unconfirmed' }) : record('delivered'),
    });
    const result = await api.send('s1', { message: 'go on' });
    expect(result).toMatchObject({ ferret: 's1', disposition: 'delivered', sendId: SEND_ID, fate: 'delivered' });
    expect(posts()).toHaveLength(1);
    expect(calls.filter(call => call.route.startsWith('GET'))).toHaveLength(2);
    expect(waits).toEqual([400, 700]);
  });

  test('every read of the send is quiet: it never asks the person to unlock the machine behind their back', async () => {
    const { api, calls } = apiOver({
      post: () => {
        throw unconfirmed();
      },
      get: () => record('delivered'),
    });
    await api.send('s1', { message: 'go on' });
    const reads = calls.filter(call => call.route.startsWith('GET'));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(call => call.quiet === true)).toBe(true);
  });

  test('a read of the send that never answers does not hold the send: the first no stands, nothing was sent twice', async () => {
    const { api, posts, signals } = apiOver(
      {
        post: () => {
          throw unconfirmed();
        },
        get: () => new Promise(() => undefined),
      },
      () => SEND_ID,
      5,
    );
    // The page's clock is the test's: the read's limit runs out when it is moved, nothing really waits.
    const outcome = api.send('s1', { message: 'go on' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await new Promise<void>(resolve => setImmediate(resolve));
    await advance(10);
    expect(await outcome).toMatchObject({ code: SEND_UNCONFIRMED_CODE });
    expect(posts()).toHaveLength(1);
    // The hung read itself was let go, not only waited out.
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  test('looks that each take three seconds: the first no stands by eight seconds, the last look cut to what is left', async () => {
    // A clock the row moves by hand: every pause, every answer and every limit is an event on it, and nothing really waits.
    let now = 0;
    const events: { at: number; run: () => void; live: boolean }[] = [];
    const at = (ms: number, run: () => void): (() => void) => {
      const event = { at: now + ms, run, live: true };
      events.push(event);
      return () => {
        event.live = false;
      };
    };
    let looks = 0;
    const client = {
      call: async (route: string, input?: { readonly signal?: AbortSignal }) => {
        if (route.startsWith('POST')) throw unconfirmed();
        looks += 1;
        return await new Promise((resolve, reject) => {
          const cancel = at(3_000, () => resolve(record('unaccounted', { unaccountedReason: 'landing_unconfirmed' })));
          input?.signal?.addEventListener('abort', () => {
            cancel();
            reject(new Error('aborted'));
          });
        });
      },
    };
    const api = composerApi(client as never, {
      requestId: () => SEND_ID,
      nowMs: () => now,
      wait: async ms => await new Promise<void>(resolve => at(ms, resolve)),
      after: at,
    });
    let outcome: unknown = 'pending';
    void api.send('s1', { message: 'go on' }).then(
      () => {
        outcome = 'sent';
      },
      (error: unknown) => {
        outcome = error;
      },
    );
    while (outcome === 'pending') {
      await new Promise<void>(resolve => setImmediate(resolve));
      const next = events.filter(event => event.live).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      next.live = false;
      now = Math.max(now, next.at);
      next.run();
    }
    expect(outcome).toMatchObject({ code: SEND_UNCONFIRMED_CODE });
    expect(now).toBeLessThanOrEqual(8_000);
    expect(looks).toBe(3);
  });

  test('the reads after a refusal each have a limit: a queue that does not answer does not keep the words out of the box', async () => {
    const api = composerApi({ call: () => new Promise(() => undefined) } as never, { requestId: () => SEND_ID });
    const outcome = api.keptNotSent('s1', SEND_ID).then(
      () => 'answered',
      (error: unknown) => error,
    );
    await new Promise<void>(resolve => setImmediate(resolve));
    await advance(3_500);
    expect(await outcome).toBeInstanceOf(Error);
  });

  test('no, and it never lands: the first no stands after eight seconds, nothing was sent twice', async () => {
    const { api, waits, posts } = apiOver({
      post: () => {
        throw unconfirmed();
      },
      get: () => record('unaccounted', { unaccountedReason: 'landing_unconfirmed' }),
    });
    await expect(api.send('s1', { message: 'go on' })).rejects.toMatchObject({ code: SEND_UNCONFIRMED_CODE });
    expect(waits.reduce((all, wait) => all + wait, 0)).toBeGreaterThanOrEqual(8_000);
    expect(posts()).toHaveLength(1);
  });

  test('cancelled, withdrawn or timed out: the first no stands at once', async () => {
    for (const answer of [record('cancelled'), record('accepted', { withdrawn: true }), record('timed_out')]) {
      const { api, waits } = apiOver({
        post: () => {
          throw unconfirmed();
        },
        get: () => answer,
      });
      await expect(api.send('s1', { message: 'go on' })).rejects.toMatchObject({ code: SEND_UNCONFIRMED_CODE });
      expect(waits).toEqual([400]);
    }
  });

  test('the read itself fails, or there is no record: as today, the first no stands', async () => {
    for (const get of [
      () => {
        throw new DaemonCallError(500, 'broken', 'broken');
      },
      () => {
        throw new DaemonCallError(404, 'not_found', 'no such send');
      },
    ]) {
      const { api, posts } = apiOver({
        post: () => {
          throw unconfirmed();
        },
        get,
      });
      await expect(api.send('s1', { message: 'go on' })).rejects.toMatchObject({ code: SEND_UNCONFIRMED_CODE });
      expect(posts()).toHaveLength(1);
    }
  });

  test('a not-sure answer that names another send is nobody’s to wait for, and a refusal is never read again', async () => {
    const other = apiOver({
      post: () => {
        throw unconfirmed('send-of-someone-else');
      },
      get: () => record('delivered'),
    });
    await expect(other.api.send('s1', { message: 'go on' })).rejects.toMatchObject({ code: SEND_UNCONFIRMED_CODE });
    expect(other.calls.filter(call => call.route.startsWith('GET'))).toHaveLength(0);
    const refused = apiOver({
      post: () => {
        throw new DaemonCallError(400, 'invalid_request', 'no');
      },
      get: () => record('delivered'),
    });
    await expect(refused.api.send('s1', { message: 'go on' })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(refused.calls.filter(call => call.route.startsWith('GET'))).toHaveLength(0);
  });

  test('the words that failed go again under the SAME id: Retry never makes the agent read them twice', async () => {
    let first = true;
    const { api, posts } = apiOver(
      {
        post: () => {
          if (first) {
            first = false;
            throw unconfirmed();
          }
          return { ferret: 's1', disposition: 'delivered', sendId: SEND_ID };
        },
        get: () => record('unaccounted', { unaccountedReason: 'landing_unconfirmed' }),
      },
      () => (first ? SEND_ID : 'a-new-one'),
    );
    await expect(api.send('s1', { message: 'go on' })).rejects.toBeDefined();
    await api.send('s1', { message: 'go on' });
    const ids = posts().map(call => (call.body as { sendId: string }).sendId);
    expect(ids).toEqual([SEND_ID, SEND_ID]);
  });
});

class Memory implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const daemon = daemonConnection('unsure');
const outboxes: DaemonOutbox[] = [];
afterEach(() => {
  for (const made of outboxes.splice(0)) made.stop();
});
const quiet = { onRecovered: () => () => undefined, onOnline: () => () => undefined };

/** The shipped composer over an outbox, whose send answers `send_unconfirmed`, and whose read of the send is `read`. */
const unsureComposer = async (
  read: () => SendRecord | undefined | Error,
  store = new DaemonDraftStore(new Memory()),
  late: { readonly fast: number; readonly slow: number } = { fast: 120_000, slow: 15_000 },
) => {
  const daemonOutbox = createDaemonOutbox({
    daemonId: daemon.daemonId,
    backend: new MemoryOutboxBackend(),
    environment: quiet,
  });
  outboxes.push(daemonOutbox);
  await daemonOutbox.outbox.drainAll();
  await new Promise<void>(resolve => setImmediate(resolve));
  const posts: unknown[] = [];
  const sender: OutboxSender = {
    send: async (_ferret, input, requestId) => {
      posts.push([input, requestId]);
      throw unconfirmed(requestId);
    },
    upload: async () => {
      throw new Error('no files here');
    },
  };
  const sent: unknown[] = [];
  const reads: string[] = [];
  const api = {
    // The outbox sends through the api it is handed with the press: it answers "not sure" under the id of the row on screen.
    send: async (...args: Parameters<OutboxSender['send']>) => await sender.send(...args),
    readSend: async (_ferret: string, sendId: string) => {
      reads.push(sendId);
      const answer = read();
      if (answer instanceof Error) throw answer;
      return answer;
    },
    retrySend: async (_ferret: string, sendId: string, force?: boolean) => {
      posts.push(['retry', sendId, force]);
      return record('delivered');
    },
    submitSend: async () => record('delivered'),
    cancelSend: async () => record('cancelled'),
  };
  const draw = (): ReactElement => (
    <SendOutboxProvider daemonId={daemon.daemonId} outbox={daemonOutbox} sender={sender}>
      <Composer
        api={api as never}
        daemon={daemon}
        draftStore={store}
        ferretId="s1"
        lateLookMs={5}
        lateFastForMs={late.fast}
        lateSlowLookMs={late.slow}
        onSent={event => sent.push(event)}
      />
    </SendOutboxProvider>
  );
  const tree = render(draw());
  const type = (value: string) =>
    run(() =>
      tree.root
        .findByType('textarea')
        .props.onChange({ currentTarget: { value, selectionStart: value.length, selectionEnd: value.length } }),
    );
  const submit = async () =>
    await runAsync(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  const boxText = (): string => tree.root.findByType('textarea').props.value as string;
  const noticeStands = (): boolean =>
    tree.root.findAll(node => node.type === 'section' && node.props['data-unconfirmed-send'] !== undefined).length > 0;
  return { tree, type, submit, boxText, noticeStands, posts, sent, reads, store, draw };
};

describe('the words a question form hands to the box', () => {
  test('they go by the box’s own road, as the message they are: once, under the id of the row', async () => {
    const box = await unsureComposer(() => record('delivered'));
    box.type('and please do it before lunch');
    const target = composerQuoteTarget(daemonFerretScope({ daemonId: daemon.daemonId }, 's1'));
    expect(target?.sendDraft).toBeDefined();
    await runAsync(async () => {
      target?.sendDraft?.();
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    await settleUntil(
      () => box.posts.length === 1,
      () => `the one send (the sends: ${JSON.stringify(box.posts)})`,
      runAsync,
    );
    const [input, id] = box.posts[0] as [{ message: string }, string];
    expect(input.message).toBe('and please do it before lunch');
    expect(id).not.toBe('');
  });
});

describe('the notice of a send the daemon was not sure of, when that send lands after all', () => {
  test('delivered a moment after the words came back: the notice goes, exactly those words leave the box, nothing is sent again', async () => {
    let landed = false;
    const box = await unsureComposer(() => (landed ? record('delivered') : record('unaccounted')));
    box.type('go on with the photos');
    await box.submit();
    await settleUntil(
      () => box.noticeStands(),
      () => `the notice (the sends: ${JSON.stringify(box.posts)}, the box: ${box.boxText()})`,
      runAsync,
    );
    expect(box.boxText()).toBe('go on with the photos');
    landed = true;
    await advance(5);
    await settleUntil(() => !box.noticeStands(), 'the notice to go', runAsync);
    expect(box.boxText()).toBe('');
    expect(box.posts).toHaveLength(1);
    expect(box.sent).toHaveLength(1);
  });

  test('words typed behind the given-back ones on a line of their own stay, letter for letter; only the sent words and that break go', async () => {
    let landed = false;
    const box = await unsureComposer(() => (landed ? record('delivered') : record('unaccounted')));
    box.type('go on with the photos');
    await box.submit();
    await settleUntil(
      () => box.noticeStands(),
      () => `the notice (the box: ${box.boxText()})`,
      runAsync,
    );
    box.type(`${box.boxText()}\nand one more thing, with  two spaces`);
    landed = true;
    await advance(5);
    await settleUntil(() => !box.noticeStands(), 'the notice to go', runAsync);
    expect(box.boxText()).toBe('and one more thing, with  two spaces');
  });

  test('a letter typed behind the given-back words, or one taken out: the box stays exactly as it is', async () => {
    for (const edit of [(text: string) => `${text}!`, (text: string) => text.slice(1)]) {
      let landed = false;
      const box = await unsureComposer(() => (landed ? record('delivered') : record('unaccounted')));
      box.type('go on with the photos');
      await box.submit();
      await settleUntil(
        () => box.noticeStands(),
        () => `the notice (the sends: ${JSON.stringify(box.posts)}, the box: ${box.boxText()})`,
        runAsync,
      );
      box.type(edit(box.boxText()));
      const edited = box.boxText();
      landed = true;
      await advance(5);
      await settleUntil(() => !box.noticeStands(), 'the notice to go', runAsync);
      expect(box.boxText()).toBe(edited);
    }
  });

  test('it never lands: the words are back and the notice stands, nothing lost, and the page that closed in between loses nothing', async () => {
    const store = new DaemonDraftStore(new Memory());
    const box = await unsureComposer(() => record('unaccounted'), store);
    box.type('go on with the photos');
    await box.submit();
    await settleUntil(
      () => box.noticeStands(),
      () => `the notice (the sends: ${JSON.stringify(box.posts)}, the box: ${box.boxText()})`,
      runAsync,
    );
    for (let look = 0; look < 12; look += 1) await advance(5);
    expect(box.noticeStands()).toBe(true);
    expect(box.boxText()).toBe('go on with the photos');
    run(() => box.tree.unmount());
    // A page drawn anew: the saved draft is the words.
    const again = render(
      <Composer daemon={daemon} draftStore={store} ferretId="s1" api={{ send: async () => ({}) as never }} />,
    );
    expect(again.root.findByType('textarea').props.value).toBe('go on with the photos');
    run(() => again.unmount());
  });

  test('the read fails: as today, the notice stands and the words stay', async () => {
    const box = await unsureComposer(() => new Error('no carrier'));
    box.type('go on with the photos');
    await box.submit();
    await settleUntil(
      () => box.noticeStands(),
      () => `the notice (the sends: ${JSON.stringify(box.posts)}, the box: ${box.boxText()})`,
      runAsync,
    );
    for (let look = 0; look < 12; look += 1) await advance(5);
    expect(box.noticeStands()).toBe(true);
    expect(box.boxText()).toBe('go on with the photos');
    expect(box.reads.length).toBeGreaterThan(1);
  });

  test('Retry still goes under the same id, and the notice is the one thing that answers it', async () => {
    const box = await unsureComposer(() => record('unaccounted'));
    box.type('go on with the photos');
    await box.submit();
    await settleUntil(
      () => box.noticeStands(),
      () => `the notice (the sends: ${JSON.stringify(box.posts)}, the box: ${box.boxText()})`,
      runAsync,
    );
    const retry = box.tree.root.findAll(
      node => node.type === 'button' && [node.props.children].flat().join('') === 'Send again',
    )[0];
    await runAsync(async () => await retry?.props.onClick());
    expect(box.posts.at(-1)).toEqual(['retry', (box.posts[0] as readonly unknown[])[1], true]);
  });
});

describe('a send into a ferret at work stays unsure for long: after the fast reading the notice is read slowly, while the page is in sight', () => {
  const standing = async (box: Awaited<ReturnType<typeof unsureComposer>>): Promise<void> => {
    box.type('go on with the photos');
    await box.submit();
    await settleUntil(
      () => box.noticeStands(),
      () => `the notice (the box: ${box.boxText()})`,
      runAsync,
    );
  };

  test('it lands long after the fast reading: still seen, the notice goes and the sent words with it', async () => {
    let landed = false;
    const box = await unsureComposer(() => (landed ? record('delivered') : record('unaccounted')), undefined, {
      fast: 20,
      slow: 50,
    });
    await standing(box);
    await advance(200);
    expect(box.noticeStands()).toBe(true);
    landed = true;
    await advance(50);
    await settleUntil(() => !box.noticeStands(), 'the notice to go', runAsync);
    expect(box.boxText()).toBe('');
    expect(box.posts).toHaveLength(1);
  });

  test('after the fast reading it asks once a slow step, not every fast one', async () => {
    const box = await unsureComposer(() => record('unaccounted'), undefined, { fast: 20, slow: 50 });
    await standing(box);
    // The fast reading: a look at every step, one look to a turn of the clock.
    for (let step = 0; step < 6; step += 1) await advance(5);
    const before = box.reads.length;
    // A hundred milliseconds of slow reading: one look every fifty, never one every five.
    for (let step = 0; step < 10; step += 1) await advance(10);
    const slow = box.reads.length - before;
    expect(slow).toBeGreaterThanOrEqual(1);
    expect(slow).toBeLessThanOrEqual(3);
    expect(box.noticeStands()).toBe(true);
  });

  test('a page nobody is looking at does not ask, and asks again once it is in sight', async () => {
    const box = await unsureComposer(() => record('unaccounted'), undefined, { fast: 20, slow: 50 });
    await standing(box);
    const state = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      await advance(30);
      const hidden = box.reads.length;
      await advance(500);
      expect(box.reads.length).toBe(hidden);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      await advance(100);
      expect(box.reads.length).toBeGreaterThan(hidden);
    } finally {
      if (state === undefined) Reflect.deleteProperty(document, 'visibilityState');
      else Object.defineProperty(document, 'visibilityState', state);
    }
  });
});
