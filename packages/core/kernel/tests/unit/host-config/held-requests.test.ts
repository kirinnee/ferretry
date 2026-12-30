import { describe, expect, test } from 'bun:test';
import type { HeldConfig, Log } from '../../../contract/ports.ts';
import {
  besideItem,
  HELD_KEY_PREFIX,
  RETRY_MS,
  HIDDEN_SENTENCE,
  type HeldRequestAsks,
  type HeldRequestInput,
  type HeldWriter,
  heldChanges,
  heldFerretWords,
  heldKeyOf,
  heldPremise,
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
  closeReason?: string;
  ended?: string;
}

/** An in-memory Asks that keeps one Request per raise key, as the real store does. */
function fakeAsks(): HeldRequestAsks & {
  readonly asks: Ask[];
  readonly raised: HeldRequestInput[];
  failRaises: number;
  raiseHold: Promise<void> | undefined;
} {
  const asks: Ask[] = [];
  const raised: HeldRequestInput[] = [];
  const self = {
    asks,
    raised,
    failRaises: 0,
    raiseHold: undefined as Promise<void> | undefined,
    raiseRequest: async (input: HeldRequestInput, meta: { readonly requestId: string }) => {
      if (self.raiseHold !== undefined) await self.raiseHold;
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
      if (found === undefined || found.ended !== undefined || found.state !== 'open') return { ended: false };
      found.ended = reason;
      found.state = 'dismissed';
      found.closeReason = 'source-gone';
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
      return found === undefined
        ? undefined
        : { raiseKey: found.key, ...(found.closeReason === undefined ? {} : { closeReason: found.closeReason }) };
    },
  };
  return self as unknown as HeldRequestAsks & {
    asks: Ask[];
    raised: HeldRequestInput[];
    failRaises: number;
    raiseHold: Promise<void> | undefined;
  };
}

function harness(
  options: {
    asks?: () => HeldRequestAsks | undefined;
    held?: HeldConfig[];
    /** Ferret id -> callsign; the default names `f-<callsign>` as `<callsign>`. */
    callsigns?: Readonly<Record<string, string>>;
  } = {},
) {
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
    callsignOf: ferret =>
      options.callsigns === undefined
        ? ferret.startsWith('f-')
          ? ferret.slice(2)
          : undefined
        : options.callsigns[ferret],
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
/** Many more turns of the loop, for a pass that raises a few hundred requests one after another. Turns, never a wait. */
const settleLong = async (): Promise<void> => {
  for (let turn = 0; turn < 400; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
};

describe('an item of the ferret that waits too', () => {
  test('is Asks’ own sentence; an Asks that knows none, fails or is not there says nothing', async () => {
    const asks = (besideItem?: HeldRequestAsks['besideItem']) => ({ ...fakeAsks(), besideItem }) as HeldRequestAsks;
    const said = async (ferret: string, request?: string) => `${ferret} ${request ?? 'no number'}`;
    expect(await besideItem(asks(said), 'wren')).toBe('wren no number');
    expect(await besideItem(asks(said), 'wren', 'A1')).toBe('wren A1');
    expect(await besideItem(asks(), 'wren')).toBeUndefined();
    expect(await besideItem(undefined, 'wren')).toBeUndefined();
    expect(
      await besideItem(
        asks(async () => Promise.reject(new Error('busy'))),
        'wren',
      ),
    ).toBeUndefined();
  });
});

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
    expect(input.premise).toBe('Raises the limit from 5 to 50.\nNothing changes until you allow it.');
    expect(input.round.action.why).toBe('Allow it only if you meant it.');
    expect(input.title).toBe('Allow a change to voice.yaml?');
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
    expect(heldRequestOf(edit('v.yaml', 'e'), { ferret: 'f-wren' }, undefined, 'wren').context).toContain(
      'Made by the ferret :wren',
    );
    const unknown = heldRequestOf(edit('v.yaml', 'e')).context;
    expect(unknown).toContain('Who made it is not known');
    expect(unknown).toContain("outside Ferretry's agent door");
  });

  test('names the ferret that made it as the one that waits, and nobody where the maker is not known', () => {
    expect(heldRequestOf(edit('v.yaml', 'e'), { ferret: 'f-wren' }).waiting).toBe('f-wren');
    expect(heldRequestOf(edit('v.yaml', 'e'), { ferret: 'f-wren', withOwnSave: true }).waiting).toBe('f-wren');
    expect(heldRequestOf(edit('v.yaml', 'e'), { withOwnSave: true }).waiting).toBeUndefined();
    expect('waiting' in heldRequestOf(edit('v.yaml', 'e'))).toBe(false);
  });

  test('says a removal is a removal', () => {
    const input = heldRequestOf({ ...edit('voice.yaml', 'e'), removal: true }, undefined);
    expect(input.context.startsWith('The removal of `voice.yaml`')).toBe(true);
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
    expect(lines[1]?.length).toBeLessThanOrEqual(2 + 320);
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(lines).toHaveLength(13);
    expect(lines.at(-1)).toBe('- and 10 more');
    expect(heldChanges([''])).toEqual(['- a change this machine did not describe']);
  });
});

describe('what the card says above the button', () => {
  const trigger = 'Login walk: no new ferrets start once $50.00 a day is spent (was $5.00)';
  const hard = 'Login walk: everything on it stops once $100.00 a day is spent (was $10.00)';
  const CLOSING = 'Nothing changes until you allow it.';

  test('says the first changes themselves, one line each, then that nothing changes until the owner allows it', () => {
    const input = heldRequestOf(edit('usage.yaml', 'e', [trigger, hard]));
    expect(input.premise).toBe(`${trigger}.\n${hard}.\n${CLOSING}`);
    expect(input.round.action.why).toBe('Allow it only if you meant it.');
    expect(input.context).toContain(`- ${trigger}\n- ${hard}`);
  });

  test('says at most three changes, then how many more are listed below', () => {
    const many = Array.from(
      { length: 5 },
      (_, index) => `Login l${String(index)}: no new ferrets start once $9.00 a day is spent (was $1.00)`,
    );
    expect(heldPremise(many).split('\n')).toEqual([
      'Login l0: no new ferrets start once $9.00 a day is spent (was $1.00).',
      'Login l1: no new ferrets start once $9.00 a day is spent (was $1.00).',
      'Login l2: no new ferrets start once $9.00 a day is spent (was $1.00).',
      'and 2 more, listed below.',
      CLOSING,
    ]);
  });

  test('has one closing line whatever changes, a capital only for a plain lowercase word, and never a doubled full stop', () => {
    expect(heldPremise(['turns voice on'])).toBe(`Turns voice on.\n${CLOSING}`);
    expect(heldPremise(['Turns voice on.'])).toBe(`Turns voice on.\n${CLOSING}`);
    expect(heldPremise(['usdPerDay goes up from 50 to 80'])).toBe(`usdPerDay goes up from 50 to 80.\n${CLOSING}`);
    expect(heldPremise([])).toBe(CLOSING);
  });

  test('shortens nothing: a line that does not fit is counted in "listed below", whole in the details', () => {
    const id = 'a'.repeat(400);
    const long = `Login ${id}: everything on it stops once $5.004 a day is spent (was $5.00)`;
    const short = 'Login b: everything on it stops once $2.00 a day is spent (was $1.00)';
    // alone: nothing fits, so it is only counted
    expect(heldPremise([long])).toBe(`1 change, listed below.\n${CLOSING}`);
    expect(heldPremise([long, long])).toBe(`2 changes, listed below.\n${CLOSING}`);
    // beside a short one: the short one is whole, the long one is counted, and no id or amount was cut
    const beside = heldPremise([long, short]).split('\n');
    expect(beside).toEqual([`${short}.`, 'and 1 more, listed below.', CLOSING]);
    // the long one is whole in the details (up to the details' own cut), and the sentence itself is never changed
    expect(heldRequestOf(edit('usage.yaml', 'e', [short, long])).context).toContain(`- ${short}`);
    // two long logins never look the same: neither is shown
    expect(heldPremise([long, long.replace('aaaa', 'bbbb')]).split('\n')[0]).toBe('2 changes, listed below.');
  });

  test('a line of exactly the limit is shown whole, one character more is counted', () => {
    const base = 'Login x: ';
    const exact = base + 'y'.repeat(159 - base.length);
    expect(exact.length + 1).toBe(160);
    expect(heldPremise([exact]).split('\n')[0]).toBe(`${exact}.`);
    expect(heldPremise([`${exact}y`])).toBe(`1 change, listed below.\n${CLOSING}`);
  });

  test('a credential-looking change is hidden in the premise too', () => {
    expect(heldPremise([`sets apiKey to ${FAKE_SECRET}`])).not.toContain(FAKE_SECRET);
  });

  test('reads right for the sentences other plugins write today (a table to look at; the ugly ones are listed in the report)', () => {
    const table: ReadonlyArray<readonly [string, string]> = [
      [
        'the usage feed is served to callers with no credential',
        'The usage feed is served to callers with no credential.',
      ],
      ['budgets now reset in Asia/Singapore instead of UTC', 'Budgets now reset in Asia/Singapore instead of UTC.'],
      ['the daily search limit goes up from 200 to 500', 'The daily search limit goes up from 200 to 500.'],
      [
        'the age at which a usage reading counts as unknown goes up from 30000 to 300000 ms',
        'The age at which a usage reading counts as unknown goes up from 30000 to 300000 ms.',
      ],
      [
        'the lesson miners one run may start goes up from 2 to 50',
        'The lesson miners one run may start goes up from 2 to 50.',
      ],
      [
        'login "a" is allowed for automatic moves (the Warden may move ferrets to and from it by itself)',
        'Login "a" is allowed for automatic moves (the Warden may move ferrets to and from it by itself).',
      ],
      [
        'names the secret VOICE_KEY, which only the owner may add to a configuration',
        'Names the secret VOICE_KEY, which only the owner may add to a configuration.',
      ],
      ['concurrentRuns goes up from 4 to 9', 'concurrentRuns goes up from 4 to 9.'],
      ['perLoop.usdPerDay goes up from 5 to 50', 'perLoop.usdPerDay goes up from 5 to 50.'],
    ];
    for (const [said, expected] of table) expect(heldPremise([said]).split('\n')[0]).toBe(expected);
  });
});

describe('raising', () => {
  test('boot raises one Request per held edit, and a second look raises nothing new', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1'), edit('limits.yaml', 'e2')] });
    h.raiser.start();
    await settle();
    expect(h.asks.raised.map(input => input.title)).toEqual([
      'Allow a change to voice.yaml?',
      'Allow a change to limits.yaml?',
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
    if (first !== undefined) {
      first.state = 'dismissed';
      first.closeReason = 'dismissed';
    }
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
  const claimed = (h: ReturnType<typeof harness>, by: HeldWriter, path: string, etag: string | undefined): void =>
    h.raiser.writing(by, path)(etag);

  test('names the ferret by callsign, once the agent door says the edit was held', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    const settleWrite = h.raiser.writing({ ferret: 'f-wren' }, 'voice.yaml');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    // The write has not returned: the owner is not shown a Request that cannot yet say who made it.
    expect(h.asks.raised).toHaveLength(0);
    settleWrite('e1');
    await settle();
    expect(h.asks.raised[0]?.context).toContain('Made by the ferret :wren (named by its session credential).');
    expect(h.raiser.about(edit('voice.yaml', 'e1'))).toEqual({
      ask: 'A1',
      ferretName: 'wren',
      ferret: 'f-wren',
      alone: true,
      madeByLine: 'Made by the ferret :wren (named by its session credential).',
    });
  });

  test('a ferret with no callsign is named by id and never as a link', async () => {
    const h = harness({ callsigns: {} });
    h.raiser.start();
    await settle();
    claimed(h, { ferret: 'f-1234567890' }, 'voice.yaml', 'e1');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    const context = h.asks.raised[0]?.context ?? '';
    expect(context).toContain('Made by a ferret (id f-123456)');
    expect(context).not.toContain(':f-');
    expect(heldFerretWords('abcdefghij', undefined)).toBe('a ferret (id abcdefgh)');
  });

  test('a write that was not held names nobody, and an edit nobody claimed has no author', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    claimed(h, { ferret: 'f-wren' }, 'voice.yaml', undefined);
    h.held.push(edit('voice.yaml', 'e9'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised[0]?.context).toContain('Who made it is not known');
    expect(h.raiser.about(edit('voice.yaml', 'e9')).madeByLine).toContain('not known');
  });

  test('another ferret writing the same path does not take the first one’s edit', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    claimed(h, { ferret: 'f-wren' }, 'voice.yaml', 'e1');
    claimed(h, { ferret: 'f-otter' }, 'voice.yaml', 'e2');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised[0]?.context).toContain(':wren');
    expect(h.asks.raised[0]?.context).not.toContain(':otter');
  });

  test('keeps a bounded number of claims', async () => {
    const h = harness();
    for (let index = 0; index < 250; index += 1) claimed(h, { ferret: 'f-wren' }, 'voice.yaml', `e${String(index)}`);
    expect(h.raiser.about(edit('voice.yaml', 'e0')).madeByLine).toContain('not known');
    expect(h.raiser.about(edit('voice.yaml', 'e249')).madeByLine).toContain(':wren');
  });

  test('the person’s own held save is said as theirs', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    claimed(h, { owner: true }, 'voice.yaml', 'e1');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised[0]?.context).toContain('Made by your own save.');
  });

  test('reads every claim only after the writes in flight settled: the state moves inside the write', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    // The edit is first held by wren; the Request exists and names wren.
    claimed(h, { ferret: 'f-wren' }, 'voice.yaml', 'e1');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    // mallory overwrites it: the state change fires INSIDE her write, before the door knows the etag.
    const mallory = h.raiser.writing({ ferret: 'f-mallory' }, 'voice.yaml');
    h.held.splice(0, 1, edit('voice.yaml', 'e2'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(1);
    mallory('e2');
    await settle();
    expect(h.asks.raised).toHaveLength(2);
    expect(h.asks.raised[1]?.context).toContain('Made by the ferret :mallory');
    expect(h.asks.raised[1]?.context).not.toContain(':wren');
    expect(h.asks.raised[1]?.context).not.toContain('your own save');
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

describe('a waiting edit that is changed (the same file, another etag): a new etag is a new Request', () => {
  const heldBy = async (h: ReturnType<typeof harness>, by: HeldWriter, etag: string, sentences?: readonly string[]) => {
    h.raiser.writing(by, 'voice.yaml')(etag);
    h.held.splice(0, h.held.length, edit('voice.yaml', etag, sentences));
    h.move('voice.yaml', 'held');
    await settle();
  };

  test('the same words at another etag (a value-free sentence) is another Request: an Allow never rides to a new text', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    await heldBy(h, { ferret: 'f-wren' }, 'e1', ['agents now run changed Codex hooks']);
    await heldBy(h, { ferret: 'f-wren' }, 'e2', ['agents now run changed Codex hooks']);
    expect(h.asks.raised).toHaveLength(2);
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['cleared', undefined]);
    expect(h.raiser.about(edit('voice.yaml', 'e1')).ask).toBeUndefined();
    expect(h.raiser.about(edit('voice.yaml', 'e2')).ask).toBe('A2');
  });

  test('ferret B overwriting ferret A’s held edit is named, A is not', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    await heldBy(h, { ferret: 'f-wren' }, 'e1');
    await heldBy(h, { ferret: 'f-mallory' }, 'e2');
    expect(h.asks.raised[1]?.context).toContain('Made by the ferret :mallory (named by its session credential).');
    expect(h.asks.raised[1]?.context).not.toContain(':wren');
  });

  test('the owner’s own save over a ferret’s edit keeps the ONE Request, names the ferret and your own save', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    await heldBy(h, { ferret: 'f-wren' }, 'e1', ['raises the limit from 5 to 50', 'turns voice on']);
    await heldBy(h, { owner: true }, 'e2', ['raises the limit from 5 to 50']);
    expect(h.asks.raised).toHaveLength(1);
    expect(h.asks.asks[0]?.ended).toBeUndefined();
    expect(h.raiser.about(edit('voice.yaml', 'e2'))).toEqual({
      ask: 'A1',
      ferretName: 'wren',
      ferret: 'f-wren',
      alsoOwnSave: true,
      madeByLine:
        'Made by the ferret :wren (named by its session credential), and your own save. Waiting before your save: “raises the limit from 5 to 50”.',
    });
    expect(h.raiser.about(edit('voice.yaml', 'e1')).ask).toBeUndefined();
    // Settled once when it is decided.
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['resolved']);
  });

  test('alone: only an edit whose write is known and over nothing is said alone; the window folds its line only then', async () => {
    const alone = async (writers: readonly HeldWriter[]): Promise<boolean | undefined> => {
      const h = harness();
      h.raiser.start();
      await settle();
      for (const [index, by] of writers.entries()) await heldBy(h, by, `e${String(index + 1)}`);
      return h.raiser.about(edit('voice.yaml', `e${String(writers.length)}`)).alone;
    };
    // One ferret's write, or one own save, over nothing.
    expect(await alone([{ ferret: 'f-wren' }])).toBe(true);
    expect(await alone([{ owner: true }])).toBe(true);
    // The person's own save twice; a ferret over a ferret; a ferret over the person's save; the person over a ferret.
    expect(await alone([{ owner: true }, { owner: true }])).toBeUndefined();
    expect(await alone([{ ferret: 'f-wren' }, { ferret: 'f-wren' }])).toBeUndefined();
    expect(await alone([{ owner: true }, { ferret: 'f-wren' }])).toBeUndefined();
    expect(await alone([{ ferret: 'f-wren' }, { owner: true }, { ferret: 'f-wren' }])).toBeUndefined();
    expect(await alone([{ ferret: 'f-wren' }, { owner: true }])).toBeUndefined();
  });

  test('the owner’s own save over a change nobody claimed is never called only theirs, and says what waited before it', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1', ['turns “loops” on', 'turns voice on'])] });
    h.raiser.start();
    await settle();
    await heldBy(h, { owner: true }, 'e2', ['turns work on', 'turns “loops” on']);
    const line = h.raiser.about(edit('voice.yaml', 'e2')).madeByLine;
    // What the save itself loosens is not listed as the earlier change's, nor what no longer waits; a quote in it is plain.
    expect(line).toBe(
      'Made by your own save, together with an earlier change whose maker is not known (a hand edit, or a write outside Ferretry\'s agent door). Waiting before your save: “turns "loops" on”.',
    );
    // A second own save over that version still says it, and lists the foreign part alone.
    await heldBy(h, { owner: true }, 'e3', ['turns work on', 'turns “loops” on', 'turns warden on']);
    expect(h.raiser.about(edit('voice.yaml', 'e3')).madeByLine).toBe(line);
  });

  test('the owner’s own save over their own waiting save is still only theirs', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    await heldBy(h, { owner: true }, 'e1', ['turns voice on']);
    await heldBy(h, { owner: true }, 'e2', ['turns voice on', 'turns work on']);
    expect(h.raiser.about(edit('voice.yaml', 'e2')).madeByLine).toBe('Made by your own save.');
    // The person's own save and no ferret's: the window opens at once where they pressed.
    expect(h.raiser.about(edit('voice.yaml', 'e2')).ownSave).toBe(true);
  });

  test('with the agenda off the line is as true: nothing was raised, and the earlier change is still said', async () => {
    const h = harness({ asks: () => undefined, held: [edit('voice.yaml', 'e1', ['turns voice on'])] });
    h.raiser.start();
    await settle();
    await heldBy(h, { owner: true }, 'e2', ['turns voice on', 'turns work on']);
    expect(h.raiser.about(edit('voice.yaml', 'e2')).madeByLine).toContain('whose maker is not known');
  });

  test('a change nobody claimed keeps the earlier ferret and says "a later change nobody claimed", never "your own save"', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    await heldBy(h, { ferret: 'f-wren' }, 'e1');
    // A hand edit on disk: no write was claimed.
    h.held.splice(0, 1, edit('voice.yaml', 'e2', ['raises the limit from 5 to 90']));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['cleared', undefined]);
    const context = h.asks.raised[1]?.context ?? '';
    expect(context).toContain('and a later change nobody claimed');
    expect(context).not.toContain('your own save');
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
    expect(h.asks.raised[1]?.context).not.toContain('nobody claimed');
  });

  test('a save that no longer loosens ends the waiting as settled, not refused', async () => {
    const h = harness();
    h.raiser.start();
    await settle();
    await heldBy(h, { ferret: 'f-wren' }, 'e1');
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks[0]?.ended).toBe('resolved');
    expect(h.asks.asks).toHaveLength(1);
  });

  test('the owner’s own save, kept across restarts, is ended and raised again once (the old key is not the edit’s)', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    h.held.splice(0, 1, edit('voice.yaml', 'e2'));
    h.move('voice.yaml', 'held');
    await settle();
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

describe('the same edit made again', () => {
  const owner = (h: ReturnType<typeof harness>): void => {
    const first = h.asks.asks.at(-1);
    if (first !== undefined) {
      first.state = 'dismissed';
      first.closeReason = 'dismissed';
    }
  };

  test('after a Refuse (the edit discarded) it raises a NEW Request with its own key and request id', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    expect(h.asks.asks[0]?.ended).toBe('resolved');
    h.held.push(edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(2);
    expect(h.asks.raised[1]?.raiseKey).toBe(`${heldKeyOf(edit('voice.yaml', 'e1'))}.1`);
    expect(h.raiser.about(edit('voice.yaml', 'e1')).ask).toBe('A2');
  });

  test('after an Allow and back to the old value, then again: a third Request, not the closed ones', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    for (let round = 0; round < 2; round += 1) {
      h.held.length = 0;
      h.move('voice.yaml', 'valid');
      await settle();
      h.held.push(edit('voice.yaml', 'e1'));
      h.move('voice.yaml', 'held');
      await settle();
    }
    expect(h.asks.raised.map(input => input.raiseKey.split('.')[1])).toEqual([undefined, '1', '2']);
    expect(h.asks.asks.map(ask => ask.ended)).toEqual(['resolved', 'resolved', undefined]);
  });

  test('a file’s second held removal raises too', async () => {
    const removal = (): HeldConfig => ({ ...edit('voice.yaml', 'absent'), removal: true });
    const h = harness({ held: [removal()] });
    h.raiser.start();
    await settle();
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    h.held.push(removal());
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(2);
  });

  test('ended by an earlier run of the daemon (closeReason source-gone): still a new Request, after a restart', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    h.held.length = 0;
    h.move('voice.yaml', 'valid');
    await settle();
    const after = heldRequests({
      held: () => [edit('voice.yaml', 'e1')],
      onStateChange: () => () => undefined,
      asks: () => h.asks,
      log: quiet,
    });
    after.start();
    await settle();
    expect(h.asks.raised).toHaveLength(2);
  });

  test('a Request the OWNER closed while the edit stayed held is not raised again, even after a restart', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    owner(h);
    h.move('voice.yaml', 'held');
    await settle();
    const after = heldRequests({
      held: () => h.held,
      onStateChange: () => () => undefined,
      asks: () => h.asks,
      log: quiet,
    });
    after.start();
    await settle();
    expect(h.asks.raised).toHaveLength(1);
  });

  test('gives up after a bounded number of Requests for one edit and says so by path only', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    for (let round = 0; round < 25; round += 1) {
      h.held.length = 0;
      h.move('voice.yaml', 'valid');
      await settle();
      h.held.push(edit('voice.yaml', 'e1'));
      h.move('voice.yaml', 'held');
      await settle();
    }
    expect(h.asks.raised.length).toBeLessThanOrEqual(22);
    // Said ONCE, and it is no trouble: no 30 s retry is armed and no warning repeats.
    const said = h.lines.filter(line => line.includes('too many requests'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('voice.yaml');
    expect(h.lines.filter(line => line.includes('could not be raised'))).toHaveLength(0);
    expect(h.timers).toHaveLength(0);
  });

  test('past the cap a later reconcile looks nothing up and says nothing more', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.raiser.start();
    await settle();
    for (let round = 0; round < 25; round += 1) {
      h.held.length = 0;
      h.move('voice.yaml', 'valid');
      await settle();
      h.held.push(edit('voice.yaml', 'e1'));
      h.move('voice.yaml', 'held');
      await settle();
    }
    const raised = h.asks.raised.length;
    h.move('voice.yaml', 'held');
    await settle();
    h.move('voice.yaml', 'held');
    await settle();
    expect(h.asks.raised).toHaveLength(raised);
    expect(h.lines.filter(line => line.includes('too many requests'))).toHaveLength(1);
  });
});

describe('the edits given up on are bounded', () => {
  test('more edits given up on than the memory keeps: none is forgotten while held, the oldest once gone', async () => {
    const h = harness();
    const edits = Array.from({ length: 205 }, (_, index) => edit(`f${String(index)}.yaml`, 'e1'));
    for (const each of edits)
      for (let n = 0; n <= 20; n += 1)
        h.asks.asks.push({
          id: `S${each.path}.${String(n)}`,
          key: n === 0 ? heldKeyOf(each) : `${heldKeyOf(each)}.${String(n)}`,
          input: heldRequestOf(each),
          state: 'dismissed',
          closeReason: 'source-gone',
        });
    h.held.push(...edits);
    h.raiser.start();
    await settleLong();
    expect(h.lines.filter(line => line.includes('too many requests'))).toHaveLength(205);
    expect(h.asks.raised).toHaveLength(0);
    // While they are all held none is forgotten (no thrash), however many.
    h.move('f0.yaml', 'held');
    await settleLong();
    expect(h.lines.filter(line => line.includes('too many requests'))).toHaveLength(205);
    // Once they are gone only the newest 200 are remembered: the oldest is looked at (and said) again, the newest is not.
    h.held.splice(0, h.held.length, edits[204] as HeldConfig);
    h.move('f204.yaml', 'held');
    await settle();
    h.held.push(edits[0] as HeldConfig);
    h.move('f0.yaml', 'held');
    await settleLong();
    expect(h.lines.filter(line => line.includes('too many requests'))).toHaveLength(206);
  });
});

describe('a second write that lands while the first one is being raised', () => {
  test('keeps its author: wren then mallory (while the first raise is still in flight) names mallory, not "nobody claimed"', async () => {
    const h = harness();
    const slowRaise = Promise.withResolvers<void>();
    h.asks.raiseHold = slowRaise.promise; // the first raise is still in flight while the second write lands
    h.raiser.start();
    await settle();
    h.raiser.writing({ ferret: 'f-wren' }, 'voice.yaml')('e1');
    h.held.splice(0, h.held.length, edit('voice.yaml', 'e1'));
    h.move('voice.yaml', 'held');
    await settle();
    h.raiser.writing({ ferret: 'f-mallory' }, 'voice.yaml')('e2');
    h.held.splice(0, h.held.length, edit('voice.yaml', 'e2'));
    h.move('voice.yaml', 'held');
    slowRaise.resolve();
    await settleLong();
    const last = h.asks.raised.at(-1)?.context ?? '';
    expect(last).toContain('Made by the ferret :mallory (named by its session credential).');
    expect(last).not.toContain('nobody claimed');
    expect(h.raiser.about(edit('voice.yaml', 'e2')).madeByLine).toContain(':mallory');
  });
});

describe('the boot sweep with two open Requests for one edit', () => {
  const seed = (keys: readonly string[]): ReturnType<typeof harness> => {
    const h = harness();
    const base = heldKeyOf(edit('voice.yaml', 'e1'));
    for (const [index, suffix] of keys.entries())
      h.asks.asks.push({
        id: `A${String(index + 1)}`,
        key: `${base}${suffix}`,
        input: heldRequestOf(edit('voice.yaml', 'e1')),
        state: 'open',
      });
    h.held.push(edit('voice.yaml', 'e1'));
    return h;
  };

  test('the later one stays whichever the sweep reads first (numerically: .10 is after .2)', async () => {
    for (const keys of [
      ['', '.2', '.10'],
      ['.10', '.2', ''],
      ['.2', '', '.10'],
    ]) {
      const h = seed(keys);
      h.raiser.start();
      await settle();
      const open = h.asks.asks
        .filter(ask => ask.ended === undefined)
        .map(ask => ask.key.slice(HELD_KEY_PREFIX.length + 24));
      expect(open).toEqual(['.10']);
      expect(h.asks.raised).toHaveLength(0);
    }
  });
});

describe('after stopping', () => {
  test('a reconcile already running that fails arms no timer', async () => {
    const h = harness({ held: [edit('voice.yaml', 'e1')] });
    h.asks.failRaises = 1;
    const stop = h.raiser.start();
    stop();
    await settle();
    expect(h.timers).toHaveLength(0);
  });
});

// masking-walk: one planted fake value through this place (the same walk as the runtimes plugin's masking-walk test).
describe('a held sentence applies the settings masking rule', () => {
  test('a key-like run is not in the sentence, and a plain sentence is', () => {
    // Act
    const hidden = heldChanges(['sets label to Zq8Xv3Lm9Pw2Rt7Yb4Nc6Hd1Jf5Kg0Sa']);
    const plain = heldChanges(['turns the model to claude-opus-5-5']);

    // Assert
    expect(hidden).toEqual([`- ${HIDDEN_SENTENCE}`]);
    expect(plain).toEqual(['- turns the model to claude-opus-5-5']);
  });
});

// masking-walk: a plain kebab flag in a sentence is not a credential, so the owner reads what is being allowed.
describe('a held sentence keeps a plain flag readable', () => {
  test.each([
    'the launch flag --dangerously-bypass-approvals-and-sandbox is not used: Ferretry drops it at every start',
    'the launch flag --allow-dangerously-skip-permissions is not used: Ferretry drops it at every start',
  ])('%s', sentence => {
    expect(heldChanges([sentence])).toEqual([`- ${sentence}`]);
  });
});

// masking-walk: what a held sentence really says stays readable (an id, a commit url, a store path, a notes path, a tool name).
describe('a held sentence keeps the words an owner needs readable', () => {
  test.each([
    'sets the request 3f2b8c1e-9a47-4d65-b0e1-7c2a5d9e4f10 to allow',
    'follows https://github.com/kirinnee/ferretry/commit/a94a8fe5ccb19ba61c4c0873d391e987982fbbd3',
    'runs /nix/store/0123456789abcdfghijklmnpqrsvwxyz-nodejs-22/bin/node',
    'edits components/instructions/My-Notes-2026.md',
    'calls mcp__claude_ai_Claude_Docs__read_shared_artifact',
  ])('%s', sentence => {
    expect(heldChanges([sentence])).toEqual([`- ${sentence}`]);
  });
});
