import { afterEach, describe, it } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { CodexAppServerLink, type CodexLinkLogEntry } from '../../daemon/adapters/app-server-link.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { FakeAppServer } from '../support/fake-app-server.ts';
import { realClock, realSpawn } from '../support/ports.ts';

/**
 * The link on a REAL child process and a REAL pipe, with the real clock and the real random source: the one test where
 * stdout arrives in whatever pieces the operating system chooses and `stop` really signals a process.
 */

/**
 * The stand-in for `codex app-server proxy --sock <path>`: a raw byte pipe between its stdio and a unix socket (what the
 * real one is, measured on 0.174.0). `--sock <path>` is the end of its arguments.
 */
const BRIDGE = `
import { connect } from 'node:net';
import { writeSync } from 'node:fs';
writeSync(2, 'WARNING: SYNTHETIC_PROXY_WARNING\\n');
const burst = Buffer.alloc(1024 * 1024, 'w');
for (let offset = 0; offset < burst.length;) offset += writeSync(2, burst.subarray(offset));
const socket = connect(process.argv.at(-1));
process.stdin.on('data', chunk => socket.write(chunk));
socket.on('data', chunk => process.stdout.write(chunk));
socket.on('close', () => process.exit(0));
socket.on('error', () => process.exit(1));
process.on('SIGTERM', () => process.exit(143));
`;

const THREAD = '01a28372-b5d6-70a2-9f4e-ba55f52e0ea0';
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('the app-server link on a real proxy child', () => {
  it.skipIf(process.platform !== 'linux')(
    'should release retired stderr readers across reconnects when descendants keep the real pipe open',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'fyl-retired-'));
      const pids = join(dir, 'holders');
      const holder = join(dir, 'holder.ts');
      writeFileSync(holder, 'setInterval(() => {}, 1000);');
      const bridge = join(dir, 'bridge.ts');
      writeFileSync(
        bridge,
        `import { appendFileSync } from 'node:fs';
const holder = Bun.spawn([process.execPath, ${JSON.stringify(holder)}], { stdin: 'ignore', stdout: 'ignore', stderr: 'inherit' });
appendFileSync(${JSON.stringify(pids)}, holder.pid + '\\n');
process.exit(0);
`,
      );
      const wrapper = join(dir, 'codex');
      writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${bridge}' "$@"\n`, { mode: 0o755 });
      const spawned = realSpawn();
      const link = new CodexAppServerLink({
        spawn: spawned.port,
        clock: realClock(),
        binary: wrapper,
        socketPath: join(dir, 'unused.sock'),
        threadId: THREAD,
        clientName: 'ferretry',
        clientVersion: '5.0.0',
        backoff: { baseMs: 10, capMs: 10 },
      });
      cleanups.push(async () => {
        await link.stop();
        const holders = existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : [];
        for (const pid of holders) {
          if (!existsSync(`/proc/${pid}/cwd`)) continue;
          should(readlinkSync(`/proc/${pid}/cwd`)).equal(process.cwd());
          process.kill(pid, 'SIGTERM');
        }
        rmSync(dir, { recursive: true, force: true });
      });
      const until = async (condition: () => boolean): Promise<void> => {
        for (let i = 0; i < 2000 && !condition(); i += 1) await new Promise(resolve => setTimeout(resolve, 5));
        should(condition()).equal(true);
      };
      link.start();
      await until(() => existsSync(pids) && readFileSync(pids, 'utf8').trim().split('\n').length >= 3);
      await link.stop();
      await Promise.all(spawned.children.map(child => child.exited));
      // The holders are still alive: an EOF from their stderr cannot be what releases these readers.
      await until(() => spawned.children.every(child => !(child.stderr as ReadableStream<Uint8Array>).locked));
      should(readFileSync(pids, 'utf8').trim().split('\n').length).be.aboveOrEqual(3);
    },
  );

  it('should drain warnings and a large stderr burst before handshake, then stream and stop only the proxy', async () => {
    // Arrange
    const dir = mkdtempSync(join(tmpdir(), 'fyl-real-'));
    const server = await FakeAppServer.start(join(dir, 'app.sock'));
    server.addThread(THREAD);
    const bridge = join(dir, 'bridge.ts');
    writeFileSync(bridge, BRIDGE);
    const wrapper = join(dir, 'codex');
    writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${bridge}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    const spawned = realSpawn();
    const log: CodexLinkLogEntry[] = [];
    const link = new CodexAppServerLink({
      spawn: spawned.port,
      clock: realClock(),
      binary: wrapper,
      socketPath: server.path,
      threadId: THREAD,
      clientName: 'ferretry',
      clientVersion: '5.0.0',
      log: entry => log.push(entry),
    });
    cleanups.push(async () => {
      await link.stop();
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    });
    const seen: CodexEvent[] = [];
    const events = link.events();
    void (async () => {
      for await (const event of events) seen.push(event);
    })();
    const until = async (condition: () => boolean): Promise<void> => {
      for (let i = 0; i < 2000 && !condition(); i += 1) await new Promise(resolve => setTimeout(resolve, 5));
      should(condition()).equal(true);
    };

    // Act
    link.start();
    await until(() => link.state === 'ready');
    should(spawned.children).have.length(1);
    const pieces = Array.from({ length: 600 }, (_, i) => `word${i} `);
    server.streamReply(THREAD, pieces);
    await until(() => seen.some(event => event.type === 'turn-completed'));
    await link.stop();

    // Assert
    should(seen.filter(event => event.type === 'agent-delta')).have.length(600);
    should(JSON.stringify(log)).not.containEql('SYNTHETIC_PROXY_WARNING');
    const child = spawned.children[0];
    await child?.exited;
    should(child?.signalCode ?? child?.exitCode).not.equal(undefined);
    await until(() => server.clients === 0);
    // The server was never touched: a second link joins it at once.
    const again = new CodexAppServerLink({
      spawn: spawned.port,
      clock: realClock(),
      binary: wrapper,
      socketPath: server.path,
      threadId: THREAD,
      clientName: 'ferretry',
      clientVersion: '5.0.0',
    });
    cleanups.push(() => again.stop());
    again.start();
    await until(() => again.state === 'ready');
  });
});
