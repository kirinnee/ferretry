import { afterEach, expect, spyOn, test } from 'bun:test';
import type { PluginClient, TerminalIo } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const AT = '2026-12-16T12:00:00.000Z';
const running = { state: 'running', id: 'p1', startedAt: AT, endsAt: AT };
let sleep: ReturnType<typeof spyOn> | undefined;
afterEach(() => sleep?.mockRestore());

test('fy daemon profile asks once a second for the report, and gives up a minute after it should have come', async () => {
  sleep = spyOn(Bun, 'sleep').mockResolvedValue(undefined);
  const said: string[] = [];
  const io: TerminalIo = { out: text => said.push(text), err: text => said.push(text), isTty: false };
  const asked: string[] = [];
  const client: PluginClient = {
    call: async route => {
      asked.push(route);
      return running as never;
    },
    subscribe: () => () => {},
  };
  const verbs = cli.build?.({ manifest, client, io }).verbs;
  expect(await verbs?.['daemon profile']?.({ args: [], options: { seconds: '5' } })).toBe(1);
  // The window's 5 seconds and 60 more, the first ask included.
  expect(asked.filter(route => route.startsWith('GET'))).toHaveLength(66);
  expect(said.join('\n')).toContain('the daemon did not finish the profile');
});
