import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GeneratedHosted } from '../../../host/generated-registry.ts';
import { nodeFiles, realTailsLinkPorts, runRealTailsLink } from '../../../host/link/adapters/tails-link-real.ts';
import {
  encodeFrame,
  FRAME_KINDS,
  RELAY_PROTOCOL_ID,
  sessionIdFromBytes,
  utf8Bytes,
} from '../../../host/session/index.ts';

const REGISTRY: GeneratedHosted = { hostedPrograms: [], tailHalves: [], linkRelayDirectories: [] };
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

  test('read consent under FY_HOME at each call: nothing allowed yet is a refusal, and nothing to stop', async () => {
    const consent = realTailsLinkPorts([], REGISTRY).consent;
    expect(await consent?.folder('daemon-one', 'work')).toEqual({ refused: expect.any(String) });
    expect(await consent?.stops('daemon-one')).toEqual([]);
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

  test("hand the build's relay directory the kernel's fetch, and have none when no package brought one", async () => {
    // Arrange
    const asked: string[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('here') });
    try {
      const ports = realTailsLinkPorts([], {
        ...REGISTRY,
        linkRelayDirectories: [
          fetcher => async () => {
            asked.push(await (await fetcher(`http://127.0.0.1:${server.port}/`)).text());
            return { kind: 'none', sentence: 'none here' };
          },
        ],
      });

      // Act
      const read = await ports.relayDirectory?.();

      // Assert
      expect(read).toEqual({ kind: 'none', sentence: 'none here' });
      expect(asked).toEqual(['here']);
      expect(realTailsLinkPorts([], REGISTRY).relayDirectory).toBeUndefined();
    } finally {
      server.stop(true);
    }
  });

  test('can run ferrets when a package brought a tmux half, on its own state folder, clock and error output', async () => {
    // Arrange: a half that uses what it is handed, and reports nothing of a ferret running.
    const used: unknown[] = [];
    const registry: GeneratedHosted = {
      ...REGISTRY,
      linkedPanes: [
        ports => ({
          start: async () => ({}),
          stop: async () => true,
          alive: async () => {
            await ports.sleep(1);
            used.push(ports.socketPath, typeof ports.now());
            return false;
          },
        }),
      ],
    };
    const said: string[] = [];
    const errors = spyOn(process.stderr, 'write').mockImplementation(line => {
      said.push(String(line));
      return true;
    });
    try {
      // Act: a name no folder can have makes the clearing fail, which is said.
      const ferrets = realTailsLinkPorts([], registry).ferrets?.({
        stateFolder: folder,
        folder: async () => ({ refused: 'no' }),
      });
      if (ferrets === undefined || 'refused' in ferrets) throw new Error('no ferrets');
      await ferrets.alive('..');

      // Assert
      expect(used).toEqual([`${folder}/t.sock`, 'number']);
      expect(said).toEqual(['fyd tails: the home of ferret .. could not be cleared\n']);
      expect(realTailsLinkPorts([], REGISTRY).ferrets).toBeUndefined();
    } finally {
      errors.mockRestore();
    }
  });

  test('dials a rendezvous kept alive, and reports why one refused', async () => {
    // Arrange: a server that is not a rendezvous closes at once.
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request, bound) => (bound.upgrade(request) ? undefined : new Response('no', { status: 400 })),
      websocket: { message: () => {}, open: socket => socket.close(4404, 'no daemon holds this rendezvous') },
    });
    const ends: number[] = [];
    try {
      // Act
      const dialed = await realTailsLinkPorts([], REGISTRY).dialRelay(
        `http://127.0.0.1:${server.port}`,
        'daemon',
        undefined,
        end => ends.push(end.code),
      );

      // Assert
      expect(dialed).toBeUndefined();
      expect(ends).toEqual([4404]);
    } finally {
      server.stop(true);
    }
  });

  test('holds a relayed link the rendezvous accepts, until this side closes it', async () => {
    // Arrange: a loopback stand-in that says the one frame a rendezvous says first.
    const sessionId = sessionIdFromBytes(new Uint8Array(16).fill(1));
    if (sessionId === null) throw new Error('invalid test session');
    const payload = utf8Bytes(JSON.stringify({ t: 'ready', protocol: RELAY_PROTOCOL_ID, limits: {} }));
    const ready = encodeFrame({ kind: FRAME_KINDS.control, sessionId, sequence: 0, payload });
    const closed = Promise.withResolvers<number>();
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request, bound) => (bound.upgrade(request) ? undefined : new Response('no', { status: 400 })),
      websocket: {
        message: () => {},
        open: socket => void socket.send(ready),
        close: (_socket, code) => closed.resolve(code),
      },
    });
    try {
      // Act
      const carrier = await realTailsLinkPorts([], REGISTRY).dialRelay(
        `http://127.0.0.1:${server.port}`,
        'daemon',
        undefined,
        () => {},
      );
      carrier?.close(1000, 'done');

      // Assert: an open carrier started its keepalive, and closing it ends the socket.
      expect(carrier).toBeDefined();
      expect(await closed.promise).toBe(1000);
    } finally {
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
