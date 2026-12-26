import { describe, it } from 'bun:test';
import should from 'should';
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
  hold: record('hold'),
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
      ['POST /v1/board/tasks/:taskId/hold', 'hold', { ask: 'loops.trip:F1:g1:2', choice: 'more-rounds' }],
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
    );
    const caller = { kind: 'owner' } as never;

    await wired.triage('F1' as never, {} as never, caller, 'r1');
    await wired.move('F1' as never, {} as never, caller, 'r2');
    await wired.hold('F1' as never, {} as never, caller, 'r2b');
    await wired.writeSpec('F1' as never, {} as never, caller, 'r3');
    await wired.approve('F1' as never, {} as never, caller, 'r4');
    await wired.supersede('F1' as never, {} as never, caller, 'r5');
    await wired.specState('F1' as never, caller);

    should(made.map(line => line.split(':')[0])).deepEqual([
      'work.triage',
      'work.move',
      'work.hold',
      'spec.write',
      'spec.approve',
      'spec.supersede',
      'spec.state',
    ]);
    should(made[5]).endWith(',r5');
  });
});

describe('a device that only reads and chats decides nothing on the Board', () => {
  const device = (decide: () => { allowed: boolean; refusal: string }, body: unknown = { version: 2 }) =>
    ({
      ...(call('F1', body) as object),
      credential: { tokenClass: 'device' },
      actor: 'device:d1',
      governance: { governed: true, decide },
    }) as never;
  const limited = () => ({ allowed: false, refusal: 'device-not-granted' });
  const needsPasskey = () => ({ allowed: false, refusal: 'step-up-required' });
  const held = () => ({ allowed: true, refusal: 'granted' });

  it('should refuse the yes and More rounds from a limited device with the words it can read, and write nothing', async () => {
    for (const key of ['POST /v1/board/tasks/:taskId/spec/approve', 'POST /v1/board/tasks/:taskId/hold'] as const) {
      calls.length = 0;
      await should(
        routes[key](
          device(
            limited,
            key.endsWith('/hold') ? { ask: 'loops.trip:F1:g1:2', choice: 'more-rounds' } : { version: 2 },
          ),
        ),
      ).rejectedWith({
        status: 403,
        message: 'This device can read and chat. Answer on another one, or at the computer.',
      });
      should(calls).have.length(0);
    }
  });

  it('should let a full device through, also one that holds fleet.configure but has no fresh passkey yet', async () => {
    for (const decide of [held, needsPasskey]) {
      calls.length = 0;
      const response = await routes['POST /v1/board/tasks/:taskId/spec/approve'](device(decide));
      should(response.status).equal(200);
      should(calls.map(made => made.args[2])).eql([{ kind: 'owner' }]);
    }
  });

  it('should leave the other Board moves as they were: a limited device is still recorded, not refused, there', async () => {
    calls.length = 0;
    const response = await routes['POST /v1/board/tasks/:taskId/stage'](device(limited, { stage: 'spec' }));
    should(response.status).equal(200);
    should(calls.map(made => made.args[2])).eql([{ kind: 'owner', via: 'limited-device' }]);
  });
});
