import { describe, it } from 'bun:test';
import type { Task } from '@ferretry/plugin-board/contract';
import should from 'should';
import {
  BoardIndex,
  deriveActivities,
  type FerretLiveness,
  LeadsTold,
  type TaskAsks,
} from '../../../board/daemon/lib/board/index.ts';
import { boardTask, liveSession, MACHINE, rosterOf } from '../../../board/tests/support/board.ts';
import {
  detectOrphanedTasks,
  leadsToldOf,
  type OrphanMemory,
  planOrphanEscalations,
} from '../../daemon/lib/orphans.ts';
import type { FerretLetter } from '../../daemon/lib/ferret-letters.ts';
import { StuckWorkSweep } from '../../daemon/lib/stuck-sweep.ts';
import { cardUnmoved, pastItsTime, waitsNow } from '../../daemon/lib/stuck-unmoved.ts';
import type { StuckMemory } from '../../daemon/lib/stuck-work.ts';
import { taskView } from './board-fixtures.ts';
import { session } from './sweep-harness.ts';

/**
 * Is somebody on it? The Board's one answer and the Warden's two readers of it, walked together over hours: who hears what, and when.
 */

const T0 = Date.parse('2026-07-31T00:00:00.000Z');
const iso = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;

type Ferret = Omit<Partial<FerretLiveness>, 'id'>;
interface World {
  ferrets: Readonly<Record<string, Ferret>>;
  tasks: readonly Task[];
  asks?: ReadonlyMap<string, TaskAsks>;
  /** What leads were told of a ferret itself, that it rests or hangs. */
  letters?: readonly FerretLetter[];
}

const story = (minutes: number): Task['history'] =>
  [
    {
      seq: 1,
      at: iso(minutes),
      actor: { kind: 'ferret', name: 'nova', ferret: 'nova' },
      type: 'created',
      laneId: 'doing',
    },
  ] as never;
const task = (id: string, over: Parameters<typeof boardTask>[0] = {}): Task =>
  boardTask({ id, owner: 'boss', assignee: 'nova', laneId: 'doing', createdAt: iso(0), history: story(0), ...over });

const walk = (at: (minutes: number) => World) => {
  let now = 0;
  let stuck: StuckMemory | undefined;
  let orphans: OrphanMemory = {};
  let told = new LeadsTold();
  const heard: string[] = [];
  const rows = new Set<string>();
  /** How often the one item of the owner was news. */
  let news = 0;
  const fleet = () =>
    Object.entries(at(now).ferrets).map(([id, ferret]) => {
      const base = session({
        id,
        status: ferret.status === 'stopped' ? 'stopped' : 'running',
        state: {
          turnState: ferret.status === 'working' ? 'working' : 'your-turn',
          turnStateAt: ferret.lastActivityAt ?? iso(0),
        },
      });
      return { ...base, config: { ...base.config, ...(ferret.lead === undefined ? {} : { parent: ferret.lead }) } };
    });
  const judged = () => {
    const { ferrets, tasks, asks = new Map() } = at(now);
    const roster = rosterOf(Object.entries(ferrets).map(([id, ferret]) => liveSession(id, ferret)));
    const facts = deriveActivities(
      { cards: tasks, index: new BoardIndex(tasks, MACHINE), asks },
      roster,
      T0 + now * 60_000,
      undefined,
      told,
    );
    const views = tasks.map(each => {
      const { activity = 'idle', lastTouchedAt = null, loopNow } = facts.get(each.id) ?? {};
      return taskView(each, { activity, lastTouchedAt, ...(loopNow === undefined ? {} : { loopNow }) } as never);
    });
    return { views, stands: new Map([...facts].map(([id, each]) => [id, each.stands])) };
  };
  const sweeper = () =>
    new StuckWorkSweep({
      leadsTold: ({ told: tasks, ...looks }) => told.tell('stuck-work', tasks, looks),
      letters: async () => at(now).letters ?? [],
      staleTasks: async () => judged().views.filter(view => view.activity === 'stale'),
      unmoved: async asked => {
        const { views, stands } = judged();
        return views.filter(
          view =>
            !waitsNow(stands.get(view.id)) &&
            asked.some(each => each.key === `task:${view.id}` && cardUnmoved(view, each)),
        );
      },
      takeTheirTurn: async () => {
        const { views, stands } = judged();
        return views.filter(view => pastItsTime(view, stands.get(view.id), T0 + now * 60_000));
      },
      resting: async () => [],
      fleet: async () => fleet(),
      enabled: async () => true,
      mayNudge: async () => true,
      offline: async () => false,
      read: async () => stuck,
      write: async memory => {
        stuck = memory;
      },
      nudge: async (ferret, message) => {
        const ids = [...message.matchAll(/&(F\d+)/gu)].map(found => found[1]).join(' ');
        heard.push(`${String(now / HOUR)}h ${ferret}: ${ids}`);
      },
      sync: async (item, announce) => {
        if (item !== undefined) rows.add(item.subject);
        if (announce) news += 1;
      },
      now: () => iso(now),
      clientName: 'fy',
      log: () => undefined,
    });
  let sweep = sweeper();
  const nobodyOnIt = () => {
    const nowMs = T0 + now * 60_000;
    told.tell('orphans', leadsToldOf(orphans, fleet(), nowMs));
    const { views, stands } = judged();
    const board = { views: views.filter(view => view.activity === 'orphaned'), stands: stands as never };
    const plan = planOrphanEscalations({
      orphans: detectOrphanedTasks(board, fleet(), T0 + now * 60_000),
      board,
      fleet: fleet(),
      memory: orphans,
      enabled: true,
      clientName: 'fy',
      nowMs,
    });
    const next: Record<string, OrphanMemory[string]> = { ...plan.memory };
    for (const each of plan.tell) {
      heard.push(`${String(now / HOUR)}h ${each.sessionId}: nobody on ${each.taskId}`);
      next[each.taskId] = { assignee: each.assignee, via: 'owner', to: each.sessionId, at: iso(now) };
    }
    for (const row of plan.list) {
      rows.add(`nobody on ${row.id}`);
      next[row.id] = { assignee: row.assignee, via: 'list', to: 'machine', at: iso(now) };
    }
    orphans = next;
  };
  return {
    heard,
    rows,
    news: () => news,
    /** A look of both readers every five minutes until then. */
    until: async (minutes: number) => {
      for (; now <= minutes; now += 5) {
        await sweep.look();
        nobodyOnIt();
      }
    },
    /** Ferretry starts again: what is kept in memory is gone, what is on disk stays. */
    restart: () => {
      told = new LeadsTold();
      sweep = sweeper();
    },
    line: (id: string) => judged().views.find(view => view.id === id)?.loopNow,
  };
};

/** A task whose story says at each of these minutes that a ferret has it, or that it went to another one. */
const saidOf = (
  now: number,
  steps: readonly (readonly [minutes: number, by: string, to?: string])[],
  /** Somebody writes this on it at that minute. */
  note?: readonly [minutes: number, by: string, text: string],
): Task => {
  const told = steps.filter(([at]) => at <= now);
  const events = told.map(([at, by, to], index) => ({
    seq: index + 2,
    at: iso(at),
    actor: { kind: 'ferret', name: by, ferret: by },
    ...(to === undefined ? { type: 'note', text: 'I have it' } : { type: 'assigned', from: 'nova', to }),
  }));
  if (note !== undefined && note[0] <= now)
    events.push({
      seq: 99,
      at: iso(note[0]),
      actor: { kind: 'ferret', name: note[1], ferret: note[1] },
      type: 'note',
      text: note[2],
    } as never);
  const holder = told.findLast(([, , to]) => to !== undefined)?.[2] ?? 'nova';
  return task('F1', { assignee: holder, history: [...story(0), ...events] as never });
};

const boss: Ferret = { lastActivityAt: iso(0) };
const works = (on: string): Ferret => ({
  status: 'working',
  lead: 'boss',
  focusCard: { id: on },
  lastActivityAt: iso(0),
});
const rests = (from = 0): Ferret => ({ lead: 'boss', lastActivityAt: iso(from) });
const gone: Ferret = { status: 'stopped', lead: 'boss', lastActivityAt: iso(0) };

describe('is somebody on it, over hours', () => {
  it('should say nothing of three tasks while their ferret works on a fourth, and tell its lead once after a day', async () => {
    const tasks = ['F1', 'F2', 'F3', 'F4'].map(id => task(id));
    const world = walk(() => ({ ferrets: { boss, nova: works('F1') }, tasks }));
    await world.until(DAY - 10);
    should(world.heard).eql([]);
    should(world.line('F2')).equal('Its ferret works on something else first');
    await world.until(DAY + 20 * HOUR);
    should(world.heard).eql(['24h boss: F2 F3 F4']);
    should([...world.rows]).eql([]);
  });

  it('should say nothing of a start that waits five hours in the line, and count its usual time from its start', async () => {
    const waiting: Ferret = {
      status: 'starting',
      lead: 'boss',
      waitsFor: 'waits for memory, 2 ahead of it, starts by itself',
      lastActivityAt: iso(0),
    };
    const world = walk(now => ({
      ferrets: { boss, nova: now < 5 * HOUR ? waiting : rests(5 * HOUR) },
      tasks: [task('F1')],
    }));
    await world.until(4 * HOUR);
    should(world.line('F1')).equal('Waits for the computer, 2 ahead of it');
    await world.until(7 * HOUR);
    should(world.heard).eql([]);
    should([...world.rows]).eql([]);
    await world.until(12 * HOUR);
    should(world.heard).have.length(1);
  });

  it('should say nothing for four days while the project is full, and nothing when the place comes free', async () => {
    const full = task('F1', { work: { kind: 'make', stage: 'stalled', resumeTo: 'work' } as never });
    const world = walk(now => ({
      ferrets: { boss, nova: now < 4 * DAY ? gone : works('F1') },
      tasks: [now < 4 * DAY ? full : task('F1')],
    }));
    await world.until(4 * DAY + HOUR);
    should(world.heard).eql([]);
    should([...world.rows]).eql([]);
  });

  it('should say nothing while its ferret waits by its own word, take its row away, and count anew when the hour has come', async () => {
    const word = { does: 'waits' as const, since: iso(20 * HOUR), until: iso(24 * HOUR) };
    const world = walk(now => ({
      ferrets: { boss, nova: { ...rests(), ...(now >= 20 * HOUR ? { word } : {}) } },
      tasks: [task('F1')],
    }));
    await world.until(20 * HOUR - 5);
    const before = [...world.heard];
    should(before).have.length(1);
    should(world.rows.size).be.above(0);
    world.rows.clear();
    await world.until(24 * HOUR - 10);
    should(world.line('F1')).equal('Its ferret waits until Jul 31, 5:00 PM PDT');
    should([...world.rows]).eql([]);
    await world.until(27 * HOUR);
    should(world.heard).eql(before);
    await world.until(29 * HOUR);
    should(world.heard).have.length(2);
  });

  it('should tell each lead once, after a day, of a task whose ferret says again and again that it waits', async () => {
    // Each hour ten minutes of work on another task, then fifty minutes of waiting, by a new word each time.
    const nova = (now: number): Ferret => {
      const hour = Math.floor(now / HOUR) * HOUR;
      const rest = hour + 10;
      if (now < rest) return { ...works('F1'), lastActivityAt: iso(hour) };
      const word = { does: 'waits' as const, since: iso(rest), until: iso(hour + HOUR) };
      return { ...rests(rest), focusCard: { id: 'F1' }, word };
    };
    const world = walk(now => ({
      ferrets: { top: boss, boss: { ...boss, lead: 'top' }, nova: nova(now) },
      tasks: [task('F1'), task('F2')],
    }));
    await world.until(DAY - 10);
    should(world.heard).eql([]);
    should(world.line('F2')).startWith('Its ferret waits until ');
    await world.until(5 * DAY);
    should(world.heard.map(each => each.replace(/^\S+ /u, ''))).eql(['boss: F2', 'top: F2']);
    should(world.heard[0]).startWith('28h ');
  });

  it('should tell of a task whose start was refused, which no free place starts', async () => {
    const outcome = { kind: 'refused', code: 'start-refused', why: 'five tries', after: 1 };
    const intent = { id: 1, kind: 'start', key: 'k', config: 'c', attempt: 5, outcome };
    const refused = task('F1', {
      assignee: null,
      work: { kind: 'act', stage: 'stalled', resumeTo: 'work', intent } as never,
    });
    const world = walk(() => ({ ferrets: { boss }, tasks: [refused] }));
    await world.until(HOUR);
    should(world.line('F1')).equal(undefined);
    await world.until(10 * DAY);
    should(world.heard).have.length(1);
    should(world.heard[0]).match(/^216\S*h boss: F1$/u);
  });

  it('should say that nobody is on a task at the look at which the one that was told ends', async () => {
    // Told five minutes before: it still has its time.
    const end = 6 * HOUR + 10;
    const untilEnd = (now: number): Ferret => (now < end ? {} : { status: 'stopped' });
    const alone = walk(now => ({
      ferrets: { nova: { lastActivityAt: iso(0), ...untilEnd(now) } },
      tasks: [task('F1')],
    }));
    const led = walk(now => ({
      ferrets: { boss: { ...boss, ...untilEnd(now) }, nova: { ...rests(), ...untilEnd(now) } },
      tasks: [task('F1')],
    }));
    for (const world of [alone, led]) {
      await world.until(end - 5);
      should(world.heard).have.length(1);
      should([...world.rows]).eql([]);
      await world.until(end);
      should([...world.rows]).eql(['nobody on F1']);
    }
  });

  /** boss leads nova and top leads boss; the first letter comes to boss at six hours. */
  const TOLD = 6 * HOUR + 5;
  const led = (over: Partial<Record<'top' | 'boss' | 'nova', Ferret>> = {}): World['ferrets'] => ({
    top: over.top ?? boss,
    boss: { ...boss, lead: 'top', ...over.boss },
    nova: over.nova ?? rests(),
  });
  const names = (heard: readonly string[]) => heard.map(each => each.replace(/^\S+ /u, ''));

  it('should be silent at both readers while its lead has it and works on something else, for a day', async () => {
    // A ferret with no lead of its own: the task is said to have nobody at work on it, and its owner boss hears that at once.
    const alone: Ferret = { status: 'stopped', lastActivityAt: iso(0) };
    for (const nova of [rests(), alone]) {
      const at = nova === alone ? 5 : TOLD + 5;
      const world = walk(now => ({
        ferrets: led({ boss: now < at ? {} : { status: 'working', lastActivityAt: iso(at) }, nova }),
        tasks: [saidOf(now, [[at, 'boss']])],
      }));
      await world.until(at + 5);
      should(world.line('F1')).equal('Boss has it');
      world.restart();
      await world.until(at + DAY - 10);
      should(world.heard).have.length(1);
      should([...world.rows]).eql([]);
      await world.until(at + DAY + 5);
      should(world.heard).have.length(2);
      should(world.heard[1]).containEql(' top: ');
    }
  });

  it('should tell the next lead above when the one that has it rests for two hours', async () => {
    const world = walk(now => ({ ferrets: led(), tasks: [saidOf(now, [[TOLD + 5, 'boss']])] }));
    await world.until(TOLD + 5 + 2 * HOUR - 5);
    should(world.heard).have.length(1);
    await world.until(TOLD + 5 + 2 * HOUR);
    should(names(world.heard)).eql(['boss: F1', 'top: F1']);
  });

  it('should tell its lead of a helper that had it and rests, without the usual wait', async () => {
    const at = 3 * HOUR;
    const world = walk(now => ({ ferrets: led(), tasks: [saidOf(now, [[at, 'nova']])] }));
    await world.until(at + 2 * HOUR - 5);
    should(world.heard).eql([]);
    await world.until(at + 2 * HOUR + 5);
    should(names(world.heard)).eql(['boss: F1']);
  });

  it('should tell its lead once, and never the ferret itself, when somebody stopped the one that had it', async () => {
    const end = 3 * HOUR;
    for (const [lead, words] of [
      ['boss', 'boss: F1'],
      [undefined, 'boss: nobody on F1'],
    ] as const) {
      const nova = (now: number): Ferret => ({
        ...(now < end ? { status: 'working', focusCard: { id: 'F2' } } : { status: 'stopped' }),
        lastActivityAt: iso(now < end ? 0 : end),
        ...(lead === undefined ? {} : { lead }),
      });
      const world = walk(now => ({ ferrets: { boss, nova: nova(now) }, tasks: [saidOf(now, [[HOUR, 'nova']])] }));
      await world.until(end);
      should(world.heard).eql([]);
      await world.until(3 * DAY);
      should(names(world.heard)).eql([words]);
      should(world.rows.size).equal(1);
    }
  });

  it('should tell the next lead above once when five ferrets had it in turn for a day in all', async () => {
    const turns = ['ava', 'ben', 'cleo', 'dan', 'eve'].flatMap((name, at) => [
      [HOUR + at * 5 * HOUR, 'boss', name] as const,
      [HOUR + at * 5 * HOUR + 5, name] as const,
    ]);
    const helpers = Object.fromEntries(['ava', 'ben', 'cleo', 'dan', 'eve'].map(name => [name, works('F2')]));
    const world = walk(now => ({ ferrets: { ...led(), ...helpers }, tasks: [saidOf(now, turns)] }));
    await world.until(DAY + HOUR);
    should(world.heard).eql([]);
    await world.until(DAY + HOUR + 10);
    should(names(world.heard)).eql(['boss: F1']);
  });

  it('should count the word that its ferret rests or hangs as the one message about every task of that ferret', async () => {
    const at = 4 * HOUR;
    const letters = (now: number): readonly FerretLetter[] =>
      now < at ? [] : [{ ferret: 'nova', to: 'boss', at: iso(at) }];
    const world = walk(now => ({ ferrets: led(), tasks: [task('F1'), task('F2')], letters: letters(now) }));
    await world.until(TOLD);
    // Boss had its ten minutes since that word: the next one above is told, once, of both.
    should(names(world.heard)).eql(['top: F1 F2']);
    await world.until(DAY);
    should(names(world.heard)).eql(['top: F1 F2']);
    should(world.rows.size).equal(1);
  });

  it('should tell nobody a second time who heard of the ferret before the word was handed on to the next lead', async () => {
    const world = walk(now => ({
      ferrets: led(),
      tasks: [task('F1')],
      letters: now < 4 * HOUR ? [] : [{ ferret: 'nova', to: 'top', at: iso(4 * HOUR) }],
    }));
    await world.until(DAY);
    should(world.heard).eql([]);
    should(world.rows.size).equal(1);
  });

  it('should tell its lead of a task on which something happened after the word that its ferret rests', async () => {
    const letters: readonly FerretLetter[] = [{ ferret: 'nova', to: 'boss', at: iso(HOUR) }];
    const world = walk(now => ({
      ferrets: led(),
      tasks: [saidOf(now, [[2 * HOUR, 'boss', 'nova']])],
      letters: now < HOUR ? [] : letters,
    }));
    await world.until(9 * HOUR);
    should(names(world.heard)).eql(['boss: F1', 'top: F1']);
  });

  it('should end the word of a ferret when its lead hears that it hangs, and tell that lead no second time', async () => {
    const at = 3 * HOUR;
    const world = walk(now => ({
      ferrets: led({ nova: works('F2') }),
      tasks: [saidOf(now, [[HOUR, 'nova']])],
      letters: now < at ? [] : [{ ferret: 'nova', to: 'boss', at: iso(at) }],
    }));
    await world.until(at - 5);
    should(world.line('F1')).equal('Nova has it');
    await world.until(at + 5);
    should(world.line('F1')).not.equal('Nova has it');
    should(world.heard).eql([]);
  });

  /** nova writes at zero hours what the task waits for. */
  const waitsFor = (kind: string): Task =>
    task('F1', { worldBlocks: [{ kind, on: null, freedBy: 'owner', since: iso(0), note: 'the key' }] as never });

  it('should tell each lead once, after a day, of a task that waits for the owner with no question open, or for something outside', async () => {
    for (const kind of ['decision', 'access']) {
      const world = walk(() => ({ ferrets: led(), tasks: [waitsFor(kind)] }));
      await world.until(DAY - 5);
      should(world.heard).eql([]);
      should([...world.rows]).eql([]);
      await world.until(DAY + 5);
      should(names(world.heard)).eql(['boss: F1']);
      should([...world.rows]).eql([]);
      await world.until(3 * DAY);
      should(names(world.heard)).eql(['boss: F1', 'top: F1']);
      should(world.rows.size).equal(1);
    }
  });

  it('should be silent for as long as the question is open, and for another day when its lead has it', async () => {
    const asks = new Map([['F1', { open: [{ ferret: 'nova', id: 'A9' }] }]]) as never;
    const asked = walk(() => ({ ferrets: led(), tasks: [waitsFor('decision')], asks }));
    await asked.until(3 * DAY);
    should([asked.heard, [...asked.rows]]).eql([[], []]);

    const at = DAY + 5;
    const mine = walk(now => ({
      ferrets: led({ boss: now < at ? {} : { status: 'working', lastActivityAt: iso(at) } }),
      tasks: [{ ...waitsFor('decision'), history: saidOf(now, [[at, 'boss']]).history }],
    }));
    await mine.until(at + DAY - 10);
    should(names(mine.heard)).eql(['boss: F1']);
    await mine.until(at + DAY + 5);
    should(names(mine.heard)).eql(['boss: F1', 'top: F1']);
  });

  it('should go on up though a ferret says again and again that it has it, and be news to the owner once', async () => {
    for (const [who, top] of [
      ['nova', DAY + HOUR + 10],
      ['boss', 2 * DAY + HOUR + 5],
    ] as const) {
      const steps: [number, string][] = [[HOUR, 'nova']];
      const world = walk(now => ({
        ferrets: led({ nova: works('F2'), boss: who === 'boss' ? { status: 'working', lastActivityAt: iso(0) } : {} }),
        tasks: [saidOf(now, steps)],
      }));
      let seen = 0;
      for (let at = 0; at <= 8 * DAY; at += 5) {
        await world.until(at);
        // Five minutes after each letter; the ferret that has it says it once a day in any case.
        if (world.heard.length > seen || (who === 'nova' && at > 0 && at % DAY === 0)) steps.push([at + 5, who]);
        seen = world.heard.length;
        if (at === top - 10) should(names(world.heard)).eql(['boss: F1']);
        if (at === top + 10) should(names(world.heard)).eql(['boss: F1', 'top: F1']);
      }
      should(names(world.heard)).eql(['boss: F1', 'top: F1']);
      should([world.rows.size, world.news()]).eql([1, 1]);
    }
  });

  it('should keep the day of a lead that has it when its helper says it too, and then rests', async () => {
    const world = walk(now => ({
      ferrets: led({
        nova: now < DAY + 2 * HOUR ? works('F2') : rests(DAY + 2 * HOUR),
        boss: { status: 'working', lastActivityAt: iso(0) },
      }),
      tasks: [
        saidOf(now, [
          [HOUR, 'nova'],
          [DAY + HOUR + 5, 'boss'],
          [DAY + HOUR + 10, 'nova'],
        ]),
      ],
    }));
    await world.until(2 * DAY + HOUR - 5);
    should(names(world.heard)).eql(['boss: F1']);
    should(world.line('F1')).equal('Boss has it');
    await world.until(8 * DAY);
    should(names(world.heard)).eql(['boss: F1', 'top: F1']);
  });

  it('should tell its lead of a task on which a note was written after a ferret said that it has it, when the day since is over', async () => {
    const world = walk(now => ({
      ferrets: led({ nova: works('F2') }),
      tasks: [saidOf(now, [[HOUR, 'nova']], [HOUR + 5, 'boss', 'Use the blue one.'])],
    }));
    await world.until(DAY + HOUR - 5);
    should(world.heard).eql([]);
    should(world.line('F1')).equal('Nova has it');
    await world.until(8 * DAY);
    should(names(world.heard)).eql(['boss: F1', 'top: F1']);
    should([world.rows.size, world.news()]).eql([1, 1]);
  });

  it('should not pass over a lead in the middle of a turn, and go on ten minutes after it', async () => {
    const turn = TOLD + 40;
    const world = walk(now => ({
      ferrets: led({
        boss:
          now >= TOLD && now < turn
            ? { status: 'working', lastActivityAt: iso(TOLD) }
            : { lastActivityAt: iso(now < turn ? 0 : turn) },
      }),
      tasks: [task('F1')],
    }));
    await world.until(turn + 5);
    should(names(world.heard)).eql(['boss: F1']);
    await world.until(turn + 10);
    should(names(world.heard)).eql(['boss: F1', 'top: F1']);
  });

  it('should tell two silent leads once each, then raise one notice, and say nothing a second time', async () => {
    const world = walk(() => ({ ferrets: led(), tasks: [task('F1')] }));
    await world.until(TOLD + 25);
    should(names(world.heard)).eql(['boss: F1', 'top: F1']);
    should(world.rows.size).equal(1);
    world.restart();
    await world.until(3 * DAY);
    should(world.heard).have.length(2);
    should(world.rows.size).equal(1);
  });

  it('should tell the lead of a task with none of the reasons once, and nothing anew after a restart', async () => {
    const world = walk(() => ({ ferrets: { boss, nova: rests() }, tasks: [task('F1')] }));
    await world.until(7 * HOUR);
    should(world.heard).have.length(1);
    world.restart();
    await world.until(7 * HOUR + 30);
    should(world.heard).have.length(1);
  });

  it('should tell the ferret whose task it is once that nobody works on it, also over a restart, and list it when that one does not answer', async () => {
    const ferrets = { boss, nova: { status: 'stopped', lastActivityAt: iso(0) } as Ferret };
    const world = walk(() => ({ ferrets, tasks: [task('F1')] }));
    await world.until(5);
    should(world.line('F1')).equal('Its lead was told');
    should([...world.rows]).eql([]);
    world.restart();
    await world.until(DAY);
    should(world.heard).eql(['0h boss: nobody on F1']);
    should([...world.rows]).eql(['nobody on F1']);
  });

  it('should tell nobody that nobody works on a task that waits for another one', async () => {
    const waits = task('F1', { dependsOn: [{ task: { id: 'F2' }, until: 'shipped' }] as never });
    const other = task('F2', { assignee: 'mara' });
    const world = walk(now => ({
      ferrets: {
        boss,
        nova: { status: 'stopped' },
        mara: { status: 'working', focusCard: { id: 'F2' }, lastActivityAt: iso(now) },
      },
      tasks: [waits, other],
    }));
    await world.until(DAY);
    should(world.heard).eql([]);
  });
});
