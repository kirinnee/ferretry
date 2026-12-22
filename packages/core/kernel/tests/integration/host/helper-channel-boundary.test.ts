/**
 * `permissions.helperChannel` is Accounts' alone, and the BOOT enforces it; a plugin that did not declare it holds a port
 * whose every open refuses by name. Through the production composition (`bootHost` over `realAdapters`): the channel a
 * declaring plugin opens is the real one, and a connection it refuses is written to the kernel log by plugin and reason
 * code only.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { BoundProgram, KernelPorts } from '../../../contract/ports.ts';
import { bootHost, type RunningHost } from '../../../host/host.ts';
import type { LogRecord } from '../../../host/log.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';

const homes: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  for (const host of running.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const kernels: Record<string, KernelPorts> = {};
const plugin = (id: string, declare: boolean) =>
  implementDaemon(
    definePlugin({
      id,
      title: id,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      ...(declare ? { permissions: { helperChannel: true as const } } : {}),
    }),
    {
      build: ctx => {
        kernels[id] = ctx.kernel;
        return {};
      },
    },
  );

async function boot(): Promise<{ host: RunningHost; records: LogRecord[] }> {
  const parent = await mkdtemp(`${tmpdir()}/fy-hc-boundary-`);
  homes.push(parent);
  const home = `${parent}/home`;
  const records: LogRecord[] = [];
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [plugin('accounts', true), plugin('intruder', true), plugin('plain', false)],
    adapters: realAdapters(home, record => records.push(record), { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error('the host refused to boot');
  running.push(outcome.host);
  return { host: outcome.host, records };
}

const exe = statSync(process.execPath, { bigint: true });
const helper: BoundProgram = {
  program: process.execPath,
  identity: { device: exe.dev, inode: exe.ino },
  check: { argv: [], expected: '' },
  verify: async () => true,
};
const shape = { arguments: ['docker-credential-fy'], environment: [{ name: 'PATH' }] };

test('only accounts may declare it; any other plugin is refused at boot', async () => {
  const { host } = await boot();
  expect(host.plugins.get('accounts')?.status).toBe('serving');
  expect(host.plugins.get('intruder')?.status).toBe('failed');
  expect(host.plugins.get('intruder')?.failure).toMatch(/helperChannel.*only accounts/u);
});

test('a plugin that did not declare it cannot open a channel, and the refusal names it', async () => {
  await boot();
  const scratch = await kernels.plain?.scratch.open();
  try {
    await expect(
      kernels.plain?.helperChannel.open(scratch!, {
        helper,
        server: 's',
        maxDeliveries: 1,
        deadlineMs: 1000,
        ...shape,
        refused: () => undefined,
      }),
    ).rejects.toThrow(/plain did not declare permissions\.helperChannel/u);
  } finally {
    await scratch?.close();
  }
});

test('the declaring plugin opens the real channel; a refused connection is logged by plugin and reason only', async () => {
  const { records } = await boot();
  const scratch = await kernels.accounts!.scratch.open();
  const told: string[] = [];
  const channel = await kernels.accounts!.helperChannel.open(scratch, {
    helper,
    server: 'https://index.docker.io/v1/',
    maxDeliveries: 1,
    deadlineMs: 10_000,
    ...shape,
    refused: reason => told.push(reason),
  });
  try {
    // This test process is nobody's named child: it connects, and gets nothing.
    const socket = await Bun.connect({ unix: channel.path, socket: { data() {}, error() {}, close() {} } });
    socket.write('get https://index.docker.io/v1/\n');
    for (let waited = 0; told.length === 0 && waited < 5000; waited += 20) await Bun.sleep(20);
    socket.end();
    expect(told).toEqual(['early']);
    const logged = records.filter(record => record.message === 'a helper connection was refused');
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0])).toContain('accounts');
    expect(JSON.stringify(logged[0])).toContain('early');
    expect(JSON.stringify(logged[0])).not.toContain('index.docker.io');
  } finally {
    await channel.close();
    await scratch.close();
  }
});
