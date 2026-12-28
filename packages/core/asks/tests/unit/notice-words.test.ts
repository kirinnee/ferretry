import { describe, expect, test } from 'bun:test';
import { type AskRow, ferretInTitle, fitRow } from '../../contract/v2/index.ts';
import {
  agendaTexts,
  checkItemWords,
  checkNoticeWords,
  itemWordFaults,
  noticeWordFaults,
  StubAsksV2,
  StubAsksV2Store,
  failure,
  withAgendas,
} from '../../contract/testing/v2.ts';
import { plainLine, summaryOf } from '../../daemon/lib/store/rows.ts';

const GOOD = {
  title: 'Willow is waiting for its login',
  why: 'Nothing to do. It goes on Thu, Dec 24, 10:00 AM PST.',
  context: 'Its login `claude-default` hit its limit.\nTo move it now: `fy move mxko2u9z-c3d4b16d -a claude-2`',
};

describe('itemWordFaults: an item about a task', () => {
  const ITEM = {
    title: 'Approve the plan: Badge colour',
    premise: '“Badge colour” has a spec that needs your yes before it moves on.',
    context: 'Intent: a green badge and/or a blue one, by 10:30.\n3 lines in 1 file. The names are on the task.',
    whereWeAre: '“Badge colour” waits.',
    rounds: [
      {
        action: {
          type: 'choice' as const,
          options: [
            { id: 'approve', label: 'Approve', detail: 'The task moves on.' },
            { id: 'change', label: 'Change' },
          ],
          recommended: 'approve',
          why: 'It is small.',
        },
        after: 'It goes on.',
      },
    ],
  };

  test('plain words have no fault, a slash or a time in them neither', () => {
    expect(itemWordFaults(agendaTexts(ITEM))).toEqual([]);
    expect(itemWordFaults({ title: 'It works 24/7', why: undefined })).toEqual([]);
  });

  test.each([
    ['a task’s id', 'Task: &F12', 'the id of a task or an ask ("&F12")'],
    ['a bare id', 'F12: a watch waits', 'the id of a task or an ask ("F12")'],
    ['an ask’s id', 'See ^A7.', 'the id of a task or an ask ("^A7")'],
    ['a command, in backticks too', 'type `fy task drop`', 'a command ("fy t")'],
    ['a path', 'It changed src/badge.ts.', 'a path ("src/badge.ts")'],
    ['a folder', 'It lies in `src/badges`.', 'a path ('],
    ['a whole path', 'It lies in /home/nova/shop', 'a path ("/h")'],
    ['a path from home', 'It lies in ~/shop', 'a path ("~/s")'],
    ['a file name', 'It changed badge.ts.', 'a file name ("badge.ts")'],
    ['a commit', 'Commit `0cea98bb65`', 'an id ("0cea98bb65")'],
  ])('%s is a fault wherever it stands', (_name, text, said) => {
    const [round] = ITEM.rounds;
    if (round === undefined) throw new Error('no round');
    const places = [
      { ...ITEM, title: text },
      { ...ITEM, premise: text },
      { ...ITEM, context: text },
      { ...ITEM, whereWeAre: text },
      { ...ITEM, rounds: [{ ...round, after: text }] },
      { ...ITEM, rounds: [{ ...round, action: { ...round.action, why: text } }] },
      {
        ...ITEM,
        rounds: [
          { ...round, action: { ...round.action, options: [{ id: 'approve', label: 'Approve', detail: text }] } },
        ],
      },
    ];
    for (const place of places) {
      expect(itemWordFaults(agendaTexts(place)).join('\n')).toContain(said);
      expect(() => checkItemWords(agendaTexts(place))).toThrow('is not in the owner');
    }
  });

  test('the agenda every plugin tests with refuses an item that names an id', async () => {
    const asks = withAgendas(new StubAsksV2(new StubAsksV2Store(), 'board'));
    const item = { ...ITEM, topic: 'A7', links: { tasks: ['F12'], artifacts: [] } };
    const raise = (agenda: unknown, requestId: string) =>
      asks.raiseAgenda?.({ agenda, urgency: 1 } as never, { requestId, raiseKey: requestId });
    expect(await raise(item, 'one')).toBeDefined();
    expect(await failure(raise({ ...item, whereWeAre: '&F12 waits.' }, 'two'))).toMatchObject({
      message: expect.stringContaining('where we are holds the id of a task'),
    });
  });
});

describe('noticeWordFaults', () => {
  test('a clear notice has no fault', () => {
    expect(noticeWordFaults(GOOD)).toEqual([]);
  });

  test('a name that holds one of our words, and a context the app reads as data, are no fault', () => {
    expect(noticeWordFaults({ ...GOOD, why: 'It moves to claude-b-wrapper now.' })).toEqual([]);
    expect(noticeWordFaults({ ...GOOD, title: 'Approve the plugin hooks-demo?' })).toEqual([]);
    expect(noticeWordFaults({ ...GOOD, context: '{"until":"2026-12-18T10:00:00.000Z"}' })).toEqual([]);
  });

  test.each([
    ['a long title', { title: 'Willow is waiting for its login because no other one is set up' }, 'the title is'],
    ['a ferret id in the title', { title: 'mxko2u9z-c3d4b16d is waiting' }, 'the title holds an id'],
    ['a commit in the title', { title: 'Build 0cea98bb65 failed' }, 'the title holds an id'],
    ['a command in the title', { title: 'Run `fy login`' }, 'backtick'],
    ['a long first line', { why: 'It waits. '.repeat(17) }, 'the first line of why is'],
    ['a text cut at its cap', { why: `Ok.\n${'word '.repeat(600)}`.slice(0, 2_048) }, 'why was cut'],
    ['an id outside backticks', { context: 'It is mxko2u9z-c3d4b16d.' }, 'context holds an id'],
    ['a machine time', { why: 'It goes on at 2026-12-13T18:00:00.000Z.' }, 'a machine time'],
    ['a word a plain one replaces', { title: 'Willow is waiting on a prompt' }, 'title says "prompt"'],
    ['the same in the second line', { why: 'Its inbox is full.' }, 'the first line of why says "inbox"'],
    ['a word of ours', { why: 'No other login of the same harness.' }, '"harness"'],
  ])('%s is a fault', (_name, words, said) => {
    expect(noticeWordFaults({ ...GOOD, ...words }).join('\n')).toContain(said);
    expect(() => checkNoticeWords({ ...GOOD, ...words })).toThrow('is not understandable');
  });

  test('the stub every plugin tests with refuses a daemon notice the owner could not understand', async () => {
    const asks = new StubAsksV2(new StubAsksV2Store(), 'warden');
    const notice = { kind: 'notice', raisedBy: 'daemon', ...GOOD } as const;
    await expect(asks.raise({ ...notice, title: 'mxko2u9z-c3d4b16d stopped' }, { requestId: 'r1' })).rejects.toThrow(
      'the title holds an id',
    );
    expect(await asks.raise(notice, { requestId: 'r2' })).toBe('A1' as never);
  });
});

test.each([
  ['willow', 'Willow'],
  [':willow', 'Willow'],
  ['Notice words for every raiser', 'Notice words for…'],
  ['interactive', 'A ferret'],
  ['mxko2u9z-c3d4b16d', 'A ferret'],
  ['  ', 'A ferret'],
  [undefined, 'A ferret'],
])('ferretInTitle(%p) says %p', (name, said) => {
  expect(ferretInTitle(name)).toBe(said);
});

describe('a list row is never cut within a word', () => {
  const why = 'The Warden moves a ferret whose login hit a limit to another login. '.repeat(4);
  const whole = new Set(why.split(' '));
  const lastWord = (text: string | undefined): string => (text ?? '').replace(/…$/u, '').split(' ').at(-1) ?? '';

  test('the stored summary ends at a word', () => {
    const summary = summaryOf(why);
    expect(summary.length).toBeLessThanOrEqual(160);
    expect(summary.endsWith('…')).toBe(true);
    expect(whole.has(lastWord(summary)) || whole.has(`${lastWord(summary)}.`)).toBe(true);
  });

  test('a why of several lines whose first ends a sentence has that sentence alone as its summary', () => {
    expect(summaryOf('Yes lets only this one merge through.\n- Pull request: acme/app#12\n- Commit: abc')).toBe(
      'Yes lets only this one merge through.',
    );
    expect(summaryOf('Waiting for you\n- one\n- two')).toBe('Waiting for you - one - two');
    expect(summaryOf('One sentence only.')).toBe('One sentence only.');
  });

  test('a list line is plain text: the marks around code are gone, the code stays, and a mark the cut left open too', () => {
    expect(plainLine(summaryOf('It wants to change `.claude/settings.json`.\n- Folder: `/work/app`'))).toBe(
      'It wants to change .claude/settings.json.',
    );
    const cut = plainLine(summaryOf(`Run ${'`fy show A1` or '.repeat(20)}`));
    expect(cut).not.toContain('`');
    expect(cut.endsWith('…')).toBe(true);
  });

  test('a row over its size shrinks the summary, then the title, at words', () => {
    const row = {
      id: 'A1',
      ref: '^A1',
      type: 'notice',
      state: 'open',
      title: 'word '.repeat(48).trim(),
      urgency: 1,
      waiting: 'owner',
      about: { kind: 'ferret', ref: 'mxko2u9z-c3d4b16d' },
      raisedBy: 'daemon',
      raiser: 'warden',
      at: '2026-12-13T10:00:00.000Z',
      summary: summaryOf(why),
    } as unknown as AskRow;
    const fitted = fitRow(row);
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(512);
    if (fitted.summary !== undefined) expect(whole.has(lastWord(fitted.summary))).toBe(true);
    expect(lastWord(fitRow({ ...row, title: '語 '.repeat(120).trim() }).title)).toBe('語');
  });
});
