import { describe, it } from 'bun:test';
import should from 'should';
import type { ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import type { TaskId, TriageRecord } from '../../../contract/index.ts';
import { requiredSections, triageDepth } from '../../../contract/index.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;

const spec = (record: TriageRecord): string =>
  ['# Spec', ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [`## ${name}`, 'said', ''])].join(
    '\n',
  );

const answer = (key: string, choice: string | undefined, over: Partial<ApplyingAnswer> = {}): ApplyingAnswer =>
  ({
    answerId: 'ans-1',
    ask: 'A5',
    raiseKey: key,
    by: 'host',
    answer: { effect: 'choose', ...(choice === undefined ? {} : { choice }) },
    ...over,
  }) as unknown as ApplyingAnswer;

const rig = (setAutonomy?: (...args: unknown[]) => Promise<void>) => {
  const record = triage();
  const world = workWorld([
    boardTask({
      askedBy: 'person',
      work: { kind: 'make', stage: 'spec', triage: record },
    }),
  ]);
  const notes: string[] = [];
  const moves: unknown[] = [];
  const wiring = specWiring({
    ports: {
      store: world.store,
      lanes: world.ports.lanes,
      clock: world.ports.clock,
      names: world.ports.names,
      machineId: world.ports.machineId,
      serial: world.ports.serial,
      valid: (task: never) => task,
      actorOf: async () => ({ kind: 'owner' }) as never,
    } as never,
    host: world.board,
    asks: {
      raise: async () => ({}) as never,
      find: async () => ({ rows: [] }) as never,
      close: async () => undefined,
      topicFields: async () => undefined,
      ...(setAutonomy === undefined ? {} : { setTopicAutonomy: setAutonomy as never }),
    },
    move: async (...args) => {
      moves.push(args);
      return {} as never;
    },
    note: async (_id, text) => void notes.push(text),
  });
  return { world, wiring, notes, moves, record };
};

describe('specWiring.apply: a spec’s yes', () => {
  it('should not touch an entry that is not its own', async () => {
    const { wiring } = rig();
    should(await wiring.apply('gate:F1:done:1', answer('board.gate:F1:done:1', 'Approve'))).equal(undefined);
  });

  it('should let only the owner answer, and ignore any act that is not a choice', async () => {
    const { wiring } = rig();
    const key = 'board.spec:F1:v1';
    should(await wiring.apply('spec:F1:v1', answer(key, 'Approve', { by: 'ferret:lead' }))).containEql({
      kind: 'final',
    });
    should(await wiring.apply('spec:F1:v1', answer(key, undefined, { answer: { effect: 'dismiss' } } as never))).equal(
      'applied',
    );
  });

  it('should say gone when the version is not waiting, and refuse a label the question does not offer', async () => {
    const { wiring, world, record } = rig();
    should(await wiring.apply('spec:F1:v1', answer('board.spec:F1:v1', 'Approve'))).containEql({ kind: 'gone' });
    await world.spec.write(F1, { markdown: spec(record) }, { kind: 'owner' });

    should(await wiring.apply('spec:F1:v1', answer('board.spec:F1:v1', 'Maybe'))).containEql({ kind: 'final' });
  });

  it('should approve once the owner chooses Approve, note Change, and park on Not now', async () => {
    const { wiring, world, record, notes, moves } = rig();
    await world.spec.write(F1, { markdown: spec(record) }, { kind: 'owner' });
    const key = 'board.spec:F1:v1';

    should(
      await wiring.apply(
        'spec:F1:v1',
        answer(key, 'Change', { answer: { effect: 'choose', choice: 'Change', text: 'smaller' } } as never),
      ),
    ).equal('applied');
    should(await wiring.apply('spec:F1:v1', answer(key, 'Change'))).equal('applied');
    should(await wiring.apply('spec:F1:v1', answer(key, 'Not now'))).equal('applied');
    should(await wiring.apply('spec:F1:v1', answer(key, 'Approve'))).equal('applied');

    should(notes[0]).containEql('smaller');
    should(notes[1]).not.containEql(':');
    should(moves).have.length(1);
    should(world.store.cards.get(F1)?.work?.stage).equal('work');
  });

  it('should report a refusal of the write as final', async () => {
    const { wiring, world, record } = rig();
    await world.spec.write(F1, { markdown: spec(record) }, { kind: 'owner' });
    const failing = specWiring({
      ports: {
        store: world.store,
        lanes: world.ports.lanes,
        clock: world.ports.clock,
        names: world.ports.names,
        machineId: world.ports.machineId,
        serial: world.ports.serial,
        valid: (task: never) => task,
        actorOf: async () => ({ kind: 'owner' }) as never,
      } as never,
      host: world.board,
      asks: {
        raise: async () => ({}) as never,
        find: async () => ({ rows: [] }) as never,
        close: async () => undefined,
      },
      move: async () => {
        throw new Error('the board is archived');
      },
      note: async () => undefined,
    });

    should(await failing.apply('spec:F1:v1', answer('board.spec:F1:v1', 'Not now'))).containEql({
      refused: 'the board is archived',
      kind: 'final',
    });
    should(wiring).be.ok();
  });
});

describe('specWiring.apply: a topic’s word', () => {
  it('should hand the owner’s choice to Asks with the answer id as proof', async () => {
    const calls: unknown[][] = [];
    const { wiring } = rig(async (...args) => void calls.push(args));

    should(await wiring.apply('autonomy:A7', answer('board.autonomy:A7', 'Keep going on its own'))).equal('applied');
    should(await wiring.apply('autonomy:A7', answer('board.autonomy:A7', 'Ask me every time'))).equal('applied');

    should(calls[0]).eql(['A7', 'own', { answerId: 'ans-1' }, { requestId: 'board.autonomy.ans-1' }]);
    should(calls[1]?.[1]).equal('ask');
  });

  it('should refuse a non-owner, a label that is neither, a build with no setter and a failed write (transient)', async () => {
    const { wiring } = rig();
    const key = 'board.autonomy:A7';
    should(await wiring.apply('autonomy:A7', answer(key, 'Keep going on its own', { by: 'ferret:x' }))).containEql({
      kind: 'final',
    });
    should(await wiring.apply('autonomy:A7', answer(key, 'Whatever'))).containEql({ kind: 'final' });
    should(await wiring.apply('autonomy:A7', answer(key, 'Keep going on its own'))).containEql({ kind: 'final' });
    should(await wiring.apply('autonomy:A7', answer(key, undefined, { answer: { effect: 'dismiss' } } as never))).equal(
      'applied',
    );

    const broken = rig(async () => {
      throw new Error('asks is down');
    });
    should(await broken.wiring.apply('autonomy:A7', answer(key, 'Ask me every time'))).containEql({
      kind: 'transient',
    });
    const notAnId = rig(async () => undefined);
    should(await notAnId.wiring.apply('autonomy:A7', answer(key, 'Ask me every time', { raiseKey: key }))).equal(
      'applied',
    );
  });
});
