import type { Enrolled, HostEnroller } from '@ferretry/core-gate/contract';
import { describe, it } from 'bun:test';
import { HOSTED_APP_ORIGIN, type DeviceForm } from '../../../../contract/index.ts';
import should from 'should';
import type { GrantAuditEntry } from '../../../../daemon/lib/grants/types.ts';
import {
  AuditedPairingService,
  type DeviceConnectionRevoker,
  LiveDeviceConnections,
  type PairingCryptography,
  type PairingDeviceRecord,
  PairingDeviceRegistry,
  type PairingDeviceStore,
  type PairingGrant,
  type PairingGrantObserver,
  PAIRING_GRANTS_PER_HOUR,
  PAIRING_MAX_DEVICES,
  PairingRateLimiter,
  PairingService,
  type PairingReachDecision,
  PushNewDeviceAlert,
} from '../../../../daemon/lib/pairing/index.ts';
import { toBase64Url } from '../../../../daemon/lib/proof/binary.ts';
import {
  type Advertisement,
  type CapabilityGrants,
  type DaemonCarrier,
  type DaemonId,
  FULL_DEVICE_GRANTS,
  invitationRedeemableByAnotherDevice,
  LIMITED_DEVICE_GRANTS,
  NO_DEVICE_GRANTS,
  type PairingCode,
  type PairingId,
  pairingMintOutcome,
} from '../../../../daemon/lib/wire.ts';

/** An Ed25519 SPKI: the fixed DER prefix and 32 key bytes. The service checks the shape; the session checks the key. */
const DEVICE_KEY = toBase64Url(
  new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00, ...new Array(32).fill(5)]),
);
const SECOND_DEVICE_KEY = toBase64Url(
  new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00, ...new Array(32).fill(6)]),
);

class RecordingAudit {
  readonly entries: GrantAuditEntry[] = [];

  constructor(
    private readonly onRecord?: () => void,
    private readonly failure?: Error,
  ) {}

  async record(entry: GrantAuditEntry): Promise<void> {
    this.onRecord?.();
    if (this.failure !== undefined) throw this.failure;
    this.entries.push(entry);
  }
}

interface AttemptShape {
  readonly code?: string;
  readonly deviceName?: string;
}

/**
 * A redemption that arrived on this daemon's own listener, as the session layer presents one.
 *
 * `proven` is the session's verdict on the record's proof; every case that is not about the proof
 * passes a proven key, and the cases that are say so.
 */
function redeemDirect(
  service: Pick<PairingService, 'redeemInSession'>,
  attempt: AttemptShape | undefined,
  peer: string,
  options: { readonly proven?: boolean; readonly deviceKey?: string } = {},
) {
  return service.redeemInSession(
    {
      code: attempt?.code ?? '',
      deviceName: attempt?.deviceName ?? '',
      deviceKey: options.deviceKey ?? DEVICE_KEY,
      prove: async () => options.proven ?? true,
    },
    { kind: 'direct', rateLimitKey: peer },
  );
}

/** The same redemption arriving over a rendezvous, which spends the relay budget instead. */
function redeemRelayed(
  service: Pick<PairingService, 'redeemInSession'>,
  attempt: AttemptShape,
  options: { readonly proven?: boolean; readonly deviceKey?: string } = {},
) {
  return service.redeemInSession(
    {
      code: attempt.code ?? '',
      deviceName: attempt.deviceName ?? '',
      deviceKey: options.deviceKey ?? DEVICE_KEY,
      prove: async () => options.proven ?? true,
    },
    { kind: 'relay' },
  );
}

const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}` as DaemonId;
const PAIRING_ID = `fy_pair_${'b'.repeat(22)}` as PairingId;
const SECOND_PAIRING_ID = `fy_pair_${'c'.repeat(22)}` as PairingId;
const CODE = '7F3K-Q2ND' as PairingCode;
const SECOND_CODE = '6E2J-P3MC' as PairingCode;
const FIRST_DEVICE_ID = `fy_device_id_${'1'.padStart(22, 'a')}`;
const SECOND_DEVICE_ID = `fy_device_id_${'2'.padStart(22, 'a')}`;

/**
 * A REAL published set, and non-empty on purpose.
 *
 * An empty set would assert little: "the daemon's carriers reached the device" and "nothing was published" read
 * alike in a response. Two entries of both kinds is the smallest set that
 * cannot be produced by accident.
 */
const CARRIERS: readonly DaemonCarrier[] = [
  { kind: 'direct', url: 'https://workstation.example.test' },
  { kind: 'relay', url: 'wss://rendezvous.example.test/fy' },
];

class FakeClock {
  nowMs = Date.parse('2026-08-03T12:00:00.000Z');
  now = (): number => this.nowMs;
}

class FakeCryptography implements PairingCryptography {
  readonly codes = [CODE, SECOND_CODE];
  readonly pairingIds = [PAIRING_ID, SECOND_PAIRING_ID];
  deviceIds = 0;

  pairingCode(): string {
    return this.codes.shift() ?? SECOND_CODE;
  }

  pairingId(): string {
    return this.pairingIds.shift() ?? SECOND_PAIRING_ID;
  }

  /**
   * A REALISTIC id, because the protocol's device projection parses it.
   *
   * `device-1` would exercise the state machine perfectly well and then fail the moment a record was
   * projected for the wire — the boundary that keeps a digest off the wire also insists on the id
   * shape, and a fixture that cannot cross it proves nothing about the surface it is standing in for.
   */
  deviceId(): string {
    this.deviceIds += 1;
    return `fy_device_id_${String(this.deviceIds).padStart(22, 'a')}`;
  }
}

class RecordingDevices implements PairingDeviceStore {
  records: PairingDeviceRecord[] = [];
  failure: Error | undefined;

  async add(record: PairingDeviceRecord): Promise<void> {
    if (this.failure !== undefined) throw this.failure;
    this.records.push(record);
  }

  async list(): Promise<readonly PairingDeviceRecord[]> {
    return this.records;
  }

  async remove(id: string): Promise<boolean> {
    if (this.failure !== undefined) throw this.failure;
    const remaining = this.records.filter(record => record.id !== id);
    if (remaining.length === this.records.length) return false;
    this.records = remaining;
    return true;
  }

  readonly touched: { readonly id: string; readonly lastSeenAt: string }[] = [];
  touchFailure: Error | undefined;

  /** Holds every write until released, so a case can land something else while one is in flight. */
  touchGate: Promise<void> | undefined;

  async touch(id: string, lastSeenAt: string): Promise<void> {
    this.touched.push({ id, lastSeenAt });
    if (this.touchGate !== undefined) await this.touchGate;
    if (this.touchFailure !== undefined) throw this.touchFailure;
    this.records = this.records.map(record => (record.id === id ? { ...record, lastSeenAt } : record));
  }

  readonly rotated: { readonly id: string; readonly publicKey: string; readonly keyRotatedAt: string }[] = [];
  rotateResult = true;
  rotateFailure: Error | undefined;

  async rotateKey(id: string, publicKey: string, keyRotatedAt: string): Promise<boolean> {
    if (this.rotateFailure !== undefined) throw this.rotateFailure;
    if (!this.rotateResult) return false;
    this.rotated.push({ id, publicKey, keyRotatedAt });
    this.records = this.records.map(record => (record.id === id ? { ...record, publicKey, keyRotatedAt } : record));
    return true;
  }

  /** Held so a case can make the write wait, and race it against a sighting. */
  grantWrite: Promise<void> = Promise.resolve();

  async change(
    id: string,
    make: (
      current: PairingDeviceRecord,
      of: (id: string) => PairingDeviceRecord | undefined,
    ) => PairingDeviceRecord | undefined,
  ): Promise<{ readonly before: PairingDeviceRecord; readonly after: PairingDeviceRecord } | undefined> {
    if (this.failure !== undefined) throw this.failure;
    await this.grantWrite;
    const before = this.records.find(record => record.id === id);
    if (before === undefined) return undefined;
    const after = make(before, other => this.records.find(record => record.id === other));
    if (after === undefined) return { before, after: before };
    this.records = this.records.map(record => (record.id === id ? after : record));
    return { before, after };
  }
}

/**
 * Something else that is keyed by a device, recording what it was asked to forget.
 *
 * A push enrolment is the first real one. What matters here is only the seam: revocation has to reach
 * every owner of per-device state, in the right order, and a fake that records is the only way to prove
 * the order rather than the intention.
 */
class RecordingDeviceState {
  readonly forgotten: string[] = [];

  constructor(private readonly failure?: Error) {}

  async forgetDevice(deviceId: string): Promise<number> {
    this.forgotten.push(deviceId);
    if (this.failure !== undefined) throw this.failure;
    return 1;
  }
}

/** What the old setters did: a change that does not depend on the state it finds. */
const setUnlock = async (service: PairingService, id: string, form: DeviceForm, unlock: boolean): Promise<boolean> =>
  (await service.changeDeviceUnlock(id, () => ({ form, unlock }))) !== undefined;
const setGrants = async (service: PairingService, id: string, grants: CapabilityGrants): Promise<boolean> =>
  (await service.changeDeviceGrants(id, () => grants)) !== undefined;

function fixture(
  options: {
    readonly limiter?: PairingRateLimiter;
    readonly compare?: (left: string, right: string) => boolean;
    /** The decision this daemon was built with. Dialable unless a case is about the other two. */
    readonly advertisement?: Advertisement;
    /** The decision asked at EVERY mint, when a case is about the answer changing between two of them. */
    readonly reach?: () => PairingReachDecision;
    readonly deviceState?: readonly RecordingDeviceState[];
    readonly connections?: DeviceConnectionRevoker;
    readonly audit?: RecordingAudit;
    /** What this daemon resolved at boot, for a case about what a redemption hands out. */
    readonly carriers?: readonly DaemonCarrier[];
    /** The rendezvous the composition root proved a fresh device could discover, if any. */
    readonly discoveredRelayUrl?: string;
    /** The machine's idle period, when a case is about the setting rather than the default. */
    readonly idleExpiryDays?: () => number;
    /** How long one idle day is, when a case drives the period in seconds. */
    readonly idleDayMs?: number;
    /** The observer told once a grant is persisted, when a case is about what it is handed or what it may do. */
    /** How long a code lives, when a case proves the try-build lifetime (the production wiring never names one). */
    readonly codeTtlSeconds?: 120 | 7_200;
    readonly onGranted?: PairingGrantObserver;
    /** Gate's host registry, when a case redeems a `--host` code. */
    readonly hosts?: HostEnroller;
    /** Whether a device holds a live link, when a case is about a worker that stays connected. */
    readonly linked?: (deviceId: string) => boolean;
  } = {},
) {
  const clock = new FakeClock();
  const cryptography = new FakeCryptography();
  const devices = new RecordingDevices();
  const credentials = new PairingDeviceRegistry(DAEMON_ID);
  const service = new PairingService({
    daemonId: DAEMON_ID,
    daemonName: 'workstation',
    reach:
      options.reach ??
      (() => ({
        advertisement: options.advertisement ?? {
          kind: 'address',
          url: 'https://workstation.example.test',
          origin: 'operator',
        },
        ...(options.discoveredRelayUrl === undefined ? {} : { discoveredRelayUrl: options.discoveredRelayUrl }),
      })),
    carriers: { current: () => options.carriers ?? CARRIERS },
    clock,
    cryptography,
    devices,
    credentials,
    rateLimiter: options.limiter,
    compare: options.compare,
    deviceState: options.deviceState,
    ...(options.connections === undefined ? {} : { connections: options.connections }),
    ...(options.idleExpiryDays === undefined ? {} : { idleExpiryDays: options.idleExpiryDays }),
    ...(options.idleDayMs === undefined ? {} : { idleDayMs: options.idleDayMs }),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
    ...(options.codeTtlSeconds === undefined ? {} : { codeTtlSeconds: options.codeTtlSeconds }),
    ...(options.onGranted === undefined ? {} : { onGranted: options.onGranted }),
    ...(options.hosts === undefined ? {} : { hosts: options.hosts }),
    ...(options.linked === undefined ? {} : { linked: options.linked }),
  });
  const mint = () => service.mint();
  return { clock, cryptography, devices, credentials, service, mint };
}

describe('PairingService minting and status', () => {
  it('should mint the fixed-TTL code and daemon-owned fragment URL', async () => {
    const { service, mint } = fixture();

    const minted = mint();

    should(minted).deepEqual({
      pairingId: PAIRING_ID,
      code: CODE,
      ttlSeconds: 120,
      expiresAt: '2026-08-03T12:02:00.000Z',
      daemonId: DAEMON_ID,
      daemonName: 'workstation',
      daemonUrl: 'https://workstation.example.test/',
      // The ONE fragment form, and it names no rendezvous even though this daemon publishes one. A
      // device that cannot reach the address beside it still has somewhere to dial — the rendezvous
      // its own build discovers from the hosted directory — so the link does not have to carry one.
      pairUrl: `${HOSTED_APP_ORIGIN}/pair#v1;url=https%3A%2F%2Fworkstation.example.test%2F;code=7F3K-Q2ND;fp=fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
      // Who can redeem it travels WITH it. A link and no audience is the shape that put a QR of a
      // loopback address in front of a phone, and the protocol has no value for it any more.
      reach: 'any-device',
      // What a device redeeming it will hold: full access behind the unlock, unless minted `--limited`.
      grants: 'full',
      // What the device is, said by the minter; none said is a laptop (unlock on). Owner ruling 2026-12-17.
      form: 'laptop',
      kind: 'device',
    });
    should(service.status(PAIRING_ID)).deepEqual({
      pairingId: PAIRING_ID,
      status: 'pending',
      expiresAt: '2026-08-03T12:02:00.000Z',
    });
  });

  it('should forget the oldest observation once 128 minted codes are remembered', async () => {
    // Arrange — every mint gets a distinct id, so each one leaves its own observation behind
    const { cryptography, service } = fixture();
    let minted = 0;
    cryptography.pairingId = () => {
      minted += 1;
      return `fy_pair_${String(minted).padStart(22, 'd')}`;
    };
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `fy_pair_${String(index + 1).padStart(22, 'd')}` as PairingId);

    // Act
    for (let index = 0; index < 128; index += 1) service.mint();
    const beforeEviction = ids(128).map(id => service.status(id) !== undefined);
    service.mint();

    // Assert — the 129th mint pushes only the oldest out
    should(beforeEviction.every(Boolean)).be.true();
    should(service.status(ids(1)[0] as PairingId)).be.undefined();
    should(service.status(ids(2)[1] as PairingId)).not.be.undefined();
    should(service.status(ids(129)[128] as PairingId)?.status).equal('pending');
  });

  it('should disclose the discovered rendezvous and never a published one, whatever it publishes', async () => {
    // THE GAP, PINNED AS BEHAVIOUR. This used to read the FIRST published relay of any provenance,
    // which is wrong in exactly the case that matters: an operator's own rendezvous is published and
    // is NOT something a fresh phone can find, so disclosing it promised a first pairing that cannot
    // happen. Only the composition root knows which entry — if any — came from the hosted directory
    // advertisement, so only it may answer, and the published set stays untouched.
    const carriers: readonly DaemonCarrier[] = [
      { kind: 'direct', url: 'https://workstation.example.test' },
      { kind: 'relay', url: 'wss://self-hosted.example.test' },
      { kind: 'relay', url: 'wss://second.example.test' },
    ];
    const selfHosted = fixture({ carriers });

    const mintedWithoutDiscovery = selfHosted.mint();
    const redemption = await redeemRelayed(selfHosted.service, { code: CODE, deviceName: 'phone' });

    should(mintedWithoutDiscovery.discoveredRelayUrl).be.undefined();
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');
    // The set a device navigates by is unchanged — this narrowing touches disclosure, not publication.
    should(redemption.response.carriers).deepEqual(carriers);

    const discovered = fixture({ carriers, discoveredRelayUrl: 'wss://hosted.example.test/fy' });
    should(discovered.mint().discoveredRelayUrl).equal('wss://hosted.example.test/fy');
  });

  it('should mint the same fragment whether or not a rendezvous is discoverable', async () => {
    // BYTE-IDENTICAL, AND THAT IS THE POINT OF THE NARROWING. The disclosure is host-facing; the link
    // is the one every daemon has ever written, so no reader anywhere is asked to learn a new form.
    const expected = `${HOSTED_APP_ORIGIN}/pair#v1;url=https%3A%2F%2Fworkstation.example.test%2F;code=7F3K-Q2ND;fp=fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
    const direct = fixture({ carriers: [{ kind: 'direct', url: 'https://workstation.example.test' }] });
    const relayed = fixture({ discoveredRelayUrl: 'wss://hosted.example.test/fy' });

    const withoutRelay = direct.mint();
    const withRelay = relayed.mint();

    should(withoutRelay.pairUrl).equal(expected);
    should(withoutRelay.discoveredRelayUrl).be.undefined();
    should(withRelay.pairUrl).equal(expected);
    should(withRelay.pairUrl).not.containEql('relay');
  });

  it('should draw no QR for a loopback bind whose only rendezvous is self-hosted, and one when it is discovered', async () => {
    // The user-visible half of the same gap, read through the protocol's single narrowing so this
    // agrees with `fy pair` and the Add-a-device panel rather than re-deciding.
    const local: Advertisement = { kind: 'local-only', url: 'http://127.0.0.1:7431' };
    const selfHosted = fixture({ advertisement: local });
    const discovered = fixture({ advertisement: local, discoveredRelayUrl: 'wss://hosted.example.test/fy' });

    const withoutDiscovery = pairingMintOutcome(selfHosted.mint());
    const withDiscovery = pairingMintOutcome(discovered.mint());

    if (withoutDiscovery.kind !== 'invitation' || withDiscovery.kind !== 'invitation')
      throw new Error('expected two invitations');
    should(invitationRedeemableByAnotherDevice(withoutDiscovery)).be.false();
    should(invitationRedeemableByAnotherDevice(withDiscovery)).be.true();
  });

  it('should mint a link for a loopback advertisement and say only this machine can redeem it', async () => {
    // THE DEFAULT INSTALL. A loopback bind is not a misconfiguration and its code is not refused — a
    // browser on this machine pairs with it perfectly. What the response must carry is the audience,
    // so the surface drawing it knows not to offer it to a phone.
    const { mint } = fixture({ advertisement: { kind: 'local-only', url: 'http://127.0.0.1:7431' } });

    const minted = mint();

    should(minted).containDeep({ reach: 'local-only', daemonUrl: 'http://127.0.0.1:7431/' });
    should('refusal' in minted).be.false();
  });

  it('should mint the valid local-only link derived from a raw IPv6 loopback host', async () => {
    // The shared decision accepts operator host spellings, including raw IPv6. This crosses the next
    // boundary too: the service normalises the URL and the protocol verifies its fragment, so an
    // unbracketed authority cannot hide behind a kind-only decision test.
    // Connections decides the advertisement now; this is the one it reaches for a raw IPv6 loopback bind.
    const advertisement: Advertisement = { kind: 'local-only', url: 'http://[::1]:7431' };
    const { mint } = fixture({ advertisement });

    const minted = mint();

    should(minted).containDeep({ reach: 'local-only', daemonUrl: 'http://[::1]:7431/' });
    if (minted.pairUrl === undefined) throw new Error('a local-only advertisement must still mint its link');
    should(new URL(minted.pairUrl).hash).containEql(encodeURIComponent('http://[::1]:7431/'));
  });

  it('should mint a code with no link at all when there is no address to hand out', async () => {
    // A wildcard bind serves normally and has nothing to advertise. The CODE is still minted, because
    // somebody who points a browser at this machine themselves can still redeem it; only the link is
    // withheld, with the reason attached.
    const { service, mint } = fixture({ advertisement: { kind: 'none', refusal: 'wildcard-bind' } });

    const minted = mint();

    should(minted).containDeep({ code: CODE, refusal: 'wildcard-bind' });
    should('daemonUrl' in minted).be.false();
    should('pairUrl' in minted).be.false();
    should('reach' in minted).be.false();
    // The code is live: the mint is a real mint, not a refusal dressed as one.
    should(service.status(PAIRING_ID)).containDeep({ status: 'pending' });
  });

  it('should ask for the advertisement at every mint, so a fact that arrives after build still makes a link', async () => {
    // THE 5.0 PREVIEW BUG. The kernel binds after every plugin is built, so the first answer a build could get was
    // "no port". A service that kept that answer minted codes with no link for the life of the process.
    let decided: PairingReachDecision = { advertisement: { kind: 'none', refusal: 'no-port' } };
    const { mint } = fixture({ reach: () => decided });

    const before = mint();
    decided = {
      advertisement: { kind: 'local-only', url: 'http://127.0.0.1:7458' },
      discoveredRelayUrl: 'wss://hosted.example.test/fy',
    };
    const after = mint();

    should(before).containDeep({ refusal: 'no-port' });
    should('pairUrl' in before).be.false();
    should(after).containDeep({
      reach: 'local-only',
      daemonUrl: 'http://127.0.0.1:7458/',
      discoveredRelayUrl: 'wss://hosted.example.test/fy',
    });
    should('pairUrl' in after).be.true();
  });

  it('P91 should answer every caller identically, because the minter is not the redeemer', async () => {
    // THE TRAP. `ApiRequest.loopback` names who is MINTING, and the commonest case there is is
    // somebody standing at the machine minting a code to scan with their phone — minter local,
    // redeemer not. A mint that read the requester's carrier would call that address fine and re-ship
    // the dead QR, passing every test written on one machine. `mint()` takes no argument, and this is
    // the assertion that keeps it that way: two mints from one configuration agree on the audience.
    const { service, mint } = fixture({ advertisement: { kind: 'local-only', url: 'http://127.0.0.1:7431' } });

    const first = mint();
    const second = mint();

    should('reach' in first && first.reach).equal('local-only');
    should('reach' in second && second.reach).equal('local-only');
    should(service.mint.length).equal(0);
  });

  it('P95 should expire a superseded or timed-out mint and refuse an unknown status handle', async () => {
    const { clock, service, mint } = fixture();
    mint();
    mint();

    should(service.status(PAIRING_ID)?.status).equal('expired');
    clock.nowMs += 120_000;
    should(service.status(SECOND_PAIRING_ID)?.status).equal('expired');
    should(service.status(`fy_pair_${'z'.repeat(22)}` as PairingId)).be.undefined();
  });
});

describe('PairingService redemption', () => {
  it('P3 should atomically consume a code, persist only its public key, and acknowledge the bounded name', async () => {
    const { credentials, devices, service, mint } = fixture();
    mint();

    const result = await redeemDirect(service, { code: CODE, deviceName: '  Sam phone  ' }, '198.51.100.2');

    should(result.kind).equal('paired');
    if (result.kind !== 'paired') throw new Error('expected successful pairing');
    should(result.response).deepEqual({
      // An identity, not a credential: nothing in this answer can authenticate anybody.
      deviceId: FIRST_DEVICE_ID,
      daemonId: DAEMON_ID,
      daemonName: 'workstation',
      capabilities: ['daemon-api'],
      // EVERY WAY TO REACH THIS DAEMON, not just the one this device happened to pair over. A phone
      // that learned only the direct address has nothing to fall back to when it leaves the house, and
      // it cannot discover the rendezvous by itself — each end used to read its own build-time
      // directory and the two met by coincidence.
      carriers: CARRIERS,
      idleExpiryDays: 30,
    });
    should(devices.records).deepEqual([
      {
        id: FIRST_DEVICE_ID,
        daemonId: DAEMON_ID,
        name: 'Sam phone',
        platform: 'browser',
        createdAt: '2026-08-03T12:00:00.000Z',
        lastSeenAt: '2026-08-03T12:00:00.000Z',
        // How it arrived, so every other device can be told "over the relay" or "on the local network".
        pairedOver: 'direct',
        publicKey: DEVICE_KEY,
        // Full access behind the unlock (owner decision 2026-10-14): the default for a newly paired device.
        grants: FULL_DEVICE_GRANTS,
        // Said by the minter, never by the device: none said is a laptop, with the unlock on (owner ruling 2026-12-17).
        form: 'laptop',
        unlock: true,
      },
    ]);
    should(JSON.stringify(result.response)).not.containEql(DEVICE_KEY);
    should(credentials.get(FIRST_DEVICE_ID)?.publicKey).equal(DEVICE_KEY);
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
    should(service.status(PAIRING_ID)).deepEqual({
      pairingId: PAIRING_ID,
      status: 'redeemed',
      expiresAt: '2026-08-03T12:02:00.000Z',
      redeemedAt: '2026-08-03T12:00:00.000Z',
      deviceName: 'Sam phone',
    });
  });

  it('P34 should publish the carrier set it was given rather than deriving one from its advertisement', async () => {
    // THE SHORTCUT THIS FORBIDS. The service already holds a dialable address, so "publish a direct
    // carrier for it" looks free — and it is wrong twice over: the advertisement is one address while
    // the carrier set is every address, and the rendezvous half cannot be derived from an
    // advertisement at all. The set is resolved once, at boot, by the owner of that question; this
    // service is a courier. So the two facts are deliberately in disagreement here, and the response
    // must carry the set.
    // Arrange
    const resolved: readonly DaemonCarrier[] = [{ kind: 'relay', url: 'wss://elsewhere.example.test/fy' }];
    const { service, mint } = fixture({ carriers: resolved });
    mint();

    // Act
    const result = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, '198.51.100.9');

    // Assert
    if (result.kind !== 'paired') throw new Error('expected successful pairing');
    should(result.response.carriers).deepEqual(resolved);
    should(JSON.stringify(result.response.carriers)).not.containEql('workstation.example.test');
  });

  it('should refuse a carrier set the wire would reject BEFORE anything can be paired', async () => {
    // THE HALF-STATE THIS CLOSES. The response is parsed LAST, after the code is burned, the device row
    // is written and the credential is live — and `PublishedCarriersSchema` throws rather than dropping.
    // So a set the wire refuses used to turn one redemption into a generic 500 with the code spent, a
    // device persisted and no token delivered to anybody: nothing the operator or the phone can repair,
    // reached by a configuration mistake rather than by an attack. Construction is where it belongs.
    // Arrange — a URL the type permits and `DaemonOriginSchema` does not: a credential in an address.
    const devices = new RecordingDevices();
    const credentials = new PairingDeviceRegistry(DAEMON_ID);
    const build = () =>
      new PairingService({
        daemonId: DAEMON_ID,
        daemonName: 'workstation',
        reach: () => ({
          advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
        }),
        carriers: { current: () => [{ kind: 'direct', url: 'https://operator:hunter2@workstation.example.test' }] },
        clock: new FakeClock(),
        cryptography: new FakeCryptography(),
        devices,
        credentials,
      });

    // Act / Assert — it throws where a boot can report it, not where a request would, and it throws
    // about the CARRIER: a bare `.throw()` here would pass on any unrelated construction failure.
    should(build).throw(/daemon address may not carry credentials/u);
    // And nothing was mutated on the way: no device row, no live credential, no code to spend.
    should(devices.records).be.empty();
    should(credentials.all()).be.empty();
  });

  it('should refuse more carriers than the wire will carry, at construction', async () => {
    // The ceiling is the wire's (`MAX_PUBLISHED_CARRIERS`), and it exists because every entry is an
    // address some browser dials in turn — an unbounded list is an unbounded walk. A daemon that only
    // discovered the ceiling while answering a redemption would fail the one request that cannot be
    // retried.
    // Arrange
    const tooMany: readonly DaemonCarrier[] = Array.from({ length: 9 }, (_, index) => ({
      kind: 'relay' as const,
      url: `wss://rendezvous-${String(index)}.example.test/fy`,
    }));

    // Act / Assert
    should(() => fixture({ carriers: tooMany })).throw(/expected array to have <=8 items/u);
  });

  it('should keep publishing after construction accepted the set, rather than re-checking per redemption', async () => {
    // The check is a BOOT check, so it must not have become a per-request one: two redemptions from one
    // service both publish, and the second does not pay for the first's validation or fail on it.
    // Arrange
    const { service, mint } = fixture();

    // Act
    mint();
    const first = await redeemDirect(service, { code: CODE, deviceName: 'first' }, '198.51.100.3');
    mint();
    const second = await redeemDirect(service, { code: SECOND_CODE, deviceName: 'second' }, '198.51.100.4');

    // Assert
    if (first.kind !== 'paired' || second.kind !== 'paired') throw new Error('expected two pairings');
    should([first.response.carriers, second.response.carriers]).deepEqual([CARRIERS, CARRIERS]);
  });

  it('P2 should give wrong, malformed, expired, and already-consumed codes the same refusal', async () => {
    const wrong = fixture();
    wrong.mint();
    const malformed = fixture();
    malformed.mint();
    const expired = fixture();
    expired.mint();
    expired.clock.nowMs += 120_000;
    const consumed = fixture();
    consumed.mint();
    await redeemDirect(consumed.service, { code: CODE, deviceName: 'phone' }, 'one');

    const refusals = await Promise.all([
      redeemDirect(wrong.service, { code: SECOND_CODE, deviceName: 'phone' }, 'one'),
      redeemDirect(malformed.service, { code: 'not-a-code', deviceName: 'phone' }, 'one'),
      redeemDirect(expired.service, { code: CODE, deviceName: 'phone' }, 'one'),
      redeemDirect(consumed.service, { code: CODE, deviceName: 'phone' }, 'two'),
    ]);

    should(refusals).deepEqual([{ kind: 'refused' }, { kind: 'refused' }, { kind: 'refused' }, { kind: 'refused' }]);
  });

  it('P92 should kill the code after five failed attempts so the sixth cannot redeem it', async () => {
    const { devices, service, mint } = fixture();
    mint();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      should((await redeemDirect(service, { code: SECOND_CODE, deviceName: 'phone' }, `peer-${attempt}`)).kind).equal(
        'refused',
      );
    }
    const sixth = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-six');

    should(sixth).deepEqual({ kind: 'refused' });
    should(devices.records).be.empty();
    should(service.status(PAIRING_ID)?.status).equal('expired');
  });

  it('R588 should not let malformed uploads spend the daemon-wide code-guess budget', async () => {
    const { service, mint } = fixture();
    mint();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      should((await redeemDirect(service, undefined, `garbage-peer-${attempt}`)).kind).equal('refused');
    }
    const legitimate = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'legitimate-peer');

    should(legitimate.kind).equal('paired');
  });

  it('R579 should allow only one of two concurrent redemptions to cross the consume boundary', async () => {
    let release: (() => void) | undefined;
    const persisted = new Promise<void>(resolve => {
      release = resolve;
    });
    const base = fixture();
    const devices: PairingDeviceStore = {
      add: async () => await persisted,
      list: async () => [],
      remove: async () => false,
      touch: async () => undefined,
      rotateKey: async () => false,
      change: async () => undefined,
    };
    const service = new PairingService({
      daemonId: DAEMON_ID,
      daemonName: 'workstation',
      reach: () => ({
        advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
      }),
      carriers: { current: () => CARRIERS },
      clock: base.clock,
      cryptography: base.cryptography,
      devices,
      credentials: base.credentials,
    });
    service.mint();

    const first = redeemDirect(service, { code: CODE, deviceName: 'first' }, 'peer-one');
    const second = redeemDirect(service, { code: CODE, deviceName: 'second' }, 'peer-two');
    release?.();
    const results = await Promise.all([first, second]);

    should(results.map(result => result.kind).sort()).deepEqual(['paired', 'refused']);
  });

  it('P98 should grant at most ten redemptions an hour on each carrier, and leave the code live when refused', async () => {
    const { clock, service } = fixture();
    const pair = async (index: number, carrier: 'direct' | 'relay') => {
      const code = service.mint().code;
      const attempt = { code, deviceName: `device ${String(index)}` };
      // A fresh peer every time, so the per-peer guess window is never what refuses.
      return (
        carrier === 'direct'
          ? await redeemDirect(service, attempt, `peer-${String(index)}`)
          : await redeemRelayed(service, attempt)
      ).kind;
    };

    const relayed = [];
    for (let index = 0; index < PAIRING_GRANTS_PER_HOUR + 1; index += 1) relayed.push(await pair(index, 'relay'));
    // The relay budget is its own: the bound address still pairs.
    const direct = await pair(100, 'direct');
    const code = service.mint().code;
    const refused = await redeemRelayed(service, { code, deviceName: 'later' });
    clock.nowMs += 60 * 60 * 1_000;
    const afterAnHour = await redeemRelayed(service, { code, deviceName: 'later' });

    should(relayed.filter(kind => kind === 'paired')).have.length(PAIRING_GRANTS_PER_HOUR);
    should(relayed.at(-1)).equal('refused');
    should([direct, refused.kind]).deepEqual(['paired', 'refused']);
    // The code a full hour refused was not consumed: it pairs once there is room. (It expired meanwhile,
    // so a fresh one is minted the way a person would.)
    should(afterAnHour.kind).equal('refused');
    const fresh = service.mint().code;
    should((await redeemRelayed(service, { code: fresh, deviceName: 'later' })).kind).equal('paired');
  });

  it('P97 should pair at most thirty-two devices, and pair again once one is removed', async () => {
    const { clock, service } = fixture();
    for (let index = 0; index < PAIRING_MAX_DEVICES; index += 1) {
      if (index % PAIRING_GRANTS_PER_HOUR === 0) clock.nowMs += 60 * 60 * 1_000;
      const code = service.mint().code;
      should((await redeemDirect(service, { code, deviceName: `d${String(index)}` }, `p${String(index)}`)).kind).equal(
        'paired',
      );
    }
    clock.nowMs += 60 * 60 * 1_000;
    const code = service.mint().code;

    const full = await redeemDirect(service, { code, deviceName: 'one too many' }, 'p-full');
    const first = (await service.devices())[0];
    if (first === undefined) throw new Error('no device');
    await service.revokeDevice(first.id, 'admin-cli');
    const roomAgain = await redeemDirect(service, { code, deviceName: 'one too many' }, 'p-full');

    should([full.kind, roomAgain.kind]).deepEqual(['refused', 'paired']);
    should(await service.devices()).have.length(PAIRING_MAX_DEVICES);
  });

  it('P131 should say, before a code is made, that the list is full (naming the device unused longest) or that the hour is spent, and not otherwise', async () => {
    const { clock, service } = fixture();
    should(await service.mintBlock()).equal(undefined);
    // Ten on the relay spend the relay hour only: a device can still come in over the bound address.
    for (let index = 0; index < PAIRING_GRANTS_PER_HOUR; index += 1) {
      const code = service.mint().code;
      await redeemRelayed(service, { code, deviceName: `relay ${String(index)}` });
    }
    should(await service.mintBlock()).equal(undefined);
    for (let index = 0; index < PAIRING_GRANTS_PER_HOUR; index += 1) {
      const code = service.mint().code;
      await redeemDirect(service, { code, deviceName: `direct ${String(index)}` }, `peer-${String(index)}`);
    }
    const spent = await service.mintBlock();
    should(spent?.kind).equal('hour');
    should(spent && 'retryInMs' in spent ? spent.retryInMs : -1).equal(60 * 60 * 1_000);
    clock.nowMs += 30 * 60 * 1_000;
    should(await service.mintBlock()).containEql({ kind: 'hour', retryInMs: 30 * 60 * 1_000 });
    clock.nowMs += 31 * 60 * 1_000;
    should(await service.mintBlock()).equal(undefined);
    // A full list says so, and names the device nobody used for longest.
    for (let index = 20; index < PAIRING_MAX_DEVICES; index += 1) {
      if (index % PAIRING_GRANTS_PER_HOUR === 0) clock.nowMs += 60 * 60 * 1_000;
      const code = service.mint().code;
      await redeemDirect(service, { code, deviceName: `more ${String(index)}` }, `q${String(index)}`);
    }
    const full = await service.mintBlock();
    should(full?.kind).equal('devices');
    should(full && full.kind === 'devices' ? full.most : 0).equal(PAIRING_MAX_DEVICES);
    should(full && full.kind === 'devices' ? typeof full.unusedLongest : '').equal('string');
    // Devices past their idle time no longer count: the list is ended first, so "full" is never said for them.
    clock.nowMs += 400 * 24 * 60 * 60 * 1_000;
    should(await service.mintBlock()).equal(undefined);
  });

  it('P94 should keep endpoint rate limiting independent from the active code attempt budget', async () => {
    const clock = new FakeClock();
    const limiter = new PairingRateLimiter(clock, 1, 60_000);
    const current = fixture({ limiter });
    current.mint();

    await redeemDirect(current.service, { code: SECOND_CODE, deviceName: 'phone' }, 'same-peer');
    const limited = await redeemDirect(current.service, { code: CODE, deviceName: 'phone' }, 'same-peer');
    const otherPeer = await redeemDirect(current.service, { code: CODE, deviceName: 'phone' }, 'other-peer');

    should(limited.kind).equal('refused');
    should(otherPeer.kind).equal('paired');
  });

  it('should bound peer windows and evict the least recently used one', () => {
    const clock = new FakeClock();
    const limiter = new PairingRateLimiter(clock, 1, 60_000, 2);

    should(limiter.admit('alpha')).be.true();
    should(limiter.admit('beta')).be.true();
    should(limiter.admit('gamma')).be.true();
    should(limiter.admit('beta')).be.false();
    should(limiter.admit('alpha')).be.true();
    should(limiter.admit('gamma')).be.true();
  });

  it('should consume the code and refuse when durable credential storage fails', async () => {
    const current = fixture();
    current.devices.failure = new Error('disk unavailable');
    current.mint();

    const failed = await redeemDirect(current.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    const retried = await redeemDirect(current.service, { code: CODE, deviceName: 'phone' }, 'peer-two');

    should(failed.kind).equal('refused');
    should(retried.kind).equal('refused');
    should(current.credentials.all()).be.empty();
  });

  it('should tell the grant observer once, after the device is persisted, with no key or token in it', async () => {
    const grants: PairingGrant[] = [];
    const persistedWhenTold: number[] = [];
    const current = fixture({
      onGranted: async grant => {
        grants.push(grant);
        persistedWhenTold.push(current.devices.records.length);
      },
    });
    current.mint();

    const result = await redeemRelayed(current.service, { code: CODE, deviceName: 'phone' });

    should(result.kind).equal('paired');
    should(grants).deepEqual([
      {
        deviceId: FIRST_DEVICE_ID,
        deviceName: 'phone',
        carrier: 'relay',
        createdAt: '2026-08-03T12:00:00.000Z',
        kind: 'device',
      },
    ]);
    should(persistedWhenTold).deepEqual([1]);
    should(JSON.stringify(grants)).not.containEql(DEVICE_KEY);
  });

  it('should keep a device paired when the grant observer rejects, rather than refusing a pairing that happened', async () => {
    const current = fixture({
      onGranted: async () => {
        throw new Error('disk full');
      },
    });
    current.mint();

    const result = await redeemDirect(current.service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    should(result.kind).equal('paired');
    should(current.credentials.get(FIRST_DEVICE_ID)?.publicKey).equal(DEVICE_KEY);
    should(current.devices.records.map(record => record.id)).deepEqual([FIRST_DEVICE_ID]);
  });

  it('P96 should perform the constant-time comparison even when no usable code exists', async () => {
    const comparisons: Array<readonly [string, string]> = [];
    const current = fixture({
      compare: (left, right) => {
        comparisons.push([left, right]);
        return left === right;
      },
    });

    await redeemDirect(current.service, { deviceName: 'phone' }, 'peer-one');
    current.mint();
    await redeemDirect(current.service, { code: SECOND_CODE, deviceName: 'phone' }, 'peer-two');

    should(comparisons).deepEqual([
      ['', '2222-2222'],
      [SECOND_CODE, CODE],
    ]);
  });
});

describe('PairingService phone or laptop (owner ruling 2026-12-17)', () => {
  const redeem = async (form?: DeviceForm) => {
    const made = fixture();
    // The MINTER says what the device is; the redeeming device's own name says nothing of it.
    made.service.mint('full', form);
    await redeemDirect(made.service, { code: CODE, deviceName: 'Definitely a phone' }, 'peer-one');
    return made;
  };

  it('should start a phone with the unlock OFF and a laptop with it ON, and a mint that says nothing is a laptop', async () => {
    const phone = await redeem('phone');
    const laptop = await redeem('laptop');
    const unsaid = await redeem();

    should(phone.service.deviceUnlock(FIRST_DEVICE_ID)).equal(false);
    should(phone.service.deviceForm(FIRST_DEVICE_ID)).equal('phone');
    should(laptop.service.deviceUnlock(FIRST_DEVICE_ID)).equal(true);
    should(unsaid.service.deviceUnlock(FIRST_DEVICE_ID)).equal(true);
    should(unsaid.service.deviceForm(FIRST_DEVICE_ID)).equal('laptop');
  });

  it('should echo the form it applied on the mint and list it on the device', async () => {
    const { service, devices } = await redeem('phone');

    should(devices.records[0]).containEql({ form: 'phone', unlock: false });
    should((await service.devices())[0]).containEql({ form: 'phone', unlock: false });
  });

  it('should read a record from before the fields were kept as a laptop with the unlock ON', async () => {
    const { credentials, service } = await redeem('phone');
    const stored = credentials.get(FIRST_DEVICE_ID);
    if (stored === undefined) throw new Error('expected a device');
    const { form: _form, unlock: _unlock, ...older } = stored;
    credentials.refresh(older);

    should(service.deviceUnlock(FIRST_DEVICE_ID)).equal(true);
    should(service.deviceForm(FIRST_DEVICE_ID)).equal('laptop');
    should((await service.devices())[0]).containEql({ form: 'laptop', unlock: true });
  });

  it('should write a changed form and unlock to the document first, then the live registry', async () => {
    const { devices, service } = await redeem('laptop');

    should(await setUnlock(service, FIRST_DEVICE_ID, 'phone', false)).equal(true);

    should(devices.records[0]).containEql({ form: 'phone', unlock: false });
    should(service.deviceUnlock(FIRST_DEVICE_ID)).equal(false);
    should(await setUnlock(service, 'fy_device_id_gone', 'phone', false)).equal(false);
  });
});

describe('PairingService revocation', () => {
  it('should end a live code early, leaving nothing to redeem', async () => {
    // Arrange
    const { service, mint } = fixture();
    const minted = mint();

    // Act
    const revoked = service.revoke(minted.pairingId);
    const attempted = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Assert
    should(revoked).deepEqual({
      pairingId: PAIRING_ID,
      status: 'expired',
      expiresAt: '2026-08-03T12:02:00.000Z',
    });
    should(attempted).deepEqual({ kind: 'refused' });
  });

  it('P109 should keep a redeemed code redeemed rather than reporting it expired', async () => {
    // A revoke arriving after a device got in must not tell the operator nobody did. The code is
    // already spent either way; what differs is the answer, and only one of them is true.
    // Arrange
    const { service, mint } = fixture();
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    const revoked = service.revoke(PAIRING_ID);

    // Assert
    should(revoked).containDeep({ status: 'redeemed', deviceName: 'phone' });
  });

  it('P108 should be idempotent for a code it knows and silent about one it never minted', async () => {
    // Arrange
    const { service, mint } = fixture();
    mint();

    // Act
    const first = service.revoke(PAIRING_ID);
    const second = service.revoke(PAIRING_ID);
    const unknown = service.revoke(`fy_pair_${'z'.repeat(22)}` as PairingId);

    // Assert — two people shutting the same door is the expected use, not an error.
    should(first).deepEqual(second);
    should(unknown).be.undefined();
  });

  it('should project paired devices without their keys, with when they were seen and when they lapse', async () => {
    // Arrange
    const { devices, service, mint } = fixture();
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'Sam phone' }, 'peer-one');

    // Act
    const listed = await service.devices();

    // Assert — the record HAS a key and the projection has no field for one.
    should(devices.records[0]?.publicKey).equal(DEVICE_KEY);
    should(listed).deepEqual([
      {
        id: FIRST_DEVICE_ID,
        name: 'Sam phone',
        platform: 'browser',
        createdAt: '2026-08-03T12:00:00.000Z',
        lastSeenAt: '2026-08-03T12:00:00.000Z',
        idleExpiresAt: '2026-09-02T12:00:00.000Z',
        grants: FULL_DEVICE_GRANTS,
        form: 'laptop',
        unlock: true,
        pairedOver: 'direct',
      },
    ]);
    should(JSON.stringify(listed)).not.containEql(DEVICE_KEY);
  });

  it('should project a device that predates the carrier field without inventing one', async () => {
    // Arrange
    const { credentials, service, mint } = fixture();
    await mint();
    await redeemDirect(service, { code: CODE, deviceName: 'Sam phone' }, 'peer-one');
    const stored = credentials.get(FIRST_DEVICE_ID);
    if (stored === undefined) throw new Error('expected a device');
    const { pairedOver: _carrier, ...older } = stored;
    credentials.refresh(older);

    // Act
    const listed = await service.devices();

    // Assert
    should(listed[0]).not.have.property('pairedOver');
  });

  it('should end a revoked device’s access for the very next request', async () => {
    // THE HALF THAT ACTUALLY REVOKES. Rewriting the document decides what comes back after a restart;
    // dropping the live grant decides whether the next request is served, which is the only one the
    // person holding the lost phone is making.
    // Arrange
    const { credentials, devices, service, mint } = fixture();
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'first' }, 'peer-one');
    mint();
    await redeemDirect(service, { code: SECOND_CODE, deviceName: 'second' }, 'peer-two');

    // Act
    const removed = await service.revokeDevice(FIRST_DEVICE_ID);

    // Assert — the revoked grant is gone from both halves, and the sibling grant is untouched.
    should(removed).be.true();
    should(await service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
    should(credentials.get(SECOND_DEVICE_ID)).not.be.undefined();
    should(devices.records.map(record => record.id)).deepEqual([SECOND_DEVICE_ID]);
  });

  it('should stop authenticating the revoked device when nothing else is paired', async () => {
    // Arrange
    const { credentials, service, mint } = fixture();
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    await service.revokeDevice(FIRST_DEVICE_ID);

    // Assert
    should(credentials.get(FIRST_DEVICE_ID)).be.undefined();
    should(await service.devices()).be.empty();
  });

  it('should report a device it never had rather than claiming to have revoked one', async () => {
    const { service } = fixture();

    should(await service.revokeDevice(FIRST_DEVICE_ID)).be.false();
  });

  it('should take the device’s other state away in the same act', async () => {
    // A revoked phone that keeps receiving this machine's notifications is a security defect, not a
    // cosmetic one, so revocation is one act across every owner of per-device state.
    // Arrange
    const push = new RecordingDeviceState();
    const { devices, service, mint } = fixture({ deviceState: [push] });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    should(await service.revokeDevice(FIRST_DEVICE_ID)).be.true();

    // Assert
    should(push.forgotten).deepEqual([FIRST_DEVICE_ID]);
    should(devices.records).be.empty();
  });

  it('P111 should close the device’s live connections, and only once its credential no longer verifies', async () => {
    // A socket is authorized once, at the upgrade, so removing the grant alone left a revoked phone's
    // open terminal running. The connections end AFTER the grant is gone: ended any earlier, the
    // device could reconnect on the credential the revocation was about to remove.
    // Arrange
    const live = new LiveDeviceConnections();
    const verifiedAtEnd: Array<string | undefined> = [];
    const connections: DeviceConnectionRevoker = {
      endDevice: deviceId => {
        verifiedAtEnd.push(credentials.get(FIRST_DEVICE_ID)?.publicKey);
        return live.endDevice(deviceId);
      },
    };
    const { credentials, service, mint } = fixture({ connections });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    const ended: string[] = [];
    live.track(FIRST_DEVICE_ID, () => ended.push('terminal'));

    // Act
    should(await service.revokeDevice(FIRST_DEVICE_ID)).be.true();

    // Assert
    should(ended).deepEqual(['terminal']);
    should(verifiedAtEnd).deepEqual([undefined]);
  });

  it('should leave a device’s connections open when there was no grant to revoke', async () => {
    const live = new LiveDeviceConnections();
    const { service } = fixture({ connections: live });
    const ended: string[] = [];
    live.track(FIRST_DEVICE_ID, () => ended.push('terminal'));

    should(await service.revokeDevice(FIRST_DEVICE_ID)).be.false();
    should(ended).be.empty();
  });

  it('should revoke the device first, so a purge that fails leaves it unpaired, never paired without state', async () => {
    // Review L5: purging first left a window in which a still-paired device was served, and a failed
    // revocation left a paired device whose passkeys were gone. The grant goes first now; a failed purge
    // surfaces as an error AFTER the phone has lost its access, and leaves only harmless orphans.
    // Arrange
    const push = new RecordingDeviceState(new Error('the enrolment document could not be written'));
    const { credentials, devices, service, mint } = fixture({ deviceState: [push] });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    await service.revokeDevice(FIRST_DEVICE_ID).should.be.rejectedWith(/enrolment document/u);

    // Assert
    should(devices.records).be.empty();
    should(credentials.get(FIRST_DEVICE_ID)).be.undefined();
  });

  it('should attempt every owner’s purge when an earlier one fails, record the revocation, then report each failure', async () => {
    // secrev-1272 L2: a push store that could not be written used to stop the loop, so the device's passkeys —
    // and the "passkeys changed" signal they fire — stayed behind, and a kept proof it made still verified.
    // Arrange — the first and third owners fail; the second (the passkeys) and the fourth must still run
    const push = new RecordingDeviceState(new Error('the enrolment document could not be written'));
    const passkeys = new RecordingDeviceState();
    const later = new RecordingDeviceState(new Error('the rules document could not be written'));
    const last = new RecordingDeviceState();
    const audit = new RecordingAudit();
    const { service, mint } = fixture({ deviceState: [push, passkeys, later, last], audit });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    const failure = await service.revokeDevice(FIRST_DEVICE_ID, 'admin-cli').then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert
    should([push, passkeys, later, last].map(owner => owner.forgotten)).deepEqual([
      [FIRST_DEVICE_ID],
      [FIRST_DEVICE_ID],
      [FIRST_DEVICE_ID],
      [FIRST_DEVICE_ID],
    ]);
    should(audit.entries.map(entry => entry.changes)).deepEqual([[`device.revoked=${FIRST_DEVICE_ID}`]]);
    should(failure).be.instanceOf(AggregateError);
    should((failure as AggregateError).errors.map(error => (error as Error).message)).deepEqual([
      'the enrolment document could not be written',
      'the rules document could not be written',
    ]);
  });

  it('should purge a device’s other state even when there was no grant left to remove', async () => {
    // Two people revoking the same lost phone is the expected way this is used, and the second pass
    // must still be able to clean up whatever the first one left behind.
    const push = new RecordingDeviceState();
    const { service } = fixture({ deviceState: [push] });

    should(await service.revokeDevice(FIRST_DEVICE_ID)).be.false();
    should(push.forgotten).deepEqual([FIRST_DEVICE_ID]);
  });

  it('P110 should leave the live credential alone when the document cannot be written', async () => {
    // The order is the point: persist first, and only a successful write drops the grant. The other
    // way round, a failed write leaves a phone that stops working now and works again after a
    // restart — the least explainable outcome available.
    // Arrange
    const { credentials, devices, service, mint } = fixture();
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    devices.failure = new Error('disk unavailable');

    // Act
    const attempt = await service.revokeDevice(FIRST_DEVICE_ID).then(
      () => 'resolved',
      (reason: unknown) => (reason as Error).message,
    );

    // Assert
    should(attempt).equal('disk unavailable');
    should(credentials.get(FIRST_DEVICE_ID)?.publicKey).equal(DEVICE_KEY);
  });
});

describe('PairingService revocation audit', () => {
  it('P122 should record the actor and the device id once the revocation has happened', async () => {
    // Arrange
    const audit = new RecordingAudit();
    const { service, mint } = fixture({ audit });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    const removed = await service.revokeDevice(FIRST_DEVICE_ID, 'admin-cli');

    // Assert
    should(removed).be.true();
    should(audit.entries).deepEqual([
      { actor: 'admin-cli', changes: [`device.revoked=${FIRST_DEVICE_ID}`], at: '2026-08-03T12:00:00.000Z' },
    ]);
  });

  it('should record a revocation a governed device asked for under that device', async () => {
    // Arrange
    const audit = new RecordingAudit();
    const { service, mint } = fixture({ audit });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    await service.revokeDevice(FIRST_DEVICE_ID, `device:${SECOND_DEVICE_ID}`);

    // Assert
    should(audit.entries.map(entry => entry.actor)).deepEqual([`device:${SECOND_DEVICE_ID}`]);
  });

  it('should record nothing for a device that was not there', async () => {
    // Arrange
    const audit = new RecordingAudit();
    const { service } = fixture({ audit });

    // Act
    const removed = await service.revokeDevice(FIRST_DEVICE_ID, 'admin-cli');

    // Assert
    should(removed).be.false();
    should(audit.entries).be.empty();
  });

  it('should record nothing when the revocation itself failed', async () => {
    // Arrange
    const audit = new RecordingAudit();
    const { devices, service, mint } = fixture({ audit });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    devices.failure = new Error('disk unavailable');

    // Act
    await service.revokeDevice(FIRST_DEVICE_ID, 'admin-cli').catch(() => undefined);

    // Assert
    should(audit.entries).be.empty();
  });

  it('should record nothing for a revocation nobody asked for, such as idle expiry', async () => {
    // Arrange
    const audit = new RecordingAudit();
    const { service, mint } = fixture({ audit });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    await service.revokeDevice(FIRST_DEVICE_ID);

    // Assert
    should(audit.entries).be.empty();
  });

  it('should write the record only after the grant is gone and its connections are closed', async () => {
    // Arrange
    const order: string[] = [];
    const audit = new RecordingAudit(() => order.push('audit'));
    const connections: DeviceConnectionRevoker = { endDevice: () => order.push('connections') };
    const { credentials, service, mint } = fixture({ audit, connections });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    await service.revokeDevice(FIRST_DEVICE_ID, 'admin-cli');

    // Assert
    should(order).deepEqual(['connections', 'audit']);
    should(credentials.get(FIRST_DEVICE_ID)).be.undefined();
  });

  it('P123 should leave the device revoked and surface the failure when the journal cannot be written', async () => {
    // Arrange
    const audit = new RecordingAudit(undefined, new Error('journal unavailable'));
    const { credentials, service, mint } = fixture({ audit });
    mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Act
    const attempt = await service.revokeDevice(FIRST_DEVICE_ID, 'admin-cli').then(
      () => 'resolved',
      (reason: unknown) => (reason as Error).message,
    );

    // Assert — the stolen phone is gone either way; the missing record is reported, not hidden.
    should(attempt).equal('journal unavailable');
    should(credentials.get(FIRST_DEVICE_ID)).be.undefined();
  });
});

describe('PairingDeviceRegistry', () => {
  const record = (overrides: Partial<PairingDeviceRecord> = {}): PairingDeviceRecord => ({
    id: FIRST_DEVICE_ID,
    daemonId: DAEMON_ID,
    name: 'phone',
    platform: 'browser',
    createdAt: '2026-08-03T12:00:00.000Z',
    lastSeenAt: '2026-08-03T12:00:00.000Z',
    publicKey: DEVICE_KEY,
    grants: LIMITED_DEVICE_GRANTS,
    ...overrides,
  });

  it('should scope every persisted device grant to its daemon', () => {
    const registry = new PairingDeviceRegistry(DAEMON_ID);
    should(() => registry.add(record({ daemonId: `fy_daemon_${'z'.repeat(43)}` as DaemonId }))).throw(
      /different daemon/u,
    );
    should(registry.all()).be.empty();
  });

  it('should refuse to register a grant whose key is not an Ed25519 public key', () => {
    // A grant that can never verify a proof would sit here as a device that silently cannot get in.
    const registry = new PairingDeviceRegistry(DAEMON_ID);
    should(() => registry.add(record({ publicKey: '' }))).throw(/no usable key/u);
    should(() => registry.add(record({ publicKey: toBase64Url(new Uint8Array(44).fill(1)) }))).throw(/no usable key/u);
    should(registry.all()).be.empty();
  });

  it('should answer for a grant by id, forget it, and never resurrect a revoked one on refresh', () => {
    const registry = new PairingDeviceRegistry(DAEMON_ID, [
      record(),
      record({ id: SECOND_DEVICE_ID, publicKey: SECOND_DEVICE_KEY }),
    ]);
    should(registry.get(SECOND_DEVICE_ID)?.publicKey).equal(SECOND_DEVICE_KEY);
    should(registry.remove(FIRST_DEVICE_ID)).be.true();
    should(registry.remove(FIRST_DEVICE_ID)).be.false();
    registry.refresh(record({ lastSeenAt: '2026-08-04T12:00:00.000Z' }));
    should(registry.get(FIRST_DEVICE_ID)).be.undefined();
    registry.refresh(
      record({ id: SECOND_DEVICE_ID, publicKey: SECOND_DEVICE_KEY, lastSeenAt: '2026-08-04T12:00:00.000Z' }),
    );
    should(registry.get(SECOND_DEVICE_ID)?.lastSeenAt).equal('2026-08-04T12:00:00.000Z');
    should(registry.all().map(held => held.id)).deepEqual([SECOND_DEVICE_ID]);
  });
});

describe('PairingService device keys and idle expiry', () => {
  const DAY_MS = 24 * 60 * 60 * 1_000;

  async function paired(options: Parameters<typeof fixture>[0] = {}) {
    const built = fixture(options);
    built.mint();
    const redemption = await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');
    return built;
  }

  it('P26 should refuse a key whose proof did not verify exactly as it refuses a wrong code, spending one guess', async () => {
    // The session decides `proven`; here it is one more way to be wrong. A different answer, or a free
    // one, would let a guesser tell a bad key apart from a bad code.
    const { service, mint, devices } = fixture();
    mint();
    for (let attempt = 0; attempt < 5; attempt += 1)
      should(
        (await redeemDirect(service, { code: CODE, deviceName: 'phone' }, `peer-${attempt}`, { proven: false })).kind,
      ).equal('refused');
    // Five unproven attempts spent the code, so even the right one with a proven key is refused now.
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-last')).kind).equal('refused');
    should(devices.records).be.empty();
  });

  it('should refuse a proven key that is not an Ed25519 public key', async () => {
    const { service, mint } = fixture();
    mint();
    const refused = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer', {
      deviceKey: 'not-a-key',
    });
    should(refused.kind).equal('refused');
  });

  it('R571 should spend the relay budget for an unproven relayed key and leave the direct path alone', async () => {
    const { service, mint } = fixture();
    mint();
    for (let attempt = 0; attempt < 5; attempt += 1)
      await redeemRelayed(service, { code: CODE, deviceName: 'phone' }, { proven: false });
    should((await redeemRelayed(service, { code: CODE, deviceName: 'phone' })).kind).equal('refused');
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('paired');
  });

  it('P11 should answer a key for a live device and nothing for one it never paired', async () => {
    const { service } = await paired();
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
    should(await service.deviceKey(SECOND_DEVICE_ID)).be.undefined();
  });

  it('P5 should expire a device unused for thirty days when it next tries, and take its connections with it', async () => {
    const live = new LiveDeviceConnections();
    const { service, clock, devices } = await paired({ connections: live });
    const ended: string[] = [];
    live.track(FIRST_DEVICE_ID, () => ended.push('terminal'));
    clock.nowMs += 30 * DAY_MS - 1;
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
    clock.nowMs += 1;

    should(await service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
    should(devices.records).be.empty();
    should(ended).deepEqual(['terminal']);
  });

  it('P114 should keep a device that keeps being seen, and push its expiry out with each sighting', async () => {
    const { service, clock } = await paired();
    clock.nowMs += 20 * DAY_MS;
    service.seen(FIRST_DEVICE_ID);
    clock.nowMs += 20 * DAY_MS;

    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
    const [listed] = await service.devices();
    should(listed?.lastSeenAt).equal('2026-08-23T12:00:00.000Z');
    should(listed?.idleExpiresAt).equal('2026-09-22T12:00:00.000Z');
  });

  it('P115 should write a sighting to disk at most once an hour, and refresh the held grant when it lands', async () => {
    const { service, clock, devices, credentials } = await paired();
    service.seen(FIRST_DEVICE_ID);
    clock.nowMs += 59 * 60 * 1_000;
    service.seen(FIRST_DEVICE_ID);
    should(devices.touched).be.empty();

    clock.nowMs += 60 * 1_000;
    service.seen(FIRST_DEVICE_ID);
    // A burst while the write is in flight writes once.
    service.seen(FIRST_DEVICE_ID);
    await Promise.resolve();
    await Promise.resolve();

    should(devices.touched).deepEqual([{ id: FIRST_DEVICE_ID, lastSeenAt: '2026-08-03T13:00:00.000Z' }]);
    should(credentials.get(FIRST_DEVICE_ID)?.lastSeenAt).equal('2026-08-03T13:00:00.000Z');
  });

  it('should drop a failed sighting write without disturbing the grant, and ignore a device it does not hold', async () => {
    const { service, clock, devices, credentials } = await paired();
    devices.touchFailure = new Error('disk unavailable');
    clock.nowMs += 2 * 60 * 60 * 1_000;
    service.seen(FIRST_DEVICE_ID);
    service.seen(SECOND_DEVICE_ID);
    await Promise.resolve();
    await Promise.resolve();

    should(devices.touched.map(touch => touch.id)).deepEqual([FIRST_DEVICE_ID]);
    should(credentials.get(FIRST_DEVICE_ID)?.lastSeenAt).equal('2026-08-03T12:00:00.000Z');
    // The in-memory sighting still counts, so the failed write cannot shorten the device's life.
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
  });

  it('P113 should expire every idle device at once, and say how many', async () => {
    const { service, clock, mint } = await paired();
    mint();
    await redeemDirect(service, { code: SECOND_CODE, deviceName: 'laptop' }, 'peer-two', {
      deviceKey: SECOND_DEVICE_KEY,
    });
    clock.nowMs += 29 * DAY_MS;
    service.seen(SECOND_DEVICE_ID);
    clock.nowMs += DAY_MS;

    should(await service.expireIdleDevices()).equal(1);
    should((await service.devices()).map(device => device.id)).deepEqual([SECOND_DEVICE_ID]);
    should(await service.expireIdleDevices()).equal(0);
  });

  it('should not count an idle device it could not remove', async () => {
    const { service, clock, devices } = await paired();
    devices.failure = new Error('disk unavailable');
    clock.nowMs += 31 * DAY_MS;

    should(await service.expireIdleDevices()).equal(0);
    should(await service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
  });
});

describe('PairingService idle period setting', () => {
  const DAY_MS = 24 * 60 * 60 * 1_000;

  async function paired(days: { current: number }) {
    const built = fixture({ idleExpiryDays: () => days.current });
    built.mint();
    const redemption = await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');
    return { ...built, redemption };
  }

  it('should tell a device the period the machine holds now, not the default', async () => {
    const { redemption } = await paired({ current: 7 });
    should(redemption.response.idleExpiryDays).equal(7);
  });

  it('should project the expiry from the setting and follow it when it is shortened', async () => {
    const days = { current: 30 };
    const { service } = await paired(days);
    should((await service.devices())[0]?.idleExpiresAt).equal('2026-09-02T12:00:00.000Z');

    days.current = 3;

    should((await service.devices())[0]?.idleExpiresAt).equal('2026-08-06T12:00:00.000Z');
  });

  it('P116 should expire a device at the shortened period when it next tries, not at thirty days', async () => {
    const days = { current: 30 };
    const { service, clock, devices } = await paired(days);
    clock.nowMs += 5 * DAY_MS;
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);

    days.current = 5;

    should(await service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
    should(devices.records).be.empty();
  });

  it('should sweep at the shortened period, and keep a device the longer period still allows', async () => {
    const days = { current: 30 };
    const { service, clock } = await paired(days);
    clock.nowMs += 10 * DAY_MS;
    should(await service.expireIdleDevices()).equal(0);

    days.current = 10;

    should(await service.expireIdleDevices()).equal(1);
  });

  it('should count the idle period in the day it was given, so the shortest one can be driven in seconds', async () => {
    // B20: one day is the shortest period a machine may set, and nothing could wait one out end to end.
    const built = fixture({ idleExpiryDays: () => 1, idleDayMs: 5_000 });
    built.mint();
    const redemption = await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');

    built.clock.nowMs += 4_999;
    const before = await built.service.deviceKey(FIRST_DEVICE_ID);
    const counted = built.service.devicesIdleLongerThan(1);
    built.clock.nowMs += 1;

    should(before).equal(DEVICE_KEY);
    should(counted).equal(0);
    should(built.service.devicesIdleLongerThan(1)).equal(1);
    should(await built.service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
  });

  it('should count what a period would end without ending any of it', async () => {
    const days = { current: 30 };
    const { service, clock, devices } = await paired(days);
    clock.nowMs += 10 * DAY_MS;

    should(service.devicesIdleLongerThan(11)).equal(0);
    should(service.devicesIdleLongerThan(10)).equal(1);
    should(service.devicesIdleLongerThan(1)).equal(1);
    should(devices.records).have.length(1);
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
  });

  it('should count a device seen meanwhile by when it was last seen, not by its last write', async () => {
    const { service, clock } = await paired({ current: 30 });
    clock.nowMs += 10 * DAY_MS;
    service.seen(FIRST_DEVICE_ID);
    clock.nowMs += 2 * DAY_MS;

    should(service.devicesIdleLongerThan(3)).equal(0);
    should(service.devicesIdleLongerThan(2)).equal(1);
  });
});

describe('PairingService device key rotation', () => {
  const ROTATED_KEY = toBase64Url(
    new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00, ...new Array(32).fill(7)]),
  );
  const DAY_MS = 24 * 60 * 60 * 1_000;

  async function paired() {
    const built = fixture();
    built.mint();
    const redemption = await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');
    return built;
  }

  it('should count a key’s age from the pairing until it is replaced, then from the replacement', async () => {
    const { service, clock } = await paired();
    should(service.keyIssuedAt(FIRST_DEVICE_ID)).equal(Date.parse('2026-08-03T12:00:00.000Z'));

    clock.nowMs += 40 * DAY_MS;
    should(await service.rotateDeviceKey(FIRST_DEVICE_ID, ROTATED_KEY)).be.true();

    should(service.keyIssuedAt(FIRST_DEVICE_ID)).equal(Date.parse('2026-09-12T12:00:00.000Z'));
  });

  it('should have no key age for a device it never paired', async () => {
    const { service } = await paired();
    should(service.keyIssuedAt(SECOND_DEVICE_ID)).be.undefined();
  });

  it('should write the new key first and then answer with it, keeping the rest of the grant', async () => {
    const { service, clock, devices, credentials } = await paired();
    clock.nowMs += DAY_MS;

    should(await service.rotateDeviceKey(FIRST_DEVICE_ID, ROTATED_KEY)).be.true();

    should(devices.rotated).deepEqual([
      { id: FIRST_DEVICE_ID, publicKey: ROTATED_KEY, keyRotatedAt: '2026-08-04T12:00:00.000Z' },
    ]);
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(ROTATED_KEY);
    should(credentials.get(FIRST_DEVICE_ID)).containEql({
      name: 'phone',
      createdAt: '2026-08-03T12:00:00.000Z',
      keyRotatedAt: '2026-08-04T12:00:00.000Z',
    });
  });

  it('should report a device that is gone without writing anything', async () => {
    const { service, devices } = await paired();

    should(await service.rotateDeviceKey(SECOND_DEVICE_ID, ROTATED_KEY)).be.false();

    should(devices.rotated).be.empty();
  });

  it('should keep the old key when the store says the device was already gone', async () => {
    const { service, devices, credentials } = await paired();
    devices.rotateResult = false;

    should(await service.rotateDeviceKey(FIRST_DEVICE_ID, ROTATED_KEY)).be.false();

    should(credentials.get(FIRST_DEVICE_ID)?.publicKey).equal(DEVICE_KEY);
    should(credentials.get(FIRST_DEVICE_ID)?.keyRotatedAt).be.undefined();
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
  });

  it('should keep the old key when the write fails, rather than adopting a key it could not keep', async () => {
    const { service, devices, credentials } = await paired();
    devices.rotateFailure = new Error('disk unavailable');

    await service.rotateDeviceKey(FIRST_DEVICE_ID, ROTATED_KEY).then(
      () => should.fail(true, false, 'expected the write failure to surface'),
      (failure: Error) => should(failure.message).equal('disk unavailable'),
    );

    should(credentials.get(FIRST_DEVICE_ID)?.publicKey).equal(DEVICE_KEY);
  });

  it('should not roll a rotated key back when a sighting write that began before it lands after', async () => {
    // THE RACE. A sighting copies the record, writes, then refreshes. A rotation that lands in between
    // must survive: refreshing with the copy would restore the key this daemon has just forgotten.
    const { service, clock, devices, credentials } = await paired();
    let release: (() => void) | undefined;
    devices.touchGate = new Promise<void>(resolve => {
      release = resolve;
    });
    clock.nowMs += 2 * 60 * 60 * 1_000;
    service.seen(FIRST_DEVICE_ID);

    should(await service.rotateDeviceKey(FIRST_DEVICE_ID, ROTATED_KEY)).be.true();
    release?.();
    await new Promise(resolve => setTimeout(resolve, 0));

    should(credentials.get(FIRST_DEVICE_ID)?.publicKey).equal(ROTATED_KEY);
    should(credentials.get(FIRST_DEVICE_ID)?.lastSeenAt).equal('2026-08-03T14:00:00.000Z');
  });

  it('should not bring a device back when it was revoked while its sighting was being written', async () => {
    const { service, clock, devices, credentials } = await paired();
    let release: (() => void) | undefined;
    devices.touchGate = new Promise<void>(resolve => {
      release = resolve;
    });
    clock.nowMs += 2 * 60 * 60 * 1_000;
    service.seen(FIRST_DEVICE_ID);

    should(await service.revokeDevice(FIRST_DEVICE_ID)).be.true();
    release?.();
    await new Promise(resolve => setTimeout(resolve, 0));

    should(credentials.get(FIRST_DEVICE_ID)).be.undefined();
  });
});

describe('PairingService redemption over a relay', () => {
  it('R577 should pair through a port that takes no request, and answer with the whole published set', async () => {
    // Arrange
    const { devices, service, mint } = fixture();
    mint();

    // Act
    const redemption = await redeemRelayed(service, { code: CODE, deviceName: 'phone' });

    // Assert — the same grant a direct redemption produces, from the same code, `carriers` included:
    // that field is what a relay-paired device navigates by afterwards.
    should(redemption.kind).equal('paired');
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');
    should(redemption.response.carriers).deepEqual(CARRIERS);
    should(redemption.response.daemonId).equal(DAEMON_ID);
    should(devices.records).have.length(1);
    should(devices.records[0]?.name).equal('phone');
    // Assert — the carrier is kept and projected, so the other devices' notice can say "over the relay".
    should(devices.records[0]?.pairedOver).equal('relay');
    should((await service.devices())[0]?.pairedOver).equal('relay');
    // Assert — single-use, on either carrier.
    should((await redeemRelayed(service, { code: CODE, deviceName: 'again' })).kind).equal('refused');
  });

  it('P93 should spend a relay budget that can never expire a code a LAN device could still redeem', async () => {
    // Arrange
    const { devices, service, mint } = fixture();
    mint();

    // Act — five wrong guesses from the internet, which is the direct budget's whole size.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      should((await redeemRelayed(service, { code: SECOND_CODE, deviceName: 'phone' })).kind).equal('refused');
    }

    // Assert — the code is ALIVE. This is the entire reason the counters are separate: a fingerprint
    // is public, so a shared budget would let anybody on earth kill a code sitting on somebody's desk.
    should(service.status(PAIRING_ID)?.status).equal('pending');
    const direct = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer');
    should(direct.kind).equal('paired');
    should(devices.records).have.length(1);
  });

  it('R587 should close only the relay path once its own budget is spent', async () => {
    // Arrange
    const { service, mint } = fixture();
    mint();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await redeemRelayed(service, { code: SECOND_CODE, deviceName: 'phone' });
    }

    // Act — the RIGHT code, arriving over the carrier whose budget is spent.
    const relayed = await redeemRelayed(service, { code: CODE, deviceName: 'phone' });

    // Assert — refused there, and still redeemable here.
    should(relayed).deepEqual({ kind: 'refused' });
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('paired');
  });

  it('P27 should never spend the relay budget from the direct path either', async () => {
    // Arrange
    const { service, mint } = fixture();
    mint();

    // Act — the direct budget is exhausted, which expires the code entirely.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await redeemDirect(service, { code: SECOND_CODE, deviceName: 'phone' }, `peer-${attempt}`);
    }

    // Assert — an expired code is gone for everybody. The asymmetry is deliberate: a relayed guesser
    // must not reach the LAN's budget, while the owner's own five guesses still end the code.
    should(service.status(PAIRING_ID)?.status).equal('expired');
    should((await redeemRelayed(service, { code: CODE, deviceName: 'phone' })).kind).equal('refused');
  });

  it('R118 should refuse identically with no code minted, a bad name, and an expired one', async () => {
    // Arrange — nothing has ever been minted, so there is nothing to guess.
    const never = fixture();
    const expired = fixture();
    expired.mint();
    expired.clock.nowMs += 120_000;
    const unusable = fixture();
    unusable.mint();

    // Act
    const refusals = await Promise.all([
      redeemRelayed(never.service, { code: CODE, deviceName: 'phone' }),
      redeemRelayed(expired.service, { code: CODE, deviceName: 'phone' }),
      redeemRelayed(unusable.service, { code: CODE, deviceName: '' }),
      redeemRelayed(unusable.service, { code: 'not-a-code', deviceName: 'phone' }),
    ]);

    // Assert — one answer for every cause. A pre-credential surface the whole internet can reach must
    // not be an oracle, and "no code is minted" is exactly the fact a faster refusal would leak.
    should(refusals).deepEqual([{ kind: 'refused' }, { kind: 'refused' }, { kind: 'refused' }, { kind: 'refused' }]);
  });

  it('R576 should compare in constant time even when there is nothing to compare against', async () => {
    // Arrange — a comparator that records every pair it was given.
    const compared: string[] = [];
    const { service } = fixture({
      compare: (left, right) => {
        compared.push(right);
        return left === right;
      },
    });

    // Act — no code has been minted at all.
    should((await redeemRelayed(service, { code: CODE, deviceName: 'phone' })).kind).equal('refused');

    // Assert — the work happened anyway, against the dummy.
    should(compared).have.length(1);
    should(compared[0]).not.equal(CODE);
  });

  it('should consume the code and refuse when durable storage fails a relayed redemption', async () => {
    // Arrange
    const { devices, service, mint } = fixture();
    devices.failure = new Error('the state home is read-only');
    mint();

    // Act
    const redemption = await redeemRelayed(service, { code: CODE, deviceName: 'phone' });

    // Assert — the same fail-closed answer the direct path gives: the code is spent, nothing paired.
    should(redemption).deepEqual({ kind: 'refused' });
    should(service.status(PAIRING_ID)?.status).equal('expired');
  });
});

describe('PairingService device grants', () => {
  async function paired() {
    const built = fixture();
    built.mint();
    const redemption = await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');
    return built;
  }
  const WIDENED: CapabilityGrants = { ...LIMITED_DEVICE_GRANTS, terminal: { use: true, configure: false } };
  const limited = async () => {
    const built = fixture();
    built.service.mint('limited');
    const redemption = await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    if (redemption.kind !== 'paired') throw new Error('expected a pairing');
    return built;
  };

  it('P37 should give a newly paired device full access behind the unlock, and report it', async () => {
    // Arrange
    const { service } = await paired();

    // Act + Assert
    should(service.deviceGrants(FIRST_DEVICE_ID)).deepEqual(FULL_DEVICE_GRANTS);
    should((await service.devices())[0]?.grants).deepEqual(FULL_DEVICE_GRANTS);
  });

  it('S39 should give a device paired with a limited code fleet.use only, and report it', async () => {
    // Arrange
    const { service } = await limited();

    // Act + Assert
    should(service.deviceGrants(FIRST_DEVICE_ID)).deepEqual(LIMITED_DEVICE_GRANTS);
    should((await service.devices())[0]?.grants).deepEqual(LIMITED_DEVICE_GRANTS);
    // The secret store is not among what a limited device holds; a full one holds it only behind the unlock.
    should(service.deviceGrants(FIRST_DEVICE_ID)?.secrets).deepEqual({ use: false, configure: false });
  });

  it('should write a change to the document first, then to the live grant the boundary reads', async () => {
    // Arrange
    const { service, devices, credentials } = await paired();

    // Act
    const changed = await setGrants(service, FIRST_DEVICE_ID, WIDENED);

    // Assert
    should(changed).be.true();
    should(devices.records[0]?.grants).deepEqual(WIDENED);
    should(credentials.get(FIRST_DEVICE_ID)?.grants).deepEqual(WIDENED);
  });

  it('should change nothing live when the document refuses the write', async () => {
    // Arrange
    const { service, devices, credentials } = await paired();
    devices.failure = new Error('disk unavailable');

    // Act + Assert
    await should(setGrants(service, FIRST_DEVICE_ID, LIMITED_DEVICE_GRANTS)).be.rejectedWith('disk unavailable');
    should(credentials.get(FIRST_DEVICE_ID)?.grants).deepEqual(FULL_DEVICE_GRANTS);
  });

  it('should report a device it does not hold, or one revoked mid-write, as unchanged', async () => {
    // Arrange
    const { service, devices } = await paired();

    // Act
    const unknown = await setGrants(service, SECOND_DEVICE_ID, WIDENED);
    devices.records = [];
    const vanished = await setGrants(service, FIRST_DEVICE_ID, WIDENED);

    // Assert
    should([unknown, vanished]).deepEqual([false, false]);
    should(service.deviceGrants(SECOND_DEVICE_ID)).be.undefined();
  });

  it('should keep a grant change that lands while a sighting is being written', async () => {
    // The sighting's refresh used to copy the record it read BEFORE its write; a grant change made in
    // between would then be undone in memory while the document kept it.
    // Arrange
    const { service, clock, credentials } = await paired();
    clock.nowMs += 61 * 60 * 1_000;

    // Act
    service.seen(FIRST_DEVICE_ID);
    await setGrants(service, FIRST_DEVICE_ID, WIDENED);
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert
    should(credentials.get(FIRST_DEVICE_ID)?.grants).deepEqual(WIDENED);
    should(credentials.get(FIRST_DEVICE_ID)?.lastSeenAt).equal('2026-08-03T13:01:00.000Z');
  });

  it('should not resurrect a device revoked while its sighting was being written', async () => {
    // Arrange
    const { service, clock, credentials } = await paired();
    clock.nowMs += 61 * 60 * 1_000;

    // Act
    service.seen(FIRST_DEVICE_ID);
    credentials.remove(FIRST_DEVICE_ID);
    await Promise.resolve();
    await Promise.resolve();

    // Assert
    should(credentials.get(FIRST_DEVICE_ID)).be.undefined();
  });
});

describe('PairingService full-access codes', () => {
  it('P42 should give the device that redeems a `full` code every capability, and echo the choice at the mint', async () => {
    // Arrange
    const { service } = fixture();
    const minted = service.mint('full');

    // Act
    const redemption = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Assert
    should(redemption.kind).equal('paired');
    should(minted.grants).equal('full');
    should(service.deviceGrants(FIRST_DEVICE_ID)).deepEqual(FULL_DEVICE_GRANTS);
    // The link carries nothing about what the code grants.
    should(minted.pairUrl).not.match(/full|grant/u);
  });

  it('P43 should give a default code’s device full access, and let a newer mint replace the choice', async () => {
    // Arrange
    const { service } = fixture();
    service.mint('limited');
    const minted = service.mint();

    // Act
    await redeemDirect(service, { code: SECOND_CODE, deviceName: 'phone' }, 'peer-one');

    // Assert
    should(minted.grants).equal('full');
    should(service.deviceGrants(FIRST_DEVICE_ID)).deepEqual(FULL_DEVICE_GRANTS);
  });

  it('P45 should give a limited code’s device fleet.use only, and echo the choice at the mint', async () => {
    // Arrange
    const { service } = fixture();
    const minted = service.mint('limited');

    // Act
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    // Assert
    should(minted.grants).equal('limited');
    should(service.deviceGrants(FIRST_DEVICE_ID)).deepEqual(LIMITED_DEVICE_GRANTS);
  });
});

describe('PairingService rows the cases above do not name', () => {
  it('P1 serves no device it was not told to serve, and pairing is the only way one is added', async () => {
    // Arrange
    const { service, mint, devices } = fixture();

    // Act + Assert — before any redemption nothing holds a key, whatever id is asked about.
    should(await service.devices()).be.empty();
    should(await service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
    mint();
    should(await service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer')).kind).equal('paired');
    should(devices.records.map(record => record.id)).deepEqual([FIRST_DEVICE_ID]);
    should(await service.deviceKey(FIRST_DEVICE_ID)).equal(DEVICE_KEY);
  });

  it('P7 keeps the code only in memory: no status, device record or grant notice carries it', async () => {
    // Arrange
    const granted: PairingGrant[] = [];
    const { service, mint, devices } = fixture({
      onGranted: async grant => {
        granted.push(grant);
      },
    });
    const minted = mint();

    // Act
    const pending = service.status(PAIRING_ID);
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer');
    const redeemed = service.status(PAIRING_ID);

    // Assert
    should(minted.code).equal(CODE);
    for (const written of [pending, redeemed, devices.records, granted])
      should(JSON.stringify(written)).not.containEql(CODE);
  });

  it('P8 names a code by a pairing id that is not the code and is not in the link', async () => {
    const { mint, service } = fixture();

    const minted = mint();

    should(minted.pairingId).equal(PAIRING_ID);
    should(minted.pairingId).not.containEql(CODE);
    should(minted.pairUrl).not.containEql(PAIRING_ID);
    should(service.status(PAIRING_ID)).containDeep({ pairingId: PAIRING_ID });
  });

  it('P66 a redemption is credentialed by the code alone: no step-up or grant is asked of the redeeming device', async () => {
    // `redeemInSession` takes the record and its carrier, nothing else: the code and its two-minute life are the
    // whole credential, and the key proof binds it to the session.
    const { mint, service } = fixture();
    mint();

    const redemption = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer');

    should(redemption.kind).equal('paired');
  });

  it('P99 the device limit bounds the new-device notices: a refused redemption tells the observer nothing', async () => {
    // Arrange
    let told = 0;
    const { clock, service } = fixture({
      onGranted: async () => {
        told += 1;
      },
    });
    for (let index = 0; index < PAIRING_MAX_DEVICES; index += 1) {
      if (index % PAIRING_GRANTS_PER_HOUR === 0) clock.nowMs += 60 * 60 * 1_000;
      const code = service.mint().code;
      await redeemDirect(service, { code, deviceName: `d${String(index)}` }, `p${String(index)}`);
    }
    clock.nowMs += 60 * 60 * 1_000;

    // Act
    const refused = await redeemDirect(service, { code: service.mint().code, deviceName: 'extra' }, 'p-extra');

    // Assert
    should(refused.kind).equal('refused');
    should(told).equal(PAIRING_MAX_DEVICES);
  });

  it('R590 the outcome and the audit record of a pairing carry no code, device key or device name', async () => {
    // What a relay could ever be handed is the sealed outcome; what the security log keeps is the audit draft.
    // Arrange
    const drafts: unknown[] = [];
    const service = new AuditedPairingService(
      {
        daemonId: DAEMON_ID,
        daemonName: 'workstation',
        reach: () => ({
          advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
        }),
        carriers: { current: () => CARRIERS },
        clock: new FakeClock(),
        cryptography: new FakeCryptography(),
        devices: new RecordingDevices(),
        credentials: new PairingDeviceRegistry(DAEMON_ID),
      },
      {
        log: async draft => {
          drafts.push(draft);
        },
        alert: { newDevicePaired: async () => undefined },
        failures: () => undefined,
      },
    );
    service.mint();

    // Act
    const wrong = await redeemRelayed(service, { code: SECOND_CODE, deviceName: 'Secret Phone' });
    const right = await redeemRelayed(service, { code: CODE, deviceName: 'Secret Phone' });

    // Assert — the sealed outcome names none of them; the host's own security log names the device (that is what it
    // is for) but never holds a code or a key.
    should(wrong).deepEqual({ kind: 'refused' });
    should(right.kind).equal('paired');
    for (const said of [JSON.stringify(right), JSON.stringify(drafts)]) {
      should(said).not.containEql(CODE);
      should(said).not.containEql(SECOND_CODE);
      should(said).not.containEql(DEVICE_KEY);
    }
    should(JSON.stringify(right)).not.containEql('Secret Phone');
  });

  it('R590 a new-device alert that cannot be sent is reported to the operator and never undoes the pairing', async () => {
    // Arrange
    const reported: string[] = [];
    const service = new AuditedPairingService(
      {
        daemonId: DAEMON_ID,
        daemonName: 'workstation',
        reach: () => ({
          advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
        }),
        carriers: { current: () => CARRIERS },
        clock: new FakeClock(),
        cryptography: new FakeCryptography(),
        devices: new RecordingDevices(),
        credentials: new PairingDeviceRegistry(DAEMON_ID),
      },
      {
        log: async () => undefined,
        alert: {
          newDevicePaired: async () => {
            throw new Error('the push service is down');
          },
        },
        failures: sentence => reported.push(sentence),
      },
    );
    service.mint();

    // Act
    const redemption = await redeemRelayed(service, { code: CODE, deviceName: 'Phone' });
    await Bun.sleep(0);

    // Assert
    should(redemption.kind).equal('paired');
    should(reported).eql(['the other devices could not be told that a device was paired: the push service is down']);
  });
});

describe('AuditedPairingService redeeming a host code', () => {
  const HOST_ID = `fy_device_id_${'7'.padStart(22, 'h')}`;
  const redeemHost = async () => {
    const drafts: { event?: string }[] = [];
    const alerted: PairingGrant[] = [];
    const reported: string[] = [];
    const service = new AuditedPairingService(
      {
        daemonId: DAEMON_ID,
        daemonName: 'workstation',
        reach: () => ({
          advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
        }),
        carriers: { current: () => CARRIERS },
        clock: new FakeClock(),
        cryptography: new FakeCryptography(),
        devices: new RecordingDevices(),
        credentials: new PairingDeviceRegistry(DAEMON_ID),
        hosts: {
          enroll: async () => ({
            ok: true,
            host: { id: HOST_ID, name: 'build box', pairedAt: '2026-08-03T12:00:00.000Z' as never, local: false },
          }),
        },
      },
      {
        log: async draft => void drafts.push(draft),
        alert: {
          newDevicePaired: async grant => {
            alerted.push(grant);
            if (reported.length === 0 && grant.deviceName === 'broken') throw new Error('the push service is down');
          },
        },
        failures: sentence => reported.push(sentence),
      },
    );
    return { service, drafts, alerted, reported };
  };

  it('should alert the other devices that a host was paired, and write no row of its own (Gate wrote host.paired)', async () => {
    // Arrange
    const { service, drafts, alerted } = await redeemHost();
    service.mint('host');

    // Act
    const redemption = await redeemRelayed(service, { code: CODE, deviceName: 'build box' });
    await Bun.sleep(0);

    // Assert
    should(redemption.kind).equal('paired');
    should(drafts).deepEqual([]);
    should(alerted.map(grant => [grant.kind, grant.deviceId, grant.deviceName, grant.carrier])).deepEqual([
      ['host', HOST_ID, 'build box', 'relay'],
    ]);
  });

  it('should report a host alert that cannot be sent as a host, and still pair', async () => {
    // Arrange
    const { service, reported } = await redeemHost();
    service.mint('host');

    // Act
    const redemption = await redeemRelayed(service, { code: CODE, deviceName: 'broken' });
    await Bun.sleep(0);

    // Assert
    should(redemption.kind).equal('paired');
    should(reported).eql(['the other devices could not be told that a host was paired: the push service is down']);
  });
});

describe('a machine the owner renames while the daemon runs', () => {
  it('is called its new name by the next mint, with no restart', () => {
    // Arrange — the runtime hands the name as a getter over the kernel's identity, which follows `config/host.yaml`.
    let name = 'workstation';
    const service = new AuditedPairingService(
      {
        daemonId: DAEMON_ID,
        get daemonName() {
          return name;
        },
        reach: () => ({
          advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
        }),
        carriers: { current: () => CARRIERS },
        clock: new FakeClock(),
        cryptography: new FakeCryptography(),
        devices: new RecordingDevices(),
        credentials: new PairingDeviceRegistry(DAEMON_ID),
      },
      { log: async () => undefined, alert: { newDevicePaired: async () => undefined }, failures: () => undefined },
    );

    // Act
    const before = service.mint().daemonName;
    name = 'pebox';
    const after = service.mint().daemonName;

    // Assert
    should(before).equal('workstation');
    should(after).equal('pebox');
  });
});

describe('PushNewDeviceAlert (every other enrolled browser hears of a new device)', () => {
  const grant = (carrier: 'direct' | 'relay'): PairingGrant => ({
    deviceId: FIRST_DEVICE_ID,
    deviceName: 'Secret Phone',
    carrier,
    kind: 'device',
    createdAt: '2026-08-03T12:00:00.000Z',
  });
  const alertWith = (
    enrolled: readonly string[],
    notify: (dispatch: { readonly payload: unknown }, to?: readonly string[]) => Promise<unknown>,
    reported: string[] = [],
  ) =>
    new PushNewDeviceAlert({ list: async () => enrolled.map(id => ({ id })), notify }, 'workstation', sentence =>
      reported.push(sentence),
    );

  it('sends every enrolled browser a quoted name beside the facts nobody chose, and says how the device arrived', async () => {
    // Arrange
    const sent: Array<{ payload: Record<string, unknown>; to: readonly string[] | undefined }> = [];
    const alert = alertWith(['push-a', 'push-b'], async (dispatch, to) => {
      sent.push({ payload: dispatch.payload as Record<string, unknown>, to });
    });

    // Act
    await alert.newDevicePaired(grant('relay'));
    await alert.newDevicePaired(grant('direct'));

    // Assert
    should(sent.map(each => each.to)).eql([
      ['push-a', 'push-b'],
      ['push-a', 'push-b'],
    ]);
    const [relayed, local] = sent.map(each => each.payload);
    should(relayed).containEql({ kind: 'device-paired', title: 'A new device was paired', url: '/', count: 1 });
    should(String(relayed?.body)).containEql('“Secret Phone”');
    should(String(relayed?.body)).containEql('with workstation over the relay at Mon, Aug 3, 5:00 AM PDT');
    should(String(local?.body)).containEql('with workstation on the local network at');
    should(relayed?.eventKey).equal(`device-paired:${FIRST_DEVICE_ID}`);
  });

  it('words a HOST alert as a host, and says where to revoke it', async () => {
    // Arrange
    const sent: Array<Record<string, unknown>> = [];
    const alert = alertWith(['push-a'], async dispatch => {
      sent.push(dispatch.payload as Record<string, unknown>);
    });

    // Act
    await alert.newDevicePaired({ ...grant('relay'), kind: 'host', deviceName: 'build box' });

    // Assert
    should(sent[0]).containEql({ kind: 'device-paired', title: 'A new host was linked' });
    should(String(sent[0]?.body)).containEql('A host calling itself “build box”');
    should(String(sent[0]?.body)).containEql('revoke it in Settings › Linked hosts');
    should(String(sent[0]?.body)).not.containEql('remove it in Settings.');
  });

  it('sends nothing when no browser is enrolled, and says nothing about it', async () => {
    const reported: string[] = [];
    let sends = 0;
    const alert = alertWith(
      [],
      async () => {
        sends += 1;
      },
      reported,
    );
    await alert.newDevicePaired(grant('direct'));
    should(sends).equal(0);
    should(reported).eql([]);
  });

  it('reports a push that fails to the operator, naming the device by its short id, and never throws', async () => {
    const reported: string[] = [];
    const alert = alertWith(
      ['push-a'],
      async () => {
        throw new Error('the push service refused');
      },
      reported,
    );
    await alert.newDevicePaired(grant('direct'));
    should(reported).have.length(1);
    should(reported[0]).containEql('could not be told that device');
    should(reported[0]).containEql('the push service refused');
    should(reported[0]).not.containEql('Secret Phone');
  });
});

/**
 * WHEN A PAIRING CODE WAS LIVE is the daemon's own fact (docs/pairing.md, "Never show it to an agent"): the agent browser
 * refuses what a page showed while one could be on it, and a page script cannot write this.
 */
describe('PairingService live window', () => {
  const MINUTE = 60_000;

  it('should be live from the mint, before the answer is read, and not before', async () => {
    const { clock, service } = fixture();
    const before = clock.nowMs;
    should(service.liveWindow.live()).be.false();
    should(service.liveWindow.liveSince(before)).be.false();

    service.mint();

    should(service.liveWindow.live()).be.true();
    should(service.liveWindow.liveSince(before)).be.true();
  });

  it('should keep an interval after a REDEMPTION consumes the code, and end it', async () => {
    const { clock, service } = fixture();
    const mintedAt = clock.nowMs;
    service.mint();
    clock.nowMs += 10_000;

    const result = await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer');

    should(result.kind).equal('paired');
    clock.nowMs += 10_000;
    should(service.liveWindow.live()).be.false();
    should(service.liveWindow.liveSince(mintedAt)).be.true();
    should(service.liveWindow.liveSince(mintedAt + 10_000)).be.true();
    should(service.liveWindow.liveSince(mintedAt + 10_001)).be.false();
  });

  it('should end by DEADLINE with no request asking, and keep the interval', async () => {
    const { clock, service } = fixture();
    const mintedAt = clock.nowMs;
    service.mint();

    clock.nowMs = mintedAt + 3 * MINUTE;

    should(service.liveWindow.live()).be.false();
    should(service.liveWindow.liveSince(mintedAt + MINUTE)).be.true();
    should(service.liveWindow.liveSince(mintedAt + 2 * MINUTE + 1)).be.false();
  });

  it('should end on REVOKE', async () => {
    const { clock, service } = fixture();
    const mintedAt = clock.nowMs;
    service.mint();
    clock.nowMs += 5_000;

    service.revoke(PAIRING_ID);
    clock.nowMs += 5_000;

    should(service.liveWindow.live()).be.false();
    should(service.liveWindow.liveSince(mintedAt)).be.true();
    should(service.liveWindow.liveSince(mintedAt + 5_001)).be.false();
  });

  it("should keep the replaced code's interval when a second mint replaces it, and stay live", async () => {
    const { clock, service } = fixture();
    const first = clock.nowMs;
    service.mint();
    clock.nowMs += 5_000;
    service.mint();
    clock.nowMs += 5_000;

    should(service.liveWindow.live()).be.true();
    should(service.liveWindow.liveSince(first)).be.true();
    service.revoke(SECOND_PAIRING_ID);
    clock.nowMs += 1;
    should(service.liveWindow.live()).be.false();
  });

  it('should end when the DIRECT guess budget is spent, but NOT when only the relay budget is', async () => {
    const { clock, service } = fixture();
    service.mint();
    for (let attempt = 0; attempt < 5; attempt++)
      await redeemRelayed(service, { code: 'ZZZZ-ZZZZ', deviceName: 'phone' });
    should(service.liveWindow.live()).be.true();

    for (let attempt = 0; attempt < 5; attempt++)
      await redeemDirect(service, { code: 'ZZZZ-ZZZZ', deviceName: 'phone' }, `peer-${String(attempt)}`);
    clock.nowMs += 1;

    should(service.liveWindow.live()).be.false();
  });

  it('should end through a status poll that finds the deadline passed', async () => {
    const { clock, service } = fixture();
    const mintedAt = clock.nowMs;
    service.mint();
    clock.nowMs = mintedAt + 5 * MINUTE;

    should(service.status(PAIRING_ID)?.status).equal('expired');

    should(service.liveWindow.live()).be.false();
    should(service.liveWindow.liveSince(mintedAt + 2 * MINUTE + 1)).be.false();
  });

  it('should answer only yes or no: the view has no way to say a code or an id', async () => {
    const { service } = fixture();
    service.mint();

    should(
      Object.keys(service.liveWindow)
        .filter(key => !key.startsWith('#'))
        .sort(),
    ).eql([]);
    should(service.liveWindow.live()).be.true();
    should(JSON.stringify(service.liveWindow)).not.containEql(CODE);
    should(JSON.stringify(service.liveWindow)).not.containEql(PAIRING_ID);
  });
});

describe('PairingService code lifetime (a try build lives two hours, every other build two minutes)', () => {
  const MINUTE = 60_000;

  it('should mint a two-minute code in a normal build, and refuse it one second late', async () => {
    const { service, clock, mint } = fixture();
    const minted = mint();
    should(minted.ttlSeconds).equal(120);
    should(minted.expiresAt).equal('2026-08-03T12:02:00.000Z');
    clock.nowMs += 2 * MINUTE;
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('refused');
  });

  it('should mint a two-hour code in a try build, redeemable at 119 minutes and refused at 120', async () => {
    const { service, clock, mint } = fixture({ codeTtlSeconds: 7_200 });
    const minted = mint();
    should(minted.ttlSeconds).equal(7_200);
    should(minted.expiresAt).equal('2026-08-03T14:00:00.000Z');
    clock.nowMs += 119 * MINUTE;
    should(service.status(PAIRING_ID)?.status).equal('pending');
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('paired');

    const late = fixture({ codeTtlSeconds: 7_200 });
    late.mint();
    late.clock.nowMs += 120 * MINUTE;
    should((await redeemDirect(late.service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('refused');
  });

  it('should keep a two-hour code single use', async () => {
    const { service, mint } = fixture({ codeTtlSeconds: 7_200 });
    mint();
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('paired');
    should(
      (await redeemDirect(service, { code: CODE, deviceName: 'again' }, 'lan-peer', { deviceKey: SECOND_DEVICE_KEY }))
        .kind,
    ).equal('refused');
  });

  it('should still replace a two-hour code with the next mint', async () => {
    const { service, cryptography, mint } = fixture({ codeTtlSeconds: 7_200 });
    mint();
    cryptography.pairingCode = () => SECOND_CODE;
    mint();
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('refused');
  });

  it('should give a two-hour code the same five guesses a two-minute code has: the budget is a count, not a rate', async () => {
    const { service, mint } = fixture({ codeTtlSeconds: 7_200 });
    mint();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await redeemRelayed(service, { code: SECOND_CODE, deviceName: 'phone' });
    }
    // Five wrong relayed guesses close the relay path for the whole hour, however slowly they came.
    should(await redeemRelayed(service, { code: CODE, deviceName: 'phone' })).deepEqual({ kind: 'refused' });
    // …and the five DIRECT guesses end the code outright, the same as at two minutes.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await redeemDirect(service, { code: SECOND_CODE, deviceName: 'phone' }, 'lan-peer');
    }
    should(service.status(PAIRING_ID)?.status).equal('expired');
  });

  it('should spread guesses over the hour without earning more of them', async () => {
    const { service, clock, mint } = fixture({ codeTtlSeconds: 7_200 });
    mint();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      clock.nowMs += 10 * MINUTE;
      await redeemDirect(service, { code: SECOND_CODE, deviceName: 'phone' }, 'lan-peer');
    }
    should((await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'lan-peer')).kind).equal('refused');
  });
});

describe('PairingService redeeming a host code', () => {
  const enrolling = (outcome: Enrolled | Error): { hosts: HostEnroller; asked: { name: string; key: string }[] } => {
    const asked: { name: string; key: string }[] = [];
    return {
      asked,
      hosts: {
        enroll: async input => {
          asked.push(input);
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      },
    };
  };
  const HOST: Enrolled = {
    ok: true,
    host: {
      id: `fy_device_id_${'7'.padStart(22, 'h')}`,
      name: 'build box',
      pairedAt: '2026-08-03T12:00:00.000Z' as never,
      local: false,
    },
  };

  it('should pair the key as a HOST, never as a device, and answer the host id', async () => {
    // Arrange
    const granted: unknown[] = [];
    const { hosts, asked } = enrolling(HOST);
    const { service, devices } = fixture({ hosts, onGranted: async grant => void granted.push(grant) });
    should(service.mint('host').grants).equal('host');

    // Act
    const actual = await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer');

    // Assert
    should(actual.kind).equal('paired');
    should(actual.kind === 'paired' && actual.response.deviceId).equal(`fy_device_id_${'7'.padStart(22, 'h')}`);
    should(asked).deepEqual([{ name: 'build box', key: DEVICE_KEY }]);
    should(devices.records).deepEqual([]);
    should(await service.devices()).deepEqual([]);
    should(actual.kind === 'paired' && actual.host).equal(true);
    should(granted).deepEqual([
      {
        deviceId: `fy_device_id_${'7'.padStart(22, 'h')}`,
        deviceName: 'build box',
        carrier: 'direct',
        createdAt: granted.length === 1 ? (granted[0] as PairingGrant).createdAt : '',
        kind: 'host',
      },
    ]);
    should(service.status(PAIRING_ID)?.status).equal('redeemed');
  });

  it('should refuse a host name Gate would refuse BEFORE the code is spent, so a corrected name still pairs', async () => {
    // Arrange: 65 characters is a valid pairing name and one too many for a host name
    const { hosts, asked } = enrolling(HOST);
    const { service, devices } = fixture({ hosts });
    service.mint('host');

    // Act
    const tooLong = await redeemDirect(service, { code: CODE, deviceName: 'h'.repeat(65) }, 'peer');
    const corrected = await redeemDirect(service, { code: CODE, deviceName: 'h'.repeat(64) }, 'peer');

    // Assert
    should(tooLong.kind).equal('refused');
    should(corrected.kind).equal('paired');
    should(asked).deepEqual([{ name: 'h'.repeat(64), key: DEVICE_KEY }]);
    should(devices.records).deepEqual([]);
  });

  it('should still take a 65 to 100 character name for a DEVICE code', async () => {
    // Arrange
    const { service } = fixture({ hosts: enrolling(HOST).hosts });
    service.mint();

    // Act
    const actual = await redeemDirect(service, { code: CODE, deviceName: 'p'.repeat(100) }, 'peer');

    // Assert
    should(actual.kind).equal('paired');
    should(actual.kind === 'paired' && actual.host).equal(undefined);
  });

  it('should answer a host mint with no form, whatever the mint was handed: a host is not a device', () => {
    // Arrange
    const { service } = fixture({ hosts: enrolling(HOST).hosts });

    // Act
    const minted = service.mint('host', 'phone');

    // Assert
    should(minted.grants).equal('host');
    should('form' in minted).be.false();
  });

  it('should keep a WORKER code a worker: the host registry is never asked, whatever set was named beside it', async () => {
    // Arrange
    const { hosts, asked } = enrolling(HOST);
    const { service, devices } = fixture({ hosts });
    const minted = service.mint('host', undefined, 'worker');

    // Act
    const actual = await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer');

    // Assert
    should(minted.grants).equal('none');
    should(actual.kind).equal('paired');
    should(asked).deepEqual([]);
    should(devices.records[0]?.platform).equal('worker');
  });

  it('should tell the observer about a device grant with its kind, and about a host grant as a host', async () => {
    // Arrange
    const granted: { kind?: string }[] = [];
    const { hosts } = enrolling(HOST);
    const { service } = fixture({ hosts, onGranted: async grant => void granted.push(grant) });

    // Act
    service.mint('host');
    await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer');
    service.mint();
    await redeemDirect(service, { code: SECOND_CODE, deviceName: 'phone' }, 'peer-two');

    // Assert
    should(granted.map(grant => grant.kind)).deepEqual(['host', 'device']);
  });

  it.each([
    ['no host registry', undefined],
    ['a registry that refuses', enrolling({ ok: false, refusal: 'key-in-use' }).hosts],
    ['a registry that throws', enrolling(new Error('down')).hosts],
  ])('should refuse like a wrong code when there is %s, and spend the code', async (_label, hosts) => {
    // Arrange
    const { service, devices } = fixture(hosts === undefined ? {} : { hosts });
    service.mint('host');

    // Act
    const refused = await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer');
    const retried = await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer-two');

    // Assert
    should(refused.kind).equal('refused');
    should(retried.kind).equal('refused');
    should(devices.records).deepEqual([]);
  });
});

describe('PairingService workers (W1: a machine that dials in, holding nothing)', () => {
  const DAY_MS = 24 * 60 * 60 * 1_000;
  const worker = async (options: Parameters<typeof fixture>[0] = {}) => {
    const built = fixture(options);
    const minted = built.service.mint('full', 'laptop', 'worker');
    const redemption = await redeemDirect(built.service, { code: CODE, deviceName: 'build box' }, 'peer-one');
    return { ...built, minted, redemption };
  };

  it('W7 mints a worker code that echoes the kind and says it grants nothing, whatever set was named', () => {
    const { service } = fixture();

    const minted = service.mint('full', 'laptop', 'worker');

    should(minted.kind).equal('worker');
    should(minted.grants).equal('none');
    should(service.mint().kind).equal('device');
  });

  it('W8 records platform worker with EVERY grant off, and the observer is told it is a worker', async () => {
    const seen: PairingGrant[] = [];
    const { service, devices, redemption } = await worker({
      onGranted: async grant => {
        seen.push(grant);
      },
    });

    should(redemption.kind).equal('paired');
    should(devices.records[0]?.platform).equal('worker');
    should(service.deviceGrants(FIRST_DEVICE_ID)).deepEqual(NO_DEVICE_GRANTS);
    should(Object.values(NO_DEVICE_GRANTS).every(grant => !grant.use && !grant.configure)).be.true();
    should(seen.map(grant => grant.kind)).deepEqual(['worker']);
    should(service.isWorker(FIRST_DEVICE_ID)).be.true();
  });

  it('W9 a device redeemed from a device code is still a browser, and is not a worker', async () => {
    const { service, devices } = fixture();
    service.mint();
    await redeemDirect(service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    should(devices.records[0]?.platform).equal('browser');
    should(service.isWorker(FIRST_DEVICE_ID)).be.false();
    should(service.isWorker(SECOND_DEVICE_ID)).be.false();
  });

  it('W10 lists a worker as a worker in the device list, with no grants', async () => {
    const { service } = await worker();

    const listed = await service.devices();

    should(listed.map(entry => entry.platform)).deepEqual(['worker']);
    should(listed[0]?.grants).deepEqual(NO_DEVICE_GRANTS);
  });

  it('W11 never idles out while its link is live, and counts its idle period from the day the link ended', async () => {
    let linked = true;
    const { service, clock } = await worker({ linked: () => linked });

    clock.nowMs += 90 * DAY_MS;
    const whileLinked = await service.deviceKey(FIRST_DEVICE_ID);
    const listedWhileLinked = await service.devices();
    // The link ends: it was last seen NOW, so thirty days run from here and not from the pairing.
    linked = false;
    service.linkEnded(FIRST_DEVICE_ID);
    clock.nowMs += 29 * DAY_MS;
    const afterTwentyNineDays = await service.deviceKey(FIRST_DEVICE_ID);
    clock.nowMs += 2 * DAY_MS;
    const afterThirtyOne = await service.deviceKey(FIRST_DEVICE_ID);

    should(whileLinked).equal(DEVICE_KEY);
    should(listedWhileLinked).have.length(1);
    should(afterTwentyNineDays).equal(DEVICE_KEY);
    should(afterThirtyOne).be.undefined();
  });

  it('W12 a worker with no link expires at thirty days like any device', async () => {
    const { service, clock } = await worker({ linked: () => false });

    clock.nowMs += 31 * DAY_MS;

    should(await service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
  });

  it('W13 a live link keeps only a WORKER alive: a browser tab that holds a link idles out as before', async () => {
    const built = fixture({ linked: () => true });
    built.service.mint();
    await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');

    built.clock.nowMs += 31 * DAY_MS;

    should(await built.service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
  });

  it('W14 a link ending says nothing for a browser: only a worker is seen at the disconnect', async () => {
    const built = fixture();
    built.service.mint();
    await redeemDirect(built.service, { code: CODE, deviceName: 'phone' }, 'peer-one');
    built.clock.nowMs += 20 * DAY_MS;

    built.service.linkEnded(FIRST_DEVICE_ID);
    built.clock.nowMs += 11 * DAY_MS;

    should(await built.service.deviceKey(FIRST_DEVICE_ID)).be.undefined();
  });

  it('W15 a worker still counts toward the device ceiling and the hourly grant limit', async () => {
    const built = fixture();
    for (let index = 0; index < PAIRING_MAX_DEVICES; index += 1)
      built.credentials.add({
        id: `fy_device_id_${String(index).padStart(22, 'x')}`,
        daemonId: DAEMON_ID,
        name: 'someone',
        platform: 'browser',
        createdAt: '2026-08-03T12:00:00.000Z',
        lastSeenAt: '2026-08-03T12:00:00.000Z',
        publicKey: DEVICE_KEY,
        grants: FULL_DEVICE_GRANTS,
      });
    built.service.mint('full', 'laptop', 'worker');

    should((await redeemDirect(built.service, { code: CODE, deviceName: 'build box' }, 'peer-one')).kind).equal(
      'refused',
    );
  });
});

describe('AuditedPairingService workers (worker.registered / worker.revoked)', () => {
  const build = () => {
    const drafts: { event: string; subject?: string; detail?: Record<string, unknown> }[] = [];
    const clock = new FakeClock();
    const service = new AuditedPairingService(
      {
        daemonId: DAEMON_ID,
        daemonName: 'workstation',
        reach: () => ({
          advertisement: { kind: 'address', url: 'https://workstation.example.test', origin: 'operator' },
        }),
        carriers: { current: () => CARRIERS },
        clock,
        cryptography: new FakeCryptography(),
        devices: new RecordingDevices(),
        credentials: new PairingDeviceRegistry(DAEMON_ID),
      },
      {
        log: async draft => {
          drafts.push(draft as never);
        },
        alert: { newDevicePaired: async () => undefined },
        failures: () => undefined,
      },
    );
    return { service, drafts, clock };
  };

  it('W16 writes worker.registered, with the worker id and never device.paired, when a worker is let in', async () => {
    const { service, drafts } = build();
    service.mint('full', 'laptop', 'worker');

    await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer-one');

    should(drafts.map(draft => draft.event)).deepEqual(['worker.registered']);
    should(drafts[0]?.subject).equal(FIRST_DEVICE_ID);
  });

  it('W17 writes worker.revoked when an owner removes a worker, and device.revoked is not written for a worker by the service', async () => {
    const { service, drafts } = build();
    service.mint('full', 'laptop', 'worker');
    await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer-one');
    drafts.length = 0;

    const removed = await service.revokeDevice(FIRST_DEVICE_ID, 'device:fy_device_id_owner');

    should(removed).be.true();
    should(drafts.map(draft => draft.event)).deepEqual(['worker.revoked']);
    should(drafts[0]?.detail).deepEqual({ reason: 'revoked' });
  });

  it('W18 writes worker.revoked for an idle expiry too, and a browser is still device.paired then device.expired', async () => {
    const { service, drafts, clock } = build();
    service.mint('full', 'laptop', 'worker');
    await redeemDirect(service, { code: CODE, deviceName: 'build box' }, 'peer-one');
    clock.nowMs += 31 * 24 * 60 * 60 * 1_000;
    await service.expireIdleDevices();
    service.mint();
    await redeemDirect(service, { code: SECOND_CODE, deviceName: 'phone' }, 'peer-two');
    clock.nowMs += 31 * 24 * 60 * 60 * 1_000;
    await service.expireIdleDevices();

    should(drafts.map(draft => draft.event)).deepEqual([
      'worker.registered',
      'worker.revoked',
      'device.paired',
      'device.expired',
    ]);
    should(drafts[1]?.detail).deepEqual({ reason: 'idle-expiry' });
  });
});
