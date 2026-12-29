import { beforeEach, describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { noticeWordFaults, StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { type Duration, epochMs, type Instant, instantFromEpochMs, milliseconds } from '@ferretry/std';
import {
  DELETE_WARNING_KEY,
  DeleteWarningSchema,
  type DeleteWarningState,
  DUE_FERRETS_MAX,
  type DueFerret,
  type FerretId,
} from '../../../../contract/index.ts';
import {
  DELETE_WARNING_MS,
  DeleteWarning,
  deleteWarningInput,
} from '../../../../daemon/lib/registry/delete-warning.ts';

/** The brake on its own: what is due is a list of end times, the file is one value that outlives the instance, the agenda is the stand-in. */
const DAY = 86_400_000;
const T0 = Date.parse('2026-12-28T12:00:00.000Z');
const MONTH = milliseconds(30 * DAY);
const ZONE = 'America/Los_Angeles';

let now = T0;
let ended: number[] = [];
let file: DeleteWarningState | undefined;
let asks: AsksApiV2;
let owner: AsksApiV2;
let broken: 'read' | 'write' | 'raise' | 'show' | 'switch' | 'close' | undefined;
let looks = 0;
let switched = 0;
let kept: ReadonlySet<string> = new Set();
/** Let go, and staying one more day. */
let stays: ReadonlySet<string> = new Set();
const UNTIL = instantFromEpochMs(T0 + DAY);

beforeEach(() => {
  now = T0;
  ended = [T0 - 50 * DAY, T0 - 40 * DAY];
  file = undefined;
  const store = new StubAsksV2Store();
  asks = new StubAsksV2(store, 'ferrets');
  owner = new StubAsksV2(store, 'agenda');
  broken = undefined;
  looks = 0;
  switched = 0;
  kept = new Set();
  stays = new Set();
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
    kept: async id => kept.has(id),
    staysUntil: async id => (stays.has(id) ? UNTIL : undefined),
    describe: async id =>
      id === 'ferret-0' ? { name: 'zelda', title: 'Mend the gate', folder: '/w/garden' } : undefined,
    asks: {
      find: async query => await asks.find(query),
      show: async id => {
        if (broken === 'show') throw new Error('the agenda does not answer');
        return await asks.show(id);
      },
      close: async (id, close, meta) => {
        if (broken === 'close') throw new Error('the agenda does not answer');
        await asks.close(id, close, meta);
      },
      raise: async (input, meta) => {
        if (broken === 'raise') throw new Error('the agenda does not answer');
        return await asks.raise(input, meta);
      },
    },
    switchOff: async () => {
      if (broken === 'switch') throw new Error('retention.yaml could not be changed');
      switched += 1;
    },
    nowMs: () => now,
    zone: ZONE,
    log: { info: () => {} },
  });

const openRows = async () =>
  (await asks.find({ keyPrefix: DELETE_WARNING_KEY, state: ['open'], limit: 50 })).rows.map(row => row);
const notices = async (): Promise<readonly string[]> => (await openRows()).map(row => row.title);
const theNotice = async () => {
  const [row, ...others] = await openRows();
  if (row === undefined || others.length > 0) throw new Error('not one notice');
  return row.id;
};
/** The owner's yes, as the door gives it. */
const yes = async (brake: DeleteWarning): Promise<void> => {
  expect(await brake.begin(await theNotice())).toBe(true);
};

/** The computer runs for a week: a look a day, each by `boot` or by one instance. Answers what every look said. */
const aWeek = async (look: () => Promise<boolean>): Promise<readonly boolean[]> => {
  const said: boolean[] = [];
  for (let day = 1; day <= 7; day += 1) {
    now += DAY;
    said.push(await look());
  }
  return said;
};
const ONLY_THE_LAST = [false, false, false, false, false, false, true];

describe('the first time the setting finds ferrets due, the owner is asked and nothing goes before their yes', () => {
  test('one item; the yes; seven days; then the setting works as written', async () => {
    const brake = boot();
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual(['2 ferrets are due to be deleted']);
    now = T0 + 2 * DAY;
    await yes(brake);
    expect(await brake.mayDelete(MONTH)).toBe(false);
    // As the runner asks: every minute at first, then until one millisecond is left.
    for (const later of [
      60_000,
      30 * 60_000,
      60 * 60_000,
      DAY,
      2 * DAY,
      3 * DAY,
      4 * DAY,
      5 * DAY,
      6 * DAY,
      DELETE_WARNING_MS - 1,
    ]) {
      now = T0 + 2 * DAY + later;
      expect([later, await brake.mayDelete(MONTH)]).toEqual([later, false]);
    }
    now = T0 + 2 * DAY + DELETE_WARNING_MS;
    expect(await brake.mayDelete(MONTH)).toBe(true);
    expect(await notices()).toEqual([]);
    expect(file).toEqual({ step: 'begun', afterMs: 30 * DAY });
  });

  test('never answered: nothing goes, however long the computer runs, and the notice stands', async () => {
    const brake = boot();
    for (const days of [0, 7, 8, 30, 400]) {
      now = T0 + days * DAY;
      expect([days, await brake.mayDelete(MONTH)]).toEqual([days, false]);
    }
    expect(await notices()).toHaveLength(1);
  });

  test('raised, the computer off for ten days, started again: nothing goes, the notice stands, and the week begins at the yes', async () => {
    await boot().mayDelete(MONTH);
    now = T0 + 10 * DAY;
    const again = boot();
    expect(await again.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
    await yes(again);
    expect(await again.mayDelete(MONTH)).toBe(false);
    expect(await aWeek(async () => await again.mayDelete(MONTH))).toEqual(ONLY_THE_LAST);
  });

  test('a restart neither tells it twice nor starts the week again', async () => {
    await boot().mayDelete(MONTH);
    expect(await boot().mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
    await yes(boot());
    await boot().mayDelete(MONTH);
    // Every look is a daemon of its own.
    expect(await aWeek(async () => await boot().mayDelete(MONTH))).toEqual(ONLY_THE_LAST);
    expect(await notices()).toEqual([]);
    now += 90 * DAY;
    expect(await boot().mayDelete(MONTH)).toBe(true);
    expect(await notices()).toEqual([]);
  });

  test.each(['dismiss', 'resolve'] as const)(
    'closing the item with no yes (%s) starts nothing, however long, and it asks again a week later',
    async action => {
      const brake = boot();
      await brake.mayDelete(MONTH);
      await owner.ownerAction({ action, ask: await theNotice() }, { requestId: 'away', by: 'host' });
      expect(await brake.mayDelete(MONTH)).toBe(false);
      expect(file?.step).toBe('away');
      now += 6 * DAY;
      expect([await boot().mayDelete(MONTH), await notices()]).toEqual([false, []]);
      now += DAY;
      const again = boot();
      expect([await again.mayDelete(MONTH), await notices()]).toEqual([false, ['2 ferrets are due to be deleted']]);
      expect(await aWeek(async () => await again.mayDelete(MONTH))).not.toContain(true);
    },
  );

  test('a yes to an item that does not ask any more, or for another age, starts nothing; a repeat starts no second week', async () => {
    const brake = boot();
    expect(await brake.begin('A1')).toBe(false);
    await brake.mayDelete(MONTH);
    const first = await theNotice();
    now += 60_000;
    await brake.mayDelete(milliseconds(20 * DAY));
    expect([await brake.begin(first), file?.step]).toEqual([false, 'told']);
    const second = await theNotice();
    expect(await brake.begin(second)).toBe(true);
    const started = file;
    now += 60_000;
    expect([await brake.begin(second), file]).toEqual([false, started]);
    expect((await asks.show(second))?.state).not.toBe('open');
  });

  test('Never delete any: the setting goes off, the item goes, and on again it is asked afresh', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    const asked = await theNotice();
    broken = 'switch';
    await expect(brake.never()).rejects.toThrow('could not be changed');
    expect([await theNotice(), file?.step]).toEqual([asked, 'told']);
    broken = undefined;
    await brake.never();
    expect([switched, await notices(), file]).toEqual([1, [], undefined]);
    expect((await brake.list('due')).deleteAfterMs).toBeNull();
    now += 60_000;
    expect(await brake.mayDelete(undefined)).toBe(false);
    expect([await brake.mayDelete(MONTH), await notices()]).toEqual([false, ['2 ferrets are due to be deleted']]);
  });

  test('an item that cannot be closed after the yes costs nothing: the week runs all the same', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    broken = 'close';
    await yes(brake);
    expect(await aWeek(async () => await brake.mayDelete(MONTH))).toEqual(ONLY_THE_LAST);
  });

  test('a clock that leaps ahead costs one day of the week, not all of it; one that goes back costs nothing', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    await yes(brake);
    await brake.mayDelete(MONTH);
    const left = () => (file?.step === 'counting' ? file.leftMs / DAY : file?.step);
    now += 4 * 365 * DAY;
    expect([await brake.mayDelete(MONTH), left()]).toEqual([false, 6]);
    now -= 4 * 365 * DAY;
    expect([await brake.mayDelete(MONTH), left()]).toEqual([false, 6]);
    // The computer was off for a month: the owner had no app to press Keep in.
    now += 30 * DAY;
    expect([await boot().mayDelete(MONTH), left()]).toEqual([false, 5]);
    const again = boot();
    const said = await aWeek(async () => await again.mayDelete(MONTH));
    expect(said.slice(0, 5)).toEqual([false, false, false, false, true]);
  });

  test('looks within the hour write nothing, and what they saw is counted all the same', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    await yes(brake);
    await brake.mayDelete(MONTH);
    const first = file;
    for (let minute = 1; minute < 60; minute += 1) {
      now += 60_000;
      await brake.mayDelete(MONTH);
    }
    expect(file).toBe(first);
    now += 60_000;
    await brake.mayDelete(MONTH);
    expect(file).toMatchObject({ step: 'counting', leftMs: DELETE_WARNING_MS - 3_600_000, lookedAtMs: now });
  });

  test('a ferret that answers or puts away the notice starts no week', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    const id = await theNotice();
    const ferret = 'mxko2u9z-1234abcd';
    const refused = (act: Promise<unknown>) =>
      act.then(
        () => 'taken',
        () => 'refused',
      );
    expect(await refused(owner.answer(id, { effect: 'done' }, { requestId: 'f-1', by: ferret }))).toBe('refused');
    expect(await refused(owner.ownerAction({ action: 'dismiss', ask: id }, { requestId: 'f-2', by: ferret }))).toBe(
      'refused',
    );
    now = T0 + 30 * DAY;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect([await notices(), file?.step]).toEqual([['2 ferrets are due to be deleted'], 'told']);
  });

  test('a notice that ended without the owner is told again and starts no week', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    await asks.close(await theNotice(), { reason: 'expired' }, { requestId: 'not-the-owner' });
    now = T0 + 30 * DAY;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
    now = T0 + 60 * DAY;
    expect(await brake.mayDelete(MONTH)).toBe(false);
  });

  test('nothing due says nothing; the first ferret that becomes due is told then', async () => {
    ended = [T0 - 29 * DAY];
    const brake = boot();
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual([]);
    expect(file).toBeUndefined();
    now = T0 + 2 * DAY;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual(['1 ferret is due to be deleted']);
  });
});

describe('a setting changed before it has begun deletes nothing it was not told for', () => {
  test.each(['told', 'counting'] as const)(
    'switched off when %s: nothing goes, no notice stays, and on again it is told afresh',
    async step => {
      const brake = boot();
      await brake.mayDelete(MONTH);
      if (step === 'counting') {
        await yes(brake);
        await brake.mayDelete(MONTH);
      }
      expect(file?.step).toBe(step);
      now = T0 + 3 * DAY;
      expect(await brake.mayDelete(undefined)).toBe(false);
      expect(await notices()).toEqual([]);
      expect(file).toBeUndefined();
      now = T0 + 30 * DAY;
      expect(await brake.mayDelete(MONTH)).toBe(false);
      expect(await notices()).toHaveLength(1);
    },
  );

  test('lengthened until nothing is due: nothing goes and the notice is gone', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    expect(await brake.mayDelete(milliseconds(300 * DAY))).toBe(false);
    expect(await notices()).toEqual([]);
  });

  test.each([20, 45])('changed to %d days after the yes: asked again, with a week of its own', async days => {
    const age = milliseconds(days * DAY);
    const brake = boot();
    await brake.mayDelete(MONTH);
    await yes(brake);
    await brake.mayDelete(MONTH);
    now += 6 * DAY;
    expect(await brake.mayDelete(age)).toBe(false);
    expect(await notices()).toEqual(['2 ferrets are due to be deleted']);
    expect(file).toMatchObject({ step: 'told', afterMs: days * DAY });
    expect(await aWeek(async () => await brake.mayDelete(age))).not.toContain(true);
    await yes(brake);
    expect(await brake.mayDelete(age)).toBe(false);
    expect(await aWeek(async () => await brake.mayDelete(age))).toEqual(ONLY_THE_LAST);
  });

  test('changed while the notice still stands: one notice, the new one', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    const first = await theNotice();
    now = T0 + DAY;
    await brake.mayDelete(milliseconds(20 * DAY));
    expect(await theNotice()).not.toBe(first);
  });

  test('off costs no look at the ferrets, and once begun neither does on', async () => {
    const brake = boot();
    await brake.mayDelete(undefined);
    await brake.mayDelete(undefined);
    file = { step: 'begun', afterMs: 30 * DAY };
    const begun = boot();
    expect(await begun.mayDelete(MONTH)).toBe(true);
    expect(await begun.mayDelete(undefined)).toBe(false);
    expect(looks).toBe(0);
  });
});

describe('a yes is for the age it was given for: a pile nobody has looked at never goes', () => {
  beforeEach(() => {
    file = { step: 'begun', afterMs: 30 * DAY };
  });
  /** Asked again, a week of its own after the yes, and only then it goes. */
  const askedAfresh = async (brake: DeleteWarning, age: Duration): Promise<void> => {
    expect(await brake.mayDelete(age)).toBe(false);
    expect(await notices()).toHaveLength(1);
    expect(await aWeek(async () => await brake.mayDelete(age))).not.toContain(true);
    await yes(brake);
    expect(await aWeek(async () => await brake.mayDelete(age))).toEqual(ONLY_THE_LAST);
    expect(file).toEqual({ step: 'begun', afterMs: age as number });
  };

  test('off for half a year, then on again: asked, and nothing goes before the yes and its week', async () => {
    const brake = boot();
    expect(await brake.mayDelete(MONTH)).toBe(true);
    expect(await brake.mayDelete(undefined)).toBe(false);
    expect(file).toBeUndefined();
    now += 180 * DAY;
    await askedAfresh(boot(), MONTH);
  });

  test('Never pressed after it had begun is forgotten too, also with no pass in between', async () => {
    const brake = boot();
    expect(await brake.mayDelete(MONTH)).toBe(true);
    await brake.never();
    expect([switched, file]).toEqual([1, undefined]);
    await askedAfresh(brake, MONTH);
  });

  test('a shorter age is asked', async () => {
    await askedAfresh(boot(), milliseconds(7 * DAY));
  });

  test('a longer age goes on and is the one to go by from then on: back to the old one is asked', async () => {
    const brake = boot();
    expect(await brake.mayDelete(milliseconds(45 * DAY))).toBe(true);
    expect(file).toEqual({ step: 'begun', afterMs: 45 * DAY });
    expect(await notices()).toEqual([]);
    await askedAfresh(brake, MONTH);
  });

  test('a longer age that cannot be written down deletes nothing', async () => {
    broken = 'write';
    await expect(boot().mayDelete(milliseconds(45 * DAY))).rejects.toThrow('disk full');
  });
});

describe('what cannot be told or kept deletes nothing', () => {
  test('a notice that cannot be raised: nothing goes, however long it takes, and it is told once it can be', async () => {
    broken = 'raise';
    const brake = boot();
    for (const later of [0, DAY, 20 * DAY]) {
      now = T0 + later;
      await expect(brake.mayDelete(MONTH)).rejects.toThrow('the agenda does not answer');
    }
    broken = undefined;
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toHaveLength(1);
  });

  test('a notice that cannot be read starts no week', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    broken = 'show';
    now = T0 + 30 * DAY;
    await expect(brake.mayDelete(MONTH)).rejects.toThrow('the agenda does not answer');
    broken = undefined;
    expect([await brake.mayDelete(MONTH), file?.step]).toEqual([false, 'told']);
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
    file = { step: 'counting', afterMs: 30 * DAY, leftMs: 1, lookedAtMs: T0 - DAY };
    await expect(boot().mayDelete(MONTH)).rejects.toThrow();
  });

  test('a purge that a crash left half done is listed whatever its age, and is no news', async () => {
    const brake = new DeleteWarning({
      read: async () => undefined,
      write: async () => {},
      due: async () => [{ id: 'half', due: instantFromEpochMs(T0 - DAY) }],
      kept: async () => false,
      staysUntil: async () => undefined,
      describe: async () => undefined,
      asks,
      switchOff: async () => {},
      nowMs: () => now,
      zone: ZONE,
      log: { info: () => {} },
    });
    expect(await brake.mayDelete(MONTH)).toBe(false);
    expect(await notices()).toEqual([]);
  });
});

describe('the list on the notice', () => {
  test('what is due now, as its documents say it, and which of them are kept; a kept one keeps the notice standing', async () => {
    const brake = boot();
    await brake.mayDelete(MONTH);
    kept = new Set(['ferret-1']);
    const { ferrets, total, deleteAfterMs, begins } = await brake.list('due');
    expect([total, deleteAfterMs, begins]).toEqual([2, 30 * DAY, 'asks']);
    expect((await brake.list('due')).ask).toBe(await theNotice());
    expect(ferrets).toEqual([
      {
        id: 'ferret-0',
        name: 'zelda',
        title: 'Mend the gate',
        folder: 'w/garden',
        endedAt: instantFromEpochMs(ended[0] ?? 0),
        kept: false,
      },
      { id: 'ferret-1', endedAt: instantFromEpochMs(ended[1] ?? 0), kept: true },
    ] as unknown as DueFerret[]);
    expect((await brake.list('due')).kept).toBe(1);
    stays = new Set(['ferret-0']);
    expect((await brake.list('due')).ferrets.map(each => each.staysUntil)).toEqual([UNTIL, undefined]);
    kept = new Set(['ferret-0', 'ferret-1']);
    await brake.mayDelete(MONTH);
    expect(await notices()).toHaveLength(1);
  });

  test('in the first minute after a start it is made for the age the owner was told; off, it is empty', async () => {
    await boot().mayDelete(MONTH);
    const again = boot();
    expect((await again.list('due')).ferrets).toHaveLength(2);
    await again.mayDelete(undefined);
    expect(await again.list('due')).toEqual({ ferrets: [], total: 0, kept: 0, deleteAfterMs: null });
    // Not known yet is never said to be off.
    expect(await boot().list('due')).toEqual({ ferrets: [], total: 0, kept: 0 });
  });

  test('more than one answer may hold is said', async () => {
    ended = Array.from({ length: DUE_FERRETS_MAX + 1 }, (_, at) => T0 - 50 * DAY + at);
    const brake = boot();
    await brake.mayDelete(MONTH);
    const { ferrets, total } = await brake.list('due');
    expect([ferrets.length, total]).toEqual([DUE_FERRETS_MAX, DUE_FERRETS_MAX + 1]);
    // "All" is every one, also those one answer does not list.
    expect(await brake.everyOne('due')).toHaveLength(DUE_FERRETS_MAX + 1);
  });

  test('every archived one, also what is not due yet and with the setting off; and when it begins', async () => {
    ended = [T0 - 50 * DAY, T0 - 2 * DAY];
    const brake = boot();
    await brake.mayDelete(undefined);
    expect(await brake.list('archived')).toMatchObject({ total: 2, deleteAfterMs: null });
    expect(await brake.everyOne('due')).toEqual([]);
    expect(await brake.everyOne('archived')).toHaveLength(2);
    await brake.mayDelete(MONTH);
    expect(await brake.everyOne('due')).toHaveLength(1);
    await yes(brake);
    await brake.mayDelete(MONTH);
    expect((await brake.list('archived')).begins).toBe(instantFromEpochMs(T0 + DELETE_WARNING_MS));
    await aWeek(async () => await brake.mayDelete(MONTH));
    expect(await brake.list('archived')).not.toHaveProperty('begins');
  });
});

describe('the words', () => {
  const many = (count: number): readonly DueFerret[] =>
    Array.from({ length: count }, (_, at) => ({
      id: `mxko2u9z-${(at + 0x1000_0000).toString(16)}` as FerretId,
      name: `willow${String(at)}`,
      title: 'Sort the seed list by month',
      folder: 'work/garden',
      endedAt: instantFromEpochMs(Date.parse('2026-11-04T04:00:00.000Z')),
      kept: false,
    }));

  test('which ones: the first ten by name, title, folder and day, how many more, and all of them with their ids in the tab', () => {
    const input = deleteWarningInput(many(12), 30 * DAY, ZONE);
    expect(input.title).toBe('12 ferrets are due to be deleted');
    expect(input.why).toBe(
      'Nothing goes before you press the button, and then for 7 more days. They stopped more than 30 days ago.',
    );
    const lines = (input.context ?? '').split('\n').filter(line => line.startsWith('- '));
    expect(lines).toHaveLength(11);
    // The day is the owner's own, not the day in Greenwich.
    expect(lines[0]).toBe('- Willow0: Sort the seed list by month, in `work/garden`, stopped Nov 3, 2026');
    expect(lines.at(-1)).toBe('- and 2 more, in the tab "All of them"');
    const [tab, ...others] = input.tabs ?? [];
    expect(others).toEqual([]);
    expect(tab?.name).toBe('All of them');
    expect(tab?.body.split('\n')).toHaveLength(12);
    expect(tab?.body.split('\n').at(-1)).toContain('(`mxko2u9z-1000000b`)');
  });

  test('it never ran, it cannot be undone, and how to keep one or all', () => {
    const { context, howToResolve } = deleteWarningInput(many(2), 30 * DAY, ZONE);
    expect(context).toContain('It never worked until now');
    expect(context).toContain(
      'After the 7 days each one goes 30 days after it stopped, also the ones that come later, unless you keep it. You can keep one any time in Settings › Old ferrets.',
    );
    expect(context).toContain('A deleted ferret cannot be brought back.');
    expect(context).toContain("What was said stays on this computer in the agent's own files.");
    expect(howToResolve).toContain(
      'press Keep beside the ones to save, then Delete them in 7 days, or Never delete any.',
    );
    // No button of the app is the only way to say no.
    expect(howToResolve).toContain('`fy session pin` and an id from the tab');
    expect(howToResolve).toContain('deleteAfter: off for ferret in config/retention.yaml saves all');
  });

  test('one ferret, an age in hours, and a ferret whose documents cannot be read', () => {
    const { title, why, context } = deleteWarningInput(
      [{ id: 'mxko2u9z-10000000' as FerretId, endedAt: instantFromEpochMs(T0), kept: false }],
      36 * 3_600_000,
      ZONE,
    );
    expect(title).toBe('1 ferret is due to be deleted');
    expect(why).toContain('It stopped more than 36 hours ago.');
    expect(context).toContain('- A ferret, stopped Dec 28, 2026');
  });

  test.each([1, 11, DUE_FERRETS_MAX + 1])(
    '%d ferrets with long titles fit an item, and its words are plain',
    async count => {
      const long = many(count).map(ferret => ({ ...ferret, title: 'Water the `long` bed '.repeat(40) }));
      const input = deleteWarningInput(long, 30 * DAY, ZONE);
      expect(noticeWordFaults(input)).toEqual([]);
      await asks.raise(input, { requestId: `fits-${String(count)}` });
      if (count > DUE_FERRETS_MAX) {
        expect(input.title).toBe('More than 1000 ferrets are due to be deleted');
        expect(input.tabs?.[0]?.body.split('\n').at(-1)).toBe('- and more, ended later than these');
      }
    },
  );
});
