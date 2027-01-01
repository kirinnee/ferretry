import './security/zod-jitless.ts'; // FIRST, as in main.tsx
import { connector, type DirectDial, pairOverCarriers, pairOverDirect } from './connect/connector.ts';
import { directoryFetch } from './connect/directory.ts';
import { provideToShell, registeredConnect } from './connect/provides.ts';
import type { DaemonTransport } from './client/transport.ts';
import { DaemonList, type PairedDaemon } from './daemons/daemon-list.ts';
import { directDial, type SocketLike } from './session/direct-dial.ts';
import { WebCryptoRelayCrypto } from './session/webcrypto.ts';
import type { KeyValueStore } from './storage/records.ts';
import type { SurfaceEntry } from './surfaces/registry.ts';
import { accessClaims, accessForget } from '../../plugins/access/app/connect.ts';
import { connectProvides } from '../../plugins/connections/app/connect-parts.ts';

performance.mark('fy-early-runs');
const reaching = (id: string, provides: object): unknown => ({ id, app: provideToShell({} as never, provides as never) });
const carriers = [
  reaching('access', { claims: accessClaims, forget: accessForget() }),
  reaching('connections', connectProvides),
] as unknown as readonly SurfaceEntry[];

/** This origin's localStorage, or `null` where the browser refuses it (a private window, a sandbox). */
export function localStore(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}


/** IndexedDB, or `null` where refused. Only the plugins that keep keys open it (`fy-<id>`, §9.4). */
export function databases(): IDBFactory | null {
  try {
    return window.indexedDB ?? null;
  } catch {
    return null;
  }
}

/** The build-time relay directory origin (`vite.config.ts`), the same value the daemon discovers from. */
declare const __FY_RELAY_DIRECTORY__: string | undefined;
export const directory = directoryFetch(typeof __FY_RELAY_DIRECTORY__ === 'string' ? __FY_RELAY_DIRECTORY__ : undefined);

export const storage = localStore();
export const crypto = new WebCryptoRelayCrypto();
export const now = (): number => Date.now();
export const openSocket = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;
export const after = (delayMs: number, run: () => void): void => void window.setTimeout(run, delayMs);
export const direct: DirectDial = target =>
  directDial({ address: target.address, daemonId: target.daemon, openSocket, after });

export const daemons = new DaemonList({
  storage,
  now,
  // The device key goes with its pairing (Access keeps it).
  forget: daemon => registered.claims?.forget(daemon).catch(() => {}),
});

// The session layer's parts and the pairing walk (R582: direct first, then the one discovered rendezvous).
export const sessionPorts = {
  crypto,
  subtle: window.crypto.subtle,
  indexedDB: databases(),
  now,
  after,
  daemons,
  pairDirect: pairOverDirect(crypto, direct),
  pair: pairOverCarriers(crypto, direct, after, () => registered.pairing),
};
export const registered = registeredConnect(carriers, {
  ...sessionPorts,
  openSocket,
  ...(directory === undefined ? {} : { directory }),
});

const reach = connector({ crypto, claims: registered.claims, carriers: registered.carriers, direct });
const begun = new Map<string, Promise<DaemonTransport | undefined>>();
/** The transport that was begun for this machine, once; every other time a fresh one. */
export const connect = (daemon: PairedDaemon): Promise<DaemonTransport | undefined> => {
  const first = begun.get(daemon.daemon);
  begun.delete(daemon.daemon);
  return first ?? reach(daemon);
};
const shown = /^\/(?:app\/)?d\/([^/]+)/u.exec(window.location.pathname)?.[1];
const paired = shown === undefined ? undefined : daemons.get(decodeURIComponent(shown));
if (paired !== undefined) {
  performance.mark('fy-early-begins');
  begun.set(
    paired.daemon,
    reach(paired).then(transport => {
      if (transport === undefined) return undefined;
      // The one question that is always allowed first: which parts this computer has.
      const list = transport.request({ method: 'GET', path: '/v1/plugins' });
      list.then(() => performance.mark('fy-early-listed'), () => {});
      const ask = transport.request.bind(transport);
      let taken = false;
      transport.request = request => {
        if (taken || request.method !== 'GET' || request.path !== '/v1/plugins') return ask(request);
        taken = true;
        performance.mark('fy-early-taken');
        return list;
      };
      return transport;
    }),
  );
}
void import('./main.tsx');
