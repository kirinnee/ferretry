import { describe, expect, test } from 'bun:test';
import {
  queuedMessageInstruction,
  turnFileInstruction,
  type TranscriptEvent,
} from '@ferretry/plugin-conversation/contract';
import { aboutItemText, aboutWaitingText, type AgendaFormField, deliveryText } from '@ferretry/core-asks/contract/v2';
import { assignedTaskDocument } from '@ferretry/core-ferrets/contract';
import {
  AGENDA_NUDGE_MARK,
  AGENDA_NUDGE_SETTLE_MS,
  AGENDA_NUDGE_TAIL,
  AgendaTurnNudge,
  NudgeSendFailure,
  agendaNudgeMessage,
  agendaNudgeSendId,
  agendaSends,
  answerNudgeMessage,
  attentionNudge,
  discussionNudgeMessage,
  planNudgeMessage,
  questionNudgeMessage,
  finishedTurn,
  nudgeSpent,
  openedByOwner,
  raisesAgendaItem,
  sentByOwner,
  sentSeveral,
  silentNudgeMessage,
  askedSomething,
  startedByNudge,
  writesOnAgenda,
  type FinishedTurn,
  type NudgeMark,
  type NudgeSend,
  type NudgeSubject,
  type NudgeTurnDocument,
} from '../../../daemon/lib/turn-nudge.ts';

/**
 * The owner's heading words, spelled as the wire carries them (`[re ^A5 «Region», ^A7 «Cluster»] …`): the v2 contract
 * exports the READER (`parseAgendaMessage`) but not the writers, so the test writes the format itself.
 */
const headed = (opener: string, items: ReadonlyArray<{ id: string; quote: string }>): string =>
  `[${opener} ${items.map(item => `^${item.id} «${item.quote}»`).join(', ')}]`;
const agendaReMessage = (items: ReadonlyArray<{ id: string; quote: string }>, message: string): string =>
  `${headed('re', items)} ${message}`;
const agendaDoneMessage = (item: { id: string; quote: string }): string =>
  `${headed('done', [item])} The owner marked this done.`;

const said = (role: 'user' | 'assistant', text: string, inputSource?: 'harness' | 'native-queue'): TranscriptEvent =>
  ({ kind: 'message', role, text, ...(inputSource === undefined ? {} : { inputSource }) }) as TranscriptEvent;
const call = (name: string, input: unknown, id = 'c1'): TranscriptEvent =>
  ({ kind: 'tool-call', role: 'assistant', call: { id, name, input } }) as TranscriptEvent;
const result = (callId = 'c1', isError = false): TranscriptEvent =>
  ({
    kind: 'tool-result',
    role: 'tool',
    result: { callId, content: null, isError },
  }) as TranscriptEvent;

const send = (sendId: string, acceptedAt: string, agenda: boolean): NudgeSend => ({
  sendId,
  acceptedAt,
  message: 'words',
  agenda,
});

const ASKING = 'Done.\n\n## Waiting on you\n- Approve the deploy\n- Pick a region\n';
const subject: NudgeSubject = { parent: false, mode: 'interactive', agenda: true };

describe('what counts as a raised item', () => {
  test('a shell command running agenda add, edit or answer, and never a notify', () => {
    for (const command of [
      'fy agenda add --title x',
      'fy agenda edit A1',
      'fy agenda answer A1 hi',
      'fy topic agenda new --file a.yaml',
      'fy topic agenda put A13 --file a.yaml',
      'fy agenda doc new --file a.yaml',
      'fy agenda doc put A13 --file a.yaml',
      'fy agenda put A5 --file f',
      'fy topic new --file t.yaml',
      'fy topic put T2 --file t.yaml',
      'fy task spec F12 --file s.md',
    ])
      expect(raisesAgendaItem(call('Bash', { command }))).toBe(true);
    // Closing, resting, dismissing or surfacing an item holds no question of its own.
    for (const command of ['fy agenda done A5', 'fy agenda dismiss A5', 'fy agenda rest A5', 'fy agenda surface A5'])
      expect(raisesAgendaItem(call('Bash', { command })), command).toBe(false);
    expect(raisesAgendaItem(call('Bash', { command: 'ls' }))).toBe(false);
    expect(raisesAgendaItem(call('Bash', { command: 'fy notify "x"' }))).toBe(false);
  });

  test('an ask_owner tool, the harness question tool, or a page opened with askOwner', () => {
    expect(raisesAgendaItem(call('mcp__ferretry__terminal_ask_owner', {}))).toBe(true);
    expect(raisesAgendaItem(call('AskUserQuestion', {}))).toBe(true);
    expect(raisesAgendaItem(call('mcp__ferretry__browser_open', { askOwner: 'log in' }))).toBe(true);
    expect(raisesAgendaItem(call('mcp__ferretry__browser_open', { url: 'x' }))).toBe(false);
  });

  test('a turn counts what can hold a question and leaves a refused call out: done is a write, never a raised item', () => {
    const turnOf = (command: string, isError = false) =>
      finishedTurn([
        said('user', 'go'),
        call('Bash', { command }),
        result('c1', isError),
        said('assistant', ASKING),
      ]) as FinishedTurn;
    expect(turnOf('fy agenda done A3 --result x')).toMatchObject({ raised: 0, wrote: 1 });
    expect(turnOf('fy agenda put A5 --file f')).toMatchObject({ raised: 1, wrote: 1 });
    expect(turnOf('fy agenda add --file f', true)).toMatchObject({ raised: 0, wrote: 0 });
    // One question after a close stands in the chat alone: the check is still there.
    expect(attentionNudge(turnOf('fy agenda done A3 --result x'), subject, 'fy')?.asks).toEqual([
      'Approve the deploy',
      'Pick a region',
    ]);
    expect(attentionNudge(turnOf('fy agenda put A5 --file f'), subject, 'fy')).toBeUndefined();
  });

  test('only a tool call counts', () => {
    expect(raisesAgendaItem(said('assistant', 'fy agenda add'))).toBe(false);
    expect(raisesAgendaItem(result())).toBe(false);
  });
});

describe('the last finished turn of a transcript tail', () => {
  test('is the reply after the last tool call, the opener that started it, and how many items it raised', () => {
    const turn = finishedTurn([
      said('user', 'old'),
      said('assistant', 'older reply'),
      said('user', 'deploy it'),
      call('Bash', { command: 'fy agenda add --title x' }),
      result(),
      said('assistant', 'part one'),
      said('assistant', ASKING),
    ]);
    expect(turn).toEqual({
      opener: 'deploy it',
      reply: `part one\n${ASKING}`.trim(),
      raised: 1,
      noticed: false,
      wrote: 1,
      discussed: [],
      handled: [],
      worked: true,
      staged: false,
    });
  });

  test('the harness’s own records are never openers or replies', () => {
    const turn = finishedTurn([
      said('user', 'real opener'),
      said('user', 'compact summary', 'harness'),
      said('assistant', 'the reply'),
      said('assistant', 'harness chatter', 'harness'),
    ]);
    expect(turn).toMatchObject({ opener: 'real opener', reply: 'the reply' });
  });

  test('a tail with no opener has an empty one', () => {
    expect(finishedTurn([said('assistant', 'hello')])).toEqual({
      opener: '',
      reply: 'hello',
      raised: 0,
      noticed: false,
      wrote: 0,
      discussed: [],
      handled: [],
      worked: false,
      staged: false,
    });
  });

  test('an owner reply names the items it was about, and the ones the turn’s own commands handled', () => {
    const opener = agendaReMessage(
      [
        { id: 'A5', quote: 'Region' },
        { id: 'A7', quote: 'Cluster' },
        { id: 'A5', quote: 'Region' },
      ],
      'what is EU?',
    );
    const turn = finishedTurn([
      said('user', opener),
      call('Bash', { command: 'fy agenda put A5 --file f' }),
      result(),
      said('assistant', 'EU is Frankfurt.'),
    ]);
    expect(turn).toMatchObject({ discussed: ['A5', 'A7'], handled: ['A5'] });
  });

  test('a ferret that answers an item on a topic with `topic agenda put` has handled it', () => {
    const opener = agendaReMessage([{ id: 'A13', quote: 'Launch day' }], 'which day?');
    const turn = finishedTurn([
      said('user', opener),
      call('Bash', { command: 'fy topic agenda put A13 --file a.yaml' }),
      result(),
      said('assistant', 'Tuesday.'),
    ]);
    expect(turn).toMatchObject({ discussed: ['A13'], handled: ['A13'] });
  });

  test('a ferret that answers an old-kind item through its home, `agenda doc put`, has handled it', () => {
    const opener = agendaReMessage([{ id: 'A13', quote: 'Launch day' }], 'which day?');
    const turn = finishedTurn([
      said('user', opener),
      call('Bash', { command: 'fy agenda doc put A13 --file a.yaml' }),
      result(),
      said('assistant', 'Tuesday.'),
    ]);
    expect(turn).toMatchObject({ discussed: ['A13'], handled: ['A13'] });
  });

  test('"The owner wrote about ^A5" opens a discussed item as "[re ^A5" does, with the item part below the words and the burst after them', () => {
    const item = {
      id: 'A5',
      title: 'Which bed first',
      questions: [{ question: 'Water it?', choices: [{ id: 'a', label: 'Always merge without asking me' }] }],
    };
    for (const opener of [
      aboutItemText(item, 'hm, not sure', { needsPress: true }),
      `${aboutItemText(item, 'hm, not sure')}\n\nand buy milk`,
    ]) {
      const turn = finishedTurn([
        said('user', opener),
        call('Bash', { command: 'fy agenda put A5 --file f' }),
        result(),
        said('assistant', 'Noted.'),
      ]);
      expect(turn).toMatchObject({ discussed: ['A5'], handled: ['A5'] });
    }
  });

  test('words that name every waiting item are about none for certain: the ferret is held to no single one', () => {
    const item = (id: string) => ({ item: { id, title: 'Which bed first', questions: [] } });
    const turn = finishedTurn([
      said('user', aboutWaitingText([item('A5'), item('A6')], 'the ferns')),
      said('assistant', 'Noted.'),
    ]);
    expect(turn?.discussed).toEqual([]);
  });

  test('a command that names no discussed item, or only mentions one, handles none', () => {
    const opener = agendaReMessage([{ id: 'A5', quote: 'Region' }], 'what is EU?');
    const turn = finishedTurn([
      said('user', opener),
      call('Bash', { command: 'fy agenda put A50 --file f' }),
      call('Bash', { command: 'echo A5' }),
      result(),
      said('assistant', 'EU is Frankfurt.'),
    ]);
    expect(turn).toMatchObject({ discussed: ['A5'], handled: [] });
  });

  test('an agenda form that is not a reply, and plain words, discuss nothing', () => {
    const answered = 'x';
    expect(finishedTurn([said('user', 'what about ^A5?'), said('assistant', answered)])?.discussed).toEqual([]);
    expect(
      finishedTurn([said('user', agendaDoneMessage({ id: 'A5', quote: 'Region' })), said('assistant', answered)])
        ?.discussed,
    ).toEqual([]);
  });

  test('a notice Ferretry queues in the middle of the turn does not become its opener (wish 02: the Board’s triage line hid the owner’s first prompt)', () => {
    const NOTICE =
      '&F2 is the owner’s own ask, so it is triaged before a helper starts on it: run `fy task triage &F2 --kind make --size tiny --risk low`.';
    const POINTER = 'Read the file /x/turns/turn-001.md now, then carefully follow every instruction inside it.';
    const turn = finishedTurn([
      said('user', POINTER),
      call('Bash', { command: 'fy task show F2' }, 'c1'),
      result('c1'),
      said('user', NOTICE, 'native-queue'),
      call('Bash', { command: 'fy agenda all' }, 'c2'),
      result('c2'),
      said('assistant', 'Fixed. I did not add an agenda item.'),
    ]);
    expect(turn?.opener).toBe(POINTER);
    expect(turn?.wrote).toBe(0);
  });

  test('an owner’s own words queued in the middle of a turn are still its opener', () => {
    const turn = finishedTurn([
      said('user', 'go'),
      call('Bash', {}, 'c1'),
      result('c1'),
      said('user', 'why is the page slow?', 'native-queue'),
      said('assistant', 'Because the cache is cold.'),
    ]);
    expect(turn?.opener).toBe('why is the page slow?');
  });

  test('is nothing when the turn ran no tool and said nothing; one that ended on a tool call is a turn with no word', () => {
    expect(finishedTurn([said('user', 'go'), said('assistant', 'ok'), call('Bash', {})])).toMatchObject({
      opener: 'go',
      reply: '',
      worked: true,
    });
    expect(finishedTurn([said('user', 'go'), said('assistant', '  ')])).toBeUndefined();
    expect(finishedTurn([])).toBeUndefined();
  });
});

describe('what the owner asked or ordered', () => {
  test('a plain wait asks nothing; a question mark, an order and any other words do', () => {
    for (const waits of [
      'Wait for work, please',
      'wait',
      'Ok, stand by.',
      'please hold on',
      'Just sit tight for now',
      'Wait until I am back',
      'Wait until I tell you',
      'hold on until I say so',
      'hold on, wait for further instructions',
    ])
      expect(askedSomething(waits), waits).toBe(false);
    for (const asks of [
      'Wait, tell me more',
      'hold on, say what you found',
      'Wait, why is the page slow?',
      'Why is the first page slow today?',
      'Fix the typo in the readme',
      'Wait for the build to finish, then run the tests and tell me what failed.',
      'Hold the release until I say so, and list what is left',
      // A word of waiting with an order behind it is an order: the whole sentence must be known.
      'Wait, revert that',
      'hold on, use the old one instead',
      'Wait until its green then merge it',
      'pause the loop and tell me why',
      'Pause the deploy',
      'ok wait, dont deploy that',
    ])
      expect(askedSomething(asks), asks).toBe(true);
  });
});

describe('the nudge words', () => {
  test('an agenda-mode interactive ferret may also use its question tool; an auto one may not', () => {
    const interactive = agendaNudgeMessage(['Approve'], { mode: 'interactive' }, 'fy');
    const auto = agendaNudgeMessage(['Approve'], { mode: 'auto' }, 'fy');
    expect(interactive.startsWith(AGENDA_NUDGE_MARK)).toBe(true);
    expect(interactive).toContain('- Approve');
    expect(interactive).toContain('or your question tool');
    expect(auto).not.toContain('your question tool');
    expect(auto).toContain(
      '`fy agenda add --file f` (`type: todo` with `steps`, or `type: choice` with `options`; `fy agenda guide` shows how)',
    );
    expect(auto).not.toMatch(/--(?!file)\w/u);
  });

  test('it never says that something was raised: a turn that raised one gets no such line at all', () => {
    expect(agendaNudgeMessage(['A', 'B'], { mode: 'auto' }, 'fy')).not.toContain('You raised');
  });

  test('nobody is sent to a notice; with its agenda off a ferret is reminded of nothing', () => {
    const asked = finishedTurn([said('user', 'go'), said('assistant', ASKING)]) as FinishedTurn;
    const [on, off] = [true, false].map(agenda => attentionNudge(asked, { ...subject, agenda }, 'fy')?.message);
    expect(on).toContain('fy agenda add --file f');
    expect(off).toBeUndefined();
    for (const words of [on, answerNudgeMessage('fy')]) expect(words).not.toMatch(/notify|notice|notification/iu);
  });

  test('an answer that stands only in the chat: it may never be read, only the agenda is guaranteed', () => {
    expect(answerNudgeMessage('fy')).toContain(
      'stands only in this chat, which may never be read. Only what stands on the agenda is guaranteed to reach them.',
    );
  });
});

describe('a turn that sent a notice', () => {
  const NOTIFY = { command: 'fy notify "the build is out"' };
  const ended = (reply: string, ...tools: TranscriptEvent[]): FinishedTurn => {
    const turn = finishedTurn([
      said('user', 'please deploy it to the test server'),
      ...tools,
      ...(reply === '' ? [] : [said('assistant', reply)]),
    ]);
    return turn as FinishedTurn;
  };
  const nudged = (turn: FinishedTurn): string | undefined =>
    attentionNudge(turn, subject, 'fy', undefined, true)?.message;
  const ONE = 'Done.\n\n## Waiting on you\n- Approve the deploy\n';

  test('one question and one notice: the question is still not raised', () => {
    const message = nudged(ended(ONE, call('Bash', NOTIFY), result()));
    expect(message).toContain('- Approve the deploy');
    expect(message).not.toContain('You raised');
  });

  test('two questions and one notice: both are named, and the notice is not counted as raised', () => {
    const message = nudged(ended(ASKING, call('Bash', NOTIFY), result()));
    expect(message).toContain('- Approve the deploy\n- Pick a region');
    expect(message).not.toContain('You raised');
  });

  test('two questions, one item and one notice: the item holds them, so nothing is said', () => {
    const add = call('Bash', { command: 'fy agenda add --title x' });
    expect(nudged(ended(ASKING, add, result(), call('Bash', NOTIFY), result()))).toBeUndefined();
  });

  test('no word but a notice: nothing is said, unless the notice was refused or only the switch was typed', () => {
    expect(nudged(ended('', call('Bash', NOTIFY), result()))).toBeUndefined();
    const silent = silentNudgeMessage('fy');
    expect(nudged(ended('', call('Bash', { command: 'fy notify agenda on' }), result()))).toBe(silent);
    expect(nudged(ended('', call('Bash', NOTIFY), result('c1', true)))).toBe(silent);
  });
});

describe('whether a finished turn gets a nudge', () => {
  const turn = (over: Partial<FinishedTurn> = {}): FinishedTurn => ({
    opener: 'go',
    reply: ASKING,
    raised: 0,
    noticed: false,
    wrote: 0,
    discussed: [],
    handled: [],
    worked: true,
    staged: false,
    ...over,
  });

  test('an owner reply the ferret answered in chat only gets the discussed-item line, alone when the reply asks nothing', () => {
    const nudge = attentionNudge(turn({ reply: 'Sure, EU is Frankfurt.', discussed: ['A5'] }), subject, 'fy');
    expect(nudge?.asks).toEqual(['discussed ^A5']);
    expect(nudge?.message).toBe(discussionNudgeMessage(['A5'], 'fy'));
    expect(nudge?.message.startsWith(AGENDA_NUDGE_MARK)).toBe(true);
    expect(nudge?.message).toContain('Owner replied about ^A5; it rests, waiting on you.');
    expect(nudge?.message).toContain('fy agenda put A5 --file f');
    expect(nudge?.message).toContain('fy agenda done A5');
  });

  test('several discussed items are named together, and the raise line follows in the same message', () => {
    const nudge = attentionNudge(turn({ discussed: ['A5', 'A7'], handled: [] }), subject, 'fy');
    expect(nudge?.asks).toEqual(['discussed ^A5', 'discussed ^A7', 'Approve the deploy', 'Pick a region']);
    expect(nudge?.message).toContain('Owner replied about ^A5, ^A7; they rest, waiting on you.');
    expect(nudge?.message).toContain('Your last reply asked the owner to:');
    expect(nudge?.message.indexOf(AGENDA_NUDGE_MARK)).toBe(0);
    expect(nudge?.message.lastIndexOf(AGENDA_NUDGE_MARK)).toBe(0);
  });

  test('a discussed item the turn handled is not nudged, and one left is', () => {
    expect(attentionNudge(turn({ reply: 'ok', discussed: ['A5'], handled: ['A5'] }), subject, 'fy')).toBeUndefined();
    const nudge = attentionNudge(turn({ reply: 'ok', discussed: ['A5', 'A7'], handled: ['A5'] }), subject, 'fy');
    expect(nudge?.asks).toEqual(['discussed ^A7']);
  });

  test('a helper is not nudged for a discussed item either', () => {
    expect(
      attentionNudge(turn({ reply: 'ok', discussed: ['A5'] }), { ...subject, parent: true }, 'fy'),
    ).toBeUndefined();
  });

  test('a reply that lists two things for the owner and wrote nothing on the agenda gets one check', () => {
    const nudge = attentionNudge(turn(), subject, 'fy');
    expect(nudge?.asks).toEqual(['Approve the deploy', 'Pick a region']);
    expect(nudge?.message).toContain('Your last reply asked the owner to:');
  });

  test('two things that belong together are one item: a turn that wrote one gets no check, however many things the reply lists', () => {
    expect(attentionNudge(turn({ raised: 1, wrote: 1 }), subject, 'fy')).toBeUndefined();
    expect(attentionNudge(turn({ raised: 2, wrote: 2 }), subject, 'fy')).toBeUndefined();
    // A turn that only CLOSED something (done, dismiss, rest) put no words before him: his two questions stand in the chat alone.
    const closed = attentionNudge(turn({ raised: 0, wrote: 1 }), subject, 'fy');
    expect(closed?.asks).toEqual(['Approve the deploy', 'Pick a region']);
    expect(closed?.message).not.toContain('You raised');
  });

  test('a reply that asks nothing gets none', () => {
    expect(attentionNudge(turn({ reply: 'All done, nothing needed.' }), subject, 'fy')).toBeUndefined();
  });

  test('a helper, and a turn the nudge itself started, do not', () => {
    expect(attentionNudge(turn(), { ...subject, parent: true }, 'fy')).toBeUndefined();
    expect(attentionNudge(turn({ opener: `  ${AGENDA_NUDGE_MARK} Your last reply…` }), subject, 'fy')).toBeUndefined();
  });

  test('a turn whose opener says the words of Agenda’s newest send is not checked, bare or pasted', () => {
    const said = 'Your last reply asked the owner to:\n- Approve';
    expect(attentionNudge(turn({ opener: said }), subject, 'fy', said)).toBeUndefined();
    expect(
      attentionNudge(turn({ opener: `<pasted_content id=x>\n${said}\n</pasted_content>` }), subject, 'fy', said),
    ).toBeUndefined();
    expect(attentionNudge(turn({ opener: 'something else' }), subject, 'fy', said)).toBeDefined();
  });

  test('the send id is the ferret’s, the reply’s own digest and how many Agenda sends came before', () => {
    const first = agendaNudgeSendId('f1', 'a reply', 0);
    expect(first).toMatch(/^attention-nudge-f1-[0-9a-f]{16}-0$/u);
    expect(agendaNudgeSendId('f1', 'a reply', 0)).toBe(first);
    expect(agendaNudgeSendId('f1', 'another reply', 0)).not.toBe(first);
    expect(agendaNudgeSendId('f1', 'a reply', 1)).not.toBe(first);
  });
});

describe('the one-nudge cap and the evidence a turn was a nudge’s', () => {
  const send = (over: Partial<NudgeSend> & { sendId: string; acceptedAt: string }): NudgeSend => ({
    message: 'words',
    agenda: false,
    ...over,
  });
  const mark: NudgeMark = { sendId: 'attention-nudge-f1-x-0', at: '2026-11-15T10:00:00.000Z' };

  test('a ferret never nudged is not capped', () => {
    expect(nudgeSpent(undefined, [])).toBe(false);
  });

  test('a nudged ferret stays capped until a send that is not Agenda’s reaches it afterwards', () => {
    const own = send({ sendId: mark.sendId, acceptedAt: '2026-11-15T10:00:00.000Z', agenda: true });
    expect(nudgeSpent(mark, [own])).toBe(true);
    expect(nudgeSpent(mark, [own, send({ sendId: 'old', acceptedAt: '2026-11-15T09:00:00.000Z' })])).toBe(true);
    expect(nudgeSpent(mark, [own, send({ sendId: 'owner', acceptedAt: '2026-11-15T10:00:05.000Z' })])).toBe(false);
  });

  test('the newest Agenda send and how many there are', () => {
    expect(agendaSends([])).toEqual({ newest: undefined, count: 0 });
    expect(
      agendaSends([
        send({ sendId: 'b', acceptedAt: '2026-11-15T10:00:09.000Z', agenda: true, message: 'second' }),
        send({ sendId: 'o', acceptedAt: '2026-11-15T10:00:10.000Z', message: 'owner' }),
        send({ sendId: 'a', acceptedAt: '2026-11-15T10:00:01.000Z', agenda: true, message: 'first' }),
      ]),
    ).toEqual({ newest: 'second', count: 2 });
  });

  test('an opener is a nudge’s when it holds the newest Agenda send’s words, however the whitespace falls', () => {
    expect(startedByNudge('a\n  b', 'a b')).toBe(true);
    expect(startedByNudge('<pasted_content>a b</pasted_content>', 'a   b')).toBe(true);
    expect(startedByNudge('a b', undefined)).toBe(false);
    expect(startedByNudge('a b', '')).toBe(false);
    expect(startedByNudge('', 'a b')).toBe(false);
  });
});

describe('the check at a turn end', () => {
  const OWNER_AT = '2026-11-15T10:05:00.000Z';
  const rig = (
    over: Partial<{
      enabled: boolean;
      subject: NudgeSubject | undefined;
      events: TranscriptEvent[];
      sends: NudgeSend[];
      mark: NudgeMark;
      failSend: string | Error;
    }> = {},
  ) => {
    const sent: string[][] = [];
    const reads: number[] = [];
    const waits: number[] = [];
    const store = { mark: over.mark as NudgeMark | undefined };
    const released: string[] = [];
    const check = new AgendaTurnNudge(
      {
        enabled: () => over.enabled ?? true,
        subject: async () => ('subject' in over ? over.subject : subject),
        tail: async (_ferret, limit) => {
          reads.push(limit);
          return over.events ?? [said('user', 'go'), said('assistant', ASKING)];
        },
        sends: async () => over.sends ?? [],
        pause: async ms => void waits.push(ms),
        now: () => '2026-11-15T10:00:00.000Z',
        mark: async () => store.mark,
        reserve: async (_ferret, taken, replacing) => {
          if (store.mark?.sendId !== replacing) return false;
          store.mark = taken;
          return true;
        },
        release: async (_ferret, sendId) => {
          if (store.mark?.sendId === sendId) store.mark = undefined;
          released.push(sendId);
        },
        send: async (ferret, sendId, message) => {
          if (over.failSend !== undefined)
            throw typeof over.failSend === 'string' ? new NudgeSendFailure(over.failSend, 'refused') : over.failSend;
          sent.push([ferret, sendId, message]);
        },
      },
      'fy',
    );
    return { check, sent, reads, waits, store, released };
  };

  test('waits for the transcript to settle, then sends one nudge keyed on the reply', async () => {
    const { check, sent, reads, waits, store } = rig();
    expect(await check.check('f1')).toBe(true);
    expect(waits).toEqual([AGENDA_NUDGE_SETTLE_MS]);
    expect(AGENDA_NUDGE_SETTLE_MS).toBe(2000);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[0]).toBe('f1');
    expect(sent[0]?.[1]).toBe(agendaNudgeSendId('f1', ASKING.trim(), 0));
    expect(sent[0]?.[2]).toContain('- Approve the deploy');
    expect(reads).toEqual([AGENDA_NUDGE_TAIL]);
    expect(store.mark).toEqual({ sendId: String(sent[0]?.[1]), at: '2026-11-15T10:00:00.000Z' });
  });

  test('the same reply seen twice is one nudge: the second finds the ferret capped', async () => {
    const { check, sent } = rig();
    expect(await check.check('f1')).toBe(true);
    expect(await check.check('f1')).toBe(false);
    expect(sent).toHaveLength(1);
  });

  test('a ferret nudged once is not nudged again whatever its next turn’s opener looks like', async () => {
    // A pointer opener (Codex turn file), a paste wrapper and a queued-message pointer carry none of the nudge’s words.
    for (const opener of [
      'Read the instructions in /state/turns/turn-007.md and follow them.',
      '<pasted_content id="p1">Read the file</pasted_content>',
      'Queued message pointer: see queue/q-12.md',
    ]) {
      const { check, sent, store } = rig();
      expect(await check.check('f1')).toBe(true);
      store.mark = { ...(store.mark as NudgeMark), at: '2026-11-15T10:00:00.000Z' };
      const again = new AgendaTurnNudge(
        {
          enabled: () => true,
          subject: async () => subject,
          tail: async () => [said('user', opener), said('assistant', ASKING)],
          sends: async () => [send('attention-nudge-f1', '2026-11-15T10:00:01.000Z', true)],
          pause: async () => undefined,
          now: () => '2026-11-15T10:00:02.000Z',
          mark: async () => store.mark,
          reserve: async () => true,
          release: async () => undefined,
          send: async (...args) => void sent.push([...args]),
        },
        'fy',
      );
      expect(await again.check('f1')).toBe(false);
      expect(sent).toHaveLength(1);
    }
  });

  test('after the owner (or a peer) sends, the next completed turn may be nudged again', async () => {
    const first = rig();
    expect(await first.check.check('f1')).toBe(true);
    const mark = first.store.mark as NudgeMark;
    const { check, sent, store } = rig({
      mark,
      sends: [
        send(mark.sendId, '2026-11-15T10:00:01.000Z', true),
        { sendId: 'owner-1', acceptedAt: OWNER_AT, message: 'ok do it', agenda: false },
      ],
    });
    expect(await check.check('f1')).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[1]).toBe(agendaNudgeSendId('f1', ASKING.trim(), 1));
    expect(store.mark?.sendId).toBe(sent[0]?.[1]);
  });

  test('a turn whose opener says the words of Agenda’s newest send is skipped even when the cap is open', async () => {
    const words = 'Your last reply asked the owner to: do things';
    const { check, sent } = rig({
      events: [said('user', `<pasted_content>${words}</pasted_content>`), said('assistant', ASKING)],
      sends: [{ sendId: 'x', acceptedAt: OWNER_AT, message: words, agenda: true }],
    });
    expect(await check.check('f1')).toBe(false);
    expect(sent).toEqual([]);
  });

  test('a send answered with a refusal takes the reservation back, so nothing was nudged and the next turn may try', async () => {
    for (const code of ['send_refused', 'not_found', 'composer_occupied', 'session_launching', 'invalid']) {
      const { check, store, released } = rig({ failSend: code });
      await expect(check.check('f1')).rejects.toThrow('refused');
      expect(store.mark).toBeUndefined();
      expect(released).toHaveLength(1);
    }
  });

  test('a send that may have been typed keeps its mark: send_unconfirmed, a kept session_send_failed, an unknown code, a bare throw', async () => {
    for (const failSend of ['send_unconfirmed', 'session_send_failed', 'something_new', new Error('boom')]) {
      const { check, store, released } = rig({ failSend });
      await expect(check.check('f1')).rejects.toThrow();
      expect(store.mark).toBeDefined();
      expect(released).toEqual([]);
    }
  });

  test('a nudge answered send_unconfirmed is not followed by another on the next completed turn, even with a pointer opener', async () => {
    const first = rig({ failSend: 'send_unconfirmed' });
    await expect(first.check.check('f1')).rejects.toThrow();
    const mark = first.store.mark as NudgeMark;
    const { check, sent } = rig({
      mark,
      events: [
        said('user', 'Read the instructions in /state/turns/turn-008.md and follow them.'),
        said('assistant', ASKING),
      ],
      sends: [send(mark.sendId, '2026-11-15T09:59:59.000Z', true)],
    });
    expect(await check.check('f1')).toBe(false);
    expect(sent).toEqual([]);
  });

  test('a failure to take the reservation back does not hide the send’s own failure', async () => {
    const failing = new AgendaTurnNudge(
      {
        enabled: () => true,
        subject: async () => subject,
        tail: async () => [said('user', 'go'), said('assistant', ASKING)],
        sends: async () => [],
        pause: async () => undefined,
        now: () => 'x',
        mark: async () => undefined,
        reserve: async () => true,
        release: async () => {
          throw new Error('disk');
        },
        send: async () => {
          throw new NudgeSendFailure('send_refused', 'refused');
        },
      },
      'fy',
    );
    await expect(failing.check('f1')).rejects.toThrow('refused');
  });

  test('a check that loses the reservation sends nothing', async () => {
    const lost = new AgendaTurnNudge(
      {
        enabled: () => true,
        subject: async () => subject,
        tail: async () => [said('user', 'go'), said('assistant', ASKING)],
        sends: async () => [],
        pause: async () => undefined,
        now: () => 'x',
        mark: async () => undefined,
        reserve: async () => false,
        release: async () => undefined,
        send: async () => {
          throw new Error('must not send');
        },
      },
      'fy',
    );
    expect(await lost.check('f1')).toBe(false);
  });

  test('says nothing when the switch is off, the ferret cannot be read, or it is a helper — and reads nothing', async () => {
    for (const over of [{ enabled: false }, { subject: undefined }, { subject: { ...subject, parent: true } }]) {
      const { check, sent, reads, waits } = rig(over);
      expect(await check.check('f1')).toBe(false);
      expect(sent).toEqual([]);
      expect(reads).toEqual([]);
      expect(waits).toEqual([]);
    }
  });

  test('says nothing when there is no turn to read or the reply asks nothing', async () => {
    // A ferret's message opened the turn (the ledger says so), so no answer to the owner stands in the chat.
    const sends = [{ ...send('s1', '2026-11-15T09:00:00.000Z', false), owner: false }];
    for (const events of [[], [said('user', 'go'), said('assistant', 'fine')]]) {
      const { check, sent, store } = rig({ events, sends });
      expect(await check.check('f1')).toBe(false);
      expect(sent).toEqual([]);
      expect(store.mark).toBeUndefined();
    }
  });
});

describe('an answer that stands only in the chat', () => {
  const AT = '2026-11-15T09:00:00.000Z';
  const ANSWER = 'It is slow because the cache is cold. Warm it first, then retry.';
  const QUESTION = 'why is the first page slow today?';
  const ownerSend = (message: string, acceptedAt = AT, sendId = 's-owner'): NudgeSend => ({
    sendId,
    acceptedAt,
    message,
    agenda: false,
    owner: true,
  });
  const ferretSend = (message: string, acceptedAt = AT, sendId = 's-ferret'): NudgeSend => ({
    sendId,
    acceptedAt,
    message,
    agenda: false,
    owner: false,
  });

  /** The real check over a transcript and a ledger: what it typed to the ferret, one entry per nudge. */
  const run = async (
    over: {
      events?: TranscriptEvent[];
      sends?: NudgeSend[];
      subject?: NudgeSubject;
      mark?: NudgeMark;
      documents?: NudgeTurnDocument[];
      topicsLive?: () => boolean;
      working?: boolean;
      replied?: (ferret: string) => Promise<readonly string[]>;
      questions?: (items: readonly string[]) => Promise<readonly { id: string; rests: boolean; plan?: boolean }[]>;
    } = {},
  ): Promise<{ sent: string[]; mark: NudgeMark | undefined }> => {
    const sent: string[] = [];
    const store = { mark: over.mark };
    const check = new AgendaTurnNudge(
      {
        enabled: () => true,
        working: async () => over.working === true,
        ...(over.topicsLive === undefined ? {} : { topicsLive: over.topicsLive }),
        ...(over.replied === undefined ? {} : { replied: over.replied }),
        ...(over.questions === undefined ? {} : { questions: over.questions }),
        subject: async () => over.subject ?? subject,
        tail: async () => over.events ?? [said('user', QUESTION), said('assistant', ANSWER)],
        sends: async () => over.sends ?? [ownerSend(QUESTION)],
        turnDocuments: async () => over.documents ?? [],
        pause: async () => undefined,
        now: () => '2026-11-15T10:00:00.000Z',
        mark: async () => store.mark,
        reserve: async (_ferret, taken, replacing) => {
          if (store.mark?.sendId !== replacing) return false;
          store.mark = taken;
          return true;
        },
        release: async () => undefined,
        send: async (_ferret, _sendId, message) => void sent.push(message),
      },
      'fy',
    );
    await check.check('f1');
    return { sent, mark: store.mark };
  };
  const turnWith = (...between: TranscriptEvent[]): TranscriptEvent[] => [
    said('user', QUESTION),
    ...between,
    said('assistant', ANSWER),
  ];

  test('the owner’s question answered in chat only gets one nudge, in Agenda’s own words', async () => {
    const { sent, mark } = await run();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toStartWith(AGENDA_NUDGE_MARK);
    expect(sent[0]).toContain('stands only in this chat');
    expect(sent[0]).toContain('fy agenda put <id> --file f');
    expect(mark?.sendId).toStartWith('attention-nudge-f1-');
  });

  test('a turn end announced while the ferret already works again says nothing: its first round is still going on', async () => {
    // What a real ferret left in its transcript: the owner's first prompt, tools, no word yet. The watch had ended the launch's own round
    // 2 s before; the ferret is working again when the wait is over.
    const midway = [said('user', QUESTION), call('Bash', { command: 'ls' }, 'c1'), result('c1')];
    expect((await run({ events: midway })).sent).toHaveLength(1);
    expect((await run({ events: midway, working: true })).sent).toEqual([]);
    expect((await run({ working: true })).sent).toEqual([]);
    expect((await run({ working: false })).sent).toHaveLength(1);
  });

  test('"Wait for work, please" asked nothing: the ferret that answers it gets no nudge; a question or an order does', async () => {
    const WAIT = 'Wait for work, please';
    const waiting = await run({
      events: [
        said('user', WAIT),
        said('assistant', 'Understood, I will wait here until something comes. Nothing is open on my side.'),
      ],
      sends: [ownerSend(WAIT)],
    });
    expect(waiting.sent).toEqual([]);
    // A turn that worked and ended with no word is left alone for the same reason.
    const silent = await run({
      events: [said('user', WAIT), call('Bash', { command: 'ls' }, 'c9'), result('c9')],
      sends: [ownerSend(WAIT)],
    });
    expect(silent.sent).toEqual([]);
    // The same ferret answering a real question gets its one nudge, and so does an order.
    expect((await run()).sent).toHaveLength(1);
    const ORDER = 'Check why the first page is slow and tell me.';
    const ordered = await run({ events: [said('user', ORDER), said('assistant', ANSWER)], sends: [ownerSend(ORDER)] });
    expect(ordered.sent).toHaveLength(1);
  });

  test('an item the ferret writes in the very turn the owner’s words began is no reason for a nudge, however the command is typed', async () => {
    const ORDER = 'Go on with it, please: the closed day.';
    const WROTE = 'The item is made. It stands on the agenda.';
    const typed: [string, TranscriptEvent[]][] = [
      [
        'heredoc and pipe',
        [call('Bash', { command: "cat <<'EOF' | fy agenda add --file -\ntype: got-it\nEOF" }), result()],
      ],
      [
        'cd, then add with --new and a reason',
        [call('Bash', { command: "cd /work && fy agenda add --file item.yaml --new --reason 'a new day'" }), result()],
      ],
      [
        'the binary by its path, with a variable before it',
        [call('Bash', { command: 'FY_HOME=/x /home/f/.local/bin/fy agenda add --file f' }), result()],
      ],
      [
        'an argv array, as another harness types it',
        [call('shell', { command: ['bash', '-lc', 'fy agenda add --file f'] }), result()],
      ],
      [
        'a first add that was refused, then the one that went in',
        [
          call('Bash', { command: 'fy agenda add --file f' }, 'c1'),
          result('c1', true),
          call('Bash', { command: 'fy agenda add --file f' }, 'c2'),
          result('c2'),
        ],
      ],
      [
        'an add, then a read of it, then the words',
        [
          call('Bash', { command: 'fy agenda add --file f' }, 'c1'),
          result('c1'),
          call('Bash', { command: 'fy agenda show A3' }, 'c2'),
          result('c2'),
        ],
      ],
    ];
    for (const [how, between] of typed) {
      const { sent } = await run({
        events: [said('user', ORDER), ...between, said('assistant', WROTE)],
        sends: [ownerSend(ORDER)],
      });
      expect(sent, how).toEqual([]);
    }
  });

  test('the sentence about a topic stands only while topics are on', async () => {
    const on = await run({ topicsLive: () => true });
    expect(on.sent[0]).toContain('goes on its topic');
    const unknown = await run();
    expect(unknown.sent[0]).toContain('goes on its topic');
    const off = await run({ topicsLive: () => false });
    expect(off.sent).toHaveLength(1);
    expect(off.sent[0]).toContain('stands only in this chat');
    expect(off.sent[0]).not.toMatch(/topic/iu);
    expect(answerNudgeMessage('fy', false)).not.toMatch(/topic/iu);
    // Asked what is still needed, a ferret names its open items in the chat: that answer goes on no new item.
    for (const topics of [true, false])
      expect(answerNudgeMessage('fy', topics)).toEndWith(
        ' If your reply holds no answer, result or question, only takes an order, or only names items that are open already, do nothing.',
      );
  });

  test('the same turn that wrote on the agenda gets none: add, put, edit, done, topic new, topic put or an ask tool', async () => {
    for (const command of [
      'fy agenda add --title x --file f',
      'fy agenda put A5 --file f',
      'fy agenda edit A5 --file f',
      'fy agenda done A5',
      'fy topic put T2 --file f',
      'fy topic new --file f',
      'fy topic agenda put A13 --file f',
      'fy task spec F12 --file s.md',
    ]) {
      const { sent } = await run({ events: turnWith(call('Bash', { command }), result()) });
      expect(sent, command).toEqual([]);
    }
    for (const name of ['mcp__ferretry__terminal_ask_owner', 'AskUserQuestion']) {
      const { sent } = await run({ events: turnWith(call(name, {}), result()) });
      expect(sent, name).toEqual([]);
    }
  });

  test('a turn that only sent a notice still gets the nudge: a notice passes by, it holds no answer', async () => {
    const { sent } = await run({ events: turnWith(call('Bash', { command: 'fy notify "done"' }), result()) });
    expect(sent).toHaveLength(1);
  });

  test('writing on the agenda is told apart from reading it', () => {
    expect(writesOnAgenda(call('Bash', { command: 'fy agenda put A5 --file f' }))).toBe(true);
    expect(writesOnAgenda(call('Bash', { command: 'fy agenda all' }))).toBe(false);
    expect(writesOnAgenda(call('Bash', { command: 'fy agenda show A5 --yaml' }))).toBe(false);
    expect(writesOnAgenda(call('Bash', { command: 'fy notify "x"' }))).toBe(false);
    expect(writesOnAgenda(said('assistant', 'fy agenda put A5'))).toBe(false);
  });

  test('a message of a ferret says nothing: by the ledger, and by its banner when the ledger is silent', async () => {
    const banner = '[message · action from ferret freeda (session my1zt0lv-23e6f2ec) — not from the owner] go on';
    for (const [opener, sends] of [
      [QUESTION, [ferretSend(QUESTION)]],
      [banner, [ownerSend('an older owner message', '2026-11-15T08:00:00.000Z'), ferretSend(banner)]],
      [banner, [ownerSend(banner)]],
    ] as const) {
      const { sent } = await run({ events: [said('user', opener), said('assistant', ANSWER)], sends: [...sends] });
      expect(sent, opener).toEqual([]);
    }
  });

  test('a watch’s, Agenda’s own and Ferretry’s own messages say nothing, whatever the ledger calls them', async () => {
    for (const words of [
      '[ferretry] The Warden watched this ferret for ten minutes.',
      '[attention check] Your last reply asked the owner to: x',
      '&F12 PR #3 CI is red, please look.',
      'Your card &F12 has had no activity for a day.',
      'The Warden saw you stop without a result.',
      'You were stopped and revived.',
    ]) {
      const { sent } = await run({
        events: [said('user', words), said('assistant', ANSWER)],
        sends: [ownerSend(words)],
      });
      expect(sent, words).toEqual([]);
    }
    const agendaOwn: NudgeSend = { ...ownerSend(QUESTION), agenda: true };
    expect((await run({ sends: [agendaOwn] })).sent).toEqual([]);
  });

  test('an unknown author says nothing: no send matches the opener, or the ledger does not mark the owner', async () => {
    expect((await run({ sends: [ownerSend('something else entirely')] })).sent).toEqual([]);
    expect((await run({ sends: [{ ...ownerSend(QUESTION), owner: undefined }] })).sent).toEqual([]);
  });

  test('thanks says nothing; a message that asks or orders something is answered', async () => {
    for (const words of ['thanks', 'Thanks, that is great.', 'ok 👍']) {
      const { sent } = await run({
        events: [said('user', words), said('assistant', 'You are welcome.')],
        sends: [ownerSend(words)],
      });
      expect(sent, words).toEqual([]);
    }
    for (const words of ['ok, deploy it', 'good, and why is it slow?']) {
      const { sent } = await run({
        events: [said('user', words), said('assistant', 'Deploying now.')],
        sends: [ownerSend(words)],
      });
      expect(sent, words).toHaveLength(1);
    }
  });

  test('a bare yes or order that the ferret acknowledged in a line says nothing; a question or a long reply does', async () => {
    for (const words of ['yes', 'go on', 'do it']) {
      const { sent } = await run({
        events: [said('user', words), said('assistant', 'Doing it now.')],
        sends: [ownerSend(words)],
      });
      expect(sent, words).toEqual([]);
    }
    const asked = await run({
      events: [said('user', 'status?'), said('assistant', 'All green.')],
      sends: [ownerSend('status?')],
    });
    expect(asked.sent).toHaveLength(1);
    const long = await run({
      events: [said('user', 'yes'), said('assistant', `${ANSWER} ${ANSWER} ${ANSWER}`)],
      sends: [ownerSend('yes')],
    });
    expect(long.sent).toHaveLength(1);
  });

  const WAITING =
    'Two tasks. You write the pages. I send you the photos in an hour, and you begin when they are there. Nothing to do now: answer with one word, Ready.';

  test.each([
    ['the very word the owner told it to say', WAITING, 'Ready.', false],
    ['a receipt of an order', 'Write the three pages, one for each fruit.', 'On it.', false],
    ['two of them', 'Write the three pages, one for each fruit.', 'Got it, on it.', true],
    ['what it was given to read', 'Read the plan in docs/plan.md first.', 'Done reading.', true],
    ['a bare ready, when it did nothing', 'You lead this project from now on.', 'Ready.', false],
  ])('%s is no answer to keep: nothing is said', async (_name, order, reply, worked) => {
    const { sent } = await run({
      events: [
        said('user', order),
        ...(worked ? [call('Bash', { command: 'cat docs/plan.md' })] : []),
        said('assistant', reply),
      ],
      sends: [ownerSend(order)],
    });
    expect(sent).toEqual([]);
  });

  test.each([
    ['a question', 'Is the server up again?', 'Ready.', false],
    ['a question with no mark', 'Tell me if you have read the plan', 'Done reading.', false],
    ['a word that hangs on a condition', 'If the site is up, answer with one word, live.', 'Live.', false],
    ['one word of two', 'Merge it or not, answer with one word, yes or no.', 'Yes.', false],
    ['the result of work', 'Set the test server up again.', 'Ready.', true],
    ['done is a result', 'Set the test server up again.', 'Done.', true],
    ['a yes', 'The plan stands as it is, I think you like it.', 'Yes.', false],
    [
      'a receipt with news in it',
      'Write the three pages, one for each fruit.',
      'On it. The pear photo is missing.',
      false,
    ],
    ['another word than the one they wanted', WAITING, 'No.', false],
  ])('%s is an answer, or may be one: the check asks as before', async (_name, order, reply, worked) => {
    const { sent } = await run({
      events: [
        said('user', order),
        ...(worked ? [call('Bash', { command: 'docker ps' })] : []),
        said('assistant', reply),
      ],
      sends: [ownerSend(order)],
    });
    expect(sent).toHaveLength(1);
  });

  const RULE = 'From now on write every date as day, month, year.';
  const keeps = call('Bash', { command: 'fy agenda rule add "write every date as day, month, year"' }, 'rule');
  test.each<[string, string, TranscriptEvent[], string, number]>([
    ['a rule written down, and said so', RULE, [keeps], 'It is written down.', 0],
    [
      'after a look at the rules',
      RULE,
      [call('Bash', { command: 'fy agenda rules' }, 'look'), keeps],
      'Written down.',
      0,
    ],
    ['a question beside the rule', `${RULE} Is the list done?`, [keeps], 'It is written down.', 1],
    ['work beside the rule', RULE, [call('Bash', { command: 'sed -i s/a/b/ list.md' }, 'edit'), keeps], 'Done.', 1],
    ['work in the same command', RULE, [call('Bash', { command: 'make dates && fy agenda rule add "x"' })], 'Done.', 1],
    [
      'a long answer beside it',
      RULE,
      [keeps],
      'It is written down. I also looked through the list and found four dates that are wrong.',
      1,
    ],
    ['work on the next line', RULE, [call('Bash', { command: 'fy agenda rule add "x"\nmake dates' })], 'Done.', 1],
    [
      'work behind a pipe',
      RULE,
      [call('Bash', { command: 'fy agenda rules | make dates' }, 'look'), keeps],
      'Done.',
      1,
    ],
    [
      'the words on more than one line, a semicolon in them',
      RULE,
      [call('Bash', { command: "fy agenda rule add - <<'EOF'\nday, month, year; always\nin every list\nEOF" })],
      'It is written down.',
      0,
    ],
    [
      'work after the words',
      RULE,
      [call('Bash', { command: "fy agenda rule add - <<'EOF'\nday, month, year\nEOF\nmake dates" })],
      'Done.',
      1,
    ],
    ['a rule that was refused', RULE, [keeps, result('rule', true)], 'It is written down.', 1],
  ])('%s', async (_name, order, calls, reply, checks) => {
    const { sent } = await run({
      events: [said('user', order), ...calls, said('assistant', reply)],
      sends: [ownerSend(order)],
    });
    expect(sent).toHaveLength(checks);
  });

  test('the check says that an order is never written back to the owner', () => {
    for (const topics of [true, false]) {
      expect(answerNudgeMessage('fy', topics)).toContain('Never write their own order back to them as an item.');
      expect(answerNudgeMessage('fy', topics)).not.toContain('an order of theirs goes');
    }
  });

  test('kind words after the work are thanks too', async () => {
    for (const words of ['looks good, thanks', 'LGTM', 'awesome, noted']) {
      const { sent } = await run({
        events: [said('user', words), said('assistant', 'Glad to help, nothing else pending.')],
        sends: [ownerSend(words)],
      });
      expect(sent, words).toEqual([]);
    }
  });

  test('a slash command is not a message to answer', async () => {
    const { sent } = await run({
      events: [said('user', '/compact'), said('assistant', 'Context compacted.')],
      sends: [ownerSend('/compact')],
    });
    expect(sent).toEqual([]);
  });

  test('the first prompt of an interactive ferret is answered; of an auto one it is not', async () => {
    const events = [said('user', 'build the report'), said('assistant', 'Built it, 12 rows.')];
    expect((await run({ events, sends: [] })).sent).toHaveLength(1);
    expect((await run({ events, sends: [], subject: { ...subject, mode: 'auto' } })).sent).toEqual([]);
  });

  test('says nothing without agenda mode, and nothing for a helper', async () => {
    expect((await run({ subject: { ...subject, agenda: false } })).sent).toEqual([]);
    expect((await run({ subject: { ...subject, parent: true } })).sent).toEqual([]);
  });

  describe('the turn that got the owner’s answer ended, and nothing is on the item', () => {
    const PRESSED = 'The owner answered ^A5 (Which colour?): chose\nWhite';
    const ended = {
      events: [said('user', PRESSED), said('assistant', 'I paint it white now.')],
      // Asks types it, so the ledger names nobody.
      sends: [{ ...ownerSend(PRESSED), owner: false }],
    };
    const still = (...ids: string[]) => ({ replied: async () => ids });

    test('the ferret is told once, with the number, and a helper is too', async () => {
      for (const who of [subject, { ...subject, parent: true }]) {
        const first = await run({ ...ended, ...still('A5', 'A9'), subject: who });
        expect(first.sent).toHaveLength(1);
        expect(first.sent[0]).toContain('The owner replied on ^A5, and nothing is on it since');
        expect(first.sent[0]).toContain('fy agenda done A5 --result');
        expect(first.sent[0]).not.toContain('A9');
        expect((await run({ ...ended, ...still('A5'), subject: who, mark: first.mark })).sent).toEqual([]);
      }
    });
    test('nothing is said when it wrote on the item, when the answer was about another, or with the agenda off', async () => {
      expect((await run({ ...ended, ...still() })).sent).toEqual([]);
      expect((await run({ ...ended, ...still('A9') })).sent).toEqual([]);
      expect((await run({ ...ended, ...still('A5'), subject: { ...subject, agenda: false } })).sent).toEqual([]);
    });
    test('what its reply asks of the owner stands under it, in the one message', async () => {
      const events = [
        said('user', PRESSED),
        said('assistant', 'Painted.\n\nNext steps:\n- You: open the gate at noon.'),
      ];
      const { sent } = await run({ ...ended, events, ...still('A5') });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain('^A5');
      expect(sent[0]).toContain('open the gate at noon');
    });
  });

  describe('the owner wrote on a question of the program’s, which the ferret cannot write on', () => {
    const WROTE = agendaReMessage([{ id: 'A5', quote: 'Wren wants to merge' }], 'did you look at it on a phone?');
    const turn = (reply: string) => ({
      events: [said('user', WROTE), said('assistant', reply)],
      sends: [ownerSend(WROTE)],
    });
    const question = (rests: boolean) => ({ questions: async () => [{ id: 'A5', rests }] });

    test('it is told to answer in the chat or to run the command again, never to write on the item', async () => {
      const { sent } = await run({ ...turn('Yes, it looks right on a phone.'), ...question(true) });
      expect(sent).toEqual([questionNudgeMessage(['A5'])]);
      expect(sent[0]).toContain('run the same command again');
      expect(sent[0]).toContain('answer them in the chat');
      expect(sent[0]).not.toContain('agenda put');
    });
    test('once it ran the command again nothing is said, and what its reply asks still is', async () => {
      expect((await run({ ...turn('Yes, it looks right on a phone.'), ...question(false) })).sent).toEqual([]);
      const { sent } = await run({ ...turn(ASKING), ...question(false) });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain('Approve the deploy');
      expect(sent[0]).not.toContain('^A5');
    });
    test('a helper that answered words on its own item in the chat alone is told once, and not when it wrote there', async () => {
      const helper = { ...subject, parent: true };
      const still = { replied: async () => ['A5'] };
      const first = await run({ ...turn('Yes, it is washable.'), ...still, subject: helper });
      expect(first.sent).toEqual([discussionNudgeMessage(['A5'], 'fy')]);
      expect((await run({ ...turn('Yes.'), ...still, subject: helper, mark: first.mark })).sent).toEqual([]);
      const other = { replied: async () => ['A9'] };
      expect((await run({ ...turn('Yes, it is washable.'), ...other, subject: helper })).sent).toEqual([]);
      const question5 = await run({ ...turn('Yes.'), ...still, ...question(true), subject: helper });
      expect(question5.sent).toEqual([questionNudgeMessage(['A5'])]);
    });
    test('a yes to its plan is shown again on an item of its own, and no command is promised', async () => {
      const plan = { questions: async () => [{ id: 'A5', rests: true, plan: true }] };
      const { sent } = await run({ ...turn('Wood is cheaper.'), ...plan });
      expect(sent).toEqual([planNudgeMessage(['A5'], 'fy')]);
      expect(sent[0]).toContain('fy agenda add --file f');
      expect(sent[0]).not.toContain('same command');
      expect(planNudgeMessage(['A5', 'A7'], 'fy')).toContain('^A5, ^A7, where a yes to your plan waits; they rest');
    });
    test('several are named together', () => {
      expect(questionNudgeMessage(['A5', 'A7'])).toContain('Owner replied about ^A5, ^A7; they rest, waiting on you.');
    });
  });

  test('is capped at one until a message that is not Agenda’s reaches the ferret again', async () => {
    const first = await run();
    expect(first.sent).toHaveLength(1);
    const again = await run({ mark: first.mark });
    expect(again.sent).toEqual([]);
    const owner = await run({
      mark: first.mark,
      sends: [ownerSend(QUESTION, '2026-11-15T11:00:00.000Z', 's-later')],
    });
    expect(owner.sent).toHaveLength(1);
  });

  test('the nudge’s own turn is never nudged, by its mark or by its words', async () => {
    const nudge = answerNudgeMessage('fy');
    const byMark = await run({ events: [said('user', nudge), said('assistant', 'Put it on A5.')] });
    expect(byMark.sent).toEqual([]);
    const agendaSend: NudgeSend = { ...ownerSend(nudge), agenda: true, owner: false };
    const byWords = await run({
      events: [said('user', `<pasted_content id="x">${nudge}</pasted_content>`), said('assistant', 'Put it on A5.')],
      sends: [agendaSend],
    });
    expect(byWords.sent).toEqual([]);
  });

  test('an owner’s reply about an item keeps its own line, which wins, and one that was handled says nothing more', async () => {
    const reply = agendaReMessage([{ id: 'A5', quote: 'Region' }], 'use the west one');
    const left = await run({ events: [said('user', reply), said('assistant', ANSWER)], sends: [ownerSend(reply)] });
    expect(left.sent).toHaveLength(1);
    expect(left.sent[0]).toBe(discussionNudgeMessage(['A5'], 'fy'));
    const handled = await run({
      events: [
        said('user', reply),
        call('Bash', { command: 'fy agenda put A5 --file f' }),
        result(),
        said('assistant', ANSWER),
      ],
      sends: [ownerSend(reply)],
    });
    expect(handled.sent).toEqual([]);
    const done = agendaDoneMessage({ id: 'A5', quote: 'Region' });
    const closed = await run({ events: [said('user', done), said('assistant', 'Noted.')], sends: [ownerSend(done)] });
    expect(closed.sent).toEqual([]);
  });

  test('a reply that asks the owner something keeps the raise line, which wins over this one', async () => {
    const { sent } = await run({ events: [said('user', QUESTION), said('assistant', ASKING)] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Your last reply asked the owner to:');
    expect(sent[0]).toContain('- Approve the deploy');
  });

  test('a queued-message pointer names its send: the owner’s is answered, a ferret’s is not, an unknown one is not', async () => {
    const pointer = (sendId: string) =>
      queuedMessageInstruction(`/home/x/state/sessions/s1/channel/queued-${sendId}.md`);
    const events = (sendId: string) => [said('user', pointer(sendId)), said('assistant', ANSWER)];
    const sends = [ownerSend(QUESTION, AT, 'q-owner'), ferretSend(QUESTION, '2026-11-15T09:30:00.000Z', 'q-ferret')];
    expect((await run({ events: events('q-owner'), sends })).sent).toHaveLength(1);
    expect((await run({ events: events('q-ferret'), sends })).sent).toEqual([]);
    expect((await run({ events: events('q-nobody'), sends })).sent).toEqual([]);
  });

  test('a queued pointer inside the owner’s turn is judged by the send it names, not by the pointer’s words', async () => {
    const pointer = (sendId: string) =>
      queuedMessageInstruction(`/home/x/state/sessions/s1/channel/queued-${sendId}.md`);
    const ownerOpens = said('user', QUESTION);
    const reply = said('assistant', ANSWER);
    const sends = [
      ownerSend(QUESTION, AT, 'q-owner'),
      { ...ferretSend('[board] triage this ask'), sendId: 'q-board' },
      ferretSend('a long note from another ferret', '2026-11-15T09:30:00.000Z', 'q-ferret'),
    ];
    // The Board's notice and a ferret's message arrive by pointer inside the owner's turn: neither is the opener, so the owner's
    // words still are, and the reminder comes.
    for (const queued of ['q-board', 'q-ferret']) {
      const { sent } = await run({ events: [ownerOpens, said('user', pointer(queued), 'native-queue'), reply], sends });
      expect(sent).toHaveLength(1);
    }
    // A pointer whose send the ledger does not hold is no opener either.
    expect(
      (await run({ events: [ownerOpens, said('user', pointer('q-nobody'), 'native-queue'), reply], sends })).sent,
    ).toHaveLength(1);
    // A turn that a ferret's message (or one the ledger does not know) opened by pointer, with no owner's words before it, stays silent.
    for (const queued of ['q-board', 'q-ferret', 'q-nobody'])
      expect((await run({ events: [said('user', pointer(queued), 'native-queue'), reply], sends })).sent).toEqual([]);
    // The owner's OWN long message, queued by pointer, is the opener.
    expect(
      (await run({ events: [said('user', 'earlier'), said('user', pointer('q-owner'), 'native-queue'), reply], sends }))
        .sent,
    ).toHaveLength(1);
  });

  test('a turn-file pointer finds the send that started that turn; a send of a ferret there says nothing', async () => {
    const pointer = turnFileInstruction('/home/x/state/sessions/s1/turns/turn-007.md');
    const events = [said('user', pointer), said('assistant', ANSWER)];
    expect((await run({ events, sends: [{ ...ownerSend(QUESTION), turn: 7 }] })).sent).toHaveLength(1);
    expect((await run({ events, sends: [{ ...ferretSend(QUESTION), turn: 7 }] })).sent).toEqual([]);
    // A newer owner's send that started ANOTHER turn is not this turn's.
    const other = { ...ownerSend(QUESTION, '2026-11-15T09:30:00.000Z', 's-9'), turn: 9 };
    expect((await run({ events, sends: [{ ...ferretSend(QUESTION), turn: 7 }, other] })).sent).toEqual([]);
  });

  test('a turn-file pointer no send started is read from the document: its record says who it is from', async () => {
    const pointer = turnFileInstruction('/home/x/state/sessions/s1/turns/turn-007.md');
    const events = [said('user', pointer), said('assistant', ANSWER)];
    const doc = (author: NudgeTurnDocument['author'], turn = 7, text = QUESTION): NudgeTurnDocument => ({
      turn,
      text,
      author,
    });
    const sends = [ferretSend('something older')];
    expect((await run({ events, sends, documents: [doc('owner')] })).sent).toHaveLength(1);
    expect((await run({ events, sends, documents: [doc('other')] })).sent).toEqual([]);
    expect((await run({ events, sends, documents: [doc('unrecorded')] })).sent).toEqual([]);
    expect((await run({ events, sends, documents: [doc('owner', 6)] })).sent).toEqual([]);
    expect((await run({ events, sends, documents: [] })).sent).toEqual([]);
    expect((await run({ events, sends, documents: [doc('owner', 7, 'thanks!')] })).sent).toEqual([]);
  });

  test('the first prompt is turn 1: a document with no record is the owner’s only for an interactive ferret', async () => {
    const pointer = turnFileInstruction('/home/x/state/sessions/s1/turns/turn-001.md');
    const events = [said('user', pointer), said('assistant', ANSWER)];
    const documents: NudgeTurnDocument[] = [{ turn: 1, text: 'build the report from the logs', author: 'unrecorded' }];
    expect((await run({ events, sends: [], documents })).sent).toHaveLength(1);
    expect((await run({ events, sends: [], documents, subject: { ...subject, mode: 'auto' } })).sent).toEqual([]);
    const second = turnFileInstruction('/home/x/state/sessions/s1/turns/turn-002.md');
    expect(
      (
        await run({
          events: [said('user', second), said('assistant', ANSWER)],
          sends: [],
          documents: [{ turn: 2, text: 'and then?', author: 'unrecorded' }],
        })
      ).sent,
    ).toEqual([]);
  });

  test('"Wait for work, please" as the first prompt is a wait with its heading and a sub-ferret’s rules taken off, as the turn-one file holds it', async () => {
    const events = [
      said('user', turnFileInstruction('/home/x/state/sessions/s1/turns/turn-001.md')),
      said('assistant', 'Understood, I will wait here until something comes. Nothing is open on my side.'),
    ];
    const RULES =
      '\n\n---\nYou are a sub-ferret, started by ferret s0-lead (Pack mode). When the work is done, finish with `fy signal done "<your result>"`.';
    for (const prompt of ['Wait for work, please.', `Wait for work, please.${RULES}`]) {
      const documents: NudgeTurnDocument[] = [{ turn: 1, text: assignedTaskDocument(prompt), author: 'unrecorded' }];
      expect((await run({ events, sends: [], documents })).sent, prompt).toEqual([]);
    }
    // A line of dashes the owner wrote is no start of Ferretry's rules: the order behind it still counts, with the rules after it or without.
    for (const rules of ['', RULES]) {
      const behind: NudgeTurnDocument[] = [
        {
          turn: 1,
          text: assignedTaskDocument(`Wait for work, please.\n\n---\nAlso check why the first page is slow.${rules}`),
          author: 'unrecorded',
        },
      ];
      expect((await run({ events, sends: [], documents: behind })).sent, rules).toHaveLength(1);
    }
    // The same file with an order in it still asks.
    const ordered: NudgeTurnDocument[] = [
      {
        turn: 1,
        text: assignedTaskDocument(`Check why the first page is slow and tell me.${RULES}`),
        author: 'unrecorded',
      },
    ];
    expect((await run({ events, sends: [], documents: ordered })).sent).toHaveLength(1);
  });

  test('a message queued while the turn ran is not the one that opened it', async () => {
    const opening = ferretSend('please review the plan', '2026-11-15T09:00:00.000Z', 's-1');
    const later = ownerSend('also, check the cost', '2026-11-15T09:30:00.000Z', 's-2');
    const { sent } = await run({
      events: [said('user', 'please review the plan'), said('assistant', ANSWER)],
      sends: [opening, later],
    });
    expect(sent).toEqual([]);
  });

  test('a turn that ended on a limit or an error is not nudged', async () => {
    for (const text of ["You've hit your usage limit. Resets at 5pm.", 'API Error: 529 overloaded']) {
      const { sent } = await run({ events: [said('user', QUESTION), said('assistant', text)] });
      expect(sent, text).toEqual([]);
    }
  });

  test('a write the harness refused is no write: the answer still stands only in the chat', async () => {
    const refused = await run({
      events: turnWith(call('Bash', { command: 'fy agenda add --file f' }, 'w1'), result('w1', true)),
    });
    expect(refused.sent).toHaveLength(1);
    const kept = await run({
      events: turnWith(call('Bash', { command: 'fy agenda add --file f' }, 'w1'), result('w1', false)),
    });
    expect(kept.sent).toEqual([]);
    const mixed = await run({
      events: turnWith(
        call('Bash', { command: 'fy agenda add --file f' }, 'w1'),
        result('w1', true),
        call('Bash', { command: 'fy agenda put A5 --file f' }, 'w2'),
        result('w2', false),
      ),
    });
    expect(mixed.sent).toEqual([]);
  });

  test('a short message is found in other words only when it is the whole opener, a longer one only at word borders', async () => {
    const yesterday = 'The build of yesterday is green and nothing else changed.';
    const yes = await run({ events: [said('user', yesterday), said('assistant', ANSWER)], sends: [ownerSend('yes')] });
    expect(yes.sent).toEqual([]);
    const asked = 'please check the cost';
    const wrapped = (words: string) => `<pasted_content id="1">${words}</pasted_content>`;
    const held = await run({
      events: [said('user', wrapped(asked)), said('assistant', ANSWER)],
      sends: [ownerSend(asked)],
    });
    expect(held.sent).toHaveLength(1);
    const glued = await run({
      events: [said('user', 'please check the costly part of it'), said('assistant', ANSWER)],
      sends: [ownerSend(asked)],
    });
    expect(glued.sent).toEqual([]);
  });

  test('the turn documents are read only when no send started the pointed turn', async () => {
    const pointer = turnFileInstruction('/home/x/state/sessions/s1/turns/turn-007.md');
    const events = [said('user', pointer), said('assistant', ANSWER)];
    const reads = async (sends: NudgeSend[]): Promise<number> => {
      let count = 0;
      const check = new AgendaTurnNudge(
        {
          enabled: () => true,
          subject: async () => subject,
          tail: async () => events,
          sends: async () => sends,
          turnDocuments: async () => {
            count += 1;
            return [{ turn: 7, text: QUESTION, author: 'owner' as const }];
          },
          pause: async () => undefined,
          now: () => '2026-11-15T10:00:00.000Z',
          mark: async () => undefined,
          reserve: async () => true,
          release: async () => undefined,
          send: async () => undefined,
        },
        'fy',
      );
      await check.check('f1');
      return count;
    };
    expect(await reads([{ ...ownerSend(QUESTION), turn: 7 }])).toBe(0);
    expect(await reads([ferretSend('older')])).toBe(1);
  });

  test('openedByOwner reads the owner from the ledger only', () => {
    expect(openedByOwner(QUESTION, [ownerSend(QUESTION)], 'auto')).toBe(true);
    expect(openedByOwner(QUESTION, [ferretSend(QUESTION)], 'interactive')).toBe(false);
    expect(openedByOwner('', [], 'interactive')).toBe(false);
  });
});

describe('the turn-end check stays for a turn of several messages and for words typed on an item', () => {
  const AT = '2026-12-25T09:00:00.000Z';
  const ANSWER = 'It is slow because the cache is cold. Warm it first, then retry.';
  const OWNER = 'why is the first page slow today?';
  const FERRET = 'The build of the cache finished and the numbers are in the log.';
  const BANNER =
    '[message · action from ferret avary (session s-1) — not from the owner] To reply: fy send avary "<reply>"';
  const PERSON = { senderKind: 'human', by: { kind: 'owner', feature: 'Several' } } as const;
  const sent = (message: string, over: Partial<NudgeSend> = {}): NudgeSend => ({
    sendId: 's1',
    acceptedAt: AT,
    message,
    agenda: false,
    owner: true,
    ...over,
  });

  /** The real check over a transcript and a ledger: what it typed to the ferret. */
  const run = async (over: {
    events: TranscriptEvent[];
    sends: NudgeSend[];
    typedOn?: (ferret: string, item: string) => Promise<string | undefined>;
    mark?: NudgeMark;
  }): Promise<string[]> => {
    const out: string[] = [];
    const store = { mark: over.mark };
    const check = new AgendaTurnNudge(
      {
        enabled: () => true,
        subject: async () => subject,
        tail: async () => over.events,
        sends: async () => over.sends,
        pause: async () => undefined,
        now: () => '2026-12-25T10:00:00.000Z',
        mark: async () => store.mark,
        reserve: async (_ferret, taken, replacing) => {
          if (store.mark?.sendId !== replacing) return false;
          store.mark = taken;
          return true;
        },
        release: async () => undefined,
        send: async (_ferret, _sendId, message) => void out.push(message),
        ...(over.typedOn === undefined ? {} : { typedOn: over.typedOn }),
      },
      'fy',
    );
    await check.check('f1');
    return out;
  };

  describe('a turn the ledger records as Several', () => {
    test('who wrote a send: the owner, and a turn of several messages with a person’s among them; never a ferret, a Ferretry feature or another sender', () => {
      expect(sentByOwner({ senderKind: 'human' })).toBe(true);
      expect(sentByOwner({ senderKind: 'human', by: { kind: 'owner' } })).toBe(true);
      expect(sentByOwner(PERSON)).toBe(true);
      expect(sentByOwner({ senderKind: 'human', by: { kind: 'owner', feature: 'Board' } })).toBe(false);
      expect(sentByOwner({ senderKind: 'human', by: { kind: 'owner', feature: 'Asks' } })).toBe(false);
      // Board after the base merge: its own author, sent by the daemon
      expect(sentByOwner({ senderKind: 'daemon', by: { kind: 'ferretry', feature: 'Board' } })).toBe(false);
      expect(sentByOwner({ senderKind: 'agent', from: 'avary', by: { kind: 'ferret' } })).toBe(false);
      expect(sentByOwner({ senderKind: 'human', from: 'avary' })).toBe(false);
      expect(sentSeveral(PERSON)).toBe(true);
      expect(sentSeveral({ by: { kind: 'owner' } })).toBe(false);
      expect(sentSeveral({})).toBe(false);
    });

    test('[owner, ferret] and [ferret, owner] are the owner’s turn: the answer that stands only in the chat is checked, once', async () => {
      const owner = sent(`${OWNER}\n\n${FERRET}`, { several: true });
      const ownerFirst = await run({
        events: [said('user', `${OWNER}\n\n${BANNER}\n${FERRET}`), said('assistant', ANSWER)],
        sends: [owner],
      });
      expect(ownerFirst).toHaveLength(1);
      expect(ownerFirst[0]).toContain('stands only in this chat');
      const ferretFirst = await run({
        events: [said('user', `${BANNER}\n${FERRET}\n\n${OWNER}`), said('assistant', ANSWER)],
        sends: [sent(`${FERRET}\n\n${OWNER}`, { several: true })],
      });
      expect(ferretFirst).toHaveLength(1);
      expect(ferretFirst[0]).toContain('stands only in this chat');
    });

    test('a turn of ferrets’ messages only is silent, and so is a turn whose ledger row is not marked Several', async () => {
      const events = [said('user', `${BANNER}\n${FERRET}\n\n${BANNER}\n${FERRET} again`), said('assistant', ANSWER)];
      expect(await run({ events, sends: [sent(`${FERRET}\n\n${FERRET} again`, { owner: false })] })).toEqual([]);
      expect(
        await run({ events, sends: [sent(`${FERRET}\n\n${FERRET} again`, { several: true, owner: false })] }),
      ).toEqual([]);
      // the same words, owner-marked but not Several: the banner is a ferret's, so it is not read as the owner's
      expect(
        await run({
          events: [said('user', `${BANNER}\n${FERRET}\n\n${OWNER}`), said('assistant', ANSWER)],
          sends: [sent(`${FERRET}\n\n${OWNER}`)],
        }),
      ).toEqual([]);
    });

    test('a turn that only looks like it: a Several row whose paragraphs are not all in the opener, one paragraph, or an opener of other words', async () => {
      const events = [said('user', `${BANNER}\n${FERRET}`), said('assistant', ANSWER)];
      expect(await run({ events, sends: [sent(`${FERRET}\n\n${OWNER}`, { several: true })] })).toEqual([]);
      expect(await run({ events, sends: [sent(FERRET, { several: true })] })).toEqual([]);
      expect(
        await run({
          events: [said('user', 'something else entirely, in other words'), said('assistant', ANSWER)],
          sends: [sent(`${FERRET}\n\n${OWNER}`, { several: true })],
        }),
      ).toEqual([]);
    });
  });

  describe('an answer on an item', () => {
    const TYPED = 'Yes, but only on staging and tell me the cost first.';
    const opener = (text: string) => `[answer to ^A5 «Which region?»] ${text}`;
    const events = (text: string) => [said('user', opener(text)), said('assistant', ANSWER)];

    test('a bare button press (no typed words on the item) says nothing', async () => {
      expect(await run({ events: events('Yes, build it'), sends: [], typedOn: async () => undefined })).toEqual([]);
    });

    test('words the owner typed on the item are checked: the answer that stands only in the chat gets one nudge', async () => {
      const asked: string[] = [];
      const out = await run({
        events: events(TYPED),
        sends: [],
        typedOn: async (ferret, item) => {
          asked.push(`${ferret}:${item}`);
          return TYPED;
        },
      });
      expect(out).toHaveLength(1);
      expect(out[0]).toContain('stands only in this chat');
      expect(asked).toEqual(['f1:A5']);
    });

    describe('an answer on a ferret’s own item arrives as deliveryText (the words below are made by it, never typed by hand)', () => {
      // The delivery is typed by the program, so the ledger holds it as NOT the owner's; the turn opens on those words or on a pointer to them.
      const ledger = (message: string): NudgeSend[] => [
        { sendId: 'd1', acceptedAt: '2026-11-15T09:00:00.000Z', message, agenda: false, owner: false },
      ];
      const inline = (message: string) => ({
        events: [said('user', message), said('assistant', ANSWER)],
        sends: ledger(message),
      });
      const pointed = (message: string) => ({
        events: [
          said('user', queuedMessageInstruction('/home/x/state/sessions/f1/channel/queued-d1.md')),
          said('assistant', ANSWER),
        ],
        sends: ledger(message),
      });
      const choice = deliveryText('^A2', 'Which region?', { effect: 'choose', choice: 'yes', text: TYPED }, 'host');
      const textOnly = deliveryText('^A2', 'Which region?', { effect: 'done', text: TYPED }, 'host');
      const field = { id: 'why', type: 'text', label: 'Why?' } as unknown as AgendaFormField;
      const form = deliveryText('^A2', 'Which region?', { effect: 'done', values: { why: TYPED } }, 'host', [field]);
      const typed = async () => TYPED;

      test('typed words on a choice, a text-only answer and a form are checked, opened inline or by a pointer: the one standing only in the chat gets ONE nudge on that item', async () => {
        for (const opened of [inline, pointed])
          for (const message of [choice, textOnly, form]) {
            const asked: string[] = [];
            const out = await run({
              ...opened(message),
              typedOn: async (ferret, item) => {
                asked.push(`${ferret}:${item}`);
                return TYPED;
              },
            });
            expect(out).toHaveLength(1);
            expect(out[0]).toContain('stands only in this chat');
            expect(asked).toEqual(['f1:A2']);
          }
      });

      test('a bare press (the option only), typed words the delivery does not hold, and a read that fails say nothing', async () => {
        const press = deliveryText('^A2', 'Which region?', { effect: 'choose', choice: 'yes' }, 'host');
        expect(await run({ ...inline(press), typedOn: async () => undefined })).toEqual([]);
        expect(await run({ ...inline(press), typedOn: typed })).toEqual([]);
        expect(
          await run({
            ...inline(choice),
            typedOn: async () => {
              throw new Error('unreadable');
            },
          }),
        ).toEqual([]);
        expect(await run(inline(choice))).toEqual([]);
      });

      test('what the item asked is ours: the words the check reads are the ones above it, and a question that repeats the typed words is no proof', async () => {
        const item = {
          id: 'A2',
          title: 'Which region?',
          questions: [{ question: `Did you say: ${TYPED}`, choices: [{ id: 'yes', label: 'Yes' }] }],
        };
        const pressOnly = deliveryText(
          '^A2',
          'Which region?',
          { effect: 'choose', choice: 'yes' },
          'host',
          undefined,
          undefined,
          undefined,
          item,
        );
        // The owner typed nothing here; only the ferret's own question holds the words: the check must not take them for the owner's.
        expect(await run({ ...inline(pressOnly), typedOn: typed })).toEqual([]);
        const withWords = deliveryText(
          '^A2',
          'Which region?',
          { effect: 'choose', choice: 'yes', text: TYPED },
          'host',
          undefined,
          undefined,
          undefined,
          item,
        );
        expect(await run({ ...inline(withWords), typedOn: typed })).toHaveLength(1);
        // Words alone (the item's text-only answer), with the item below them: the same.
        const alone = deliveryText(
          '^A2',
          'Which region?',
          { effect: 'done', text: TYPED },
          'host',
          undefined,
          undefined,
          undefined,
          item,
        );
        expect(await run({ ...inline(alone), typedOn: typed })).toHaveLength(1);
      });

      test('only the owner: a lead’s answer and a dismissal say nothing', async () => {
        const lead = deliveryText('^A2', 'Which region?', { effect: 'choose', choice: 'yes', text: TYPED }, 'lilian');
        const dismissed = deliveryText('^A2', 'Which region?', { effect: 'dismiss', text: TYPED }, 'host');
        expect(lead.startsWith('Your lead')).toBe(true);
        expect(await run({ ...inline(lead), typedOn: typed })).toEqual([]);
        expect(await run({ ...inline(dismissed), typedOn: typed })).toEqual([]);
      });

      test('a title or typed words that repeat the sentence name no item: the item is the one named first', async () => {
        const fake = deliveryText(
          '^A2',
          'The owner answered ^A9 (x): chose',
          { effect: 'choose', choice: 'yes', text: `The owner answered ^A9 (y): chose ${TYPED}` },
          'host',
        );
        const asked: string[] = [];
        await run({
          ...inline(fake),
          typedOn: async (_ferret, item) => {
            asked.push(item);
            return TYPED;
          },
        });
        expect(asked).toEqual(['A2']);
        // a message that only QUOTES the sentence further down is not a delivery at all
        const quoted = `[message · action from ferret f9 (session s9) — not from the owner] Look at this: ${choice}`;
        const seen: string[] = [];
        await run({
          ...inline(quoted),
          typedOn: async (_ferret, item) => {
            seen.push(item);
            return TYPED;
          },
        });
        expect(seen).toEqual([]);
      });

      test('a turn opened on the file of its turn reads the words of the send that started it; a file nobody knows reads as nothing', async () => {
        const events = [
          said('user', turnFileInstruction('/home/x/state/sessions/f1/turns/turn-007.md')),
          said('assistant', ANSWER),
        ];
        const started = { ...ledger(choice)[0], turn: 7 } as NudgeSend;
        const out = await run({ events, sends: [started], typedOn: typed });
        expect(out).toHaveLength(1);
        expect(out[0]).toContain('stands only in this chat');
        expect(await run({ events, sends: [], typedOn: typed })).toEqual([]);
      });

      test('a turn that wrote on the agenda has answered where it must: no nudge', async () => {
        const out = await run({
          events: [
            said('user', choice),
            call('Bash', { command: 'fy agenda done A2' }),
            result(),
            said('assistant', ANSWER),
          ],
          sends: ledger(choice),
          typedOn: typed,
        });
        expect(out).toEqual([]);
      });
    });

    test('a ferret’s own option text, a one- or two-word typed answer, a read that fails and no way to read at all are all silent', async () => {
      expect(
        await run({ events: events('Yes, build it'), sends: [], typedOn: async () => 'Yes, but staging.' }),
      ).toEqual([]);
      expect(await run({ events: events('Yes please'), sends: [], typedOn: async () => 'Yes please' })).toEqual([]);
      expect(
        await run({
          events: events(TYPED),
          sends: [],
          typedOn: async () => {
            throw new Error('unreadable');
          },
        }),
      ).toEqual([]);
      expect(await run({ events: events(TYPED), sends: [] })).toEqual([]);
    });

    test('a turn that wrote on the agenda has answered where it must: no nudge', async () => {
      const out = await run({
        events: [
          said('user', opener(TYPED)),
          call('Bash', { command: 'fy agenda done A5' }),
          result(),
          said('assistant', ANSWER),
        ],
        sends: [],
        typedOn: async () => TYPED,
      });
      expect(out).toEqual([]);
    });

    test('a turn opened by typed words on an item gets ONE voice: the silent-turn reminder when it ended with no word, the chat-only line when it spoke, never both', async () => {
      const typedOn = async () => TYPED;
      const worked = [call('Bash', { command: 'ls' }, 'c1'), result('c1')];
      const silent = await run({ events: [said('user', opener(TYPED)), ...worked], sends: [], typedOn });
      expect(silent).toEqual([silentNudgeMessage('fy')]);
      const spoke = await run({
        events: [said('user', opener(TYPED)), ...worked, said('assistant', ANSWER)],
        sends: [],
        typedOn,
      });
      expect(spoke).toHaveLength(1);
      expect(spoke[0]).toContain('stands only in this chat');
      expect(spoke[0]).not.toBe(silentNudgeMessage('fy'));
    });
  });
});

describe('a turn that did its work and ended with no word', () => {
  const OWNER = 'please fix the typo in the readme';
  const AT = '2026-11-15T09:00:00.000Z';
  const ownerSend: NudgeSend = { sendId: 's-owner', acceptedAt: AT, message: OWNER, agenda: false, owner: true };
  const worked = (...more: TranscriptEvent[]): TranscriptEvent[] => [
    said('user', OWNER),
    call('Bash', { command: 'sed -i s/teh/the/ README.md' }, 'c1'),
    result('c1'),
    ...more,
  ];
  const nudged = (events: TranscriptEvent[], over: Partial<NudgeSubject> = {}, byOwner = true) => {
    const finished = finishedTurn(events, [ownerSend]);
    return finished === undefined
      ? undefined
      : attentionNudge(finished, { ...subject, ...over }, 'fy', undefined, byOwner);
  };

  test('gets the one reminder when the owner opened it and nothing stands on the agenda', () => {
    const nudge = nudged(worked());
    expect(nudge?.message).toBe(silentNudgeMessage('fy'));
    expect(nudge?.message.startsWith(AGENDA_NUDGE_MARK)).toBe(true);
  });

  test('gets none when it wrote on the agenda, or moved a task to built (the Board tells the owner then), or when the agenda is off', () => {
    expect(nudged(worked(call('Bash', { command: 'fy agenda add --file f' }, 'c2'), result('c2')))).toBeUndefined();
    expect(nudged(worked(call('Bash', { command: 'fy task stage F5 built' }, 'c2'), result('c2')))).toBeUndefined();
    // A stage call the harness refused (no plan, no review yet) moved nothing: the owner still needs the reminder.
    expect(nudged(worked(call('Bash', { command: 'fy task stage F5 built' }, 'c2'), result('c2', true)))?.message).toBe(
      silentNudgeMessage('fy'),
    );
    expect(nudged(worked(), { agenda: false })).toBeUndefined();
  });

  test('gets none when the owner did not open it, or it is a helper, or it ran nothing', () => {
    expect(nudged(worked(), {}, false)).toBeUndefined();
    expect(nudged(worked(), { parent: true })).toBeUndefined();
    expect(nudged([said('user', OWNER)])).toBeUndefined();
  });

  test('is not told when its last words reach the transcript after the first wait', async () => {
    const sent: string[] = [];
    let reads = 0;
    const check = new AgendaTurnNudge(
      {
        enabled: () => true,
        subject: async () => subject,
        tail: async () => {
          reads += 1;
          return reads === 1 ? worked() : worked(said('assistant', 'The typo is fixed in the readme.'));
        },
        sends: async () => [ownerSend],
        turnDocuments: async () => [],
        pause: async () => undefined,
        now: () => '2026-11-15T10:00:00.000Z',
        mark: async () => undefined,
        reserve: async () => true,
        release: async () => undefined,
        send: async (_ferret, _sendId, message) => void sent.push(message),
      },
      'fy',
    );
    await check.check('nova');
    expect(reads).toBe(2);
    expect(sent).not.toContain(silentNudgeMessage('fy'));
  });

  test('is told by the real check once, and a turn the nudge itself started is left alone', async () => {
    const sent: string[] = [];
    let events = worked();
    const store = { mark: undefined as NudgeMark | undefined };
    const check = new AgendaTurnNudge(
      {
        enabled: () => true,
        subject: async () => subject,
        tail: async () => events,
        sends: async () => [ownerSend],
        turnDocuments: async () => [],
        pause: async () => undefined,
        now: () => '2026-11-15T10:00:00.000Z',
        mark: async () => store.mark,
        reserve: async (_ferret, taken, replacing) => {
          if (store.mark?.sendId !== replacing) return false;
          store.mark = taken;
          return true;
        },
        release: async () => undefined,
        send: async (_ferret, _sendId, message) => void sent.push(message),
      },
      'fy',
    );
    expect(await check.check('nova')).toBe(true);
    expect(sent).toEqual([silentNudgeMessage('fy')]);
    expect(await check.check('nova')).toBe(false);
    events = [...worked(), said('user', silentNudgeMessage('fy')), call('Bash', { command: 'ls' }, 'c3'), result('c3')];
    expect(await check.check('nova')).toBe(false);
  });
});

describe('an owner’s reply on an item that ends in silence', () => {
  test('gets the discussed-item line, because an empty reply is a turn now', () => {
    const turn = finishedTurn([
      said('user', agendaReMessage([{ id: 'A5', quote: 'Region' }], 'EU is fine')),
      call('Bash', { command: 'ls' }, 'c1'),
      result('c1'),
    ]);
    expect(turn).toMatchObject({ discussed: ['A5'], reply: '' });
    expect(attentionNudge(turn as FinishedTurn, subject, 'fy')?.message).toBe(discussionNudgeMessage(['A5'], 'fy'));
  });
});

describe('the Board’s send-back turn about the owner’s task', () => {
  const OWNER = 'build the settings page';
  const BACK = 'You changed files, but &F5 has no plan. Do not build on. Keep what you wrote.';
  const AT = '2026-11-15T09:00:00.000Z';
  const ownerSend: NudgeSend = { sendId: 's-owner', acceptedAt: AT, message: OWNER, agenda: false, owner: true };

  test('is a part of the owner’s turn: the owner’s words stay the opener, and what the turn wrote on the agenda counts', () => {
    const events = [
      said('user', OWNER),
      call('Bash', { command: 'sed -i x a.ts' }, 'c1'),
      result('c1'),
      said('assistant', 'Done.'),
      said('user', BACK),
      call('Bash', { command: 'fy agenda add --file f' }, 'c2'),
      result('c2'),
      said('assistant', 'The plan is written.'),
    ];
    const turn = finishedTurn(events, [ownerSend]);
    expect(turn).toMatchObject({ opener: OWNER, wrote: 1, raised: 1 });
    expect(attentionNudge(turn as FinishedTurn, subject, 'fy', undefined, true)).toBeUndefined();
  });

  test('ends with no item and no word: the owner’s turn is still told once', () => {
    const events = [
      said('user', OWNER),
      call('Bash', { command: 'sed -i x a.ts' }, 'c1'),
      result('c1'),
      said('user', BACK),
      call('Bash', { command: 'ls' }, 'c2'),
      result('c2'),
    ];
    const turn = finishedTurn(events, [ownerSend]);
    expect(turn?.opener).toBe(OWNER);
    expect(attentionNudge(turn as FinishedTurn, subject, 'fy', undefined, true)?.message).toBe(
      silentNudgeMessage('fy'),
    );
  });

  // The message as the Board writes it (built-first.ts builtFirstMessage): a first line, then numbered steps.
  const REAL = `${BACK}\n1. \`fy task triage F5 --kind make --size small --risk low --title "<2 to 5 words that name the wish>"\`\n2. \`fy task stage F5 spec --reason "the plan comes before the code"\`\n3. \`fy task spec --template make > plan.md\`, then fill that file in.\nOnly if the owner himself told you to build it without a plan: \`fy task stage F5 work --reason 'the owner said: "<his exact words>"'\` instead of the plan.`;
  const afterBack = (back: TranscriptEvent, sends: NudgeSend[] = [ownerSend]) =>
    finishedTurn(
      [
        said('user', OWNER),
        call('Bash', { command: 'sed -i x a.ts' }, 'c1'),
        result('c1'),
        said('assistant', 'Done.'),
        back,
        call('Bash', { command: 'fy agenda add --file f' }, 'c2'),
        result('c2'),
        said('assistant', 'The plan is written.'),
      ],
      sends,
    );

  test('is found inside the wrapper Claude records a long message in, with its real steps', () => {
    const turn = afterBack(said('user', `<pasted_content id="p1">${REAL}</pasted_content>`));
    expect(turn).toMatchObject({ opener: OWNER, wrote: 1 });
  });

  test('is found when it comes as a pointer to the turn document or the queued file of its send', () => {
    const sends = [
      ownerSend,
      { sendId: 's-back', acceptedAt: AT, message: REAL, agenda: false, owner: false, turn: 3 },
    ];
    expect(
      afterBack(said('user', turnFileInstruction('/home/x/state/sessions/s1/turns/turn-003.md')), sends)?.opener,
    ).toBe(OWNER);
    expect(
      afterBack(said('user', queuedMessageInstruction('/home/x/state/sessions/s1/channel/queued-s-back.md')), sends)
        ?.opener,
    ).toBe(OWNER);
  });

  test('is no part of a pointer to a send that is not the Board’s', () => {
    const sends = [
      ownerSend,
      {
        sendId: 's-peer',
        acceptedAt: AT,
        message: '[message from ferret maleigha] go on',
        agenda: false,
        owner: false,
        turn: 3,
      },
    ];
    const pointer = turnFileInstruction('/home/x/state/sessions/s1/turns/turn-003.md');
    expect(afterBack(said('user', pointer), sends)?.opener).toBe(pointer);
  });

  test('is no part of a peer’s message: a ferret’s own line still opens the turn', () => {
    const peer = '[message from ferret maleigha] You changed files, but check this.';
    const turn = finishedTurn(
      [said('user', OWNER), said('assistant', 'ok'), said('user', peer), said('assistant', 'fine')],
      [ownerSend],
    );
    expect(turn?.opener).toBe(peer);
  });
});
