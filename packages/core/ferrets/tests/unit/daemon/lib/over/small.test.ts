import { describe, it } from 'bun:test';
import should from 'should';
import { askedStore } from '../../../../../daemon/lib/over/asked-store.ts';
import { freshReport } from '../../../../../daemon/lib/over/background.ts';
import { endBounded, fitted, newestAgentText } from '../../../../../daemon/lib/over/last-words.ts';
import {
  type OverAsked,
  OVER_LAST_WORDS_CUT,
  OVER_LAST_WORDS_MAX,
  type TranscriptEntry,
  WaitedAnswerSchema,
} from '../../../../../contract/index.ts';
import { liveHelpers, type HelperReads } from '../../../../../daemon/lib/over/helpers.ts';
import { TurnLedger } from '../../../../../daemon/lib/over/ledger.ts';
import { readScreen, type PaneSeen, type ScreenReads } from '../../../../../daemon/lib/over/screen.ts';

describe('the word a turn end carried about the background', () => {
  it('should stand only while no later turn has begun', () => {
    should(freshReport({ endedAtMs: 10, background: 'none' })).equal('none');
    should(freshReport({ endedAtMs: 10, background: 'some' })).equal('some');
    should(freshReport({ endedAtMs: 10, background: 'none', beganAtMs: 10 })).equal('none');
    should(freshReport({ endedAtMs: 10, background: 'none', beganAtMs: 11 })).equal(undefined);
  });

  it('should be no word with no turn end seen or none in it', () => {
    should(freshReport(undefined)).equal(undefined);
    should(freshReport({ endedAtMs: 10 })).equal(undefined);
  });
});

/** The rows over the REAL state port are in `tests/integration/over-asked-store.test.ts`; here: which answer of the port means what. */
describe('the stored claim, by what the state port answers', () => {
  const record = { launch: 1 } as OverAsked;
  const store = (acts: { read?: () => unknown; write?: () => unknown; remove?: () => unknown }, did: string[] = []) => {
    const act = (name: 'read' | 'write' | 'remove') => async () => {
      did.push(name);
      return acts[name]?.();
    };
    return askedStore({ read: act('read'), write: act('write'), remove: act('remove') } as never);
  };
  const fails = () => {
    throw new Error('invented failure');
  };

  it('should tell none, the record, damaged and unreadable apart', async () => {
    should(await store({ read: () => ({ ok: true, value: undefined }) }).read('f1')).eql({ state: 'none' });
    should(await store({ read: () => ({ ok: true, value: record }) }).read('f1')).eql({ state: 'record', record });
    const refused = async (reason: string) =>
      (await store({ read: () => ({ ok: false, error: { reason } }) }).read('f1')).state;
    for (const reason of ['unparsable', 'no_format', 'schema']) should(await refused(reason)).equal('damaged');
    for (const reason of ['newer', 'missing', 'a reason to come']) should(await refused(reason)).equal('unreadable');
    should(await store({ read: fails }).read('f1')).eql({ state: 'unreadable' });
  });

  it('should say whether a write took, and remove a damaged file before it writes anew', async () => {
    should(await store({}).write('f1', record)).equal(true);
    should(await store({ write: fails }).write('f1', record)).equal(false);
    const did: string[] = [];
    should(await store({}, did).rewriteDamaged('f1', record)).equal(true);
    should(did).eql(['remove', 'write']);
    const stopped: string[] = [];
    should(await store({ remove: fails }, stopped).rewriteDamaged('f1', record)).equal(false);
    should(stopped).eql(['remove']);
    should(await store({ write: fails }).rewriteDamaged('f1', record)).equal(false);
  });
});

const entry = (role: TranscriptEntry['role'], text?: string): TranscriptEntry =>
  ({
    id: `e${Math.random()}`,
    at: '2026-12-24T00:00:00.000Z',
    role,
    ...(text === undefined ? {} : { text }),
  }) as TranscriptEntry;

describe('the last words of an agent', () => {
  it('should be the newest text the agent said, even when a tool call or result comes after it', () => {
    should(
      newestAgentText([
        entry('assistant', 'older'),
        entry('assistant', 'Tests are green.'),
        entry('tool'),
        entry('user', 'ok'),
      ]),
    ).equal('Tests are green.');
    should(newestAgentText([entry('assistant', 'said'), entry('assistant'), entry('assistant', '  ')])).equal('said');
  });

  it('should be nothing when the agent said none or there is no transcript', () => {
    should(newestAgentText([])).equal(undefined);
    should(newestAgentText([entry('user', 'hello'), entry('tool', 'ls'), entry('system', 'x')])).equal(undefined);
  });

  it('should keep a short text whole and cut a long one from its START, saying so', () => {
    should(endBounded('short')).equal('short');
    const long = `${'a'.repeat(OVER_LAST_WORDS_MAX)}END`;
    const cut = endBounded(long);
    should(cut.length).equal(OVER_LAST_WORDS_MAX);
    should(cut.startsWith(OVER_LAST_WORDS_CUT)).equal(true);
    should(cut.endsWith('END')).equal(true);
  });

  it('should count UTF-16 units, as the answer’s schema does, and never cut inside a pair', () => {
    const cut = endBounded('😀'.repeat(OVER_LAST_WORDS_MAX));
    should(cut.length).be.belowOrEqual(OVER_LAST_WORDS_MAX);
    should(cut.includes('\ufffd')).equal(false);
    should(
      WaitedAnswerSchema.safeParse({ asked: true, over: { since: '2026-12-24T23:00:00.000Z', lastWords: cut } })
        .success,
    ).equal(true);
    // The cut falls on the second half of a pair: that pair is left out whole.
    const pair = `${'x'.repeat(100)}😀${'y'.repeat(1979)}`;
    const bounded = endBounded(pair);
    should(bounded).equal(`${OVER_LAST_WORDS_CUT}${'y'.repeat(1979)}`);
    // And when the cut falls between two whole characters nothing is dropped.
    should(endBounded(`${'x'.repeat(100)}${'y'.repeat(1980)}`)).equal(`${OVER_LAST_WORDS_CUT}${'y'.repeat(1980)}`);
  });
});

describe('what the route answers', () => {
  const since = '2026-12-24T23:00:00.000Z' as never;
  it('should keep an answer the schema allows, and leave out last words that do not fit, never the word "over"', () => {
    const fits = { asked: true, over: { since, lastWords: 'done' } };
    should(fitted(fits)).eql(fits);
    should(fitted({ asked: true, over: { since, lastWords: 'x'.repeat(OVER_LAST_WORDS_MAX + 1) } })).eql({
      asked: true,
      over: { since },
    });
    should(fitted({ asked: false, over: { since, lastWords: '' } })).eql({ asked: false, over: { since } });
    should(fitted({ asked: false, over: null })).eql({ asked: false, over: null });
  });
});

describe('the turns the daemon has seen of a ferret', () => {
  it('should keep the ends of one launch and drop them when the launch is another', () => {
    const ledger = new TurnLedger();
    ledger.ended('a', 1, 10, 'none');
    ledger.ended('a', 1, 20);
    should(ledger.endsOf('a', 1)).eql([
      { atMs: 10, some: false },
      { atMs: 20, some: false },
    ]);
    should(ledger.endsOf('a', 2)).eql([]);
    should(ledger.endsOf('b', 1)).eql([]);
    ledger.ended('a', 2, 30);
    should(ledger.endsOf('a', 1)).eql([]);
    should(ledger.endsOf('a', 2)).eql([{ atMs: 30, some: false }]);
  });

  it('should remember only the last few ends', () => {
    const ledger = new TurnLedger();
    for (let at = 1; at <= 10; at += 1) ledger.ended('a', 1, at, at === 9 ? 'some' : 'none');
    should(ledger.endsOf('a', 1).map(end => end.atMs)).eql([3, 4, 5, 6, 7, 8, 9, 10]);
    should(ledger.endsOf('a', 1).map(end => end.some)).eql([false, false, false, false, false, false, true, false]);
  });

  it('should hand back the last end’s word with the latest sign of a later turn', () => {
    const ledger = new TurnLedger();
    should(ledger.lastWord('a', 1)).equal(undefined);
    ledger.began('a', 1, 5);
    should(ledger.lastWord('a', 1)).equal(undefined);
    ledger.ended('a', 1, 10, 'some');
    should(ledger.lastWord('a', 1)).eql({ endedAtMs: 10, background: 'some', beganAtMs: 5 });
    should(ledger.lastWord('a', 2)).equal(undefined);
    ledger.began('b', 1, 7);
    ledger.ended('b', 1, 8);
    should(ledger.lastWord('b', 1)).eql({ endedAtMs: 8, beganAtMs: 7 });
    should(ledger.lastWord('c', 1)).equal(undefined);
  });

  it('should count the registry’s working as a later turn only when it was stamped more than 3 s after the end', () => {
    const ledger = new TurnLedger();
    ledger.ended('a', 1, 10_000, 'none');
    // A short answer turn: the registry stamps its `working` a moment after the end that closed it.
    ledger.working('a', 1, 10_200);
    should(ledger.lastWord('a', 1)).eql({ endedAtMs: 10_000, background: 'none' });
    ledger.working('a', 1, 13_000);
    should(ledger.lastWord('a', 1)).eql({ endedAtMs: 10_000, background: 'none' });
    ledger.working('a', 1, 13_001);
    should(ledger.lastWord('a', 1)).eql({ endedAtMs: 10_000, background: 'none', beganAtMs: 13_001 });
    // A begin the harness reported itself is exact, and the later of the two stands.
    ledger.began('a', 1, 10_100);
    should(ledger.lastWord('a', 1)?.beganAtMs).equal(13_001);
    ledger.began('a', 1, 14_000);
    should(ledger.lastWord('a', 1)?.beganAtMs).equal(14_000);
    const exact = new TurnLedger();
    exact.ended('b', 1, 10_000);
    exact.began('b', 1, 10_100);
    should(exact.lastWord('b', 1)).eql({ endedAtMs: 10_000, beganAtMs: 10_100 });
    // A working stamp that came before the end is the turn that ended.
    const before = new TurnLedger();
    before.working('c', 1, 5_000);
    before.ended('c', 1, 10_000);
    should(before.lastWord('c', 1)).eql({ endedAtMs: 10_000 });
  });

  it('should hold a lease until it runs out and never shorten a longer one', () => {
    const ledger = new TurnLedger();
    should(ledger.leased('a', 0)).equal(false);
    ledger.lease('a', 0, 10_000);
    ledger.lease('a', 0, 5_000);
    should(ledger.leased('a', 9_999)).equal(true);
    should(ledger.leased('a', 10_000)).equal(false);
    should(ledger.leased('a', 1)).equal(false);
  });
});

const pane = (change: Partial<PaneSeen> = {}): PaneSeen => ({
  alive: true,
  dead: false,
  promptReady: true,
  activeWork: false,
  ...change,
});
const reads = (change: Partial<ScreenReads> = {}): ScreenReads => ({
  pane: async () => pane(),
  prompt: async () => ({}),
  turnRuns: async () => false,
  questionOpen: async () => false,
  ...change,
});

describe('what the pane shows, for one question', () => {
  it('should be clear only at a ready prompt with nothing in the way', async () => {
    should(await readScreen(reads())).equal('clear');
  });

  it('should be busy for each thing in the way', async () => {
    for (const change of [
      { alive: false },
      { dead: true },
      { promptReady: false },
      { activeWork: true },
      { startupParked: true },
      { blockingPrompt: 'Allow this?' },
      { draft: 'half a sentence' },
      { typing: true },
    ])
      should(await readScreen(reads({ pane: async () => pane(change) }))).equal('busy');
  });

  it('should take an empty draft as no draft', async () => {
    should(await readScreen(reads({ pane: async () => pane({ draft: '' }) }))).equal('clear');
  });

  it('should be busy for a permission prompt, a dialog or a prompt the turn watch recorded, and for an open question', async () => {
    should(await readScreen(reads({ prompt: async () => ({ permissionRequest: { tool: 'Bash' } }) }))).equal('busy');
    should(await readScreen(reads({ prompt: async () => ({ dialog: { kind: 'x' } }) }))).equal('busy');
    should(await readScreen(reads({ prompt: async () => ({ prompt: 'Pick one' }) }))).equal('busy');
    should(await readScreen(reads({ questionOpen: async () => true }))).equal('busy');
    // Codex while it writes its answer: a pane at rest, and a log that says the turn runs.
    should(await readScreen(reads({ turnRuns: async () => true }))).equal('busy');
  });

  it('should be busy while the login is read as spent on a usage limit', async () => {
    should(
      await readScreen(reads({ prompt: async () => ({ limit: { notice: 'limit reached', spend: false } }) })),
    ).equal('busy');
  });

  it('should be unknown when the pane or its record cannot be read, or a read throws', async () => {
    should(await readScreen(reads({ pane: async () => undefined }))).equal('unknown');
    should(await readScreen(reads({ prompt: async () => undefined }))).equal('unknown');
    should(await readScreen(reads({ prompt: async () => ({ unreadable: true }) }))).equal('unknown');
    should(
      await readScreen(
        reads({
          questionOpen: async () => {
            throw new Error('x');
          },
        }),
      ),
    ).equal('unknown');
  });
});

describe('the helpers of its own that a ferret has', () => {
  const tree = (
    kids: Record<string, readonly string[]>,
    states: Record<string, 'live' | 'ended' | 'unknown'>,
  ): HelperReads => ({
    children: ferret => kids[ferret] ?? [],
    stateOf: ferret => states[ferret] ?? 'unknown',
  });

  it('should find none when it has no children, or every one has ended, at any depth', () => {
    should(liveHelpers(tree({}, {}), 'lead')).equal('none');
    should(liveHelpers(tree({ lead: ['a'], a: ['b'] }, { a: 'ended', b: 'ended' }), 'lead')).equal('none');
  });

  it('should find a live one at any depth', () => {
    should(liveHelpers(tree({ lead: ['a'], a: ['b'] }, { a: 'ended', b: 'live' }), 'lead')).equal('some');
    should(liveHelpers(tree({ lead: ['a'] }, { a: 'live' }), 'lead')).equal('some');
  });

  it('should count one that cannot be read as unknown, and a live one beyond it as live', () => {
    should(liveHelpers(tree({ lead: ['a'] }, { a: 'unknown' }), 'lead')).equal('unknown');
    should(liveHelpers(tree({ lead: ['a', 'b'] }, { a: 'unknown', b: 'live' }), 'lead')).equal('some');
  });

  it('should stop at a loop in the records', () => {
    should(liveHelpers(tree({ lead: ['a'], a: ['lead', 'a'] }, { a: 'ended' }), 'lead')).equal('none');
  });
});
