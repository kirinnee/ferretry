import { beforeEach, describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { epochMs, type Instant, instantFromEpochMs, milliseconds } from '@ferretry/std';
import { DeleteWarningSchema, type DeleteWarningState } from '../../../../contract/index.ts';
import {
  DELETE_WARNING_COUNT,
  DELETE_WARNING_KEY,
  DELETE_WARNING_MS,
  DeleteWarning,
  deleteWarningInput,
} from '../../../../daemon/lib/registry/delete-warning.ts';

/** The brake on its own: what is due is a list of end times, the file is one value that outlives the instance, the agenda is the stand-in. */
const DAY = 86_400_000;
const T0 = Date.parse('2026-12-28T12:00:00.000Z');
const MONTH = milliseconds(30 * DAY);

let now = T0;
let ended: number[] = [];
let file: DeleteWarningState | undefined;
let asks: StubAsksV2;
let broken: 'read' | 'write' | 'raise' | undefined;
let looks = 0;

beforeEach(() => {
  now = T0;
  ended = [T0 - 40 * DAY, T0 - 50 * DAY];
  file = undefined;
  asks = new StubAsksV2();
  broken = undefined;
  looks = 0;
});

/** A daemon's own instance: a new one is a restart. */
const boot = (): DeleteWarning =>
  new DeleteWarning({
    read: async () => {
      if (broken === 'read') throw new Error('unreadable');
      return file;
    },
    write: async state => {
      if (broken === 'write') throw new Error('disk full');
      file = state === undefined ? undefined : DeleteWarningSchema.parse(JSON.parse(JSON.stringify(state)));
    },
    due: async (cutoff: Instant, limit) => {
      looks += 1;
      return ended
        .filter(time => time <= epochMs(cutoff))
        .slice(0, limit)
        .map((time, at) => ({ id: `ferret-${String(at)}`, due: instantFromEpochMs(time) }));
    },
    asks: {
      find: async query => await asks.find(query),
      show: async id => await asks.show(id),
      close: async (id, close, meta) => await asks.close(id, close, meta),
      raise: async (input, meta) => {
        if (broken === 'raise') throw new Error('the agenda does not answer');
        return await asks.raise(input, meta);
      },
    },
    nowMs: () => now,
    log: { info: () => {} },
  });

const notices = async (state: 'open' | 'dismissed' | 'answered' = 'open'): Promise<readonly string[]> => {
  const page = await asks.find({ keyPrefix: DELETE_WARNING_KEY, state: [state], limit: 50 });
  return page.rows.map(row => row.title);
};

describe('the first time the setting finds ferrets due, the owner is told and nothing goes for a week', () => {
  test('one notice, nothing deleted for seven days, then the setting works as written and the notice goes', async () => {
    const brake = boot();
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual(['2 ferrets are due to be deleted']);
    for (const later of [60_000, DAY, 3 * DAY, DELETE_WARNING_MS - 1]) {
      now = T0 + later;
      expect([later, await brake.mayDelete(MONTH)]).toEqual([later, false]);
    }
    expect(await notices()).toHaveLength(1);
    now = T0 + DELETE_WARNING_MS;
    expect(await brake.mayDelete(MONTH)).toBe(true);
    expect(await notices()).toEqual([]);
    expect(file).toEqual({ step: 'begun' });
  });

  test('a restart neither tells it twice nor starts the week again', async () => {
    expect(await boot().mayDelete(MONTH)).toBe(false);
    now = T0 + 6 * DAY;
    expect(await boot().mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
    now = T0 + DELETE_WARNING_MS;
    expect(await boot().mayDelete(MONTH)).toBe(true);
    now += 90 * DAY;
    expect(await boot().mayDelete(MONTH)).toBe(true);
    expect(await notices()).toEqual([]);
  });

  test('a notice the owner put away is not raised again, and the week still runs', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    const [row] = (await asks.find({ keyPrefix: DELETE_WARNING_KEY, state: ['open'], limit: 5 })).rows;
    if (row === undefined) throw new Error('no notice');
    await asks.close(row.id, { reason: 'dismissed' }, { requestId: 'owner-put-away' });
    now = T0 + DAY;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual([]);
  });

  test('nothing due says nothing; the first ferret that becomes due is told then, with a week of its own', async () => {
    ended = [T0 - 29 * DAY];
    const brake = boot();
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual([]);
    expect(file).toBeUndefined();
    now = T0 + 2 * DAY;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual(['1 ferret is due to be deleted']);
    now = T0 + DELETE_WARNING_MS;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    now = T0 + 2 * DAY + DELETE_WARNING_MS;
    expect(await brake.mayDelete(MONTH)).toBe(true);
  });
});

describe('a setting changed during the week deletes nothing it was not told for', () => {
  test('switched off: nothing goes, the notice is gone, and switched on again it is told afresh', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    now = T0 + 3 * DAY;
    expect(await brake.mayDelete(undefined)).toBe(false);
    expect(await notices()).toEqual([]);
    now = T0 + 30 * DAY;
    expect(await brake.mayDelete(undefined)).toBe(false);
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
    now += DELETE_WARNING_MS - 1;
    expect(await brake.mayDelete(MONTH)).toBe(false);
  });

  test('lengthened until nothing is due: nothing goes and the notice is gone', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    now = T0 + DELETE_WARNING_MS;
    expect(await brake.mayDelete(milliseconds(300 * DAY))).toBe(false);
    expect(await notices()).toEqual([]);
  });

  test.each([20, 45])(
    'changed to %d days: told again, in the place of the first notice, with a week of its own',
    async days => {
      const brake = boot();
      await brake.mayDelete(MONTH);
      now = T0 + DELETE_WARNING_MS;
      expect(await brake.mayDelete(milliseconds(days * DAY))).toBe(false);
      expect(await notices()).toEqual(['2 ferrets are due to be deleted']);
      expect(file).toMatchObject({ step: 'told', afterMs: days * DAY });
      now += DELETE_WARNING_MS;
      expect(await brake.mayDelete(milliseconds(days * DAY))).toBe(true);
    },
  );

  test('off costs no look at the ferrets, and once begun neither does on', async () => {
    const brake = boot();
    await brake.mayDelete(undefined);
    await brake.mayDelete(undefined);
    expect(looks).toBe(0);
    file = { step: 'begun' };
    const begun = boot();
    expect(await begun.mayDelete(MONTH)).toBe(true);
    expect(await begun.mayDelete(undefined)).toBe(false);
    expect(looks).toBe(0);
  });
});

describe('what cannot be told or kept deletes nothing', () => {
  test('a notice that cannot be raised: nothing goes, however long it takes, and the week begins when it is out', async () => {
    broken = 'raise';
    const brake = boot();
    for (const later of [0, DAY, 20 * DAY]) {
      now = T0 + later;
      await expect(brake.mayDelete(MONTH)).rejects.toThrow('the agenda does not answer');
    }
    broken = undefined;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
    now = T0 + 20 * DAY + DELETE_WARNING_MS - 1;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    now += 1;
    expect(await brake.mayDelete(MONTH)).toBe(true);
  });

  test('a crash between the file and the notice: the next start tells it, once', async () => {
    broken = 'raise';
    await boot()
      .mayDelete(MONTH)
      .catch(() => undefined);
    expect(file?.step).toBe('telling');
    broken = undefined;
    now = T0 + 30 * DAY;
    expect(await boot().mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
  });

  test.each(['read', 'write'] as const)('a file it cannot %s deletes nothing', async kind => {
    broken = kind;
    await expect(boot().mayDelete(MONTH)).rejects.toThrow();
    file = { step: 'told', afterMs: 30 * DAY, startsAtMs: T0 - 1 };
    await expect(boot().mayDelete(MONTH)).rejects.toThrow();
  });

  test('a purge that a crash left half done is listed whatever its age, and is no news', async () => {
    ended = [];
    const brake = new DeleteWarning({
      read: async () => undefined,
      write: async state => {
        file = state;
      },
      due: async () => [{ id: 'half', due: instantFromEpochMs(T0 - DAY) }],
      asks,
      nowMs: () => now,
      log: { info: () => {} },
    });
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual([]);
  });
});

describe('the words', () => {
  test('they say how many, how old, that it never ran, when it begins, where to stop it and what stays', () => {
    const { title, why, context, howToResolve } = deleteWarningInput(12, 30 * DAY);
    expect(title).toBe('12 ferrets are due to be deleted');
    expect(why).toBe('Deleting starts 7 days after this notice. They stopped more than 30 days ago.');
    expect(context).toContain('It never worked until now');
    expect(context).toContain("What was said stays on this computer in the agent's own files.");
    expect(howToResolve).toContain('set deleteAfter to off for ferret in config/retention.yaml');
    expect(deleteWarningInput(1, 36 * 3_600_000).why).toBe(
      'Deleting starts 7 days after this notice. It stopped more than 36 hours ago.',
    );
    expect(deleteWarningInput(DELETE_WARNING_COUNT + 1, 30 * DAY).title).toBe(
      'More than 1000 ferrets are due to be deleted',
    );
  });
});
