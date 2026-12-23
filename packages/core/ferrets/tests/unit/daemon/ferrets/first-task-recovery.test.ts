import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { PERSON_ORIGIN, type FerretId, type FerretRecord } from '../../../../contract/index.ts';
import { T0 } from '../../../../contract/testing/index.ts';
import type { SessionEffectAdmission } from '../../../../daemon/lib/session/effects/types.ts';
import { logFirstTaskRecovery } from '../../../../daemon/lib/ferrets/first-task-recovery-log.ts';
import { promptOfAssignedTask } from '../../../../daemon/lib/protocol/turn-handoff.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { started, turnFile, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * What a restart may type of a start's first task (the boot job's rule, on the service and the session files): only the
 * ferret's FIRST launch of a NEW conversation, still recent, whose first-turn effect was never begun. Everything else is
 * left alone, with the reason said. Fixture values only.
 */

type Recovery = NonNullable<NonNullable<World['ports']['session']>['firstTurnRecovery']>;

/** The service's session port, with the recovery answer a test wants (the real one is proved below). */
function answering(w: World, found: Awaited<ReturnType<Recovery>>, admitting?: SessionEffectAdmission): void {
  const session = w.ports.session;
  if (session === undefined) throw new Error('the fixture has a session port');
  (w.ports as { session: unknown }).session = {
    ...session,
    firstTurnRecovery: async () => found,
    ...(admitting === undefined ? {} : { admitFirstTurn: async () => admitting }),
  };
}

const POINTER = 'Read /x/turns/turn-001.md completely now, then follow every instruction inside it.';

async function working(w: World): Promise<FerretId> {
  const id = (await started(w, 'Build the thing.')) as FerretId;
  expect(w.registry.get(id)?.state).toBe('working');
  return id;
}

describe('recoverFirstTurn: the service decides, the ledger admits', () => {
  test('a recent first launch whose first turn was never begun is typed once through the start admission', async () => {
    const w = await world();
    const id = await working(w);
    const typed = w.runner.deliveries.length;
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'perform');
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('typed');
    expect(w.runner.deliveries.slice(typed).map(delivery => delivery.delivery.text)).toEqual([
      `${POINTER} If you have already done this task, say so and stop.`,
    ]);
  });

  test('a send that lands before the write boundary refuses the typing and leaves the ledger untouched', async () => {
    const w = await world();
    const id = await working(w);
    const typed = w.runner.deliveries.length;
    const found = { standing: 'unclaimed' as const, prompt: 'Build the thing.', instruction: POINTER };
    let asked = 0;
    const session = w.ports.session;
    (w.ports as { session: unknown }).session = {
      ...session,
      admitFirstTurn: async () => 'perform',
      // First look: untouched. At the write boundary: a later turn exists, so the premise is gone.
      firstTurnRecovery: async () => {
        asked += 1;
        return asked === 1 ? found : undefined;
      },
    };
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('failed');
    expect(asked).toBe(2);
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('a daemon that is stopping never starts the typing, so a stop cannot leave the first task begun and untyped', async () => {
    const w = await world();
    const id = await working(w);
    const typed = w.runner.deliveries.length;
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'perform');
    expect(await w.service.recoverFirstTurn(id, w.runner, () => true)).toBe('stopping');
    expect(w.runner.deliveries).toHaveLength(typed);
    // The same ferret, the daemon not stopping: typed.
    expect(await w.service.recoverFirstTurn(id, w.runner, () => false)).toBe('typed');
    expect(w.runner.deliveries).toHaveLength(typed + 1);
  });

  test('a ferret the turn watch already saw idle at its prompt is typed too, when its first task never began', async () => {
    const w = await world();
    const id = await working(w);
    await w.service.turnObserved(id, 'your-turn');
    expect(w.registry.get(id)?.state).toBe('idle');
    const typed = w.runner.deliveries.length;
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'perform');
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('typed');
    expect(w.runner.deliveries.slice(typed).map(delivery => delivery.delivery.text)).toEqual([
      `${POINTER} If you have already done this task, say so and stop.`,
    ]);
  });

  test('an idle ferret whose first task BEGAN or SETTLED is still never typed again', async () => {
    const w = await world();
    const id = await working(w);
    await w.service.turnObserved(id, 'your-turn');
    const typed = w.runner.deliveries.length;
    answering(w, { standing: 'unsettled', prompt: 'Build the thing.', instruction: POINTER });
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('begun');
    answering(w, { standing: 'settled', prompt: 'Build the thing.', instruction: POINTER });
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('settled');
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('every skip says which one it was: not running, no pane, no way to read the task back', async () => {
    const w = await world();
    const stopped = await working(w);
    await w.service.stop(stopped, 'now');
    expect(await w.service.recoverFirstTurn(stopped, w.runner)).toBe('not-running');
    expect(await w.service.recoverFirstTurn('mw7bp88g-00000009' as FerretId, w.runner)).toBe('not-running');

    const unhandled = await working(w);
    const record = w.registry.get(unhandled);
    if (record === undefined) throw new Error('the fixture ferret exists');
    w.registry.put({ ...record, handle: undefined });
    expect(await w.service.recoverFirstTurn(unhandled, w.runner)).toBe('no-pane');

    const unread = await working(w);
    const session = w.ports.session;
    (w.ports as { session: unknown }).session = { ...session, firstTurnRecovery: undefined };
    expect(await w.service.recoverFirstTurn(unread, w.runner)).toBe('unavailable');
  });

  test('a stop seen while the ledger is being re-read refuses the typing, nothing is typed', async () => {
    const w = await world();
    const id = await working(w);
    const typed = w.runner.deliveries.length;
    let stopped = false;
    let looks = 0;
    const found = { standing: 'unclaimed' as const, prompt: 'Build the thing.', instruction: POINTER };
    (w.ports as { session: unknown }).session = {
      ...w.ports.session,
      admitFirstTurn: async () => 'perform',
      // The first look is the service's; the second is the write boundary's: the stop lands DURING it.
      firstTurnRecovery: async () => {
        looks += 1;
        if (looks === 2) stopped = true;
        return found;
      },
    };
    expect(await w.service.recoverFirstTurn(id, w.runner, () => stopped)).toBe('stopping');
    expect(looks).toBe(2);
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('a stop seen only AFTER the ledger began does not claim that nothing was typed', async () => {
    const w = await world();
    const id = await working(w);
    let stopped = false;
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER });
    // The admission answers `conflict` (a failure past the write boundary's own look), and the daemon is stopping by then.
    (w.ports as { session: unknown }).session = {
      ...w.ports.session,
      admitFirstTurn: async () => {
        stopped = true;
        return 'conflict';
      },
    };
    expect(await w.service.recoverFirstTurn(id, w.runner, () => stopped)).toBe('failed');
  });

  test('a first turn the admission refuses is reported failed and types nothing', async () => {
    const w = await world();
    const id = await working(w);
    const typed = w.runner.deliveries.length;
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'conflict');
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('failed');
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('a settled first turn is left alone and one that began but never settled is never typed again', async () => {
    const w = await world();
    const id = await working(w);
    const typed = w.runner.deliveries.length;
    answering(w, { standing: 'settled', prompt: 'Build the thing.', instruction: POINTER });
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('settled');
    for (const standing of ['unsettled', 'conflict'] as const) {
      answering(w, { standing, prompt: 'Build the thing.', instruction: POINTER });
      expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('begun');
    }
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('nothing is typed when the ferret has no readable first task, when asking fails, or when it is not working', async () => {
    const w = await world();
    const id = await working(w);
    const typed = w.runner.deliveries.length;
    answering(w, undefined);
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('no-task');
    (w.ports as { session: unknown }).session = {
      ...w.ports.session,
      firstTurnRecovery: async () => {
        throw new Error('the ledger is unreadable');
      },
    };
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('unreadable');
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'perform');
    expect(await w.service.recoverFirstTurn('mw7bp88g-0000ffff' as FerretId, w.runner)).toBe('not-running');
    const session = w.ports.session;
    (w.ports as { session: unknown }).session = { ...session, firstTurnRecovery: undefined };
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('unavailable');
    (w.ports as { session: unknown }).session = session;
    await w.service.stop(id, 'now');
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('not-running');
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('a record older than the crash window is left alone, an unreadable time too', async () => {
    const w = await world();
    const id = await working(w);
    const record = w.registry.get(id) as FerretRecord;
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'perform');
    const typed = w.runner.deliveries.length;
    const launched = (at: string) => ({
      ...record,
      launches: [{ ...(record.launches?.[0] as object), at: at as never, fresh: true }],
    });
    w.registry.put(launched(new Date(Date.parse(T0) - 16 * 60_000).toISOString()) as never);
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('too-old');
    w.registry.put(launched('not a time') as never);
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('too-old');
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('a ferret that worked for hours and only just went idle is not one that lost its task, however fresh its idle time', async () => {
    const w = await world();
    const id = await working(w);
    const record = w.registry.get(id) as FerretRecord;
    const typed = w.runner.deliveries.length;
    // Launched an hour ago, idle since a moment ago, its ledger never written (a start from before the ledger existed).
    w.registry.put({
      ...record,
      state: 'idle',
      stateAt: T0,
      launches: [
        {
          ...(record.launches?.[0] as object),
          at: new Date(Date.parse(T0) - 60 * 60_000).toISOString() as never,
          fresh: true,
        },
      ],
    } as never);
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'perform');
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('too-old');
    expect(w.runner.deliveries).toHaveLength(typed);
  });

  test('a later launch (a resume or revive) and a launch that continued a conversation (a fork) are never handed the first task', async () => {
    const w = await world();
    const id = await working(w);
    const record = w.registry.get(id) as FerretRecord;
    answering(w, { standing: 'unclaimed', prompt: 'Build the thing.', instruction: POINTER }, 'perform');
    const typed = w.runner.deliveries.length;
    w.registry.put({ ...record, launchCount: 2 });
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('not-first');
    w.registry.put({ ...record, launches: [{ at: record.stateAt, fresh: false }] });
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('not-first');
    w.registry.put({ ...record, launches: undefined });
    expect(await w.service.recoverFirstTurn(id, w.runner)).toBe('not-first');
    expect(w.runner.deliveries).toHaveLength(typed);
  });
});

describe('firstTurnRecovery: only the start’s own assigned task counts', () => {
  const recovery = (w: World, id: string) => w.files.port.firstTurnRecovery?.(id as never);

  test('the start’s task, as its prompt and the pointer to it, with where its ledger stands', async () => {
    const w = await world();
    const id = await started(w, 'Build the thing.');
    const found = await recovery(w, id);
    expect(found?.prompt).toBe('Build the thing.');
    expect(found?.instruction).toContain(turnFile(w, id, 1));
    // The start typed and settled it.
    expect(found?.standing).toBe('settled');
  });

  test('a ferret with no turn one, one with a later turn, and one whose turn one has an author answer nothing', async () => {
    const w = await world();
    const none = await started(w);
    expect(await recovery(w, none)).toBeUndefined();

    const later = await started(w, 'Build the thing.');
    await w.service.stop(later as never, 'now');
    expect((await w.service.resume(later as never, 'Carry on.', { origin: PERSON_ORIGIN })).ok).toBe(true);
    expect(await recovery(w, later)).toBeUndefined();

    const authored = await started(w, 'Build the thing.');
    await w.files
      .turnStore(parseSessionId(authored))
      .writeTurn(parseSessionId(authored), 1, '# Assigned task\n\nBuild.\n', {
        kind: 'owner',
      });
    expect(await recovery(w, authored)).toBeUndefined();
  });

  test('a turn record that cannot be read refuses recovery instead of passing for no later turn', async () => {
    const w = await world();
    const id = await started(w, 'Build the thing.');
    await writeFile(`${w.folderOf(id)}/turns/turn-001.by.json`, '{ not json');
    await expect(recovery(w, id)).rejects.toThrow();
  });

  test('a turn one that is not an assigned-task document answers nothing', async () => {
    const w = await world();
    const id = await started(w, 'Build the thing.');
    await w.files.turnStore(parseSessionId(id)).writeTurn(parseSessionId(id), 1, 'Just a message.\n');
    expect(await recovery(w, id)).toBeUndefined();
    expect(promptOfAssignedTask('Just a message.\n')).toBeUndefined();
    expect(promptOfAssignedTask('# Assigned task\n\nno newline')).toBeUndefined();
    expect(promptOfAssignedTask('# Assigned task\n\nBuild.\n')).toBe('Build.');
  });
});

describe('the line a restart says about a lost first task', () => {
  test('says each reason in fixed words with the ferret and the reason, and says nothing for the ordinary cases', () => {
    const said: { level: string; message: string; fields: unknown }[] = [];
    const log = {
      info: (message: string, fields?: unknown) => void said.push({ level: 'info', message, fields }),
      warn: (message: string, fields?: unknown) => void said.push({ level: 'warn', message, fields }),
    };
    const id = 'mw7bp88g-00000001' as FerretId;
    for (const outcome of [
      'typed',
      'failed',
      'begun',
      'too-old',
      'not-first',
      'unreadable',
      'stopping',
      'not-running',
      'no-pane',
      'unavailable',
      'settled',
      'no-task',
    ] as const)
      logFirstTaskRecovery(log, id, outcome);
    expect(said.map(line => line.level + ':' + (line.fields as { recovered: string }).recovered)).toEqual([
      'info:typed',
      'warn:failed',
      'warn:begun',
      'info:too-old',
      'info:not-first',
      'warn:unreadable',
      'info:stopping',
      'info:not-running',
      'info:no-pane',
      'warn:unavailable',
    ]);
    expect(said.every(line => (line.fields as { ferret: string }).ferret === id)).toBe(true);
    expect(new Set(said.map(line => line.message)).size).toBe(10);
  });
});
