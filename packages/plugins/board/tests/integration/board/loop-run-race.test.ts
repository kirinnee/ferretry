/**
 * Two calls for a loop's runs at the same moment, on the store the daemon runs (a real worker on a real sqlite file, one section for
 * each task): the in-memory store of the unit tests has no such section, so it cannot say anything about a race.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { type Task, type TaskId, type TriageRecord, requiredSections, triageDepth } from '../../../contract/index.ts';
import { actorOf, type BoardCaller, BoardService, requireValidTask } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import { LoopRunService } from '../../../daemon/lib/work/loop-run-service.ts';
import { boardTask, NOW, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { TOPIC, workWorld } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const CARD = 'F1' as TaskId;
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const run = (n: number) => ({ card: CARD, loop: 'L12', run: `L12:r${String(n)}` }) as const;

const plan = (record: TriageRecord): string =>
  [
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- keep it as it is [rule]' : 'something said',
      '',
    ]),
    '## Repeats',
    'Loop: L12\nWhen: Every hour\nAt most: 5 a day',
    '',
    '## Limits',
    '- money: $25',
    '',
  ].join('\n');

/** The lasting task with its approved plan, as the spec service itself writes it. */
const approved = async (): Promise<Task> => {
  const made = workWorld([
    boardTask({ id: CARD, askedBy: 'person', work: { kind: 'make', stage: 'spec', triage: triage(), topic: TOPIC } }),
  ]);
  await made.spec.write(CARD, { markdown: plan(triage()) }, LEAD);
  await made.spec.approve(CARD, {}, { kind: 'owner' });
  return made.store.cards.get(CARD) as Task;
};

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const card = await approved();
  await rig.store.create('feature', async id => ({ task: { ...card, id }, result: null }));
  const serial = new KeyedSerial();
  const ports = world({ store: rig.store as never, serial, clock: { now: () => NOW } });
  const service = new LoopRunService(
    {
      store: rig.store,
      clock: { now: () => NOW },
      names: ports.names,
      machineId: ports.machineId,
      serial,
      valid: requireValidTask,
      actorOf: caller => actorOf(caller, ports.names),
    },
    new BoardService(ports),
    { zone: 'America/Los_Angeles', yes: 'once-per-loop', ask: async () => undefined },
  );
  const children = async () => (await rig.store.childrenOf([CARD])).map(task => task.id);
  return { service, children };
};

describe('two calls for a loop’s runs at the same moment', () => {
  it('should make one task for the same run', async () => {
    const { service, children } = await open();

    const [first, second] = await Promise.all([service.make(run(7)), service.make(run(7))]);

    should(second).deepEqual(first);
    should(await children()).deepEqual([first.task]);
  });

  it('should make one task for two runs, and refuse the other', async () => {
    const { service, children } = await open();

    const settled = await Promise.allSettled([service.make(run(7)), service.make(run(8))]);

    should(settled.map(each => each.status).sort()).deepEqual(['fulfilled', 'rejected']);
    should(await children()).have.length(1);
  });
});
