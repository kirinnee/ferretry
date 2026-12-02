import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { afterEach, describe, expect, test } from 'bun:test';
import { type World, world } from '../support/world.ts';

/** What the runner must never do, proved against real children: serve, listen, or take a command that would make one. */
const worlds: World[] = [];
const open = async (): Promise<World> => {
  const made = await world();
  worlds.push(made);
  return made;
};
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});

const FORBIDDEN = [
  'web',
  'headless',
  'sdk',
  '--host',
  '--host=0.0.0.0',
  '--port',
  '--port=8080',
  '--public-url=https://x',
  '--trusted-host',
  '--tls-cert',
];

describe('the argv allowlist, through the runner', () => {
  test.each(FORBIDDEN)('a command carrying %s starts nothing', async token => {
    const w = await open();
    const spec = await w.spec();
    const refused = await w.runner.start({ ...spec, command: [...spec.command, token] });
    expect(refused).toEqual({ ok: false, error: 'failed' });
    expect(w.started()).toEqual([]);
    expect(w.logLines()).toContain('refused by the argv guard');
  });

  test('a resume is judged the same way', async () => {
    const w = await open();
    const spec = await w.spec();
    expect(await w.runner.resume({ ...spec, command: [...spec.command, 'web'] }, 'sess')).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(w.started()).toEqual([]);
  });
});

const bindInTestRange = () => {
  for (let port = 7480; port <= 7499; port += 1) {
    try {
      return Bun.listen({ hostname: '127.0.0.1', port, socket: { data() {} } });
    } catch {
      // taken: try the next
    }
  }
  throw new Error('no free port in 7480-7499');
};

/** The inodes of every TCP socket in LISTEN state on this host (`/proc/net/tcp` and `tcp6`, state `0A`). */
const listeningInodes = (): ReadonlySet<string> =>
  new Set(
    ['/proc/net/tcp', '/proc/net/tcp6'].flatMap(file =>
      readFileSync(file, 'utf8')
        .split('\n')
        .slice(1)
        .map(line => line.trim().split(/\s+/u))
        .filter(columns => columns[3] === '0A')
        .map(columns => columns[9] as string),
    ),
  );

/** The socket inodes a process holds open. */
const socketsOf = (pid: number): readonly string[] =>
  readdirSync(`/proc/${pid}/fd`).flatMap(fd => {
    try {
      return [/^socket:\[(\d+)\]$/u.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1]].filter(
        (inode): inode is string => inode !== undefined,
      );
    } catch {
      return [];
    }
  });

describe('no listening socket', () => {
  test.skipIf(process.platform !== 'linux')('the detector sees a listener when there is one (control)', () => {
    const before = new Set(socketsOf(process.pid).filter(inode => listeningInodes().has(inode)));
    // Only a port of the test range (7480-7499) is ever bound.
    const server = bindInTestRange();
    try {
      const listening = listeningInodes();
      expect(socketsOf(process.pid).filter(inode => listening.has(inode) && !before.has(inode)).length).toBe(1);
    } finally {
      server.stop(true);
    }
  });

  test.skipIf(process.platform !== 'linux')(
    'starting, running a turn and stopping an agent opens no LISTEN socket in the daemon or the child',
    async () => {
      const w = await open();
      const owned = () => {
        const listening = listeningInodes();
        return [process.pid, ...w.pids()].flatMap(pid => socketsOf(pid).filter(inode => listening.has(inode)));
      };
      const before = new Set(owned());
      const result = await w.runner.start(await w.spec({ prompts: [[{ end: 'end_turn' }]] }));
      if (!result.ok) throw new Error('start refused');
      await w.runner.deliver(result.value.handle, { text: 'go' });
      await new Promise(resolve => setTimeout(resolve, 200));
      expect(w.pids().length).toBe(1);
      expect(owned().filter(inode => !before.has(inode))).toEqual([]);
      await w.runner.stop(result.value.handle, 'now');
    },
  );
});

describe("the child's stderr", () => {
  test('is counted and never kept as text, in a log, a transcript or a look', async () => {
    const w = await open();
    const result = await w.runner.start(
      await w.spec({ stderr: 'TOKEN=stderr-canary-91ac', prompts: [[{ end: 'end_turn' }]] }),
    );
    if (!result.ok) throw new Error('start refused');
    await w.runner.deliver(result.value.handle, { text: 'go' });
    await new Promise(resolve => setTimeout(resolve, 200));
    await w.runner.stop(result.value.handle, 'now');
    await new Promise(resolve => setTimeout(resolve, 50));
    const everything = JSON.stringify([w.logLines(), await w.records(), await w.runner.look(result.value.handle)]);
    expect(everything).not.toContain('stderr-canary');
    expect(w.logLines()).toMatch(/"stderrBytes":\d+/u);
  });
});
