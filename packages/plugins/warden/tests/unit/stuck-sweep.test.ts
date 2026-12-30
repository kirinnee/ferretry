import { describe, it } from 'bun:test';
import should from 'should';
import type { TaskView } from '@ferretry/plugin-board/contract';
import { OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { StuckWorkSweep, type StuckSweepPorts } from '../../daemon/lib/stuck-sweep.ts';
import type { StuckItem } from '../../daemon/lib/stuck-item.ts';
import type { RestingItem, StuckMemory } from '../../daemon/lib/stuck-work.ts';
import { taskView as baseTaskView } from './board-fixtures.ts';
import { session } from './sweep-harness.ts';

const T0 = Date.parse('2026-07-31T00:00:00.000Z');
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

/** Every fixture card was made long before the Warden first looked: its only event is old. */
const oldHistory = [
  { seq: 1, at: at(-600), actor: { kind: 'ferret', ferret: 'lead' }, type: 'created', laneId: 'doing' },
] as never;
const taskView = (stored: Parameters<typeof baseTaskView>[0] = {}, derived: Parameters<typeof baseTaskView>[1] = {}) =>
  baseTaskView({ history: oldHistory, ...stored }, derived);

const withParent = (id: string, parent: string, status: 'running' | 'stopped' = 'running') => {
  const base = session({ id, status });
  return { ...base, config: { ...base.config, parent } };
};
const stale = (id = 'F1'): TaskView =>
  taskView({ owner: 'worker', assignee: 'worker', id: id as never }, { activity: 'stale' });

interface Rig {
  readonly sweep: StuckWorkSweep;
  readonly events: string[];
  readonly writes: StuckMemory[];
  readonly items: { item: StuckItem | undefined; announce: boolean }[];
  readonly logs: { type: string; data: Readonly<Record<string, unknown>> }[];
  clock: number;
  stored: StuckMemory | undefined;
}

const rig = (over: Partial<StuckSweepPorts> & { tasks?: TaskView[]; restingItems?: RestingItem[] } = {}): Rig => {
  const state: Rig = {
    events: [],
    writes: [],
    items: [],
    logs: [],
    clock: 0,
    stored: undefined,
    sweep: undefined as never,
  };
  const { tasks = [stale()], restingItems = [], ...ports } = over;
  const sweep = new StuckWorkSweep({
    staleTasks: async () => tasks,
    resting: async () => restingItems,
    unmoved: async () => [],
    reminded: async () => ({}),
    fleet: async () => [withParent('worker', 'lead'), session({ id: 'lead', status: 'running' })],
    enabled: async () => true,
    mayNudge: async () => true,
    offline: async () => false,
    read: async () => state.stored,
    write: async memory => {
      state.events.push('write');
      state.writes.push(memory);
      state.stored = memory;
    },
    nudge: async () => {
      state.events.push('nudge');
    },
    sync: async (item, announce) => {
      state.events.push('sync');
      state.items.push({ item, announce });
    },
    now: () => at(state.clock),
    clientName: 'fy',
    log: (type, data) => state.logs.push({ type, data }),
    ...ports,
  });
  return Object.assign(state, { sweep });
};

/** Looks at minute 0 (the first look), then at minute 130 minutes past the hour of grace and two periods on. */
const DUE = 60 + 240;

describe('one look at stuck work', () => {
  it('should write the first look and close the item, telling nobody', async () => {
    // Arrange
    const subject = rig();

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.stored?.firstLook).equal(at(0));
    should(subject.events).eql(['write', 'sync']);
    should(subject.items).eql([{ item: undefined, announce: false }]);
  });

  it('should write the lead step BEFORE the message is typed, and type it once', async () => {
    // Arrange
    const subject = rig();
    await subject.sweep.look();
    subject.events.length = 0;
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.events.slice(0, 2)).eql(['write', 'nudge']);
    should(subject.stored?.things['task:F1']?.lead).equal(at(DUE));
    should(subject.logs.map(log => log.type)).containEql('warden.stuck_work_told');

    // Act again: a restart or a second look never repeats the step
    subject.events.length = 0;
    subject.clock = DUE + 5;
    await subject.sweep.look();
    should(subject.events).not.containEql('nudge');
  });

  it('should list a task whose message could not be typed, and remember it was listed once the item landed', async () => {
    // Arrange
    const subject = rig({
      nudge: async () => {
        throw new Error('no composer');
      },
    });
    await subject.sweep.look();
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    const last = subject.items.at(-1);
    should(last?.item?.howToResolve).containEql('&F1');
    should(last?.announce).be.true();
    should(subject.stored?.things['task:F1']?.listed).equal(at(DUE));
    should(subject.logs).be.empty();
  });

  it('should neither list nor count a message the gate refused because the internet went', async () => {
    // Arrange
    const subject = rig({
      nudge: async () => {
        throw new OfflineRefusedError();
      },
    });
    await subject.sweep.look();
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.items.at(-1)).eql({ item: undefined, announce: false });
    should(subject.stored?.things['task:F1']?.lead).be.undefined();
  });

  it('should not announce a row that was on the item already, and close the item when the task moves', async () => {
    // Arrange
    const subject = rig();
    await subject.sweep.look();
    subject.clock = DUE;
    await subject.sweep.look();
    subject.clock = DUE + 120;
    await subject.sweep.look();
    should(subject.items.at(-1)?.item?.howToResolve).containEql('&F1');
    const joinedAt = subject.stored?.things['task:F1']?.listed;
    subject.clock = DUE + 125;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.items.at(-1)?.announce).be.false();
    should(subject.stored?.things['task:F1']?.listed).equal(joinedAt);

    // Act: the task moves
    const moved = rig({ tasks: [] });
    moved.stored = subject.stored;
    moved.clock = DUE + 130;
    await moved.sweep.look();
    should(moved.items.at(-1)).eql({ item: undefined, announce: false });
    should(moved.stored?.things).eql({});
  });

  it('should say once why the item was refused, try again at the next look, and not mark the row listed', async () => {
    // Arrange
    let refuse = true;
    const subject = rig({
      nudge: async () => {
        throw new Error('no composer');
      },
      sync: async () => {
        if (refuse) throw new Error('the board is full');
      },
    });
    await subject.sweep.look();
    subject.clock = DUE;

    // Act
    await subject.sweep.look();
    subject.clock = DUE + 5;
    await subject.sweep.look();

    // Assert
    should(subject.logs.filter(log => log.type === 'warden.stuck_work_failed')).have.length(1);
    should(subject.logs[0]?.data.reason).equal('the board is full');
    should(subject.stored?.things['task:F1']?.listed).be.undefined();

    // Act: it lands
    refuse = false;
    subject.clock = DUE + 10;
    await subject.sweep.look();
    should(subject.stored?.things['task:F1']?.listed).equal(at(DUE + 10));
  });

  it('should word a refusal with no message as a plain sentence', async () => {
    // Arrange
    const subject = rig({
      nudge: async () => {
        throw new Error('no composer');
      },
      sync: async () => {
        throw new Error('');
      },
    });
    await subject.sweep.look();
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.logs[0]?.data.reason).equal('it was refused');
  });

  it('should do nothing at all while the computer is offline', async () => {
    // Arrange
    const subject = rig({ offline: async () => true });

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.events).be.empty();
  });

  it('should skip the whole look, and change nothing, when something cannot be read', async () => {
    // Arrange
    const subject = rig({
      resting: async () => {
        throw new Error('Asks is down');
      },
    });

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.events).be.empty();
    should(subject.logs).eql([{ type: 'warden.stuck_work_unread', data: { reason: 'Asks is down' } }]);
  });

  it('should word an unreadable thing with no message too', async () => {
    // Arrange
    const subject = rig({
      staleTasks: async () => {
        throw 'down';
      },
    });

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.logs[0]?.data.reason).equal('it was refused');
  });

  it('should list a resting agenda item whose ferret has ended', async () => {
    // Arrange
    const subject = rig({
      tasks: [],
      restingItems: [{ id: 'a1', ref: '^A1', title: 'Which port?', ferret: 'gone' }],
      fleet: async () => [],
    });
    await subject.sweep.look();
    subject.clock = 61;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.items.at(-1)?.item?.howToResolve).containEql('^A1');
    should(subject.items.at(-1)?.announce).be.true();
  });
});

describe('what a look says to leads and to the item', () => {
  it('should type ONE message to a lead for two things below it, and count both as told', async () => {
    // Arrange
    const typed: string[] = [];
    const subject = rig({
      tasks: [stale('F1'), stale('F2')],
      nudge: async (_ferret, message) => {
        typed.push(message);
      },
    });
    await subject.sweep.look();
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    should(typed).have.length(1);
    should(typed[0]).containEql('&F1');
    should(typed[0]).containEql('&F2');
    should(subject.stored?.things['task:F1']?.lead).equal(at(DUE));
    should(subject.stored?.things['task:F2']?.lead).equal(at(DUE));
    should(subject.stored?.things['task:F1']?.told).equal('lead');
    should(subject.logs.find(log => log.type === 'warden.stuck_work_told')?.data.things).equal(2);
  });

  it('should list both things when their one message could not be typed', async () => {
    // Arrange
    const subject = rig({
      tasks: [stale('F1'), stale('F2')],
      nudge: async () => {
        throw new Error('no composer');
      },
    });
    await subject.sweep.look();
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    const context = subject.items.at(-1)?.item?.context ?? '';
    should(context).containEql('&F1');
    should(context).containEql('&F2');
    should(subject.stored?.things['task:F1']?.lead).be.undefined();
    should(subject.stored?.things['task:F2']?.lead).be.undefined();
    should(subject.stored?.things['task:F2']?.told).be.undefined();
  });

  it('should bring the item back for a listed task after the Warden was switched off and on', async () => {
    // Arrange
    let on = true;
    const subject = rig({ enabled: async () => on });
    await subject.sweep.look();
    subject.clock = DUE;
    await subject.sweep.look();
    subject.clock = DUE + 120;
    await subject.sweep.look();
    should(subject.items.at(-1)?.announce).be.true();

    // Act: off closes the item and forgets that the row was listed
    on = false;
    subject.clock = DUE + 125;
    await subject.sweep.look();
    should(subject.items.at(-1)).eql({ item: undefined, announce: false });
    should(subject.stored?.things['task:F1']?.listed).be.undefined();

    // Act: on again
    on = true;
    subject.clock = DUE + 130;
    await subject.sweep.look();

    // Assert
    should(subject.items.at(-1)?.item?.howToResolve).containEql('&F1');
    should(subject.items.at(-1)?.announce).be.true();
  });
});

describe('a remembered card the board stopped calling stale', () => {
  it('should ask about the remembered tasks the board no longer calls stale, and only those', async () => {
    // Arrange
    const asked: string[][] = [];
    const subject = rig({
      tasks: [stale('F1')],
      unmoved: async remembered => {
        asked.push(remembered.map(task => task.key));
        return [];
      },
    });
    subject.stored = {
      firstLook: at(0),
      things: {
        'task:F1': { since: at(0) },
        'task:F2': { since: at(0) },
        'idle:x': { since: at(0) },
      },
    };

    // Act
    await subject.sweep.look();

    // Assert
    should(asked).eql([['task:F2']]);
    should(subject.stored?.things['task:F2']).be.undefined();
  });

  it('should keep the remembered task, and the row it is, while its card has not moved', async () => {
    // Arrange
    const quiet = taskView({ owner: 'worker', assignee: 'worker', id: 'F2' as never }, { activity: 'active' });
    const subject = rig({ tasks: [], unmoved: async () => [quiet] });
    subject.stored = {
      firstLook: at(0),
      things: { 'task:F2': { since: at(0), lead: at(60), listed: at(DUE) } },
    };
    subject.clock = DUE + 10;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.items.at(-1)?.item?.howToResolve).containEql('&F2');
    should(subject.stored?.things['task:F2']?.listed).equal(at(DUE));
  });

  it('should skip the whole look when the board cannot be read for them', async () => {
    // Arrange
    const subject = rig({
      tasks: [],
      unmoved: async () => {
        throw new Error('the board is down');
      },
    });
    subject.stored = { firstLook: at(0), things: { 'task:F2': { since: at(0) } } };

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.events).be.empty();
    should(subject.logs[0]?.data.reason).equal('the board is down');
  });
});

describe('a task the board reminded that answered the reminder at once', () => {
  const quietCard = (id: string) =>
    taskView({ owner: 'worker', assignee: 'worker', id: id as never }, { activity: 'active' });

  it('should become a thing from now when its card has not moved since the board reminded it', async () => {
    // Arrange
    const asked: { key: string; since: string }[][] = [];
    const subject = rig({
      tasks: [],
      reminded: async () => ({ F7: at(-30) }),
      unmoved: async remembered => {
        asked.push([...remembered]);
        return remembered.map(task => quietCard(task.key.slice('task:'.length)));
      },
    });
    subject.stored = { firstLook: at(0), things: {} };
    subject.clock = 5;

    // Act
    await subject.sweep.look();

    // Assert
    should(asked).eql([[{ key: 'task:F7', since: at(-30) }]]);
    should(subject.stored?.things['task:F7']).eql({ since: at(5) });
    should(subject.items.at(-1)?.item).be.undefined();
  });

  it('should go on counting a remembered card the board reminded AGAIN that still has not moved, and only hold one it did not', async () => {
    // Arrange
    const subject = rig({
      tasks: [],
      reminded: async () => ({ F2: at(DUE - 5), F3: at(-30) }),
      unmoved: async remembered => remembered.map(task => quietCard(task.key.slice('task:'.length))),
    });
    subject.stored = {
      firstLook: at(0),
      things: { 'task:F2': { since: at(0) }, 'task:F3': { since: at(0) } },
    };
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.stored?.things['task:F2']?.lead).equal(at(DUE));
    should(subject.stored?.things['task:F3']?.lead).be.undefined();
  });

  it('should tell nobody about a task reminded ONCE whose ferret then works for hours without a card event', async () => {
    // Arrange
    const subject = rig({
      tasks: [],
      reminded: async () => ({ F7: at(-30) }),
      unmoved: async remembered => remembered.map(task => quietCard(task.key.slice('task:'.length))),
    });
    subject.stored = { firstLook: at(0), things: {} };
    subject.clock = 5;
    await subject.sweep.look();

    // Act: five hours of looks, the board never reminds again
    for (const minute of [65, 125, 185, 245, 305]) {
      subject.clock = minute;
      await subject.sweep.look();
    }

    // Assert
    should(subject.events).not.containEql('nudge');
    should(subject.stored?.things['task:F7']).eql({ since: at(5) });
    should(subject.items.at(-1)?.item).be.undefined();
  });

  it('should tell nothing early and nothing twice when the sweep memory is lost: a remembered card is only held', async () => {
    // Arrange
    const subject = rig({
      tasks: [],
      reminded: async () => ({}),
      unmoved: async remembered => remembered.map(task => quietCard(task.key.slice('task:'.length))),
    });
    subject.stored = { firstLook: at(0), things: { 'task:F2': { since: at(0), lead: at(DUE), told: 'lead' } } };
    subject.clock = DUE + 120;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.events).not.containEql('nudge');
    should(subject.stored?.things['task:F2']).eql({ since: at(0), lead: at(DUE), told: 'lead' });
  });

  it('should leave a card the board calls orphaned to the older item: reminded or remembered, it is not taken up', async () => {
    // Arrange
    const orphan = (id: string) =>
      taskView({ owner: 'worker', assignee: 'worker', id: id as never }, { activity: 'orphaned' });
    const subject = rig({
      tasks: [],
      reminded: async () => ({ F7: at(-30), F2: at(DUE - 5) }),
      unmoved: async remembered => remembered.map(task => orphan(task.key.slice('task:'.length))),
    });
    subject.stored = { firstLook: at(0), things: { 'task:F2': { since: at(0) } } };
    subject.clock = DUE;

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.stored?.things).eql({});
    should(subject.events).not.containEql('nudge');
  });

  it('should not ask about a reminded task the board still calls stale, or one already remembered', async () => {
    // Arrange
    const asked: string[][] = [];
    const subject = rig({
      tasks: [stale('F1')],
      reminded: async () => ({ F1: at(-30), F2: at(-30) }),
      unmoved: async remembered => {
        asked.push(remembered.map(task => task.key));
        return [];
      },
    });
    subject.stored = { firstLook: at(0), things: { 'task:F2': { since: at(0) } } };

    // Act
    await subject.sweep.look();

    // Assert
    should(asked).eql([['task:F2']]);
  });

  it('should skip the whole look when the board cannot say whom it reminded', async () => {
    // Arrange
    const subject = rig({
      reminded: async () => {
        throw new Error('the board is down');
      },
    });

    // Act
    await subject.sweep.look();

    // Assert
    should(subject.events).be.empty();
    should(subject.logs[0]?.data.reason).equal('the board is down');
  });
});

describe('rows other watchers hold on the same item', () => {
  const idle = (key: string, since = at(0)) => ({
    key,
    title: `${key} stopped and never said done`,
    name: key,
    line: `${key} stopped without saying done.`,
    since,
  });

  it('should list them beside the tasks, announce them once, and remember them while they stay', async () => {
    // Arrange
    let held = [idle('idle:a')];
    const subject = rig({ tasks: [], extra: async () => held });

    // Act
    await subject.sweep.look();
    subject.clock = 5;
    await subject.sweep.look();

    // Assert
    should(subject.items[0]?.item?.howToResolve).containEql('idle:a stopped without saying done.');
    should(subject.items[0]?.announce).be.true();
    should(subject.items[1]?.announce).be.false();
    should(subject.stored?.things['idle:a']?.listed).equal(at(0));

    // Act: it leaves, the item closes, and the memory forgets it
    held = [];
    subject.clock = 10;
    await subject.sweep.look();
    should(subject.items.at(-1)).eql({ item: undefined, announce: false });
    should(subject.stored?.things).eql({});
  });

  it('should list none while the Warden is off, and skip the look when they cannot be read', async () => {
    // Arrange
    const off = rig({ tasks: [], enabled: async () => false, extra: async () => [idle('idle:a')] });
    const broken = rig({
      tasks: [],
      extra: async () => {
        throw new Error('cannot read');
      },
    });

    // Act
    await off.sweep.look();
    await broken.sweep.look();

    // Assert
    should(off.items.at(-1)?.item).be.undefined();
    should(broken.events).be.empty();
    should(broken.logs[0]?.data.reason).equal('cannot read');
  });
});
