import { describe, expect, test } from 'bun:test';
import { PERSON_ORIGIN, type FerretId, type FerretRecord } from '../../../../contract/index.ts';
import type { LaunchGuard } from '../../../../daemon/lib/ferrets/launch-steps.ts';
import type { OwedFirstTask } from '../../../../daemon/lib/ferrets/service.ts';
import { FakeRunnerFailure } from '../../../../contract/testing/index.ts';
import { logOwedFirstTask } from '../../../../daemon/lib/ferrets/first-task-recovery-log.ts';
import { turnFileInstruction } from '../../../../daemon/lib/protocol/turn-handoff.ts';
import { IDS, turnFile, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * What an owed first task (see first-message-after-refusal.test.ts) is on the record and in the log: a NEW conversation
 * on purpose (recorded fresh, never "conversation not found"), a start that fails like a start when it cannot be typed
 * (still owed unless it began), a message that is told as carried only once it was typed, and closed log words.
 * Fixture values only.
 */

const TASK = 'Say hello from hookrepo';
const ID = IDS[0] as FerretId;

function refuseFirst(w: World): void {
  let left = 1;
  const guard: LaunchGuard = {
    id: 'fixture-approval',
    beforePane: async () =>
      left-- > 0
        ? { allow: false, code: 'refused', reason: 'the repository files wait for an approval' }
        : { allow: true },
  };
  (w.ports as { launchSteps: unknown }).launchSteps = { sealed: () => true, stores: () => [], guards: () => [guard] };
}

async function refused(w: World): Promise<void> {
  refuseFirst(w);
  expect((await w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN)).ok).toBe(false);
}

const said = (w: World): OwedFirstTask[] => {
  const outcomes: OwedFirstTask[] = [];
  (w.ports as { owedFirst: unknown }).owedFirst = (ferret: FerretId, outcome: OwedFirstTask) => {
    expect(ferret).toBe(ID);
    outcomes.push(outcome);
  };
  return outcomes;
};

const resume = async (w: World, message?: string, carried?: (text: string) => void) =>
  await w.service.resume(ID, message, {
    origin: PERSON_ORIGIN,
    automatic: true,
    ...(carried === undefined ? {} : { onCarried: carried as never }),
  });

const typed = (w: World) => w.runner.deliveries.map(delivery => delivery.delivery.text);
const queued = (w: World) => w.runner.queued.map(held => held.text);
const first = (w: World) => turnFileInstruction(turnFile(w, ID, 1));
/** What a resume tells whoever carries its message: the line it typed, the turn and the file. */
const told = (w: World) => ({ text: turnFileInstruction(turnFile(w, ID, 2)), turn: 2, file: turnFile(w, ID, 2) });

/** The pane's typing fails: `begin` true lets the ledger begin first (the key may have been typed), false fails before it. */
function failTyping(w: World, begin: boolean): { readonly mend: () => void } {
  const deliver = w.runner.deliver.bind(w.runner);
  let broken = true;
  w.runner.deliver = async (...args: Parameters<typeof deliver>) => {
    if (!broken) return await deliver(...args);
    if (begin) await args[1].beforeWrite?.();
    throw new Error('the pane died');
  };
  return {
    mend: () => {
      broken = false;
    },
  };
}

describe('an owed first task opens a new conversation on purpose', () => {
  test('1 the launch is recorded fresh (a daemon that dies before the typing still finishes it) and never says "conversation not found"', async () => {
    const w = await world();
    await refused(w);

    expect((await resume(w)).ok).toBe(true);

    const record = w.registry.get(ID);
    expect(record?.launchCount).toBe(1);
    expect(record?.launches?.map(launch => launch.fresh)).toEqual([true]);
    expect(w.history.filter(event => event.type === 'session.conversation_not_found')).toEqual([]);
  });

  test('1 an ordinary resume with no conversation still says it (the base behaviour is kept)', async () => {
    const w = await world();
    await w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN);
    await w.service.stop(ID, 'now');
    w.registry.put({ ...(w.registry.get(ID) as FerretRecord), harnessConversation: undefined } as never);

    expect((await resume(w)).ok).toBe(true);

    expect(w.history.filter(event => event.type === 'session.conversation_not_found')).toHaveLength(1);
  });
});

describe('a later start that cannot type the owed first task fails like a start', () => {
  test('2 typing refused before the ledger began: start_failed, no launch, still unclaimed; a third try types it once', async () => {
    const w = await world();
    await refused(w);
    const outcomes = said(w);
    const pane = failTyping(w, false);
    const carried: string[] = [];

    expect((await resume(w, 'Also check the readme.', text => carried.push(text))).ok).toBe(false);

    const record = w.registry.get(ID);
    expect(record?.state).toBe('stopped');
    expect(record?.cause?.kind).toBe('start_failed');
    expect(record?.launchCount ?? 0).toBe(0);
    expect((await w.files.port.firstTurnRecovery?.(ID))?.standing).toBe('unclaimed');
    // The message was not told as carried and no turn 2 was written: it is still the person's to send again.
    expect(carried).toEqual([]);
    expect(await w.files.port.turns?.(ID, { strict: true })).toHaveLength(1);

    pane.mend();
    expect((await resume(w, 'Also check the readme.', text => carried.push(text))).ok).toBe(true);

    expect(typed(w)).toEqual([first(w)]);
    expect(queued(w)).toEqual([turnFileInstruction(turnFile(w, ID, 2))]);
    expect(carried).toHaveLength(1);
    expect(outcomes).toEqual(['failed', 'typed']);
  });

  test('2 / 4 typing that began and never settled is never typed again, and the message is not carried', async () => {
    const w = await world();
    await refused(w);
    const outcomes = said(w);
    const pane = failTyping(w, true);
    const carried: string[] = [];

    expect((await resume(w, 'Also check the readme.', text => carried.push(text))).ok).toBe(false);
    expect((await w.files.port.firstTurnRecovery?.(ID))?.standing).toBe('unsettled');
    pane.mend();

    expect((await resume(w, undefined, text => carried.push(text))).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
    expect(outcomes).toEqual(['failed', 'begun']);
  });
});

describe('the log says what a resume did about an owed first task', () => {
  test('6 stopped by hand before it ever ran, then resumed: today’s revive stands and the log says it was not typed', async () => {
    const w = await world();
    await refused(w);
    const outcomes = said(w);
    w.registry.put({ ...(w.registry.get(ID) as FerretRecord), cause: { kind: 'stopped' } } as never);

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
    expect(outcomes).toEqual(['stopped-by-hand']);
  });

  test('a refused start of a ferret that had launched before (a fork, a named conversation) says so, and types nothing', async () => {
    const w = await world();
    await refused(w);
    const outcomes = said(w);
    w.registry.put({ ...(w.registry.get(ID) as FerretRecord), harnessConversation: 'conv-old' } as never);

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
    expect(outcomes).toEqual(['ran-before']);
  });

  test('every outcome is one closed sentence with the ferret id and no task text', () => {
    const lines: { level: string; text: string; fields: unknown }[] = [];
    const log = {
      info: (text: string, fields: unknown) => void lines.push({ level: 'info', text, fields }),
      warn: (text: string, fields: unknown) => void lines.push({ level: 'warn', text, fields }),
    };
    for (const outcome of ['typed', 'failed', 'begun', 'doubt', 'stopped-by-hand', 'ran-before'] as const)
      logOwedFirstTask(log as never, ID, outcome);
    expect(lines).toHaveLength(6);
    for (const line of lines) {
      expect(line.fields).toMatchObject({ ferret: ID });
      expect(line.text).not.toContain(TASK);
    }
  });
});

describe('two ferrets, and a daemon that restarts right after', () => {
  test('two ferrets waiting for ONE approval each get their own task, once', async () => {
    const w = await world();
    (w.ports as { launchSteps: unknown }).launchSteps = {
      sealed: () => true,
      stores: () => [],
      guards: () => [
        {
          id: 'fixture-approval',
          beforePane: async () => ({
            allow: false,
            code: 'refused',
            reason: 'the repository files wait for an approval',
          }),
        } satisfies LaunchGuard,
      ],
    };
    const second = IDS[1] as FerretId;
    expect((await w.service.start({ folder: '/work', by: 'owner', prompt: 'Task one.' }, PERSON_ORIGIN)).ok).toBe(
      false,
    );
    expect((await w.service.start({ folder: '/work', by: 'owner', prompt: 'Task two.' }, PERSON_ORIGIN)).ok).toBe(
      false,
    );
    (w.ports as { launchSteps: unknown }).launchSteps = { sealed: () => true, stores: () => [], guards: () => [] };

    // One approval resumes both, as the repository-files feature does: automatic, no message, the person's origin.
    const both = await Promise.all(
      [ID, second].map(id => w.service.resume(id, undefined, { origin: PERSON_ORIGIN, automatic: true })),
    );

    expect(both.every(result => result.ok)).toBe(true);
    expect(typed(w).toSorted()).toEqual(
      [turnFileInstruction(turnFile(w, ID, 1)), turnFileInstruction(turnFile(w, second, 1))].toSorted(),
    );
  });

  test('a restart right after the approval types nothing again (the crash recovery finds it settled)', async () => {
    const before = await world();
    await refused(before);
    expect((await resume(before)).ok).toBe(true);
    expect(typed(before)).toEqual([first(before)]);

    const after = await world([before.registry.get(ID) as FerretRecord], before.reuse);
    const runner = after.runner;
    expect(await after.service.recoverFirstTurn(ID, runner)).toBe('settled');
    expect(after.runner.deliveries).toHaveLength(0);
  });
});

describe('a message that follows the first task goes to a BUSY ferret the way a send does', () => {
  /** After the first task the pane is busy: `deliver` refuses it (as the real panes do), the queue takes the message. */
  function busyAfterFirst(w: World): void {
    const deliver = w.runner.deliver.bind(w.runner);
    let delivered = 0;
    w.runner.deliver = async (...args: Parameters<typeof deliver>) => {
      delivered += 1;
      if (delivered > 1) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'busy' });
      return await deliver(...args);
    };
  }

  test('the message is queued, told as carried, and the resume is ok at once (no waiting on a refusing pane)', async () => {
    const w = await world();
    await refused(w);
    busyAfterFirst(w);
    const carried: string[] = [];

    const result = await resume(w, 'Restart notice.', text => carried.push(text));

    expect(result.ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
    expect(queued(w)).toEqual([turnFileInstruction(turnFile(w, ID, 2))]);
    expect(carried).toHaveLength(1);
    expect(w.registry.get(ID)?.state).toBe('working');
  });

  test('a message the queue left TYPED in the input box is never typed again, and is said so', async () => {
    const w = await world();
    await refused(w);
    w.runner.queueOutcome = 'typed';
    const carried: unknown[] = [];

    const result = await resume(w, 'Restart notice.', line => void carried.push(line));

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error.reason).toContain('input box');
    expect(typed(w)).toEqual([first(w)]);
    expect(queued(w)).toHaveLength(1);
    // Its line lies in the box, so whoever carries the message is told which line that is.
    expect(carried).toEqual([told(w)]);
    // The ferret runs, with its first task: it is not stopped and not relaunched.
    expect(w.registry.get(ID)?.state).toBe('working');
  });

  test('a pane that was not ready for the queue falls back to deliver (up to 3 tries); a failure there says the ferret runs', async () => {
    const w = await world();
    await refused(w);
    w.runner.queue = async () => {
      throw new FakeRunnerFailure({ kind: 'not_ready', why: 'busy' });
    };
    busyAfterFirst(w);

    const result = await resume(w, 'Restart notice.');

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error.reason).toContain('send it again');
    expect(result.ok === false && result.error.reason).not.toContain('stop and resume');
    expect(w.registry.get(ID)?.state).toBe('working');
  });
});

describe('only a refusal that proves nothing was typed says "send it again"', () => {
  const inputBox = (result: Awaited<ReturnType<typeof resume>>) =>
    result.ok === false && result.error.reason.includes('input box');
  const sendAgain = (result: Awaited<ReturnType<typeof resume>>) =>
    result.ok === false && result.error.reason.includes('send it again');

  test('a queue that could not confirm it, or failed with no known kind, may have typed it: "look at its input box"', async () => {
    for (const failure of [new FakeRunnerFailure({ kind: 'unconfirmed', stranded: true }), new Error('who knows')]) {
      const w = await world();
      await refused(w);
      w.runner.queue = async () => {
        throw failure;
      };
      const carried: unknown[] = [];
      const result = await resume(w, 'Restart notice.', typed => void carried.push(typed));
      expect(inputBox(result)).toBe(true);
      expect(carried).toEqual([told(w)]);
      expect(w.registry.get(ID)?.state).toBe('working');
    }
  });

  test('a fallback deliver that could not confirm it keeps its kind: "look at its input box"', async () => {
    const w = await world();
    await refused(w);
    w.runner.queue = async () => {
      throw new FakeRunnerFailure({ kind: 'not_ready', why: 'busy' });
    };
    const deliver = w.runner.deliver.bind(w.runner);
    let delivered = 0;
    w.runner.deliver = async (...args: Parameters<typeof deliver>) => {
      delivered += 1;
      if (delivered > 1) throw new FakeRunnerFailure({ kind: 'unconfirmed', stranded: false });
      return await deliver(...args);
    };

    const carried: unknown[] = [];
    expect(inputBox(await resume(w, 'Restart notice.', typed => void carried.push(typed)))).toBe(true);
    expect(carried).toEqual([told(w)]);
  });

  test('a refusal that typed nothing (composer occupied) says "send it again"', async () => {
    const w = await world();
    await refused(w);
    w.runner.queue = async () => {
      throw new FakeRunnerFailure({ kind: 'composer_occupied', draft: '' });
    };

    const carried: unknown[] = [];
    expect(sendAgain(await resume(w, 'Restart notice.', line => void carried.push(line)))).toBe(true);
    expect(carried).toEqual([]);
  });

  test('a message turn that cannot be written after the first task says the ferret runs, not "not relaunched"', async () => {
    const w = await world();
    await refused(w);
    const session = w.ports.session;
    (w.ports as { session: unknown }).session = {
      ...session,
      revive: async () => {
        throw new Error('the disk is full');
      },
    };

    const result = await resume(w, 'Restart notice.');

    expect(sendAgain(result)).toBe(true);
    expect(result.ok === false && result.error.reason).not.toContain('relaunched');
    expect(typed(w)).toEqual([first(w)]);
  });
});

describe('the edges of the owed first task and the message that follows it', () => {
  test('a ferret whose pane handle is gone right after its first task is told the message was not handed over', async () => {
    const w = await world();
    await refused(w);
    const deliver = w.runner.deliver.bind(w.runner);
    w.runner.deliver = async (...args: Parameters<typeof deliver>) => {
      const outcome = await deliver(...args);
      const record = w.registry.get(ID) as FerretRecord;
      w.registry.put({ ...record, handle: undefined } as never);
      return outcome;
    };

    const result = await resume(w, 'Restart notice.');

    expect(result.ok === false && result.error.reason).toContain('send it again');
    expect(queued(w)).toEqual([]);
  });

  test('a runner with no queue types the message through deliver, once, and it is told as carried', async () => {
    const w = await world();
    await refused(w);
    (w.runner as { queue: unknown }).queue = undefined;
    const carried: string[] = [];

    const result = await resume(w, 'Restart notice.', text => carried.push(text));

    expect(result.ok).toBe(true);
    expect(typed(w)).toEqual([first(w), turnFileInstruction(turnFile(w, ID, 2))]);
    expect(carried).toHaveLength(1);
  });

  test('a pane that refuses the message once (busy) and takes it on the second try gets it once', async () => {
    const w = await world();
    await refused(w);
    w.runner.queue = async () => {
      throw new FakeRunnerFailure({ kind: 'not_ready', why: 'busy' });
    };
    const deliver = w.runner.deliver.bind(w.runner);
    let delivered = 0;
    w.runner.deliver = async (...args: Parameters<typeof deliver>) => {
      delivered += 1;
      if (delivered === 2) throw new FakeRunnerFailure({ kind: 'not_ready', why: 'busy' });
      return await deliver(...args);
    };
    const carried: string[] = [];

    const result = await resume(w, 'Restart notice.', text => carried.push(text));

    expect(result.ok).toBe(true);
    expect(typed(w)).toEqual([first(w), turnFileInstruction(turnFile(w, ID, 2))]);
    expect(carried).toHaveLength(1);
  });

  test('a session with no way to read the first task back types nothing of it', async () => {
    const w = await world();
    await refused(w);
    const session = w.ports.session;
    (w.ports as { session: unknown }).session = { ...session, firstTurnRecovery: undefined };

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
  });

  test('a first task that cannot be read back is a doubt: nothing is typed, and the log says so', async () => {
    const w = await world();
    await refused(w);
    const outcomes = said(w);
    const session = w.ports.session;
    (w.ports as { session: unknown }).session = {
      ...session,
      firstTurnRecovery: async () => {
        throw new Error('the turn files could not be read');
      },
    };

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
    expect(outcomes).toEqual(['doubt']);
  });

  test('a record that ended some other way (a clean exit) is not one whose start was refused: nothing is owed', async () => {
    const w = await world();
    await refused(w);
    const outcomes = said(w);
    w.registry.put({ ...(w.registry.get(ID) as FerretRecord), cause: { kind: 'clean_exit' } } as never);

    expect((await resume(w)).ok).toBe(true);

    expect(typed(w)).not.toContain(first(w));
    expect(outcomes).toEqual([]);
  });

  test('a session that writes no turn for the message hands over only the first task', async () => {
    const w = await world();
    await refused(w);
    const session = w.ports.session;
    (w.ports as { session: unknown }).session = { ...session, revive: async () => undefined };

    const result = await resume(w, 'Restart notice.');

    expect(result.ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
    expect(queued(w)).toEqual([]);
  });
});
