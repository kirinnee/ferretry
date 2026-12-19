import { describe, expect, test } from 'bun:test';
import { PairingOutcomeUnknownError, RelayPairingRefusedError, RelaySessionError } from '@ferretry/app';
import { formatPairingFragment } from '@ferretry/plugin-access/contract';
import { KeyFileError, type WorkerIdentity } from '../../agent/key-file.ts';
import { register, RegisterRefusal, type RegisterPorts, readWorkerLink } from '../../agent/register.ts';

const DAEMON = `fy_daemon_${'a'.repeat(43)}`;
const fragment = formatPairingFragment({
  daemonUrl: 'https://workstation.example.test',
  code: '7F3K-Q2ND' as never,
  daemonId: DAEMON as never,
});
const LINK = `https://app.example.test/#${fragment}`;

const answer = {
  deviceId: `fy_device_id_${'w'.repeat(22)}`,
  daemonId: DAEMON,
  daemonName: 'workstation',
  capabilities: [],
  carriers: [],
  idleExpiryDays: 30,
};

function ports(over: Partial<RegisterPorts> = {}): { ports: RegisterPorts; saved: WorkerIdentity[]; pairs: unknown[] } {
  const saved: WorkerIdentity[] = [];
  const pairs: unknown[] = [];
  return {
    saved,
    pairs,
    ports: {
      discoverRelay: async () => ({ kind: 'available', relayUrl: 'https://relay.example.test' }),
      dial: () => () => ({ send() {}, sendText() {}, close() {} }),
      pair: async (input, leg) => {
        pairs.push({ address: input.address, daemonId: input.daemonId, code: input.code, leg: leg.kind });
        return { kind: 'paired', response: answer };
      },
      newKey: async () => ({ publicKey: 'cHVi', privateKey: 'KEY-SECRET', handle: { algorithm: 'Ed25519' } as never }),
      appSession: () => 'B'.repeat(22),
      identity: {
        exists: () => false,
        path: '/k/identity.json',
        prepare: () => undefined,
        save: identity => void saved.push(identity),
      },
      machineName: 'build box',
      now: () => new Date('2026-12-19T09:00:00.000Z'),
      ...over,
    },
  };
}

const sentence = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  } catch (reason) {
    expect(reason).toBeInstanceOf(Error);
    return (reason as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('reading the link', () => {
  test('takes the whole link or just its fragment, and tells a bare code what it lacks', () => {
    expect(readWorkerLink(LINK)).toMatchObject({ code: '7F3K-Q2ND', daemonId: DAEMON });
    expect(readWorkerLink(fragment).daemonId).toBe(DAEMON);
  });

  test('a bare code or a muddle is one sentence', () => {
    expect(() => readWorkerLink('7F3K-Q2ND')).toThrow(/Paste the whole link/u);
    expect(() => readWorkerLink('https://x.test/#v2;url=1')).toThrow(/not a pairing link/u);
    expect(() => readWorkerLink('hello')).toThrow(RegisterRefusal);
  });
});

describe('registering', () => {
  test('pairs over the relay only, pinned to the link’s daemon, and saves what the daemon answered', async () => {
    const run = ports();
    const said = await register(LINK, run.ports);
    expect(run.pairs).toEqual([
      { address: 'https://relay.example.test', daemonId: DAEMON, code: '7F3K-Q2ND', leg: 'relay' },
    ]);
    expect(run.saved).toEqual([
      {
        version: 1,
        daemonId: DAEMON,
        deviceId: answer.deviceId,
        daemonName: 'workstation',
        publicKey: 'cHVi',
        privateKey: 'KEY-SECRET',
        appSession: 'B'.repeat(22),
        registeredAt: '2026-12-19T09:00:00.000Z',
      },
    ]);
    expect(said).toContain('Registered with workstation');
    expect(said).not.toContain('KEY-SECRET');
    expect(said).not.toContain('7F3K');
  });

  test('refuses to register twice, before it dials anything', async () => {
    const run = ports({
      identity: { exists: () => true, path: '/k/identity.json', prepare: () => undefined, save: () => undefined },
    });
    expect(await sentence(register(LINK, run.ports))).toContain('already has a key at /k/identity.json');
    expect(run.pairs).toEqual([]);
  });

  test.each([
    ['disabled relay', { kind: 'disabled' as const }, 'switched off'],
    [
      'undetermined relay',
      { kind: 'undetermined' as const, reason: 'the relay directory answered 503' },
      'the relay directory answered 503',
    ],
  ])('%s: says so and dials nothing', async (_name, found, text) => {
    const run = ports({ discoverRelay: async () => found });
    expect(await sentence(register(LINK, run.ports))).toContain(text);
    expect(run.pairs).toEqual([]);
  });

  test.each([
    [new RelayPairingRefusedError(), /^That code is wrong, expired or already used\./u],
    [new PairingOutcomeUnknownError(new Error('gone')), /answer never arrived/u],
    [
      new RelaySessionError('the rendezvous refused', 4404),
      /Could not reach the daemon through the relay: the rendezvous refused/u,
    ],
    [new Error('boom'), /^Registering failed: boom/u],
  ])('a failed attempt is one plain sentence', async (failure, expected) => {
    const run = ports({
      pair: async () => {
        throw failure;
      },
    });
    const said = await sentence(register(LINK, run.ports));
    expect(said).toMatch(expected);
    expect(said).not.toContain('KEY-SECRET');
    expect(run.saved).toEqual([]);
  });

  test('an answer from another daemon, or an unreadable one, saves nothing', async () => {
    const other = ports({
      pair: async () => ({ kind: 'paired', response: { ...answer, daemonId: `fy_daemon_${'b'.repeat(43)}` } }),
    });
    expect(await sentence(register(LINK, other.ports))).toContain('nothing was saved');
    const junk = ports({ pair: async () => ({ kind: 'paired', response: 'nope' }) });
    expect(await sentence(register(LINK, junk.ports))).toContain('nothing was saved');
    expect([...other.saved, ...junk.saved]).toEqual([]);
  });

  test('a key that cannot be saved after the daemon registered says to remove the machine and try again', async () => {
    const run = ports({
      identity: {
        exists: () => false,
        path: '/k/identity.json',
        prepare: () => undefined,
        save: () => {
          throw new KeyFileError('Cannot save the key to /k/identity.json: disk full');
        },
      },
    });
    const said = await sentence(register(LINK, run.ports));
    expect(said).toContain('disk full');
    expect(said).toContain('The daemon DID register this machine');
  });
});

describe('the key directory is checked before the code leaves', () => {
  test('a directory that cannot hold the key never spends the code', async () => {
    const run = ports({
      identity: {
        exists: () => false,
        path: '/k/identity.json',
        prepare: () => {
          throw new KeyFileError('Cannot create /k to keep the key in: read-only file system');
        },
        save: () => undefined,
      },
    });
    expect(await sentence(register(LINK, run.ports))).toContain('read-only file system');
    expect(run.pairs).toEqual([]);
  });
});
