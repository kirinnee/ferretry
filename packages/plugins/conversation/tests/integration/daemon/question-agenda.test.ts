import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { describe, expect, test } from 'bun:test';
import type { ApplyingAnswer, AskId } from '@ferretry/core-asks/contract/v2';
import type { Instant } from '@ferretry/std';
import { formWords } from '@ferretry/core-asks/contract';
import type { Question } from '../../../contract/index.ts';
import { agendaAnswers } from '../../../daemon/questions/lib/agenda-answer.ts';
import { ANSWERS_STATE, CONVERSATION_STATE } from '../../../contract/index.ts';
import { fakeAsks } from '../../support/asks-v2.ts';
import { memoryStatePort } from '../../support/state.ts';
import type { HarnessGate } from '@ferretry/core-mailbox/contract';
import { buildConversationA } from '../../support/conversation-half.ts';
import { QUESTION_WATCH_MS } from '../../../daemon/questions/lib/watch.ts';
import type { TranscriptEvent } from '../../../daemon/seams/transcript-types.ts';

/**
 * A stored question is an obligation on the Agenda, for either harness (review round 1, B05): a Codex
 * `request_user_input` becomes ONE Asks v2 ask (raise key `question:<ferret>:<tool-use id>`); that exact ask is closed when
 * the question is answered, retired by its transcript or withdrawn; and a restart neither duplicates it nor leaves a
 * stale one. The Asks port here is v2's own stub store: a raise key names ONE ask FOR LIFE, so a closed obligation is
 * never raised again.
 */

const CLOSED: HarnessGate = { send: false, interrupt: false };
const ASKED = '2026-11-14T01:00:00.000Z' as Instant;

const callEvent = (id: string, text = 'Which mode?'): TranscriptEvent =>
  ({
    kind: 'tool-call',
    timestamp: ASKED,
    call: {
      id,
      name: 'request_user_input',
      input: {},
      questions: [{ header: 'Mode', question: text, multiple: false, options: [{ label: 'Fast' }, { label: 'Slow' }] }],
    },
  }) as unknown as TranscriptEvent;
const resultEvent = (id: string): TranscriptEvent =>
  ({ kind: 'tool-result', timestamp: ASKED, result: { callId: id } }) as unknown as TranscriptEvent;

/** The daemon as part a touches it: a real in-memory state, the question watch's timer captured to be run by hand. */
function daemon(options: {
  files: Map<string, unknown>;
  asks: ReturnType<typeof fakeAsks>;
  events: { current: readonly TranscriptEvent[] };
  /** The native id of the conversation the ferret's transcript holds now (a replaced conversation has another). */
  conversation?: { current: string | undefined };
  /** Another Ferrets (a live form to type into, more than one ferret): the default has one Codex ferret. */
  ferrets?: unknown;
  /** The Mailbox the daemon sends an ordinary message through (the default one refuses every send). */
  mailbox?: FakeMailbox;
  /** The ferret's state folders (the answer ledger lives there): shared by two boots of one machine, a restart keeps them. */
  ports?: ReturnType<typeof memoryStatePort>;
}) {
  const { files, asks } = options;
  const key = (file: { path: string }, name?: string) => file.path.replace('*', name ?? '');
  const state = {
    // The answer ledger's lines and the rest of the state port are the real in-memory ones; the files are this map.
    ...(options.ports ?? memoryStatePort(CONVERSATION_STATE)),
    read: async (file: { path: string }, name?: string) => ({ ok: true, value: files.get(key(file, name)) }),
    write: async (file: { path: string }, value: unknown, name?: string) => void files.set(key(file, name), value),
    remove: async (file: { path: string }, name?: string) => void files.delete(key(file, name)),
  };
  const timers: (() => void)[] = [];
  const published: string[] = [];
  const warned: string[] = [];
  const kernel = {
    state,
    clock: {
      now: () => '2026-11-14T01:00:10.000Z',
      nowMs: () => 0,
      sleep: async () => undefined,
      every: () => () => undefined,
      after: (ms: number, run: () => void) => {
        // The words owed beside a pick go on the next turn of the loop, outside the apply that owes them.
        if (ms === 0) {
          setTimeout(run, 0);
          return () => undefined;
        }
        // Only the question watch's own cadence: the send tracker and others keep their timers to themselves.
        if (ms !== QUESTION_WATCH_MS) return () => undefined;
        timers.push(run);
        return () => undefined;
      },
    },
    events: { publish: async (event: { name?: string }) => void published.push(String(event.name)) },
    ids: { mint: () => 'id' },
    log: { info: () => undefined, warn: (line: string) => void warned.push(line) },
  } as never;
  const half = buildConversationA({
    mailbox: options.mailbox ?? new FakeMailbox(),
    kernel,
    ferrets: (options.ferrets ?? {
      get: async () => ({ id: 'cody', state: 'working' }),
      list: async () => [{ id: 'cody', harness: 'codex', state: 'working' }],
    }) as never,
    asks: asks.api,
    hooks: {
      observe: () => undefined,
      transform: async (_hook: unknown, value: unknown) => ({ ok: true, value }),
    } as never,
    gate: CLOSED,
    questionEvents: async () => options.events.current,
    questionConversation: async () => options.conversation?.current,
  });
  /** One 2 s tick of the question watch (the Agenda's reconcile, then a look), run to the end. */
  const tick = async (): Promise<void> => {
    const run = timers.shift();
    run?.();
    for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
  };
  return { half, tick, published, warned, stored: () => files.get('cody/question.json') };
}

const world = () => {
  const files = new Map<string, unknown>();
  const asks = fakeAsks();
  const events = { current: [] as readonly TranscriptEvent[] };
  const conversation = { current: 'conv-a' as string | undefined };
  const ports = memoryStatePort(CONVERSATION_STATE);
  return { files, asks, events, conversation, ports, boot: () => daemon({ files, asks, events, conversation, ports }) };
};

describe('a stored question reaches the Agenda as one Asks obligation', () => {
  test('a Codex question becomes exactly one item, however many looks, and its ref is the stored question', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    await d.tick();
    await d.tick();
    expect(w.asks.open()).toHaveLength(1);
    const [item] = w.asks.open();
    expect(item?.full).toMatchObject({
      type: 'form',
      from: 'cody',
      title: 'Which mode?',
      raisedBy: 'daemon',
      about: { kind: 'ferret', ref: 'cody' },
      raiseKey: 'conversation.question:cody:call_1',
    });
    expect(item?.entry).toBe('cody:call_1');
    expect(published(d)).toContain('conversation.question-asked');
  });

  test("the card is a form of the question's own fields, which the board takes", async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    expect(w.asks.inputOf('cody:call_1')).toMatchObject({
      kind: 'form',
      fields: [
        {
          id: '1',
          type: 'one',
          name: 'Mode',
          label: 'Which mode?',
          options: [{ label: 'Fast' }, { label: 'Slow' }],
        },
      ],
    });
  });

  test("the numbered lines the card's own fields make are read back by the answer reader, whatever the question's names", async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    const card = w.asks.inputOf('cody:call_1') as { fields: Parameters<typeof formWords>[0] };
    const stored = d.stored() as Question;
    const words = formWords(card.fields, [{ id: '1', picked: 'Slow' }]);
    expect(agendaAnswers(stored, { text: words })).toEqual({
      ok: true,
      answers: [{ kind: 'selection', labels: ['Slow'] }],
    });
    expect(agendaAnswers(stored, { text: `${words}\n\nbut a calmer one` })).toEqual({
      ok: true,
      answers: [{ kind: 'selection', labels: ['Slow'] }],
      followedBy: 'but a calmer one',
    });
  });

  test('a question the board refuses is said once and never tried again, not every two seconds', async () => {
    const w = world();
    const d = w.boot();
    w.asks.fail.refuse = { message: 'a form needs at least one field (--field)', code: 'invalid' };
    w.events.current = [callEvent('call_1')];
    for (let i = 0; i < 6; i += 1) await d.tick();
    const attempts = w.asks.fail.attempts;
    for (let i = 0; i < 6; i += 1) await d.tick();
    expect(w.asks.fail.attempts).toBe(attempts);
    expect(attempts).toBeLessThanOrEqual(2);
    expect(d.warned.filter(line => line.includes('will not try again'))).toHaveLength(1);
    expect(d.warned.some(line => line.includes('could not reconcile'))).toBe(false);
  });

  test('a full agenda is said once and asked again when the board changes, not dropped and not every two seconds', async () => {
    const w = world();
    const d = w.boot();
    w.asks.fail.refuse = { message: 'this session already has 20 unresolved items', code: 'full' };
    w.events.current = [callEvent('call_1')];
    for (let i = 0; i < 6; i += 1) await d.tick();
    const attempts = w.asks.fail.attempts;
    for (let i = 0; i < 6; i += 1) await d.tick();
    expect(w.asks.fail.attempts).toBe(attempts);
    expect(w.asks.open()).toHaveLength(0);
    expect(d.warned.filter(line => line.includes('when the agenda has room'))).toHaveLength(1);
    // The board changes but is still full: asked again, and no second line.
    await d.half.onAnswered({ ask: 'A1' });
    expect(d.warned.filter(line => line.includes('when the agenda has room'))).toHaveLength(1);
    // A slot frees: the next answer raises the card, and nothing asks again after that.
    w.asks.fail.refuse = undefined;
    await d.half.onAnswered({ ask: 'A1' });
    expect(w.asks.open().map(item => item.entry)).toEqual(['cody:call_1']);
    const raised = w.asks.fail.attempts;
    await d.half.onAnswered({ ask: 'A1' });
    await d.tick();
    expect(w.asks.fail.attempts).toBe(raised);
    expect(w.asks.items()).toHaveLength(1);
  });

  test('a card the board refused for now is asked again on a slow timer, with no answer needed, and the timer is bounded', async () => {
    const w = world();
    const d = w.boot();
    w.asks.fail.refuse = { message: 'this session already has 20 unresolved items', code: 'full' };
    w.events.current = [callEvent('call_1')];
    await d.tick();
    const first = w.asks.fail.attempts;
    // Room is made on the board (a dismissal raises no answer event): the slow timer finds it within a minute.
    w.asks.fail.refuse = undefined;
    for (let i = 0; i < 29; i += 1) await d.tick();
    expect(w.asks.open()).toHaveLength(0);
    await d.tick();
    expect(w.asks.open().map(item => item.entry)).toEqual(['cody:call_1']);
    expect(w.asks.fail.attempts).toBeGreaterThan(first);
  });

  test('a question with no option to pick is an open question, still a card (a form has one reply box)', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [
      {
        kind: 'tool-call',
        timestamp: ASKED,
        call: {
          id: 'call_9',
          name: 'request_user_input',
          input: {},
          questions: [
            { header: 'A', question: 'Why?', multiple: false, options: [] },
            { header: 'B', question: 'And why not?', multiple: false, options: [] },
          ],
        },
      } as unknown as TranscriptEvent,
    ];
    await d.tick();
    expect(w.asks.open().map(item => item.full.type)).toEqual(['reply']);
    expect(w.asks.inputOf('cody:call_1')).not.toHaveProperty('fields');
  });

  test('its answer (the transcript carries the result) resolves that exact item as answered', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    w.events.current = [callEvent('call_1'), resultEvent('call_1')];
    await d.tick();
    expect(w.asks.open()).toHaveLength(0);
    expect(w.asks.items().map(item => [item.entry, item.state, item.reason])).toEqual([
      ['cody:call_1', 'closed', 'answered'],
    ]);
    expect(d.stored()).toBeUndefined();
    // Nothing raises it again.
    await d.tick();
    expect(w.asks.items()).toHaveLength(1);
  });

  test('a newer question resolves the older item and raises its own', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    w.events.current = [callEvent('call_1'), resultEvent('call_1'), callEvent('call_2', 'Which colour?')];
    await d.tick();
    expect(w.asks.items().map(item => [item.entry, item.state])).toEqual([
      ['cody:call_1', 'closed'],
      ['cody:call_2', 'open'],
    ]);
  });

  test('a short tail without the call, in the SAME conversation, leaves the card open (a bounded tail proves nothing)', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    w.events.current = [resultEvent('call_unrelated')];
    await d.tick();
    await d.tick();
    expect(w.asks.open()).toHaveLength(1);
    expect(d.stored()).toBeDefined();
  });

  test('a conversation that changed under a stored question (another native id) closes the card (D-02)', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    expect(w.asks.open()).toHaveLength(1);
    // A new conversation: the ferret's transcript is another file, whose short history lacks the call that was asked.
    w.events.current = [resultEvent('call_unrelated')];
    w.conversation.current = 'conv-b';
    await d.tick();
    expect(w.asks.items().map(item => [item.entry, item.state, item.reason])).toEqual([
      ['cody:call_1', 'closed', 'answered'],
    ]);
    expect(d.stored()).toBeUndefined();
  });

  test('a withdrawal (the ferret stopped) resolves the item as withdrawn', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    expect(w.asks.open()).toHaveLength(1);
    await d.half.withdrawQuestion('cody');
    expect(w.asks.items().map(item => [item.state, item.reason])).toEqual([['closed', 'withdrawn']]);
    expect(d.stored()).toBeUndefined();
  });

  test('a restart reconciles: no duplicate for the item already on the Agenda', async () => {
    const w = world();
    const first = w.boot();
    w.events.current = [callEvent('call_1')];
    await first.tick();
    expect(w.asks.items()).toHaveLength(1);
    // The daemon restarts over the same files and the same Asks.
    const second = w.boot();
    await second.tick();
    await second.tick();
    expect(w.asks.items()).toHaveLength(1);
    expect(w.asks.open()).toHaveLength(1);
  });

  test('a restart raises the card of a stored question whose raise never happened (a crash after the store)', async () => {
    const w = world();
    w.files.set('cody/question.json', {
      format: 1,
      toolUseId: 'call_9',
      text: 'Which mode?',
      options: [{ label: 'Fast' }, { label: 'Slow' }],
      multiple: false,
      askedAt: ASKED,
    });
    w.events.current = [callEvent('call_9')];
    const d = w.boot();
    await d.tick();
    expect(w.asks.open().map(item => item.entry)).toEqual(['cody:call_9']);
  });

  test('a restart closes the card of a question that is no longer stored (a crash between the clear and the close)', async () => {
    const w = world();
    const first = w.boot();
    w.events.current = [callEvent('call_1')];
    await first.tick();
    w.files.delete('cody/question.json');
    w.events.current = [];
    const second = w.boot();
    await second.tick();
    expect(w.asks.open()).toHaveLength(0);
    expect(w.asks.items().map(item => item.reason)).toEqual(['withdrawn']);
  });

  test('an Asks failure never fails the question: the card is owed and raised on a later tick', async () => {
    const w = world();
    const d = w.boot();
    w.asks.fail.raise = 2;
    w.events.current = [callEvent('call_1')];
    await d.tick();
    // The question itself is stored and announced whatever Asks did.
    expect(d.stored()).toBeDefined();
    expect(w.asks.open()).toHaveLength(0);
    await d.tick();
    await d.tick();
    expect(w.asks.open().map(item => item.entry)).toEqual(['cody:call_1']);
  });

  test('a close that failed is owed too: the card does not stay open forever', async () => {
    const w = world();
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    w.asks.fail.close = 1;
    w.events.current = [callEvent('call_1'), resultEvent('call_1')];
    await d.tick();
    expect(w.asks.open()).toHaveLength(1);
    await d.tick();
    expect(w.asks.open()).toHaveLength(0);
  });
});

/**
 * The owner's answer on the Agenda reaches the ferret (the registered source's `apply`): typed into the ferret's own
 * question form through the real answer path, over a scripted pane. The card is the Agenda's to resolve afterwards.
 */
const RULE = '─'.repeat(40);
const FORM = {
  format: 1,
  toolUseId: 't1',
  text: 'Deploy?',
  options: [{ label: 'Yes' }, { label: 'No' }, { label: 'Other' }],
  multiple: false,
  askedAt: '2026-11-14T00:59:00.000Z',
  transcript: '/transcripts/cody.jsonl',
};

/** One ferret's pane: the form redraws as keys land, and Enter finishes it. */
class Pane {
  readonly keys: string[] = [];
  readonly pastes: string[] = [];
  private mode: 'form' | 'ready' = 'form';
  private cursor = 0;
  private frame() {
    const visible =
      this.mode === 'ready'
        ? '> '
        : [
            RULE,
            'Deploy?',
            '',
            ...['Yes', 'No', 'Other'].map((row, index) => `${index === this.cursor ? '❯' : ' '} ${index + 1}. ${row}`),
            RULE,
            '  4. Chat about this',
          ].join('\n');
    return {
      alive: true,
      dead: false,
      promptReady: this.mode === 'ready',
      activeWork: false,
      visible,
      history: visible,
    };
  }
  readonly harness = {
    form: {
      capture: async () => ({ ok: true, value: this.frame() }),
      key: async (key: string) => {
        this.keys.push(key);
        if (key === 'Down') this.cursor += 1;
        if (key === 'Up') this.cursor -= 1;
        if (key === 'Enter') this.mode = 'ready';
        return { ok: true, value: undefined };
      },
      paste: async (text: string) => {
        this.pastes.push(text);
        return { ok: true, value: undefined };
      },
    },
    transcript: { read: async () => [{ tools: { results: [] } }] },
  };
}

const ferretsOf = (panes: Record<string, Pane | undefined>) => ({
  get: async (id: string) => ({ id, state: 'idle', harness: 'claude-code' }),
  list: async () => Object.keys(panes).map(id => ({ id, harness: 'claude-code', state: 'idle' })),
  harness: async (id: string) => panes[id]?.harness,
});

const answerOn = (entry: string, values: Record<string, string | string[]>, text?: string): ApplyingAnswer => ({
  answerId: 'an_0123456789abcdef01234567' as ApplyingAnswer['answerId'],
  ask: 'A1' as AskId,
  by: 'host',
  at: ASKED,
  raiseKey: `conversation.question:${entry}`,
  answer: { effect: 'clarify', ...(text === undefined ? {} : { text }), values },
});

describe("an answer on the Agenda is typed into the ferret's own question form", () => {
  test('the chosen option reaches the waiting form, and the card is left for the Agenda to resolve', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await d.tick();
    expect(w.asks.open().map(item => item.entry)).toEqual(['cody:t1']);

    const applied = await d.half.applyQuestionAnswer(answerOn('cody:t1', { '1': 'No' }));

    expect(applied).toBe('applied');
    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(d.stored()).toBeUndefined();
    // The drive did not close the card: the Agenda records the answer and resolves it.
    expect(w.asks.open()).toHaveLength(1);
  });

  /** A Mailbox that records each send and answers it as the test says: a refusal, or taken. */
  const recordingMailbox = (answers: ('refused' | 'taken')[], gate?: Promise<void>) => {
    const sends: { ferret: string; caller: unknown; request: { message: string; sendId?: string } }[] = [];
    const mailbox = Object.assign(new FakeMailbox(), {
      send: async (ferret: string, caller: unknown, request: { message: string; sendId?: string }) => {
        await gate;
        sends.push({ ferret, caller, request });
        const next = answers.length > 1 ? answers.shift() : answers[0];
        return next === 'refused'
          ? { ok: false, error: { code: 'unavailable', message: 'the queue is busy' } }
          : { ok: true, value: { ferret, disposition: 'queued' } };
      },
    }) as unknown as FakeMailbox;
    return { mailbox, sends };
  };
  const wordsText = () =>
    `${formWords([{ id: '1', type: 'text', label: 'Deploy?' }] as never, [{ id: '1', picked: 'No' }])}\n\nbut only on the inside`;
  const wordsAnswer = (by = 'host') => {
    const text = wordsText();
    return { ...answerOn('cody:t1', {}, text), by, answer: { effect: 'clarify' as const, text } };
  };
  const sleep = async () => await Bun.sleep(15);

  test('a pick with words: the pick goes through the form, the words go after the apply, once, under an id made from the answer', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    // The send waits until the apply has returned: a send awaited INSIDE the apply (the board is mid-mutation there) would never finish.
    const { mailbox, sends } = recordingMailbox(['taken'], gate);
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }), mailbox });
    w.files.set('cody/question.json', FORM);
    const answer = wordsAnswer();

    expect(await d.half.applyQuestionAnswer(answer)).toBe('applied');
    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(pane.pastes).toEqual([]);
    expect(sends).toHaveLength(0);
    release();
    await sleep();
    expect(sends).toHaveLength(1);
    expect(sends[0]?.request).toEqual({ message: 'but only on the inside', sendId: `agenda-words:${answer.answerId}` });
    expect(sends[0]?.ferret).toBe('cody');
    // Taken: the next looks send nothing more.
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(1);
  });

  /** The ferret's answer ledger as the file holds it: one receipt per line, the last line of a request id counts. */
  const ledger = async (w: ReturnType<typeof world>) => {
    const latest = new Map<string, { outcome: string; words?: { text: string; sendId: string } }>();
    for await (const line of w.ports.lines<unknown>(ANSWERS_STATE, 'cody')) {
      const record = line as { requestId: string; outcome: string; words?: { text: string; sendId: string } };
      latest.set(record.requestId, record);
    }
    return latest;
  };
  const owe = async (w: ReturnType<typeof world>, outcome: string, extra: Record<string, unknown> = {}, by = 'host') =>
    await w.ports.append<unknown>(
      ANSWERS_STATE,
      {
        requestId: 'agenda:a9',
        toolUseId: 't1',
        fingerprint: 'f',
        acceptedAt: ASKED,
        outcome,
        ...extra,
        words: { by, text: 'but only on the inside', sendId: 'agenda-words:a9' },
      } as never,
      'cody',
    );

  test('words owed over a restart: the send was refused, a new daemon over the same home sends them once, then the end mark stands', async () => {
    const refusing = recordingMailbox(['refused']);
    const w = world();
    const first = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox: refusing.mailbox });
    w.files.set('cody/question.json', FORM);
    const answer = wordsAnswer();
    expect(await first.half.applyQuestionAnswer(answer)).toBe('applied');
    await sleep();
    expect(refusing.sends).toHaveLength(1);
    // The pick's own receipt holds the words, confirmed: this is what a restart finds.
    expect([...(await ledger(w)).values()].filter(record => record.words !== undefined)).toMatchObject([
      { outcome: 'confirmed' },
    ]);

    // The daemon restarts (an update): nothing in memory, the same home.
    const taking = recordingMailbox(['taken']);
    const second = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox: taking.mailbox });
    await second.tick();
    await sleep();
    expect(taking.sends).toHaveLength(1);
    expect(taking.sends[0]?.request).toEqual({
      message: 'but only on the inside',
      sendId: `agenda-words:${answer.answerId}`,
    });
    expect(refusing.sends[0]?.request.sendId).toBe(taking.sends[0]?.request.sendId);
    // The end mark: the same receipt without the words. A third boot, and the looks after, send nothing.
    expect([...(await ledger(w)).values()].filter(record => record.words !== undefined)).toEqual([]);
    const third = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox: taking.mailbox });
    await third.tick();
    await second.tick();
    await sleep();
    expect(taking.sends).toHaveLength(1);
  });

  test('the same answer replayed after a restart (the pick landed, the store did not write): the words arrive once', async () => {
    const refusing = recordingMailbox(['refused']);
    const w = world();
    const first = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox: refusing.mailbox });
    w.files.set('cody/question.json', FORM);
    const answer = wordsAnswer();
    expect(await first.half.applyQuestionAnswer(answer)).toBe('applied');

    const taking = recordingMailbox(['taken']);
    const second = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox: taking.mailbox });
    // The question is gone from the form; the receipt says the answer landed: applied, and the words are the receipt's to send.
    expect(await second.half.applyQuestionAnswer(answer)).toBe('applied');
    await second.tick();
    await sleep();
    expect(taking.sends).toHaveLength(1);
    await second.tick();
    await sleep();
    expect(taking.sends).toHaveLength(1);
  });

  test('a pick that was refused sends no words, and the receipt is closed at the next look', async () => {
    const { mailbox, sends } = recordingMailbox(['taken']);
    const w = world();
    const first = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    w.files.set('cody/question.json', FORM);
    // The ledger holds a pick that was refused before any key: its words are never sent.
    await owe(w, 'withdrawn');
    const second = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    await second.tick();
    await first.tick();
    await sleep();
    expect(sends).toHaveLength(0);
    expect([...(await ledger(w)).values()].filter(record => record.words !== undefined)).toEqual([]);
  });

  test('ten looks with nothing owed read the receipts of each ferret once, not at every look', async () => {
    const { mailbox } = recordingMailbox(['taken']);
    const w = world();
    let reads = 0;
    const lines = w.ports.lines.bind(w.ports);
    w.ports.lines = ((file: { name: string }, name?: string) => {
      if (file.name === ANSWERS_STATE.name) reads += 1;
      return lines(file as never, name);
    }) as never;
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    for (let i = 0; i < 10; i += 1) await d.tick();
    expect(reads).toBe(1);
  });

  test('a read that failed after boot is tried again, a read that worked is not', async () => {
    const { mailbox, sends } = recordingMailbox(['taken']);
    const w = world();
    await owe(w, 'confirmed');
    let fail = true;
    let reads = 0;
    const lines = w.ports.lines.bind(w.ports);
    w.ports.lines = ((file: { name: string }, name?: string) => {
      if (file.name === ANSWERS_STATE.name) {
        reads += 1;
        if (fail) throw new Error('the disk said no');
      }
      return lines(file as never, name);
    }) as never;
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    await d.tick();
    await sleep();
    // A failed read is not an empty one: nothing was sent, and nothing is lost.
    expect(sends).toHaveLength(0);
    fail = false;
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(1);
    const after = reads;
    for (let i = 0; i < 5; i += 1) await d.tick();
    expect(reads).toBe(after);
  });

  test('the notice could not be raised: the words stay on the receipt and the next look makes it, once, then they are closed', async () => {
    const { mailbox, sends } = recordingMailbox(['taken']);
    const w = world();
    await owe(w, 'accepted', { resolution: 'quarantined' });
    w.asks.fail.refuse = { message: 'the board is starting', code: 'invalid' };
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    await d.tick();
    await sleep();
    expect(w.asks.open().filter(item => item.key.startsWith('conversation.words:'))).toHaveLength(0);
    expect([...(await ledger(w)).values()].filter(record => record.words !== undefined)).toHaveLength(1);
    w.asks.fail.refuse = undefined;
    await d.tick();
    await d.tick();
    await sleep();
    expect(w.asks.open().filter(item => item.key.startsWith('conversation.words:'))).toHaveLength(1);
    expect([...(await ledger(w)).values()].filter(record => record.words !== undefined)).toEqual([]);
    expect(sends).toHaveLength(0);
  });

  test('a pick that nobody can say landed says so in its notice; one that went in and lost its words says that', async () => {
    const whys: string[] = [];
    for (const resolution of ['quarantined', 'acknowledged']) {
      const { mailbox } = recordingMailbox(['taken']);
      const w = world();
      await owe(w, 'accepted', { resolution });
      const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
      await d.tick();
      await sleep();
      whys.push(JSON.stringify(w.asks.open().filter(item => item.key.startsWith('conversation.words:'))[0]?.full));
    }
    for (const why of whys) {
      expect(why).toContain('Nobody can say whether your answer arrived');
      expect(why).not.toContain('Your answer went in');
    }
  });

  test('the end mark is written inside the ferret’s queue and only over what was seen: a pick given again under the same id is not taken back', async () => {
    const { mailbox, sends } = recordingMailbox(['taken']);
    const w = world();
    await owe(w, 'withdrawn');
    let reads = 0;
    const lines = w.ports.lines.bind(w.ports);
    w.ports.lines = ((file: { name: string }, name?: string) => {
      if (file.name === ANSWERS_STATE.name) {
        reads += 1;
        // The third read is the end mark's own look: the same id has just been accepted anew, with its words.
        if (reads === 3) void owe(w, 'accepted');
      }
      return lines(file as never, name);
    }) as never;
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    await d.tick();
    await sleep();
    const latest = [...(await ledger(w)).values()];
    expect(latest).toMatchObject([{ outcome: 'accepted', words: { sendId: 'agenda-words:a9' } }]);
    expect(sends).toHaveLength(0);
    // The pick given again goes through: its receipt reads confirmed, and the next look sends the words, once.
    await owe(w, 'confirmed');
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(1);
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(1);
  });

  test('a registry that is not whole at the first look is asked again: the words of a ferret that came later arrive once', async () => {
    const { mailbox, sends } = recordingMailbox(['taken']);
    const w = world();
    await owe(w, 'confirmed');
    let whole = false;
    const roster = {
      ...ferretsOf({ cody: new Pane() }),
      list: async () => (whole ? [{ id: 'cody', harness: 'claude-code', state: 'idle' }] : []),
      rosterComplete: async () => whole,
    };
    const d = daemon({ ...w, ferrets: roster, mailbox });
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(0);
    whole = true;
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(1);
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(1);
  });

  test('a pick that is not settled yet waits with its words, and they go once it is confirmed', async () => {
    const { mailbox, sends } = recordingMailbox(['taken']);
    const w = world();
    await owe(w, 'accepted');
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    await d.tick();
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(0);
    expect(w.asks.open().filter(item => item.key.startsWith('conversation.words:'))).toHaveLength(0);
    await owe(w, 'confirmed');
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(1);
  });

  test('nobody knows whether the pick landed (quarantined, or cleared by a person): nothing is sent, the owner is told once for his own words, a lead’s go to the log', async () => {
    for (const [by, notices, resolution] of [
      ['host', 1, 'quarantined'],
      ['rex', 0, 'quarantined'],
      ['host', 1, 'acknowledged'],
      ['rex', 0, 'acknowledged'],
    ] as const) {
      const { mailbox, sends } = recordingMailbox(['taken']);
      const w = world();
      await owe(w, 'accepted', { resolution }, by);
      const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
      await d.tick();
      await d.tick();
      await sleep();
      expect(sends).toHaveLength(0);
      expect(w.asks.open().filter(item => item.key.startsWith('conversation.words:'))).toHaveLength(notices);
      expect([...(await ledger(w)).values()].filter(record => record.words !== undefined)).toEqual([]);
    }
  });

  test('whose words: the owner and a device send as the owner, a lead sends under its own name', async () => {
    for (const [by, caller] of [
      ['host', { kind: 'owner', feature: 'questions' }],
      ['device:phone', { kind: 'owner', feature: 'questions' }],
      ['rex', { kind: 'ferret', ferret: 'rex' }],
    ] as const) {
      const { mailbox, sends } = recordingMailbox(['taken']);
      const w = world();
      const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
      w.files.set('cody/question.json', FORM);
      expect(await d.half.applyQuestionAnswer(wordsAnswer(by))).toBe('applied');
      await sleep();
      expect(sends.map(each => each.caller)).toEqual([caller]);
    }
  });

  test('a refused send is tried again at the next looks with the same id, until the queue takes it', async () => {
    const { mailbox, sends } = recordingMailbox(['refused', 'refused', 'taken']);
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: new Pane() }), mailbox });
    w.files.set('cody/question.json', FORM);
    const answer = wordsAnswer();

    expect(await d.half.applyQuestionAnswer(answer)).toBe('applied');
    await sleep();
    expect(sends).toHaveLength(1);
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(2);
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(3);
    expect(new Set(sends.map(each => each.request.sendId))).toEqual(new Set([`agenda-words:${answer.answerId}`]));
    await d.tick();
    await sleep();
    expect(sends).toHaveLength(3);
    expect(w.asks.open().filter(item => item.key.startsWith('conversation.words:'))).toHaveLength(0);
  });

  test('words a lead wrote that can never be sent are not said to the owner: they are not his, the log is enough', async () => {
    const { mailbox } = recordingMailbox(['refused']);
    const w = world();
    const live = ferretsOf({ cody: new Pane() });
    let gone = false;
    const d = daemon({
      ...w,
      ferrets: { ...live, get: async (id: string) => (gone ? undefined : await live.get(id)) },
      mailbox,
    });
    w.files.set('cody/question.json', FORM);

    expect(await d.half.applyQuestionAnswer(wordsAnswer('rex'))).toBe('applied');
    gone = true;
    await sleep();
    await d.tick();
    await sleep();
    await d.tick();
    await sleep();
    expect(w.asks.open().filter(item => item.key.startsWith('conversation.words:'))).toHaveLength(0);
  });

  test('words whose ferret is gone are said on the Agenda, in sight where they were written, once', async () => {
    const { mailbox, sends } = recordingMailbox(['refused']);
    const w = world();
    const live = ferretsOf({ cody: new Pane() });
    let gone = false;
    const d = daemon({
      ...w,
      ferrets: { ...live, get: async (id: string) => (gone ? undefined : await live.get(id)) },
      mailbox,
    });
    w.files.set('cody/question.json', FORM);

    expect(await d.half.applyQuestionAnswer(wordsAnswer())).toBe('applied');
    gone = true;
    await sleep();
    await d.tick();
    await sleep();
    await d.tick();
    await sleep();
    const said = w.asks.open().filter(item => item.key.startsWith('conversation.words:'));
    expect(said).toHaveLength(1);
    expect(said[0]?.full).toMatchObject({ title: expect.stringContaining('Your words did not reach') });
    expect(sends.length).toBeGreaterThanOrEqual(1);
  });

  test('words beside a pick are not sent when the form did not go: neither goes and the card keeps both', async () => {
    const { mailbox, sends } = recordingMailbox(['taken']);
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: undefined }), mailbox });
    w.files.set('cody/question.json', FORM);

    const applied = await d.half.applyQuestionAnswer(wordsAnswer());
    await sleep();

    expect(applied).toEqual({ refused: expect.stringContaining('the question stays open') });
    expect(sends).toEqual([]);
    expect(d.stored()).toBeDefined();
  });

  test('a pick-many answer that arrives as a list is typed as its picks joined, at this edge only', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);

    expect(await d.half.applyQuestionAnswer(answerOn('cody:t1', { '1': ['No'] }))).toBe('applied');
    expect(pane.keys).toEqual(['Down', 'Enter']);
  });

  test('a typed reply with no values at all is still the words of the form', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    const { values: _none, ...bare } = answerOn('cody:t1', {}, 'No').answer;

    expect(await d.half.applyQuestionAnswer({ ...answerOn('cody:t1', {}, 'No'), answer: bare })).toBe('applied');
  });

  test("an answer to another ferret's question with the same tool id reaches that ferret only", async () => {
    const cody = new Pane();
    const rex = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody, rex }) });
    w.files.set('cody/question.json', FORM);
    w.files.set('rex/question.json', FORM);

    const applied = await d.half.applyQuestionAnswer(answerOn('rex:t1', { '1': 'Other' }));

    expect(applied).toBe('applied');
    expect(rex.keys).toEqual(['Down', 'Down', 'Enter']);
    expect(cody.keys).toEqual([]);
    expect(w.files.get('cody/question.json')).toBeDefined();
  });

  test('a failed delivery refuses in words, types nothing wrong and leaves the question to answer again', async () => {
    const w = world();
    // A ferret whose harness has no form to type into.
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: undefined }) });
    w.files.set('cody/question.json', FORM);

    const applied = await d.half.applyQuestionAnswer(answerOn('cody:t1', { '1': 'No' }));

    expect(applied).toEqual({ refused: expect.stringContaining('the question stays open') });
    expect(d.stored()).toBeDefined();
  });

  test('a question that no longer waits is refused, and nothing is typed', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', { ...FORM, toolUseId: 't2' });

    const applied = await d.half.applyQuestionAnswer(answerOn('cody:t1', { '1': 'No' }));

    expect(applied).toEqual({ refused: expect.stringContaining('not waiting any more') });
    expect(pane.keys).toEqual([]);
  });
});

/** The events the daemon published, by name (a placeholder that keeps the assertion readable). */
const published = (d: { published: string[] }): string[] => d.published;

describe('a ferret parked on a permission prompt reaches the Agenda on the same watch tick', () => {
  const parkedOn = { current: undefined as unknown };
  const listing = {
    current: async (): Promise<unknown[]> => [{ id: 'cody', name: 'Cody', harness: 'claude', state: 'idle' }],
  };
  const withPrompt = () => {
    listing.current = async () => [{ id: 'cody', name: 'Cody', harness: 'claude', state: 'idle' }];
    const w = world();
    const ferrets = {
      get: async () => ({ id: 'cody', state: 'working' }),
      list: async () => listing.current(),
      prompt: async () => parkedOn.current,
    };
    return { w, d: daemon({ files: w.files, asks: w.asks, events: w.events, ferrets }) };
  };

  test('one card is raised for the prompt, however many ticks, and it is closed when the pane moves on', async () => {
    const { w, d } = withPrompt();
    parkedOn.current = {
      turnState: 'needs-input',
      turnStateAt: '2020-01-01T00:00:00.000Z',
      permissionRequest: { id: '0123456789abcdef', tool: 'Bash', what: 'ls', question: 'Proceed?' },
    };
    await d.tick();
    await d.tick();
    expect(w.asks.open()).toHaveLength(1);
    expect(w.asks.open()[0]?.full).toMatchObject({
      type: 'task',
      from: 'cody',
      title: 'Cody is waiting for permission',
      why: 'It cannot go on until it gets an answer.',
      context: 'Permission: Bash ls. Proceed?',
      urgency: 2,
    });

    parkedOn.current = { turnState: 'working' };
    await d.tick();
    expect(w.asks.open()).toHaveLength(0);
    expect(w.asks.items()[0]).toMatchObject({ state: 'closed', reason: 'withdrawn' });
  });

  test('an Asks that cannot take the card is said once, not on every tick, and the watch goes on', async () => {
    const { w, d } = withPrompt();
    parkedOn.current = {
      turnState: 'needs-input',
      turnStateAt: '2020-01-01T00:00:00.000Z',
      permissionRequest: { id: '0123456789abcdef', tool: 'Bash', what: 'ls', question: 'Proceed?' },
    };
    w.asks.api.raise = async () => {
      throw new Error('asks is unavailable');
    };
    await d.tick();
    await d.tick();
    expect(d.warned.filter(line => line.includes('could not follow the prompt of cody'))).toHaveLength(1);
  });

  test('a ferret list that cannot be read is said once, not on every tick, and the watch goes on', async () => {
    const { d } = withPrompt();
    listing.current = async () => {
      throw new Error('ferrets is unavailable');
    };
    await d.tick();
    await d.tick();
    expect(d.warned.filter(line => line.includes('could not list the ferrets for their prompts'))).toHaveLength(1);
    listing.current = async () => [];
    await d.tick();
    listing.current = async () => {
      throw new Error('ferrets is unavailable');
    };
    await d.tick();
    expect(d.warned.filter(line => line.includes('could not list the ferrets for their prompts'))).toHaveLength(2);
  });
});

/**
 * A question replaced WHILE the owner's Agenda answer is being typed into the old one (review MUST 2, D-03), over the
 * store that runs `apply` before it marks an ask answered: the watch must not close the old card mid-answer (the store
 * resolves it on success), but when the pane then rejects the old answer the store leaves the card open, and nothing else
 * would ever close it: both cards would stay.
 */
describe('a question replaced during an Agenda answer, over the store that runs apply first', () => {
  async function boot(paneRejects: boolean) {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    // The pane takes the first answer's arrow, then the replacement lands before Enter is typed.
    const typed = pane.harness.form.key;
    pane.harness.form.key = async (key: string) => {
      if (key !== 'Enter') return await typed(key);
      w.events.current = [callEvent('t2', 'Which colour?')];
      await d.tick();
      return paneRejects
        ? { ok: false, value: undefined, error: { refused: 'not_ready', why: 'busy' } }
        : await typed(key);
    };
    w.files.set('cody/question.json', FORM);
    await d.tick();
    return { w, d };
  }
  const entries = (w: ReturnType<typeof world>, state: 'open' | 'closed') =>
    w.asks
      .items()
      .filter(item => item.state === state)
      .map(item => item.entry)
      .sort();
  const answerOld = async (w: ReturnType<typeof world>) =>
    await w.asks.ownerAnswer(w.asks.items()[0]!.id, { effect: 'clarify', values: { '1': 'No' } }).then(
      () => 'answered' as const,
      (error: unknown) => (error as { code?: string }).code,
    );

  test('a rejected old answer leaves ONLY the replacement card open', async () => {
    const { w, d } = await boot(true);
    expect(entries(w, 'open')).toEqual(['cody:t1']);

    const response = await answerOld(w);
    for (let i = 0; i < 4; i += 1) await d.tick();

    expect(response).toBe('source_refused');
    expect(entries(w, 'open')).toEqual(['cody:t2']);
    expect(entries(w, 'closed')).toEqual(['cody:t1']);
  });

  test('an accepted old answer keeps its own receipt and opens the replacement', async () => {
    const { w, d } = await boot(false);

    const response = await answerOld(w);
    for (let i = 0; i < 4; i += 1) await d.tick();

    expect(response).toBe('answered');
    expect(entries(w, 'open')).toEqual(['cody:t2']);
    const [receipt] = (await w.asks.store.view('conversation').answers({ raiseKey: 'conversation.question:cody:t1' }))
      .rows;
    expect(receipt).toMatchObject({ answer: { effect: 'clarify' } });
  });
});

/**
 * EXACTLY ONCE (C4 acceptance): the owner's one answer is applied once, by its `answerId`, however often it is
 * delivered: the store's own `apply` and a later replay of the same answer (a retry, or the answers feed read again)
 * change the ferret's form once, and the replay is told it was applied, not that the question stopped waiting.
 */
describe('one Agenda answer is applied once, however often it is delivered', () => {
  test('the same answer applied twice types into the form once, and the replay is still "applied"', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await d.tick();
    const answer = answerOn('cody:t1', { '1': 'No' });

    expect(await d.half.applyQuestionAnswer(answer)).toBe('applied');
    expect(await d.half.applyQuestionAnswer(answer)).toBe('applied');

    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(d.stored()).toBeUndefined();
  });

  test('another answer to the question that has since been answered is refused, not applied', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await d.tick();
    await d.half.applyQuestionAnswer(answerOn('cody:t1', { '1': 'No' }));

    const other = {
      ...answerOn('cody:t1', { '1': 'Yes' }),
      answerId: 'an_aaaaaaaaaaaaaaaaaaaaaaaa' as ApplyingAnswer['answerId'],
    };
    expect(await d.half.applyQuestionAnswer(other)).toEqual({
      refused: expect.stringContaining('not waiting any more'),
    });
    expect(pane.keys).toEqual(['Down', 'Enter']);
  });

  test('through the store, the owner answering twice with one request id moves the form once and records one answer', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await d.tick();
    const [card] = w.asks.open();

    await w.asks.ownerAnswer(card!.id, { effect: 'clarify', values: { '1': 'No' } }, 'req-1');
    await w.asks.ownerAnswer(card!.id, { effect: 'clarify', values: { '1': 'No' } }, 'req-1');

    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(w.asks.store.answers).toHaveLength(1);
  });
});

describe('the answers feed: an answer the store committed without `apply` is typed after a restart, once', () => {
  test('answered while no source was registered → restart → the form is typed once, and a third boot types nothing more', async () => {
    const pane = new Pane();
    const w = world();
    const first = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await first.tick();
    const [card] = w.asks.open();
    // Conversation is off (or its source is not there): the store commits the answer without typing it anywhere.
    w.asks.store.view('conversation').registerSource({});
    await w.asks.ownerAnswer(card!.id, { effect: 'clarify', values: { '1': 'No' } }, 'req-off');
    expect(pane.keys).toEqual([]);
    expect(w.asks.store.answers).toHaveLength(1);

    // Conversation comes back: its first tick reads the answers feed and types the form.
    const second = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    await second.tick();
    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(second.stored()).toBeUndefined();

    // Another restart finds the cursor durable: nothing is typed a second time.
    const third = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    await third.tick();
    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(w.files.get('answer-cursor.json')).toMatchObject({ format: 1 });
  });

  test('the same answer through `apply` AND through the feed types the form once', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await d.tick();
    const [card] = w.asks.open();
    await w.asks.ownerAnswer(card!.id, { effect: 'clarify', values: { '1': 'No' } }, 'req-1');
    expect(pane.keys).toEqual(['Down', 'Enter']);

    // A restart reads the same answer from the feed, with a fresh cursor store: the durable receipt makes it a no-op.
    w.files.delete('answer-cursor.json');
    const restarted = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    await restarted.tick();
    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(w.files.get('answer-cursor.json')).toMatchObject({ format: 1 });
  });
});

describe('the answers feed lists EVERY owner act; only the ones that carry the owner’s words are typed', () => {
  test('an owner dismissal row in the feed types nothing, and the form is still waiting', async () => {
    const pane = new Pane();
    const w = world();
    const first = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await first.tick();
    const [card] = w.asks.open();
    // Conversation is off when the owner dismisses with a note: the dismissal is a row in the feed all the same.
    w.asks.store.view('conversation').registerSource({});
    await w.asks.ownerAnswer(card!.id, { effect: 'dismiss', text: 'answer in chat' }, 'req-dismiss');
    expect(w.asks.store.answers.map(row => row.answer.effect)).toEqual(['dismiss']);

    const second = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    await second.tick();

    expect(pane.keys).toEqual([]);
    expect(pane.pastes).toEqual([]);
    expect(second.stored()).toBeDefined();
  });

  test('an owner "done" with no text types nothing, through apply and through the feed', async () => {
    const pane = new Pane();
    const w = world();
    const d = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await d.tick();
    const [card] = w.asks.open();

    await w.asks.ownerAnswer(card!.id, { effect: 'done' }, 'req-done');
    expect(pane.keys).toEqual([]);

    w.files.delete('answer-cursor.json');
    const restarted = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    await restarted.tick();
    expect(pane.keys).toEqual([]);
    expect(restarted.stored()).toBeDefined();
  });

  test('more than one page of answers after the cursor are all read: the owed one behind them is typed', async () => {
    const pane = new Pane();
    const w = world();
    const first = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    w.files.set('cody/question.json', FORM);
    await first.tick();
    const [card] = w.asks.open();
    const conversation = w.asks.store.view('conversation');
    conversation.registerSource({});
    // 60 answers to other (long gone) questions come first; the owed answer is number 61, past Asks' page of 50.
    for (let n = 1; n <= 60; n += 1) {
      const ref = await conversation.raise(
        {
          kind: 'reply',
          title: `Old ${n}`,
          why: 'x',
          howToResolve: 'y',
          urgency: 2,
          about: { kind: 'ferret', ref: 'cody' },
          from: 'cody',
          raisedBy: 'daemon',
        },
        { requestId: `old-${n}`, raiseKey: `conversation.question:gone:t${n}` },
      );
      await w.asks.ownerAnswer(ref, { effect: 'clarify', values: { '1': 'x' } }, `req-old-${n}`);
    }
    await w.asks.ownerAnswer(card!.id, { effect: 'clarify', values: { '1': 'No' } }, 'req-owed');
    expect(w.asks.store.answers).toHaveLength(61);

    const second = daemon({ ...w, ferrets: ferretsOf({ cody: pane }) });
    await second.tick();

    expect(pane.keys).toEqual(['Down', 'Enter']);
    expect(second.stored()).toBeUndefined();
  });
});

describe('the Agenda reconcile only touches its own keys, and a failed pass backs off', () => {
  test("another raiser's open card keyed like a question is left alone, and the pass still raises the stored question", async () => {
    const w = world();
    const other = w.asks.store.view('someone-else');
    await other.raise(
      {
        kind: 'reply',
        title: 'Not ours',
        why: 'x',
        howToResolve: 'y',
        urgency: 2,
        about: { kind: 'ferret', ref: 'cody' },
        from: 'cody',
        raisedBy: 'daemon',
      },
      { requestId: 'other-1', raiseKey: 'question:cody:zzz' },
    );
    const d = w.boot();
    w.events.current = [callEvent('call_1')];
    await d.tick();
    expect(w.asks.open().map(item => item.key)).toContain('question:cody:zzz');
    expect(w.asks.open().map(item => item.key)).toContain('conversation.question:cody:call_1');
    expect(d.warned).toEqual([]);
  });
});
