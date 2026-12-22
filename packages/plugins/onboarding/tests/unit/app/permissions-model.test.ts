/**
 * THE PERMISSIONS MODEL AS A TABLE: what a tool's file comes to (its standing), what Next does for each standing with a pick, how a
 * tool ended after the files were read AGAIN, whether the run may go on, and the words, which come only from that read.
 */
import { describe, expect, it } from 'bun:test';
import {
  coveredBy,
  factsPending,
  rowLine,
  rowOf,
  type FileFacts,
  type Item,
  modeOf,
  optionsOf,
  outcomeOf,
  plainWords,
  type Plan,
  planFor,
  type Standing,
  standingLine,
  standingOf,
  UNREAD,
  verdictOf,
  withMode,
  wordsOf,
} from '../../../app/features/permissions/permissions-model.ts';

const facts = (over: Partial<FileFacts> = {}): FileFacts => ({
  text: '',
  withheld: false,
  pending: false,
  invalid: false,
  ...over,
});
const ok = (mode: 'auto' | 'skip'): Standing => ({ state: 'ok', mode });
const PENDING: Standing = { state: 'pending', mode: null };
const INVALID: Standing = { state: 'invalid', mode: null };

describe('the permission mode of a config file', () => {
  it('reads the default (skip) from an empty file, the key when it is set and unknown for anything else', () => {
    expect(modeOf('')).toBe('skip');
    expect(modeOf('permissionMode: auto\n')).toBe('auto');
    expect(modeOf('permissionMode: yolo\n')).toBeNull();
    expect(modeOf('- a\n- b\n')).toBeNull();
  });

  it('sets only that key and keeps every other key and comment', () => {
    const text = '# the binary\nbinary: claude\npermissionMode: skip # owner default\n';
    expect(withMode(text, 'auto')).toBe('# the binary\nbinary: claude\npermissionMode: auto # owner default\n');
    expect(() => withMode('- a\n', 'auto')).toThrow();
  });

  it('covers the harnesses it has a file for, in the order given, and leaves out any other', () => {
    expect(coveredBy(['codex', 'claude-code', 'fake-third']).map(harness => harness.key)).toEqual([
      'claude-code',
      'codex',
    ]);
  });
});

describe('the standing of a file', () => {
  const rows: readonly [string, Partial<FileFacts>, Standing][] = [
    ['an empty file is in effect and means Skip', {}, ok('skip')],
    ['a file that says auto', { text: 'permissionMode: auto\n' }, ok('auto')],
    [
      'a file that says something this page does not know',
      { text: 'permissionMode: yolo\n' },
      { state: 'unknown', mode: null },
    ],
    ['a file with a change that waits for the owner', { text: 'permissionMode: auto\n', pending: true }, PENDING],
    [
      'a file that does not check is NEVER in effect, whatever it says',
      { text: 'permissionMode: auto\n', invalid: true },
      INVALID,
    ],
    ['a file the daemon withheld', { withheld: true }, { state: 'unknown', mode: null }],
    ['invalid wins over pending', { pending: true, invalid: true }, INVALID],
  ];
  for (const [name, over, want] of rows) it(name, () => expect(standingOf(facts(over))).toEqual(want));
});

describe('what Next does for a tool with a pick', () => {
  const rows: readonly [string, Standing, 'auto' | 'skip' | undefined, 'auto' | 'skip', Plan][] = [
    ['already in effect with the pick', ok('auto'), undefined, 'auto', 'done'],
    ['in effect with the other mode', ok('skip'), undefined, 'auto', 'write'],
    ['waiting, and this very pick is the one that waits: not sent again', PENDING, 'skip', 'skip', 'held'],
    ['waiting, but the pick changed: a new save', PENDING, 'skip', 'auto', 'write'],
    ['waiting from before this visit: a new save', PENDING, undefined, 'skip', 'write'],
    ['a file that does not check cannot be written', INVALID, undefined, 'auto', 'blocked'],
    ['a file that cannot be read cannot be written', UNREAD, undefined, 'auto', 'blocked'],
  ];
  for (const [name, standing, heldWith, pick, want] of rows)
    it(name, () => expect(planFor(standing, heldWith, pick)).toBe(want));
});

describe('how a tool ended, from the read AFTER the attempt', () => {
  it('applied only when the file now says the pick and is in effect', () => {
    expect(outcomeOf(ok('auto'), 'auto')).toBe('applied');
    expect(outcomeOf(ok('skip'), 'auto')).toBe('unchanged');
    expect(outcomeOf(PENDING, 'auto')).toBe('held');
    expect(outcomeOf(INVALID, 'auto')).toBe('unknown');
    expect(outcomeOf(UNREAD, 'auto')).toBe('unknown');
  });
});

const item = (label: string, before: Standing, after: Standing, over: Partial<Item> = {}): Item => ({
  label,
  before,
  after,
  outcome: outcomeOf(after, 'auto'),
  retry: false,
  ...over,
});
const HELD = 'THE SHARED WORDS.';

describe('going on, and the words', () => {
  it('done when every tool is in effect with the pick', () => {
    const items = [item('Claude Code', ok('skip'), ok('auto')), item('Codex', ok('auto'), ok('auto'))];
    expect(verdictOf(items)).toBe('done');
    expect(wordsOf(items, 'done', HELD)).toBe('Claude Code and Codex are set.');
  });

  it('a held change: the shared words, and "nothing changes" only when no tool changed', () => {
    const items = [
      item('Claude Code', ok('skip'), PENDING, { oldStands: true }),
      item('Codex', ok('skip'), PENDING, { oldStands: true }),
    ];
    expect(verdictOf(items)).toBe('note');
    expect(wordsOf(items, 'note', HELD)).toBe(
      'The change for Claude Code and Codex waits for your OK. Until then both keep acting without asking. THE SHARED WORDS. Next goes on.',
    );
  });

  it('one tool changed and the other waits: it names the one that keeps its old setting', () => {
    const items = [
      item('Claude Code', ok('skip'), ok('auto')),
      item('Codex', ok('skip'), PENDING, { oldStands: true }),
    ];
    expect(wordsOf(items, 'note', HELD)).toBe(
      'Claude Code is set. The change for Codex waits for your OK. Until then Codex keeps acting without asking. THE SHARED WORDS. Next goes on.',
    );
  });

  it("a refusal says no and is not retried: note, with the daemon's reason per tool", () => {
    const items = [
      item('Codex', ok('skip'), ok('skip'), { reason: 'this device may not change harness-codex.yaml', retry: false }),
    ];
    expect(verdictOf(items)).toBe('note');
    expect(wordsOf(items, 'note', HELD)).toBe(
      'Codex was not changed: this device may not change harness-codex.yaml. Next goes on; until then nothing changes for your ferrets.',
    );
  });

  it('a daemon that failed stays and tries again; "Nothing was changed" only when the read proves it', () => {
    const same = [item('Codex', ok('skip'), ok('skip'), { reason: 'The daemon answered 500.', retry: true })];
    expect(verdictOf(same)).toBe('retry');
    expect(wordsOf(same, 'retry', HELD)).toBe(
      'Codex was not changed: The daemon answered 500. Nothing was changed. Try Next again.',
    );
    const half = [
      item('Claude Code', ok('skip'), ok('auto')),
      item('Codex', ok('skip'), ok('skip'), { reason: 'down', retry: true }),
    ];
    expect(wordsOf(half, 'retry', HELD)).toBe('Claude Code is set. Codex was not changed: down. Try Next again.');
    const unread = [item('Codex', UNREAD, UNREAD, { retry: true })];
    expect(wordsOf(unread, 'retry', HELD)).toBe('Could not read what applies for Codex. Try Next again.');
  });

  it('a file that does not check is a note (the person is told where), never "applied"', () => {
    const items = [item('Claude Code', INVALID, INVALID)];
    expect(verdictOf(items)).toBe('note');
    expect(wordsOf(items, 'note', HELD)).toBe(
      'Could not read what applies for Claude Code. Next goes on; until then nothing changes for your ferrets.',
    );
  });
});

describe('the words say one thing once, however many tools it is about', () => {
  it('two tools with the same outcome share one sentence; different ones keep their own, in tool order', () => {
    expect(
      wordsOf(
        [
          item('Claude Code', ok('skip'), ok('skip'), { outcome: 'unchanged', unanswered: true, retry: true }),
          item('Codex', ok('skip'), ok('skip'), { outcome: 'unchanged', unanswered: true, retry: true }),
        ],
        'retry',
        HELD,
      ),
    ).toBe('No answer for Claude Code and Codex. Try Next again.');
    expect(
      wordsOf(
        [
          item('Claude Code', ok('skip'), ok('skip'), { outcome: 'unchanged', reason: 'a', retry: false }),
          item('Codex', ok('skip'), ok('skip'), { outcome: 'unchanged', reason: 'b', retry: false }),
        ],
        'note',
        HELD,
      ),
    ).toContain('Claude Code was not changed: a. Codex was not changed: b.');
    expect(
      wordsOf(
        [
          item('Claude Code', UNREAD, UNREAD, { outcome: 'unknown', retry: true }),
          item('Codex', UNREAD, UNREAD, { outcome: 'unknown', retry: true }),
        ],
        'retry',
        HELD,
      ),
    ).toContain('Could not read what applies for Claude Code and Codex.');
  });

  it('a held change names the old setting where it is known, and says the change waits, not the tool', () => {
    expect(wordsOf([item('Codex', ok('auto'), PENDING, { oldStands: true })], 'note', HELD)).toContain(
      'The change for Codex waits for your OK. Until then Codex stays within limits.',
    );
    expect(
      wordsOf(
        [
          item('Claude Code', ok('auto'), PENDING, { oldStands: true }),
          item('Codex', ok('skip'), PENDING, { oldStands: true }),
        ],
        'note',
        HELD,
      ),
    ).toContain(
      'The change for Claude Code waits for your OK. Until then Claude Code stays within limits. The change for Codex waits for your OK. Until then Codex keeps acting without asking.',
    );
    expect(wordsOf([item('Codex', UNREAD, PENDING)], 'note', HELD)).toContain('Until then the old setting applies.');
    // Not certain (the change was applied, then another waits; or the file is no longer the held write): the old setting is not named.
    expect(wordsOf([item('Codex', ok('auto'), PENDING)], 'note', HELD)).toContain(
      'The change for Codex waits for your OK. Until then the old setting applies.',
    );
  });

  it('the last sentence is only "Next goes on." when every tool left is held; with anything refused, silent or unread it stays as it was', () => {
    expect(wordsOf([item('Codex', ok('auto'), PENDING, { oldStands: true })], 'note', HELD)).toBe(
      'The change for Codex waits for your OK. Until then Codex stays within limits. THE SHARED WORDS. Next goes on.',
    );
    const refused = item('Claude Code', ok('skip'), ok('skip'), { outcome: 'unchanged', reason: 'no', retry: false });
    expect(wordsOf([refused, item('Codex', ok('skip'), PENDING, { oldStands: true })], 'note', HELD)).toBe(
      'Claude Code was not changed: no. The change for Codex waits for your OK. Until then Codex keeps acting without asking. THE SHARED WORDS. Next goes on; until then nothing changes for your ferrets.',
    );
  });

  it('the closing row also says it once for tools in the same standing', () => {
    expect(
      rowOf([
        { label: 'Claude Code', standing: ok('auto') },
        { label: 'Codex', standing: ok('auto') },
      ]).words,
    ).toBe('Claude Code and Codex stay within limits.');
    expect(
      rowOf([
        { label: 'Claude Code', standing: ok('skip') },
        { label: 'Codex', standing: ok('skip') },
      ]).words,
    ).toBe('Claude Code and Codex act without asking.');
    expect(
      rowOf([
        { label: 'Claude Code', standing: PENDING },
        { label: 'Codex', standing: PENDING },
      ]).words,
    ).toBe('The change for Claude Code and Codex waits for your OK. Until then the old settings apply.');
    expect(
      rowOf([
        { label: 'Claude Code', standing: ok('auto') },
        { label: 'Codex', standing: PENDING },
      ]).words,
    ).toBe(
      'Claude Code stays within limits. The change for Codex waits for your OK. Until then the old setting applies.',
    );
  });
});

describe('the shell\'s bare "The daemon answered 500." in plain words', () => {
  it("says the machine had a problem; any sentence of the machine's own stays as it is", () => {
    expect(plainWords('The daemon answered 500.')).toBe('The machine had a problem on its side.');
    expect(plainWords('The daemon answered 503')).toBe('The machine had a problem on its side.');
    expect(plainWords('The daemon answered 404.')).toBe('The machine refused it (404).');
    expect(plainWords('this device may not change harness-codex.yaml')).toBe(
      'this device may not change harness-codex.yaml',
    );
  });
});

describe('the closing row, per tool, from the files now', () => {
  it('says limits, without asking, waits for your OK, or could not be read', () => {
    expect(standingLine('Codex', ok('auto'))).toBe('Codex stays within limits.');
    expect(standingLine('Codex', ok('skip'))).toBe('Codex acts without asking.');
    expect(standingLine('Codex', PENDING)).toBe('The change for Codex waits for your OK.');
    expect(standingLine('Codex', INVALID)).toBe('Could not read what applies for Codex.');
    expect(standingLine('Codex', UNREAD)).toBe('Could not read what applies for Codex.');
  });
});

describe('the words of the two choices', () => {
  it('say only what the picked tools do, in the checked words', () => {
    const both = optionsOf(coveredBy(['claude-code', 'codex']));
    expect(both[0]?.value).toBe(
      "Claude Code blocks what looks risky and sometimes asks you. Codex changes files in the project folder and can ask you for more. With an API key, a cloud account or an Enterprise plan, Claude's checks can use extra tokens.",
    );
    expect(optionsOf(coveredBy(['codex']))[0]?.value).toBe(
      'Codex changes files in the project folder and can ask you for more.',
    );
  });
});

describe('the closing row and the facts the page waits for', () => {
  it('a change that waits says what applies meanwhile; a tick only when every tool is in effect', () => {
    expect(rowLine('Codex', PENDING)).toBe(
      'The change for Codex waits for your OK. Until then the old setting applies.',
    );
    expect(rowOf([{ label: 'Codex', standing: ok('auto') }]).inEffect).toBe(true);
    expect(rowOf([{ label: 'Codex', standing: PENDING }]).inEffect).toBe(false);
    expect(rowOf([{ label: 'Codex', standing: INVALID }]).inEffect).toBe(false);
    expect(rowOf([]).inEffect).toBe(false);
  });

  it('a covered tool with no install fact is pending; a tool the page does not cover never holds it up', () => {
    expect(factsPending([{ key: 'claude-code' }])).toBe(true);
    expect(factsPending([{ key: 'claude-code', install: { found: true } }, { key: 'codex' }])).toBe(true);
    expect(
      factsPending([
        { key: 'claude-code', install: { found: false } },
        { key: 'codex', install: { found: true } },
      ]),
    ).toBe(false);
    expect(factsPending([{ key: 'some-other-tool' }])).toBe(false);
    expect(factsPending([])).toBe(false);
  });
});
