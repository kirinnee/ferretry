import { describe, expect, test } from 'bun:test';
import type { HeldConfig, Log } from '../../../contract/ports.ts';
import {
  HELD_KEY_PREFIX,
  RETRY_MS,
  HIDDEN_SENTENCE,
  type HeldRequestAsks,
  type HeldRequestInput,
  heldChanges,
  heldKeyOf,
  heldRequestOf,
  heldRequests,
} from '../../../host/config/held-requests.ts';
import type { ConfigFileMove } from '../../../host/config/state-change.ts';

/** Fake only: shaped like a key, never one. */
const FAKE_SECRET =
  'sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

const edit = (
  path: string,
  etag: string,
  sentences: readonly string[] = ['raises the limit from 5 to 50'],
): HeldConfig => ({
  id: `${path}@${etag}`,
  plugin: 'voice',
  path,
  etag,
  removal: false,
  sentences,
});

interface Ask {
  readonly id: string;
  readonly key: string;
  readonly input: HeldRequestInput;
  state: 'open' | 'dismissed';
  ended?: string;
}

/** An in-memory Asks that keeps one Request per raise key, as the real store does. */
function fakeAsks(): HeldRequestAsks & {
  readonly asks: Ask[];
  readonly raised: HeldRequestInput[];
  failRaises: number;
} {
  const asks: Ask[] = [];
  const raised: HeldRequestInput[] = [];
  const self = {
    asks,
    raised,
    failRaises: 0,
    raiseRequest: async (input: HeldRequestInput, meta: { readonly requestId: string }) => {
      if (self.failRaises > 0) {
        self.failRaises -= 1;
        throw new Error('asks is busy');
      }
      raised.push(input);
      const made: Ask = { id: `A${String(asks.length + 1)}`, key: input.raiseKey, input, state: 'open' };
      void meta;
      asks.push(made);
      return { id: made.id };
    },
    endRequest: async (ref: string, reason: 'resolved' | 'cleared') => {
      const found = asks.find(ask => ask.id === ref);
      if (found === undefined || found.ended !== undefined) return { ended: false };
      found.ended = reason;
      found.state = 'dismissed';
      return { ended: true };
    },
    find: async (query: { readonly key?: string; readonly keyPrefix?: string; readonly state: readonly string[] }) => {
      const rows = asks
        .filter(ask => query.state.includes(ask.state))
        .filter(ask => (query.key === undefined ? true : ask.key === query.key))
        .filter(ask => (query.keyPrefix === undefined ? true : ask.key.startsWith(query.keyPrefix)))
        .map(ask => ({ id: ask.id }));
      return { rows, next: null };
    },
    show: async (ref: string) => {
      const found = asks.find(ask => ask.id === ref);
      return found === undefined ? undefined : { raiseKey: found.key };
    },
  };
  return self as unknown as HeldRequestAsks & { asks: Ask[]; raised: HeldRequestInput[]; failRaises: number };
}

function harness(options: { asks?: () => HeldRequestAsks | undefined; held?: HeldConfig[] } = {}) {
  const held: HeldConfig[] = options.held ?? [];
  const asks = fakeAsks();
  const lines: string[] = [];
  const log: Log = {
    debug: () => undefined,
    info: m => void lines.push(`info ${m}`),
    warn: (m, fields) => void lines.push(`warn ${m} ${JSON.stringify(fields ?? {})}`),
    error: () => undefined,
    child: () => log,
  };
  const timers: { readonly ms: number; readonly fn: () => void; cancelled: boolean }[] = [];
  let listener: ((plugin: string, move: ConfigFileMove) => void) | undefined;
  const raiser = heldRequests({
    held: () => held,
    onStateChange: next => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    asks: options.asks ?? (() => asks),
    after: (ms, fn) => {
      const timer = { ms, fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    log,
  });
  const move = (path: string, state: ConfigFileMove['change']['state']): void =>
    listener?.('voice', { path, change: { state, etag: 'e' } });
  const fire = (): void =>
    timers
      .filter(timer => !timer.cancelled)
      .at(-1)
      ?.fn();
  return { held, asks, lines, raiser, move, timers, fire, listening: () => listener !== undefined };
}

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await Bun.sleep(0);
};

describe('the Request for one held edit', () => {
  test('is a Requests-place loosened-limit Request that never expires, defaults to no yes and recommends Refuse', () => {
    const input = heldRequestOf(edit('voice.yaml', 'etag-1'));
    expect(input.request).toMatchObject({
      place: 'request',
      cause: 'other',
      kind: 'loosened-limit',
      default: 'wait-for-reset',
      yes: ['allow'],
    });
    expect('expiresAt' in input.request).toBe(false);
    expect(input.round.action.recommended).toBe('refuse');
    expect(input.round.action.options.map(option => option.id)).toEqual(['allow', 'refuse']);
    expect(input.round.action.why).toContain('raises the limit from 5 to 50');
    expect(input.round.action.why).toContain('Allow it only if you meant it');
    expect(input.title).toBe('Held change to voice.yaml');
    expect(input.request.problemKey).toBe(input.raiseKey);
    expect(input.request.problemKey).toMatch(/^config-held:[0-9a-f]{24}$/u);
  });

  test("names the daemon's sentences, one line each", () => {
    const input = heldRequestOf(
      edit('voice.yaml', 'e', ['raises the limit from 5 to 50', 'turns voice on']),
      undefined,
    );
    expect(input.context).toContain('- raises the limit from 5 to 50\n- turns voice on');
  });

  test('one edit is one key, and another etag or path is another', () => {
    expect(heldKeyOf(edit('a.yaml', '1'))).toBe(heldKeyOf(edit('a.yaml', '1', ['another sentence'])));
    expect(heldKeyOf(edit('a.yaml', '1'))).not.toBe(heldKeyOf(edit('a.yaml', '2')));
    expect(heldKeyOf(edit('a.yaml', '1'))).not.toBe(heldKeyOf(edit('b.yaml', '1')));
    expect(heldKeyOf(edit('a.yaml', '1')).startsWith(HELD_KEY_PREFIX)).toBe(true);
  });

  test('says who made it when the credential named a ferret, and that it is not known otherwise', () => {
    expect(heldRequestOf(edit('v.yaml', 'e'), { ferret: 'wren' }).context).toContain('Made by the ferret :wren');
    const unknown = heldRequestOf(edit('v.yaml', 'e')).context;
    expect(unknown).toContain('Who made it is not known');
    expect(unknown).toContain("outside Ferretry's agent door");
  });

  test('says a removal is a removal', () => {
    const input = heldRequestOf({ ...edit('voice.yaml', 'e'), removal: true }, undefined);
    expect(input.premise.startsWith('The removal of voice.yaml')).toBe(true);
  });

  test('never carries a credential-looking sentence, only that one was involved', () => {
    const input = heldRequestOf(
      edit('voice.yaml', 'e', [`sets apiKey to ${FAKE_SECRET}`, 'raises the limit from 5 to 50']),
      undefined,
    );
    const everything = JSON.stringify(input);
    expect(everything).not.toContain(FAKE_SECRET);
    expect(everything).not.toContain('sk-ant');
    expect(input.context).toContain(`- ${HIDDEN_SENTENCE}`);
    expect(input.context).toContain('- raises the limit from 5 to 50');
    expect(input.round.action.why).not.toContain(FAKE_SECRET);
  });

  test('keeps a secret NAME (a reference), which is not a value', () => {
    const input = heldRequestOf(
      edit('voice.yaml', 'e', ['names the secret VOICE_KEY, which only the owner may add to a configuration']),
      undefined,
    );
    expect(input.context).toContain('names the secret VOICE_KEY');
  });

  test('bounds, flattens and counts the sentences', () => {
    const lines = heldChanges([
      `a\nb\u0000c   d`,
      'x'.repeat(1_000),
      ...Array.from({ length: 20 }, (_, index) => `s${String(index)}`),
    ]);
    expect(lines[0]).toBe('- a b c d');
    expect(lines[1]?.length).toBeLessThanOrEqual(2 + 240);
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(lines).toHaveLength(13);
    expect(lines.at(-1)).toBe('- and 10 more');
    expect(heldChanges([''])).toEqual(['- a change this machine did not describe']);
  });
});

describe('raising', () => {
  test('boot raises one Request per held edit, and a second look raises nothing new', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1'), edit('limits.yaml', 'e2')] });
    h.raiser.start();
    await settle();
    expect(h.asks.raised.map(input => input.title)).toEqual([
      'Held change to voice.yaml',
      'Held change to limits.yaml',
    ]);
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(2);
  });

  test('a restart finds the Request again and raises nothing', async () => {
    const first = harness({ held: [edit('voice.yaml', 'e1')] });
    first.raiser.start();
    await settle();
    const second = harness({ held: [edit('voice.yaml', 'e1')] });
    const again = heldRequests({
      held: () => second.held,
      onStateChange: () => () => undefined,
      asks: () => first.asks,
      log: quiet,
    });
    again.start();
    await settle();
    expect(first.asks.raised).toHaveLength(1);
    expect(again.about(edit('voice.yaml', 'e1')).ask).toBe('A1');
  });

  test('a Request the owner closed is not raised again for the same edit', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    const first = h.asks.asks[0];
    if (first !== undefined) first.state = 'dismissed';
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
  });

  test('a move that is not held, of a file with no Request, does nothing', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('other.yaml', 'valid');
    await settle();
    expect(h.asks.raised).toHaveLength(0);
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
  });

  test('a raise that fails is said by path only and tried again on the next move', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1', [`sets apiKey to ${FAKE_SECRET}`])] });
    h.asks.failRaises = 1;
    h.raiser.start();
    await settle();
    expect(h.asks.raised).toHaveLength(0);
    expect(h.lines.join('\n')).toContain('could not be raised');
    expect(h.lines.join('\n')).toContain('voice.yaml');
    expect(h.lines.join('\n')).not.toContain(FAKE_SECRET);
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
  });

  test('a failed try is made again by itself after a while (Asks may still be opening), and not before', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.asks.failRaises = 2;
    h.raiser.start();
    await settle();
    expect(h.asks.raised).toHaveLength(0);
    expect(h.timers.map(timer => timer.ms)).toEqual([RETRY_MS]);
    h.fire();
    await settle();
    expect(h.asks.raised).toHaveLength(0);
    expect(h.timers.map(timer => timer.ms)).toEqual([RETRY_MS, RETRY_MS]);
    h.fire();
    await settle();
    expect(h.asks.raised).toHaveLength(1);
    // Nothing failed, so nothing is armed again.
    expect(h.timers).toHaveLength(2);
  });

  test('a pending retry is dropped when stopping, and when a move reconciles first', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.asks.failRaises = 1;
    const stop = h.raiser.start();
    await settle();
    expect(h.timers).toHaveLength(1);
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.timers[0]?.cancelled).toBe(true);
    expect(h.asks.raised).toHaveLength(1);
    h.asks.failRaises = 1;
    h.held.splice(0, 1, edit('voice.yaml', 'e2'));
    h.move('voice.yaml', 'held');
    await settle();
    const armed = h.timers.at(-1);
    stop();
    expect(armed?.cancelled).toBe(true);
  });

  test('stopping stops listening', async () => {
    const h = harness();
    const stop = h.raiser.start();
    expect(h.listening()).toBe(true);
    stop();
    expect(h.listening()).toBe(false);
  });
});

describe('who made it', () => {
  test('names the ferret the credential gave, once the agent door says the edit was held', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    const settleWrite = h.raiser.writing('wren', 'voice.yaml');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    // The write has not returned: the owner is not shown a Request that cannot yet say who made it.
    expect(h.asks.raised).toHaveLength(0);
    settleWrite('e1');
    await settle();
    expect(h.asks.raised[0]?.context).toContain('Made by the ferret :wren');
    expect(h.raiser.about(edit('voice.yaml', 'e1'))).toEqual({ ask: 'A1', madeBy: 'wren' });
  });

  test('a write that was not held names nobody, and an edit nobody claimed has no author', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    const done = h.raiser.writing('wren', 'voice.yaml');
    done(undefined);
    h.held.push(edit('voice.yaml', 'e9'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised[0]?.context).toContain('Who made it is not known');
    expect(h.raiser.about(edit('voice.yaml', 'e9')).madeBy).toBeUndefined();
  });

  test('another ferret writing the same path does not take the first one’s edit', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.raiser.writing('wren', 'voice.yaml')('e1');
    h.raiser.writing('otter', 'voice.yaml')('e2');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised[0]?.context).toContain(':wren');
    expect(h.asks.raised[0]?.context).not.toContain(':otter');
  });

  test('keeps a bounded number of authors', async () => {
    const h = harness();
    for (let index = 0; index < 250; index += 1) h.raiser.writing('wren', 'voice.yaml')(`e${String(index)}`);
    expect(h.raiser.about(edit('voice.yaml', 'e0')).madeBy).toBeUndefined();
    expect(h.raiser.about(edit('voice.yaml', 'e249')).madeBy).toBe('wren');
  });
});

describe('closing', () => {
  test('ends the Request when the edit is confirmed or discarded', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks[0]?.ended).toBe('resolved');
    expect(h.raiser.about(edit('voice.yaml', 'e1')).ask).toBeUndefined();
  });

  test('ends the first Request when the edit changed, and raises its own for the new one', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    h.held.splice(0, 1, edit('voice.yaml', 'e2', ['raises the limit from 5 to 80']));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.asks[0]?.ended).toBe('cleared');
    expect(h.asks.asks[1]?.input.context).toContain('raises the limit from 5 to 80');
    expect(h.asks.asks[1]?.ended).toBeUndefined();
  });

  test('the boot sweep ends a Request whose edit is gone and keeps one whose edit is still held', async () => {
    const before = harness({ held: [edit('voice.yaml', 'e1'), edit('limits.yaml', 'e2')] });
    before.raiser.start();
    await settle();
    const after = heldRequests({
      held: () => [edit('limits.yaml', 'e2')],
      onStateChange: () => () => undefined,
      asks: () => before.asks,
      log: quiet,
    });
    after.start();
    await settle();
    expect(before.asks.asks.map(ask => ask.ended)).toEqual(['cleared', undefined]);
    expect(before.asks.raised).toHaveLength(2);
  });

  test('a Request that cannot be ended yet is kept and ended by the next move', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    const end = h.asks.endRequest;
    let fail = true;
    h.asks.endRequest = async (...args) => {
      if (fail) throw new Error('busy');
      return await (end as NonNullable<typeof end>)(...args);
    };
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.lines.join('\n')).toContain('could not be ended');
    expect(h.asks.asks[0]?.ended).toBeUndefined();
    fail = false;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks[0]?.ended).toBe('resolved');
  });
});

describe('with Asks off', () => {
  test('raises nothing, says so once and is not live', async () => {
    const h = harness({ asks: () => undefined, held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.raiser.live()).toBe(false);
    expect(h.lines.filter(line => line.includes('not raised as requests'))).toHaveLength(1);
  });

  test('an Asks that takes no Requests is the same', async () => {
    const asks = fakeAsks();
    (asks as { raiseRequest?: unknown }).raiseRequest = undefined;
    const h = harness({ asks: () => asks, held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    expect(h.raiser.live()).toBe(false);
    expect(asks.asks).toHaveLength(0);
  });

  test('is live once Asks is bound', () => {
    expect(harness().raiser.live()).toBe(true);
  });
});

describe('the boot sweep and the reconcile fail soft', () => {
  test('reads every page of the earlier Requests', async () => {
    const before = harness({ held: [edit('a.yaml', '1'), edit('b.yaml', '1'), edit('c.yaml', '1')] });
    before.raiser.start();
    await settle();
    const find = before.asks.find.bind(before.asks);
    const paged: HeldRequestAsks = {
      ...before.asks,
      find: async query => {
        const all = (await find({ ...query, limit: 200 })).rows;
        const at = query.cursor === undefined ? 0 : Number(query.cursor);
        return { rows: all.slice(at, at + 1), next: at + 1 < all.length ? String(at + 1) : null };
      },
      show: before.asks.show.bind(before.asks),
    };
    const after = heldRequests({
      held: () => [edit('b.yaml', '1')],
      onStateChange: () => () => undefined,
      asks: () => paged,
      log: quiet,
    });
    after.start();
    await settle();
    expect(before.asks.asks.map(ask => ask.ended)).toEqual(['cleared', undefined, 'cleared']);
  });

  test('a sweep that cannot read is said and tried again by the next move', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    const real = h.asks.find.bind(h.asks);
    let failing = true;
    h.asks.find = async query => {
      if (failing && query.keyPrefix !== undefined) throw new Error('busy');
      return await real(query);
    };
    h.raiser.start();
    await settle();
    expect(h.lines.join('\n')).toContain('could not be listed');
    failing = false;
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
  });

  test('a reconcile that throws is said and does not stop later ones', async () => {
    let throws = true;
    const h = harness();
    const raiser = heldRequests({
      held: () => {
        if (throws) throw new Error('writer gone');
        return [edit('voice.yaml', 'e1')];
      },
      onStateChange: () => () => undefined,
      asks: () => h.asks,
      log: {
        ...quiet,
        warn: m => void h.lines.push(`warn ${m}`),
      },
    });
    raiser.start();
    await settle();
    expect(h.lines.join('\n')).toContain('could not be reconciled');
    throws = false;
    raiser.start();
    await settle();
    expect(h.asks.raised).toHaveLength(1);
  });
});

describe('a waiting edit that is saved over (the same file, another etag)', () => {
  test('a patch beside it that leaves the same sentences keeps ONE Request, now for the current edit, and tells nobody twice', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.raiser.writing('wren', 'voice.yaml')('e1');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
    // The owner patches another field: a new etag, the same loosening.
    h.held.splice(0, 1, edit('voice.yaml', 'e2'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
    expect(h.asks.asks[0]?.ended).toBeUndefined();
    // Allow now names the current edit, and the card still says who made it.
    expect(h.raiser.about(edit('voice.yaml', 'e2'))).toEqual({ ask: 'A1', madeBy: 'wren', withOwnSave: true });
    expect(h.raiser.about(edit('voice.yaml', 'e1')).ask).toBeUndefined();
    // When that edit is confirmed, the one Request ends, once.
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['resolved']);
  });

  test('the same sentences from a ferret’s own new write keep the one Request and name that ferret alone', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.raiser.writing('wren', 'voice.yaml')('e1');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    h.raiser.writing('otter', 'voice.yaml')('e2');
    h.held.splice(0, 1, edit('voice.yaml', 'e2'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
    expect(h.raiser.about(edit('voice.yaml', 'e2'))).toEqual({ ask: 'A1', madeBy: 'otter' });
  });

  test('after the person saved over a ferret’s edit with other sentences, the new Request says the ferret, and your own save', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.raiser.writing('wren', 'voice.yaml')('e1');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    h.held.splice(0, 1, edit('voice.yaml', 'e2', ['raises the limit from 5 to 50', 'turns voice on']));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['cleared', undefined]);
    expect(h.asks.raised[1]?.context).toContain('Made by the ferret :wren, and your own save');
    expect(h.asks.raised[1]?.context).toContain('- turns voice on');
    expect(h.raiser.about(edit('voice.yaml', 'e2', ['raises the limit from 5 to 50', 'turns voice on']))).toMatchObject(
      {
        madeBy: 'wren',
        withOwnSave: true,
      },
    );
    // A third save by the person that only narrows it keeps that Request and keeps saying so.
    h.held.splice(0, 1, edit('voice.yaml', 'e3', ['turns voice on']));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(2);
    expect(h.raiser.about(edit('voice.yaml', 'e3', ['turns voice on']))).toMatchObject({
      ask: 'A2',
      madeBy: 'wren',
      withOwnSave: true,
    });
  });

  test('where the first edit’s author was not known, the new one does not guess', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    h.held.splice(0, 1, edit('voice.yaml', 'e2', ['turns voice on']));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised[1]?.context).toContain('Who made it is not known');
    expect(h.asks.raised[1]?.context).not.toContain('your own save');
  });

  test('a save that no longer loosens ends the waiting as settled, not refused', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.raiser.writing('wren', 'voice.yaml')('e1');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    // The person saved a whole text that drops the loosening: nothing is held any more, the file is valid.
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks[0]?.ended).toBe('resolved');
    expect(h.asks.asks).toHaveLength(1);
  });

  test('a same-sentence re-key survives a failed end elsewhere and names the current edit on the next boot only by its own key', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    h.held.splice(0, 1, edit('voice.yaml', 'e2'));
    h.move('voice.yaml', 'held');
    await settle();
    // A restart: the Request carries the first key, the edit holds the second: the old Request is ended and a new one is raised.
    const again = heldRequests({
      held: () => h.held,
      onStateChange: () => () => undefined,
      asks: () => h.asks,
      log: quiet,
    });
    again.start();
    await settle();
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['cleared', undefined]);
  });
});

describe('one Request per file: a save over part of a waiting edit', () => {
  const two = ['raises the limit from 5 to 50', 'turns voice on'];

  test('fewer sentences at a new etag update the SAME Request in place: ferret kept, your own save said, no second push', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.raiser.writing('wren', 'voice.yaml')('e1');
    h.held.push(edit('voice.yaml', 'e1', two));
    h.move('voice.yaml', 'held');
    await settle();
    // The person's field save replaced the second sentence: one sentence of the ferret's remains.
    h.held.splice(0, 1, edit('voice.yaml', 'e2', ['raises the limit from 5 to 50']));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
    expect(h.asks.asks[0]?.ended).toBeUndefined();
    expect(h.raiser.about(edit('voice.yaml', 'e2'))).toEqual({ ask: 'A1', madeBy: 'wren', withOwnSave: true });
    // And once more, down to nothing waiting: settled, once.
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['resolved']);
  });

  test('a sentence that gains something new is a new Request, with the old one ended as changed', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.held.push(edit('voice.yaml', 'e1', two));
    h.move('voice.yaml', 'held');
    await settle();
    h.held.splice(0, 1, edit('voice.yaml', 'e2', ['raises the limit from 5 to 80']));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['cleared', undefined]);
    expect(h.asks.raised).toHaveLength(2);
  });

  test('re-keyed more than once, the Request stays one and keeps its first ferret', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    h.raiser.writing('wren', 'voice.yaml')('e1');
    h.held.push(edit('voice.yaml', 'e1', two));
    h.move('voice.yaml', 'held');
    await settle();
    for (const [etag, sentences] of [
      ['e2', two],
      ['e3', [two[0] as string]],
      ['e4', [two[0] as string]],
    ] as const) {
      h.held.splice(0, 1, edit('voice.yaml', etag, sentences));
      h.move('voice.yaml', 'held');
      await settle();
    }
    expect(h.asks.raised).toHaveLength(1);
    expect(h.raiser.about(edit('voice.yaml', 'e4'))).toEqual({ ask: 'A1', madeBy: 'wren', withOwnSave: true });
  });
});
