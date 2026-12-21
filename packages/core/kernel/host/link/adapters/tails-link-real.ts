import { readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { milliseconds } from '@ferretry/std';
import pkg from '../../../package.json' with { type: 'json' };
import { systemClock } from '../../adapters/clock.ts';
import { bunWorkers } from '../../adapters/process.ts';
import type { GeneratedHosted } from '../../generated-registry.ts';
import { harnessTranscriptRoots, makePrivateFolder, releaseBuild } from '../../hosted/adapters/real.ts';
import { WebCryptoSessionCrypto } from '../../session/adapters/web-crypto.ts';
import { homeOf } from '../../settings.ts';
import { allowedFolder, hostOffer, stopOrders } from '../lib/consent.ts';
import { runTailsLink, tailsLinkFolder, type TailsLinkFiles, type TailsLinkPorts } from '../lib/tails-link.ts';
import { consentPlaces, consentStore, hostLogins } from './consent-files.ts';
import { dialDirect, dialRendezvous, type DirectSocket, RELAY_LINK_PING_MS } from './direct-carrier.ts';
import { HostKeyFile } from './host-key-file.ts';
import { linkedFerretsOn } from './linked-ferrets-real.ts';

/** A signal that asks this process to stop: the operator's ^C, or the service manager's stop. */
const stopSignal = (): Promise<void> =>
  new Promise(resolve => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => resolve());
  });

/** The files `tails link` keeps, on this machine's own disk: a `0600` write is atomic and never wider than its folder. */
export const nodeFiles: TailsLinkFiles = {
  key: folder => HostKeyFile.open(folder),
  read: async path =>
    await readFile(path, 'utf8').catch((error: unknown) =>
      (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : Promise.reject(error),
    ),
  write: async (path, text) => {
    const temporary = `${path}.${String(process.pid)}.tmp`;
    await writeFile(temporary, text, { mode: 0o600, flag: 'w' });
    await rename(temporary, path);
  },
  // Made as the daemon makes its own Tail host's: through a held parent, private or refused by sentence.
  makeStateFolder: makePrivateFolder,
};

const openSocket = (address: string): DirectSocket => new WebSocket(address) as unknown as DirectSocket;

/** The real socket, disk, clock and signals `fyd tails link` runs on. `args` are the words after `link`. */
export function realTailsLinkPorts(args: readonly string[], registry: GeneratedHosted): TailsLinkPorts {
  const home = homeOf(process.env, homedir()).value;
  const clock = systemClock();
  const panes = registry.linkedPanes?.[0];
  return {
    args,
    home,
    transcriptRoots: harnessTranscriptRoots(homedir(), home),
    machineName: hostname(),
    files: nodeFiles,
    dial: (url, daemonId, signal) => dialDirect(url, daemonId, openSocket, signal),
    dialRelay: (url, daemonId, signal, ended) =>
      dialRendezvous(url, daemonId, openSocket, {
        signal,
        ended,
        keepalive: { after: (delayMs, run) => clock.after(milliseconds(delayMs), run), pingMs: RELAY_LINK_PING_MS },
      }),
    relayDirectory: registry.linkRelayDirectories?.[0]?.((address, init) => fetch(address, init)),
    crypto: new WebCryptoSessionCrypto(),
    clock,
    say: line => void process.stderr.write(`fyd tails: ${line}\n`),
    programs: registry.hostedPrograms,
    halves: registry.tailHalves,
    workers: bunWorkers(),
    build: releaseBuild(pkg.version),
    offer: async daemonId =>
      await hostOffer(
        consentStore(tailsLinkFolder(home)),
        consentPlaces(homedir(), home, process.env),
        daemonId,
        hostLogins(registry.tailHalves, homedir(), process.env),
        line => void process.stderr.write(`fyd tails: ${line}\n`),
      ),
    consent: {
      folder: async (daemonId, name) =>
        await allowedFolder(
          consentStore(tailsLinkFolder(home)),
          consentPlaces(homedir(), home, process.env),
          daemonId,
          name,
        ),
      stops: async daemonId => await stopOrders(consentStore(tailsLinkFolder(home)), daemonId),
    },
    ...(panes === undefined
      ? {}
      : {
          ferrets: ({ stateFolder, folder }) =>
            linkedFerretsOn({
              stateFolder,
              folder,
              registry,
              panes,
              environment: process.env,
              now: () => clock.nowMs(),
              sleep: async ms => await clock.sleep(milliseconds(ms)),
              say: line => void process.stderr.write(`fyd tails: ${line}\n`),
            }),
        }),
    stopped: stopSignal,
  };
}

/** `fyd tails link …` on this machine; the exit code is the process's. */
export async function runRealTailsLink(args: readonly string[], registry: GeneratedHosted): Promise<number> {
  return await runTailsLink(realTailsLinkPorts(args, registry));
}
