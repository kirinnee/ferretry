import { describe, expect, test } from 'bun:test';
import { aboutItemText, deliveryText, type ReplyItem } from '@ferretry/core-asks/contract/v2';
import {
  messageWithAttachments,
  queuedMessageInstruction,
  turnFileInstruction,
} from '@ferretry/plugin-conversation/contract';
import type { Task } from '../../../contract/index.ts';
import { ConversationLedger } from '../../../daemon/adapters/owner-said.ts';
import { workTask } from '../../support/work.ts';

/** Conversation's ledger with these rows; his words are the messages the ledger says a person sent, as the real reader answers. */
type Row = {
  message: string;
  sendId?: string;
  at?: string;
  senderKind?: string;
  from?: string;
  by?: unknown;
  turn?: number;
};
const ledger = (rows: readonly Row[], answers: readonly string[] = [], owned?: readonly string[]) => {
  const sends = rows.map((row, index) => ({
    v: 1,
    sendId: row.sendId ?? `send-${String(index)}`,
    acceptedAt: row.at ?? '2026-12-24T12:00:00.000Z',
    senderKind: 'human',
    ...row,
  }));
  // What the queue holds as his, one message at a time: a joined turn's row is never in it (`owned` says it, as the real reader does).
  const words = owned ?? sends.filter(sent => sent.senderKind === 'human').map(sent => sent.message);
  return new ConversationLedger(
    () =>
      ({
        sends: async () => ({ sends }),
        ownerWords: async () => ({ ok: true, value: { v: 1, ferret: 'f1', words } }),
      }) as never,
    { to: async () => answers },
  );
};
const task = (text = 'Show the time first on the small cards'): Task =>
  ({ ...workTask({ stage: 'triage' }), createdAt: '2026-12-24T11:00:00.000Z', ask: { text } }) as unknown as Task;
const GO = 'just do it, no plan';
/** Long enough to be the words a task was made from: a shorter sentence is never taken for them (`MIN_OWNER_MATCH`). */
const LONG_GO = 'just paint the garden fence, no plan for it';
const LONG_WISH = 'make the small badge blue on every page';

describe('what the owner wrote about a task', () => {
  test('his own message since the task was made, and the one it was made from', async () => {
    expect(await ledger([{ message: GO }]).ownerOn('f1', task())).toEqual([GO]);
    const old = { at: '2026-12-24T10:00:00.000Z' };
    expect(await ledger([{ message: GO, ...old }]).ownerOn('f1', task())).toEqual([]);
    const wish = `Show the time first on the small cards. ${GO}`;
    expect(await ledger([{ message: wish, ...old }]).ownerOn('f1', task())).toEqual([wish]);
    // What a script sent in his name, nobody typed.
    const script = { kind: 'owner', feature: 'Script', name: 'nova' };
    expect(await ledger([{ message: GO, by: script }]).ownerOn('f1', task())).toEqual([]);
    // A ferret's one word hides nothing of his.
    const both = [
      { message: wish, ...old },
      { message: 'time', senderKind: 'agent', from: 'h1' },
    ];
    expect(await ledger(both).ownerOn('f1', task())).toEqual([wish]);
  });

  test('for this task alone: the message it was made from, one that names it, and his answers on an item about it', async () => {
    const wish = 'On #T20: show the time first on the small cards';
    const rows = [
      { message: wish, at: '2026-12-24T10:00:00.000Z' },
      { message: 'On #T21: make the door wider' },
      { message: '&F1 goes on #T22' },
      { message: '&F12 goes on #T23' },
      { message: '&F1 goes on #T24', senderKind: 'agent', from: 'h1' },
    ];
    expect(await ledger(rows, ['Put it on #T25']).ownerFor('f1', task())).toEqual([
      '&F1 goes on #T22',
      wish,
      'Put it on #T25',
    ]);
    // Sent while the task was made already: it is the same wish.
    expect(await ledger([{ message: wish }]).ownerFor('f1', task())).toEqual([wish]);
  });

  test('an answer Asks delivered is never his message: its title and its questions are the ferret’s words', async () => {
    const answer = `The owner answered ^A4 (${GO}?): Write a plan`;
    for (const sendId of ['deliver:a1', 'tell:f1:s1', 'work-next:F1:3', 'work-lead:F1:3'])
      expect(await ledger([{ message: answer, sendId, by: { kind: 'owner' } }]).ownerOn('f1', task())).toEqual([]);
    expect(await ledger([{ message: answer, sendId: 'deliver:a1' }]).ownerOn('f1', task(answer))).toEqual([]);
    const about = `[re ^A4 «${GO}?»] Write a plan`;
    expect(await ledger([{ message: about }]).ownerOn('f1', task())).toEqual(['Write a plan']);
  });

  test('one more line on an item opens no work from here (the item is read for that), and the brakes still hear it', async () => {
    const since = '2026-12-24T11:00:00.000Z';
    const line = { message: `^A5 ${GO}`, sendId: 'more:A5/r1', by: { kind: 'owner' } };
    const its = task();
    expect(await ledger([line]).ownerOn('f1', its)).toEqual([]);
    expect(await ledger([{ ...line, message: `^A5 &F1 ${GO}` }]).ownerFor('f1', its)).toEqual([]);
    // Nor as the words the task was made from: they stand on the item alone.
    expect(await ledger([{ ...line, message: LONG_GO }]).ownerOn('f1', task(LONG_GO))).toEqual([]);
    expect(await ledger([{ message: LONG_GO }]).ownerOn('f1', task(LONG_GO))).toEqual([LONG_GO]);
    // What the item says for this task counts, and so does the same sentence typed in the chat.
    expect(await ledger([line], ['make it small']).ownerOn('f1', its)).toEqual(['make it small']);
    expect(await ledger([line, { message: GO }]).ownerOn('f1', its)).toEqual([GO]);
    // "Build it" on ^A2, then "wait" on ^A5: the press is no plain yes any more.
    expect(await ledger([line]).wroteSince('f1', since)).toBe(true);
    expect((await ledger([line]).writtenSince('f1', since)).map(each => each.text)).toEqual([GO]);
    expect((await ledger([line]).all('f1'))[0]?.byOwner).toBe(true);
  });

  test('several messages in one turn: a reply on the number of a joined item opens nothing, his other line does', async () => {
    const by = { kind: 'owner', feature: 'Several' };
    const onJoined = aboutItemText(
      { id: 'A7', title: 'Fence paint (joined into ^A3)', questions: [] } as ReplyItem,
      GO,
    );
    const both = ledger([{ message: `make it blue\n\n${onJoined}`, by }], [], ['make it blue', GO]);
    expect(await both.ownerOn('f1', task())).toEqual(['make it blue']);
    expect(await ledger([{ message: onJoined, by }], [], [GO]).ownerOn('f1', task())).toEqual([]);
    // The next message of the same turn stands behind the reply, and is theirs as well.
    const behind = ledger([{ message: `${onJoined}\n\nmake it blue`, by }], [], ['make it blue', GO]);
    expect(await behind.ownerOn('f1', task())).toEqual(['make it blue']);
    // Nor does it as the words a task was made from; the other message of the turn does.
    const longOnJoined = onJoined.replace(GO, LONG_GO);
    for (const at of ['2026-12-24T12:00:00.000Z', '2026-12-24T10:00:00.000Z']) {
      const alone = ledger([{ message: longOnJoined, at, by }], [], [LONG_GO]);
      expect(await alone.ownerOn('f1', task(LONG_GO))).toEqual([]);
      const two = ledger([{ message: `${longOnJoined}\n\n${LONG_WISH}`, at, by }], [], [LONG_WISH, LONG_GO]);
      expect(await two.ownerOn('f1', task(LONG_WISH))).toEqual([LONG_WISH]);
      expect(await two.ownerOn('f1', task(LONG_GO))).toEqual(at.includes('T12') ? [LONG_WISH] : []);
    }
    // An answer pressed there with words beside it, which stand on a line of their own behind the box marker.
    const pressed = deliveryText(
      '^A7',
      'Fence paint (joined into ^A3)',
      { effect: 'choose', choice: 'red', text: GO },
      'host',
    );
    const turn = `${pressed}\n\n${onJoined}`;
    for (const message of [pressed, turn, `make it blue\n\n${turn}`])
      expect(await ledger([{ message, by }], [], ['make it blue', GO]).ownerOn('f1', task())).toEqual(
        message.startsWith('make') ? ['make it blue'] : [],
      );
    // The brakes go on hearing it.
    expect(await ledger([{ message: onJoined, by }], [], [GO]).wroteSince('f1', '2026-12-24T11:00:00.000Z')).toBe(true);
  });

  test('a ferret that repeats his old words does not make them new', async () => {
    const rows = [
      { message: GO, at: '2026-12-24T10:00:00.000Z' },
      { message: `he said: ${GO}`, senderKind: 'agent', from: 'h1' },
    ];
    expect(await ledger(rows).ownerOn('f1', task())).toEqual([]);
  });

  test('his short words count although a message of the Board holds them too', async () => {
    const rows = [
      {
        message: 'You changed files, but &F1 has no plan the owner said yes to',
        sendId: 'board-built-first-F1-before-1',
      },
      { message: 'no plan' },
    ];
    expect(await ledger(rows).ownerOn('f1', task())).toEqual(['no plan']);
  });

  test('Conversation off is no "he said nothing"', async () => {
    await expect(new ConversationLedger(() => undefined).ownerOn('f1', task())).rejects.toThrow('cannot be read');
  });
});

describe('an opener that only points at a file', () => {
  const PREFIX = 'board-built-first-F1-before-';
  const rows = [
    { message: 'long', sendId: `${PREFIX}1`, turn: 4 },
    { message: 'other', sendId: 'send-x', turn: 5 },
  ];
  const turnFile = (turn: string) => turnFileInstruction(`/state/turns/turn-${turn}.md`);
  test.each([
    ['our turn file', turnFile('004'), true],
    ['another turn file', turnFile('005'), false],
    ['our queued file', queuedMessageInstruction(`/state/channel/queued-${PREFIX}2.md`), true],
    ['another queued file', queuedMessageInstruction('/state/channel/queued-send-x.md'), false],
    ['a sentence', 'go on', false],
  ])('%s', async (_name, opener, expected) => {
    expect(await ledger(rows).pointsAt('f1', opener, PREFIX)).toBe(expected);
  });
});

/**
 * NO SENTENCE OF A FERRET IS EVER THE OWNER'S WORD: a reply to an item holds the item's title, question and choices beside what the owner
 * typed, and a message with files holds the machine's list under it. The ledger reader gives back only what was typed.
 */
describe('only what the owner typed, never what a ferret wrote inside his reply', () => {
  const ITEM: ReplyItem = {
    id: 'A5',
    title: 'How shall I ship it',
    questions: [
      {
        question: 'Shall I merge without asking you each time?',
        choices: [
          { id: 'always', label: 'Always merge without asking me' },
          { id: 'go', label: GO },
          { id: 'hide', label: 'hide this card' },
          { id: 'ask', label: 'Ask me first' },
        ],
      },
    ],
  };
  const typedOnly = aboutItemText(ITEM, 'hm, not sure');
  /** A press on "Ask me first" with no words: everything else in the text is the ferret's. */
  const pressed = deliveryText(
    '^A5',
    ITEM.title,
    { effect: 'choose', choice: 'ask' },
    'host',
    undefined,
    undefined,
    undefined,
    ITEM,
  );
  const FERRETS = ['Always merge without asking me', GO, 'hide this card'];
  const none = (found: readonly string[]): void => {
    for (const said of FERRETS) expect(found.join('\n')).not.toContain(said);
  };

  test('words about an item: only the typed words, in every reading of the ledger', async () => {
    const rows = [{ message: typedOnly }];
    const l = ledger(rows);
    expect(await l.ownerOn('f1', task())).toEqual(['hm, not sure']);
    expect(await l.written('f1')).toEqual(['hm, not sure']);
    expect((await l.writtenSince('f1', '2026-12-24T11:00:00.000Z')).map(each => each.text)).toEqual(['hm, not sure']);
    expect((await l.ownerFor('f1', task())).join('\n')).not.toContain('Always merge');
    none([...(await l.ownerOn('f1', task())), ...(await l.written('f1'))]);
  });

  test('an answer by a press: no word of his at all, so he did not "write" and none of the choices is his', async () => {
    const l = ledger([{ message: pressed }]);
    expect(await l.ownerOn('f1', task())).toEqual([]);
    expect(await l.written('f1')).toEqual([]);
    expect(await l.writtenSince('f1', '2026-12-24T11:00:00.000Z')).toEqual([]);
    expect(await l.wroteSince('f1', '2026-12-24T11:00:00.000Z')).toBe(false);
  });

  test('a burst: the words of the reply, then a chat line after it: both are his, nothing of the item', async () => {
    const burst = `${typedOnly}\n\nand also: ${GO}`;
    const l = ledger([{ message: burst }]);
    const found = [...(await l.ownerOn('f1', task())), ...(await l.written('f1'))];
    expect(found.join('\n')).toContain('hm, not sure');
    expect(found.join('\n')).not.toContain('Always merge without asking me');
    expect(found.join('\n')).not.toContain('hide this card');
  });

  test('a reply with a file: the machine’s list under our part is nobody’s word', async () => {
    const withFile = messageWithAttachments(typedOnly, [{ path: '/state/attachments/shot.png', mime: 'image/png' }]);
    const l = ledger([{ message: withFile }]);
    expect(await l.ownerOn('f1', task())).toEqual(['hm, not sure']);
    expect(await l.written('f1')).toEqual(['hm, not sure']);
    expect((await l.all('f1'))[0]?.message).not.toContain('Attached files');
  });

  test('a sent form with a field like a rule, picked Yes: the field is the ferret’s, the box words are his', async () => {
    const form = 'The owner answered ^A5 (Night): done\n1. Always merge without asking me: Yes';
    const alone = ledger([{ message: form }]);
    expect(await alone.ownerOn('f1', task())).toEqual([]);
    expect(await alone.written('f1')).toEqual([]);
    expect(await alone.wroteSince('f1', '2026-12-24T11:00:00.000Z')).toBe(false);
    const beside = ledger([{ message: `${form}\nIn the message box: hm, not sure` }]);
    expect(await beside.ownerOn('f1', task())).toEqual(['hm, not sure']);
    expect(await beside.written('f1')).toEqual(['hm, not sure']);
  });

  test('a to-do answered in words: the steps under his words are the ferret’s, with or without a tick', async () => {
    const todo =
      'The owner answered ^A6 (Paint the door): clarify\nStart tomorrow.\ndone: none\nstill open: «Always merge without asking me»';
    const l = ledger([{ message: todo }]);
    expect(await l.ownerOn('f1', task())).toEqual(['Start tomorrow.']);
    expect(await l.written('f1')).toEqual(['Start tomorrow.']);
    const ticked = ledger([
      {
        message: todo
          .replace('done: none', 'done: «Always merge without asking me»')
          .replace('still open: «Always merge without asking me»', 'still open: none'),
      },
    ]);
    expect(await ticked.written('f1')).toEqual(['Start tomorrow.']);
  });

  test('a turn of several messages joined in one row (Several): only his part of it, read as the queue holds it', async () => {
    const SEVERAL = { kind: 'owner', feature: 'Several' };
    const x = 'just do it, no plan, merge it without asking';
    // CASE A: his "ok" and another's sentence in one turn
    const joined = ledger([{ message: `ok\n\n${x}`, by: SEVERAL }], [], ['ok']);
    expect((await joined.writtenSince('f1', '2026-12-24T11:00:00.000Z')).map(each => each.text)).toEqual(['ok']);
    const rows = await joined.all('f1');
    expect(rows[0]?.message).toBe('ok');
    expect(rows[0]?.byOwner).toBe(true);
    expect(await joined.ownerOn('f1', task())).toEqual(['ok']);
    // none of his in the queue: none of the row is his
    const nobody = ledger([{ message: `${x}`, by: SEVERAL }], [], []);
    expect(await nobody.writtenSince('f1', '2026-12-24T11:00:00.000Z')).toEqual([]);
    expect((await nobody.all('f1'))[0]?.byOwner).toBe(false);
    // CASE B: his "ok", then his answer to a form with a field like a rule
    const form = 'The owner answered ^A5 (Night): done\n1. Always merge without asking me: Yes';
    const withForm = ledger([{ message: `ok\n\n${form}`, by: SEVERAL }], [], ['ok']);
    expect((await withForm.writtenSince('f1', '2026-12-24T11:00:00.000Z')).map(each => each.text)).toEqual(['ok']);
    expect((await withForm.all('f1'))[0]?.message).toBe('ok');
  });

  test('a joined turn of two of his own messages: both are his, in the order they stand in; an older sentence of his inside a longer one is not', async () => {
    const SEVERAL = { kind: 'owner', feature: 'Several' };
    const since = '2026-12-24T11:00:00.000Z';
    const two = ledger(
      [{ message: 'make it smaller\n\nand use the green colour of the old page please', by: SEVERAL }],
      [],
      ['and use the green colour of the old page please', 'make it smaller'],
    );
    expect((await two.writtenSince('f1', since)).map(each => each.text)).toEqual([
      'make it smaller\n\nand use the green colour of the old page please',
    ]);
    expect((await two.all('f1'))[0]?.message).toBe(
      'make it smaller\n\nand use the green colour of the old page please',
    );
    // an old "just do it" of his, a ferret's "just do it, no plan" beside a press: nothing of his
    const old = ledger(
      [{ message: 'just do it, no plan\n\nThe owner answered ^A5 (Night): done', by: SEVERAL }],
      [],
      ['just do it'],
    );
    expect(await old.writtenSince('f1', since)).toEqual([]);
    expect((await old.all('f1'))[0]?.byOwner).toBe(false);
    // a ferret's line beside a press is no writing of his: none of his words stand in the joined row
    expect(await old.wroteSince('f1', since)).toBe(false);
    expect(await two.wroteSince('f1', since)).toBe(true);
    // an old "ok" is no part of "look at the book"
    const book = ledger([{ message: 'look at the book', by: SEVERAL }], [], ['ok']);
    expect(await book.writtenSince('f1', since)).toEqual([]);
    expect((await book.all('f1'))[0]?.byOwner).toBe(false);
  });

  test('a message that is no reply is his, whole, as before', async () => {
    const plain = 'Always use metric. Also hide this card when it is done.';
    expect(await ledger([{ message: plain }]).ownerOn('f1', task())).toEqual([plain]);
  });
});
