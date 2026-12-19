import { describe, it } from 'bun:test';
import should from 'should';
import { triage } from './fixtures.ts';
import { workRoutes, type WorkSubsystem } from '../../../daemon/routes/work.ts';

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
  writeSpec: record('writeSpec'),
  approve: record('approve'),
  supersede: record('supersede'),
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
