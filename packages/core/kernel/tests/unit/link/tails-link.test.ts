import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { BUS_CLOSE_SENTENCES, HELLO_REFUSALS } from '../../../contract/bus/index.ts';
import type { BuildHash, BusPayload, HostedProgram, HostedProgramFactory } from '../../../contract/bus/index.ts';
import type { Redaction } from '../../../contract/bound.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { ModeRedeemed, SessionMode } from '../../../contract/session.ts';
import { HostedRegistry } from '../../../host/hosted/lib/registry.ts';
import { createHostLinks, linkedKind } from '../../../host/link/lib/link-bus.ts';
import {
  readLinkArguments,
  runTailsLink,
  savedDaemon,
  tailsLinkFolder,
  tailsStateFolder,
  type TailsLinkFiles,
  type TailsLinkKey,
  type TailsLinkPorts,
} from '../../../host/link/lib/tails-link.ts';
import { toBase64Url } from '../../../host/session/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { relayCrypto } from '../host-session/identities.ts';
import { type LinkRig, makeLinkRig, until } from './rig.ts';

const OWNER = 'ferrets' as PluginId;
const BUILD = 'c'.repeat(64) as BuildHash;
const HOME = '/home/box/.ferretry';
const URL = 'http://daemon.test:7457';

/** The host machine's disk: a map, with the folder the key lives in remembered. */
function disk() {
  const files = new Map<string, string>();
  const made: string[] = [];
  let key: TailsLinkKey | undefined;
  const state = {
    keyError: undefined as Error | undefined,
    readError: false,
    folderError: false,
    paired: undefined as string | undefined,
  };
  const fake = async (): Promise<TailsLinkKey> => {
    const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify',
    ])) as unknown as CryptoKeyPair;
    const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
    const make = (hostId: string | undefined): TailsLinkKey => ({
      spki,
      hostId,
      sign: async message =>
        new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
      paired: async id => {
        state.paired = id;
        key = make(id);
        return key;
      },
      signer: () => ({
        linkId: hostId as string,
        sign: async message =>
          new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
      }),
    });
    return make(undefined);
  };
  const ports: TailsLinkFiles = {
    key: async () => {
      if (state.keyError !== undefined) throw state.keyError;
      key ??= await fake();
      return key;
    },
    read: async path => {
      if (state.readError) throw new Error('unreadable');
      return files.get(path);
    },
    write: async (path, text) => void files.set(path, text),
    makeStateFolder: async path => {
      if (state.folderError) throw new Error('the state folder is not private');
      made.push(path);
    },
  };
  return { files: ports, saved: files, made, state, keyNow: () => key };
}

/** The daemon of a rig that redeems the code `GOOD` by registering whatever key it was given as `host-1`. */
function pairing(rig: () => LinkRig | undefined): SessionMode {
  return {
    principalKind: 'none',
    redeem: async attempt => {
      const body = attempt.proof.body as { code: string; deviceKey: string };
      if (body.code !== 'GOOD' || !(await attempt.prove())) return 'refused';
      rig()?.mode.keys.set('host-1', body.deviceKey);
      return { outcome: 'paired', fields: { response: { deviceId: 'host-1' } } } satisfies ModeRedeemed;
    },
  };
}

/** A program that records what it was built with and what the daemon asked of it. */
function recordingProgram(
  options: { readonly refused?: string; readonly owner?: string | null; readonly stopFails?: boolean } = {},
) {
  const holder: { value: Parameters<HostedProgramFactory['build']>[0] | undefined } = { value: undefined };
  const built: { environment: Readonly<Record<string, string>>; identity: unknown; linked: boolean | undefined }[] = [];
  const events: string[] = [];
  const factory: HostedProgramFactory = {
    word: 'tails',
    ...(options.owner === null ? {} : { owner: options.owner ?? 'ferrets' }),
    build: async context => {
      built.push({ environment: context.environment, identity: context.identity, linked: context.linked });
      holder.value = context;
      if (options.refused !== undefined) return { refused: options.refused };
      const program: HostedProgram = {
        methods: { 'tails.ping': { effect: 'none' } },
        handlers: { 'tails.ping': async () => ({ ok: true, value: { pong: true } as BusPayload }) },
        start: () => void events.push('start'),
        stop: async () => {
          events.push('stop');
          if (options.stopFails === true) throw new Error('could not save');
        },
      };
      return program;
    },
  };
  return { factory, built, events, context: () => holder.value };
}

/** Whether the daemon hears `host-1` as up right now. */
function isUp(registry: HostedRegistry): boolean {
  let up = false;
  registry.portFor(OWNER).onState(linkedKind('host-1'), state => (up = state === 'up'))();
  return up;
}

async function world(
  options: { readonly program?: ReturnType<typeof recordingProgram>; readonly owned?: boolean } = {},
) {
  const registry = new HostedRegistry();
  if (options.owned !== false)
    registry.register('tails' as never, OWNER, { peer: (() => undefined) as never, status: () => ({ state: 'up' }) });
  const reads = { count: 0 };
  const redaction: Redaction = {
    read: async fn => {
      reads.count += 1;
      return await fn({ text: (text: string) => text } as never);
    },
  };
  let current: LinkRig | undefined;
  const links = createHostLinks({
    admitter: () => ({
      admission: o => ({
        admit: async open => open.linkId === 'host-1',
        hello: async (open, hello) =>
          hello.build !== o.build()
            ? { ok: false, code: 'host-build-mismatch' }
            : { ok: true, welcome: o.welcome(open.linkId), principal: { kind: 'host', hostId: open.linkId } },
      }),
    }),
    build: BUILD,
    clock: fixedClock(),
    redaction,
    registry,
  });
  const rig = await makeLinkRig({ dispatch: links.dispatch, pair: pairing(() => current) });
  current = rig;
  const machine = disk();
  const program = options.program ?? recordingProgram();
  const said: string[] = [];
  let stop: () => void = () => undefined;
  const stopped = new Promise<void>(resolve => (stop = resolve));
  const dials: string[] = [];
  const ports = (args: readonly string[], more: Partial<TailsLinkPorts> = {}): TailsLinkPorts => ({
    args,
    home: HOME,
    machineName: 'build-box',
    transcriptRoots: ['/home/box/.claude'],
    files: machine.files,
    dial: async (url, id) => {
      dials.push(`${url}|${id}`);
      return rig.connect().carrier;
    },
    dialRelay: async () => undefined,
    crypto: relayCrypto,
    clock: fixedClock(),
    say: line => void said.push(line),
    programs: [program.factory],
    halves: [],
    build: BUILD,
    stopped: () => stopped,
    ...more,
  });
  return { registry, rig, machine, program, said, stop: () => stop(), ports, dials, links, reads };
}

describe('the daemon a kept link names', () => {
  test('is read from link.json; none kept, or a damaged one, names none', () => {
    expect(savedDaemon('{"daemonId":"daemon-one"}')).toBe('daemon-one');
    for (const text of [undefined, '{', '{"url":"x"}']) expect(savedDaemon(text)).toBeUndefined();
  });
});

describe('reading the words after `tails link`', () => {
  test("takes a code and the daemon's address, fingerprint and a name in any order", () => {
    expect(readLinkArguments(['CODE', '--url', 'u', '--fingerprint', 'f', '--name', 'n'])).toEqual({
      code: 'CODE',
      url: 'u',
      relay: undefined,
      fingerprint: 'f',
      name: 'n',
    });
    expect(readLinkArguments(['--relay', 'r'])).toMatchObject({ relay: 'r' });
    expect(readLinkArguments(['--name', 'n', 'CODE'])).toEqual({
      code: 'CODE',
      url: undefined,
      relay: undefined,
      fingerprint: undefined,
      name: 'n',
    });
    expect(readLinkArguments([])).toEqual({
      code: undefined,
      url: undefined,
      relay: undefined,
      fingerprint: undefined,
      name: undefined,
    });
  });

  test.each([[['--url']], [['--url', '--name']], [['--bogus']], [['ONE', 'TWO']]])(
    'refuses %j with a sentence and the usage',
    args => {
      const refused = readLinkArguments(args);
      expect('refused' in refused && refused.refused).toContain('Usage: fyd tails link');
    },
  );

  test('puts the key and the Tail host log in two folders under the home', () => {
    expect(tailsLinkFolder(HOME)).toBe(`${HOME}/state/tails-link`);
    expect(tailsStateFolder(HOME, 'daemon-a', 'host-1')).toStartWith(`${HOME}/state/tails-link/tails/`);
  });

  test('gives every pairing its own state folder: a ledger, a runner socket and homes another daemon never reaches', () => {
    const first = tailsStateFolder(HOME, 'daemon-a', 'host-1');
    expect(tailsStateFolder(HOME, 'daemon-a', 'host-1')).toBe(first);
    expect(tailsStateFolder(HOME, 'daemon-b', 'host-1')).not.toBe(first);
    expect(tailsStateFolder(HOME, 'daemon-a', 'host-2')).not.toBe(first);
    // Two fields that run together are not one: "a" + "bc" is not "ab" + "c".
    expect(tailsStateFolder(HOME, 'a', 'bc')).not.toBe(tailsStateFolder(HOME, 'ab', 'c'));
    // A unix socket path is short, and no id of either side is ever a path.
    expect(`${tailsStateFolder(HOME, 'd'.repeat(200), 'h'.repeat(200))}/t.sock`.length).toBeLessThan(100);
    expect(tailsStateFolder(HOME, '../x', '/..')).toStartWith(`${HOME}/state/tails-link/tails/`);
  });
});

describe('`fyd tails link`', () => {
  test.each([
    ['a bad word', ['--bogus'], 'is not an option'],
    ['no code on a machine that never paired', [], 'not paired with a daemon yet'],
    ['a code with no fingerprint', ['GOOD'], "needs the daemon's fingerprint"],
    [
      'a relay that is plain http elsewhere',
      ['GOOD', '--relay', 'http://relay.test'],
      '--relay must be an https or wss',
    ],
  ])('stops with a sentence for %s, and runs nothing', async (_name, args, sentence) => {
    const { ports, said, program } = await world();
    expect(await runTailsLink(ports(args))).toBe(64);
    expect(said.join('\n')).toContain(sentence);
    expect(program.built).toEqual([]);
  });

  test('says so when this build has no program that runs a Tail host alone', async () => {
    const withoutOwner = await world({ program: recordingProgram({ owner: null }) });
    expect(await runTailsLink(withoutOwner.ports(['GOOD', '--url', URL, '--fingerprint', 'x']))).toBe(64);
    expect(withoutOwner.said.join('\n')).toContain('No program in this build');
    const none = await world();
    expect(await runTailsLink(none.ports([], { programs: [] }))).toBe(64);
  });

  test('says why when the host key cannot be used', async () => {
    const { ports, said, machine } = await world();
    machine.state.keyError = new Error('the host key file can be read by other users');
    expect(await runTailsLink(ports([]))).toBe(64);
    machine.state.keyError = 'odd' as never;
    expect(await runTailsLink(ports([]))).toBe(64);
    expect(said).toEqual(['the host key file can be read by other users', 'The host key could not be opened.']);
  });

  test('says so when the daemon cannot be reached, and when it does not hold the fingerprint', async () => {
    const { ports, said } = await world();
    expect(
      await runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', 'x'], { dial: async () => undefined })),
    ).toBe(64);
    expect(said.at(-1)).toContain('could not be reached');
    expect(await runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', 'not-the-daemon']))).toBe(64);
    expect(said.at(-1)).toContain('did not prove it holds the fingerprint');
  });

  test('says one sentence for a code the daemon refuses, and saves nothing', async () => {
    const { ports, said, rig, machine } = await world();
    expect(await runTailsLink(ports(['WRONG', '--url', URL, '--fingerprint', rig.daemonId]))).toBe(64);
    expect(said.at(-1)).toContain('did not accept the code');
    expect(machine.saved.size).toBe(0);
  });

  test('says why when the state folder is not private, and builds no program', async () => {
    const { ports, said, rig, machine, program } = await world();
    machine.state.folderError = true;
    expect(await runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId]))).toBe(64);
    expect(said.at(-1)).toBe('the state folder is not private');
    expect(program.built).toEqual([]);
  });

  test('pairs with a code, keeps what it needs to link again, then runs the Tail host linked to the daemon', async () => {
    // Arrange
    const { ports, said, rig, machine, program, registry, stop, dials } = await world();

    // Act
    const running = runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId, '--name', 'build box']));
    await until(() => isUp(registry) && said.includes('linked to the daemon (direct)'), 'the host linked');
    stop();
    const code = await running;

    // Assert
    expect(code).toBe(0);
    expect(machine.state.paired).toBe('host-1');
    expect(machine.saved.get(`${tailsLinkFolder(HOME)}/link.json`)).toBe(
      JSON.stringify({ url: URL, daemonId: rig.daemonId }),
    );
    expect(machine.made).toEqual([tailsStateFolder(HOME, rig.daemonId, 'host-1')]);
    expect(program.built).toEqual([
      {
        environment: {
          STATE: tailsStateFolder(HOME, rig.daemonId, 'host-1'),
          ROOTS: JSON.stringify(['/home/box/.claude']),
        },
        identity: expect.objectContaining({ kind: 'tails', owner: 'ferrets', instance: 'host-1' }),
        // A host that runs on its own machine says so: a plugin's service in it refuses what only the daemon's own host may do.
        linked: true,
      },
    ]);
    expect(program.events).toEqual(['start', 'stop']);
    expect(dials.length).toBeGreaterThanOrEqual(2);
    expect(said).toContain('Paired. This machine is now a linked host of that daemon.');
  });

  test('a daemon that refuses the hello is walked back to again and again, and the reason is said once', async () => {
    // Arrange: a host on another build than the daemon.
    const { ports, said, rig, registry, stop, dials, program } = await world();

    // Act
    const running = runTailsLink(
      ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], {
        build: 'f'.repeat(64) as BuildHash,
        clock: rig.clock,
      }),
    );
    for (let step = 0; step < 600 && dials.length < 5; step += 1) {
      await rig.clock.advance(milliseconds(500));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    stop();
    await running;

    // Assert: one pairing dial and four tries at least, one sentence for them all. Never welcomed, so never started.
    expect(program.events).toEqual(['stop']);
    expect(dials.length).toBeGreaterThanOrEqual(5);
    expect(said.filter(line => line === `tails link: ${HELLO_REFUSALS['host-build-mismatch']}`)).toHaveLength(1);
    expect(said.filter(line => line === `not linked: ${BUS_CLOSE_SENTENCES.refused}`)).toHaveLength(1);
    expect(said).not.toContain('linked to the daemon (direct)');
    expect(isUp(registry)).toBe(false);
  });

  test('starts the program at the first welcome, not before, and only once across a dropped link', async () => {
    // Arrange: the daemon is not there for the first tries.
    const { ports, rig, program, stop, links } = await world();
    let away = false;
    const connections: ReturnType<typeof rig.connect>[] = [];
    const dial = async () => {
      if (away) return undefined;
      const connection = rig.connect();
      connections.push(connection);
      return connection.carrier;
    };
    await runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], { dial, stopped: async () => {} }));
    const beforeAnyWelcome = [...program.events];
    program.events.length = 0;
    connections.length = 0;
    away = true;

    // Act
    const running = runTailsLink(ports([], { dial, clock: rig.clock }));
    await new Promise(resolve => setTimeout(resolve, 20));
    const whileAway = [...program.events];
    away = false;
    const step = async (done: () => boolean) => {
      for (let at = 0; at < 600 && !done(); at += 1) {
        await rig.clock.advance(milliseconds(500));
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    };
    await step(() => program.events.includes('start'));
    const dialled = connections.length;
    connections.at(-1)?.drop();
    await step(() => connections.length > dialled);
    await new Promise(resolve => setTimeout(resolve, 20));
    stop();
    await running;

    // Assert
    expect(beforeAnyWelcome).toEqual(['stop']);
    expect(whileAway).toEqual([]);
    expect(program.events).toEqual(['start', 'stop']);
    links.stop();
  });

  test("hands the program this machine's offer, to be read when it is asked for", async () => {
    // Arrange
    const program = recordingProgram();
    let offered: (() => Promise<unknown>) | undefined;
    const factory = {
      ...program.factory,
      build: async (context: Parameters<typeof program.factory.build>[0]) => {
        offered = context.offer;
        return await program.factory.build(context);
      },
    };
    const { ports, rig } = await world();
    const asked: string[] = [];
    const offer = async (daemonId: string) => {
      asked.push(daemonId);
      return { folders: [], logins: [] };
    };

    // Act
    await runTailsLink(
      ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], {
        programs: [factory],
        offer,
        stopped: async () => {},
      }),
    );

    await offered?.();

    // Assert: asked for the daemon this link is with.
    expect(asked).toEqual([rig.daemonId]);
  });

  test.each(['another daemon has been paired with', 'the pairing can no longer be read'])(
    'offers nothing and ends itself once %s',
    async change => {
      // Arrange
      const program = recordingProgram();
      let offered: (() => Promise<unknown>) | undefined;
      const factory = {
        ...program.factory,
        build: async (context: Parameters<typeof program.factory.build>[0]) => {
          offered = context.offer;
          return await program.factory.build(context);
        },
      };
      const { ports, rig, machine, said } = await world();
      const running = runTailsLink(
        ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], {
          programs: [factory],
          offer: async () => ({ folders: [{ name: 'work', harness: ['claude-code'], auto: false }], logins: [] }),
        }),
      );
      await until(() => offered !== undefined, 'the program built');
      const before = await offered?.();

      // Act: `fyd tails link` run again elsewhere pairs this machine with another daemon.
      if (change === 'the pairing can no longer be read')
        machine.files.read = async () => Promise.reject(new Error('gone'));
      else machine.saved.set(`${tailsLinkFolder(HOME)}/link.json`, '{"daemonId":"another-daemon"}');
      const after = await offered?.();

      // Assert: nobody asked it to stop; it ends by itself.
      expect(await running).toBe(0);
      expect(before).toMatchObject({ folders: [{ name: 'work' }] });
      expect(after).toEqual({ folders: [], logins: [] });
      expect(said.join('\n')).toContain('paired with another daemon since');
    },
  );

  test('believes a revoke only after the daemon said it twice, ten minutes apart, and starts nothing meanwhile', async () => {
    // Arrange: a linked machine whose owner allowed one folder and typed --stop for another.
    const program = recordingProgram();
    const { ports, rig, stop, said } = await world({ program });
    const asked: string[] = [];
    const consent = {
      folder: async (daemonId: string, name: string) => {
        asked.push(`${daemonId}/${name}`);
        return { refused: 'asked the folder list' };
      },
      stops: async () => ['old'],
    };
    const running = runTailsLink(
      ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], { consent, clock: rig.clock }),
    );
    await until(() => program.events.includes('start'), 'the host linked');
    const held = program.context()?.consent;
    expect(await held?.folder('work')).toEqual({ refused: 'asked the folder list' });
    expect(await held?.stops()).toEqual({ revoked: false, folders: ['old'] });
    expect(asked).toEqual([`${rig.daemonId}/work`]);

    // Act: the daemon revokes it, and says so to every walk back.
    rig.mode.keys.clear();
    rig.mode.wasRevoked = async () => true;
    rig.mode.watches.at(-1)?.revoked();
    const advance = async (until_: () => Promise<boolean>, step: number) => {
      for (let turn = 0; turn < 600 && !(await until_()); turn += 1) {
        await rig.clock.advance(milliseconds(step));
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    };
    await advance(async () => said.some(line => line.includes('this machine was revoked')), 100);
    const sighted = await held?.stops();
    const refused = await held?.folder('work');
    await advance(async () => (await held?.stops())?.revoked === true, 30_000);
    const believed = await held?.stops();
    stop();
    await running;

    // Assert
    expect(sighted).toEqual({ revoked: false, folders: ['old'] });
    expect(refused).toEqual({ refused: 'the daemon revoked this machine' });
    expect(believed).toEqual({ revoked: true, folders: ['old'] });
  });

  test.each([
    ['clears the homes of ended ferrets first', false],
    ['says when those homes cannot be cleared, and links all the same', true],
  ])('hands the program the means to run ferrets, and %s', async (_name, sweepFails) => {
    const program = recordingProgram();
    const { ports, rig, stop, said } = await world({ program });
    const consent = { folder: async () => ({ refused: 'none' }), stops: async () => [] };
    const made: string[] = [];
    const running = runTailsLink(
      ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], {
        consent,
        ferrets: ({ stateFolder, folder }) => {
          made.push(stateFolder);
          return {
            start: async asked => ({ failed: JSON.stringify(await folder(asked.folder.name)) }),
            stop: async () => true,
            alive: async () => false,
            sweep: async () => {
              made.push('swept');
              if (sweepFails) throw new Error('busy');
            },
          };
        },
      }),
    );
    await until(() => program.events.includes('start'), 'the host linked');
    const held = program.context()?.ferrets;
    expect(made).toEqual([tailsStateFolder(HOME, rig.daemonId, 'host-1'), 'swept']);
    expect(await held?.alive('f1')).toBe(false);
    expect(await held?.start({ folder: { name: 'work' } } as never)).toEqual({ failed: '{"refused":"none"}' });
    expect(said.some(line => line.includes('could not be cleared'))).toBe(sweepFails);
    stop();
    await running;
  });

  test('a machine that cannot run ferrets says why and does not link', async () => {
    const program = recordingProgram();
    const { ports, rig, said } = await world({ program });
    const consent = { folder: async () => ({ refused: 'none' }), stops: async () => [] };
    const code = await runTailsLink(
      ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], {
        consent,
        ferrets: () => ({ refused: 'the state folder path is too long' }),
      }),
    );
    expect(code).toBe(64);
    expect(said).toContain('the state folder path is too long');
    expect(program.built).toEqual([]);
  });

  test('says when a revoke cannot be noted, and lets a note that cannot be cleared be', async () => {
    // Arrange: a disk that refuses the note.
    const program = recordingProgram();
    const { ports, rig, stop, said, machine } = await world({ program });
    const write = machine.files.write;
    let refuses = true;
    let tried = 0;
    machine.files.write = async (path, text) => {
      if (path.endsWith('/revoked.json')) {
        tried += 1;
        if (refuses) throw new Error('disk full');
      }
      await write(path, text);
    };
    const running = runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], { clock: rig.clock }));
    await until(() => program.events.includes('start'), 'the host linked');
    const key = [...rig.mode.keys.values()][0] as string;
    const advance = async (done: () => boolean) => {
      for (let turn = 0; turn < 600 && !done(); turn += 1) {
        await rig.clock.advance(milliseconds(500));
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    };

    // Act: revoked while the disk is full; then noted; then accepted again while it cannot be cleared.
    rig.mode.keys.clear();
    rig.mode.wasRevoked = async () => true;
    rig.mode.watches.at(-1)?.revoked();
    await advance(() => said.includes('tails link: the revoke could not be noted'));
    refuses = false;
    await advance(() => said.some(line => line.includes('this machine was revoked')));
    refuses = true;
    const noted = tried;
    rig.mode.keys.set('host-1', key);
    await advance(() => tried > noted);
    stop();

    // Assert: the link went on either way.
    expect(await running).toBe(0);
    expect(tried).toBeGreaterThan(noted);
  });

  test("a relay that refuses this machine is left alone for five minutes by the host's own clock", async () => {
    // Arrange: paired already, then the daemon's address answers nothing and the relay says no.
    const { ports, rig, stop } = await world();
    await runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], { stopped: async () => {} }));
    let refused = 0;
    let walks = 0;
    const running = runTailsLink(
      ports([], {
        clock: rig.clock,
        dial: async () => {
          walks += 1;
          return undefined;
        },
        relayDirectory: async () => ({ kind: 'available', relayUrl: 'wss://relay.test' }),
        dialRelay: async (_url, _id, _signal, ended) => {
          refused += 1;
          ended?.({ code: 4431, reason: 'daemon not allowed' });
          return undefined;
        },
      }),
    );
    const walkFor = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 30_000) {
        await rig.clock.advance(milliseconds(30_000));
        await new Promise(resolve => setTimeout(resolve, 2));
      }
    };

    // Act
    await until(() => refused === 1, 'the first refusal');
    await walkFor(4 * 60_000);
    const within = { refused, walks };
    await walkFor(3 * 60_000);
    stop();
    await running;

    // Assert: the walk went on the whole time, and only the relay was held back.
    expect(within.refused).toBe(1);
    expect(within.walks).toBeGreaterThan(3);
    expect(refused).toBe(2);
  });

  test('a host that paired before links again from what it kept, with no code', async () => {
    // Arrange
    const { ports, rig, registry, stop, machine, program } = await world();
    const pair = runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId]));
    await until(() => isUp(registry) && program.events.length === 1, 'the first link');
    stop();
    await pair;
    await until(() => !isUp(registry), 'the first link ending');
    let stopAgain: () => void = () => undefined;
    const again = new Promise<void>(resolve => (stopAgain = resolve));

    // Act
    const running = runTailsLink(ports([], { stopped: () => again }));
    await until(() => isUp(registry) && program.events.length === 3, 'the second link');
    stopAgain();

    // Assert
    expect(await running).toBe(0);
    expect(machine.state.paired).toBe('host-1');
    expect(program.built).toHaveLength(2);
    expect(program.events).toEqual(['start', 'stop', 'start', 'stop']);
  });

  test('an unreadable or damaged link.json is the same as none', async () => {
    const { ports, said, machine } = await world();
    machine.state.readError = true;
    expect(await runTailsLink(ports([]))).toBe(64);
    machine.state.readError = false;
    for (const text of ['{', '{"url":1}']) {
      machine.saved.set(`${tailsLinkFolder(HOME)}/link.json`, text);
      expect(await runTailsLink(ports([]))).toBe(64);
    }
    expect(said.filter(line => line.includes('not paired with a daemon yet'))).toHaveLength(3);
  });

  test('the program asks the daemon to mask once linked, announces only while linked, and a stop that fails changes nothing', async () => {
    // Arrange
    const program = recordingProgram({ stopFails: true });
    const { ports, rig, registry, stop, reads } = await world({ program });

    // Act
    const running = runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId]));
    await until(() => program.events.includes('start'), 'the program started');
    const context = program.context();
    const masked = await context?.host('mask-1' as never, 'redaction.mask', { ferret: 'f', texts: ['x'] } as never);
    context?.announce('tails.registers', {});
    stop();
    const code = await running;
    await until(() => !isUp(registry), 'the link ending');
    const closed = await context?.host('mask-2' as never, 'redaction.mask', { ferret: 'f', texts: ['x'] } as never);
    context?.announce('tails.registers', {});

    // Assert
    expect(masked?.ok).toBe(true);
    expect(reads.count).toBe(1);
    expect(code).toBe(0);
    expect(closed).toMatchObject({ ok: false, error: { code: 'closed' } });
  });

  test('with no --url it pairs and links over the relay the directory names, and says which carrier', async () => {
    // Arrange
    const { ports, said, rig, machine, registry, stop, dials } = await world();
    const relayed: string[] = [];
    const over = ports(['GOOD', '--fingerprint', rig.daemonId], {
      relayDirectory: async () => ({ kind: 'available', relayUrl: 'wss://relay.test' }),
      dialRelay: async (url, id) => {
        relayed.push(`${url}|${id}`);
        return rig.connect().carrier;
      },
    });

    // Act
    const running = runTailsLink(over);
    await until(
      () => isUp(registry) && said.includes('linked to the daemon (relay)'),
      'the host linked over the relay',
    );
    stop();

    // Assert
    expect(await running).toBe(0);
    expect(dials).toEqual([]);
    expect(relayed.length).toBeGreaterThanOrEqual(2);
    expect(new Set(relayed)).toEqual(new Set([`wss://relay.test/|${rig.daemonId}`]));
    expect(machine.saved.get(`${tailsLinkFolder(HOME)}/link.json`)).toBe(JSON.stringify({ daemonId: rig.daemonId }));
  });

  test("a direct address that answers nothing is passed over for the owner's own relay, which is kept for next time", async () => {
    // Arrange
    const { ports, rig, machine, registry, stop, program } = await world();
    const relayed: string[] = [];
    const more: Partial<TailsLinkPorts> = {
      dial: async () => undefined,
      relayDirectory: async () => {
        throw new Error('a named relay asks no directory');
      },
      dialRelay: async url => {
        relayed.push(url);
        return rig.connect().carrier;
      },
    };
    const pair = runTailsLink(
      ports(['GOOD', '--url', URL, '--relay', 'https://own.test', '--fingerprint', rig.daemonId], more),
    );
    await until(() => isUp(registry) && program.events.length === 1, 'the first link');
    stop();
    await pair;
    await until(() => !isUp(registry), 'the first link ending');
    relayed.length = 0;
    let stopAgain: () => void = () => undefined;
    const again = new Promise<void>(resolve => (stopAgain = resolve));

    // Act: no flags at all.
    const running = runTailsLink(ports([], { ...more, stopped: () => again }));
    await until(() => isUp(registry) && program.events.length === 3, 'the second link');
    stopAgain();

    // Assert
    expect(await running).toBe(0);
    expect(relayed).toEqual(['https://own.test/']);
    expect(machine.saved.get(`${tailsLinkFolder(HOME)}/link.json`)).toBe(
      JSON.stringify({ url: URL, daemonId: rig.daemonId, relay: 'https://own.test' }),
    );
  });

  describe('a new code is a new pairing: only what was typed counts', () => {
    const LINK_JSON = `${tailsLinkFolder(HOME)}/link.json`;

    /** A machine that paired once with these flags, then stopped. */
    async function pairedOnce(flags: readonly string[]) {
      const made = await world();
      const { ports, rig, registry, stop, program } = made;
      const running = runTailsLink(
        ports(['GOOD', ...flags, '--fingerprint', rig.daemonId], { dialRelay: async () => rig.connect().carrier }),
      );
      await until(() => isUp(registry) && program.events.length === 1, 'the first link');
      stop();
      await running;
      await until(() => !isUp(registry), 'the first link ending');
      return made;
    }

    test.each([
      ["an owner's relay", ['--relay', 'https://own.test']],
      ['a direct address', ['--url', URL]],
    ])(
      '%s from the last pairing is forgotten: the directory is asked, and nothing of it is saved',
      async (_name, flags) => {
        // Arrange
        const { ports, rig, machine } = await pairedOnce(flags);
        const dialled: string[] = [];
        let asked = 0;

        // Act: a new code with neither flag, as `fy pair --host` prints it on the hosted relay.
        const code = await runTailsLink(
          ports(['GOOD', '--fingerprint', rig.daemonId], {
            dial: async url => {
              dialled.push(url);
              return rig.connect().carrier;
            },
            relayDirectory: async () => {
              asked += 1;
              return { kind: 'available', relayUrl: 'wss://hosted.test' };
            },
            dialRelay: async url => {
              dialled.push(url);
              return rig.connect().carrier;
            },
            stopped: async () => {},
          }),
        );

        // Assert
        expect(code).toBe(0);
        expect(asked).toBeGreaterThan(0);
        expect(new Set(dialled)).toEqual(new Set(['wss://hosted.test/']));
        expect(machine.saved.get(LINK_JSON)).toBe(JSON.stringify({ daemonId: rig.daemonId }));
      },
    );

    test('a new code with no fingerprint typed is refused, whatever was saved', async () => {
      const { ports, said } = await pairedOnce(['--url', URL]);
      expect(await runTailsLink(ports(['GOOD']))).toBe(64);
      expect(said.at(-1)).toContain("needs the daemon's fingerprint");
    });

    test('a pairing that fails leaves the old link as it was', async () => {
      const { ports, rig, machine } = await pairedOnce(['--url', URL]);
      const before = machine.saved.get(LINK_JSON);
      expect(
        await runTailsLink(
          ports(['WRONG', '--relay', 'https://other.test', '--fingerprint', rig.daemonId], {
            dialRelay: async () => rig.connect().carrier,
          }),
        ),
      ).toBe(64);
      expect(machine.saved.get(LINK_JSON)).toBe(before);
    });
  });

  test('a carrier that reaches something else spends nothing: the next one is tried, and the code goes to the proven daemon', async () => {
    // Arrange: the direct address is another daemon; the relay reaches the one that was pinned.
    const { ports, rig, registry, stop, said } = await world();
    const impostor = await makeLinkRig({
      pair: {
        principalKind: 'none',
        redeem: async () => {
          throw new Error('the code reached a daemon that was never proved');
        },
      },
    });

    // Act
    const running = runTailsLink(
      ports(['GOOD', '--url', URL, '--relay', 'wss://relay.test', '--fingerprint', rig.daemonId], {
        dial: async () => impostor.connect().carrier,
        dialRelay: async () => rig.connect().carrier,
      }),
    );
    await until(() => isUp(registry), 'linked over the relay');
    stop();

    // Assert
    expect(await running).toBe(0);
    expect(said).toContain('Paired. This machine is now a linked host of that daemon.');
  });

  test('says why for each carrier when neither reaches a daemon', async () => {
    const { ports, said } = await world();
    expect(
      await runTailsLink(
        ports(['GOOD', '--url', URL, '--fingerprint', 'x'], {
          dial: async () => undefined,
          relayDirectory: async () => ({ kind: 'none', sentence: 'no relay could be discovered: offline' }),
        }),
      ),
    ).toBe(64);
    expect(said.at(-1)).toBe(
      'The daemon could not be reached. direct: it could not be reached; relay: no relay could be discovered: offline',
    );
  });

  test.each([
    ['a dial that never comes back', 'dial'],
    ['a daemon that never says hello', 'hello'],
    ['a daemon that never answers the code', 'code'],
  ])('pairing gives up on %s at the deadline', async (_name, stuck) => {
    // Arrange
    const { ports, rig, said } = await world();
    let sent = 0;
    const silent = () => {
      const real = rig.connect().carrier;
      return {
        ...real,
        send: (bytes: Uint8Array) => {
          sent += 1;
          // The hello goes through for 'code'; the record that carries the code is swallowed.
          if (stuck === 'code' && sent === 1) real.send(bytes);
        },
      };
    };

    // Act
    let code: number | undefined;
    const running = runTailsLink(
      ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId], {
        clock: rig.clock,
        dial: stuck === 'dial' ? () => new Promise(() => undefined) : async () => silent(),
      }),
    ).then(exit => (code = exit));
    // The hello's keys are reckoned in real time: the made-up clock stands until the code itself has been sent.
    if (stuck === 'code') await until(() => sent === 2, 'the code being sent');
    for (let step = 0; step < 200 && code === undefined; step += 1) {
      await rig.clock.advance(milliseconds(1_000));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await running;

    // Assert
    expect(code).toBe(64);
    expect(said.at(-1)).toContain(
      stuck === 'code'
        ? 'did not answer the code in time'
        : stuck === 'dial'
          ? 'could not be reached'
          : 'did not prove',
    );
  });

  test('exits as not started, and says why, when the program refuses to build', async () => {
    const { ports, said, rig } = await world({ program: recordingProgram({ refused: 'no state folder' }) });
    expect(await runTailsLink(ports(['GOOD', '--url', URL, '--fingerprint', rig.daemonId]))).toBe(64);
    expect(said.at(-1)).toBe('tails link: no state folder');
  });
});
