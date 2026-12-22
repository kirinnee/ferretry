import { endpointsClient } from '@ferretry/kernel/manifest';
import { TerminalsEndpoints } from '../../../../contract/index.ts';
import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { TerminalToolsClient } from '../../../../cli/lib/agent-tools/client.ts';
import { recordingClient } from '../../../support/cli/doubles.ts';

const AT = '2026-11-07T10:00:00.000Z';
const VIEW = {
  sessionId: 'f-1',
  driving: [],
  takeovers: [{ surface: 'terminal', id: 't-1', name: 'dev', by: { by: 'local' }, since: AT }],
  handed: [],
  opened: [],
  asked: [],
};

describe('what the terminal verbs make of the daemon’s answers', () => {
  it('falls back to the answer’s text when its data is no report, and keeps the error flag', async () => {
    const { client } = recordingClient(() => ({ text: 'taken over', isError: true, data: { nope: 1 } }));
    const answer = await new TerminalToolsClient(endpointsClient(TerminalsEndpoints, client), client).call(
      'terminal_close',
      { name: 'dev' },
      'f-1',
    );
    expect(answer).toEqual({ report: { summary: 'taken over' }, isError: true });
  });

  it('reads who holds what for a ferret, and refuses a view in the wrong shape', async () => {
    const { client, calls } = recordingClient(() => VIEW);
    const view = await new TerminalToolsClient(endpointsClient(TerminalsEndpoints, client), client).view('f-1');
    expect(view.takeovers).toHaveLength(1);
    expect(calls).toEqual([
      { route: 'GET /v1/ferrets/:ferretId/surfaces/terminals/control', params: { ferretId: 'f-1' } },
    ]);
    const broken: PluginClient = { call: async () => ({ nope: true }) as never, subscribe: () => () => undefined };
    await expect(
      new TerminalToolsClient(endpointsClient(TerminalsEndpoints, broken), broken).view('f-1'),
    ).rejects.toThrow();
  });
});
