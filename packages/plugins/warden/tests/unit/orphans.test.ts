import { describe, it } from 'bun:test';
import should from 'should';
import {
  detectOrphanedTasks,
  leadsToldOf,
  fingerprintAnomalies,
  type OrphanMemory,
  type OrphanPlanInput,
  orphanFleetKey,
  planOrphanEscalations,
  WARDEN_LABEL,
  type WardenAnomaly,
} from '../../daemon/lib/index.ts';
import { boardOf, taskView, orphanView } from './board-fixtures.ts';
import { NOW, session } from './sweep-harness.ts';

const worker = session({ id: 'worker', status: 'stopped' });
const lead = session({ id: 'lead', status: 'running' });

describe('detectOrphanedCards', () => {
  it('should flag a card the board calls orphaned, about the card and naming the ferret that left it', () => {
    // Arrange
    const board = boardOf(orphanView({ title: 'Ship the thing' }));

    // Act
    const [anomaly, ...rest] = detectOrphanedTasks(
      board,
      [{ ...worker, config: { ...worker.config, teammate: 'ada' } }],
      NOW,
    );

    // Assert
    should(rest).be.empty();
    should(anomaly).eql({
      kind: 'orphaned_card',
      sessionId: 'worker',
      fleetKey: 'card:F1',
      task: { id: 'F1' },
      teammate: 'ada',
      status: 'stopped',
      detail: '&F1 “Ship the thing” is in Doing, but its ferret :ada is stopped and nothing under it is alive',
      since: '2026-07-31T11:00:00.000Z',
      idleMinutes: 60,
      subject: 'card:F1|assignee:worker',
    });
  });

  it('should read only the board’s own verdict: a card in any other state is not orphaned', () => {
    // Arrange
    const board = boardOf(
      ...(['active', 'idle', 'stale'] as const).map((activity, index) =>
        taskView({ id: `F${index + 2}`, assignee: 'worker' }, { activity }),
      ),
    );

    // Act + Assert
    should(detectOrphanedTasks(board, [worker], NOW)).be.empty();
  });

  it('should say a ferret gone from this machine is gone, and stand it in as stopped', () => {
    // Arrange
    const board = boardOf(orphanView({ assignee: null, owner: 'vanished' }));

    // Act
    const [anomaly] = detectOrphanedTasks(board, [], NOW);

    // Assert
    should(anomaly?.sessionId).equal('vanished');
    should(anomaly?.status).equal('stopped');
    should(anomaly?.detail).endWith('its ferret vanished is no longer on this machine and nothing under it is alive');
    should(anomaly).not.have.property('teammate');
  });

  it('should carry the label, and date a never-touched card from its creation', () => {
    // Arrange
    const labelled = { ...worker, config: { ...worker.config, label: 'nightly' } };
    const view = taskView({ assignee: 'worker' }, { activity: 'orphaned', lastTouchedAt: null });

    // Act
    const [anomaly] = detectOrphanedTasks(boardOf(view), [labelled], NOW);

    // Assert
    should(anomaly?.label).equal('nightly');
    should(anomaly?.since).equal(view.createdAt);
  });

  it('should leave idle minutes out when the last touch is in the future or unreadable', () => {
    // Arrange
    const ahead = orphanView({}, '2026-08-01T00:00:00.000Z');
    const unreadable = orphanView({ id: 'F2' }, 'not a time');

    // Act
    const anomalies = detectOrphanedTasks(boardOf(ahead, unreadable), [worker], NOW);

    // Assert
    should(anomalies).have.length(2);
    for (const anomaly of anomalies) should(anomaly).not.have.property('idleMinutes');
  });

  it('should never flag a card a warden, or anything a warden spawned, was holding', () => {
    // Arrange
    const warden = session({ id: 'worker', status: 'completed', label: WARDEN_LABEL });
    const child = {
      ...session({ id: 'child', status: 'stopped' }),
      config: { ...worker.config, id: 'child', wardenLineage: true },
    };
    const board = boardOf(orphanView(), orphanView({ id: 'F2', assignee: 'child' }));

    // Act + Assert
    should(detectOrphanedTasks(board, [warden, child], NOW)).be.empty();
  });

  it('should key each card apart, so two cards one ferret left are two flags in the fingerprint', () => {
    // Arrange
    const board = boardOf(orphanView(), orphanView({ id: 'F2' }));

    // Act
    const anomalies = detectOrphanedTasks(board, [worker], NOW);

    // Assert
    should(anomalies.map(anomaly => anomaly.fleetKey)).eql([orphanFleetKey('F1'), orphanFleetKey('F2')]);
    should(fingerprintAnomalies(anomalies)).equal('orphaned_card:card:F1|orphaned_card:card:F2');
  });
});

describe('planOrphanEscalations', () => {
  const plan = (overrides: Partial<OrphanPlanInput> & { readonly board: OrphanPlanInput['board'] }) => {
    const fleet = overrides.fleet ?? [worker, lead];
    const orphans = overrides.orphans ?? detectOrphanedTasks(overrides.board, fleet, NOW);
    return planOrphanEscalations({
      memory: {},
      enabled: true,
      clientName: 'fy',
      nowMs: NOW,
      ...overrides,
      fleet,
      orphans,
    });
  };
  const told = (
    via: 'owner' | 'list' | 'notice',
    to: string,
    assignee = 'worker',
    at = '2026-07-31T11:55:00.000Z',
  ): OrphanMemory => ({ F1: { assignee, via, to, at } });

  it('should queue a message to the card’s owner ferret while it is alive', () => {
    // Act
    const result = plan({ board: boardOf(orphanView({ title: 'Ship the thing' })) });

    // Assert
    should(result.resolve).be.empty();
    should(result.list).be.empty();
    should(result.tell).have.length(1);
    const tell = result.tell[0];
    should(tell).containDeep({ taskId: 'F1', assignee: 'worker', sessionId: 'lead' });
    const text = tell?.message ?? '';
    should(text).startWith('Your task &F1 "Ship the thing" has no ferret working on it. It is waiting in Doing');
    should(text).not.containEql('[ferretry]');
    should(text).not.containEql('This notice is from Ferretry');
    should(text).containEql('its ferret worker has finished, so nothing will happen to it.');
    should(text).not.containEql('nothing under it is alive');
    should(text).containEql('`fy resume worker`');
    should(text).containEql('`fy task assign F1 <ferret>`');
    should(text).containEql('`fy task drop F1 --reason "<why>"`');
  });

  it('should list the card, when the owner ferret is finished too', () => {
    // Arrange
    const fleet = [worker, session({ id: 'lead', status: 'completed' })];

    // Act
    const result = plan({ board: boardOf(orphanView({ title: 'Ship the thing' })), fleet });

    // Assert
    should(result.tell).be.empty();
    should(result.list).eql([
      {
        id: 'F1',
        assignee: 'worker',
        line: '&F1 Ship the thing is waiting in Doing, but no ferret is assigned, so nothing will happen to it.',
        waitingSince: '2026-07-31T11:00:00.000Z',
      },
    ]);
    // Joining the list is news: it is remembered only once the item that names it has landed.
    should(result.memory).eql({});
  });

  it('should list the card when the card’s ferret owns it itself', () => {
    // Act
    const result = plan({ board: boardOf(orphanView({ owner: 'worker', assignee: null })) });

    // Assert
    should(result.tell).be.empty();
    should(result.list.map(task => task.id)).eql(['F1']);
  });

  it('should tell the ferret that owns the card, also one the person chats with: it is its work', () => {
    // Arrange
    const chat = session({ id: 'lead', status: 'running', mode: 'interactive' });

    // Act
    const result = plan({ board: boardOf(orphanView()), fleet: [worker, chat] });

    // Assert
    should(result.tell.map(each => each.sessionId)).eql(['lead']);
    should(result.list).be.empty();
  });

  it('should list a card even when nobody on this machine can be told: the item is the machine’s own', () => {
    // Act
    const result = plan({ board: boardOf(orphanView()), fleet: [] });

    // Assert
    should(result.tell).be.empty();
    should(result.list.map(task => task.id)).eql(['F1']);
    should(result.memory).eql({});
  });

  it('should fit a long title into a row, ending as every row ends', () => {
    // Arrange
    const title = 'A very long card title '.repeat(10).trim();

    // Act
    const [task] = plan({ board: boardOf(orphanView({ title })), fleet: [worker] }).list;

    // Assert
    should(task?.line.length).be.belowOrEqual(120);
    should(task?.line).startWith('&F1 A very long card');
    should(task?.line).containEql('…');
    should(task?.line).endWith(', but no ferret is assigned, so nothing will happen to it.');
  });

  it('should not tell anybody twice in one episode, and keep a listed card listed', () => {
    // Act
    const owner = plan({ board: boardOf(orphanView()), memory: told('owner', 'lead') });
    const listed = plan({ board: boardOf(orphanView()), fleet: [worker], memory: told('list', 'machine-agenda') });

    // Assert
    should(owner.tell).be.empty();
    should(owner.list).be.empty();
    should(owner.memory).eql(told('owner', 'lead'));
    should(listed.tell).be.empty();
    should(listed.list.map(task => task.id)).eql(['F1']);
    should(listed.memory).eql(told('list', 'machine-agenda'));
  });

  it('should move on to the list once the owner ferret it messaged has finished as well', () => {
    // Arrange
    const fleet = [worker, session({ id: 'lead', status: 'stopped' })];

    // Act
    const result = plan({ board: boardOf(orphanView()), fleet, memory: told('owner', 'lead') });

    // Assert
    should(result.list.map(task => task.id)).eql(['F1']);
    should(result.memory).eql({});
  });

  describe('a ghost-owned card goes to its lead, never the owner’s phone', () => {
    const under = (id: string, parent: string | undefined, status: 'running' | 'stopped' = 'running') => {
      const base = session({ id, status });
      return { ...base, config: { ...base.config, ...(parent === undefined ? {} : { parent }) } };
    };

    it('should tell the lead of the owner ferret when the owner ferret is gone too', () => {
      // Arrange: the card's owner and its ferret both finished; the owner's lead is alive.
      const fleet = [worker, under('lead', 'boss', 'stopped'), under('boss', undefined)];

      // Act
      const result = plan({ board: boardOf(orphanView()), fleet });

      // Assert
      should(result.list).be.empty();
      should(result.tell).have.length(1);
      should(result.tell[0]?.sessionId).equal('boss');
      should(result.tell[0]?.message).startWith('The task lead owned &F1');
      should(result.tell[0]?.message).containEql('You lead its owner, so pick it up');
    });

    it('should go to that lead’s lead when the lead is gone as well', () => {
      const fleet = [
        worker,
        under('lead', 'boss', 'stopped'),
        under('boss', 'top', 'stopped'),
        under('top', undefined),
      ];

      const result = plan({ board: boardOf(orphanView()), fleet });

      should(result.tell.map(tell => tell.sessionId)).eql(['top']);
      should(result.list).be.empty();
    });

    it('should tell the lead of a card the ferret that left it owns itself', () => {
      const fleet = [under('worker', 'boss', 'stopped'), under('boss', undefined)];

      const result = plan({ board: boardOf(orphanView({ owner: 'worker', assignee: null })), fleet });

      should(result.tell.map(tell => tell.sessionId)).eql(['boss']);
    });

    it('should keep the owner ferret’s own wording when the owner ferret is the one told', () => {
      const result = plan({
        board: boardOf(orphanView()),
        fleet: [worker, under('lead', 'boss'), under('boss', undefined)],
      });

      should(result.tell.map(tell => tell.sessionId)).eql(['lead']);
      should(result.tell[0]?.message).startWith('Your task &F1');
    });

    it('should move a card on to the next lead once the lead it was told has finished, not to the list', () => {
      const fleet = [worker, under('lead', 'boss', 'stopped'), under('boss', undefined)];

      const result = plan({ board: boardOf(orphanView()), fleet, memory: told('owner', 'lead') });

      should(result.tell.map(tell => tell.sessionId)).eql(['boss']);
      should(result.list).be.empty();
    });

    it('should go on to the next lead above once the one that was told had its ten minutes, and to the list after the last', () => {
      const fleet = [worker, under('lead', 'boss'), under('boss', undefined)];
      const at = '2026-07-31T11:50:00.000Z';

      const above = plan({ board: boardOf(orphanView()), fleet, memory: told('owner', 'lead', 'worker', at) });
      const last = plan({ board: boardOf(orphanView()), fleet, memory: told('owner', 'boss', 'worker', at) });

      should(above.tell.map(tell => tell.sessionId)).eql(['boss']);
      should(above.list).be.empty();
      should(last.tell).be.empty();
      should(last.list.map(task => task.id)).eql(['F1']);
    });

    it('should not count the time asleep of the ten minutes of a lead', () => {
      const fleet = [worker, under('lead', 'boss'), under('boss', undefined)];
      const memory = told('owner', 'lead', 'worker', '2026-07-31T02:55:00.000Z');
      const asleep = [{ from: '2026-07-31T02:57:00.000Z', to: '2026-07-31T11:58:00.000Z' }];
      const board = boardOf(orphanView());

      should(plan({ board, fleet, memory, asleep }).tell).be.empty();
      should(plan({ board, fleet, memory }).tell.map(tell => tell.sessionId)).eql(['boss']);
      should(leadsToldOf(memory, fleet, NOW, asleep)).eql([
        { task: 'F1', to: 'lead', at: '2026-07-31T02:55:00.000Z', hasTime: true },
      ]);
    });

    it('should go on to the next lead after a day though no look since counts as awake', () => {
      const fleet = [worker, under('lead', 'boss'), under('boss', undefined)];
      const board = boardOf(orphanView());
      const toldAgo = (minutes: number) => {
        const at = new Date(NOW - minutes * 60_000).toISOString();
        const memory = told('owner', 'lead', 'worker', at);
        const asleep = [{ from: at, to: new Date(NOW).toISOString() }];
        return {
          next: plan({ board, fleet, memory, asleep }).tell.map(tell => tell.sessionId),
          hasTime: leadsToldOf(memory, fleet, NOW, asleep).map(one => one.hasTime ?? false),
        };
      };

      should(toldAgo(24 * 60 - 1)).eql({ next: [], hasTime: [true] });
      should(toldAgo(24 * 60)).eql({ next: ['boss'], hasTime: [false] });
    });

    it('should not tell a lead twice in one episode while it is alive', () => {
      const fleet = [worker, under('lead', 'boss', 'stopped'), under('boss', undefined)];

      const result = plan({ board: boardOf(orphanView()), fleet, memory: told('owner', 'boss') });

      should(result.tell).be.empty();
      should(result.list).be.empty();
      should(result.memory).eql(told('owner', 'boss'));
    });

    it('should tell the lead above also when it is one the person chats with', () => {
      const chat = session({ id: 'boss', status: 'running', mode: 'interactive' });
      const fleet = [worker, under('lead', 'boss', 'stopped'), chat];

      const result = plan({ board: boardOf(orphanView()), fleet });

      should(result.tell.map(each => each.sessionId)).eql(['boss']);
      should(result.list).be.empty();
    });
  });

  it('should treat a card another ferret left as a new episode, closing the old per-card ask', () => {
    // Arrange
    const memory = told('notice', 'lead', 'earlier');

    // Act
    const result = plan({ board: boardOf(orphanView()), memory });

    // Assert
    should(result.resolve).eql([
      {
        taskId: 'F1',
        sessionId: 'lead',
        sourceRef: 'warden-orphan:F1',
        note: 'Closed by the Warden: the task changed hands since.',
      },
    ]);
    should(result.tell).containDeep([{ sessionId: 'lead', assignee: 'worker' }]);
  });

  it('should close the per-card ask of an earlier Warden once, and list the card it was about', () => {
    // Act
    const result = plan({ board: boardOf(orphanView()), fleet: [worker], memory: told('notice', 'worker') });

    // Assert
    should(result.resolve).eql([
      {
        taskId: 'F1',
        sessionId: 'worker',
        sourceRef: 'warden-orphan:F1',
        note: 'Closed by the Warden: the orphaned tasks are one item on the machine agenda now.',
      },
    ]);
    should(result.tell).be.empty();
    should(result.list.map(task => task.id)).eql(['F1']);
    // News on the list (the per-card ask that told the owner is closed), and no per-card ask is remembered any more.
    should(result.memory).eql({});
  });

  it('should forget a card that recovered, closing a per-card ask only when it had one', () => {
    // Arrange
    const memory: OrphanMemory = {
      F1: { assignee: 'worker', via: 'notice', to: 'worker', at: '2026-07-31T11:30:00.000Z' },
      F2: { assignee: 'worker', via: 'owner', to: 'lead', at: '2026-07-31T11:30:00.000Z' },
      F3: { assignee: 'worker', via: 'list', to: 'machine-agenda', at: '2026-07-31T11:30:00.000Z' },
    };

    // Act
    const result = plan({ board: boardOf(taskView({ assignee: 'worker' }, { activity: 'active' })), memory });

    // Assert
    should(result.memory).eql({});
    should(result.tell).be.empty();
    should(result.list).be.empty();
    should(result.resolve).eql([
      {
        taskId: 'F1',
        sessionId: 'worker',
        sourceRef: 'warden-orphan:F1',
        note: 'Closed by the Warden: a ferret is on the task again, or it left its lane.',
      },
    ]);
  });

  it('should tell nobody new while the Warden is off, but keep what it told and still forget what recovered', () => {
    // Arrange
    const board = boardOf(orphanView(), orphanView({ id: 'F2' }));
    const fleet = [worker, session({ id: 'lead', status: 'stopped' })];
    const memory: OrphanMemory = {
      F1: { assignee: 'worker', via: 'owner', to: 'lead', at: '2026-07-31T11:30:00.000Z' },
      F3: { assignee: 'worker', via: 'list', to: 'machine-agenda', at: '2026-07-31T11:30:00.000Z' },
    };

    // Act
    const result = plan({ board, fleet, memory, enabled: false });

    // Assert
    should(result.tell).be.empty();
    should(result.list).be.empty();
    should(result.memory).eql({ F1: memory.F1 });
  });

  it('should skip an anomaly whose card is not on the board it was read from', () => {
    // Arrange
    const stray: WardenAnomaly = {
      kind: 'orphaned_card',
      sessionId: 'worker',
      status: 'stopped',
      detail: 'gone',
      task: { id: 'F9' },
    };
    const { task: _task, ...unnamed } = stray;

    // Act
    const result = plan({ board: boardOf(), orphans: [stray, unnamed] });

    // Assert
    should(result.tell).be.empty();
    should(result.list).be.empty();
  });

  it('should date a row from the card’s creation when the anomaly carries no anchor', () => {
    // Arrange
    const view = orphanView();
    const [anomaly] = detectOrphanedTasks(boardOf(view), [worker], NOW);
    const { since: _since, ...unanchored } = anomaly as WardenAnomaly;

    // Act
    const [task] = plan({ board: boardOf(view), fleet: [worker], orphans: [unanchored] }).list;

    // Assert
    should(task?.waitingSince).equal(view.createdAt);
  });
});
