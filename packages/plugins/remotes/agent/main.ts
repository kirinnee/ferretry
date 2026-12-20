#!/usr/bin/env bun
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { homedir, hostname } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { directDial, pairOnLeg, WebCryptoRelayCrypto, type SocketLike } from '@ferretry/app/pair-client';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '@ferretry/plugin-connections/contract';
import { readHostedRelayFallback } from '@ferretry/plugin-connections/discovery';
import { advertise } from './advertise.ts';
import { createAndroidDriver } from './drivers/android/driver.ts';
import { serveBrowserChannels } from './drivers/browser/driver.ts';
import { browserCommand } from './drivers/browser/program.ts';
import { androidSystem } from './drivers/android/system.ts';
import { createAppleDriver } from './drivers/apple/driver.ts';
import { appleSystem } from './drivers/apple/system.ts';
import { generateDeviceKey, toBase64Url } from './device-key.ts';
import { EXIT_FINAL, install, InstallRefusal, parseOffers, uninstall, type InstallPorts } from './install.ts';
import {
  identityPath,
  KeyFileError,
  keyDirectory,
  loadIdentity,
  prepareDirectory,
  saveIdentity,
  WORKER_BIN,
} from './key-file.ts';
import { linkDialer, workerTransport } from './dial.ts';
import { stayConnected } from './reconnect.ts';
import { ProxySwitch, type ProxyProbe } from './proxy/switch.ts';
import { register, RegisterRefusal } from './register.ts';
import { rotateCommand } from './rotate-command.ts';

/** The worker program. This file is the composition root: the only place that names a real socket, clock, file or network. */

const USAGE = [
  `Usage: ${WORKER_BIN} register <pairing link>       register this machine with a daemon, once`,
  `       ${WORKER_BIN} run --offer <what it can run>  stay connected to that daemon (browser, proxy, android, ios, ipados, watchos)`,
  `       ${WORKER_BIN} rotate                         replace this machine's key (the old one stops opening sessions)`,
  `       ${WORKER_BIN} install --offer <…>            keep \`run\` going across logins and reboots, as you`,
  `       ${WORKER_BIN} uninstall                      undo install`,
].join('\n');

type Env = Record<string, string | undefined>;
const crypto = new WebCryptoRelayCrypto();
const after = (delayMs: number, run: () => void): void => void setTimeout(run, delayMs);
const openSocket = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;

/** The value after `--flag`, or `undefined`. */
const flag = (args: readonly string[], name: string): string | undefined => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};

async function registerCommand(link: string, env: Env): Promise<number> {
  const directory = keyDirectory(env);
  // Starting refuses an exposed key file before anything else happens (a readable key is a key that may be gone).
  const existing = loadIdentity(directory);
  const message = await register(link, {
    discoverRelay: async () =>
      await readHostedRelayFallback({ directoryUrl: HOSTED_RELAY_DIRECTORY_ORIGIN, fetcher: fetch }),
    dial: (address, daemonId) => directDial({ address, daemonId, openSocket, after }),
    pair: pairOnLeg(crypto, after),
    newKey: async () => await generateDeviceKey(globalThis.crypto.subtle, crypto),
    appSession: () => toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(16))),
    identity: {
      exists: () => existing !== undefined,
      path: identityPath(directory),
      prepare: () => prepareDirectory(directory),
      save: identity => saveIdentity(directory, identity),
    },
    machineName: env.FYW_NAME ?? hostname(),
    now: () => new Date(),
  });
  console.log(message);
  return 0;
}

/** What the browser program is given of this machine's environment: what Chrome and its profile need, and nothing else. */
const BROWSER_ENVIRONMENT = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'XDG_RUNTIME_DIR',
  'XDG_STATE_HOME',
  'DBUS_SESSION_BUS_ADDRESS',
  'FONTCONFIG_FILE',
  'FY_CHROME_BIN',
  'FYW_STATE',
] as const;

const browserProgram = (env: Env): ReturnType<typeof browserCommand> =>
  browserCommand({
    environment: env,
    executable: process.execPath,
    exists: existsSync,
    which: name => Bun.which(name) ?? undefined,
  });

function startBrowserProgram(command: readonly string[], env: Env) {
  const [program = '', ...args] = command;
  const environment = Object.fromEntries(
    BROWSER_ENVIRONMENT.flatMap(name => (env[name] === undefined ? [] : [[name, env[name]]])),
  );
  const child = spawn(program, args, { env: environment, stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdout.setEncoding('utf8');
  child.stdin.on('error', () => undefined);
  const exited = new Promise<number | null>(resolve => child.once('close', code => resolve(code)));
  child.once('error', () => undefined);
  return {
    output: child.stdout as unknown as AsyncIterable<string>,
    write: (text: string) => void child.stdin.write(text),
    exited,
    kill: (signal: 'SIGTERM' | 'SIGKILL') => void child.kill(signal),
  };
}

/** How long a proxy has to accept a connection before it counts as down. */
const PROXY_PROBE_MS = 5_000;

/** Whether something accepts a connection at that address now (a plain connect: no byte is sent, so no sign-in is). */
const tcpProbe: ProxyProbe = (host, port) =>
  new Promise(done => {
    const socket = connect({ host, port });
    const finish = (up: boolean): void => {
      socket.destroy();
      done(up);
    };
    socket.setTimeout(PROXY_PROBE_MS, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });

const sleep = (delayMs: number, signal: AbortSignal): Promise<void> =>
  new Promise(done => {
    const timer = setTimeout(done, delayMs);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });

/** `run`: dial, hold the link, dial again after a drop; stop for good on a removal, a replacement or an unusable key. */
async function runCommand(args: readonly string[], env: Env): Promise<number> {
  const directory = keyDirectory(env);
  if (loadIdentity(directory) === undefined) {
    throw new KeyFileError(`This machine is not registered. Run \`${WORKER_BIN} register <pairing link>\` first.`);
  }
  const offers = parseOffers(flag(args, '--offer') ?? env.FYW_OFFERS);
  const android = createAndroidDriver(androidSystem(env));
  const apple = createAppleDriver(appleSystem());
  // The machine's proxy switch the daemon pushes over the link (browser profiles only); held in memory, never written.
  const proxy = new ProxySwitch(tcpProbe);
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => stop.abort());
  const ended = await stayConnected({
    signal: stop.signal,
    sleep,
    random: Math.random,
    say: line => console.log(line),
    dial: linkDialer({
      directory,
      discoverRelay: async () =>
        await readHostedRelayFallback({ directoryUrl: HOSTED_RELAY_DIRECTORY_ORIGIN, fetcher: fetch }),
      openSocket,
      after,
      timer: (delayMs, run) => {
        const handle = setTimeout(run, delayMs);
        return () => clearTimeout(handle);
      },
      name: env.FYW_NAME ?? hostname(),
      offers,
      advertise: () =>
        advertise({
          requested: offers,
          androidCount: () => android.count(),
          appleCounts: () => apple.count(),
          browserRefusal: () => {
            const command = browserProgram(env);
            return typeof command === 'string' ? command : undefined;
          },
          say: line => console.log(line),
        }),
      serve: pipe =>
        serveBrowserChannels(
          {
            command: () => browserProgram(env),
            spawn: command => startBrowserProgram(command, env),
            after: (delayMs, run) => {
              const handle = setTimeout(run, delayMs);
              return () => clearTimeout(handle);
            },
            say: line => console.log(line),
            proxy,
          },
          pipe,
        ),
      now: Date.now,
      onLinked: (daemonName, notes) => {
        console.log(`Connected to ${daemonName}.`);
        for (const note of notes) console.log(note);
      },
    }),
  });
  console.log(ended.sentence);
  return ended.kind === 'stopped' ? 0 : EXIT_FINAL;
}

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw reason;
  }
};

function installPorts(env: Env): InstallPorts {
  // A compiled worker is its own command; run from a source checkout, the command is the runtime and the script.
  const compiled = basename(process.execPath) === WORKER_BIN;
  return {
    platform: process.platform,
    uid: process.getuid?.(),
    home: env.HOME ?? homedir(),
    command: compiled ? [process.execPath] : [process.execPath, resolve(process.argv[1] ?? '')],
    env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    exec: (command, commandArgs) =>
      new Promise(done =>
        execFile(command, [...commandArgs], (error, _stdout, stderr) =>
          done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stderr }),
        ),
      ),
    read: readText,
    write: (path, text) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    },
    remove: path => rmSync(path, { force: true }),
  };
}

async function run(argv: readonly string[], env: Env): Promise<number> {
  const [command, ...args] = argv;
  if (command === 'register' && args.length === 1 && args[0] !== undefined) return await registerCommand(args[0], env);
  if (command === 'run') return await runCommand(args, env);
  if (command === 'rotate' && args.length === 0) {
    console.log(
      await rotateCommand({
        directory: keyDirectory(env),
        open: async identity =>
          await workerTransport(
            {
              directory: keyDirectory(env),
              discoverRelay: async () =>
                await readHostedRelayFallback({ directoryUrl: HOSTED_RELAY_DIRECTORY_ORIGIN, fetcher: fetch }),
              openSocket,
              after,
            },
            identity,
          ),
        newKey: async () => await generateDeviceKey(globalThis.crypto.subtle, crypto),
      }),
    );
    return 0;
  }
  if (command === 'install') {
    const directory = keyDirectory(env);
    if (loadIdentity(directory) === undefined) {
      throw new KeyFileError(`This machine is not registered. Run \`${WORKER_BIN} register <pairing link>\` first.`);
    }
    console.log(await install(installPorts(env), { offers: parseOffers(flag(args, '--offer') ?? env.FYW_OFFERS) }));
    return 0;
  }
  if (command === 'uninstall') {
    console.log(await uninstall(installPorts(env)));
    return 0;
  }
  console.error(USAGE);
  return command === '--help' || command === 'help' ? 0 : 64;
}

try {
  process.exitCode = await run(process.argv.slice(2), process.env);
} catch (reason) {
  // Only sentences written for a person reach the screen; anything else is a bug and says so without a payload.
  const known = reason instanceof RegisterRefusal || reason instanceof KeyFileError || reason instanceof InstallRefusal;
  console.error(known ? (reason as Error).message : `${WORKER_BIN} stopped unexpectedly (${(reason as Error).name}).`);
  // An unusable key file or a refused setting is final (no service manager should restart into the same sentence); a bug restarts.
  process.exitCode = reason instanceof KeyFileError || reason instanceof InstallRefusal ? EXIT_FINAL : 1;
}
