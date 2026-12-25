import { describe, it } from 'bun:test';
import should from 'should';
import { freshReport } from '../../../../../daemon/lib/over/background.ts';
import { endBounded, newestAgentText } from '../../../../../daemon/lib/over/last-words.ts';
import { OVER_LAST_WORDS_CUT, OVER_LAST_WORDS_MAX, type TranscriptEntry } from '../../../../../contract/index.ts';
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

  it('should never cut a character in half', () => {
    const cut = endBounded(`${'😀'.repeat(OVER_LAST_WORDS_MAX)}`);
    should(Array.from(cut).length).equal(OVER_LAST_WORDS_MAX);
    should(cut.includes('\ufffd')).equal(false);
  });
});

describe('the turns the daemon has seen of a ferret', () => {
  it('should keep the ends of one launch and drop them when the launch is another', () => {
    const ledger = new TurnLedger();
    ledger.ended('a', 1, 10, 'none');
    ledger.ended('a', 1, 20);
    should(ledger.endsOf('a', 1)).eql([{ atMs: 10 }, { atMs: 20 }]);
    should(ledger.endsOf('a', 2)).eql([]);
    should(ledger.endsOf('b', 1)).eql([]);
    ledger.ended('a', 2, 30);
    should(ledger.endsOf('a', 1)).eql([]);
    should(ledger.endsOf('a', 2)).eql([{ atMs: 30 }]);
  });

  it('should remember only the last few ends', () => {
    const ledger = new TurnLedger();
    for (let at = 1; at <= 6; at += 1) ledger.ended('a', 1, at);
    should(ledger.endsOf('a', 1).map(end => end.atMs)).eql([3, 4, 5, 6]);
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
