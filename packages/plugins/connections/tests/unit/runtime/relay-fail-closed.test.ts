/**
 * A connections.yaml THAT IS PRESENT BUT INVALID NEVER FALLS BACK TO THE HOSTED RELAY (owner ruling 2026-11-29).
 *
 * The bug: `relay: [{kind: relay, source: discovery, enabled: false}]` breaks the file's strict schema (no `kind` in the
 * file form), the kernel answers "no value", "no relay block" means discovery, and an owner who turned the relay OFF
 * with one typo came up on the hosted relay. Three things are pinned, with the REAL config service over a memory
 * filesystem and a counting directory:
 *
 * - invalid at boot (the whole file, or just the relay block): the directory is never read, no socket opens, the boot says
 *   so once at error level naming the file and the problem's path, and the doctor row fails with the remedy;
 * - invalid while running: the running relay socket and directory read stop at once; an accepted repair applies live;
 * - the unchanged cases: a MISSING file still asks the directory (discovery), and a valid explicit list is untouched;
 * - `fy config check` (the config service's status) lists the invalid file with its line.
 */
import { describe, expect, spyOn, test } from 'bun:test';
import type { Clock, ConfigFileDef, ConfigPort, Log } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { createConfigFiles } from '../../../../../core/kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../../../core/kernel/host/state/memory-fs.ts';
import { testHost } from '../../../../../core/kernel/testing/host.ts';
import { buildConnections } from '../../../daemon/index.ts';
import * as composition from '../../../daemon/compose-b.ts';
import type { RelayAdvertisement } from '../../../daemon/lib/relay/discovery.ts';
import manifest from '../../../manifest.ts';
import { FakeSessions } from '../../support/sessions.ts';

const identity = {
  daemonId: `fy_daemon_${'a'.repeat(43)}`,
  sign: async () => ({ daemonId: `fy_daemon_${'a'.repeat(43)}`, publicKey: 'A'.repeat(59), signature: 'A'.repeat(86) }),
};
const available: RelayAdvertisement = { kind: 'available', relayUrl: 'https://hosted.example' };
const home = '/home/fy-relay-fail-closed';
const file = `${home}/config/connections.yaml`;
const idleClock: Pick<Clock, 'nowMs' | 'after' | 'every'> = {
  nowMs: () => 1_000_000,
  after: () => () => undefined,
  every: () => () => undefined,
};
const quietLog: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quietLog,
};
/** The typo from the field: a `kind` key the file form does not have. */
const kindTypo = 'relay:\n  - kind: relay\n    source: discovery\n    enabled: false\n';
const explicitOff = 'relay:\n  - source: discovery\n    enabled: false\n';
const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
};

async function setup(
  initial?: string,
  wrap: (port: ConfigPort) => ConfigPort = port => port,
  options: { confirm?: boolean; read?: (signal?: AbortSignal) => Promise<RelayAdvertisement> } = {},
) {
  const fs = createMemoryHostFs();
  const def = manifest.data.config[0] as ConfigFileDef<unknown>;
  const files = createConfigFiles({
    home,
    fs,
    clock: idleClock,
    log: quietLog,
    binary: 'fy',
    defs: [{ plugin: 'connections', def }],
  });
  if (initial !== undefined) fs.seed(file, initial);
  await files.reload();
  // A relay address the operator adds is a loosening, held until the owner confirms it: the owner has.
  if (options.confirm !== false) for (const held of files.held()) await files.confirm(held.id);
  const port = wrap(files.port('connections'));
  const reads: string[] = [];
  const sockets: { readonly url: string; closed: boolean }[] = [];
  const errors: string[] = [];
  const log: Log = { ...quietLog, error: line => void errors.push(line), child: () => log };
  let built: ReturnType<typeof buildConnections> | undefined;
  const plugin = implementDaemon(manifest, {
    build: ctx =>
      (built = buildConnections({ ...ctx, kernel: { ...ctx.kernel, log, config: port } } as never, {
        identity,
        openSession: (layer, key, peer) => layer.open(key, peer),
        directUrl: 'https://box.example',
        host: '127.0.0.1',
        port: 7492,
        directory: {
          read: async signal => {
            reads.push('directory');
            return options.read === undefined ? available : await options.read(signal);
          },
        },
        socketFactory: url => {
          const socket = { url, closed: false };
          sockets.push(socket);
          return {
            binaryType: '',
            onopen: null,
            onmessage: null,
            onclose: null,
            onerror: null,
            send: () => {},
            close: () => {
              socket.closed = true;
            },
          };
        },
      })),
  });
  const host = await testHost({ plugins: [plugin] });
  const half = () => built!;
  const start = async (): Promise<void> => {
    await host.runJob('relay-discovery');
    await half().hooks['carriers:relay'].start(new FakeSessions(), new AbortController().signal);
  };
  const doctor = async () =>
    (await half().hooks['doctor.checks']()[0]!.item.run()) as { state: string; detail: string; fix?: string };
  const kinds = () =>
    half()
      .provides.connections.carriers()
      .map(c => c.kind);
  return { fs, files, def, port, reads, sockets, errors, host, half, start, doctor, kinds };
}

describe('a present but invalid connections.yaml is direct-only, loudly, and never asks the hosted directory', () => {
  const cases: readonly [string, string][] = [
    ['the field typo (a `kind` key the file form does not have)', kindTypo],
    ['broken YAML', 'relay: [\n'],
    ['a bad value in the relay block only', 'relay:\n  - source: discovery\n    reconnectSeconds: -1\n'],
    ['an unknown top-level key beside a valid relay block', `${explicitOff}colour: red\n`],
  ];
  for (const [name, text] of cases) {
    test(`should read no directory, open no socket and say why when the file is ${name}`, async () => {
      const rig = await setup(text);
      try {
        expect(rig.port.fileState(rig.def).state).toBe('invalid');
        await rig.start();
        await flush();
        expect(rig.reads).toEqual([]);
        expect(rig.sockets).toEqual([]);
        expect(rig.half().resolvers.relay()).toEqual([]);
        expect(rig.kinds()).toEqual(['direct', 'relay-off']);
        expect(rig.half().hooks['carriers:relay'].status().state).toBe('off');
        expect(rig.errors).toHaveLength(1);
        expect(rig.errors[0]).toContain('config/connections.yaml is present but invalid');
        expect(rig.errors[0]).toContain('direct-only');
        expect(rig.errors[0]).toContain('fy config check');
        const finding = await rig.doctor();
        expect(finding.state).toBe('fail');
        expect(finding.detail).toContain('config/connections.yaml is present but invalid');
        expect(finding.fix).toContain('correct config/connections.yaml');
      } finally {
        await rig.host.stop();
      }
    });
  }

  test('should name the problem’s path in the file when the relay entry is the typo', async () => {
    const rig = await setup(kindTypo);
    try {
      await rig.start();
      expect(rig.errors[0]).toMatch(/relay\[0\]/u);
    } finally {
      await rig.host.stop();
    }
  });

  test('should never ask the directory on a later doctor run either', async () => {
    const rig = await setup(kindTypo);
    try {
      await rig.doctor();
      await rig.doctor();
      expect(rig.reads).toEqual([]);
      expect(rig.errors).toHaveLength(1);
    } finally {
      await rig.host.stop();
    }
  });

  test('should reopen after a confirmed repair, then honour an explicit disable without restarting', async () => {
    const rig = await setup(kindTypo);
    try {
      await rig.start();
      rig.fs.seed(file, 'relay:\n  - source: discovery\n');
      await rig.files.reload();
      for (const held of rig.files.held()) await rig.files.confirm(held.id);
      await flush();
      expect(rig.port.fileState(rig.def).state).toBe('valid');
      expect(rig.reads).toEqual(['directory']);
      expect(rig.sockets).toHaveLength(1);
      expect(rig.kinds()).toEqual(['direct', 'relay']);
      rig.fs.seed(file, explicitOff);
      await rig.files.reload();
      await flush();
      expect(rig.sockets[0]!.closed).toBe(true);
      expect(rig.kinds()).toEqual(['direct', 'relay-off']);
      expect(rig.half().resolvers.relay()).toEqual([]);
    } finally {
      await rig.host.stop();
    }
  });
});

test('the first read checks current invalid state before watchState listeners have run', async () => {
  const rig = await setup();
  const listed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const list = rig.fs.list.bind(rig.fs);
  rig.fs.list = async path => {
    if (rig.port.fileState(rig.def).state === 'invalid') {
      listed.resolve();
      await release.promise;
    }
    return await list(path);
  };
  rig.fs.seed(file, kindTypo);
  const loading = rig.files.reload();
  try {
    await listed.promise;
    expect(rig.port.fileState(rig.def).state).toBe('invalid');
    await rig.start();
    expect(rig.reads).toEqual([]);
    expect(rig.kinds()).toEqual(['direct', 'relay-off']);
  } finally {
    release.resolve();
    await loading;
    await rig.host.stop();
  }
});

test('invalidating the first read aborts it and its late answer cannot republish a configured sibling or host grant', async () => {
  const pending = Promise.withResolvers<RelayAdvertisement>();
  let signal: AbortSignal | undefined;
  const rig = await setup('relay:\n  - url: https://configured.example\n  - source: discovery\n', port => port, {
    read: async readSignal => {
      signal = readSignal;
      return await pending.promise;
    },
  });
  const starting = rig.start();
  try {
    await flush();
    expect(signal?.aborted).toBe(false);
    rig.fs.seed(file, kindTypo);
    await rig.files.reload();
    expect(signal?.aborted).toBe(true);
    pending.resolve(available);
    await starting;
    expect(rig.kinds()).toEqual(['direct', 'relay-off']);
    expect(rig.half().resolvers.relay()).toEqual([]);
    expect(rig.sockets).toEqual([]);
  } finally {
    pending.resolve(available);
    await starting;
    await rig.host.stop();
  }
});

test('a held initial edit with nothing accepted stays direct-only until confirmation', async () => {
  const rig = await setup(`${explicitOff}direct:\n  host: 127.0.0.1\n  port: 7492\n`, port => port, { confirm: false });
  try {
    expect(rig.port.fileState(rig.def)).toMatchObject({ state: 'held', inEffect: false });
    await rig.start();
    expect(rig.reads).toEqual([]);
    expect(rig.sockets).toEqual([]);
    expect(rig.kinds()).toEqual(['direct', 'relay-off']);
    for (const held of rig.files.held()) await rig.files.confirm(held.id);
    await flush();
    expect(rig.port.fileState(rig.def).state).toBe('valid');
    expect(rig.reads).toEqual([]);
    expect(rig.sockets).toEqual([]);
    expect(rig.kinds()).toEqual(['direct', 'relay-off']);
  } finally {
    await rig.host.stop();
  }
});

test('disabled -> invalid -> enabled rebuilds relay state and a later disable closes the repaired socket', async () => {
  const rig = await setup(explicitOff);
  try {
    await rig.start();
    rig.fs.seed(file, kindTypo);
    await rig.files.reload();
    rig.fs.seed(file, 'relay:\n  - source: discovery\n');
    await rig.files.reload();
    expect(rig.port.fileState(rig.def)).toMatchObject({ state: 'held', inEffect: true });
    await flush();
    expect(rig.reads).toEqual([]);
    for (const held of rig.files.held()) await rig.files.confirm(held.id);
    await flush();
    expect(rig.reads).toEqual(['directory']);
    expect(rig.sockets).toHaveLength(1);
    expect(rig.kinds()).toEqual(['direct', 'relay']);
    rig.fs.seed(file, explicitOff);
    await rig.files.reload();
    await flush();
    expect(rig.sockets[0]!.closed).toBe(true);
    expect(rig.kinds()).toEqual(['direct', 'relay-off']);
    expect(rig.half().resolvers.relay()).toEqual([]);
  } finally {
    await rig.host.stop();
  }
});

test('a first read retired by invalidation cannot overwrite a confirmed repair when it eventually answers', async () => {
  const pending = Promise.withResolvers<RelayAdvertisement>();
  let reads = 0;
  const rig = await setup('relay:\n  - url: https://old.example\n  - source: discovery\n', port => port, {
    read: async () => (++reads === 1 ? await pending.promise : available),
  });
  const starting = rig.start();
  try {
    await flush();
    rig.fs.seed(file, kindTypo);
    await rig.files.reload();
    rig.fs.seed(file, 'relay:\n  - source: discovery\n');
    await rig.files.reload();
    for (const held of rig.files.held()) await rig.files.confirm(held.id);
    await flush();
    expect(rig.reads).toHaveLength(2);
    expect(rig.half().resolvers.relay()).toEqual(['hosted.example']);
    pending.resolve({ kind: 'available', relayUrl: 'https://stale.example' });
    await starting;
    expect(rig.half().resolvers.relay()).toEqual(['hosted.example']);
    expect(rig.sockets).toHaveLength(1);
    expect(rig.sockets[0]!.url).toContain('hosted.example');
  } finally {
    pending.resolve(available);
    await starting;
    await rig.host.stop();
  }
});

test('a repair starts a fresh retry lifetime and keeps the live tunnel published', async () => {
  let publish!: composition.ComposeInput['publishTunnel'];
  const compose = composition.composeOtherConnections;
  const observed = spyOn(composition, 'composeOtherConnections').mockImplementation(input => {
    publish = input.publishTunnel;
    return compose(input);
  });
  let reads = 0;
  const rig = await setup(kindTypo, port => port, {
    read: async () => (++reads === 1 ? { kind: 'undetermined', reason: 'network down', retry: {} } : available),
  });
  try {
    await rig.start();
    publish('https://tunnel.example');
    rig.fs.seed(file, 'relay:\n  - source: discovery\n');
    await rig.files.reload();
    for (const held of rig.files.held()) await rig.files.confirm(held.id);
    await flush();
    expect(rig.kinds()).toEqual(['direct', 'tunnel']);
    await rig.host.clock.advance(2000);
    await flush();
    expect(rig.reads).toHaveLength(2);
    expect(rig.kinds()).toEqual(['direct', 'tunnel', 'relay']);
    expect(rig.sockets).toHaveLength(1);
    expect((await rig.half().provides.connections.tunnel()).state).toBe('off');
    publish(undefined);
    expect(rig.kinds()).toEqual(['direct', 'relay']);
  } finally {
    await rig.host.stop();
    observed.mockRestore();
  }
});

test('unbound carriers report their unavailability and the tunnel port refuses use', async () => {
  let half!: ReturnType<typeof buildConnections>;
  const plugin = implementDaemon(manifest, { build: ctx => (half = buildConnections(ctx)) });
  const host = await testHost({ plugins: [plugin] });
  try {
    for (const name of ['carriers:direct', 'carriers:tunnel', 'carriers:webrtc'] as const) {
      await half.hooks[name].start(new FakeSessions(), new AbortController().signal);
      expect(half.hooks[name].status().state).toBe('failed');
    }
    expect(half.hooks['carriers:relay'].status().state).toBe('failed');
    await expect(half.provides.connections.tunnel()).rejects.toThrow('unavailable');
  } finally {
    await host.stop();
  }
});

test('relay status explains an inactive set before and after start', async () => {
  const rig = await setup('relay:\n  - url: https://mine.example\n    enabled: false\n');
  try {
    expect(rig.half().hooks['carriers:relay'].status()).toMatchObject({
      state: 'off',
      sentence: 'no relay is configured',
    });
    await rig.start();
    expect(rig.half().hooks['carriers:relay'].status().state).toBe('off');
  } finally {
    await rig.host.stop();
  }
});

describe('a connections.yaml that breaks while the daemon runs stops the relay at once', () => {
  test('should close the running hosted relay socket and publish direct-only when the file turns invalid', async () => {
    const rig = await setup('relay:\n  - source: discovery\n');
    try {
      await rig.start();
      expect(rig.sockets).toHaveLength(1);
      expect(rig.sockets[0]!.closed).toBe(false);
      expect(rig.kinds()).toContain('relay');
      rig.fs.seed(file, kindTypo);
      await rig.files.reload();
      await flush();
      expect(rig.sockets[0]!.closed).toBe(true);
      expect(rig.kinds()).toEqual(['direct', 'relay-off']);
      expect(rig.half().resolvers.relay()).toEqual([]);
      expect(rig.errors).toHaveLength(1);
      expect(rig.errors[0]).toContain('config/connections.yaml is present but invalid');
      expect((await rig.doctor()).state).toBe('fail');
    } finally {
      await rig.host.stop();
    }
  });

  test('should close a relay the operator wrote too, since an invalid file means direct-only', async () => {
    const rig = await setup('relay:\n  - url: https://mine.example\n');
    try {
      await rig.start();
      expect(rig.sockets).toHaveLength(1);
      rig.fs.seed(file, kindTypo);
      await rig.files.reload();
      await flush();
      expect(rig.sockets[0]!.closed).toBe(true);
      expect(rig.kinds()).toEqual(['direct', 'relay-off']);
    } finally {
      await rig.host.stop();
    }
  });

  test('should close the relay when only the doctor notices the file broke', async () => {
    const rig = await setup('relay:\n  - source: discovery\n');
    try {
      await rig.start();
      rig.fs.seed(file, kindTypo);
      await rig.files.reload();
      expect((await rig.doctor()).state).toBe('fail');
      await flush();
      expect(rig.sockets[0]!.closed).toBe(true);
    } finally {
      await rig.host.stop();
    }
  });
});

describe('a configuration whose state cannot be read at all', () => {
  test('should be direct-only, and say it could not be read, when the kernel cannot answer the file’s state', async () => {
    const rig = await setup('relay:\n  - source: discovery\n', port => ({
      ...port,
      fileState: () => {
        throw new Error('state store unavailable');
      },
    }));
    try {
      await rig.start();
      expect(rig.reads).toEqual([]);
      expect(rig.sockets).toEqual([]);
      expect(rig.errors[0]).toContain('it could not be read');
    } finally {
      await rig.host.stop();
    }
  });

  test('should dial nothing when the value cannot be read after the boot answered', async () => {
    let failing = false;
    const rig = await setup('relay:\n  - source: discovery\n', port => ({
      ...port,
      file: def => {
        if (failing) throw new Error('read failed');
        return port.file(def);
      },
    }));
    try {
      await rig.host.runJob('relay-discovery');
      failing = true;
      await rig.half().hooks['carriers:relay'].start(new FakeSessions(), new AbortController().signal);
      expect(rig.sockets).toEqual([]);
    } finally {
      await rig.host.stop();
    }
  });
});

describe('the cases that must not change', () => {
  test('should still ask the directory and dial the hosted relay when there is no file at all', async () => {
    const rig = await setup();
    try {
      expect(rig.port.fileState(rig.def).state).toBe('absent');
      await rig.start();
      expect(rig.reads).toEqual(['directory']);
      expect(rig.sockets).toHaveLength(1);
      expect(rig.sockets[0]!.url).toContain('hosted.example');
      expect(rig.errors).toEqual([]);
      expect((await rig.doctor()).state).toBe('ok');
    } finally {
      await rig.host.stop();
    }
  });

  test('should stay off, with no directory read, for the valid explicit disable', async () => {
    const rig = await setup(explicitOff);
    try {
      await rig.start();
      expect(rig.reads).toEqual([]);
      expect(rig.sockets).toEqual([]);
      expect(rig.errors).toEqual([]);
    } finally {
      await rig.host.stop();
    }
  });

  test('should dial a valid explicit relay without asking the directory', async () => {
    const rig = await setup('relay:\n  - url: https://mine.example\n');
    try {
      await rig.start();
      expect(rig.reads).toEqual([]);
      expect(rig.sockets).toHaveLength(1);
      expect(rig.sockets[0]!.url).toContain('mine.example');
      expect(rig.errors).toEqual([]);
    } finally {
      await rig.host.stop();
    }
  });
});

describe('fy config check lists the invalid file', () => {
  test('should report connections.yaml as invalid with its line when the relay entry carries the typo', async () => {
    const rig = await setup(kindTypo);
    try {
      const status = rig.files.status();
      expect(status.files.find(f => f.path === 'connections.yaml')?.state).toBe('invalid');
      const issue = status.issues.find(i => i.path === 'connections.yaml');
      expect(issue?.severity).toBe('error');
      expect(issue?.line).toBe(2);
      expect(issue?.message).toContain('relay[0]');
    } finally {
      await rig.host.stop();
    }
  });
});
