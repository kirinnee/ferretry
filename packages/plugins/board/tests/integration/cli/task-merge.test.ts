/** `fy task merge` and the number of a joined task, through the command half as the shell builds it. */
import { describe, expect, test } from 'bun:test';
import { boardTask, taskResponse } from '../../unit/cli/fixtures.ts';
import { run } from './harness.ts';

const JOIN = { by: 'wren', at: '2026-12-30T05:00:00.000Z', why: 'one bed', until: '2027-01-29T05:00:00.000Z' };
const OLD = taskResponse({
  ...boardTask({ id: 'F8', title: 'Bean bed' }),
  joinedInto: { ...JOIN, id: 'F2', title: 'Garden' },
});
const NEW = taskResponse(boardTask({ id: 'F2', title: 'Garden' }));
const GET = 'GET /v1/board/tasks/:taskId';
const answers = {
  'GET /v1/ferrets': [],
  [GET]: (call: { init?: { params?: Record<string, string> } | undefined }) =>
    call.init?.params?.taskId === 'F8' ? OLD : NEW,
};
const reads = (result: Awaited<ReturnType<typeof run>>) =>
  result.calls.filter(call => call.route === GET).map(call => call.init?.params?.taskId);

describe('fy task merge', () => {
  test('posts a join to the task that goes on, and an undo to the one that went', async () => {
    const answer = { into: 'F2', tasks: ['F8'], left: ['&F8 itself waited on &F1.'] };
    const joined = await run('task merge', {
      args: ['F8'],
      options: { into: 'F2', why: 'one bed' },
      answers: { 'POST /v1/board/tasks/:taskId/merge': answer },
    });
    expect([joined.code, joined.err]).toEqual([0, '']);
    expect(joined.calls[0]).toEqual({
      route: 'POST /v1/board/tasks/:taskId/merge',
      init: { params: { taskId: 'F2' }, body: { from: ['F8'], why: 'one bed' } },
    });
    expect(joined.out).toContain('- &F8 itself waited on &F1.');
    const undone = await run('task merge', {
      options: { undo: 'F8' },
      answers: { 'POST /v1/board/tasks/:taskId/merge/undo': { ...answer, left: [] } },
    });
    expect(undone.calls[0]?.init).toEqual({ params: { taskId: 'F8' }, body: {} });
    const broken = await run('task merge', {
      options: { undo: 'F8' },
      answers: { 'POST /v1/board/tasks/:taskId/merge/undo': { into: 7 } },
    });
    expect(broken.code).toBe(1);
  });
});

describe('fy task show of a joined number', () => {
  test('shows the task it went into and says so; --itself and --json show the old one', async () => {
    const led = await run('task show', { args: ['F8'], answers });
    expect([led.code, reads(led)]).toEqual([0, ['F8', 'F2']]);
    expect(led.out).toStartWith('&F8 was joined into &F2. &F8 itself: fy task show F8 --itself\n');
    const itself = await run('task show', { args: ['F8'], options: { itself: true }, answers });
    expect(reads(itself)).toEqual(['F8']);
    expect(itself.out).toContain('Joined into &F2 "Garden"');
    const json = await run('task show', { args: ['F8'], options: { json: true }, answers });
    expect(JSON.parse(json.out).task.joinedInto.id).toBe('F2');
    const yaml = await run('task show', { args: ['F8'], options: { yaml: true }, answers });
    expect(yaml.out).toContain('task patch F2 --file');
  });
});
