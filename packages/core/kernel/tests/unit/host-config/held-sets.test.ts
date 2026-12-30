import { describe, expect, test } from 'bun:test';
import type { HeldConfig, Log } from '../../../contract/ports.ts';
import { heldMakersFile, heldMakersStore } from '../../../host/config/held-makers.ts';
import {
  type HeldRequestAsks,
  type HeldRequestInput,
  type HeldWriter,
  heldRequests,
} from '../../../host/config/held-requests.ts';
import {
  makerOf,
  parseSetKey,
  SET_KEY_PREFIX,
  SET_MAX,
  SET_MAX_WAIT_MS,
  SET_QUIET_MS,
  setKeyOf,
} from '../../../host/config/held-sets.ts';
import type { ConfigFileMove } from '../../../host/config/state-change.ts';

const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
};

interface Ask {
  readonly id: string;
  readonly key: string;
  readonly input: HeldRequestInput;
  state: 'open' | 'dismissed';
  closeReason?: string;
  ended?: string;
}

/** An in-memory Asks keeping one Request per raise key, as the real store does. */
function fakeAsks() {
  const asks: Ask[] = [];
  const told: { ferret: string; text: string; sendId: string }[] = [];
  const api = {
    tell: async (ferret: string, text: string, sendId: string) => {
      told.push({ ferret, text, sendId });
      return 'queued' as const;
    },
    raiseRequest: async (input: HeldRequestInput) => {
      const made: Ask = { id: `A${String(asks.length + 1)}`, key: input.raiseKey, input, state: 'open' };
      asks.push(made);
      return { id: made.id };
    },
    endRequest: async (ref: string, reason: 'resolved' | 'cleared') => {
      const found = asks.find(ask => ask.id === ref);
      if (found === undefined || found.ended !== undefined || found.state !== 'open') return { ended: false };
      found.ended = reason;
      found.state = 'dismissed';
      found.closeReason = 'source-gone';
      return { ended: true };
    },
    find: async (query: { readonly key?: string; readonly keyPrefix?: string; readonly state: readonly string[] }) => ({
      rows: asks
        .filter(ask => query.state.includes(ask.state))
        .filter(ask => (query.key === undefined ? true : ask.key === query.key))
        .filter(ask => (query.keyPrefix === undefined ? true : ask.key.startsWith(query.keyPrefix)))
        .map(ask => ({ id: ask.id })),
      next: null,
    }),
    show: async (ref: string) => {
      const found = asks.find(ask => ask.id === ref);
      return found === undefined
        ? undefined
        : { raiseKey: found.key, ...(found.closeReason === undefined ? {} : { closeReason: found.closeReason }) };
    },
  };
  return { asks, told, api: api as unknown as HeldRequestAsks };
}

type Row = { readonly path: string; readonly etag: string; readonly ferret: string; readonly item?: string };

/** A raiser over a hand-driven clock, with the kept makers an array the test can hand to the next raiser. */
function harness(
  options: {
    readonly kept?: Row[];
    readonly keptBroken?: boolean;
    readonly shared?: ReturnType<typeof fakeAsks>;
    readonly held?: HeldConfig[];
  } = {},
) {
  const held: HeldConfig[] = options.held ?? [];
  const fake = options.shared ?? fakeAsks();
  const kept: Row[] = options.kept ?? [];
  let t = 1_000_000;
  const timers: { readonly at: number; readonly fn: () => void; cancelled: boolean }[] = [];
  let listener: ((plugin: string, move: ConfigFileMove) => void) | undefined;
  const raiser = heldRequests({
    held: () => held,
    onStateChange: next => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    asks: () => fake.api,
    callsignOf: ferret => (ferret.startsWith('f-') ? ferret.slice(2) : undefined),
    after: (ms, fn) => {
      const timer = { at: t + ms, fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    sets: { quietMs: SET_QUIET_MS, maxWaitMs: SET_MAX_WAIT_MS, now: () => t },
    makers: {
      load: async () => {
        if (options.keptBroken === true) throw new Error('damaged');
        return kept;
      },
      save: async rows => {
        kept.splice(0, kept.length, ...rows);
      },
    },
    log: quiet,
  });
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 400; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  };
  const move = (path: string): void => listener?.('logins', { path, change: { state: 'held', etag: 'e' } });
  /** A write by `by` that was held at `etag`: the claim, then the state move, as the daemon does it. */
  const write = async (
    by: HeldWriter,
    path: string,
    etag: string,
    sentences: readonly string[] = ['raises the budget'],
  ) => {
    held.push({ id: `${path}@${etag}`, plugin: 'logins', path, etag, removal: false, sentences });
    const settleWrite = raiser.writing(by, path);
    settleWrite(etag);
    move(path);
    await settle();
  };
  const advance = async (ms: number): Promise<void> => {
    t += ms;
    for (const timer of timers.filter(each => !each.cancelled && each.at <= t)) {
      timer.cancelled = true;
      timer.fn();
    }
    await settle();
  };
  return { held, fake, kept, raiser, write, advance, settle, move };
}

const ferret = (id: string): HeldWriter => ({ ferret: id });

describe('what one ferret made is asked about once', () => {
  test('five files written within seconds are ONE item, raised once the ferret has been quiet', async () => {
    const h = harness();
    h.raiser.start();
    await h.settle();
    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      await h.write(ferret('f-wren'), `logins/${name}.yaml`, `e-${name}`);
      await h.advance(2_000);
    }
    expect(h.fake.asks).toHaveLength(0);
    await h.advance(SET_QUIET_MS);
    expect(h.fake.asks).toHaveLength(1);
    const item = h.fake.asks[0];
    expect(item?.key).toBe(setKeyOf('f-wren'));
    expect(item?.input.title).toBe('Allow 5 changes to your logins?');
    expect(item?.input.context).toContain('`logins/a.yaml`');
    expect(item?.input.context).toContain('Made by the ferret :wren');
    expect(item?.input.request.problemKey).toBe(item?.key);
    // The ferret that made them waits on it: its chat has the item, and an item of its own may show it.
    expect(item?.input.waiting).toBe('f-wren');
  });

  test('a file that always asks (gate.yaml, accounts.yaml) is never in a list: a ferret that wrote it with others gives it a request of its own', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await h.write(ferret('f-wren'), 'gate.yaml', 'e-g');
    await h.write(ferret('f-wren'), 'accounts.yaml', 'e-c');
    await h.write(ferret('f-wren'), 'runtimes/a.yaml', 'e-r');
    await h.advance(SET_QUIET_MS + 1);
    // the two files that ask alone are in no list
    expect(h.raiser.about({ path: 'gate.yaml', etag: 'e-g' }).set).toBeUndefined();
    expect(h.raiser.about({ path: 'accounts.yaml', etag: 'e-c' }).set).toBeUndefined();
    // and the other two still go in one
    expect(h.raiser.about({ path: 'logins/a.yaml', etag: 'e-a' }).set).toBe('f-wren');
    expect(h.raiser.about({ path: 'runtimes/a.yaml', etag: 'e-r' }).set).toBe('f-wren');
  });

  test('a file that joins an open item adds no second item and no second push', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await h.write(ferret('f-wren'), 'runtimes/a.yaml', 'e-r');
    await h.advance(SET_QUIET_MS + 1);
    expect(h.fake.asks).toHaveLength(1);
    await h.write(ferret('f-wren'), 'profiles/a.yaml', 'e-p');
    await h.advance(SET_QUIET_MS + 1);
    expect(h.fake.asks).toHaveLength(1);
    const about = h.raiser.about({ path: 'profiles/a.yaml', etag: 'e-p' });
    expect(about.set).toBe('f-wren');
    expect(about.ask).toBe('A1');
  });

  test('a job that never goes quiet is raised at most two minutes after its first file', async () => {
    const h = harness();
    h.raiser.start();
    for (let n = 0; n < 8; n += 1) {
      await h.write(ferret('f-wren'), `logins/l${String(n)}.yaml`, `e-${String(n)}`);
      await h.advance(SET_QUIET_MS - 1_000);
    }
    expect(h.fake.asks).toHaveLength(1);
  });

  test('another ferret has its own item, and the owner’s own save stays alone and is asked about at once', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await h.write(ferret('f-otter'), 'logins/b.yaml', 'e-b');
    await h.write({ owner: true }, 'logins/c.yaml', 'e-c');
    await h.advance(SET_QUIET_MS + 1);
    const keys = h.fake.asks.map(ask => ask.key);
    expect(keys).toHaveLength(3);
    expect(keys).toContain(setKeyOf('f-wren'));
    expect(keys).toContain(setKeyOf('f-otter'));
    expect(keys.filter(key => key.startsWith('config-held:'))).toHaveLength(1);
    expect(h.raiser.about({ path: 'logins/c.yaml', etag: 'e-c' }).set).toBeUndefined();
  });

  test('accounts.yaml and a file whose maker is not known stand alone, never in a list', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'accounts.yaml', 'e-acc');
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    h.held.push({ id: 'x', plugin: 'logins', path: 'logins/zz.yaml', etag: 'e-zz', removal: false, sentences: ['x'] });
    h.move('logins/zz.yaml');
    await h.settle();
    await h.advance(SET_QUIET_MS + 1);
    expect(h.raiser.about({ path: 'accounts.yaml', etag: 'e-acc' }).set).toBeUndefined();
    expect(h.raiser.about({ path: 'logins/zz.yaml', etag: 'e-zz' }).set).toBeUndefined();
    expect(h.raiser.about({ path: 'logins/a.yaml', etag: 'e-a' }).set).toBe('f-wren');
  });

  test('when nothing of the maker is held any more, the item is ended as decided', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await h.write(ferret('f-wren'), 'runtimes/a.yaml', 'e-r');
    await h.advance(SET_QUIET_MS + 1);
    h.held.splice(0, h.held.length);
    h.move('logins/a.yaml');
    await h.settle();
    expect(h.fake.asks[0]?.ended).toBe('resolved');
  });

  test('an item the owner closed is not asked again for those files; a file that arrives later is a new item', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await h.write(ferret('f-wren'), 'runtimes/a.yaml', 'e-r');
    await h.advance(SET_QUIET_MS + 1);
    const first = h.fake.asks[0];
    if (first !== undefined) first.state = 'dismissed';
    await h.advance(1_000);
    expect(h.fake.asks).toHaveLength(1);
    await h.write(ferret('f-wren'), 'profiles/a.yaml', 'e-p');
    await h.advance(SET_QUIET_MS + 1);
    expect(h.fake.asks.map(ask => ask.key)).toEqual([setKeyOf('f-wren'), setKeyOf('f-wren', 1)]);
  });
});

describe('who made it survives a restart', () => {
  test('the makers are kept as path, etag, ferret id and the item that asked, nothing else, and a restart finds one item, not ten', async () => {
    const first = harness();
    first.raiser.start();
    for (const name of ['a', 'b', 'c']) await first.write(ferret('f-wren'), `logins/${name}.yaml`, `e-${name}`);
    await first.advance(SET_QUIET_MS + 1);
    expect(first.kept).toHaveLength(3);
    expect(Object.keys(first.kept[0] ?? {}).sort()).toEqual(['etag', 'ferret', 'item', 'path']);
    // The daemon restarts: the same files wait, the same Asks, the makers come back from the file.
    const second = harness({ kept: [...first.kept], shared: first.fake, held: [...first.held] });
    second.raiser.start();
    await second.settle();
    expect(second.fake.asks).toHaveLength(1);
    expect(second.raiser.about({ path: 'logins/b.yaml', etag: 'e-b' }).set).toBe('f-wren');
    // Read back from the file, the claim does not say what waited before it: never alone, so the window keeps its line in sight.
    expect(second.raiser.about({ path: 'logins/b.yaml', etag: 'e-b' }).alone).toBeUndefined();
  });

  test('a sweep that fails half way and runs again does not end the open item it already kept', async () => {
    const first = harness();
    first.raiser.start();
    for (const name of ['a', 'b']) await first.write(ferret('f-wren'), `logins/${name}.yaml`, `e-${name}`);
    for (const name of ['c', 'd']) await first.write(ferret('f-otter'), `logins/${name}.yaml`, `e-${name}`);
    await first.advance(SET_QUIET_MS + 1);
    expect(first.fake.asks.map(ask => ask.state)).toEqual(['open', 'open']);
    // The daemon restarts and Asks fails once while the second item is read: the first pass stops half way, the next one runs again.
    const real = first.fake.api.show.bind(first.fake.api);
    let failed = false;
    (first.fake.api as { show: typeof real }).show = async ref => {
      if (ref === 'A2' && !failed) {
        failed = true;
        throw new Error('Asks is busy');
      }
      return await real(ref);
    };
    const second = harness({ kept: [...first.kept], shared: first.fake, held: [...first.held] });
    second.raiser.start();
    await second.settle();
    await second.advance(120_000);
    await second.settle();
    expect(failed).toBe(true);
    // Both items are still the open ones, none ended as cleared.
    expect(first.fake.asks.map(ask => [ask.state, ask.ended])).toEqual([
      ['open', undefined],
      ['open', undefined],
    ]);
    expect(first.fake.asks).toHaveLength(2);
  });

  test('a file of makers that cannot be read leaves each file alone, its maker not known', async () => {
    const h = harness({
      keptBroken: true,
      held: [
        {
          id: 'a',
          plugin: 'logins',
          path: 'logins/a.yaml',
          etag: 'e-a',
          removal: false,
          sentences: ['raises the budget'],
        },
        {
          id: 'b',
          plugin: 'logins',
          path: 'logins/b.yaml',
          etag: 'e-b',
          removal: false,
          sentences: ['raises the budget'],
        },
      ],
    });
    h.raiser.start();
    await h.settle();
    expect(h.fake.asks).toHaveLength(2);
    expect(h.fake.asks.every(ask => ask.key.startsWith('config-held:'))).toBe(true);
    expect(h.raiser.about({ path: 'logins/a.yaml', etag: 'e-a' }).set).toBeUndefined();
  });
});

describe('a long-lived ferret is asked about every new job (an item closed or ended counts for its own files only)', () => {
  test('25 jobs of one ferret are 25 items, with no end at 20', async () => {
    const h = harness();
    h.raiser.start();
    for (let job = 0; job < 25; job += 1) {
      await h.write(ferret('f-wren'), `logins/j${String(job)}.yaml`, `e-${String(job)}`);
      await h.advance(SET_QUIET_MS + 1);
      expect(h.fake.asks).toHaveLength(job + 1);
      // The owner approves: the file leaves the held list and the item is ended by the daemon.
      h.held.splice(0, h.held.length);
      h.move(`logins/j${String(job)}.yaml`);
      await h.settle();
    }
    expect(h.fake.asks.map(ask => ask.key).at(-1)).toBe(setKeyOf('f-wren', 24));
    expect(new Set(h.fake.asks.map(ask => ask.key)).size).toBe(25);
  });

  test('put away by the owner, the files dropped, a NEW job is asked about', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await h.write(ferret('f-wren'), 'runtimes/a.yaml', 'e-r');
    await h.advance(SET_QUIET_MS + 1);
    const first = h.fake.asks[0];
    if (first !== undefined) first.state = 'dismissed';
    h.held.splice(0, h.held.length);
    h.move('logins/a.yaml');
    await h.settle();
    await h.write(ferret('f-wren'), 'models/b.yaml', 'e-b');
    await h.advance(SET_QUIET_MS + 1);
    expect(h.fake.asks).toHaveLength(2);
    expect(h.fake.asks[1]?.key).toBe(setKeyOf('f-wren', 1));
    expect(h.fake.asks[1]?.input.context).toContain('models/b.yaml');
  });

  test('put away, then a restart, then ONE new file: that file is asked about and the old ones are not again', async () => {
    const first = harness();
    first.raiser.start();
    await first.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await first.write(ferret('f-wren'), 'runtimes/a.yaml', 'e-r');
    await first.advance(SET_QUIET_MS + 1);
    const item = first.fake.asks[0];
    if (item !== undefined) item.state = 'dismissed';
    expect(first.kept.every(row => row.item === setKeyOf('f-wren'))).toBe(true);
    // The daemon restarts: the same two files still wait, the owner's closed item is in Asks, the makers come back with their item.
    const second = harness({ kept: [...first.kept], shared: first.fake, held: [...first.held] });
    second.raiser.start();
    await second.settle();
    await second.advance(SET_QUIET_MS + 1);
    expect(second.fake.asks).toHaveLength(1);
    await second.write(ferret('f-wren'), 'models/b.yaml', 'e-b');
    await second.advance(SET_QUIET_MS + 1);
    expect(second.fake.asks).toHaveLength(2);
    expect(second.fake.asks[1]?.key).toBe(setKeyOf('f-wren', 1));
    expect(second.fake.asks[1]?.input.context).toContain('models/b.yaml');
    expect(second.fake.asks[1]?.input.context).not.toContain('logins/a.yaml');
  });
});

describe('the ferret hears what the owner decided, once', () => {
  test('one message for the whole list, naming each file and what became of it; the same results are the same send', async () => {
    const h = harness();
    h.raiser.start();
    await h.write(ferret('f-wren'), 'logins/a.yaml', 'e-a');
    await h.write(ferret('f-wren'), 'runtimes/a.yaml', 'e-r');
    await h.write({ owner: true }, 'logins/own.yaml', 'e-o');
    await h.advance(SET_QUIET_MS + 1);
    const items = [
      { path: 'logins/a.yaml', etag: 'e-a' },
      { path: 'runtimes/a.yaml', etag: 'e-r' },
      { path: 'logins/own.yaml', etag: 'e-o' },
    ];
    const done = h.raiser.deciding(items);
    const results = [
      { path: 'logins/a.yaml', outcome: 'confirmed' },
      { path: 'runtimes/a.yaml', outcome: 'changed' },
      { path: 'logins/own.yaml', outcome: 'confirmed' },
    ];
    done(results);
    await h.settle();
    expect(h.fake.told).toHaveLength(1);
    const [message] = h.fake.told;
    expect(message?.ferret).toBe('f-wren');
    expect(message?.text).toContain('approved 1 (logins/a.yaml)');
    expect(message?.text).toContain('left 1 waiting (runtimes/a.yaml)');
    expect(message?.text).not.toContain('logins/own.yaml');
    done(results);
    expect(h.fake.told[1]?.sendId).toBe(message?.sendId);
  });
});

describe('the pure pieces', () => {
  test('a maker is a ferret that made the edit and nobody else', () => {
    const edit: HeldConfig = {
      id: 'x',
      plugin: 'p',
      path: 'logins/a.yaml',
      etag: 'e',
      removal: false,
      sentences: ['s'],
    };
    expect(makerOf(edit, { ferret: 'f-wren' })).toBe('f-wren');
    expect(makerOf(edit, {})).toBeUndefined();
    expect(makerOf(edit, { ferret: 'f-wren', withOwnSave: true })).toBeUndefined();
    expect(makerOf(edit, { ferret: 'f-wren', laterUnclaimed: true })).toBeUndefined();
    expect(makerOf(edit, { ferret: 'f-wren', earlier: ['an earlier one'] })).toBeUndefined();
    expect(makerOf({ ...edit, path: 'accounts.yaml' }, { ferret: 'f-wren' })).toBeUndefined();
    expect(makerOf({ ...edit, path: 'gate.yaml' }, { ferret: 'f-wren' })).toBeUndefined();
  });

  test('a set key names its maker and generation', () => {
    expect(setKeyOf('f-wren')).toBe(`${SET_KEY_PREFIX}f-wren`);
    expect(parseSetKey(setKeyOf('f-wren', 2))).toEqual({ ferret: 'f-wren', n: 2 });
    expect(parseSetKey(setKeyOf('f-wren'))).toEqual({ ferret: 'f-wren', n: 0 });
    expect(parseSetKey('config-held:abc')).toBeUndefined();
    expect(SET_MAX).toBe(12);
  });

  test('the makers file keeps nothing but path, etag and ferret id', () => {
    const parsed = heldMakersFile.schema?.safeParse({ makers: [{ path: 'a', etag: 'b', ferret: 'c', sentence: 'x' }] });
    expect(parsed?.success).toBe(false);
    expect(heldMakersStore).toBeDefined();
  });
});
