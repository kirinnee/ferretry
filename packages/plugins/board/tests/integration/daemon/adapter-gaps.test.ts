import { describe, expect, test } from 'bun:test';
import type { AskAnswerV2, AskId, AskRow } from '@ferretry/core-asks/contract/v2';
import { ferretId, FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { AnswersFile, BoardProjectId } from '../../../contract/index.ts';
import { AnswerFeed, MAX_ANSWER_TRIES } from '../../../daemon/adapters/answer-feed.ts';
import { AsksTaskAskReader } from '../../../daemon/adapters/asks.ts';
import { ConversationMessages } from '../../../daemon/adapters/messages.ts';
import { type BoardFile, BoardFiles, BoardSwitchFiles } from '../../../daemon/adapters/projects/index.ts';
import { KernelAnswerLog } from '../../../daemon/adapters/store/answer-log.ts';
import { BoardSwitchUnavailableError } from '../../../daemon/lib/projects/index.ts';
import manifest from '../../../manifest.ts';

/**
 * The paths of the board's own adapters that the other suites reach only on the happy side: an answer given up on, a
 * record that fails, a damaged cursor, a send that throws, a board file that names another project, an agent's ask
 * about a task. Each runs the REAL adapter; only what sits behind it (Asks, Conversation, the state folder) is a fake.
 */

const stateFile = <T>(name: string): StateFileDef<string, T> =>
  manifest.data.state.find(candidate => candidate.name === name) as never;

describe('the answers feed: a give-up and a record that fails', () => {
  const answer = {
    answerId: `an_${'1'.padStart(24, '0')}`,
    sequence: 1,
    ask: 'A1' as AskId,
    by: 'host',
    answer: { effect: 'choose', choice: 'Good' },
    at: '2026-12-09T00:00:00.000Z',
    raiseKey: 'board.gate:F9:to-test:1',
  } as unknown as AskAnswerV2;
  const asks = { answers: async () => ({ rows: [answer], next: null, truncated: false }) } as never;

  const feedOver = (start: AnswersFile, nowMs: number, recorded: () => Promise<void>) => {
    const box = { value: start };
    const warnings: string[] = [];
    const log = {
      read: async () => box.value,
      write: async (value: AnswersFile) => {
        box.value = value;
      },
    } as never;
    const feed = new AnswerFeed(
      asks,
      log,
      async () => ({ refused: 'the board is unavailable', retry: true }),
      recorded,
      { warn: message => warnings.push(message) },
      () => nowMs,
    );
    return { box, warnings, feed };
  };

  test('an answer that kept failing for long enough is given up on, said aloud, and the cursor passes it', async () => {
    const first = 1_000_000;
    const world = feedOver(
      {
        format: 1,
        cursor: null,
        retrying: { answerId: answer.answerId, tries: MAX_ANSWER_TRIES - 1, firstTriedAt: first },
      },
      first + 31 * 60 * 1000,
      async () => undefined,
    );

    expect(await world.feed.drain()).toBe(1);

    expect(world.warnings).toEqual([
      `answer ${answer.answerId} to A1 was given up on after ${String(MAX_ANSWER_TRIES)} tries and the owner's choice was NOT applied: the board is unavailable`,
    ]);
    expect(world.box.value.cursor).not.toBeNull();
    expect(world.box.value.retrying).toBeNull();
  });

  test('a task whose asks could not follow an answer is warned about, and the answer is still handled', async () => {
    const first = 1_000_000;
    const world = feedOver(
      {
        format: 1,
        cursor: null,
        retrying: { answerId: answer.answerId, tries: MAX_ANSWER_TRIES - 1, firstTriedAt: first },
      },
      first + 31 * 60 * 1000,
      async () => Promise.reject(new Error('asks are down')),
    );

    expect(await world.feed.drain()).toBe(1);

    expect(world.warnings.at(-1)).toBe('the asks of a task could not follow an answer: Error: asks are down');
    expect(world.box.value.cursor).not.toBeNull();
  });
});

describe('the answers cursor file', () => {
  const ANSWERS = stateFile<AnswersFile>('answers');

  test('a damaged file reads as a fresh start and says so; a written cursor is read back', async () => {
    const folder = new MemoryStateFolder();
    const said: string[] = [];
    const log = new KernelAnswerLog(folder.port([ANSWERS]), ANSWERS, { warn: message => said.push(message) });
    folder.plant(ANSWERS, '{ not json');

    expect(await log.read()).toEqual({ format: 1, cursor: null, retrying: null });
    expect(said).toEqual(['the board answers cursor is damaged; reading the answers again']);

    await log.write({ format: 1, cursor: 'c9', retrying: null });
    expect(await log.read()).toEqual({ format: 1, cursor: 'c9', retrying: null });
  });
});

describe('what a task carries in Asks', () => {
  const row = (over: Record<string, unknown>): AskRow =>
    ({
      id: 'A1',
      raisedBy: 'agent',
      type: 'agenda',
      from: 'f1',
      about: { kind: 'task', ref: 'F9' },
      ...over,
    }) as unknown as AskRow;

  test('an open ask a ferret raised about a task is read across pages; notices, owner asks and other subjects are not', async () => {
    const pages = [
      {
        rows: [row({ id: 'A1' }), row({ id: 'A2', type: 'notice' }), row({ id: 'A3', raisedBy: 'human' })],
        next: 'p2',
      },
      {
        rows: [row({ id: 'A4', about: { kind: 'project', ref: 'P1' } }), row({ id: 'A5', from: undefined })],
        next: null,
      },
    ];
    const asked: unknown[] = [];
    const reader = new AsksTaskAskReader({
      find: async (query: { cursor?: string }) => {
        asked.push(query.cursor);
        return pages[query.cursor === undefined ? 0 : 1];
      },
    } as never);

    expect(await reader.mentioned()).toEqual([
      { ferret: 'f1', id: 'A1', cardId: 'F9' },
      { ferret: '', id: 'A5', cardId: 'F9' },
    ]);
    expect(asked).toEqual([undefined, 'p2']);
  });
});

describe('Board’s messages when a send goes wrong', () => {
  const FERRET = ferretId('f1');
  const over = (conversation: ConversationApi | undefined) => {
    const warned: string[] = [];
    const ferrets = new FakeFerrets();
    ferrets.add({ id: FERRET, mode: 'auto' });
    return {
      warned,
      messages: new ConversationMessages(
        () => conversation,
        ferrets,
        { leadOf: async () => undefined, addressOf: async id => id },
        { warn: message => warned.push(message) },
      ),
    };
  };

  test('a send that throws is logged and not rethrown', async () => {
    const { messages, warned } = over({
      send: async () => {
        throw new Error('the queue is gone');
      },
    } as unknown as ConversationApi);

    await messages.send('f1', 'hello', 'k1');

    expect(warned).toEqual(['a board message for f1 was not sent: the queue is gone']);
  });

  test('with Conversation off a message is held with a warning and never typed', async () => {
    const { messages, warned } = over(undefined);

    await messages.send('f1', 'hello', 'k1');

    expect(warned).toEqual([
      'a board message for f1 was held: Conversation is off on this daemon, so it was not typed: hello',
    ]);
  });
});

describe('a board file that names another project', () => {
  const BOARDS = stateFile<BoardFile>('boards');
  const PROJECT = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a10' as BoardProjectId;
  const OTHER = '0b1f6d1e-6c1b-4f0c-8f4e-2f6f2a3c9a11';

  test('is refused with the switch’s own unavailable error and never overwritten', async () => {
    const folder = new MemoryStateFolder();
    const switches = new BoardSwitchFiles(new BoardFiles(folder.port([BOARDS]), BOARDS));
    folder.plant(
      BOARDS,
      JSON.stringify({
        format: 1,
        project: OTHER,
        switch: { projectId: OTHER, on: true, setBy: 'owner', setAt: '2026-11-01T12:00:00.000Z' },
      }),
      PROJECT,
    );

    const error = await switches.read(PROJECT).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(BoardSwitchUnavailableError);
  });
});

describe('The board reads open questions that name a task in ONE paged read of the newer Asks', () => {
  test('gives each pair with its mark, takes no task id that is not an id, flags the program’s, and falls back to the old find when the method is absent', async () => {
    const pages = [
      {
        links: [
          { ask: 'A1', from: 'f1', task: 'F9', mark: 'owner' },
          { ask: 'A1', from: 'f1', task: 'not a task <script>', mark: 'owner' },
        ],
        next: { id: 1, task: 'not a task <script>' },
      },
      {
        links: [
          { ask: 'A2', from: undefined, task: 'F9', mark: 'owner' },
          { ask: 'A3', from: 'f2', task: 'F8', mark: 'lead' },
        ],
        next: null,
      },
    ];
    const after: unknown[] = [];
    const reader = new AsksTaskAskReader({
      find: async () => {
        throw new Error('the old read must not run');
      },
      openTaskLinks: async (cursor: unknown) => {
        after.push(cursor);
        return pages[cursor === undefined ? 0 : 1];
      },
    } as never);
    expect(await reader.mentioned()).toEqual([
      { ferret: 'f1', id: 'A1', cardId: 'F9', mark: 'owner' },
      { ferret: '', id: 'A2', cardId: 'F9', mark: 'owner', program: true },
      { ferret: 'f2', id: 'A3', cardId: 'F8', mark: 'lead' },
    ]);
    expect(after).toEqual([undefined, { id: 1, task: 'not a task <script>' }]);
  });
});
