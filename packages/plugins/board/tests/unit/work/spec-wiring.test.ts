import { describe, it } from 'bun:test';
import should from 'should';
import { AskForbiddenError, type ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import type { TaskId, TriageRecord } from '../../../contract/index.ts';
import { requiredSections, triageDepth } from '../../../contract/index.ts';
import { BoardUnavailableError } from '../../../daemon/lib/board/index.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const F1 = 'F1' as TaskId;
const OWNER = { kind: 'owner' } as const;

const spec = (record: TriageRecord): string =>
  [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- as it was [rule]' : 'said',
      '',
    ]),
  ].join('\n');

const answer = (key: string, choice: string | undefined, over: Record<string, unknown> = {}): ApplyingAnswer =>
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
      work: { kind: 'make', stage: 'spec', triage: record, topic: { ferret: 'lead', id: 'A7' } },
    }),
  ]);
  const raised: unknown[] = [];
  const actors: unknown[] = [];
  const wiring = specWiring({
    tell: undefined,
    lines: { judge: async () => 'tell' },
    ports: {
      store: world.store,
      clock: world.ports.clock,
      names: world.ports.names,
      machineId: world.ports.machineId,
      serial: world.ports.serial,
      valid: (task: never) => task,
      actorOf: async (caller: unknown) => {
        actors.push(caller);
        return { kind: 'owner' } as never;
      },
    } as never,
    host: world.board,
    asks: {
      raiseAgenda: async input => {
        raised.push(input);
        return 'A9' as never;
      },
      find: async () => ({ rows: [] }) as never,
      close: async () => undefined,
      topicFields: async () => undefined,
      ...(setAutonomy === undefined ? {} : { setTopicAutonomy: setAutonomy as never }),
    },
  });
  const task = () => world.store.cards.get(F1);
  const notes = () => (task()?.history ?? []).filter(event => event.type === 'note');
  return { world, wiring, raised, record, task, notes, actors };
};

describe('specWiring.apply: a spec’s yes, before the answer is recorded (the hook)', () => {
  it('should not touch an entry that is not its own', async () => {
    const { wiring } = rig();
    should(await wiring.apply('gate:F1:done:1', answer('board.gate:F1:done:1', 'approve'), false)).equal(undefined);
  });

  it('should let only the owner answer, and ignore any act that is not a choice', async () => {
    const { wiring } = rig();
    const key = 'board.spec:F1:v1';
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve', { by: 'ferret:lead' }), false)).containEql({
      kind: 'final',
    });
    should(
      await wiring.apply('spec:F1:v1', answer(key, undefined, { answer: { effect: 'dismiss' } } as never), false),
    ).equal('applied');
  });

  it('should say gone when the version is not waiting, refuse an option the question does not offer, and WRITE NOTHING', async () => {
    const { wiring, record, task, notes } = rig();
    const key = 'board.spec:F1:v1';
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve'), false)).containEql({ kind: 'gone' });
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    const before = task()?.history.length;

    should(await wiring.apply('spec:F1:v1', answer(key, 'maybe'), false)).containEql({ kind: 'final' });
    should(await wiring.apply('spec:F1:v1', answer(key, undefined), false)).containEql({ kind: 'final' });
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve'), false)).equal('applied');
    should(await wiring.apply('spec:F1:v1', answer(key, 'change'), false)).equal('applied');
    should(await wiring.apply('spec:F1:v1', answer(key, 'not-now'), false)).equal('applied');

    // The answer is not recorded yet: the board's state is exactly what it was.
    should(task()?.history.length).equal(before);
    should(task()?.work?.stage).equal('spec');
    should(notes()).have.length(0);
  });
});

describe('specWiring.apply: a spec’s yes, from the committed answer (the feed)', () => {
  const key = 'board.spec:F1:v1';

  it('should record which key an owner’s yes came with: a device, or the computer’s own', async () => {
    for (const [who, caller] of [
      [{ by: 'host' }, { kind: 'owner', via: 'admin-token' }],
      [
        { by: 'host', mayStartFerrets: true },
        { kind: 'owner', via: 'admin-token' },
      ],
      [{ by: 'device:d1', mayStartFerrets: true }, { kind: 'owner' }],
      [
        { by: 'device:d1', mayStartFerrets: false },
        { kind: 'owner', via: 'limited-device' },
      ],
      // not known is never taken as a yes, and is told apart from a device that may not
      [{ by: 'device:d1' }, { kind: 'owner', via: 'limited-device', rightsUnknown: true }],
    ] as const) {
      const { wiring, record, actors } = rig();
      await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
      actors.length = 0;
      should(await wiring.apply('spec:F1:v1', answer(key, 'approve', { ...who }), true)).equal('applied');
      should(actors.length).be.above(0);
      for (const actor of actors) should(actor).eql(caller);
    }
  });

  it('should approve once however often the same answer is delivered', async () => {
    const { wiring, record, task } = rig();
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);

    should(await wiring.apply('spec:F1:v1', answer(key, 'approve'), true)).equal('applied');
    // The feed delivers it again (a crash before the cursor moved), and the hook once more: the first write answers, the task is not asked.
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve'), true)).equal('applied');

    should(task()?.work?.stage).equal('work');
    should(task()?.history.filter(event => event.type === 'spec-approved')).have.length(1);
  });

  it('should note a Change once per answer, with the owner’s words, and leave the spec waiting', async () => {
    const { wiring, record, task, notes } = rig();
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    const change = (id: string, text?: string) =>
      answer(key, 'change', {
        answerId: id,
        answer: { effect: 'choose', choice: 'change', ...(text === undefined ? {} : { text }) },
      } as never);

    should(await wiring.apply('spec:F1:v1', change('ans-1', 'smaller'), true)).equal('applied');
    should(await wiring.apply('spec:F1:v1', change('ans-1', 'smaller'), true)).equal('applied');
    should(notes()).have.length(1);
    should(await wiring.apply('spec:F1:v1', change('ans-2'), true)).equal('applied');

    should(notes()).have.length(2);
    should((notes()[0] as { text: string }).text).containEql('smaller');
    should(task()?.work?.stage).equal('spec');
  });

  it('should park on Not now once, and call an answer to a replaced version gone', async () => {
    const { wiring, record, task } = rig();
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);

    should(await wiring.apply('spec:F1:v1', answer(key, 'not-now'), true)).equal('applied');
    should(await wiring.apply('spec:F1:v1', answer(key, 'not-now'), true)).equal('applied');
    should(task()?.history.filter(event => event.type === 'staged' && event.to === 'parked')).have.length(1);
    // A different answer to the same version, after the task moved on: refused as gone, and nothing is written.
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve', { answerId: 'ans-9' }), true)).containEql({
      kind: 'gone',
    });
    should(await wiring.apply('spec:F1:v7', answer('board.spec:F1:v7', 'approve'), true)).containEql({ kind: 'gone' });
    should(task()?.work?.stage).equal('parked');
  });

  it('should tell the feed to try again when the board is unavailable, and call any other refusal final', async () => {
    const { wiring, record, world } = rig();
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    const act = world.store.write.bind(world.store);
    world.store.write = (async () => {
      throw new BoardUnavailableError('the disk is full');
    }) as never;
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve', { answerId: 'ans-5' }), true)).containEql({
      kind: 'transient',
    });
    world.store.write = (async () => {
      throw new Error('something else');
    }) as never;
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve', { answerId: 'ans-6' }), true)).containEql({
      kind: 'final',
      refused: 'something else',
    });
    world.store.write = act as never;
    should(await wiring.apply('spec:F1:v1', answer(key, 'approve', { answerId: 'ans-7' }), true)).equal('applied');
  });
});

describe('specWiring.apply: a topic’s word', () => {
  const key = 'board.autonomy:A7';

  it('should write nothing before the answer is recorded, and hand Asks the answer id as proof once it is', async () => {
    const calls: unknown[][] = [];
    const { wiring } = rig(async (...args) => void calls.push(args));

    should(await wiring.apply('autonomy:A7', answer(key, 'own'), false)).equal('applied');
    should(calls).have.length(0);
    should(await wiring.apply('autonomy:A7', answer(key, 'own'), true)).equal('applied');
    should(await wiring.apply('autonomy:A7', answer(key, 'ask', { answerId: 'ans-2' }), true)).equal('applied');

    should(calls[0]).eql(['A7', 'own', { answerId: 'ans-1' }, { requestId: 'board.autonomy.ans-1' }]);
    should(calls[1]?.[1]).equal('ask');
  });

  it('should refuse a non-owner, an option that is neither, a build with no setter, and an id that is no ask id', async () => {
    const { wiring } = rig();
    should(await wiring.apply('autonomy:A7', answer(key, 'own', { by: 'ferret:x' }), true)).containEql({
      kind: 'final',
    });
    should(await wiring.apply('autonomy:A7', answer(key, 'whatever'), true)).containEql({ kind: 'final' });
    should(await wiring.apply('autonomy:A7', answer(key, 'own'), true)).containEql({ kind: 'final' });
    should(
      await wiring.apply('autonomy:A7', answer(key, undefined, { answer: { effect: 'dismiss' } } as never), true),
    ).equal('applied');
    const setter = rig(async () => undefined);
    should(await setter.wiring.apply('autonomy:A7', answer(key, 'own'), true)).equal('applied');
  });

  it('should call a refusal by Asks final, and any other failure transient (the feed tries again)', async () => {
    const forbidden = rig(async () => {
      throw new AskForbiddenError('not a grant');
    });
    const down = rig(async () => {
      throw new Error('asks is down');
    });
    const text = rig(async () => {
      throw 'a string';
    });

    should(await forbidden.wiring.apply('autonomy:A7', answer(key, 'ask'), true)).containEql({ kind: 'final' });
    should(await down.wiring.apply('autonomy:A7', answer(key, 'ask'), true)).containEql({ kind: 'transient' });
    should(await text.wiring.apply('autonomy:A7', answer(key, 'ask'), true)).containEql({
      kind: 'transient',
      refused: 'a string',
    });
  });
});
