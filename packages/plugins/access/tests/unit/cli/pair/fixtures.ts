import type { Instant } from '@ferretry/std';
import {
  type DeviceForm,
  type PairingCodeMintResponse,
  PairingCodeMintResponseSchema,
  type PairingCodeStatusResponse,
  type PairingGrantSet,
  type PairingId,
  type PairingInvitationLink,
  pairingLinkUrl,
} from '../../../../contract/index.ts';
import type {
  IBrowserOpener,
  IPairClock,
  IPairExit,
  IPairGateway,
  IPairProgress,
  IPairRedirectSweeper,
  IPairScreen,
  IQrEncoder,
  ITerminalSize,
} from '../../../../cli/lib/pair/ports.ts';

export const DAEMON_ID = `fy_daemon_${'a'.repeat(43)}`;
export const PAIRING_ID = `fy_pair_${'c'.repeat(22)}` as PairingId;
export const DAEMON_URL = 'https://box.tailnet-abc.ts.net';
export const CODE = '7F3K-Q2ND';
export const PAIR_URL = `https://ferretry.pages.dev/pair#v1;url=${encodeURIComponent(DAEMON_URL)};code=${CODE};fp=${encodeURIComponent(DAEMON_ID)}`;

const LOCAL_DAEMON_URL = 'http://127.0.0.1:7431';
export const LOCAL_PAIR_URL = `https://ferretry.pages.dev/pair#v1;url=${encodeURIComponent(LOCAL_DAEMON_URL)};code=${CODE};fp=${encodeURIComponent(DAEMON_ID)}`;

const minted = {
  pairingId: PAIRING_ID,
  code: CODE,
  ttlSeconds: 120,
  expiresAt: '2026-08-03T21:02:00.000Z',
  daemonId: DAEMON_ID,
  daemonName: 'workstation',
  grants: 'full',
} as const;

/**
 * A mint as the daemon really answers it — built through the protocol schema, so a fixture can never
 * drift into a shape the daemon could not produce.
 *
 * THREE OF THEM, because there are three answers and only one of them draws a QR. The two below are
 * not error cases: a loopback-bound daemon and a wildcard-bound one are both working daemons, and a
 * screen tested against the dialable one alone is exactly how a dead QR shipped.
 */
export const MINT: PairingCodeMintResponse = PairingCodeMintResponseSchema.parse({
  ...minted,
  daemonUrl: DAEMON_URL,
  pairUrl: PAIR_URL,
  reach: 'any-device',
});

/** A daemon whose address is right for a browser on its own machine and dead on a phone. */
export const LOCAL_ONLY_MINT: PairingCodeMintResponse = PairingCodeMintResponseSchema.parse({
  ...minted,
  daemonUrl: LOCAL_DAEMON_URL,
  pairUrl: LOCAL_PAIR_URL,
  reach: 'local-only',
});

/** The rendezvous a local-only daemon discovered, and which a scanning device can discover too. */
export const DISCOVERED_RELAY_URL = 'wss://relay.example';

/**
 * The SAME link the plain local-only mint carries, and that is the fixture's whole point.
 *
 * Built through `pairingLinkUrl` rather than by hand, because the schema requires the fragment to be
 * exactly what the codec would write for this daemon, code and fingerprint — a hand-rolled string is
 * the second opinion that codec exists to make unnecessary. The rendezvous is deliberately absent
 * from it: it is disclosed beside the link, never inside it.
 */
export const RELAY_PAIR_URL = pairingLinkUrl('https://ferretry.pages.dev/pair', {
  daemonUrl: LOCAL_DAEMON_URL,
  code: CODE,
  daemonId: DAEMON_ID,
});

/**
 * A daemon whose direct address is loopback — right for a browser on its own machine, dead on any
 * other — but which dials a rendezvous a fresh device can DISCOVER, so a DIFFERENT device can still
 * redeem this link. `reach: 'local-only'` still describes the direct address alone;
 * `invitationRedeemableByAnotherDevice` is what turns the disclosure into a QR.
 */
export const RELAY_LOCAL_ONLY_MINT: PairingCodeMintResponse = PairingCodeMintResponseSchema.parse({
  ...minted,
  daemonUrl: LOCAL_DAEMON_URL,
  pairUrl: RELAY_PAIR_URL,
  reach: 'local-only',
  discoveredRelayUrl: DISCOVERED_RELAY_URL,
});

/** A daemon with no address to hand out at all. The code is still live; there is nowhere to point it. */
export const NO_LINK_MINT: PairingCodeMintResponse = PairingCodeMintResponseSchema.parse({
  ...minted,
  refusal: 'wildcard-bind',
});

/**
 * A mint with one field of its link bent, BYPASSING the protocol schema the way a rogue daemon would.
 *
 * The schema is what the daemon must satisfy; a client that trusts it blindly is a client that hands
 * the phone whatever a compromised or mis-built daemon says. These fixtures exist to drive the checks
 * that run anyway.
 */
export const bentMint = (overrides: Partial<PairingInvitationLink>): PairingCodeMintResponse =>
  ({
    ...minted,
    daemonUrl: DAEMON_URL,
    pairUrl: PAIR_URL,
    reach: 'any-device',
    ...overrides,
  }) as PairingCodeMintResponse;

/** The instant two minutes before the fixture mint dies. */
export const MINTED_AT = Date.parse('2026-08-03T21:00:00.000Z');

export class CapturingScreen implements IPairScreen {
  readonly writes: string[] = [];

  write(text: string): void {
    this.writes.push(text);
  }

  get text(): string {
    return this.writes.join('\n');
  }
}

export class RecordingProgress implements IPairProgress {
  readonly events: string[] = [];

  start(text: string): void {
    this.events.push(`start:${text}`);
  }

  succeed(text: string): void {
    this.events.push(`succeed:${text}`);
  }

  fail(text: string): void {
    this.events.push(`fail:${text}`);
  }

  /** The last settled line, which is the one the operator is left looking at. */
  get ending(): string | undefined {
    return this.events.filter(event => !event.startsWith('start:')).at(-1);
  }
}

export class CapturingExit implements IPairExit {
  code: number | undefined;

  setExitCode(code: number): void {
    this.code = code;
  }
}

/** A clock that only moves when a sleep is awaited, so a two-minute countdown costs no time. */
export class FakeClock implements IPairClock {
  readonly slept: number[] = [];

  constructor(private current = MINTED_AT) {}

  now(): number {
    return this.current;
  }

  async sleep(milliseconds: number): Promise<void> {
    this.slept.push(milliseconds);
    this.current += milliseconds;
    await Promise.resolve();
  }
}

export class StubQrEncoder implements IQrEncoder {
  readonly requests: Array<{ value: string; size: string }> = [];

  constructor(private readonly rendered = '█▀█\n█▄█') {}

  async encode(value: string, size: 'compact' | 'large'): Promise<string> {
    this.requests.push({ value, size });
    return await Promise.resolve(this.rendered);
  }
}

export class FixedTerminalSize implements ITerminalSize {
  constructor(private readonly width: number | undefined) {}

  columns(): number | undefined {
    return this.width;
  }
}

/**
 * A daemon that answers the queued statuses in order and repeats the last one forever.
 *
 * A queued `Error` is thrown instead, which is how an unreachable daemon mid-countdown is expressed.
 */
export class ScriptedPairGateway implements IPairGateway {
  minted = 0;
  readonly mintedWith: string[] = [];
  readonly mintedForm: (string | undefined)[] = [];
  /** The kind each mint asked for. */
  readonly mintedKinds: string[] = [];
  readonly polled: string[] = [];
  /** The relay of the owner's own the daemon publishes, and how often it was asked for. */
  relay: string | undefined;
  relayReads = 0;

  constructor(
    private readonly answers: ReadonlyArray<PairingCodeStatusResponse | Error> = [
      { pairingId: PAIRING_ID, status: 'pending', expiresAt: MINT.expiresAt },
    ],
    private readonly mint_: PairingCodeMintResponse | Error = MINT,
  ) {}

  async mint(
    grants: PairingGrantSet,
    form?: DeviceForm,
    kind: 'device' | 'worker' = 'device',
  ): Promise<PairingCodeMintResponse> {
    this.minted += 1;
    this.mintedWith.push(grants);
    this.mintedForm.push(form);
    this.mintedKinds.push(kind);
    if (this.mint_ instanceof Error) throw this.mint_;
    return await Promise.resolve(this.mint_);
  }

  async ownRelay(): Promise<string | undefined> {
    this.relayReads += 1;
    return await Promise.resolve(this.relay);
  }

  async status(pairingId: PairingId): Promise<PairingCodeStatusResponse> {
    this.polled.push(pairingId);
    const answer = this.answers[Math.min(this.polled.length - 1, this.answers.length - 1)];
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error('no scripted answer');
    return await Promise.resolve(answer);
  }
}

/** The `redeemed` status, which is the ending the whole command exists to report. */
export const redeemed = (deviceName = 'Pixel'): PairingCodeStatusResponse => ({
  pairingId: PAIRING_ID,
  status: 'redeemed',
  expiresAt: MINT.expiresAt,
  redeemedAt: '2026-08-03T21:00:30.000Z' as Instant,
  deviceName,
});

/** The `pending` and `expired` statuses, which differ only in what they mean. */
export const pending: PairingCodeStatusResponse = {
  pairingId: PAIRING_ID,
  status: 'pending',
  expiresAt: MINT.expiresAt,
};
export const expired: PairingCodeStatusResponse = {
  pairingId: PAIRING_ID,
  status: 'expired',
  expiresAt: MINT.expiresAt,
};

/**
 * A browser that records what it was asked to open and answers a fixed verdict.
 *
 * The verdict is the interesting axis: a host that CANNOT open a browser is an
 * ordinary host, not a failure, and the controller has to say two different
 * things about the two outcomes without either of them being an error.
 */
export class RecordingBrowserOpener implements IBrowserOpener {
  readonly opened: string[] = [];

  constructor(private readonly succeeds = true) {}

  async open(url: string): Promise<boolean> {
    this.opened.push(url);
    return await Promise.resolve(this.succeeds);
  }
}

/** A mint whose daemon echoes that the device will hold read-and-chat only. */
export const LIMITED_MINT: PairingCodeMintResponse = PairingCodeMintResponseSchema.parse({
  ...MINT,
  grants: 'limited',
});

/** A mint whose daemon echoes that the code pairs a Tail host, and so carries a link for the host's machine. */
export const HOST_MINT: PairingCodeMintResponse = PairingCodeMintResponseSchema.parse({ ...MINT, grants: 'host' });

/** A sweeper that counts how often it was asked, and records what the pairing had done by then. */
export class RecordingRedirectSweeper implements IPairRedirectSweeper {
  sweeps = 0;

  constructor(private readonly onSweep: () => void = () => undefined) {}

  async sweep(): Promise<void> {
    this.sweeps += 1;
    this.onSweep();
    await Promise.resolve();
  }
}
