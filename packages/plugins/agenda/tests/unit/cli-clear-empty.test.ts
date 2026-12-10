/** `fy agenda clear --agents` with nothing to clear says so and asks nothing (G1). */
import { expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';

test('says there is nothing to clear and goes no further, even without --yes', async () => {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string) => {
      calls.push(route);
      return { cleared: 0, ferrets: 2 };
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => void out.push(text), err: text => void err.push(text), isTty: false };
  const half = cli.build?.({ manifest: cli.manifest, client, io });
  const verb = ((half?.verbs ?? {}) as Record<string, (i: VerbInvocation) => Promise<number>>)['agenda clear'];
  expect(await verb?.({ args: [], options: { agents: true } })).toBe(0);
  expect(out.join('')).toContain('nothing to clear: the agent ferrets have no open asks');
  expect(err.join('')).toBe('');
  // One call only: the count. A clear was never sent.
  expect(calls).toEqual(['POST /v1/agenda/clear-agents']);
});

test('refuses a --limit above what the daemon serves, before asking it anything', async () => {
  const calls: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string) => {
      calls.push(route);
      return { sessions: [] };
    },
    subscribe: () => () => undefined,
  } as unknown as PluginClient;
  const io: TerminalIo = { out: () => undefined, err: text => void err.push(text), isTty: false };
  const half = cli.build?.({ manifest: cli.manifest, client, io });
  const verb = ((half?.verbs ?? {}) as Record<string, (i: VerbInvocation) => Promise<number>>)['agenda open'];
  expect(await verb?.({ args: [], options: { limit: '501' } })).toBe(1);
  expect(err.join('')).toBe('--limit is at most 500\n');
  expect(calls).toEqual([]);
});
