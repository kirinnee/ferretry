import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { addedHookRoutes } from '../../daemon/lib/hook-routes.ts';
import { LiveDaemonHooks } from '../../daemon/lib/live-hooks.ts';
import { readDaemonHooks } from '../../daemon/lib/daemon-hooks.ts';
import { quietLog, TestClock } from './support.ts';

function call(id: string | undefined, body: unknown): CallContext {
  return {
    params: new Map(id === undefined ? [] : [['id', id]]),
    request: { text: async () => JSON.stringify(body) },
  } as unknown as CallContext;
}

describe('added command route bridge', () => {
  test('discovers only running commands and checks the live declaration after reading each call', async () => {
    // Arrange
    const live = new LiveDaemonHooks(new TestClock(), quietLog);
    const subject = addedHookRoutes(live);
    expect(JSON.parse((await subject['GET /v1/plugins/commands']()).body as string)).toEqual({ plugins: [] });
    live.replace(
      'standup',
      readDaemonHooks('standup', { actions: { cli: [{ verb: 'x-standup today', summary: 'Today' }] } }),
      async () => ({ status: 200, headers: {}, body: JSON.stringify({ code: 4, out: 'today', err: '' }) }),
    );
    // Act / Assert
    expect(JSON.parse((await subject['GET /v1/plugins/commands']()).body as string)).toMatchObject({
      plugins: [{ id: 'standup', commands: [{ verb: 'x-standup today' }] }],
    });
    const invoke = subject['POST /v1/plugins/added/:id/command'];
    expect(
      JSON.parse((await invoke(call('standup', { name: 'x-standup today', args: [], options: {} }))).body as string),
    ).toEqual({ code: 4, out: 'today', err: '' });
    await expect(invoke(call('standup', { name: 'x-standup missing', args: [], options: {} }))).rejects.toMatchObject({
      status: 404,
    });
    await expect(invoke(call('missing', { name: 'x-standup today', args: [], options: {} }))).rejects.toMatchObject({
      status: 404,
    });
    await expect(invoke(call('Bad Id', {}))).rejects.toMatchObject({ status: 404 });
    await expect(invoke(call(undefined, {}))).rejects.toMatchObject({ status: 404 });
    await expect(
      invoke(call('standup', { name: 'x-standup today', args: 'invalid', options: {} })),
    ).rejects.toMatchObject({ status: 400 });
    live.remove('standup');
    await expect(invoke(call('standup', { name: 'x-standup today', args: [], options: {} }))).rejects.toMatchObject({
      status: 404,
    });
  });
});
