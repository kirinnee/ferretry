import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GeneratedHosted } from '../../../host/generated-registry.ts';
import { nodeFiles, realTailsLinkPorts, runRealTailsLink } from '../../../host/link/adapters/tails-link-real.ts';

const REGISTRY: GeneratedHosted = { hostedPrograms: [], tailHalves: [] };
let folder = '';
let saved: string | undefined;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'tails-link-real-'));
  saved = process.env.FY_HOME;
  process.env.FY_HOME = folder;
});

afterEach(async () => {
  if (saved === undefined) delete process.env.FY_HOME;
  else process.env.FY_HOME = saved;
  await rm(folder, { recursive: true, force: true });
});

describe('the files `fyd tails link` keeps on a host machine', () => {
  test('writes a file 0600 through a temporary name, reads it back, and says nothing of a file that is not there', async () => {
    // Arrange
    const path = join(folder, 'link.json');

    // Act
    const before = await nodeFiles.read(path);
    await nodeFiles.write(path, '{"a":1}');
    await nodeFiles.write(path, '{"a":2}');

    // Assert
    expect(before).toBeUndefined();
    expect(await nodeFiles.read(path)).toBe('{"a":2}');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, 'utf8')).toBe('{"a":2}');
  });

  test('a read that fails for any reason but a missing file fails', async () => {
    await mkdir(join(folder, 'a-folder'));
    await expect(nodeFiles.read(join(folder, 'a-folder'))).rejects.toThrow();
  });

  test('makes the Tail host state folder 0700, parents included, and the key in a 0700 folder', async () => {
    // Arrange
    const state = join(folder, 'state', 'tails');
    const keys = join(folder, 'state', 'tails-link');

    // Act
    await nodeFiles.makeStateFolder(state);
    const key = await nodeFiles.key(keys);

    // Assert
    expect((await stat(state)).mode & 0o777).toBe(0o700);
    expect((await stat(keys)).mode & 0o777).toBe(0o700);
    expect((await stat(join(keys, 'host-key.json'))).mode & 0o777).toBe(0o600);
    expect(key.hostId).toBeUndefined();
  });

  test('refuses a state folder under a parent others can read', async () => {
    const parent = join(folder, 'open');
    await mkdir(parent, { mode: 0o755 });
    await chmod(parent, 0o755);
    await expect(nodeFiles.makeStateFolder(join(parent, 'tails'))).rejects.toThrow('not a private folder');
  });
});

describe('the real ports of `fyd tails link`', () => {
  test("keep the host under FY_HOME, name the machine, and carry this release's build", () => {
    // Act
    const ports = realTailsLinkPorts(['CODE'], REGISTRY);

    // Assert
    expect(ports.home).toBe(folder);
    expect(ports.machineName.length).toBeGreaterThan(0);
    expect(ports.args).toEqual(['CODE']);
    expect(ports.transcriptRoots).toContain(join(folder, 'fleet', 'homes'));
    expect(ports.programs).toBe(REGISTRY.hostedPrograms);
    expect(ports.halves).toBe(REGISTRY.tailHalves);
    expect(ports.build).toMatch(/^[0-9a-f]{64}$/u);
  });

  test('dial reaches a daemon that answers and says nothing when none does; say writes to stderr; a signal stops the host', async () => {
    // Arrange
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request, bound) => (bound.upgrade(request) ? undefined : new Response('no', { status: 400 })),
      websocket: { message: () => {}, open: socket => socket.close(1011, 'not a daemon') },
    });
    const ports = realTailsLinkPorts([], REGISTRY);
    const write = spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
    const before = { int: process.listeners('SIGINT'), term: process.listeners('SIGTERM') };
    try {
      // Act
      const dialed = await ports.dial(`http://127.0.0.1:${server.port}`, 'daemon');
      const unreachable = await ports.dial('http://127.0.0.1:1', 'daemon');
      ports.say('hello');
      const stopped = ports.stopped();
      process.emit('SIGTERM');
      await stopped;

      // Assert
      expect(dialed).toBeUndefined();
      expect(unreachable).toBeUndefined();
      expect(write).toHaveBeenCalledWith('fyd tails: hello\n');
    } finally {
      write.mockRestore();
      for (const [name, kept] of [
        ['SIGINT', before.int],
        ['SIGTERM', before.term],
      ] as const)
        for (const listener of process.listeners(name)) if (!kept.includes(listener)) process.off(name, listener);
      server.stop(true);
    }
  });

  test('a command with a bad word ends as not started before it opens a key', async () => {
    const write = spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
    try {
      expect(await runRealTailsLink(['--bogus'], REGISTRY)).toBe(64);
      expect(write.mock.calls.join('')).toContain('is not an option');
    } finally {
      write.mockRestore();
    }
  });
});
