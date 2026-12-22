/**
 * The helper channel's TIME claims, which depend on the machine: how soon a connection is gone after its limit (a silent, slow,
 * deaf or stuck-read peer; eight at once), how soon `close()` ends every connection, how soon a wrong peer is closed, and that the
 * clock-tick wait does not wait out a clock set back. The deterministic part of each (what was refused, that the channel is still
 * open, that nothing waited for the channel's deadline) is proved in tests/integration/host/helper-channel.test.ts, which goes red
 * by itself when a limit is broken; this file only measures how fast. Linux only, like the channel.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoundProgram, HelperChannel, HelperRefusal, ScratchDirectory } from '../../../contract/ports.ts';
import { hostProcessFacts, type ProcessFactsReader } from '../../../host/adapters/process-facts.ts';
import { helperChannelPort } from '../../../host/helper-channel.ts';
import { scratchPort } from '../../../host/scratch.ts';
import { helperClientSource } from '../../support/helper-channel-client.ts';

const SERVER = 'https://index.docker.io/v1/';
const CONFIG = '{"credHelpers":{"https://index.docker.io/v1/":"fy"}}';
const NAME = 'docker-credential-fy';
const uid = process.getuid?.() ?? -1;
const facts = hostProcessFacts();

let work: string;
let client: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'fy-hc-rw-'));
  client = join(work, 'client.ts');
  writeFileSync(client, helperClientSource);
});

const statOf = (path: string) => statSync(path, { bigint: true });
const HELPER: BoundProgram = {
  program: realpathSync(process.execPath),
  identity: { device: statOf(realpathSync(process.execPath)).dev, inode: statOf(realpathSync(process.execPath)).ino },
  check: { argv: [], expected: '' },
  verify: async () => true,
};

interface Rig {
  readonly folder: ScratchDirectory;
  readonly channel: HelperChannel;
  readonly refused: HelperRefusal[];
  readonly calls: { reason: HelperRefusal; count: number }[];
}
const folders: ScratchDirectory[] = [];
const channels: HelperChannel[] = [];
afterEach(async () => {
  for (const channel of channels.splice(0)) await channel.close().catch(() => undefined);
  for (const folder of folders.splice(0)) await folder.close();
});

/** A run folder, a channel with a 2-minute deadline (only the connection limit can end a connection soon), and the seal. */
async function rig(
  options: { connectionMs?: number; reader?: ProcessFactsReader; sealed?: boolean; now?: () => number } = {},
  answer: () => Promise<Uint8Array | undefined> = async () => new TextEncoder().encode('{"Secret":"s"}'),
): Promise<Rig> {
  const folder = await scratchPort('fy-hc-rw-').open();
  folders.push(folder);
  const refused: HelperRefusal[] = [];
  const calls: { reason: HelperRefusal; count: number }[] = [];
  const channel = await helperChannelPort({
    uid,
    facts: options.reader ?? facts,
    ...(options.connectionMs === undefined ? {} : { connectionMs: options.connectionMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  }).open(folder, {
    helper: HELPER,
    server: SERVER,
    maxDeliveries: 1,
    deadlineMs: 120_000,
    arguments: [NAME, client],
    environment: [
      { name: 'PATH', value: folder.anchored('bin') },
      { name: 'HELPER_SOCKET', value: folder.anchored('h.sock') },
      { name: 'HELPER_LINE' },
      { name: 'HELPER_MODE' },
      { name: 'PWD' },
    ],
    refused: (reason, count) => {
      refused.push(reason);
      calls.push({ reason, count });
    },
  });
  channels.push(channel);
  await folder.makeDirectory('bin');
  await folder.symlink(`bin/${NAME}`, channel.program);
  await folder.makeDirectory('docker-config');
  await folder.makeDirectory('home');
  channel.serve(async () => await answer());
  if (options.sealed !== false)
    await channel.seal({
      directories: ['bin', 'docker-config'],
      helper: `bin/${NAME}`,
      files: [{ rel: 'docker-config/config.json', bytes: new TextEncoder().encode(CONFIG) }],
      unsealed: ['home'],
    });
  return { folder, channel, refused, calls };
}

/** A stand-in for docker (a `sh`) whose children run the helper in `mode`, `times` of them at once. */
function dockerWith(r: Rig, mode: 'send' | 'slow' | 'silent' | 'deaf', times = 1): { readonly docker: number } {
  const body = `for i in ${Array.from({ length: times }, (_, i) => i).join(' ')}; do ${NAME} "$@" & done; wait`;
  const child = Bun.spawn(['/bin/sh', '-c', `${body}; exit 0`, 'sh', client], {
    env: {
      PATH: r.folder.anchored('bin'),
      HELPER_SOCKET: r.channel.path,
      HELPER_LINE: `get ${SERVER}`,
      HELPER_MODE: mode,
    },
    stdout: 'pipe',
    stderr: 'ignore',
    stdin: 'ignore',
  });
  r.channel.parent({ pid: child.pid });
  return { docker: child.pid };
}

const eventually = async (done: () => boolean, ms: number): Promise<void> => {
  for (let waited = 0; !done() && waited < ms; waited += 10) await Bun.sleep(10);
};

describe.skipIf(process.platform !== 'linux')('the time limit, measured', () => {
  for (const mode of ['silent', 'slow', 'deaf'] as const) {
    test(`a ${mode} peer is gone within 2 s of a 400 ms limit, the channel still open`, async () => {
      const r = await rig({ connectionMs: 400 }, async () => new Uint8Array(16 * 1024 * 1024).fill(97));
      const started = performance.now();
      dockerWith(r, mode);
      await eventually(() => r.refused.length > 0, 8000);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(r.refused).toEqual(['timeout']);
      expect(existsSync(r.channel.path)).toBe(true);
    });
  }

  test('eight silent peers are all timed out within 3 s of a 400 ms limit', async () => {
    const r = await rig({ connectionMs: 400 });
    const started = performance.now();
    dockerWith(r, 'silent', 8);
    await eventually(() => r.calls.some(call => call.reason === 'timeout' && call.count === 8), 8000);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  test('a fact read that never settles is ended within 2 s of a 400 ms limit', async () => {
    let docker = -1;
    const hung: ProcessFactsReader = {
      read: async (pid, depth) => {
        const found = await facts.read(pid, depth);
        if (found !== undefined && found.parent === docker) return await new Promise<never>(() => undefined);
        return found;
      },
    };
    const r = await rig({ reader: hung, connectionMs: 400 });
    const started = performance.now();
    docker = dockerWith(r, 'send').docker;
    await eventually(() => r.refused.length > 0, 8000);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('a slow sender and an answer that never settles are each gone within 8 s of a 400 ms limit', async () => {
    const slow = await rig({ connectionMs: 400 });
    const slowStart = performance.now();
    dockerWith(slow, 'slow');
    await eventually(() => slow.refused.length > 0, 12_000);
    expect(performance.now() - slowStart).toBeLessThan(8000);

    const waiting = await rig({ connectionMs: 400 }, () => new Promise<never>(() => undefined));
    const waitingStart = performance.now();
    dockerWith(waiting, 'send');
    await eventually(() => waiting.refused.length > 0, 12_000);
    expect(performance.now() - waitingStart).toBeLessThan(8000);
  });

  test('close() ends every open connection within 5 s', async () => {
    const r = await rig({ connectionMs: 120_000 });
    dockerWith(r, 'silent', 10);
    await eventually(() => r.refused.includes('busy'), 8000);
    const closing = performance.now();
    await r.channel.close();
    expect(performance.now() - closing).toBeLessThan(5000);
  });

  test('a wrong peer is closed within 2 s, before it has sent a thing', async () => {
    const r = await rig();
    const idle = Bun.spawn(['/bin/sh', '-c', 'sleep 30'], { stdout: 'ignore', stderr: 'ignore' });
    r.channel.parent({ pid: idle.pid });
    const socket = await Bun.connect({ unix: r.channel.path, socket: { data() {}, error() {}, close() {} } });
    const started = performance.now();
    await eventually(() => r.refused.length > 0, 8000);
    socket.end();
    idle.kill();
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('the clock-tick wait does not wait out a clock set back a minute: the seal refuses within 2 s', async () => {
    const r = await rig({ sealed: false, now: () => Date.now() - 60_000 });
    const started = performance.now();
    await expect(
      r.channel.seal({
        directories: ['bin', 'docker-config'],
        helper: `bin/${NAME}`,
        files: [{ rel: 'docker-config/config.json', bytes: new TextEncoder().encode(CONFIG) }],
        unsealed: ['home'],
      }),
    ).rejects.toThrow(/clock/u);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
