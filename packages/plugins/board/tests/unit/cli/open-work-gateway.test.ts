import { describe, it } from 'bun:test';
import should from 'should';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ClientSpecGateway } from '../../../cli/lib/spec-commands.ts';

/** The gateway over a daemon that answers `openWork`, with every call it was sent. */
const over = (openWork: unknown) => {
  const calls: unknown[] = [];
  const client = {
    call: async (route: string, init: unknown) => {
      calls.push([route, init]);
      return { openWork };
    },
  } as unknown as PluginClient;
  return { calls, gateway: new ClientSpecGateway(client) };
};

describe('ClientSpecGateway.openWork', () => {
  const list = { lines: ['&F2 · ready · Badge colour'], total: 3, cut: 2 };

  it('should ask for the short list, or for all of it, and hand back what the daemon says', async () => {
    const { calls, gateway } = over(list);
    should(await gateway.openWork('F7', false)).eql(list);
    should(await gateway.openWork('F7', true)).eql(list);
    should(calls).eql([
      ['GET /v1/board/tasks/:taskId/spec', { params: { taskId: 'F7' }, query: { openWork: '1' } }],
      ['GET /v1/board/tasks/:taskId/spec', { params: { taskId: 'F7' }, query: { openWork: 'all' } }],
    ]);
  });

  it('should answer nothing for a task whose plan is not asked, and refuse an answer it cannot read', async () => {
    should(await over(null).gateway.openWork('F7', false)).equal(null);
    await should(over({ lines: 'none' }).gateway.openWork('F7', false)).rejected();
  });
});
