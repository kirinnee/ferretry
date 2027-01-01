import { type ConnectPorts } from '@ferretry/app';
import { type LinkModePort, publishLinkMode } from '../contract/index.ts';
import { memberCarriers } from './carriers/member-carriers.ts';
import { CarrierRouter, daemonCarriers } from './carriers/router.ts';
import { bundledRelayDirectory, documentRelayDiscovery, relayReadFailed } from './discovery/hosted-relay.ts';
import { CarrierDropLog, browserCarrierDropEnvironment } from './lib/carrier-drops.ts';
import { ConnectionStatsLog } from './lib/connection-stats.ts';
import { browserLinkModeStore } from './features/link-quality/browser-link-mode.ts';
import { CarrierPreferenceStore } from './lib/carrier-preference.ts';
import { carrierWriteBack } from './lib/carrier-write-back.ts';
import { browserConnectionHealthEnvironment, DaemonConnectionHealth } from './lib/connection-health.ts';
import { browserConnectionSignals, type ConnectionSignalEnvironment, watchConnectionSignals } from './lib/connection-signals.ts';
import { IntroducerRegistry } from './lib/introducers.ts';
import { checkTunnelFromHere } from './lib/tunnel-check.ts';
import type { TunnelCheck } from './lib/tunnel-blocked.ts';
import { readTunnelService, type TunnelServiceState } from './lib/tunnel-service.ts';
import { keptTunnel, TunnelSwitchStore } from './lib/tunnel-switch.ts';
import { browserMachineRtt } from './lib/machine-rtt.ts';
import { browserWebRtcDialer, type WebRtcDialer } from './lib/webrtc-carrier.ts';
import { pairingWalk } from './pairing/walk.ts';

/** The document's connect parts, built once per set of shell ports (`registeredConnect` runs once per document). */
export type Connect = ReturnType<typeof buildConnect>;
const built = new WeakMap<ConnectPorts, { readonly connect: Connect; readonly withdrawLinkMode: () => void }>();
export let connect: Connect | undefined;

/**
 * The document's connect parts. Registering them is also what publishes the device's link mode for the other plugins
 * to read (`contract/link-mode.ts`): `buildConnect` alone, which a test or a scratch build calls, never does.
 */
export function connectFor(ports: ConnectPorts): Connect {
  const known = built.get(ports);
  if (known !== undefined) return known.connect;
  const fresh = buildConnect(ports);
  // The mode and the round trip as ever, and the carrier the newest ping crossed: what a picture is paced for (the browser tab reads it).
  const published: LinkModePort = {
    linkMode: fresh.linkMode.linkMode,
    medianRttMs: fresh.linkMode.medianRttMs,
    subscribe: fresh.linkMode.subscribe,
    carrierKind: daemonId => fresh.stats.read(daemonId).carrier,
  };
  built.set(ports, { connect: fresh, withdrawLinkMode: publishLinkMode(published) });
  connect = fresh;
  return fresh;
}

/** The document's connect parts are torn down: the link mode is withdrawn, and readers hear 'normal' again. */
export function releaseConnect(ports: ConnectPorts): void {
  const known = built.get(ports);
  if (known === undefined) return;
  built.delete(ports);
  known.withdrawLinkMode();
  if (connect === known.connect) connect = undefined;
}

/** Builds the document's router and pairing walk from the shell's ports (`registeredConnect`, once per document). */
export function buildConnect(
  ports: ConnectPorts,
  preferences = new CarrierPreferenceStore(),
  signals: ConnectionSignalEnvironment = browserConnectionSignals(),
  webrtc: WebRtcDialer | undefined = browserWebRtcDialer(),
) {
  const discovery = documentRelayDiscovery(ports.directory);
  let tunnelService: Promise<TunnelServiceState> | undefined;
  // The daemon's answer to `GET /v1/carriers` REPLACES what this device stores for it (P51, R170, R186, R210) — except
  // the tunnel, which a refresh does not withdraw by omission (R635).
  const carrierSets = carrierWriteBack(ports.daemons);
  // The clients this half holds, per paired daemon: the one way the router asks a machine anything (R636, §16).
  const introducers = new IntroducerRegistry();
  // The daemon's word on its own tunnel decides what this device keeps: up at a hostname is kept, off or unable to run
  // is forgotten. Its requests are carrier control, so they ride the introducers whatever the preference is (R634).
  const tunnelSwitch = new TunnelSwitchStore({
    control: async (daemon, url, init) => {
      const request = introducers.request(daemon.daemonId);
      if (request === undefined) throw new Error('no client holds this machine yet');
      return await request(url, init);
    },
    observed: (daemon, view) => {
      const tunnel = keptTunnel(view);
      if (tunnel !== undefined) carrierSets.replaceTunnel(daemon.daemonId, tunnel ?? undefined);
    },
  });
  // The one fact of how well this browser reaches each machine, fed by the router's dial results; its reconnect loop's
  // attempt is a real read through the router (R88). Document-lifetime, like the router.
  const health = new DaemonConnectionHealth(
    browserConnectionHealthEnvironment({
      now: ports.now,
      schedule: (run, delayMs) => {
        let live = true;
        ports.after(delayMs, () => {
          if (live) run();
        });
        return () => {
          live = false;
        };
      },
    }),
    // Resolves true when the machine ANSWERED the read: it ends the outage even over a session already accepted.
    daemonId => introducers.read(daemonId),
  );
  // Every held session this browser lost, kept across reloads: what the Connection panel's drops card lists.
  const drops = new CarrierDropLog(browserCarrierDropEnvironment(ports.now));
  // The device's link mode: the round trip of every answered ping and the drops above, under the person's own switch.
  const linkMode = browserLinkModeStore(ports.now, drops);
  // The live figures the Connection card and the slow-connection panel read: only what the sessions already measure.
  const stats = new ConnectionStatsLog({ now: ports.now, drops });
  const router = new CarrierRouter({
    health,
    outages: health,
    drops,
    rtt: linkMode.rtt,
    stats,
    // The last round trip to each machine: how long a direct leg is given, and what a new keepalive assumes.
    machineRtt: browserMachineRtt(),
    openSocket: ports.openSocket,
    after: ports.after,
    now: ports.now,
    // The heartbeat reads a clock that cannot be set back (the shell's `now` is the wall clock).
    monotonic: () => performance.now(),
    preference: preferences.preference,
    chosen: preferences.chosen,
    hostedRelay: discovery.hostedRelay,
    // A directory that was asked and could not answer is not "no relay": the router says it fell back (quietly).
    relayUndetermined: async () => relayReadFailed(await discovery.fallback()),
    ...(webrtc === undefined ? {} : { webrtc }),
    seen: () => globalThis.document?.visibilityState !== 'hidden',
    introduce: daemonId => introducers.request(daemonId),
    stored: daemonId => ports.daemons.get(daemonId),
    introducerLock: daemonId => introducers.lock(daemonId),
    // What a "Tunnel only" walk learned by asking the daemon is kept exactly as a refresh's tunnel is.
    learned: (daemonId, tunnel) => void carrierSets.replaceTunnel(daemonId, tunnel),
    tunnelSwitchedOff: daemonId => {
      const state = tunnelSwitch.state(daemonId);
      return state.kind === 'known' && !state.view.enabled;
    },
    // Read once, and only when something asks: "Tunnel only" with no tunnel to dial.
    tunnelService: async () => {
      tunnelService ??=
        ports.directory === undefined
          ? Promise.resolve<TunnelServiceState>('unavailable')
          : readTunnelService({ directoryUrl: bundledRelayDirectory(), fetcher: ports.directory });
      return await tunnelService;
    },
  });
  // A preference change forgets only that machine's winner; an unpair forgets the machine.
  preferences.subscribe(daemonId => router.rewalk(daemonId));
  // Back online, back in the foreground, a new network: prove every held session is still alive (4 s) rather than
  // waiting for its next ping. Document-lifetime, like the router (`registeredConnect` builds this once per document).
  // A reconnecting machine is retried at once rather than waiting out its backoff (R88). A new network also drops every
  // WebRTC path (R685: no ICE restart; the next dial negotiates afresh over the network the device is on now).
  watchConnectionSignals(signals, {
    reconnecting: () => health.reconnecting(),
    retryNow: daemonId => {
      router.dialAgain(daemonId);
      health.retryNow(daemonId);
    },
    networkChanged: () => {
      webrtc?.networkChanged();
      router.networkChanged();
    },
    checkLiveness: () => router.checkLiveness(),
    askForLife: () => router.askForLife(),
    shown: () => router.shown(),
  });
  ports.daemons.registerCache({
    clearDaemon: daemonId => {
      // First: nothing the router ends may ask through a client of the pairing that is over.
      introducers.clearDaemon(daemonId);
      router.clearDaemon(daemonId);
      health.clearDaemon(daemonId);
      stats.clearDaemon(daemonId);
    },
  });
  const pairing = pairingWalk({ openSocket: ports.openSocket, after: ports.after, hostedRelay: discovery.hostedRelay });
  return {
    router,
    drops,
    linkMode,
    stats,
    preferences,
    discovery,
    pairing,
    carrierSets,
    introducers,
    tunnelSwitch,
    webrtc,
    health,
    /** The clock `health.since` was read from: the outage view measures how long ago against the same one. */
    now: ports.now,
    daemons: ports.daemons,
    /** Whether THIS device can open the tunnel this machine published, asked before "Tunnel only" is kept. */
    checkTunnel: async (daemonId: string): Promise<TunnelCheck> => {
      const paired = ports.daemons.get(daemonId);
      const tunnel = paired === undefined ? undefined : daemonCarriers(paired).find(method => method.kind === 'tunnel');
      return await checkTunnelFromHere(
        { openSocket: ports.openSocket, after: ports.after },
        tunnel?.kind === 'tunnel' ? tunnel : undefined,
        daemonId,
      );
    },
  };
}


/** What Connections hands the shell to reach a machine: the carriers, the pairing walk, the hosted relay and the member's way. */
export const connectProvides = {
  carriers: (ports: ConnectPorts) => [connectFor(ports).router.dialer()],
  pairing: (ports: ConnectPorts) => connectFor(ports).pairing,
  hostedRelay: (ports: ConnectPorts) => connectFor(ports).discovery.fallback,
  member: (ports: ConnectPorts) =>
    memberCarriers({
      openSocket: ports.openSocket,
      after: ports.after,
      now: ports.now,
      hostedRelay: connectFor(ports).discovery.hostedRelay,
    }),
};
