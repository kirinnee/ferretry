import {
  type BackgroundViewProps,
  type ConnectPorts,
  daemonOfClient,
  daemonSettingsHref,
  pairAgainHref,
  provideToShell,
  useOptionalRouter,
  usePairedDaemons,
} from '@ferretry/app';
import { implementApp, type AppContext } from '@ferretry/kernel/manifest';
import { createElement, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type LinkModePort, type PublishedCarriers, publishLinkMode } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { memberCarriers } from './carriers/member-carriers.ts';
import { CarrierRouter, daemonCarriers, directAddresses } from './carriers/router.ts';
import { directNote } from './lib/direct-address.ts';
import { bundledRelayDirectory, documentRelayDiscovery, relayReadFailed } from './discovery/hosted-relay.ts';
import { ActiveCarrierCard } from './features/carrier/active-carrier-card.tsx';
import { ConnectionFootView } from './features/connection/connection-foot-view.tsx';
import { connectionFootFact } from './features/connection/connection-home.ts';
import { ConnectionStatsBlock } from './features/carrier/connection-stats-block.tsx';
import { DeviceConnectionPanel } from './features/carrier/device-connection-panel.tsx';
import { CarrierDropLog, browserCarrierDropEnvironment } from './lib/carrier-drops.ts';
import { ConnectionStatsLog } from './lib/connection-stats.ts';
import { browserLinkModeStore } from './features/link-quality/browser-link-mode.ts';
import { linkIndicatorView } from './features/link-quality/link-indicator.tsx';
import { carrierEscapeView } from './features/carrier/carrier-escape.tsx';
import { WayShutBook } from './features/carrier/way-shut-book.ts';
import { pairAgainView, relayOnly } from './features/carrier/pair-again-offer.tsx';
import { relayFallbackView } from './features/carrier/relay-fallback-notice.tsx';
import {
  CarrierPreferenceSelector,
  tunnelSwitchOffer,
  walksTunnel,
} from './features/carrier/carrier-preference-selector.tsx';
import { CarrierPreferenceStore, settingOf } from './lib/carrier-preference.ts';
import { watchCarriers } from './lib/carrier-watch.ts';
import { type CarrierWriteBack, carrierWriteBack } from './lib/carrier-write-back.ts';
import {
  browserConnectionHealthEnvironment,
  type ConnectionHealthState,
  DaemonConnectionHealth,
} from './lib/connection-health.ts';
import {
  browserConnectionSignals,
  type ConnectionSignalEnvironment,
  watchConnectionSignals,
} from './lib/connection-signals.ts';
import type { ConnectionChoice } from './lib/connection.ts';
import { IntroducerRegistry } from './lib/introducers.ts';
import { checkTunnelFromHere } from './lib/tunnel-check.ts';
import type { TunnelCheck } from './lib/tunnel-blocked.ts';
import { readTunnelService, type TunnelServiceState } from './lib/tunnel-service.ts';
import { keptTunnel, type TunnelSwitchState, TunnelSwitchStore } from './lib/tunnel-switch.ts';
import { relayLineSaid, relayOffReason, withoutRelayBlame } from './lib/relay-off-by-choice.ts';
import { browserMachineRtt } from './lib/machine-rtt.ts';
import { useCarrierRtt } from './lib/use-carrier-rtt.ts';
import { browserWebRtcDialer, type WebRtcDialer } from './lib/webrtc-carrier.ts';
import { pairingWalk } from './pairing/walk.ts';

/**
 * CONNECTIONS' APP HALF: the shell's carriers and the pairing walk (`shell`), and the Connection panel and preference
 * (`build`). Both halves share one router per document, so the panel shows exactly what the walks measured — a
 * carrier is never guessed from a published address.
 */

/** What the panel reads: the router's measured choice for one daemon, and its changes. */
export interface ConnectionMeasurements {
  choice(daemonId: string): ConnectionChoice | undefined;
  /** Nothing has carried yet and a walk is looking for a carrier. */
  connecting?(daemonId: string): boolean;
  /** Walks this machine's carriers again from the top, for a page that should take a carrier that has just appeared. */
  rewalk?(daemonId: string): void;
  /** A person asked to retry now: what a carrier answered before that is not believed any more. */
  dialAgain?(daemonId: string): void;
  /** The line to say while the paired direct address stands in for an unreachable relay; `undefined` otherwise. */
  relayFallback?(daemonId: string): string | undefined;
  subscribe(listener: () => void): () => void;
}

/** The health snapshot of a half built with no health model: one stable value, since a store snapshot must be. */
const UNMEASURED_HEALTH: ConnectionHealthState = Object.freeze({ kind: 'unknown' });

const unmeasured: ConnectionMeasurements = { choice: () => undefined, subscribe: () => () => undefined };

/** How often a tunnel that is on its way is asked about: quickly while it normally comes up, then slowly. */
const TUNNEL_ASK_MS = 2_000;
const TUNNEL_ASK_SLOW_MS = 10_000;
const TUNNEL_QUICK_ASKS = 15;

/** A snapshot that never changes, for a half built with no tunnel switch (a store snapshot must be one stable value). */
const NO_TUNNEL_STATES: Readonly<Record<string, TunnelSwitchState>> = Object.freeze({});

/** The document's connect parts, built once per set of shell ports (`registeredConnect` runs once per document). */
type Connect = ReturnType<typeof buildConnect>;
const built = new WeakMap<ConnectPorts, { readonly connect: Connect; readonly withdrawLinkMode: () => void }>();
let connect: Connect | undefined;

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
    /** Whether the way this device chose is what gets no answer (one fact for the shell's lines and the escape line). */
    wayShut: new WayShutBook({ preferences, health, daemons: ports.daemons }),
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

export function buildConnectionsApp(
  ctx: AppContext<typeof manifest>,
  measurements: ConnectionMeasurements = connect?.router ?? unmeasured,
  preferences: CarrierPreferenceStore = connect?.preferences ?? new CarrierPreferenceStore(),
  /** The machine's tunnel switch and the WebRTC dialer: what the preference screen and the panel read (R635, R677). */
  live:
    | (Pick<Connect, 'tunnelSwitch' | 'webrtc'> &
        Partial<Pick<Connect, 'health' | 'now' | 'stats' | 'checkTunnel'>> & {
          /** The stored pairings: whether a machine is paired over a relay alone decides if "Pair again" is ever offered. */
          readonly daemons?: Pick<Connect['daemons'], 'get'>;
        })
    | undefined = connect,
) {
  const daemonId = daemonOfClient(ctx.client);
  const tunnelSwitch = live?.tunnelSwitch;
  const webrtc = live?.webrtc;
  const health = live?.health;
  const stats = live?.stats;
  const clock = live?.now ?? Date.now;
  const stored = live?.daemons;
  /**
   * The published set as the daemon last answered it, for the screens of this half. It watches the daemon only while a
   * screen is subscribed to it, and stops with the last one, so a half rebuilt on every reconnect leaves no listener
   * behind. It stores nothing: the stored set is refreshed by {@link carrierWriteBackView}, which runs whatever screen
   * is open.
   */
  const published = (() => {
    let latest: PublishedCarriers = [];
    let heard = false;
    let stop: (() => void) | undefined;
    const listeners = new Set<() => void>();
    return {
      snapshot: (): PublishedCarriers => latest,
      /** Whether the daemon has answered yet: before it has, an empty set is "not known", not "no tunnel". */
      heard: (): boolean => heard,
      subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener);
        stop ??= watchCarriers({
          client: ctx.client,
          onAnswer: (carriers, relayLegs) => {
            if (daemonId !== undefined) stats?.heardRelayLegs(daemonId, relayLegs);
            latest = carriers;
            heard = true;
            for (const each of [...listeners]) each();
          },
        });
        return () => {
          listeners.delete(listener);
          if (listeners.size > 0) return;
          stop?.();
          stop = undefined;
        };
      },
    };
  })();
  // The WebRTC path's own loss counters for this machine: one reader, shared by the card and the settings tab.
  const measureLoss = webrtc === undefined || daemonId === undefined ? undefined : () => webrtc.lossPercent(daemonId);
  function useCarriers(): PublishedCarriers {
    return useSyncExternalStore(published.subscribe, published.snapshot);
  }
  function useConnecting(): boolean {
    return useSyncExternalStore(measurements.subscribe.bind(measurements), () =>
      daemonId === undefined ? false : (measurements.connecting?.(daemonId) ?? false),
    );
  }
  const noTunnelStates = {
    subscribe: () => () => undefined,
    snapshot: (): Readonly<Record<string, TunnelSwitchState>> => NO_TUNNEL_STATES,
  };
  function Preference() {
    const carriers = useCarriers();
    const snapshot = useSyncExternalStore(listener => preferences.subscribe(() => listener()), preferences.snapshot);
    const switches = useSyncExternalStore(
      tunnelSwitch?.subscribe.bind(tunnelSwitch) ?? noTunnelStates.subscribe,
      tunnelSwitch?.snapshot ?? noTunnelStates.snapshot,
    );
    // What the machine says about its own tunnel is asked when its preference is drawn, so the offer to turn one on
    // is there the moment "Tunnel only" or Auto is chosen (§15).
    useEffect(() => {
      if (daemonId !== undefined) void tunnelSwitch?.refresh({ daemonId });
    }, []);
    const heard = useSyncExternalStore(measurements.subscribe.bind(measurements), () =>
      daemonId === undefined ? undefined : measurements.choice(daemonId),
    );
    const setting = settingOf(daemonId === undefined ? undefined : snapshot[daemonId]);
    const tunnel = daemonId === undefined ? undefined : switches[daemonId];
    const coming =
      tunnel?.kind === 'known' && (tunnel.view.state === 'provisioning' || tunnel.view.state === 'connecting');
    const up = tunnel?.kind === 'known' && tunnel.view.state === 'up';
    const onRelay = heard?.ok === true && heard.method.kind === 'relay';
    const onTunnel = heard?.ok === true && heard.method.kind === 'tunnel';
    const moves = onRelay && walksTunnel(setting);
    // On the relay although the tunnel was up at the last answer: it may have been switched off at the machine since.
    const doubted = up && moves;
    // The first question got no answer (no free place on the relay, a locked machine): it is asked again, slowly.
    const unanswered = tunnel?.kind !== 'known';
    // Nothing tells a page that a tunnel came up, gave up or was switched off, so it is asked for while that is open and on screen.
    useEffect(() => {
      if (!(coming || doubted || unanswered) || daemonId === undefined || tunnelSwitch === undefined) return;
      if (doubted) void tunnelSwitch.refresh({ daemonId });
      let asked = coming ? 0 : TUNNEL_QUICK_ASKS;
      let timer: ReturnType<typeof setTimeout>;
      const askLater = (): void => {
        asked += 1;
        timer = setTimeout(
          () => void tunnelSwitch.refresh({ daemonId }).then(() => (drawn ? askLater() : undefined)),
          asked <= TUNNEL_QUICK_ASKS ? TUNNEL_ASK_MS : TUNNEL_ASK_SLOW_MS,
        );
      };
      let drawn = true;
      askLater();
      return () => {
        drawn = false;
        clearTimeout(timer);
      };
    }, [coming, doubted, unanswered]);
    // The page's first winner carries it until it reloads, so a tunnel that comes up later is walked to once, by itself.
    const seenDown = useRef(false);
    const [cameUp, setCameUp] = useState(false);
    useEffect(() => {
      if (tunnel?.kind !== 'known' || daemonId === undefined) return;
      if (!up) seenDown.current = true;
      else if (seenDown.current) {
        seenDown.current = false;
        setCameUp(true);
        if (moves) measurements.rewalk?.(daemonId);
      }
    }, [tunnel, up, moves]);
    if (daemonId === undefined) return null;
    const paired = stored?.get(daemonId);
    return createElement(
      'div',
      { className: 'flex min-w-0 flex-col gap-8', 'data-connection-preference': '' },
      // What is carrying the connection now, and its Details, outage, "Retry now" and "Pair again": this page is where the first
      // page's connection fact leads.
      createElement(ConnectionCard),
      // The live figures, drawn open here whatever the machine's page shows.
      stats === undefined
        ? null
        : createElement(ConnectionStatsBlock, {
            source: stats,
            daemon: daemonId,
            ...(measureLoss === undefined ? {} : { loss: measureLoss }),
          }),
      createElement(CarrierPreferenceSelector, {
        legend: 'Connection preference',
        value: setting,
        onChange: value => (value === 'default' ? preferences.reset(daemonId) : preferences.set(daemonId, value)),
        availability: {
          // Without an RTCPeerConnection (a browser that switched WebRTC off) the walk passes WebRTC over untried and
          // says so.
          webrtc: webrtc !== undefined,
          directNote: paired === undefined ? undefined : directNote(directAddresses(paired)),
          // Before the machine has answered nothing is said: "no tunnel yet" would be a guess.
          tunnelNote:
            !published.heard() || carriers.some(c => c.kind === 'tunnel')
              ? undefined
              : 'This machine has no tunnel yet.',
          tunnelPublished: published.heard() ? carriers.some(c => c.kind === 'tunnel') : undefined,
          checkTunnel:
            live?.checkTunnel === undefined
              ? undefined
              : () => live.checkTunnel?.(daemonId) ?? Promise.resolve({ ok: true as const }),
          tunnel:
            tunnelSwitch === undefined
              ? undefined
              : tunnelSwitchOffer(
                  switches[daemonId],
                  () => tunnelSwitch.set({ daemonId }, true),
                  () => tunnelSwitch.refresh({ daemonId }),
                  {
                    daemon: daemonId,
                    useNow:
                      moves && measurements.rewalk !== undefined ? () => measurements.rewalk?.(daemonId) : undefined,
                    arrived: cameUp ? (onTunnel ? 'in-use' : 'on') : undefined,
                  },
                ),
        },
      }),
    );
  }
  function ConnectionCard() {
    const carriers = useCarriers();
    const heard = useSyncExternalStore(measurements.subscribe.bind(measurements), () =>
      daemonId === undefined ? undefined : measurements.choice(daemonId),
    );
    const storedDaemons = usePairedDaemons();
    // The current stored publication says why the relay is off: the owner's own switch hides the line, another reason names its cause.
    const offReason = daemonId === undefined ? undefined : relayOffReason(storedDaemons, daemonId);
    const measured = useMemo(() => withoutRelayBlame(heard, offReason), [heard, offReason]);
    const connecting = useConnecting();
    // The round trip is asked of the peer connection only while a WebRTC choice is on screen (R686).
    const measureRtt = useCallback(
      () => (daemonId === undefined || webrtc === undefined ? Promise.resolve(undefined) : webrtc.rttMs(daemonId)),
      [],
    );
    const choice = useCarrierRtt(measured, webrtc === undefined ? undefined : measureRtt);
    const relayFallback =
      daemonId === undefined ? undefined : relayLineSaid(measurements.relayFallback?.(daemonId), offReason);
    // One machine's outage: its lost-for time, the automatic attempt count and the cause (S-0145).
    const outage = useSyncExternalStore(
      listener =>
        health === undefined || daemonId === undefined ? () => undefined : health.subscribe(daemonId, listener),
      () => (health === undefined || daemonId === undefined ? UNMEASURED_HEALTH : health.state(daemonId)),
    );
    // "Lost 2 minutes ago" keeps counting while the outage is on screen, and the clock stops with it.
    const router = useOptionalRouter();
    const down = outage.kind === 'reconnecting';
    const [now, setNow] = useState(clock);
    useEffect(() => {
      if (!down) return;
      setNow(clock());
      const handle = globalThis.setInterval(() => setNow(clock()), 1000);
      return () => globalThis.clearInterval(handle);
    }, [down]);
    return createElement(ActiveCarrierCard, {
      choice,
      connecting,
      health: outage,
      now,
      // Retry THIS machine's loop at once (the same call a back-online signal makes).
      ...(health === undefined || daemonId === undefined
        ? {}
        : {
            onRetry: () => {
              measurements.dialAgain?.(daemonId);
              health.retryNow(daemonId);
            },
          }),
      // A relay-only pairing cannot tell a replaced machine from an asleep one, so after a long outage the person is
      // offered pairing again and decides: nothing here changes or removes the stored pairing.
      ...(router === null || daemonId === undefined || !relayOnly(stored?.get(daemonId))
        ? {}
        : { onPairAgain: () => router.navigate(pairAgainHref(daemonId, 'unreachable')) }),
      relayAdvertised: carriers.some(c => c.kind === 'relay'),
      ...(daemonId === undefined ? {} : { daemon: daemonId }),
      ...(relayFallback === undefined ? {} : { relayFallback }),
    });
  }
  /** `home.foot`: one quiet fact about how this device reaches the machine; it says nothing until a carrier has been measured. */
  function ConnectionFoot() {
    const heard = useSyncExternalStore(measurements.subscribe.bind(measurements), () =>
      daemonId === undefined ? undefined : measurements.choice(daemonId),
    );
    const storedDaemons = usePairedDaemons();
    const offReason = daemonId === undefined ? undefined : relayOffReason(storedDaemons, daemonId);
    const measured = useMemo(() => withoutRelayBlame(heard, offReason), [heard, offReason]);
    const outage = useSyncExternalStore(
      listener =>
        health === undefined || daemonId === undefined ? () => undefined : health.subscribe(daemonId, listener),
      () => (health === undefined || daemonId === undefined ? UNMEASURED_HEALTH : health.state(daemonId)),
    );
    if (daemonId === undefined) return null;
    const fact = connectionFootFact({
      choice: measured,
      health: outage,
      relayFallback: relayLineSaid(measurements.relayFallback?.(daemonId), offReason),
    });
    return fact === undefined
      ? null
      : createElement(ConnectionFootView, {
          fact,
          to: daemonSettingsHref(daemonId, manifest.id, 'connection'),
        });
  }
  // `connection` is drawn from `shell.deviceSettings` (no machine), never from a machine's half, so this entry draws nothing.
  return {
    panels: { 'connection-foot': ConnectionFoot, connection: () => null },
    settings: { connection: Preference },
  };
}

/**
 * THE STORED CARRIER SET IS REFRESHED FOR EVERY PAIRED DAEMON, WHATEVER SCREEN IS OPEN (P51, R186, R198, R210).
 *
 * A background view: the shell mounts it ONCE PER PAIRED DAEMON at the frame root, outside the router, so it does not
 * wait for a Connections panel or tab to be drawn (a half is built only when one of its views is). It reads
 * `GET /v1/carriers` on mount, when the daemon says its carriers changed and when the feed comes back live (v4's
 * `carrier.onConnected`), and replaces what this device stores for that daemon with the answer. It renders nothing, and
 * its effect unsubscribes everything on unmount.
 */
export function carrierWriteBackView(
  writeBack: () => CarrierWriteBack | undefined,
  /** The tunnel switch that tells "reconnecting" from "gone", and the live figures the answers feed. */
  asks: () => Pick<Connect, 'tunnelSwitch' | 'stats'> | undefined = () => undefined,
): (props: BackgroundViewProps) => null {
  return function CarrierWriteBackWatcher({ daemon, client }) {
    useEffect(() => {
      const held = asks();
      const writer = writeBack();
      const stop = watchCarriers({
        client,
        daemon,
        writeBack: writer,
        onAnswer: (carriers, relayLegs) => {
          held?.stats.heardRelayLegs(daemon, relayLegs);
          // A set that names no tunnel cannot tell "reconnecting" from "gone"; the machine's own word can (R635).
          if (writer?.holdsTunnel(daemon) === true && !carriers.some(carrier => carrier.kind === 'tunnel'))
            void held?.tunnelSwitch.refresh({ daemonId: daemon });
        },
      });
      return stop;
    }, [client, daemon]);
    return null;
  };
}

/** This device's Connection panel (Settings › This device): drawn with no machine, over the document's own preference store. */
function DeviceConnection() {
  return connect === undefined
    ? null
    : createElement(DeviceConnectionPanel, {
        daemons: connect.daemons,
        preferences: connect.preferences,
        drops: connect.drops,
        linkMode: connect.linkMode,
        webrtc: connect.webrtc !== undefined,
        checkTunnel: connect.checkTunnel,
      });
}

export default provideToShell(implementApp(manifest, { build: ctx => buildConnectionsApp(ctx) }), {
  deviceSettings: { connection: DeviceConnection },
  // The way out of a carrier this device cannot reach a machine over: it clears the choice, needing no machine.
  device: {
    'carrier-escape': carrierEscapeView(() =>
      connect === undefined
        ? undefined
        : { preferences: connect.preferences, wayShut: connect.wayShut, daemons: connect.daemons },
    ),
    // A machine whose plugin list cannot be read gets one stop page and none of this plugin's panels, so the same
    // "Pair again" offer for a long relay-only outage is also a device view (it stands down while the card is drawn).
    'pair-again': pairAgainView(() =>
      connect === undefined ? undefined : { health: connect.health, now: connect.now, daemons: connect.daemons },
    ),
  },
  // A small icon in the top chrome while the link mode is on; a tap says why.
  indicators: {
    'slow-link': linkIndicatorView(() =>
      connect === undefined ? undefined : { mode: connect.linkMode, stats: connect.stats },
    ),
  },
  background: {
    'relay-fallback': relayFallbackView(() => connect?.router),
    'carrier-set': carrierWriteBackView(
      () => connect?.carrierSets,
      () => connect,
    ),
  },
  carriers: ports => [connectFor(ports).router.dialer()],
  wayShut: ports => connectFor(ports).wayShut,
  // The router asks a machine through this client (the tunnel lookup, WebRTC's signalling) for as long as it is paired.
  introducer: ({ daemon, client }) => connect?.introducers.attach(daemon, client),
  pairing: ports => connectFor(ports).pairing,
  // What the one advertisement read said, for a screen with no daemon (first run): the same read the walks use.
  hostedRelay: ports => connectFor(ports).discovery.fallback,
  member: ports =>
    memberCarriers({
      openSocket: ports.openSocket,
      after: ports.after,
      now: ports.now,
      hostedRelay: connectFor(ports).discovery.hostedRelay,
    }),
});
