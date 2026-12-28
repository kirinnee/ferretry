/**
 * First contact, through the production path: Connections' pairing walk (`app/pairing/walk.ts`) handed to the shell's
 * own `pair` port (`pairOverCarriers` → `pairOnLeg` → the shell's sealed session), against the REAL kernel session
 * layer and its pair mode. Only the network (`BrowserNetwork`) and the timers are scripted.
 */
import { describe, expect, test } from 'bun:test';
import {
  type PairDirectInput,
  type PairedDaemon,
  PairingOutcomeUnknownError,
  RELAY_CLOSE_CODES,
  type RelayCrypto,
  RelayPairingRefusedError,
  toBase64Url,
} from '@ferretry/app';
import { pairOverCarriers, WebCryptoRelayCrypto } from '@ferretry/app/testing';
import { daemonCarriers } from '../../../app/carriers/router.ts';
import { AmbiguousPairingError, pairingCandidates, pairingWalk } from '../../../app/pairing/walk.ts';
import { guarantee } from '../../support/guarantee.ts';
import { PairingUnreachableError } from '../../../app/pairing/unreachable.ts';
import { BrowserNetwork, HandTimers, type ScriptedHost } from '../../support/browser-network.ts';
import { impostorDaemon, type KernelFixture, kernelFixture } from '../../support/kernel-session.ts';

const shellCrypto = new WebCryptoRelayCrypto();
const DIRECT = 'https://laptop.example.test';
const RELAY = 'https://relay.example';
const CODE = 'K7Q2-M9XW';

async function pairingInput(
  daemonId: string,
  address = DIRECT,
  save: PairDirectInput['key']['save'] = () => Promise.resolve(),
): Promise<PairDirectInput> {
  const minted = await shellCrypto.generateDeviceKey();
  return {
    address,
    daemonId,
    code: CODE,
    key: {
      deviceName: 'phone',
      publicKey: toBase64Url(minted.publicKeySpki),
      key: shellCrypto.deviceKeyHandle(minted.privateKey),
      save,
    },
  };
}

interface Run {
  readonly fx: KernelFixture;
  readonly network: BrowserNetwork;
  readonly timers: HandTimers;
  readonly pair: (input: PairDirectInput) => ReturnType<ReturnType<typeof pairOverCarriers>>;
}

/** `hosted`: the discovered rendezvous, or `null` for a document whose directory advertised none. */
async function walkOver(
  hosts: Record<string, ScriptedHost>,
  hosted: string | null = RELAY,
  crypto: RelayCrypto = shellCrypto,
): Promise<Run> {
  const fx = await kernelFixture();
  const network = new BrowserNetwork(fx, hosts);
  const timers = new HandTimers();
  const walk = pairingWalk({
    openSocket: network.openSocket,
    after: timers.after,
    hostedRelay: async () => hosted ?? undefined,
  });
  const noDirect = () => {
    throw new Error('the shell’s own direct dial is not used once Connections registered a walk');
  };
  return { fx, network, timers, pair: pairOverCarriers(crypto, noDirect, timers.after, () => walk) };
}

const hostOf = (url: string): string => new URL(url).host;

/** The browser's crypto, counting every key derivation, seal and signature it performs (R570). */
function countingCrypto(): { readonly crypto: RelayCrypto; readonly calls: Record<string, number> } {
  const calls: Record<string, number> = { deriveSharedSecret: 0, deriveKey: 0, seal: 0, signEd25519: 0 };
  const crypto = new Proxy(shellCrypto, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (typeof name !== 'string' || !(name in calls) || typeof value !== 'function') {
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (...args: unknown[]) => {
        calls[name] = (calls[name] ?? 0) + 1;
        return (value as (...given: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { crypto, calls };
}
const bytesContain = (frames: readonly Uint8Array[], text: string): boolean =>
  frames.some(frame => new TextDecoder().decode(frame).includes(text));

describe('the daemon is proved before anything is sent', () => {
  guarantee(
    ['P24', 'R570', 'P135'],
    'a daemon whose signed hello does not hash to the QR-pinned fingerprint is refused before any key, proof or code, on every leg',
    async () => {
      // Arrange — both legs reach a HOSTILE daemon: it claims the pinned fingerprint and answers with a daemon hello
      // properly signed by its OWN identity, so only the browser's own pin check stands between it and the code.
      const impostor = await impostorDaemon();
      const counting = countingCrypto();
      const run = await walkOver(
        {
          [hostOf(DIRECT)]: { kind: 'impostor', answer: impostor.answer },
          [hostOf(RELAY)]: { kind: 'impostor', answer: impostor.answer },
        },
        RELAY,
        counting.crypto,
      );
      const input = await pairingInput(run.fx.daemonId);

      // Act
      const failure = await run.pair(input).catch((error: unknown) => error);

      // Assert — the walk tried both legs and refused to key either: each leg carried exactly one frame (the client
      // hello), no sealed record (no pair record, so no code and no device proof), and no shared secret or session key
      // was derived, nothing sealed and nothing signed by this browser.
      expect(failure).toBeInstanceOf(PairingUnreachableError);
      expect(run.network.dialled.map(url => new URL(url).host)).toEqual([hostOf(DIRECT), hostOf(RELAY)]);
      for (const host of [hostOf(DIRECT), hostOf(RELAY)]) {
        expect(run.network.sent.get(host)).toHaveLength(1);
        expect(run.network.records(host)).toEqual([]);
        expect(bytesContain(run.network.sent.get(host) ?? [], CODE)).toBe(false);
        expect(bytesContain(run.network.sent.get(host) ?? [], input.key.publicKey)).toBe(false);
      }
      expect(counting.calls).toEqual({ deriveSharedSecret: 0, deriveKey: 0, seal: 0, signEd25519: 0 });
      expect(run.fx.pair.attempts).toEqual([]);
      run.fx.layer.close();
    },
  );

  test('P24 the pinned daemon is redeemed over its own address and answers which carrier carried it', async () => {
    const run = await walkOver({ [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct' } });
    const paired = await run.pair(await pairingInput(run.fx.daemonId));
    expect(paired).toMatchObject({ kind: 'paired', via: { kind: 'direct', address: DIRECT } });
    expect(run.fx.pair.attempts).toHaveLength(1);
    expect(run.network.dialled).toHaveLength(1);
    run.fx.layer.close();
  });
});

describe('the walk', () => {
  guarantee(
    ['R582', 'R633'],
    'redemption walks direct first, always, then the one discovered rendezvous — never a tunnel or WebRTC',
    async () => {
      const run = await walkOver({
        [hostOf(DIRECT)]: { kind: 'dead' },
        [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
      });
      const paired = await run.pair(await pairingInput(run.fx.daemonId));
      expect(paired.via).toEqual({ kind: 'relay', address: RELAY });
      expect(run.network.dialled.map(url => new URL(url).origin)).toEqual([
        'wss://laptop.example.test',
        'wss://relay.example',
      ]);
      // The candidate list is the same whatever anybody chose: no preference is consulted, no third kind exists.
      expect(pairingCandidates({ address: DIRECT, daemonId: run.fx.daemonId }, RELAY).map(c => c.kind)).toEqual([
        'direct',
        'relay',
      ]);
      run.fx.layer.close();
    },
  );

  test('P23 P53 a phone that cannot dial the daemon still pairs: its own address first, then the one discovered rendezvous', async () => {
    // Arrange — the daemon's address is dead from here (a private address from cellular); the rendezvous carries.
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'dead' },
      [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
    });

    // Act
    const paired = await run.pair(await pairingInput(run.fx.daemonId));

    // Assert — the pre-auth session opened on the daemon's own address FIRST (P23), failed at transport, and the
    // rendezvous this build discovered carried the one redemption the daemon then redeemed (P53).
    expect(run.network.dialled.map(url => new URL(url).host)).toEqual([hostOf(DIRECT), hostOf(RELAY)]);
    expect(paired).toMatchObject({ kind: 'paired', via: { kind: 'relay', address: RELAY } });
    expect(run.fx.pair.attempts).toHaveLength(1);
    expect(String(run.fx.pair.attempts[0]?.carrier)).toBe('relay');
    run.fx.layer.close();
  });

  test('P78 the discovered rendezvous serves one redemption and is stored nowhere: the walk keeps no memory of it', async () => {
    // Arrange
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'dead' },
      [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
    });

    // Act — one relay-leg pairing.
    const paired = await run.pair(await pairingInput(run.fx.daemonId));

    // Assert — the outcome names the rendezvous once, as the leg that carried it (`via`), and nowhere else; what a
    // device keeps is `carriers`, so a record built from it navigates by the daemon's published set and, with none
    // published, by the address it was paired at — never by the rendezvous that happened to serve first contact.
    const { via, ...kept } = paired;
    expect(via).toEqual({ kind: 'relay', address: RELAY });
    expect(JSON.stringify(kept)).not.toContain(hostOf(RELAY));
    const record: PairedDaemon = {
      daemon: run.fx.daemonId,
      machine: 'laptop',
      deviceId: 'fy_device_id_new',
      address: DIRECT,
      carriers: [],
      pairedAt: 1,
      lastSelectedAt: 1,
    };
    expect(daemonCarriers(record)).toEqual([{ kind: 'direct', daemonUrl: DIRECT }]);
    // And the walk itself remembers nothing: a later pairing in a document whose directory advertised no rendezvous
    // dials the daemon's own address alone.
    const later = await walkOver({ [hostOf(DIRECT)]: { kind: 'dead' } }, null);
    await later.pair(await pairingInput(later.fx.daemonId)).catch(() => undefined);
    expect(later.network.dialled.map(url => new URL(url).host)).toEqual([hostOf(DIRECT)]);
    run.fx.layer.close();
    later.fx.layer.close();
  });

  test('R204 a rendezvous the directory diverged from fails closed 4404: the pin keeps the code, the key and the payload at home', async () => {
    // Arrange — the daemon's own address is dead and the discovered rendezvous holds no slot for this fingerprint.
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'dead' },
      [hostOf(RELAY)]: { kind: 'absent', code: 4404 },
    });
    const input = await pairingInput(run.fx.daemonId);

    // Act
    const failure = await run.pair(input).catch((error: unknown) => error);

    // Assert — a transport failure naming the 4404 on the relay leg, and not one byte of the code, the device key or
    // a pairing payload went anywhere: the daemon was never proved, so nothing was sent.
    expect(failure).toBeInstanceOf(PairingUnreachableError);
    expect((failure as PairingUnreachableError).legs).toContainEqual({ kind: 'relay', address: RELAY, code: 4404 });
    for (const host of [hostOf(DIRECT), hostOf(RELAY)]) {
      expect(run.network.records(host)).toEqual([]);
      expect(bytesContain(run.network.sent.get(host) ?? [], CODE)).toBe(false);
      expect(bytesContain(run.network.sent.get(host) ?? [], input.key.publicKey)).toBe(false);
    }
    expect(run.fx.pair.attempts).toEqual([]);
    run.fx.layer.close();
  });

  test('R582 a direct address that answers nothing is given up at its deadline and the rendezvous is tried', async () => {
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'silent' },
      [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
    });
    const pending = run.pair(await pairingInput(run.fx.daemonId));
    await new Promise(resolve => setTimeout(resolve, 5));
    run.timers.fire(4_000);
    expect((await pending).via.kind).toBe('relay');
    run.fx.layer.close();
  });

  test('R582 a fingerprint this protocol cannot address gets no carrier at all, not even the direct one', () => {
    expect(pairingCandidates({ address: DIRECT, daemonId: 'not-a-fingerprint' }, RELAY)).toEqual([]);
  });

  test('R582 a sealed refusal ends the walk: the same code is never carried to the next carrier', async () => {
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct' },
      [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
    });
    run.fx.pair.redeem = async attempt => {
      run.fx.pair.attempts.push(attempt);
      return 'refused';
    };
    const failure = await run.pair(await pairingInput(run.fx.daemonId)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RelayPairingRefusedError);
    expect(failure).not.toBeInstanceOf(AmbiguousPairingError);
    expect(run.network.dialled).toHaveLength(1);
    run.fx.layer.close();
  });
});

describe('the device key is kept only when the pairing was answered', () => {
  test('P28 a walk that carries the pairing on the direct leg saves the key once, after the walk', async () => {
    const run = await walkOver({ [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct' } });
    const saved: string[] = [];
    const input = await pairingInput(run.fx.daemonId, DIRECT, async () => {
      saved.push('saved');
    });
    const paired = await run.pair(input);
    expect(paired.via.kind).toBe('direct');
    expect(saved).toEqual(['saved']);
    run.fx.layer.close();
  });

  test('P28 a walk that carries the pairing on the relay leg saves the key once', async () => {
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'dead' },
      [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
    });
    const saved: string[] = [];
    const input = await pairingInput(run.fx.daemonId, DIRECT, async () => {
      saved.push('saved');
    });
    const paired = await run.pair(input);
    expect(paired.via.kind).toBe('relay');
    expect(saved).toEqual(['saved']);
    run.fx.layer.close();
  });

  test('P28 a refused outcome saves nothing', async () => {
    const run = await walkOver({ [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct' } });
    run.fx.pair.redeem = async attempt => {
      run.fx.pair.attempts.push(attempt);
      return 'refused';
    };
    const saved: string[] = [];
    const input = await pairingInput(run.fx.daemonId, DIRECT, async () => {
      saved.push('saved');
    });
    const failure = await run.pair(input).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RelayPairingRefusedError);
    expect(saved).toEqual([]);
    run.fx.layer.close();
  });

  test('P28 an unknown outcome (the session ended before the answer) saves nothing', async () => {
    const run = await walkOver({ [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct', dropAfterFrames: 2 } }, null);
    const saved: string[] = [];
    const input = await pairingInput(run.fx.daemonId, DIRECT, async () => {
      saved.push('saved');
    });
    const failure = await run.pair(input).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PairingOutcomeUnknownError);
    expect(saved).toEqual([]);
    run.fx.layer.close();
  });

  test('P28 a save that throws rejects the pairing and never dials another leg', async () => {
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct' },
      [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
    });
    const input = await pairingInput(run.fx.daemonId, DIRECT, async () => {
      throw new Error('storage refused');
    });
    const failure = await run.pair(input).catch((error: unknown) => error);
    expect((failure as Error).message).toBe('storage refused');
    expect(run.network.dialled).toHaveLength(1);
    expect(run.fx.pair.attempts).toHaveLength(1);
    run.fx.layer.close();
  });
});

describe('what a failed pairing says', () => {
  test('P29 a code sent and unanswered is said plainly; a later refusal warns a device may have been paired', async () => {
    // Direct carries the hello and the pair record, then drops; the relay then refuses the (spent) code.
    const run = await walkOver({
      [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct', dropAfterFrames: 2 },
      [hostOf(RELAY)]: { kind: 'carries', carrier: 'relay' },
    });
    run.fx.pair.redeem = async attempt => {
      run.fx.pair.attempts.push(attempt);
      return 'refused';
    };
    const failure = await run.pair(await pairingInput(run.fx.daemonId)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AmbiguousPairingError);
    expect(failure).toBeInstanceOf(RelayPairingRefusedError);
    expect((failure as Error).message).toContain('Check the daemon for a device you do not recognise');
    run.fx.layer.close();
  });

  test('P29 with no later answer at all, the unanswered attempt is reported as exactly that', async () => {
    const run = await walkOver({ [hostOf(DIRECT)]: { kind: 'carries', carrier: 'direct', dropAfterFrames: 2 } }, null);
    const failure = await run.pair(await pairingInput(run.fx.daemonId)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PairingOutcomeUnknownError);
    expect((failure as Error).message).toBe(
      'the pairing code reached the daemon, but the session ended before its answer arrived',
    );
    run.fx.layer.close();
  });

  const failureOf = async (
    sockets: Parameters<typeof walkOver>[0],
    hosted: string | null,
    address?: string,
  ): Promise<string> => {
    const run = await walkOver(sockets, hosted);
    const failure = await run.pair(await pairingInput(run.fx.daemonId, address)).catch((error: unknown) => error);
    run.fx.layer.close();
    expect(failure).toBeInstanceOf(PairingUnreachableError);
    return (failure as Error).message;
  };

  const TUNNEL = 'http://127.0.0.1:7617';
  const TUNNEL_HOST = '127.0.0.1:7617';
  const fixList = (message: string): readonly string[] => message.split('\n').filter(line => /^\d+\. /.test(line));

  test('P30 an SSH tunnel to loopback with the relay saying the machine is not connected: what was tried, then the likely fixes', async () => {
    const message = await failureOf(
      { [TUNNEL_HOST]: { kind: 'dead' }, [hostOf(RELAY)]: { kind: 'absent', code: 4404 } },
      RELAY,
      TUNNEL,
    );
    const lines = message.split('\n');
    // What was tried, in order, one short sentence each.
    expect(lines[0]).toBe(
      'First, directly at 127.0.0.1:7617: no answer. 127.0.0.1 only works on that machine itself, or through an SSH tunnel from this computer.',
    );
    expect(lines[1]).toBe(
      "Then Ferretry's relay (relay.example) answered, but the machine is not connected to it, so it could not carry the pairing.",
    );
    // The loopback address is not the verdict.
    expect(message).not.toContain('"this computer itself"');
    expect(message).not.toContain('can never reach');
    expect(lines[2]).toBe('Most likely fix:');
    const fixes = fixList(message);
    expect(fixes).toHaveLength(4);
    expect(fixes[0]).toContain('If you use an SSH tunnel: check it is still running');
    expect(fixes[0]).toContain('"Could not request local forwarding"');
    expect(fixes[1]).toContain('same browser, on the same computer as the tunnel');
    expect(fixes[2]).toContain('Chrome asked about local network access, allow it');
    // The link carries no relay state, so it is "may be", never a fact.
    expect(fixes[3]).toContain(
      'Ferretry may not be running on that machine, or its relay may be switched off there. Pairing from another device needs it running with the relay on (or an SSH tunnel).',
    );
    expect(fixes.map(fix => fix.slice(0, 2))).toEqual(['1.', '2.', '3.', '4.']);
  });

  test('P30 loopback with no relay discovered says the relay was never tried, and does not blame the relay', async () => {
    const message = await failureOf({ [TUNNEL_HOST]: { kind: 'dead' } }, null, TUNNEL);
    expect(message).toContain('First, directly at 127.0.0.1:7617: no answer.');
    expect(message).toContain('There was no relay to fall back to');
    expect(message).not.toContain('switched off');
    expect(fixList(message)).toHaveLength(3);
    expect(message).not.toContain('"this computer itself"');
  });

  test('P30 a direct failure at a non-loopback address does not talk about a tunnel', async () => {
    const message = await failureOf({ [hostOf(DIRECT)]: { kind: 'dead' } }, null);
    expect(message).toContain('First, directly at laptop.example.test: no answer. The machine may be asleep');
    expect(message).toContain('There was no relay to fall back to');
    expect(message).not.toContain('SSH tunnel');
    expect(fixList(message)).toEqual([
      '1. Check the machine is awake and on a network this device can reach.',
      '2. If Chrome asked about local network access, allow it.',
    ]);
  });

  test('P30 a relay that is switched off at the relay says that, and adds no machine-side relay advice', async () => {
    const message = await failureOf(
      {
        [hostOf(DIRECT)]: { kind: 'dead' },
        [hostOf(RELAY)]: { kind: 'absent', code: RELAY_CLOSE_CODES.hostedDisabled },
      },
      RELAY,
    );
    expect(message).toContain("Then Ferretry's relay (relay.example) is switched off right now");
    expect(message).not.toContain('may be switched off on that machine');
    expect(fixList(message)).toHaveLength(2);
  });

  test('a relay with no place left for this machine says to close a page; one that is only busy says to wait', async () => {
    const said = (reason: string) =>
      failureOf({ [hostOf(DIRECT)]: { kind: 'dead' }, [hostOf(RELAY)]: { kind: 'absent', code: 4429, reason } }, RELAY);
    expect(await said('session limit reached')).toBe(
      'Too many pages of this machine are open. Close Ferretry on another device, then try the same link again.',
    );
    expect(await said('too many connections')).toContain('is busy right now. Wait a minute and try again.');
  });

  test('P31 failure sentences name a host and port only — never a path, so the fingerprint stays out', async () => {
    const run = await walkOver(
      { [hostOf(DIRECT)]: { kind: 'dead' }, [hostOf(RELAY)]: { kind: 'absent', code: 4429 } },
      RELAY,
    );
    const failure = await run.pair(await pairingInput(run.fx.daemonId)).catch((error: unknown) => error);
    const sentence = (failure as Error).message;
    expect(sentence).toContain('laptop.example.test');
    expect(sentence).toContain('relay.example');
    expect(sentence).not.toContain(run.fx.daemonId);
    expect(sentence).not.toContain('/v1/rendezvous');
    expect(sentence).not.toContain(CODE);
    run.fx.layer.close();
  });
});
