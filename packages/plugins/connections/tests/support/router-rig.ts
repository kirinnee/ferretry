/**
 * The browser carrier router (`app/carriers/router.ts`) as the shell's carrier, through the production path: the
 * shell's `connector` and sealed sessions, Connections' socket walk, and the REAL kernel session layer, with a paired
 * device the kernel admits. Only the network and the timers are scripted. Shared by the router's suites.
 */
import { onTestFinished } from 'bun:test';
import type { PairedDaemon } from '@ferretry/app';
import { connector, fakeDeviceClaims, WebCryptoRelayCrypto } from '@ferretry/app/testing';
import type { BrowserSocket } from '../../app/adapters/browser-relay-dial.ts';
import { CarrierRouter, type CarrierRouterDependencies } from '../../app/carriers/router.ts';
import type { CarrierPreference } from '../../app/lib/carrier-preference.ts';
import { busyRetryDelayMs } from '../../app/lib/keepalive-timing.ts';
import { BrowserNetwork, HandTimers, type ScriptedHost } from './browser-network.ts';
import { type KernelFixture, kernelFixture } from './kernel-session.ts';

const shellCrypto = new WebCryptoRelayCrypto();
const DIRECT = 'https://laptop.example.test';

export interface Rig {
  readonly fx: KernelFixture;
  readonly network: BrowserNetwork;
  readonly timers: HandTimers;
  readonly router: CarrierRouter;
  readonly daemon: PairedDaemon;
  readonly connect: (target?: PairedDaemon) => ReturnType<ReturnType<typeof connector>>;
}

export async function rig(
  hosts: Record<string, ScriptedHost>,
  carriers: readonly unknown[],
  preference: CarrierPreference | (() => CarrierPreference) = 'auto',
  hosted: string | null = null,
  openSocket?: (network: BrowserNetwork, fx: KernelFixture) => (url: string) => BrowserSocket,
  /** More router dependencies (a WebRTC dialer, an introducer, a clock); they may override the defaults above. */
  extra:
    | Partial<CarrierRouterDependencies>
    | ((fx: KernelFixture, network: BrowserNetwork, timers: HandTimers) => Partial<CarrierRouterDependencies>) = {},
): Promise<Rig> {
  const fx = await kernelFixture();
  const device = await fx.paired();
  const network = new BrowserNetwork(fx, hosts);
  const timers = new HandTimers();
  const router = new CarrierRouter({
    openSocket: openSocket?.(network, fx) ?? network.openSocket,
    after: timers.after,
    now: () => 0,
    preference: typeof preference === 'function' ? preference : () => preference,
    hostedRelay: async () => hosted ?? undefined,
    ...(typeof extra === 'function' ? extra(fx, network, timers) : extra),
  });
  const daemon: PairedDaemon = {
    daemon: fx.daemonId,
    machine: 'laptop',
    deviceId: device.deviceId,
    address: DIRECT,
    // A pairing made by the current code over the direct address: the positive mark the fallback requires.
    pairedOver: 'direct',
    carriers: [...carriers],
    pairedAt: 1,
    lastSelectedAt: 1,
  };
  const claims = fakeDeviceClaims({
    claims: {
      [fx.daemonId]: {
        deviceId: device.deviceId,
        key: shellCrypto.deviceKeyHandle(device.privateKey),
        appSession: device.appSession,
      },
    },
  });
  const connect = (target: PairedDaemon = daemon) =>
    connector({
      wait: async () => {},
      crypto: shellCrypto,
      claims,
      carriers: [router.dialer()],
      direct: () => {
        throw new Error('the shell’s own direct dial is not used once Connections registered a carrier');
      },
    })(target);
  return { fx, network, timers, router, daemon, connect };
}

export const carriedOver = (fx: KernelFixture): readonly string[] =>
  fx.requests.map(
    request => `${request.path} ${request.arrival.kind === 'carried' ? request.arrival.carrier : 'local'}`,
  );

/**
 * For a suite that is not about the redial of an address that is only busy (`proving-places.ts`): with `random` fixed at
 * 0.5 its wait is exactly 300 ms and passes at once, and every other timer stays in hand.
 */
export const promptRedials = (timers: HandTimers): Partial<CarrierRouterDependencies> => ({
  random: () => 0.5,
  after: (ms, run) => (ms === 300 ? void setTimeout(run, 0) : timers.after(ms, run)),
});

/**
 * For a suite that is not about the retry itself: a refused-full leg's waits (with no jitter spread — `random` is
 * fixed, at 0.5 exactly 375, 750, 1500 and 3000 ms) pass at once, and every other timer stays in hand.
 */
export const promptBusyRetries = (timers: HandTimers, random = 0.5): Partial<CarrierRouterDependencies> => {
  const waits = [0, 1, 2, 3].map(retry => busyRetryDelayMs(retry, random));
  return {
    random: () => random,
    after: (ms, run) => (waits.includes(ms) ? void setTimeout(run, 0) : timers.after(ms, run)),
  };
};

/**
 * Waits until `done` holds, or the test is over (then it says what it was waiting for). A fixed `pause()` is a guess about how
 * long sealing and delivery take, and a busy server outlasts it.
 */
export const until = async (done: () => boolean, what: string): Promise<void> => {
  let over = false;
  onTestFinished(() => {
    over = true;
  });
  while (!over && !done()) await new Promise(resolve => setTimeout(resolve, 1));
  if (over && !done()) console.warn(`router-rig: the test ended while waiting for ${what}`);
};
/** True once a deadline of exactly `ms` is armed `count` times: the walk is parked on it. */
export const armed = (timers: { pending: readonly { ms: number }[] }, ms: number, count = 1): (() => boolean) => {
  return () => timers.pending.filter(timer => timer.ms === ms).length >= count;
};
