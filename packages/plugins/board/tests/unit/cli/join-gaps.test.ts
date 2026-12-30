/** The gateway of `fy task merge`: what it sends to the daemon for a join and for its undo, and what it hands back. */
import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientBoardGateway } from '../../../cli/lib/gateway.ts';

const over = (answer: unknown) => {
  const calls: unknown[] = [];
  const client = {
    call: async (route: string, init: unknown) => {
      calls.push([route, init]);
      return answer;
    },
  } as unknown as PluginClient;
  return { calls, gateway: new ClientBoardGateway(client) };
};

describe('ClientBoardGateway: join and undo', () => {
  const answer = { into: 'F2', tasks: ['F8', 'F9'], left: ['&F8 itself waited on &F1.'] };

  test('sends the join to the task it goes into, and hands back what the daemon says', async () => {
    const { calls, gateway } = over(answer);

    expect(await gateway.join('F2', { from: ['F8', 'F9'], why: 'one bed' })).toEqual(answer);

    expect(calls).toEqual([
      [
        'POST /v1/board/tasks/:taskId/merge',
        { params: { taskId: 'F2' }, body: { from: ['F8', 'F9'], why: 'one bed' } },
      ],
    ]);
  });

  test('sends the undo to the old task, with or without a reason', async () => {
    const { calls, gateway } = over(answer);

    expect(await gateway.undo('F8', { why: 'not the same' })).toEqual(answer);
    expect(await gateway.undo('F9', {})).toEqual(answer);

    expect(calls).toEqual([
      ['POST /v1/board/tasks/:taskId/merge/undo', { params: { taskId: 'F8' }, body: { why: 'not the same' } }],
      ['POST /v1/board/tasks/:taskId/merge/undo', { params: { taskId: 'F9' }, body: {} }],
    ]);
  });

  test('refuses an answer it cannot read, for both', async () => {
    const { gateway } = over({ into: 'F2', tasks: [] });

    await expect(gateway.join('F2', { from: ['F8'], why: 'x' })).rejects.toThrow();
    await expect(gateway.undo('F8', {})).rejects.toThrow();
  });
});
