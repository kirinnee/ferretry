import { describe, it } from 'bun:test';
import {
  decideCapability,
  DEFAULT_CAPABILITY_GRANTS,
  FULL_DEVICE_GRANTS,
  LIMITED_DEVICE_GRANTS,
  LIMITED_DEVICE_WORDS,
} from '@ferretry/core-gate/contract';
import type { CapabilityDemand } from '@ferretry/kernel/contract';
import should from 'should';
import { startAuthorityRefusal } from '../../../daemon/lib/work/start-authority.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';
import { workRoutes, workSubsystem, type WorkSubsystem } from '../../../daemon/routes/work.ts';

/** The Work routes call the service once with the id from the path, the parsed body, the caller from the credential and the request id. */
const calls: { readonly name: string; readonly args: unknown[] }[] = [];
const answer = { card: { id: 'F1' }, made: [] };
const record =
  (name: string) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    return answer as never;
  };
const subsystem: WorkSubsystem = {
  triage: record('triage'),
  move: record('move'),
  onMerge: record('onMerge'),
  hold: record('hold'),
  answer: record('answer'),
  unknown: record('unknown'),
  writeSpec: record('writeSpec'),
  approve: record('approve'),
  supersede: record('supersede'),
  specState: record('specState'),
  openWork: record('openWork'),
};
const routes = workRoutes(subsystem);

const call = (taskId: string, body: unknown, requestId?: string) =>
  ({
    request: {
      method: 'POST',
      path: '/x',
      query: new Map(),
      headers: new Map(requestId === undefined ? [] : [['x-fy-request-id', requestId]]),
      arrival: { kind: 'local' },
      text: async () => JSON.stringify(body),
    },
    params: new Map([['taskId', taskId]]),
    credential: { tokenClass: 'ferret', ferret: 'f1' },
    actor: 'ferret:f1',
  }) as never;

describe('the Work routes', () => {
  it('should hand each write the task id, the parsed body, the caller and the request id', async () => {
    calls.length = 0;
    const table = [
      ['POST /v1/board/tasks/:taskId/triage', 'triage', { triage: triage() }],
      ['POST /v1/board/tasks/:taskId/stage', 'move', { stage: 'spec' }],
      ['POST /v1/board/tasks/:taskId/on-merge', 'onMerge', { to: 'built' }],
      ['POST /v1/board/tasks/:taskId/hold', 'hold', { ask: 'loops.trip:F1:g1:2', choice: 'more-rounds' }],
      ['POST /v1/board/tasks/:taskId/answer', 'answer', { answer: 'It is the pictures.', next: [] }],
      ['POST /v1/board/tasks/:taskId/unknown', 'unknown', { question: 'Which key?', size: 'small' }],
      ['PUT /v1/board/tasks/:taskId/spec', 'writeSpec', { markdown: '# spec' }],
      ['POST /v1/board/tasks/:taskId/spec/approve', 'approve', { version: 2 }],
      ['POST /v1/board/tasks/:taskId/supersede', 'supersede', { words: 'use sqlite' }],
    ] as const;

    for (const [key, name, body] of table) {
      const response = await routes[key](call('F1', body, 'req-1'));
      should(response.status).equal(200);
      const made = calls.at(-1) ?? { name: '', args: [] };
      should(made.name).equal(name);
      should(made.args[0]).equal('F1');
      should(made.args[1]).eql(name === 'triage' ? { triage: triage() } : body);
      should(made.args[2]).eql({ kind: 'ferret', ferret: 'f1' });
      should(made.args[3]).equal('req-1');
    }
  });

  it('should read where the yes stands with the task id and the caller, and write nothing', async () => {
    calls.length = 0;
    const response = await routes['GET /v1/board/tasks/:taskId/spec'](call('F1', {}));
    should(response.status).equal(200);
    should(calls).have.length(1);
    should(calls[0]?.name).equal('specState');
    should(calls[0]?.args).eql(['F1', { kind: 'ferret', ferret: 'f1' }]);
    await should(routes['GET /v1/board/tasks/:taskId/spec'](call('not a task', {}))).rejectedWith({ status: 400 });
  });

  it('should pass no request id when the header is empty or absent', async () => {
    calls.length = 0;
    await routes['POST /v1/board/tasks/:taskId/spec/approve'](call('F1', {}, '  '));
    await routes['POST /v1/board/tasks/:taskId/spec/approve'](call('F1', {}));

    should(calls.map(made => made.args[3])).eql([undefined, undefined]);
  });

  it('should refuse a task id that is not one, and a body that is not the schema, with a 400', async () => {
    await should(routes['PUT /v1/board/tasks/:taskId/spec'](call('not a task', { markdown: 'x' }))).rejectedWith({
      status: 400,
    });
    await should(routes['PUT /v1/board/tasks/:taskId/spec'](call('F1', { markdown: '' }))).rejectedWith({
      status: 400,
    });
    await should(routes['POST /v1/board/tasks/:taskId/stage'](call('F1', { stage: 'nowhere' }))).rejectedWith({
      status: 400,
    });
  });
});

describe('workSubsystem', () => {
  it('should hand each write to the service that owns it, with the same four arguments', async () => {
    const made: string[] = [];
    const to =
      (name: string) =>
      async (...args: unknown[]) => {
        made.push(`${name}:${args.join(',')}`);
        return answer as never;
      };
    const wired = workSubsystem(
      { triage: to('work.triage'), move: to('work.move'), hold: to('work.hold') },
      {
        write: to('spec.write'),
        approve: to('spec.approve'),
        approvalState: to('spec.state'),
        supersede: to('spec.supersede'),
        openWork: to('spec.openWork'),
      },
      { answer: to('answers.answer'), unknown: to('answers.unknown') },
      { say: to('onMerge.say') },
    );
    const caller = { kind: 'owner' } as never;

    await wired.triage('F1' as never, {} as never, caller, 'r1');
    await wired.move('F1' as never, {} as never, caller, 'r2');
    await wired.hold('F1' as never, {} as never, caller, 'r2b');
    await wired.answer('F1' as never, {} as never, caller, 'r2c');
    await wired.unknown('F1' as never, {} as never, caller, 'r2d');
    await wired.writeSpec('F1' as never, {} as never, caller, 'r3');
    await wired.approve('F1' as never, {} as never, caller, 'r4');
    await wired.supersede('F1' as never, {} as never, caller, 'r5');
    await wired.specState('F1' as never, caller);
    await wired.onMerge('F1' as never, {} as never, caller, 'r6');

    should(made.map(line => line.split(':')[0])).deepEqual([
      'work.triage',
      'work.move',
      'work.hold',
      'answers.answer',
      'answers.unknown',
      'spec.write',
      'spec.approve',
      'spec.supersede',
      'spec.state',
      'onMerge.say',
    ]);
    should(made[7]).endWith(',r5');
  });
});

describe('what a paired device may do on the Board (the REAL grant rule)', () => {
  const APPROVE = 'POST /v1/board/tasks/:taskId/spec/approve';
  const HOLD = 'POST /v1/board/tasks/:taskId/hold';
  const NO_CONFIGURE = { ...DEFAULT_CAPABILITY_GRANTS, fleet: { use: true, configure: false } };
  /** A device with no fresh passkey, unless a row says otherwise. `everyAct`: the owner turned "ask again for each act" on. */
  const device = (
    { grants = FULL_DEVICE_GRANTS, machine = DEFAULT_CAPABILITY_GRANTS, everyAct = false, passkey = false } = {},
    body: unknown = { version: 2 },
  ) => {
    const evaluation = {
      grants: machine,
      governed: true,
      hostLocal: false,
      stepUp: passkey,
      useAsksStepUp: everyAct,
      device: grants,
    };
    return {
      ...(call('F1', body) as object),
      credential: { tokenClass: 'device' },
      actor: 'device:d1',
      governance: { governed: true, decide: (demand: CapabilityDemand) => decideCapability(demand, evaluation) },
    } as never;
  };
  const MORE_ROUNDS = { ask: 'loops.trip:F1:g1:2', choice: 'more-rounds' };
  /** Whether the task the caller moved into work would be started by the scheduler. */
  const starts = async (as: Parameters<typeof device>[0]): Promise<boolean> => {
    calls.length = 0;
    await routes['POST /v1/board/tasks/:taskId/stage'](device(as, { stage: 'work' }));
    const actor = calls[0]?.args[2];
    const history = [{ type: 'staged', to: 'work', actor }];
    return (
      (await startAuthorityRefusal(
        { ...workTask({ kind: 'find-out', triage: triage() }), history } as never,
        async () => undefined,
      )) === undefined
    );
  };

  it('should refuse the yes and More rounds from a limited device with the words it can read, and write nothing', async () => {
    calls.length = 0;
    for (const everyAct of [false, true]) {
      const refused = { status: 403, message: LIMITED_DEVICE_WORDS };
      await should(routes[APPROVE](device({ grants: LIMITED_DEVICE_GRANTS, everyAct }))).rejectedWith(refused);
      await should(routes[HOLD](device({ grants: LIMITED_DEVICE_GRANTS, everyAct }, MORE_ROUNDS))).rejectedWith(
        refused,
      );
    }
    should(calls).have.length(0);
  });

  it('should name the operator, not the device, when the right is off for the whole machine', async () => {
    calls.length = 0;
    await should(routes[APPROVE](device({ machine: NO_CONFIGURE }))).rejectedWith({
      status: 403,
      message: /^the operator of this machine has not granted/u,
    });
    should(calls).have.length(0);
  });

  it('should take the yes and More rounds of a full device as the owner’s, never asking a passkey', async () => {
    for (const everyAct of [false, true]) {
      calls.length = 0;
      await routes[APPROVE](device({ everyAct }));
      await routes[HOLD](device({ everyAct }, MORE_ROUNDS));
      should(calls.map(made => made.args[2])).eql([{ kind: 'owner' }, { kind: 'owner' }]);
    }
  });

  it('should start a task a full device moved into work only with a fresh passkey, as it was', async () => {
    for (const everyAct of [false, true]) {
      should(await starts({ everyAct })).equal(false);
      should(await starts({ everyAct, passkey: true })).equal(true);
    }
    should(await starts({ machine: NO_CONFIGURE })).equal(false);
  });

  it('should record the other moves of a limited device, and start nothing by them', async () => {
    should(await starts({ grants: LIMITED_DEVICE_GRANTS })).equal(false);
    should(calls.map(made => made.args[2])).eql([{ kind: 'owner', via: 'limited-device' }]);
  });
});
