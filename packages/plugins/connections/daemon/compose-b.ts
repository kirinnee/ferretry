/**
 * The tunnel and WebRTC carriers, composed through kernel ports (§2.3), as today's `fyd.ts` wired them.
 *
 * THE TUNNEL IS OPT-IN and WebRTC is on demand: neither starts a native library or a child at boot unless the
 * operator's `connections.yaml` asked. A tunnelled or WebRTC arrival is NEVER loopback — the arrival each carrier
 * stamps is `{ kind: 'carried' }` (the kernel's carrier listener, `webrtcArrival`), which the kernel can never read
 * as local. Nothing here logs a connector token, a tunnel credential, a code or a key: the token goes from a
 * provision straight to the child's environment (`BunConnectorProcesses`).
 */
import type {
  Carrier,
  CarrierKey,
  CarrierStatus,
  ConfigFileDef,
  KernelPorts,
  RouteHandler,
} from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { KernelCloudflaredLocator } from './adapters/tunnel/cloudflared-locator.ts';
import { FerretryCloudflared } from './adapters/tunnel/ferretry-cloudflared.ts';
import { FileTunnelHolding } from './adapters/tunnel/file-tunnel-holding.ts';
import { BunConnectorProcesses } from './adapters/tunnel/bun-connector-process.ts';
import { HostedTunnelProvisioner } from './adapters/tunnel/hosted-tunnel-provisioner.ts';
import { HostedTunnelService } from './adapters/tunnel/hosted-tunnel-service.ts';
import { PublicDnsCheck } from './adapters/tunnel/public-dns.ts';
import { NodeDataChannelEngine } from './adapters/webrtc/node-datachannel-engine.ts';
import {
  DEFAULT_WEBRTC_ICE_SERVERS,
  HOSTED_RELAY_DIRECTORY_ORIGIN,
  type TunnelProgramApi,
  type TunnelProgramView,
  type TunnelState,
  type TunnelStatusView,
  type ConnectionsConfig,
} from '../contract/index.ts';
import manifest from '../manifest.ts';
import { createConnectionB, verifiedWebRtcDevice } from './connection-b.ts';
import type { OtherConnections } from './index.ts';
import { CLOUDFLARED_CHANGED, lacksProgram, type CloudflaredLocatorPort } from './lib/tunnel/connector.ts';
import { tunnelPeer } from './lib/tunnel/listener.ts';
import { tunnelServiceOrigin } from './lib/tunnel/service.ts';
import { writeTunnelSetting } from './tunnel-setting.ts';
import type { WebRtcAvailability } from './lib/webrtc/carrier.ts';
import type { SessionLayer } from '@ferretry/kernel/contract';

/** What the tunnel needs from the machine beyond the kernel's ports: where `cloudflared` is. */
export interface TunnelHostPort {
  readonly cloudflared: CloudflaredLocatorPort;
  /** Ferretry's own copy of it and the press that installs one; absent in a suite that scripts only the locator. */
  readonly own?: FerretryCloudflared;
}

/**
 * The host the kernel's ports build: `cloudflared` is found through `kernel.paths.locate` (`FY_CLOUDFLARED`, else the
 * bounded `PATH`), never by looking at the daemon's own environment, and else in Ferretry's own folder. Absent, the
 * carrier reports itself `unavailable` with the remedy.
 */
export function kernelTunnelHost(
  kernel: Pick<KernelPorts, 'paths' | 'fetch' | 'roots' | 'spawn' | 'state' | 'clock'>,
): TunnelHostPort {
  const own = new FerretryCloudflared(kernel);
  return { cloudflared: new KernelCloudflaredLocator(kernel.paths, async () => await own.copy()), own };
}

/** Cloudflare counts year.month.patch. After a way back this Ferretry may carry an OLDER release than the copy: that is no update. */
function isNewer(offered: string, there: string): boolean {
  const [a, b] = [offered, there].map(version => version.split('.').map(Number)) as [number[], number[]];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && (a[at] ?? 0) > (b[at] ?? 0);
}

/** The program as Onboarding is told it: the same search the carrier makes, and what an install would load. */
export function tunnelProgramApi(host: TunnelHostPort, status: () => TunnelStatusView): TunnelProgramApi {
  return {
    read: async (): Promise<TunnelProgramView> => {
      const found = await host.cloudflared.locate();
      const now = status();
      const waiting = now.enabled && now.state === 'unavailable' && lacksProgram(now.sentence);
      const release = await host.own?.release();
      if (found.kind === 'found') {
        if (found.via !== 'ferretry')
          return { state: 'here', waiting, path: found.path, source: found.via === 'override' ? 'named' : 'own' };
        const copy = await host.own?.copy();
        const version = copy?.kind === 'here' ? copy.version : undefined;
        return {
          state: 'here',
          waiting,
          path: found.path,
          source: 'ferretry',
          ...(version === undefined ? {} : { version }),
          ...(release === undefined || version === undefined || !isNewer(release.version, version)
            ? {}
            : { update: release }),
        };
      }
      if (found.named !== undefined) return { state: 'unusable', waiting, path: found.named };
      return {
        state: 'missing',
        waiting,
        ...(release === undefined ? {} : { release }),
        ...(found.reason === CLOUDFLARED_CHANGED ? { changed: found.reason } : {}),
      };
    },
    install: async () =>
      (await host.own?.install()) ?? { installed: false, sentence: 'The tunnel carrier is unavailable.' },
  };
}

/**
 * The tunnel's session route: the direct carrier's own declared socket, served on the kernel's carrier listener so a
 * forwarded arrival is remote and lands nowhere else (§15, G15, G16).
 */
const TUNNEL_SOCKET = (manifest.actions.sockets[0] as { readonly key: string }).key;
const TUNNEL_CARRIER = 'tunnel' as CarrierKey;

const TUNNEL_CARRIER_STATE: Readonly<Record<TunnelState, CarrierStatus['state']>> = {
  off: 'off',
  unavailable: 'failed',
  provisioning: 'starting',
  connecting: 'starting',
  up: 'ready',
};

export interface ComposeInput {
  readonly kernel: KernelPorts;
  readonly config: ConnectionsConfig | undefined;
  readonly directoryOrigin?: string;
  /** No directory at all (`FY_RELAY_DIRECTORY_ORIGIN=off`): no tunnel service is asked, so nothing is dialled. */
  readonly noDirectory?: true;
  readonly host: TunnelHostPort;
  /** The browser origins a tunnel upgrade may present (today's `browserOrigins(config)`), read as each listener opens. */
  readonly origins?: () => readonly string[];
  /** Publishes the tunnel's address in the carrier set (or withdraws it with `undefined`). */
  readonly publishTunnel: (tunnelUrl: string | undefined) => void;
}

export function composeOtherConnections(input: ComposeInput): OtherConnections {
  const { kernel, config } = input;
  const scheduler = {
    after: (ms: number, action: () => void) => ({ cancel: kernel.clock.after(milliseconds(ms), action) }),
  };
  const fetcher = (url: string, init?: RequestInit) => kernel.fetch.request(url, init);
  const directoryOrigin =
    input.noDirectory === true ? undefined : (input.directoryOrigin ?? HOSTED_RELAY_DIRECTORY_ORIGIN);
  const webrtcConfig = config?.webrtc ?? { enabled: true, iceServers: DEFAULT_WEBRTC_ICE_SERVERS };
  const availability: WebRtcAvailability = webrtcConfig.enabled
    ? { kind: 'ready' }
    : {
        kind: 'refused',
        code: 'webrtc_disabled',
        reason: `peer-to-peer connections are switched off in ${(manifest.data.config[0] as ConfigFileDef<ConnectionsConfig> | undefined)?.file ?? 'connections.yaml'}`,
      };
  let layer: SessionLayer | undefined;
  const built = createConnectionB({
    tunnel: {
      entry: { kind: 'tunnel', source: 'discovery', enabled: config?.tunnel?.enabled ?? false },
      explicit: config?.tunnel !== undefined,
      discoveryOrigin: directoryOrigin === undefined ? undefined : tunnelServiceOrigin(directoryOrigin),
      cloudflared: input.host.cloudflared,
      service: new HostedTunnelService(directoryOrigin, { fetcher }),
      // THAT a tunnel is held, and where from — never its connector token, which stays in memory.
      holding: new FileTunnelHolding(kernel.state),
      // The key PAIRING minted, signed through the kernel's fixed-label tunnel signer: the key never leaves it.
      identity: async () => ({
        ok: true,
        identity: {
          daemonId: kernel.identity.daemonId,
          sign: async request => await kernel.signer.signTunnel(request),
        },
      }),
      provisioner: origin => new HostedTunnelProvisioner(origin, { fetcher }),
      openListener: () =>
        kernel.carrierListener.open({
          carrier: TUNNEL_CARRIER,
          // Rate limits key by the address Cloudflare's edge saw, else one shared bucket.
          surface: {
            socket: TUNNEL_SOCKET,
            peer: tunnelPeer,
            // Also the connector's public door paths, while it serves them (kernel `public-door`; a door reaches no /v1 route).
            doors: true,
            ...(input.origins === undefined ? {} : { origins: input.origins() }),
          },
        }),
      // The kernel's spawn port supplies the child's base environment; only the token is added to this child's.
      processes: new BunConnectorProcesses({}, kernel.spawn, kernel.clock),
      scheduler,
      random: Math.random,
      publish: input.publishTunnel,
      resolves: host => new PublicDnsCheck(fetcher).resolves(host),
      notices: {
        step: (what, detail) => kernel.log.info(detail === undefined ? what : `${what} — ${detail}`),
        state: line => kernel.log.info(line),
      },
    },
    tunnelStore: {
      write: async entry => await writeTunnelSetting(kernel.config, manifest.data.config[0]!, entry.enabled),
    },
    webrtc: {
      availability,
      engine: new NodeDataChannelEngine({ clock: kernel.clock }),
      iceServers: webrtcConfig.iceServers,
      scheduler,
      peerId: () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'),
    },
    sessionLayer: () => layer,
    device: verifiedWebRtcDevice,
    onStop: stop => kernel.lifecycle.onStop(stop),
  });
  // A "turn on" is held for the owner, so the document can change later without this switch having been asked: the owner
  // confirming it (Settings › Files, or fy config confirm) puts the held edit in effect, and the running tunnel follows.
  const settingDef = manifest.data.config[0] as ConfigFileDef<ConnectionsConfig>;
  const stopWatching = kernel.config.watch(settingDef, () => {
    const enabled = kernel.config.file(settingDef)?.tunnel?.enabled ?? false;
    void built.adoptTunnel(enabled).catch(() => kernel.log.warn('the tunnel could not follow its confirmed setting'));
  });
  kernel.lifecycle.onStop(async () => stopWatching());
  const tunnelStatus = (): TunnelStatusView => built.tunnel.view();
  const tunnel: Carrier = {
    start: async (carrierLayer: SessionLayer) => {
      layer = carrierLayer;
      // Before a connector can run: a version folder an update left behind goes now.
      await input.host.own?.sweep();
      input.host.own?.usedBy(() => !['off', 'unavailable'].includes(tunnelStatus().state));
      built.startTunnel();
    },
    status: () => {
      const view = tunnelStatus();
      return { state: TUNNEL_CARRIER_STATE[view.state], sentence: view.sentence };
    },
  };
  const webrtc: Carrier = {
    start: async (carrierLayer: SessionLayer) => {
      layer = carrierLayer;
    },
    status: () =>
      availability.kind === 'refused'
        ? { state: 'off', sentence: availability.reason }
        : { state: 'ready', sentence: 'peer-to-peer connections are answered on demand' },
  };
  return {
    tunnel,
    webrtc,
    tunnelStatus: async () => tunnelStatus(),
    tunnelProgram: tunnelProgramApi(input.host, tunnelStatus),
    tunnelChange: built.routes['PUT /v1/tunnel'] as RouteHandler,
    webrtcOffer: built.routes['POST /v1/webrtc/offer'] as RouteHandler,
  };
}
