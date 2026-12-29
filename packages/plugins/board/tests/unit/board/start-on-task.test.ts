import { describe, it } from 'bun:test';
import type { Task, TaskId, TaskResponse, TaskStartResponse, TaskView } from '../../../contract/index.ts';
import { FerretTitleSchema } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { KeyedSerial } from '../../../daemon/lib/projects/serial.ts';
import {
  BoardError,
  TaskStartRefused,
  ferretStartOf,
  sessionTitleOf,
  startedPast,
  startOnTask,
  startOnTaskBrief,
  startStateOf,
  takenBefore,
  type NewFerretOnTask,
  type StartOnTaskPorts,
} from '../../../daemon/lib/board/index.ts';
import { boardTask, OTHER_PROJECT, PROJECT } from './support.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../work/fixtures.ts';

const ID = 'F1' as TaskId;
const OWNER = { kind: 'owner' } as const;
const FOLDERS: Readonly<Record<string, string>> = { [PROJECT]: '/work/board', [OTHER_PROJECT]: '/work/relay' };

/**
 * One task and the ferrets on this machine, with `start` doing what the daemon's start does to them: the new ferret
 * is alive, holds the task as its focus, and is the task's assignee.
 */
const world = (initial: Partial<Task> = {}, overrides: Partial<StartOnTaskPorts> = {}) => {
  let current = boardTask({ id: 'F1', laneId: 'new', ...initial });
  const alive = new Map<string, TaskId | null>();
  const wedged = new Map<string, TaskId | null>();
  const started: NewFerretOnTask[] = [];
  const keyed = new KeyedSerial();
  const stopped: { ferret: string; reason: string }[] = [];
  const kept = new Map<string, TaskStartResponse>();
  const ports: StartOnTaskPorts = {
    card: async () => ({ card: current, laneSet: undefined /*LANES*/ }) as unknown as TaskResponse,
    folderOf: async row => FOLDERS[row.projectId],
    live: async () => new Map(alive),
    stuck: async () => new Map(wedged),
    exclusive: async (id, work) => await keyed.run(id, work),
    start: async request => {
      started.push(request);
      await Promise.resolve();
      const ferret = `new-${started.length}`;
      current = { ...current, assignee: ferret, laneId: 'spec' };
      alive.set(ferret, request.card.id);
      return { ferret, status: 'started' };
    },
    recall: key => kept.get(key),
    remember: (key, result) => {
      kept.set(key, result);
    },
    stop: async (ferret, reason) => {
      stopped.push({ ferret, reason });
      alive.delete(ferret);
    },
    bin: 'fy',
    ...overrides,
  };
  return {
    ports,
    started,
    stopped,
    alive,
    wedged,
    edit: (change: Partial<Task>) => {
      current = { ...current, ...change };
    },
  };
};

describe('starting a ferret on a card', () => {
  it('should start a NEW ferret on the card, with the card as its brief, and say which one', async () => {
    // Arrange
    const { ports, started } = world({ assignee: 'gone', laneId: 'doing' });

    // Act
    const result = await startOnTask(ports, ID, OWNER);

    // Assert
    should(result).eql({ card: 'F1', ferret: 'new-1', started: true });
    should(started).have.length(1);
    should(started[0]?.card.id).equal('F1');
    should(started[0]?.title).equal('Board store');
    should(started[0]?.prompt).startWith('The owner asked you to take over task &F1.');
    should(started[0]?.prompt).containEql('Your task: &F1');
    should(started[0]?.prompt).containEql('build the board');
  });

  it('should put the repos the spec names into the brief of the new ferret', async () => {
    // Arrange
    const { ports, started } = world(
      {},
      { mergeTargetOf: async () => ({ repos: [{ repo: 'o/r', base: 'feature/a' }], stacked: [] }) },
    );

    // Act
    await startOnTask(ports, ID, OWNER);

    // Assert
    should(started[0]?.prompt).containEql('- o/r: open your PR against feature/a, not the integration branch');
  });

  it("should start it in the card's own project's folder", async () => {
    // Arrange
    const { ports, started } = world();

    // Act
    await startOnTask(ports, ID, OWNER);

    // Assert
    should(started[0]?.folder).equal('/work/board');
  });

  it('should start it in the folder of the project the card was refiled to, not the one it began in', async () => {
    // Arrange
    const { ports, started } = world({ projectId: OTHER_PROJECT, laneId: 'new' });

    // Act
    await startOnTask(ports, ID, OWNER);

    // Assert
    should(started[0]?.folder).equal('/work/relay');
  });

  it('should leave the new ferret holding the card: assigned to it, and the focus it was started with', async () => {
    // Arrange
    const { ports, started, alive } = world({ assignee: 'gone' });

    // Act
    const result = await startOnTask(ports, ID, OWNER);

    // Assert
    should(alive.get(result.ferret)).equal(started[0]?.card.id);
    should(alive.get(result.ferret)).equal('F1');
  });

  it('should refuse anybody but the owner, and start nothing', async () => {
    // Arrange
    const { ports, started } = world();

    // Act
    const failure = await startOnTask(ports, ID, { kind: 'ferret', ferret: 'lead' }).catch((error: unknown) => error);

    // Assert
    should(failure).be.instanceOf(BoardError);
    should((failure as BoardError).code).equal('forbidden');
    should(started).eql([]);
  });

  it('should refuse a closed card, and a dropped one, and start nothing', async () => {
    // Arrange
    const closedTask = world({ laneId: 'done' });
    const droppedTask = world({ dropped: { at: '2026-10-30T10:00:00.000Z', reason: 'no' } });

    // Act
    const closed = await startOnTask(closedTask.ports, ID, OWNER).catch((error: unknown) => error);
    const dropped = await startOnTask(droppedTask.ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((closed as BoardError).code).equal('invalid');
    should((closed as BoardError).message).equal('This task is finished: a finished task is not started again.');
    should((dropped as BoardError).message).equal('This task is finished: a finished task is not started again.');
    should(closedTask.started).eql([]);
    should(droppedTask.started).eql([]);
  });

  it('should refuse a stale Start from a second client once the card was closed under it', async () => {
    // Arrange
    const { ports, started, edit } = world();
    const first = await startOnTask(ports, ID, OWNER);
    edit({ assignee: null, laneId: 'done', dropped: { at: '2026-10-30T10:00:00.000Z', reason: 'no' } });

    // Act
    const stale = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should(first.started).be.true();
    should((stale as BoardError).message).equal('This task is finished: a finished task is not started again.');
    should(started).have.length(1);
  });

  it('should answer a card a live ferret holds with that ferret, and start nothing', async () => {
    // Arrange
    const { ports, started, alive } = world({ assignee: 'worker', laneId: 'doing' });
    alive.set('worker', ID);

    // Act
    const result = await startOnTask(ports, ID, OWNER);

    // Assert
    should(result).eql({ card: 'F1', ferret: 'worker', started: false });
    should(started).eql([]);
  });

  it("should answer a card with no assignee its live owner's ferret holds, unless it is unclaimed in the backlog", async () => {
    // Arrange
    const working = world({
      owner: 'lead',
      assignee: null,
      work: { kind: 'make', stage: 'spec', spec: APPROVED_SPEC },
    });
    const backlog = world({ owner: 'lead', assignee: null, laneId: 'new' });
    working.alive.set('lead', null);
    backlog.alive.set('lead', null);

    // Act
    const held = await startOnTask(working.ports, ID, OWNER);
    const free = await startOnTask(backlog.ports, ID, OWNER);

    // Assert
    should(held).eql({ card: 'F1', ferret: 'lead', started: false });
    should(free.started).be.true();
  });

  it('should start one on a task that is only triaged, though its lead is alive: nobody has begun it', async () => {
    const work = { kind: 'make', stage: 'spec', triage: triage() } as const;
    const { ports, started, alive } = world({ owner: 'lead', assignee: null, work });
    alive.set('lead', null);

    should(await startOnTask(ports, ID, OWNER)).eql({ card: 'F1', ferret: 'new-1', started: true });
    should(started).have.length(1);
  });

  it.each([
    ['its lead triaged it and sits idle', { lead: ID }],
    ['its lead is at another task', { lead: 'F2' as TaskId }],
    ['another ferret only wrote a note on it', { lead: null, helper: ID }],
  ] as const)('should start one on a task nobody has begun: %s', async (_case, focus) => {
    const triaged = { kind: 'make', stage: 'spec', triage: triage() } as const;
    for (const work of [triaged, { kind: 'make', stage: 'triage' }, { kind: 'make', stage: 'spec' }] as const) {
      const { ports, started, alive } = world({ owner: 'lead', assignee: null, work });
      for (const [ferret, on] of Object.entries(focus)) alive.set(ferret, on);

      should(await startOnTask(ports, ID, OWNER)).eql({ card: 'F1', ferret: 'new-1', started: true });
      should(started).have.length(1);
    }
  });

  it('should start one for two presses at once, and name it to the second', async () => {
    const work = { kind: 'make', stage: 'spec', triage: triage() } as const;
    const { ports, started, alive } = world({ owner: 'lead', assignee: null, work });
    alive.set('lead', ID);

    const answers = await Promise.all([
      startOnTask(ports, ID, OWNER, 'click-1'),
      startOnTask(ports, ID, OWNER, 'click-2'),
    ]);

    should(answers).eql([
      { card: 'F1', ferret: 'new-1', started: true },
      { card: 'F1', ferret: 'new-1', started: false },
    ]);
    should(started).have.length(1);
  });

  it('should start one at the second press when the first never launched, or ended before a word of a plan', async () => {
    const work = { kind: 'make', stage: 'spec', triage: triage() } as const;
    let press = 0;
    const failing = world(
      { owner: 'lead', assignee: null, work },
      {
        start: async () => {
          press += 1;
          failing.edit({ assignee: `new-${String(press)}` });
          return press === 1
            ? { ferret: 'new-1', status: 'failed', reason: 'no quota' }
            : { ferret: 'new-2', status: 'started' };
        },
      },
    );
    failing.alive.set('lead', ID);
    const first = await startOnTask(failing.ports, ID, OWNER).catch((error: unknown) => error);
    should(first).be.instanceOf(BoardError);
    should(await startOnTask(failing.ports, ID, OWNER)).eql({ card: 'F1', ferret: 'new-2', started: true });

    const ended = world({ owner: 'lead', assignee: null, work });
    ended.alive.set('lead', ID);
    await startOnTask(ended.ports, ID, OWNER);
    // Alive, it holds the task though it has written nothing yet.
    should(await startOnTask(ended.ports, ID, OWNER)).eql({ card: 'F1', ferret: 'new-1', started: false });
    ended.alive.delete('new-1');
    should(await startOnTask(ended.ports, ID, OWNER)).eql({ card: 'F1', ferret: 'new-2', started: true });
    should(ended.started[1]?.prompt).containEql('Its last ferret has finished');
  });

  it('should tell the lead of a task nobody had begun once who has it now, and nobody else', async () => {
    const work = { kind: 'make', stage: 'spec', triage: triage() } as const;
    const told: string[] = [];
    const tellLead = async (lead: string, ferret: string) => void told.push(`${lead} hears of ${ferret}`);
    const alone = world({ owner: 'lead', assignee: null, work }, { tellLead });
    const begun = world({ owner: 'lead', assignee: 'gone', laneId: 'doing' }, { tellLead });
    begun.alive.set('lead', null);

    await startOnTask(alone.ports, ID, OWNER);
    await startOnTask(begun.ports, ID, OWNER);
    should(told).eql([]);

    const led = world({ owner: 'lead', assignee: null, work }, { tellLead });
    led.alive.set('lead', ID);
    await startOnTask(led.ports, ID, OWNER, 'click-1');
    await startOnTask(led.ports, ID, OWNER, 'click-1');
    await startOnTask(led.ports, ID, OWNER, 'click-2');
    should(told).eql(['lead hears of new-1']);

    // Its plan is approved and nobody took it: the lead was told to go on, so it must hear that somebody else does.
    const ready = world(
      { owner: 'lead', assignee: null, laneId: 'ready', work: { ...work, stage: 'work' } },
      { tellLead },
    );
    ready.alive.set('lead', null);
    should((await startOnTask(ready.ports, ID, OWNER)).started).be.true();
    should(told).have.length(2);
    should(startedPast({ id: ID }, 'Mara')).equal(
      'The owner started Mara on &F1. That ferret has it now: leave its plan and its work to it.',
    );
  });

  it('should start none on a triaged task a live ferret is on, nor on one whose plan its live lead has written', async () => {
    const work = { kind: 'make', stage: 'spec', triage: triage() } as const;
    const taken = world({ owner: 'lead', assignee: 'mara', work });
    taken.alive.set('lead', null);
    taken.alive.set('mara', null);
    const planned = world({ owner: 'lead', assignee: null, work: { ...work, spec: APPROVED_SPEC } });
    planned.alive.set('lead', null);

    should(await startOnTask(taken.ports, ID, OWNER)).eql({ card: 'F1', ferret: 'mara', started: false });
    should(await startOnTask(planned.ports, ID, OWNER)).eql({ card: 'F1', ferret: 'lead', started: false });
  });

  it('should say in the brief where a task that nothing moves yet stands: in Triage, or at its spec with no plan', async () => {
    const heldIn = async () => 'It needs its spec and a yes.';
    const owed = world({ work: { kind: 'make', stage: 'spec', triage: triage() } }, { heldIn });
    const untriaged = world({}, { heldIn });

    await startOnTask(owed.ports, ID, OWNER);
    await startOnTask(untriaged.ports, ID, OWNER);

    should(owed.started[0]?.prompt).containEql(
      'it stands at its spec, its plan is not written and nothing moves it yet. It needs its spec and a yes.',
    );
    should(owed.started[0]?.prompt).not.containEql('stays in Triage');
    should(untriaged.started[0]?.prompt).containEql('it stays in Triage and nothing moves it yet. It needs');
  });

  it('should answer a card at work some other live ferret has as its focus with that ferret', async () => {
    // Arrange
    const { ports, started, alive } = world({ assignee: 'gone', laneId: 'doing' });
    alive.set('helper', ID);

    // Act
    const result = await startOnTask(ports, ID, OWNER);

    // Assert
    should(result).eql({ card: 'F1', ferret: 'helper', started: false });
    should(started).eql([]);
  });

  it('should start a new ferret when the assignee is gone and no live ferret has the card', async () => {
    // Arrange
    const { ports, alive } = world({ assignee: 'gone', laneId: 'doing' });
    alive.set('other', 'F9' as TaskId);

    // Act
    const result = await startOnTask(ports, ID, OWNER);

    // Assert
    should(result.started).be.true();
  });

  it('should start exactly one ferret for overlapping Starts, and give the others that ferret', async () => {
    // Arrange
    const { ports, started } = world();

    // Act
    const results = await Promise.all([startOnTask(ports, ID, OWNER), startOnTask(ports, ID, OWNER)]);

    // Assert
    should(started).have.length(1);
    should(results.map(result => result.ferret)).eql(['new-1', 'new-1']);
    should(results.map(result => result.started).sort()).eql([false, true]);
  });

  it('should hand a retry after a lost response the same ferret, and start no second one', async () => {
    // Arrange
    const { ports, started } = world();
    const first = await startOnTask(ports, ID, OWNER);

    // Act
    const retry = await startOnTask(ports, ID, OWNER);

    // Assert
    should(retry.ferret).equal(first.ferret);
    should(retry.started).be.false();
    should(started).have.length(1);
  });

  it("should hand a retry with the same key the first start's result even after that ferret finished", async () => {
    // Arrange
    const { ports, started, alive } = world();
    const first = await startOnTask(ports, ID, OWNER, 'click-1');
    alive.delete(first.ferret);

    // Act
    const retry = await startOnTask(ports, ID, OWNER, 'click-1');

    // Assert
    should(retry).eql(first);
    should(started).have.length(1);
  });

  it('should hand a retry with the same key the held answer even after the holder finished', async () => {
    // Arrange: a live ferret holds the task, the first reply is lost, the holder completes.
    const { ports, started, alive } = world({ assignee: 'holder' });
    alive.set('holder', ID);
    const first = await startOnTask(ports, ID, OWNER, 'click-1');
    alive.delete('holder');

    // Act
    const retry = await startOnTask(ports, ID, OWNER, 'click-1');

    // Assert
    should(first).eql({ card: 'F1', ferret: 'holder', started: false });
    should(retry).eql(first);
    should(started).have.length(0);
  });

  it('should start new work for a new click once the first ferret has finished', async () => {
    // Arrange
    const { ports, started, alive } = world();
    const first = await startOnTask(ports, ID, OWNER, 'click-1');
    alive.delete(first.ferret);

    // Act
    const second = await startOnTask(ports, ID, OWNER, 'click-2');

    // Assert
    should(second).eql({ card: 'F1', ferret: 'new-2', started: true });
    should(started).have.length(2);
  });

  it('should keep a key to its own card, and remember nothing for a start without a key', async () => {
    // Arrange
    const { ports, started, alive } = world();
    const first = await startOnTask(ports, ID, OWNER);
    alive.delete(first.ferret);

    // Act
    const again = await startOnTask(ports, ID, OWNER);

    // Assert
    should(again.ferret).equal('new-2');
    should(started).have.length(2);
  });

  it('should stop the new ferret and say the card was closed when a close raced the start', async () => {
    // Arrange
    const { ports, stopped, edit } = world(
      {},
      {
        start: async () => {
          edit({ dropped: { at: '2026-10-30T10:00:00.000Z', reason: 'no' } });
          return { ferret: 'late', status: 'started' };
        },
      },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).message).equal('This task is finished: a finished task is not started again.');
    should(stopped).have.length(1);
    should(stopped[0]?.ferret).equal('late');
  });

  it('should stop the new ferret when the card was assigned to it and THEN dropped, which keeps the assignee', async () => {
    // Arrange
    const { ports, stopped, edit } = world(
      {},
      {
        start: async () => {
          edit({ assignee: 'late', laneId: 'spec' });
          edit({ dropped: { at: '2026-10-30T10:00:00.000Z', reason: 'no' } });
          return { ferret: 'late', status: 'started' };
        },
      },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).message).equal('This task is finished: a finished task is not started again.');
    should(stopped.map(entry => entry.ferret)).eql(['late']);
  });

  it('should stop the new ferret when the card was assigned to it and THEN moved into a closed lane', async () => {
    // Arrange
    const { ports, stopped, edit } = world(
      {},
      {
        start: async () => {
          edit({ assignee: 'late', laneId: 'done' });
          return { ferret: 'late', status: 'started' };
        },
      },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).message).equal('This task is finished: a finished task is not started again.');
    should(stopped.map(entry => entry.ferret)).eql(['late']);
  });

  it('should say why, and not report a start, when the launch failed after the session existed', async () => {
    // Arrange
    const { ports, stopped } = world(
      {},
      { start: async () => ({ ferret: 'dead', status: 'failed', reason: 'tmux could not open a window' }) },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER, 'click-1').catch((error: unknown) => error);
    const unreasoned = await startOnTask(
      world({}, { start: async () => ({ ferret: 'dead', status: 'failed' }) }).ports,
      ID,
      OWNER,
    ).catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).code).equal('invalid');
    should((failure as BoardError).message).equal('No ferret was started on &F1: tmux could not open a window');
    should((unreasoned as BoardError).message).equal('No ferret was started on &F1: it did not launch');
    should(stopped.map(entry => entry.ferret)).eql(['dead']);
  });

  it('should stop the pane of a launch that failed AFTER its first turn was delivered, so a retry never runs two', async () => {
    // Arrange: delivery succeeded and settling threw, so the record says failed while the pane is up.
    let attempts = 0;
    const panes = new Set<string>();
    let most = 0;
    const { ports, edit, stopped } = world(
      {},
      {
        start: async () => {
          attempts += 1;
          const ferret = `w${attempts}`;
          panes.add(ferret);
          most = Math.max(most, panes.size);
          edit({ assignee: ferret, laneId: 'spec' });
          return attempts === 1 ? { ferret, status: 'failed', reason: 'settle threw' } : { ferret, status: 'started' };
        },
        stop: async ferret => {
          panes.delete(ferret);
        },
      },
    );

    // Act
    const first = await startOnTask(ports, ID, OWNER, 'click-1').catch((error: unknown) => error);
    const retry = await startOnTask(ports, ID, OWNER, 'click-1');

    // Assert
    should(first).be.instanceOf(BoardError);
    should(retry).eql({ card: 'F1', ferret: 'w2', started: true });
    should(most).equal(1);
    should([...panes]).eql(['w2']);
    should(stopped).eql([]);
  });

  it('should not call the start failed, nor start another, when the failed pane cannot be stopped', async () => {
    // Arrange: the stop throws and the lifecycle records kill_failed, which the roster counts as terminal.
    let attempts = 0;
    const { ports, edit, wedged } = world(
      {},
      {
        start: async () => {
          attempts += 1;
          edit({ assignee: 'stuck', laneId: 'spec' });
          return { ferret: 'stuck', status: 'failed', reason: 'settle threw' };
        },
        stop: async () => {
          wedged.set('stuck', ID);
          throw new Error('the pane refused to die');
        },
      },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER, 'click-1').catch((error: unknown) => error);
    const retry = await startOnTask(ports, ID, OWNER, 'click-2').catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).code).equal('invalid');
    should((failure as BoardError).message).equal(
      'No ferret was started on &F1: settle threw. It could not be stopped (the pane refused to die), so check it before starting another.',
    );
    should((retry as BoardError).code).equal('invalid');
    should((retry as BoardError).message).equal('A ferret on &F1 could not be stopped; stop it first.');
    should(attempts).equal(1);
  });

  it('should say the stop failure even when it was not an Error', async () => {
    // Arrange
    const { ports } = world(
      {},
      {
        start: async () => ({ ferret: 's', status: 'failed' }),
        stop: async () => Promise.reject('gone'),
      },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).message).containEql('It could not be stopped (gone)');
  });

  it('should refuse a start while a stuck pane has the card as its focus, though it is not the assignee', async () => {
    // Arrange
    const { ports, started, wedged } = world({ assignee: 'other' });
    wedged.set('stuck', ID);

    // Act
    const refused = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((refused as BoardError).message).equal('A ferret on &F1 could not be stopped; stop it first.');
    should(started).have.length(0);
  });

  it('should not be held by a stuck pane that belongs to another card', async () => {
    // Arrange
    const { ports, started, wedged } = world({ assignee: 'gone' });
    wedged.set('elsewhere', 'F9' as TaskId);
    wedged.set('unfocused', null);

    // Act
    const result = await startOnTask(ports, ID, OWNER);

    // Assert
    should(result.started).equal(true);
    should(started).have.length(1);
  });

  it('should not remember a failed start, so the same click may try again', async () => {
    // Arrange
    let attempts = 0;
    const { ports, edit } = world(
      {},
      {
        start: async () => {
          attempts += 1;
          if (attempts === 1) return { ferret: 'dead', status: 'failed', reason: 'no window' };
          edit({ assignee: 'ok', laneId: 'spec' });
          return { ferret: 'ok', status: 'started' };
        },
      },
    );
    const first = await startOnTask(ports, ID, OWNER, 'click-1').catch((error: unknown) => error);

    // Act
    const retry = await startOnTask(ports, ID, OWNER, 'click-1');

    // Assert
    should(first).be.instanceOf(BoardError);
    should(retry).eql({ card: 'F1', ferret: 'ok', started: true });
  });

  it('should say so, and start nothing, when the card is filed under no project folder', async () => {
    // Arrange
    const { ports, started } = world({}, { folderOf: async () => undefined });

    // Act
    const failure = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).code).equal('invalid');
    should((failure as BoardError).message).containEql('nowhere to start a ferret on it');
    should(started).eql([]);
  });

  it("should carry the start's refusal in plain words", async () => {
    // Arrange
    const { ports } = world(
      {},
      {
        start: async () => {
          throw new TaskStartRefused('the machine is full');
        },
      },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should((failure as BoardError).code).equal('invalid');
    should((failure as BoardError).message).equal('No ferret was started on &F1: the machine is full');
  });

  it('should let any other failure propagate as the defect it is', async () => {
    // Arrange
    const defect = new Error('disk gone');
    const { ports } = world(
      {},
      {
        start: async () => {
          throw defect;
        },
      },
    );

    // Act
    const failure = await startOnTask(ports, ID, OWNER).catch((error: unknown) => error);

    // Assert
    should(failure).equal(defect);
  });
});

describe('the brief of a ferret started on a card', () => {
  it("should carry the card's summary, why it exists, context and how to test it, and the shipped command name", () => {
    // Arrange
    const row = boardTask({
      summary: 'Store the board',
      premise: 'tasks get lost',
      context: 'see the relay',
      howToTest: 'run the suite',
      progress: { now: 'half way', doneSoFar: '- the route', next: '' },
    });

    // Act
    const brief = startOnTaskBrief(row as unknown as TaskView, 'fy');

    // Assert
    // Conversation's typed reading drops a brief that opens with these words (its OPENINGS): they are pinned here, where the brief is written.
    should(brief.startsWith('The owner asked you to take over task &')).equal(true);
    should(brief).containEql('Summary:\nStore the board');
    should(brief).containEql('Why it exists:\ntasks get lost');
    should(brief).containEql('Context:\nsee the relay');
    should(brief).containEql('How to test:\nrun the suite');
    should(brief).containEql('Progress:\nNow:\nhalf way\n\nDone so far:\n- the route');
    should(brief).not.containEql('Next:');
    should(brief).containEql('`fy task note`');
  });

  it('should say that nobody has begun it and who triaged it, or that its last ferret is gone', () => {
    const sorted = (actor: object) =>
      boardTask({
        assignee: null,
        work: { kind: 'make', stage: 'spec', triage: triage() },
        history: [
          {
            ...{ seq: 1, at: '2026-10-30T10:00:00.000Z', actor, lane: 'new', type: 'triaged' },
            ...{ kind: 'make', size: 'small', risk: 'low', route: 'spec', made: [] },
          },
        ] as never,
      }) as unknown as TaskView;
    const opening = (task: TaskView) => startOnTaskBrief(task, 'fy').split('\n')[0];

    should(opening(sorted({ kind: 'ferret', name: 'mara', ferret: 'lead' }))).equal(
      'The owner asked you to take over task &F1. Nobody has begun it yet; mara only triaged it. Read what is there, then begin.',
    );
    should(opening(sorted({ kind: 'owner' }))).equal(
      'The owner asked you to take over task &F1. Nobody has begun it yet. Read what is there, then begin.',
    );
    should(opening(boardTask({ laneId: 'doing' }) as unknown as TaskView)).containEql('Its last ferret has finished');
  });

  it('should carry the owner’s clarifications and name the ferrets in the history it shows', () => {
    // Arrange
    const row = boardTask({
      clarifications: [{ text: 'only the phone layout', source: 'owner', at: '2026-10-30T10:00:00.000Z' }] as never,
      history: [
        {
          seq: 1,
          at: '2026-10-30T10:00:00.000Z',
          actor: { kind: 'daemon' },
          type: 'assigned',
          from: 'lead',
          to: 'lead',
          returnedFrom: 'child',
        },
      ] as never,
    });

    // Act
    const brief = startOnTaskBrief(row as unknown as TaskView, 'fy');

    // Assert
    should(brief).containEql('Clarified, verbatim (owner):\nonly the phone layout');
    should(brief).containEql('returned to lead: child finished');
  });

  it('should tell the ferret where the spec says its change merges, and for a stacked task what merges first', () => {
    // Arrange
    const row = boardTask();

    // Act
    const brief = startOnTaskBrief(row as unknown as TaskView, 'fy', {
      repos: [
        { repo: 'o/r', base: 'feature/a' },
        { repo: 'o/s', base: null },
      ],
      stacked: [{ task: { id: 'F7' as never }, retarget: 'main' }],
    });

    // Assert
    should(brief).containEql(
      [
        'Where it merges (from the spec):',
        '- o/r: open your PR against feature/a, not the integration branch',
        '- o/s: the integration branch',
        '- &F7 merges first; when it has, retarget your PR onto main.',
      ].join('\n'),
    );
  });

  it('should say nothing of merging when the spec names no repo and nothing is stacked', () => {
    // Arrange / Act
    const brief = startOnTaskBrief(boardTask() as unknown as TaskView, 'fy');

    // Assert
    should(brief).not.containEql('Where it merges');
  });

  it('should leave out a section the card does not have', () => {
    // Arrange / Act
    const brief = startOnTaskBrief(boardTask() as unknown as TaskView, 'fy');

    // Assert
    should(brief).not.containEql('Why it exists:');
    should(brief).not.containEql('How to test:');
    should(brief).not.containEql('Status:');
  });
});

describe('sessionTitleOf', () => {
  it('should keep a title that fits as it is', () => {
    should(sessionTitleOf('Badge colour 🚀 页面')).equal('Badge colour 🚀 页面');
  });

  it('should count UTF-16 units like the schema, never cutting through the middle of an emoji', () => {
    // 119 letters then an emoji (two units): the emoji does not fit, so it is left out whole.
    should(sessionTitleOf(`${'a'.repeat(119)}🚀 more`)).equal('a'.repeat(119));
    // 70 emoji are 140 units: 60 of them fit.
    const cut = sessionTitleOf('🚀'.repeat(70)) ?? '';
    should(cut.length).equal(120);
    should(Array.from(cut)).have.length(60);
  });

  it('should keep a family emoji or a flag whole at the edge of the cut', () => {
    const family = '👨‍👩‍👧‍👦';
    should(sessionTitleOf(`${'a'.repeat(109)}${family}${family}`)).equal(`${'a'.repeat(109)}${family}`);
    const flag = '🇯🇵';
    should(sessionTitleOf(`${'a'.repeat(119)}${flag}`)).equal('a'.repeat(119));
  });

  it('should trim what the cut leaves behind', () => {
    should(sessionTitleOf(`${'a'.repeat(119)} tail`)).equal('a'.repeat(119));
  });

  it('should give no title when nothing is left', () => {
    should(sessionTitleOf('   ')).equal(undefined);
    should(sessionTitleOf('')).equal(undefined);
  });
});

describe('what the board asks Ferrets for when he starts a ferret on a task', () => {
  const TITLES: readonly string[] = [
    'Badge colour',
    'Ship the badge 🚀 today',
    '修复徽章颜色',
    'Fix: "badge" & \'footer\'',
    '!!! ???',
    `${'a'.repeat(119)}🚀tail`,
    '🚀'.repeat(70),
    `${'a'.repeat(119)} tail`,
    '👨‍👩‍👧‍👦'.repeat(30),
    'x'.repeat(200),
    'Same title',
    'Badge colour 🚲 page 颜色',
  ];

  for (const title of TITLES) {
    it(`should ask for no name, and a title the schema takes: ${Array.from(title).slice(0, 24).join('')}`, () => {
      const request = ferretStartOf({ folder: '/work', prompt: 'do it', title, task: 'F1' as TaskId });

      should(request).not.have.property('name');
      should(request.by).equal('board');
      const given = (request as { options?: { title?: string } }).options?.title;
      should(given).not.equal(undefined);
      should(FerretTitleSchema.safeParse(given).success).equal(true);
    });
  }

  it('should ask for no title at all when nothing is left of it', () => {
    const request = ferretStartOf({ folder: '/work', prompt: 'do it', title: '   ', task: 'F1' as TaskId });

    should(request).not.have.property('name');
    should(request.options).eql({ card: 'F1' });
  });
});

describe('what a start would meet', () => {
  const reads = (
    ports: StartOnTaskPorts,
    more: { yes?: 'waits' | 'starts' | { readonly wakes: string }; why?: string; bare?: boolean } = {},
  ) => ({
    ...ports,
    nameOf: async (ferret: string) => `${ferret} by name`,
    waitsForYes: async () => more.yes ?? 'no',
    refusal: async () => more.why,
    startsOn: async () => (more.bare === true ? undefined : 'Garden Claude'),
  });
  const sorted = { kind: 'make', stage: 'spec', triage: triage() } as const;

  it('should say who has the task by the rule of the start itself, and the same before and after one', async () => {
    const { ports, alive } = world({ owner: 'lead', assignee: null, work: sorted });
    alive.set('lead', ID);
    should(await startStateOf(reads(ports), ID)).eql({
      state: 'free',
      folder: '/work/board',
      runtime: 'Garden Claude',
    });
    // No default runtime: a start could only fail, so none is named.
    should(await startStateOf(reads(ports, { bare: true }), ID)).eql({ state: 'free', folder: '/work/board' });

    const { ferret } = await startOnTask(ports, ID, OWNER);

    should(await startStateOf(reads(ports), ID)).eql({ state: 'held', ferret, name: `${ferret} by name` });
  });

  it('should leave a task that waits for the owner’s yes, or on another task, without a start, and one a ferret has to it', async () => {
    const { ports, alive } = world({ owner: 'lead', assignee: 'mara', work: sorted });
    should(await startStateOf(reads(ports, { yes: 'waits' }), ID)).eql({ state: 'yes' });
    // Nobody leads it: that yes starts one, and the page says with what. With no runtime to take it promises nothing.
    should(await startStateOf(reads(ports, { yes: 'starts' }), ID)).eql({ state: 'yes', starts: 'Garden Claude' });
    should(await startStateOf(reads(ports, { yes: 'starts', bare: true }), ID)).eql({ state: 'yes' });
    // Its lead only stopped: that yes starts it again, and the page says which one.
    should(await startStateOf(reads(ports, { yes: { wakes: 'lead' } }), ID)).eql({
      state: 'yes',
      wakes: 'lead by name',
    });
    should(await startStateOf(reads(ports, { why: 'it waits on &F9' }), ID)).eql({
      state: 'waits',
      why: 'it waits on &F9',
    });

    alive.set('mara', null);
    should((await startStateOf(reads(ports, { yes: 'waits', why: 'it waits on &F9' }), ID)).state).equal('held');
  });

  it('should keep a new ferret of the owner’s own choice from a task a live ferret has, or that waits for his yes', async () => {
    const { ports, alive } = world({ owner: 'lead', assignee: 'mara', work: sorted });
    should(await takenBefore(reads(ports), ID)).equal(undefined);
    should(await takenBefore(reads(ports, { yes: 'waits' }), ID)).match(/waits for your yes/u);

    alive.set('mara', null);
    should(await takenBefore(reads(ports), ID)).match(/^mara by name has &F\d+, .*stop it first\.$/u);
    // The ferret that very start made never stands in its own way.
    should(await takenBefore(reads(ports), ID, 'mara')).equal(undefined);
  });

  it('should say why a task filed nowhere cannot be started, and that a finished one is over', async () => {
    const nowhere = world({ assignee: null, projectId: '6f2c2f1e-0000-4000-8000-0000000000aa' as never });
    const said = await startStateOf(reads(nowhere.ports), ID);
    should(said.state).equal('waits');
    should((said as { why: string }).why).containEql('not filed under a project folder');
    should(await startStateOf(reads(world({ laneId: 'done' }).ports), ID)).eql({ state: 'over' });
  });
});
