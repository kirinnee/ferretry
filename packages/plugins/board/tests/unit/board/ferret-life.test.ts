import { describe, expect, test } from 'bun:test';
import { DONE_WITHOUT_WORDS, type FerretDonePayload, type FerretStartedPayload } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TaskId } from '../../../contract/index.ts';
import { ferretLife } from '../../../daemon/ferret-tasks-wiring.ts';

/** What Board does when Ferrets says a ferret started or said done: its task opened or handed over, its done noted. */
const FERRET = ferretId('f1');
const started = (extra: Partial<FerretStartedPayload> = {}): FerretStartedPayload => ({
  ferret: FERRET,
  name: 'helper',
  role: 'helper',
  folder: '/work/x',
  by: 'ferret',
  brief: 'Fix the badge.',
  ...extra,
});

const world = (
  tasks: Partial<Record<'startOn' | 'takeOver' | 'open' | 'signalled', (...args: never[]) => unknown>> = {},
  reads: object = {},
  ferrets: object = {},
  whileAsleep: () => Promise<void> = async () => undefined,
) => {
  const slept: number[] = [];
  const calls: string[] = [];
  const log: string[] = [];
  const stopped: string[] = [];
  const life = ferretLife(
    {
      startOn: async (lead: string | undefined, id: TaskId) => {
        calls.push(`startOn ${String(lead)} ${id}`);
        return (tasks.startOn?.(lead as never, id as never) ?? { delegation: { id }, notes: [] }) as never;
      },
      takeOver: async (_delegation: unknown, ferret: string, stop: (reason: string) => Promise<void>) => {
        calls.push(`takeOver ${ferret}`);
        await (tasks.takeOver?.(stop as never) as Promise<void> | undefined);
        return {};
      },
      open: async (start: { ferret: string; viaPack?: true }) => {
        calls.push(`open ${start.ferret}${start.viaPack === true ? ' pack' : ''}`);
        return (tasks.open?.(start as never) ?? { notes: ['made'] }) as never;
      },
      signalled: async (ferret: string, message: string | undefined) => {
        calls.push(`signalled ${ferret} ${String(message)}`);
        return (tasks.signalled?.(ferret as never, message as never) ?? null) as never;
      },
    } as never,
    {
      stop: async (_ferret: unknown, _when: unknown, reason: string) => void stopped.push(reason),
      ...ferrets,
    } as never,
    {
      log: {
        info: (message: string) => void log.push(`info ${message}`),
        warn: (message: string) => void log.push(`warn ${message}`),
      },
      clock: {
        nowMs: () => 0,
        sleep: async (ms: number) => {
          slept.push(ms);
          await whileAsleep();
        },
      },
      lifecycle: { signal: new AbortController().signal },
    } as never,
    reads as never,
  );
  return { life, calls, log, stopped, slept };
};

describe('a ferret started', () => {
  test('its own brief opens a task and its notes are logged', async () => {
    const { life, calls, log } = world();
    await life.ferretStarted(started());
    expect(calls).toEqual(['open f1']);
    expect(log).toEqual(['info f1: made']);
  });

  test('a pack start says so', async () => {
    const { life, calls } = world();
    await life.ferretStarted(started({ by: 'pack' }));
    expect(calls).toEqual(['open f1 pack']);
  });

  test('the board’s own start and a daemon worker are not work on a board', async () => {
    const { life, calls } = world();
    await life.ferretStarted(started({ by: 'board' }));
    await life.ferretStarted(started({ label: 'ferretry-learning' }));
    expect(calls).toEqual([]);
  });

  test('a start with no brief makes no task', async () => {
    const { life, calls } = world();
    const { brief: _brief, ...bare } = started();
    await life.ferretStarted(bare);
    expect(calls).toEqual([]);
  });

  test('a start on a task it may be handed takes it over', async () => {
    const { life, calls } = world();
    await life.ferretStarted(started({ card: 'F9', parent: ferretId('lead') }));
    expect(calls).toEqual(['startOn lead F9', 'takeOver f1']);
  });

  test('a start on a task it may not be handed is stopped with the reason', async () => {
    const { life, calls, stopped, log } = world({ startOn: () => ({ refusal: 'F9 is not yours', notes: [] }) });
    await life.ferretStarted(started({ card: 'F9' }));
    expect(calls).toEqual(['startOn undefined F9']);
    expect(stopped).toEqual(['F9 is not yours']);
    expect(log).toEqual(['warn stopping f1: F9 is not yours']);
  });

  test('a refusal that names no reason is said in words', async () => {
    const { life, stopped } = world({ startOn: () => ({ notes: [] }) });
    await life.ferretStarted(started({ card: 'F9' }));
    expect(stopped).toEqual(['task F9 cannot be handed over']);
  });

  test('a board that fails never fails the start: the failure is said', async () => {
    const { life, log } = world({
      open: () => {
        throw new Error('disk');
      },
    });
    await life.ferretStarted(started());
    expect(log).toEqual(['warn the task of f1 could not be made: Error: disk']);
  });
});

describe('a ferret said done', () => {
  const done = (extra: Partial<FerretDonePayload> = {}): FerretDonePayload => ({ ferret: FERRET, ...extra });

  test('a done during a held start waits for its task, while another ferret still completes', async () => {
    const hold = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    let focused = false;
    const observed: string[] = [];
    const { life } = world({
      open: async () => {
        entered.resolve();
        await hold.promise;
        focused = true;
        return { notes: [] };
      },
      signalled: ferret => {
        observed.push(String(ferret) === 'f1' ? (focused ? 'f1 has task' : 'f1 LOST') : String(ferret));
      },
    });
    const start = life.ferretStarted(started());
    await entered.promise;
    const completion = life.ferretDone(done());
    await life.ferretDone(done({ ferret: ferretId('f2') }));
    expect(observed).toEqual(['f2']);
    hold.resolve();
    await Promise.all([start, completion]);
    expect(observed).toEqual(['f2', 'f1 has task']);
  });

  test('its words are noted on its task', async () => {
    const { life, calls } = world();
    await life.ferretDone(done({ message: 'built and tested' }));
    expect(calls).toEqual(['signalled f1 built and tested']);
  });

  test('a done with no words is noted with none; a ferret with no task here moves nothing', async () => {
    const { life, calls } = world({ signalled: () => null });
    await expect(life.ferretDone(done())).resolves.toBeUndefined();
    expect(calls).toEqual(['signalled f1 undefined']);
  });
});

describe('a done the Board could not write, or missed', () => {
  const AT = '1970-01-01T00:00:00.000Z';
  const gone = { id: FERRET, state: 'stopped', stateAt: AT, finishedAt: AT };
  const task = {
    id: 'F1',
    owner: 'f1',
    assignee: null,
    projectId: 'p',
    work: { kind: 'make', stage: 'work' },
    ask: { text: 'x', source: 'owner' },
    history: [{ seq: 1, at: AT, type: 'created', actor: { kind: 'owner' } }],
  };
  const reads = {
    focus: {
      focusOf: async () => ({ id: 'F1' }),
      focusOfAll: async () =>
        new Map<string, unknown>([
          [FERRET as string, { id: 'F1' }],
          ['idle', null],
          ['not a name', { id: 'F1' }],
        ]),
    },
    task: async () => task,
    readOnly: async () => false,
    answered: async () => false,
    lastRan: async () => null,
  };

  test('the write fails: it is told again, by the way a live done goes, with the words the ferret left', async () => {
    const answers = [{ unavailable: 'the disk is full' }, {}];
    const { life, calls, log, slept } = world({ signalled: () => answers.shift() }, reads, {
      get: async () => gone,
      summary: async () => 'built\n',
    });
    await life.ferretDone({ ferret: FERRET, message: 'built' });
    expect(calls).toEqual(['signalled f1 built', 'signalled f1 built']);
    expect(slept).toEqual([1_000]);
    expect(log).toEqual([]);
  });

  test('the pause before a new try holds no start of the same ferret back', async () => {
    let life: ReturnType<typeof world>['life'] | undefined;
    const w = world(
      { signalled: () => ({ unavailable: 'the disk is full' }) },
      reads,
      { get: async () => undefined },
      async () => await life?.ferretStarted(started()),
    );
    life = w.life;
    await life.ferretDone({ ferret: FERRET, message: 'built' });
    expect(w.calls).toEqual(['signalled f1 built', 'open f1']);
  });

  test('a start looks at the ferrets that ended on their own word; the stock sentence is no word of theirs', async () => {
    for (const [summary, words] of [
      [DONE_WITHOUT_WORDS, 'undefined'],
      [undefined, 'undefined'],
      ['built\n', 'built'],
    ] as const) {
      const { life, calls, log } = world({ signalled: () => ({}) }, reads, {
        list: async () => [gone, { ...gone, id: 'idle' }, { ...gone, id: 'f2', state: 'working' }],
        get: async () => gone,
        summary: async () => summary,
      });
      await life.missed.look();
      expect(calls).toEqual([`signalled f1 ${words}`]);
      expect(log).toEqual(['info the Board made up 1 done it had missed']);
    }
  });

  test('a ferret nobody knows any more, or with a name that is none, is left alone', async () => {
    const { life, calls } = world({}, reads, {
      list: async () => [gone, { ...gone, id: 'not a name' }],
      get: async () => undefined,
    });
    await life.missed.look();
    expect(calls).toEqual([]);
  });
});
