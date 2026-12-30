import { describe, expect, test } from 'bun:test';
import type { DoneSaid, PendingFacts } from '../../../../contract/index.ts';
import {
  DONE_LIMIT_MS,
  DONE_PROMPT_MS,
  type DoneFerret,
  type DoneSaidPorts,
  DoneSaidService,
} from '../../../../daemon/lib/done-said/service.ts';
import type { ScreenFact } from '../../../../daemon/lib/over/judge.ts';

const T0 = Date.parse('2026-08-01T12:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString() as NonNullable<PendingFacts['lastHandedAt']>;
const QUIET: PendingFacts = { pending: 'none', owner: { waits: false } };

/** One ferret `kid` at work in launch 1, a pane that is ready once `clearAt` has come, and a file that outlives the service. */
function world() {
  const w = {
    now: 0,
    live: { launch: 1, idle: false } as DoneFerret | undefined,
    watched: true,
    clearAt: 0,
    screen: undefined as ScreenFact | undefined,
    mail: QUIET as PendingFacts,
    /** Its own log says that a turn runs. */
    writing: false,
    file: undefined as DoneSaid | undefined,
    finished: [] as { message: string | undefined; reason: string }[],
    told: [] as string[],
    shown: [] as boolean[],
    /** How often what it started was noted, and whether anything had ended by then. */
    noted: [] as string[],
    note: 'work' as 'work' | 'fail',
    warned: [] as string[],
    writes: 'work' as 'work' | 'fail',
    stop: 'work' as 'work' | 'fail',
    /** Runs while the end waits for its turn in the ferret's queue. */
    beforeQueue: async () => {},
  };
  const ports: DoneSaidPorts = {
    nowMs: () => T0 + w.now,
    sleep: async ms => {
      w.now += ms;
    },
    live: () => w.live,
    watched: () => w.watched,
    noteStarted: async ferret => {
      w.noted.push(`${ferret}, ${String(w.finished.length)} ended`);
      if (w.note === 'fail') throw new Error('no list');
    },
    everyLive: () => (w.live === undefined ? [] : ['kid']),
    read: async () => w.file,
    write: async (_ferret, said) => {
      if (w.writes === 'fail') throw new Error('no room');
      w.file = said;
    },
    remove: async () => {
      w.file = undefined;
    },
    turnRuns: async () => w.writing,
    screen: async () => w.screen ?? (w.now >= w.clearAt ? 'clear' : 'busy'),
    pending: async () => w.mail,
    finish: async (_ferret, message, reason, stands) => {
      await w.beforeQueue();
      if (!(await stands())) return false;
      if (w.stop === 'fail') throw new Error('the pane stays');
      w.finished.push({ message, reason });
      w.live = undefined;
      return true;
    },
    show: async (_ferret, stands) => {
      w.shown.push(stands);
      throw new Error('a row that cannot be shown changes nothing');
    },
    history: async (_ferret, type) => void w.told.push(type),
    warn: message => void w.warned.push(message),
  };
  return { w, start: () => new DoneSaidService(ports) };
}

describe('a done is carried out when the turn is over', () => {
  test('it is taken at once, stops nothing, and the turn’s end retires the ferret with its last words', async () => {
    const { w, start } = world();
    const service = start();
    expect(await service.keep('kid', 'first words')).toBe(true);
    expect(await service.keep('kid', 'last words')).toBe(true);
    expect([w.file !== undefined, w.finished.length]).toEqual([true, 0]);
    await service.turnEnded('kid');
    expect(w.finished).toEqual([{ message: 'last words', reason: 'completion' }]);
    expect([w.shown, w.file]).toEqual([[true, true], undefined]);
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(1);
  });

  test('what it started is noted while it still runs; a note that fails is said and holds nothing up', async () => {
    const { w, start } = world();
    const service = start();
    w.note = 'fail';
    expect(await service.keep('kid', 'words')).toBe(true);
    expect(w.noted).toEqual(['kid, 0 ended']);
    expect(w.warned).toEqual(['what kid started could not be noted: Error: no list']);
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(1);
  });

  test('a turn that ends with no done stops nobody', async () => {
    const { w, start } = world();
    await start().turnEnded('kid');
    expect(w.finished).toEqual([]);
  });

  test('a report is believed once the pane stands at its prompt; a turn that goes on is left alone', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', undefined);
    w.clearAt = DONE_PROMPT_MS * 2;
    await service.turnEnded('kid');
    expect([w.finished.length, w.file !== undefined]).toEqual([0, true]);
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(1);
  });

  test('a pane at rest is not believed while its own log says that it writes, but no log holds it past the last limit', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', undefined);
    w.writing = true;
    w.now = 60_000;
    w.live = { launch: 1, idle: true };
    await service.tick();
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(0);
    w.now = DONE_LIMIT_MS;
    await service.tick();
    expect(w.finished.length).toBe(1);
  });

  test('one at rest whose stop fails at the last limit is not tried twice in one round', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', undefined);
    Object.assign(w, { now: DONE_LIMIT_MS, live: { launch: 1, idle: true }, stop: 'fail' });
    await service.tick();
    expect([w.finished.length, w.warned.length]).toEqual([0, 1]);
  });

  test('with no report a ferret at rest is ended by the round, one at work is not', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', undefined);
    w.now = 60_000;
    await service.tick();
    expect(w.finished.length).toBe(0);
    w.live = { launch: 1, idle: true };
    await service.tick();
    expect(w.finished.length).toBe(1);
  });

  test('ten minutes are the last limit, counted from the first done, and the reason says so', async () => {
    const { w, start } = world();
    const service = start();
    w.screen = 'busy';
    await service.keep('kid', 'a');
    w.now = DONE_LIMIT_MS - 1;
    await service.keep('kid', 'b');
    await service.tick();
    expect(w.finished.length).toBe(0);
    w.now = DONE_LIMIT_MS;
    await service.tick();
    expect(w.finished[0]?.message).toBe('b');
    expect(w.finished[0]?.reason).toContain('ten minutes');
  });
});

describe('a done said twice in one turn', () => {
  test('the last words stand, and one with no words keeps the ones before it', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', 'a');
    await service.keep('kid', 'b');
    await service.keep('kid', undefined);
    await service.turnEnded('kid');
    expect(w.finished.map(each => each.message)).toEqual(['b']);
  });
});

describe('what takes a done back', () => {
  test('a message of the owner that waits, or one they wrote after it', async () => {
    for (const owner of [{ waits: true }, { waits: false, lastAt: at(5_000) }]) {
      const { w, start } = world();
      const service = start();
      await service.keep('kid', undefined);
      w.now = 9_000;
      w.mail = { pending: 'some', owner };
      await service.turnEnded('kid');
      expect([w.finished.length, w.file, w.shown, w.told.at(-1)]).toEqual([
        0,
        undefined,
        [true, false],
        'session.done_taken_back',
      ]);
    }
  });

  test('not a ferret’s letter that waits, and not what the owner wrote before it', async () => {
    const { w, start } = world();
    const service = start();
    w.now = 10_000;
    await service.keep('kid', undefined);
    w.mail = { pending: 'some', lastHandedAt: at(11_000), owner: { waits: false, lastAt: at(9_000) } };
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(1);
  });

  test('work handed to it after the done or shortly before, once the last limit comes and it is still at it', async () => {
    const at10 = async (mail: PendingFacts, screen: ScreenFact) => {
      const { w, start } = world();
      const service = start();
      await service.keep('kid', 'old words');
      Object.assign(w, { mail, screen, now: DONE_LIMIT_MS });
      await service.tick();
      return [w.finished.length, w.file !== undefined, w.told.at(-1), w.shown.at(-1)];
    };
    const more: PendingFacts = { ...QUIET, lastHandedAt: at(4_000), lastWorkAt: at(4_000) };
    const lives = [0, false, 'session.done_taken_back', false];
    expect(await at10(more, 'busy')).toEqual(lives);
    expect(await at10(more, 'unknown')).toEqual(lives);
    expect(await at10({ pending: 'unknown' }, 'busy')).toEqual(lives);
    // Typed while the command that said done still ran: it is read after that.
    expect(await at10({ ...QUIET, lastWorkAt: at(-3_000) }, 'busy')).toEqual(lives);
    expect(await at10({ pending: 'unknown' }, 'clear')).toEqual([1, false, 'session.done_said', true]);
    // Through with it and its report lost; nothing new, only a question of Ferretry's; work from long before: each ends.
    const ends = [1, false, 'session.done_said', true];
    expect(await at10(more, 'clear')).toEqual(ends);
    expect(await at10({ ...QUIET, lastHandedAt: at(4_000) }, 'busy')).toEqual(ends);
    expect(await at10({ ...QUIET, lastWorkAt: at(-DONE_LIMIT_MS) }, 'busy')).toEqual(ends);
  });

  test('a mailbox that cannot say whether the owner wrote keeps the ferret, until the last limit', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', undefined);
    w.mail = { pending: 'unknown' };
    await service.turnEnded('kid');
    expect([w.finished.length, w.file !== undefined]).toEqual([0, true]);
    w.now = DONE_LIMIT_MS;
    await service.tick();
    expect(w.finished.length).toBe(1);
  });

  test('another word of the ferret about itself', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', undefined);
    expect(await service.takeBack('kid', 'it said waiting after it')).toBe(true);
    expect(await service.takeBack('kid', 'said twice')).toBe(false);
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(0);
    expect(w.told).toEqual(['session.done_said', 'session.done_taken_back']);
  });

  test('one that is said anew while the end waits in the queue is judged by its own turn’s end', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', 'old');
    w.beforeQueue = async () => {
      w.beforeQueue = async () => {};
      w.now += 1;
      await service.keep('kid', 'new');
    };
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(0);
    await service.turnEnded('kid');
    expect(w.finished[0]?.message).toBe('new');
  });

  test('another launch', async () => {
    for (const look of ['turnEnded', 'tick'] as const) {
      const { w, start } = world();
      const service = start();
      await service.keep('kid', undefined);
      w.live = { launch: 2, idle: true };
      await service[look]('kid');
      expect([w.finished.length, w.file]).toEqual([0, undefined]);
      // Its row no longer says that it ends when this turn is over.
      expect(w.shown).toEqual([true, false]);
    }
  });
});

describe('the daemon starts again in between', () => {
  test('the done is still there and the turn’s end carries it out', async () => {
    const { w, start } = world();
    await start().keep('kid', 'words');
    await start().turnEnded('kid');
    expect(w.finished[0]?.message).toBe('words');
  });

  test('an old one: at rest with nothing typed since it is ended, at rest after new work or at work it lives', async () => {
    const cases = [
      { idle: true, handed: undefined, ended: 1 },
      { idle: true, handed: at(60_000), ended: 0 },
      { idle: false, handed: undefined, ended: 0 },
    ];
    for (const { idle, handed, ended } of cases) {
      const { w, start } = world();
      await start().keep('kid', undefined);
      w.now = DONE_LIMIT_MS * 3;
      w.live = { launch: 1, idle };
      w.mail = { ...QUIET, ...(handed === undefined ? {} : { lastHandedAt: handed }) };
      await start().tick();
      expect([w.finished.length, w.file]).toEqual([ended, undefined]);
    }
  });

  test('a file that cannot be read is no done', async () => {
    const { w, start } = world();
    const service = start();
    Object.defineProperty(w, 'file', {
      get: () => {
        throw new Error('unreadable');
      },
    });
    await service.turnEnded('kid');
    expect(w.finished.length).toBe(0);
  });
});

describe('when something fails', () => {
  test('a done that cannot be written, or of a ferret with no pane or not live, is not kept: the caller ends it at once', async () => {
    const { w, start } = world();
    w.writes = 'fail';
    expect(await start().keep('kid', undefined)).toBe(false);
    expect(w.warned.length).toBe(1);
    w.watched = false;
    expect(await start().keep('kid', undefined)).toBe(false);
    w.watched = true;
    w.live = undefined;
    expect(await start().keep('kid', undefined)).toBe(false);
    expect(w.warned.length).toBe(1);
  });

  test('a stop that fails is said and tried again half a minute later, not at each round', async () => {
    const { w, start } = world();
    const service = start();
    await service.keep('kid', undefined);
    w.now = 6_000;
    w.live = { launch: 1, idle: true };
    w.stop = 'fail';
    await service.tick();
    await service.tick();
    expect([w.warned.length, w.file !== undefined]).toEqual([1, true]);
    w.stop = 'work';
    w.now += 30_000;
    await service.tick();
    expect(w.finished.length).toBe(1);
  });
});
