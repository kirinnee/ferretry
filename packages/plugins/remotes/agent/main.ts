#!/usr/bin/env bun
import { hostname } from 'node:os';
import { directDial, pairOnLeg, WebCryptoRelayCrypto, type SocketLike } from '@ferretry/app/pair-client';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '@ferretry/plugin-connections/contract';
import { readHostedRelayFallback } from '@ferretry/plugin-connections/discovery';
import { generateDeviceKey, toBase64Url } from './device-key.ts';
import { identityPath, KeyFileError, keyDirectory, loadIdentity, saveIdentity, WORKER_BIN } from './key-file.ts';
import { register, RegisterRefusal } from './register.ts';

/** The worker program. This file is the composition root: the only place that names a real socket, clock, file or network. */

const USAGE = `Usage: ${WORKER_BIN} register <pairing link>   register this machine with a daemon, once`;

async function run(argv: readonly string[], env: Record<string, string | undefined>): Promise<number> {
  const [command, link, ...rest] = argv;
  if (command !== 'register' || link === undefined || rest.length > 0) {
    console.error(USAGE);
    return command === '--help' || command === 'help' ? 0 : 64;
  }
  const directory = keyDirectory(env);
  // Starting refuses an exposed key file before anything else happens (a readable key is a key that may be gone).
  const existing = loadIdentity(directory);
  const crypto = new WebCryptoRelayCrypto();
  const after = (delayMs: number, run: () => void): void => void setTimeout(run, delayMs);
  const message = await register(link, {
    discoverRelay: async () =>
      await readHostedRelayFallback({ directoryUrl: HOSTED_RELAY_DIRECTORY_ORIGIN, fetcher: fetch }),
    dial: (address, daemonId) =>
      directDial({ address, daemonId, openSocket: url => new WebSocket(url) as unknown as SocketLike, after }),
    pair: pairOnLeg(crypto, after),
    newKey: async () => await generateDeviceKey(globalThis.crypto.subtle, crypto),
    appSession: () => toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(16))),
    identity: {
      exists: () => existing !== undefined,
      path: identityPath(directory),
      save: identity => saveIdentity(directory, identity),
    },
    machineName: env.FYW_NAME ?? hostname(),
    now: () => new Date(),
  });
  console.log(message);
  return 0;
}

try {
  process.exitCode = await run(process.argv.slice(2), process.env);
} catch (reason) {
  // Only sentences written for a person reach the screen; anything else is a bug and says so without a payload.
  console.error(
    reason instanceof RegisterRefusal || reason instanceof KeyFileError
      ? reason.message
      : `${WORKER_BIN} stopped unexpectedly (${(reason as Error).name}).`,
  );
  process.exitCode = 1;
}
