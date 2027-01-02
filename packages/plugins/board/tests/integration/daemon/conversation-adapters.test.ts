import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { SpawnOptions, SpawnResult } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { TaskView } from '../../../contract/index.ts';
import { GhSpawnRunner, GitSpawnCopies, KEPT_FOR_MS } from '../../../daemon/adapters/github.ts';
import { FerretsHelpers } from '../../../daemon/adapters/ferrets.ts';
import { ConversationMessages, sendIdOf, type StoppedPorts } from '../../../daemon/adapters/messages.ts';
import { ConversationOwnerWords } from '../../../daemon/adapters/owner-words.ts';
import { BoardReferenceCatalog } from '../../../daemon/adapters/reference-catalog.ts';
import { boardTask, withLane } from '../../support/board.ts';

const spawned = (stdout = '', exitCode: number | null = 0, stderr = ''): SpawnResult => ({
  exitCode,
  signal: null,
  stdout,
  stderr,
});

describe('the host’s own gh, run as a child', () => {
  const runner = (run: (program: string, args: readonly string[], options?: SpawnOptions) => Promise<SpawnResult>) =>
    new GhSpawnRunner({ run }, fixedClock(), 5_000);

  test('a gh that exits 0 hands its output on, never prompting and carrying no token in its environment', async () => {
    let options: SpawnOptions | undefined;
    const outcome = await runner(async (_program, _args, given) => {
      options = given;
      return spawned('{"data":1}');
    }).run(['api', 'graphql']);

    expect(outcome).toEqual({ kind: 'ok', stdout: '{"data":1}' });
    expect(options?.env).toEqual({
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_TELEMETRY: 'false',
      NO_COLOR: '1',
    });
  });

  test('a gh that cannot start is missing, and the sign-in exit or words are unauthenticated with only the first line', async () => {
    expect(
      await runner(async () => {
        throw new Error('ENOENT');
      }).run([]),
    ).toEqual({ kind: 'missing' });
    expect(
      await runner(async () => spawned('', 4, 'To get started with GitHub CLI, run: gh auth login\nmore')).run([]),
    ).toEqual({
      kind: 'unauthenticated',
      detail: 'To get started with GitHub CLI, run: gh auth login',
    });
    expect(await runner(async () => spawned('', 1, 'You are not logged in to any hosts')).run([])).toMatchObject({
      kind: 'unauthenticated',
    });
  });

  test('any other failure carries the first line gh printed, or its exit when it printed none, and what it had said so far', async () => {
    expect(await runner(async () => spawned('part', 1, 'HTTP 502\ndetails')).run([])).toEqual({
      kind: 'failed',
      detail: 'HTTP 502',
      stdout: 'part',
    });
    expect(await runner(async () => spawned('', 3)).run([])).toEqual({
      kind: 'failed',
      detail: 'gh exited 3',
      stdout: '',
    });
    expect(await runner(async () => ({ exitCode: null, signal: 'SIGKILL', stdout: '', stderr: '' })).run([])).toEqual({
      kind: 'failed',
      detail: 'gh exited SIGKILL',
      stdout: '',
    });
  });

  test('a gh that runs past its deadline is killed and reported failed whether the spawn exits or rejects, passing nothing on', async () => {
    for (const rejects of [false, true]) {
      const clock = fixedClock();
      const timed = new GhSpawnRunner(
        {
          run: async (_program, _args, options) =>
            await new Promise<SpawnResult>((resolve, reject) => {
              options?.signal?.addEventListener('abort', () =>
                rejects
                  ? reject(new Error('aborted'))
                  : resolve({ exitCode: null, signal: 'SIGTERM', stdout: 'partial', stderr: '' }),
              );
            }),
        },
        clock,
        5_000,
      );

      const outcome = timed.run(['api']);
      await clock.advance(5_000);

      expect(await outcome).toEqual({ kind: 'failed', detail: 'gh took longer than 5000 ms', stdout: '' });
      expect(clock.pending()).toBe(0);
    }
  });
});

describe('git asked about a working copy', () => {
  const rig = (answers: Record<string, SpawnResult | 'throw'> = {}) => {
    const asked: string[] = [];
    const clock = { ms: 0 };
    const copies = new GitSpawnCopies(
      {
        run: async (program, args) => {
          const line = [program, ...args].join(' ');
          asked.push(line);
          const answer = Object.entries(answers).find(([key]) => line.includes(key))?.[1];
          if (answer === 'throw') throw new Error('git is not installed');
          return answer ?? spawned('');
        },
      },
      { nowMs: () => clock.ms },
    );
    return { asked, clock, copies };
  };

  test('an https origin on GitHub names its repository; a local path, another host or no origin names none', async () => {
    const world = rig({
      '/gh remote': spawned('https://github.com/kirinnee/ferretry.git\n'),
      '/other remote': spawned('https://gitlab.com/o/r.git\n'),
      '/local remote': spawned('/srv/git/ferretry.git\n'),
    });

    expect(await world.copies.repositoryOf('/gh')).toBe('kirinnee/ferretry');
    expect(await world.copies.repositoryOf('/other')).toBeNull();
    expect(await world.copies.repositoryOf('/local')).toBeNull();
    expect(await world.copies.repositoryOf('/none')).toBeNull();
  });

  test('an ssh alias is resolved once with ssh -G to the host it really goes to, and a failed ssh falls back to the alias', async () => {
    const world = rig({
      '/a remote': spawned('git@work-gh:kirinnee/ferretry.git\n'),
      '/b remote': spawned('git@work-gh:kirinnee/other.git\n'),
      '/c remote': spawned('git@dead-alias:kirinnee/third.git\n'),
      '-G work-gh': spawned('user git\nhostname github.com\nport 22\n'),
      '-G dead-alias': 'throw',
    });

    expect(await world.copies.repositoryOf('/a')).toBe('kirinnee/ferretry');
    expect(await world.copies.repositoryOf('/b')).toBe('kirinnee/other');
    expect(await world.copies.repositoryOf('/c')).toBeNull();
    expect(world.asked.filter(line => line.includes('ssh -G work-gh'))).toHaveLength(1);
  });

  test('an ssh alias whose answer names no hostname stays the alias, and a direct ssh github.com origin needs no ssh -G', async () => {
    const world = rig({
      '/a remote': spawned('git@someplace:o/r.git\n'),
      '/b remote': spawned('git@github.com:o/r2.git\n'),
      '-G someplace': spawned('user git\nport 22\n'),
    });

    expect(await world.copies.repositoryOf('/a')).toBeNull();
    expect(await world.copies.repositoryOf('/b')).toBe('o/r2');
    expect(world.asked.some(line => line.includes('ssh -G github.com'))).toBe(false);
  });

  test('the branch is the one HEAD names under refs/heads; a detached HEAD, another ref or a git that cannot run is none', async () => {
    const world = rig({
      '/main symbolic-ref': spawned('refs/heads/feat/x\n'),
      '/odd symbolic-ref': spawned('refs/remotes/origin/main\n'),
      '/broken symbolic-ref': 'throw',
    });

    expect(await world.copies.branchOf('/main')).toBe('feat/x');
    expect(await world.copies.branchOf('/odd')).toBeNull();
    expect(await world.copies.branchOf('/detached')).toBeNull();
    expect(await world.copies.branchOf('/broken')).toBeNull();
  });

  test('an answer is shared within a tick, forgotten by the next, and a null answer is asked again at once', async () => {
    const world = rig({ '/main symbolic-ref': spawned('refs/heads/main\n') });
    const asks = () => world.asked.filter(line => line.includes('/main symbolic-ref')).length;

    await world.copies.branchOf('/main');
    world.clock.ms += KEPT_FOR_MS - 1;
    await world.copies.branchOf('/main');
    expect(asks()).toBe(1);
    world.clock.ms += 1;
    await world.copies.branchOf('/main');
    expect(asks()).toBe(2);

    await world.copies.branchOf('/missing');
    await world.copies.branchOf('/missing');
    expect(world.asked.filter(line => line.includes('/missing symbolic-ref'))).toHaveLength(2);
  });

  test('a question already being asked is joined, not asked twice at once', async () => {
    const release: (() => void)[] = [];
    let asks = 0;
    const copies = new GitSpawnCopies(
      {
        run: async () => {
          asks += 1;
          await new Promise<void>(resolve => release.push(resolve));
          return spawned('refs/heads/main\n');
        },
      },
      { nowMs: () => 0 },
    );

    const both = Promise.all([copies.branchOf('/main'), copies.branchOf('/main')]);
    await Promise.resolve();
    for (const resolve of release) resolve();

    expect(await both).toEqual(['main', 'main']);
    expect(asks).toBe(1);
  });

  test('the folders it keeps answers for are bounded: the oldest is forgotten when too many are held', async () => {
    const world = rig({ symbolic: spawned('refs/heads/main\n') });
    for (let folder = 0; folder < 513; folder += 1) await world.copies.branchOf(`/f${String(folder)}`);
    const before = world.asked.length;

    await world.copies.branchOf('/f512');
    expect(world.asked.length).toBe(before);
    await world.copies.branchOf('/f0');
    expect(world.asked.length).toBe(before + 1);
  });
});

describe('Board’s messages through Conversation', () => {
  const FERRET = ferretId('f1');
  const over = (
    conversation: ConversationApi | undefined,
    leadOf: (ferret: string) => Promise<string | undefined> = async () => undefined,
  ) => {
    const warned: string[] = [];
    const ferrets = new FakeFerrets();
    ferrets.add({ id: FERRET, mode: 'auto' });
    return {
      warned,
      messages: new ConversationMessages(
        () => conversation,
        ferrets,
        { leadOf, addressOf: async id => id },
        { warn: m => warned.push(m) },
      ),
    };
  };

  test('a helper’s message goes to its lead, and nothing is said in the log', async () => {
    const conversation = fakeConversation();
    const { messages, warned } = over(conversation, async ferret => (ferret === 'f1' ? 'f1' : undefined));

    await messages.send('f1', 'nudge', 'k1');

    expect((await conversation.sends(FERRET)).sends.map(send => send.sendId)).toEqual(['k1']);
    expect(warned).toEqual([]);
  });

  describe('news of a change goes to the ONE ferret the rule names', () => {
    /** Ada and Bo are interactive; Cy and Di are automatic helpers of Ada, and Ed an automatic helper of Cy. */
    const fleet = (stopped?: StoppedPorts) => {
      const conversation = fakeConversation();
      const ferrets = new FakeFerrets();
      ferrets.add({ id: ferretId('ada'), mode: 'interactive' });
      ferrets.add({ id: ferretId('bo'), mode: 'interactive' });
      ferrets.add({ id: ferretId('cy'), mode: 'auto', parent: ferretId('ada') });
      ferrets.add({ id: ferretId('di'), mode: 'auto', parent: ferretId('ada') });
      ferrets.add({ id: ferretId('ed'), mode: 'auto', parent: ferretId('cy') });
      ferrets.add({ id: ferretId('fi'), mode: 'auto' });
      const warned: string[] = [];
      const messages = new ConversationMessages(
        () => conversation,
        ferrets,
        new FerretsHelpers(ferrets),
        { warn: m => warned.push(m) },
        stopped,
      );
      /** How many messages each ferret holds. */
      const counts = async (): Promise<Record<string, number>> =>
        Object.fromEntries(
          await Promise.all(
            ['ada', 'bo', 'cy', 'di', 'ed'].map(
              async each => [each, (await conversation.sends(ferretId(each))).sends.length] as const,
            ),
          ),
        );
      return { messages, warned, counts, ferrets };
    };

    test('should reach the interactive ferret the news is about, or the first one above the helper, once, and nobody beside', async () => {
      const { messages, counts } = fleet();
      const news = { task: 'F1' as never, start: false, news: true } as const;
      await messages.send('ada', 'news of ada', 'n1', news);
      await messages.send('bo', 'news of bo', 'n2', news);
      await messages.send('cy', 'news of cy', 'n3', news);
      await messages.send('di', 'news of di', 'n4', news);
      await messages.send('ed', 'news of ed', 'n5', news);
      // Ada hears her own and the three helpers' under her, Bo only his own: nobody is told twice, and nobody is told what is not theirs.
      expect(await counts()).toEqual({ ada: 4, bo: 1, cy: 0, di: 0, ed: 0 });
    });

    test('should go to the lead of a helper for an order, the same as before: the rule is for news only', async () => {
      const { messages, counts } = fleet();
      await messages.send('ed', 'do this', 'o1', { task: 'F1' as never, start: false });
      await messages.send('cy', 'do that', 'o2', { task: 'F1' as never, start: false });
      expect(await counts()).toEqual({ ada: 1, bo: 0, cy: 1, di: 0, ed: 0 });
    });

    test('should go to the very ferret that was named when the sender chose, whoever that is', async () => {
      const { messages, counts } = fleet();
      await messages.send('ed', 'this one is yours', 'x1', { task: 'F1' as never, start: false, exactly: true });
      expect(await counts()).toEqual({ ada: 0, bo: 0, cy: 0, di: 0, ed: 1 });
    });

    test('should be written on the task when nobody hears it: no ferret is sent anything', async () => {
      const notes: { task: string; text: string; key: string }[] = [];
      const { messages, counts } = fleet({
        refusal: async () => undefined,
        resume: async () => ({ ok: false, error: 'no' }) as never,
        note: async (task, text, key) => void notes.push({ task, text, key }),
      });
      const news = { task: 'F1' as never, start: false, news: true } as const;
      await messages.send('fi', 'the build is green', 'n9', news);
      expect(await counts()).toEqual({ ada: 0, bo: 0, cy: 0, di: 0, ed: 0 });
      expect(notes.map(each => [each.task, each.text, each.key])).toEqual([
        ['F1', 'Nobody was told: no interactive ferret and no lead is there. the build is green', sendIdOf('n9')],
      ]);
    });

    test('should be said in the log when nobody hears it and there is no task to write it on', async () => {
      const { messages, warned, counts } = fleet();
      await messages.send('fi', 'the build is green', 'n8', { task: 'F1' as never, start: false, news: true });
      expect(await counts()).toEqual({ ada: 0, bo: 0, cy: 0, di: 0, ed: 0 });
      expect(warned).toEqual(['a board message had nobody to hear it and was dropped: the build is green']);
    });

    test('should skip a ferret that ended for good: the news goes on to the one above it', async () => {
      const { messages, counts, ferrets } = fleet();
      ferrets.add({
        id: ferretId('cy'),
        mode: 'auto',
        parent: ferretId('ada'),
        state: 'stopped',
        cause: { kind: 'completed' } as never,
      });
      await messages.send('ed', 'news of ed', 'e1', { task: 'F1' as never, start: false, news: true });
      expect(await counts()).toEqual({ ada: 1, bo: 0, cy: 0, di: 0, ed: 0 });
    });
  });

  test('a done on version 1 and on version 2 of the plan, and every kind of answer, are different messages; the same key is the one message', async () => {
    const conversation = fakeConversation();
    const { messages } = over(conversation, async ferret => (ferret === 'f1' ? 'f1' : undefined));
    // The keys the board's done notice builds (ferret-tasks `stillUnreviewed`, told as `board-<key>`).
    const keys = [
      'board-unreviewed-done-F2-v1-none',
      'board-unreviewed-done-F2-v2-none',
      'board-unreviewed-done-F2-v2-none-no-git',
      'board-unreviewed-done-F2-v2-unreadable',
    ];

    for (const key of [...keys, keys[0] as string]) await messages.send('f1', 'its done leaves it at work', key);

    const ids = (await conversation.sends(FERRET)).sends.map(send => send.sendId);
    expect([...new Set(ids)].sort()).toEqual([...keys].sort());
  });

  test('the transcript tail is read, unresolved when the ferret is unknown to Conversation, and unreadable on any other failure', async () => {
    const reading = (result: unknown) =>
      over({ transcriptEvents: async () => result } as unknown as ConversationApi).messages;

    expect(await reading({ ok: true, value: { events: [] } }).tail('f1', 5)).toEqual({ kind: 'read', events: [] });
    expect(await reading({ ok: false, error: { code: 'not_found', message: 'x' } }).tail('f1', 5)).toEqual({
      kind: 'unresolved',
    });
    expect(await reading({ ok: false, error: { code: 'unreadable', message: 'x' } }).tail('f1', 5)).toEqual({
      kind: 'unreadable',
    });
    const throwing = over({
      transcriptEvents: async () => {
        throw new Error('io');
      },
    } as unknown as ConversationApi).messages;
    expect(await throwing.tail('f1', 5)).toEqual({ kind: 'unreadable' });
  });

  test('the transcript stamp is read from Conversation, and absent when Conversation is off, the id is no ferret, or the read fails', async () => {
    const stamping = (transcriptStamp: unknown) => over({ transcriptStamp } as unknown as ConversationApi).messages;

    expect(await stamping(async () => 'stamp-7').stamp('f1')).toBe('stamp-7');
    expect(await stamping(async () => 'stamp-7').stamp('not a ferret id!')).toBeUndefined();
    expect(
      await stamping(async () => {
        throw new Error('io');
      }).stamp('f1'),
    ).toBeUndefined();
    expect(await over({} as unknown as ConversationApi).messages.stamp('f1')).toBeUndefined();
    expect(await over(undefined).messages.stamp('f1')).toBeUndefined();
  });

  test('a key Conversation takes as an id is the send id, any other key is named by its digest', () => {
    expect(sendIdOf('board-reopen-F1-4')).toBe('board-reopen-F1-4');
    expect(sendIdOf('has space')).toMatch(/^board-[0-9a-f]{48}$/u);
  });
});

describe('what the owner said to a ferret, read for the board', () => {
  test('a best-effort read answers nobody spoke when Conversation is off, the id is no ferret or Conversation refuses', async () => {
    const refusing = {
      ownerWords: async () => ({ ok: false as const, error: { code: 'unreadable', message: 'damaged' } }),
    };

    expect(await new ConversationOwnerWords(() => undefined).said('f1')).toEqual([]);
    expect(await new ConversationOwnerWords(() => fakeConversation()).said('not a ferret id!')).toEqual([]);
    expect(await new ConversationOwnerWords(() => refusing as never).said('f1')).toEqual([]);
  });

  test('a strict read says why it could not read instead of reading as nobody spoke', async () => {
    const refusing = {
      ownerWords: async () => ({ ok: false as const, error: { code: 'unreadable', message: 'damaged' } }),
    };

    await expect(new ConversationOwnerWords(() => undefined).said('f1', { strict: true })).rejects.toThrow(
      'Conversation is off',
    );
    await expect(
      new ConversationOwnerWords(() => fakeConversation()).said('not a ferret id!', { strict: true }),
    ).rejects.toThrow('not a ferret id');
    await expect(new ConversationOwnerWords(() => refusing as never).said('f1', { strict: true })).rejects.toThrow(
      'damaged',
    );
  });

  test('the words are what Conversation says the owner sent', async () => {
    const conversation = fakeConversation();
    await conversation.send(ferretId('f1'), { kind: 'owner' }, { message: 'build the board' });

    expect(await new ConversationOwnerWords(() => conversation).said('f1')).toEqual(['build the board']);
  });
});

const view = (over: Partial<ReturnType<typeof boardTask>> = {}, touched: string | null = null): TaskView => ({
  ...withLane(boardTask(over)),
  lastTouchedAt: touched,
  touchedBy: null,
  activity: 'idle',
  rollup: {
    children: 0,
    byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
    active: 0,
    lastTouchedAt: null,
  },
  openAsks: [],
  blockedBy: [],
  blocks: [],
  shippedIn: null,
});

describe('the & menu of one ferret’s composer', () => {
  const catalog = (views: readonly TaskView[]) =>
    new BoardReferenceCatalog({
      sweepBoard: async () => ({ views }),
    });
  const asking = (query?: string) => ({ ferret: 'f1', ...(query === undefined ? {} : { query }), caller: {} });

  test('it lists the cards the ferret owns or is assigned, open and active work first, closed work known but marked', async () => {
    const dropped = {
      ...view({ id: 'F5', owner: 'f1' }),
      dropped: { reason: 'no', at: '2026-11-02T00:00:00.000Z', by: { kind: 'owner' } },
    } as TaskView;
    const entries = await catalog([
      view(
        { id: 'F1', owner: 'f1', laneId: 'new', assignee: 'helper', summary: 'green badge' },
        '2026-11-01T10:00:00.000Z',
      ),
      view({ id: 'F2', owner: 'lead', assignee: 'f1', laneId: 'doing' }, '2026-10-01T10:00:00.000Z'),
      view({ id: 'F3', owner: 'f1', laneId: 'done' }),
      view({ id: 'F4', owner: 'other', assignee: 'other' }),
      dropped,
    ]).entries(asking());

    expect(entries.map(entry => entry.token)).toEqual(['F2', 'F1', 'F3', 'F5']);
    expect(entries[1]).toMatchObject({ detail: 'helper', aliases: ['Triage', 'green badge'] });
    expect(entries.filter(entry => entry.closed === true).map(entry => entry.token)).toEqual(['F3', 'F5']);
  });

  test('who asked for a card is read from the card’s own facts and the query narrows by words, ignoring case', async () => {
    const entries = await catalog([
      view({ id: 'F1', owner: 'f1', title: 'Badge colour', askedBy: 'person' } as never),
      view({ id: 'F2', owner: 'f1', title: 'Inbox', origin: 'agent' } as never),
      view({ id: 'F3', owner: 'f1', title: 'Other', askedBy: 'agent' } as never),
      view({
        id: 'F4',
        owner: 'f1',
        title: 'Humanly',
        origin: 'human',
        createdBy: { kind: 'ferret', name: 'x', ferret: 'x' },
      } as never),
      view({ id: 'F6', owner: 'f1', title: 'By a ferret', createdBy: { kind: 'ferret', name: 'x', ferret: 'x' } }),
      view({ id: 'F7', owner: 'f1', title: 'By the owner' }),
    ]).entries(asking());

    const agentAsked = (token: string) => entries.find(entry => entry.token === token)?.agentAsked;
    expect(agentAsked('F1')).toBeUndefined();
    expect(agentAsked('F2')).toBe(true);
    expect(agentAsked('F3')).toBe(true);
    expect(agentAsked('F4')).toBeUndefined();
    expect(agentAsked('F6')).toBe(true);
    expect(
      (await catalog([view({ id: 'F1', owner: 'f1', title: 'Badge colour' })]).entries(asking('BADGE'))).length,
    ).toBe(1);
    expect(await catalog([view({ id: 'F1', owner: 'f1' })]).entries(asking('nothing matches'))).toEqual([]);
  });

  test('equal cards keep a steady order by when they were touched and then by id', async () => {
    const entries = await catalog([
      view({ id: 'F9', owner: 'f1', createdAt: 'not a date' }),
      view({ id: 'F2', owner: 'f1', createdAt: 'not a date' }),
    ]).entries(asking());

    expect(entries.map(entry => entry.token)).toEqual(['F2', 'F9']);
  });
});
