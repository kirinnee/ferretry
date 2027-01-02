#!/usr/bin/env bun
import { startBrowserProgram } from './drivers/browser/child.ts';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { directDial, pairOnLeg, WebCryptoRelayCrypto, type SocketLike } from '@ferretry/app/pair-client';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '@ferretry/plugin-connections/contract';
import { readHostedRelayFallback } from '@ferretry/plugin-connections/discovery';
import { secretMemoryRefusal } from '@ferretry/kernel/worker';
import {
  COMMANDS_OFFER,
  NO_PAGE,
  type RemoteCapability,
  readYesKey,
  type YesAllows,
  yesKeyMark,
} from '../contract/index.ts';
import { advertise } from './advertise.ts';
import { checkYes } from './commands/check.ts';
import { endMarked, forgetEmpty, startCommand, whatIsLeft } from './commands/child.ts';
import { KEEPER_COMMAND, keep, kept, startKeeper } from './commands/keeper.ts';
import { addYesKey, keysToChange, OwnersYes, reachesFile, removeYesKeys, yesKeys } from './commands/owner.ts';
import { CommandServer } from './commands/serve.ts';
import { startTerminal } from './commands/terminal.ts';
import { loginShell, userHere } from './commands/user.ts';
import { createAndroidDriver } from './drivers/android/driver.ts';
import { serveBrowserChannels } from './drivers/browser/driver.ts';
import { namedInProcesses, pageFolders, startPageProgram, stateHere } from './drivers/browser/page-system.ts';
import { pageCommand, PageServer } from './drivers/browser/pages.ts';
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
import { type CommandsLane, linkDialer } from './dial.ts';
import { phoneLane } from './phones/compose.ts';
import { stayConnected } from './reconnect.ts';
import { register, RegisterRefusal } from './register.ts';

/** The worker program. This file is the composition root: the only place that names a real socket, clock, file or network. */

const USAGE = [
  `Usage: ${WORKER_BIN} register <pairing link>       register this machine with a daemon, once`,
  `       ${WORKER_BIN} run --offer <what it can run>  stay connected to that daemon (browser, terminal, android, ios, ipados, watchos)`,
  `       ${WORKER_BIN} yes-from <text from the app>    whose yes lets ferrets run commands here (--remove takes it back)`,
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

/** Timers of one piece of work. A limit left standing after the answer would hold the program open until it runs out. */
function limits() {
  const standing = new Set<ReturnType<typeof setTimeout>>();
  return {
    after: (delayMs: number, run: () => void): void => void standing.add(setTimeout(run, delayMs)),
    drop: (): void => {
      for (const limit of standing) clearTimeout(limit);
    },
  };
}

async function registerCommand(link: string, env: Env): Promise<number> {
  const directory = keyDirectory(env);
  // Starting refuses an exposed key file before anything else happens (a readable key is a key that may be gone).
  const existing = loadIdentity(directory);
  const limit = limits();
  const message = await register(link, {
    discoverRelay: async () =>
      await readHostedRelayFallback({ directoryUrl: HOSTED_RELAY_DIRECTORY_ORIGIN, fetcher: fetch }),
    dial: (address, daemonId) => directDial({ address, daemonId, openSocket, after: limit.after }),
    pair: pairOnLeg(crypto, limit.after),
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
  }).finally(limit.drop);
  console.log(message);
  return 0;
}

/** How this program is started again as a helper of itself: a compiled worker is its own command, a checkout is the runtime and the script. */
const ownCommand = (): readonly string[] =>
  basename(process.execPath) === WORKER_BIN ? [process.execPath] : [process.execPath, resolve(process.argv[1] ?? '')];

const NO_KEY = `This computer does not know whose yes to take, so no commands run here. In the app: Settings › Machines › this machine, and run the line it shows here (${WORKER_BIN} yes-from …).`;
const LOOK_FOR_KEY_MS = 3_000;

/**
 * `yes-from`: keeps whose yes counts here. THE ONE LOOK BY EYE: the line came through a clipboard, so its short form must be the one the
 * page shows, and a person says so. Nobody there to ask is a no.
 */
async function yesFromCommand(text: string, env: Env): Promise<number> {
  const places = { directory: keyDirectory(env) };
  if (text === '--remove') {
    console.log(removeYesKeys(places));
    return 0;
  }
  const key = readYesKey(text);
  if (key === undefined) throw new InstallRefusal('That is not the text the app shows. Copy the whole line again.');
  if (!process.stdin.isTTY)
    throw new InstallRefusal(
      'Nobody is here to compare the signs with the app, so nothing was kept. Run it in a terminal.',
    );
  // Before anybody compares signs for a key that could not count.
  keysToChange(places, text);
  console.log(`The app must show exactly these signs:  ${await yesKeyMark(key)}`);
  console.log(`Ferrets that its owner says yes to can then run any command here as the user ${userHere()}.`);
  const answer = (prompt('Does it show them? [y/N]') ?? '').trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    console.log('Nothing was kept.');
    return 1;
  }
  console.log(`Kept in ${addYesKey(key, places)}.`);
  return 0;
}

/** What a yes to this worker can always allow. The hello says it and a yes is held against it; `page` comes once a browser opened here. */
const CAN: readonly YesAllows[] = ['run', 'terminal'];

/** What begins everything one registration starts here: its processes and its folders. */
const ownMark = (directory: string): string =>
  createHash('sha256').update(identityPath(directory)).digest('hex').slice(0, 16);
const foldersHere = (env: Env, directory: string) =>
  pageFolders(stateHere(env, env.HOME ?? homedir()), ownMark(directory));

/** Everything that runs commands here, or nothing when this worker was not started for them. */
function commandsHere(env: Env, directory: string, deviceId: string, name: string) {
  const own = ownMark(directory);
  /** What the one try of a browser said: `page`, or `nopage` and why. */
  let pages: string | undefined;
  const say = (line: string): void => console.log(line);
  const user = userHere();
  const keys = () => yesKeys({ directory });
  const owner = new OwnersYes({
    self: { worker: deviceId, name, user },
    keys,
    get can() {
      return pages === 'page' ? [...CAN, 'page' as const] : CAN;
    },
    check: checkYes,
    random: () => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).toString('hex'),
    forward: () => performance.now(),
    ...reachesFile(directory),
  });
  // What a worker that was killed hard left behind, when its keeper was killed with it.
  const folders = foldersHere(env, directory);
  const clearOld = folders.standing();
  const swept = endMarked(`${own}.`).then(clearOld);
  const keeper = startKeeper(ownCommand(), own, say);
  const processes = kept(
    {
      start: async spec => await startCommand(spec, env, env.HOME ?? homedir()),
      open: async spec => await startTerminal(spec, env, env.HOME ?? homedir(), loginShell()),
      end: endMarked,
      left: whatIsLeft,
      forgetEmpty,
    },
    keeper,
  );
  const later = (delayMs: number, run: () => void): (() => void) => {
    const handle = setTimeout(run, delayMs);
    return () => clearTimeout(handle);
  };
  const server = new CommandServer({
    processes,
    owner,
    own,
    forward: () => performance.now(),
    wall: Date.now,
    after: later,
    say,
  });
  const browsers = new PageServer(
    {
      command: () => pageCommand(browserProgram(env)),
      start: async (command, place, onGroup) => await startPageProgram(command, place, env, onGroup),
      folder: folders.make,
      remove: folders.remove,
      named: namedInProcesses,
      processes,
      after: later,
      now: () => performance.now(),
      say,
    },
    server,
  );
  const wanting = new Set<() => void>();
  let trying: Promise<void> | undefined;
  /** One browser, once, for nobody. It never holds the link up: commands stand at once, and the next hello says what came of it. */
  const tryPages = (): void => {
    if (typeof browserProgram(env) === 'string') {
      pages = `${NO_PAGE}program`;
      return;
    }
    trying ??= browsers
      .tried(`${own}.try.`)
      .then(word => {
        pages = word ?? 'page';
        // It only was too slow, or broke without a reason known here: the next link tries again.
        if (word === NO_PAGE || word === `${NO_PAGE}update`) trying = undefined;
        if (word !== undefined) say(`Web pages do not open here for ferrets (${word}); commands do.`);
        for (const ready of wanting) ready();
      })
      .catch(() => {
        trying = undefined;
      });
  };
  return {
    lane: async (): Promise<CommandsLane | undefined> => {
      await swept;
      if (keys().length === 0) {
        say(NO_KEY);
        return undefined;
      }
      tryPages();
      const said = pages;
      return {
        offer: { user, reaches: await owner.reaches(), can: said === undefined ? CAN : [...CAN, said] },
        serve: (lane, small) => server.serve(lane, small),
        servePages: lane => browsers.serve(lane),
        untilMore: ready => {
          const heard = (): void => {
            // Something runs here already: that is worth more than saying it now.
            if (pages !== said && server.idle) ready();
          };
          wanting.add(heard);
          heard();
          return () => wanting.delete(heard);
        },
      };
    },
    untilKey: (ready: () => void): (() => void) => {
      const timer = setInterval(() => {
        if (keys().length > 0) ready();
      }, LOOK_FOR_KEY_MS);
      return () => clearInterval(timer);
    },
    close: () => {
      server.close();
      keeper.close();
    },
  };
}

const browserProgram = (env: Env): ReturnType<typeof browserCommand> =>
  browserCommand({
    environment: env,
    executable: process.execPath,
    exists: existsSync,
    which: name => Bun.which(name) ?? undefined,
  });

const NO_BROWSER_OFFERED =
  'This computer does not offer browser: its worker was not started for it, or had no browser program when it connected.';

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

/** The browsers that run here, by identity; one that is ending stands in it until it is gone. */
const browserIdentities = new Map<string, import('./drivers/browser/driver.ts').DriverChild>();

/** `run`: dial, hold the link, dial again after a drop; stop for good on a removal, a replacement or an unusable key. */
async function runCommand(args: readonly string[], env: Env): Promise<number> {
  const directory = keyDirectory(env);
  const identity = loadIdentity(directory);
  if (identity === undefined) {
    throw new KeyFileError(`This machine is not registered. Run \`${WORKER_BIN} register <pairing link>\` first.`);
  }
  const asked = parseOffers(flag(args, '--offer') ?? env.FYW_OFFERS);
  const offers = asked.filter((name): name is RemoteCapability => name !== COMMANDS_OFFER);
  const name = env.FYW_NAME ?? hostname();
  const commands = asked.includes(COMMANDS_OFFER) ? commandsHere(env, directory, identity.deviceId, name) : undefined;
  const android = createAndroidDriver(androidSystem(env));
  const apple = createAppleDriver(appleSystem());
  const timer = (delayMs: number, run: () => void): (() => void) => {
    const handle = setTimeout(run, delayMs);
    return () => clearTimeout(handle);
  };
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      // Asked twice, it goes now. What still runs under a yes is the keeper's, as after any hard end.
      if (stop.signal.aborted) process.exit(0);
      stop.abort();
    });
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
      timer,
      name,
      offers,
      say: line => console.log(line),
      ...(commands === undefined ? {} : { commands: commands.lane, untilCommands: commands.untilKey }),
      advertise: () =>
        advertise({
          requested: asked,
          androidCount: () => android.count(),
          appleCounts: () => apple.count(),
          browserRefusal: () => {
            const command = browserProgram(env);
            return typeof command === 'string' ? command : undefined;
          },
          say: line => console.log(line),
        }),
      servePhones: phoneLane({ environment: env, timer, now: Date.now, say: line => console.log(line) }),
      serve: (pipe, offers) =>
        serveBrowserChannels(
          {
            identities: browserIdentities,
            // Looked at here, whatever the daemon asks for: this worker serves only what it was started for.
            command: () => (offers.includes('browser') ? browserProgram(env) : NO_BROWSER_OFFERED),
            spawn: command => startBrowserProgram(command, env),
            after: (delayMs, run) => {
              const handle = setTimeout(run, delayMs);
              return () => clearTimeout(handle);
            },
            say: line => console.log(line),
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
  commands?.close();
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
  return {
    platform: process.platform,
    uid: process.getuid?.(),
    home: env.HOME ?? homedir(),
    command: ownCommand(),
    env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    exec: (command, commandArgs) =>
      new Promise(done =>
        execFile(command, [...commandArgs], (error, _stdout, stderr) =>
          done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stderr }),
        ),
      ),
    pause: async ms => await new Promise(done => setTimeout(done, ms)),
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
  if (
    command === 'register' &&
    args[0] !== undefined &&
    (args.length === 1 || flag(args, '--yes-from') !== undefined)
  ) {
    const yesFrom = flag(args, '--yes-from');
    const registered = await registerCommand(args[0], env);
    return registered !== 0 || yesFrom === undefined ? registered : await yesFromCommand(yesFrom, env);
  }
  if (command === 'yes-from' && args[0] !== undefined) return await yesFromCommand(args[0], env);
  if (command === KEEPER_COMMAND && args[0] !== undefined) {
    // A service manager tells every process of the service to stop at once. That is when the keeper has its work: it goes when that is done.
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => undefined);
    await keep(args[0], process.stdin, foldersHere(env, keyDirectory(env)).standing);
    return 0;
  }
  if (command === 'run') return await runCommand(args, env);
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

/**
 * How long the program may stand after its last word. Everything is ended or being ended by then: what ran under a yes has five seconds before it is
 * killed, and the keeper goes on with the rest. Only a line whose other side never says good-bye would hold it longer.
 */
const GONE_AFTER_MS = 6_000;
/** The same with a browser still ending: it has ten seconds before it is killed. */
const GONE_WITH_BROWSERS_MS = 11_000;

try {
  const refusal = secretMemoryRefusal();
  if (refusal !== undefined) throw new InstallRefusal(refusal);
  process.exitCode = await run(process.argv.slice(2), process.env);
} catch (reason) {
  // Only sentences written for a person reach the screen; anything else is a bug and says so without a payload.
  const known = reason instanceof RegisterRefusal || reason instanceof KeyFileError || reason instanceof InstallRefusal;
  console.error(known ? (reason as Error).message : `${WORKER_BIN} stopped unexpectedly (${(reason as Error).name}).`);
  // An unusable key file or a refused setting is final (no service manager should restart into the same sentence); a bug restarts.
  process.exitCode = reason instanceof KeyFileError || reason instanceof InstallRefusal ? EXIT_FINAL : 1;
}
setTimeout(() => process.exit(), browserIdentities.size === 0 ? GONE_AFTER_MS : GONE_WITH_BROWSERS_MS).unref();
