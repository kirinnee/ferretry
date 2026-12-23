import type { PluginClient, TerminalIo } from '@ferretry/kernel/manifest';
import { serveMcpOverStdio } from './adapters/stdio.ts';
import { ChannelPump } from './lib/serve/channel.ts';
import {
  EXIT_NOT_THE_BUILD,
  EXIT_UPDATED_AGAIN,
  HAND_BACK_PREFIX,
  HAND_OVER_SETTLE_MS,
  type Handshake,
  type HandOver,
  type HandOverShell,
  methodOf,
} from './lib/serve/hand-over.ts';
import { clientChannelPort, clientToolsPort } from './lib/serve/port.ts';
import type { Relay } from './lib/serve/relay.ts';
import { McpServer } from './lib/serve/server.ts';

/** The server name the runtimes register this server under (the fleet's fixed layer), and the name `initialize` says. */
const SERVER_NAME = 'ferretry';

export interface ServeContext {
  readonly client: PluginClient;
  readonly io: Pick<TerminalIo, 'err' | 'out'>;
  /** Standard input as chunks; absent where a build gives the verb none. */
  readonly stdin: (() => AsyncIterable<Uint8Array>) | undefined;
  /** This plugin's version, which `initialize` reports. */
  readonly version: string;
  /** The one line `initialize` carries; every behavioural instruction is in the appended system prompt. */
  readonly instructions: string;
  /**
   * The shell's wait, in milliseconds. The channel pump backs off with it; a shell that gives none has no channel (the
   * tools still work, and the daemon, seeing no poll, types messages instead).
   */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  /**
   * Whether the daemon answers its liveness route. The channel pump asks it after a first 401 (a booting daemon has not
   * loaded its tokens) and stops only on a second 401 from a daemon that said it was healthy. Absent: healthy.
   */
  readonly healthy?: (() => Promise<boolean>) | undefined;
  /**
   * Whether the launch gave Claude the channel flag: `FERRETRY_CHANNEL` is set ONLY in the `--mcp-config` of a launch whose
   * argv carries `--dangerously-load-development-channels`. The channel pump runs only then; without it the server is a
   * plain tools server and never polls, so the daemon never takes it for a listening channel.
   */
  readonly channel?: boolean | undefined;
  /** This process's subscriber id, fresh per process (the daemon fences older subscribers' claims with it). */
  readonly generation?: string | undefined;
  /**
   * Whether a package is on, read from the daemon's plugin inventory (the one owner of on/off). Absent where a build
   * cannot read it: every tool is then listed.
   */
  readonly isOn?: ((plugin: string) => Promise<boolean>) | undefined;
  /**
   * What lets this server pass its line on to a fresh one when the daemon is another build than this process (the machine
   * was updated under a ferret that keeps one of these for its whole life). Absent where a build cannot start a process.
   */
  readonly handOver?: HandOverShell | undefined;
}

/**
 * The hand-over this server holds: the cheap part here (recording the harness's handshake, the successor's way out), and
 * the relay loaded on the first refusal that needs it, so an idle server never carries it.
 */
function handOverOf(shell: HandOverShell, write: (line: string) => void, busy: { requests: number }): HandOver {
  const handshake: Handshake = {};
  // Requests of a successor that are waiting to leave with their refusal: not "other requests in flight".
  let parked = 0;
  let relay: Relay | undefined;
  let loading: Promise<Relay> | undefined;
  // One relay however many refusals arrive together: the module loads once and the first caller makes it.
  const relayOf = async (): Promise<Relay> => {
    loading ??= import('./lib/serve/relay.ts').then(({ Relay: Made }) => {
      relay = new Made(shell, write, handshake);
      return relay;
    });
    return await loading;
  };
  const successor = shell.role === 'successor';
  return {
    noted: message => {
      if (methodOf(message) === 'initialize') handshake.initialize = message;
      else if (methodOf(message) === 'notifications/initialized') handshake.initialized = message;
    },
    wants: error => shell.otherBuild(error) !== undefined,
    pass: async (error, message) => {
      if (successor) {
        // A successor starts no one: it hands what it refused back to the process that started it, and ends saying why.
        const id = (message as { id?: unknown } | undefined)?.id;
        shell.note(`${HAND_BACK_PREFIX}${JSON.stringify(id === undefined ? [] : [id])}`);
        // Every other request it holds is answered, or refused and handed back too, before it ends (a short limit): what is
        // never sent is never answered as one that may have run, and a pump refused first cuts no call short.
        if (id !== undefined) parked += 1;
        const until = shell.now() + HAND_OVER_SETTLE_MS;
        while (busy.requests - parked > 0 && shell.now() < until) await shell.sleep(25);
        return await shell.leave(shell.otherBuild(error) === 'updated' ? EXIT_UPDATED_AGAIN : EXIT_NOT_THE_BUILD);
      }
      return await (await relayOf()).pass(message);
    },
    divert: line => relay?.divert(line) ?? false,
    close: async () => await relay?.close(),
  };
}

/** `input` until it ends or `ended` settles, whichever is first. Never waits on the source after `ended`. */
async function* endedBy(input: AsyncIterable<Uint8Array>, ended: Promise<'revoked'>): AsyncGenerator<Uint8Array> {
  const iterator = input[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), ended]);
      if (next === 'revoked' || next.done === true) return;
      yield next.value;
    }
  } finally {
    // Not awaited: a source blocked on a read (standard input) would hold the exit open.
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}

/**
 * `mcp serve`: the agent tools as an MCP server over standard input and output. Its own module, importing neither the
 * manifest nor the servers controller, so the shell can run it without loading the rest of this plugin's CLI half (a
 * ferret keeps one of these for the life of its pane).
 *
 * It is also Ferretry's CHANNEL into a Claude Code session ({@link ChannelPump}): once the client says it is initialized,
 * messages the daemon holds for this session are written to the same output as `notifications/claude/channel`.
 */
export async function serveTools({
  client,
  io,
  stdin,
  version,
  instructions,
  sleep,
  healthy,
  channel,
  generation,
  isOn,
  handOver: shell,
}: ServeContext): Promise<number> {
  if (stdin === undefined) {
    io.err('this build gives `mcp serve` no standard input to read.\n');
    return 70;
  }
  const write = (line: string): void => {
    io.out(line);
  };
  const busy = { requests: 0 };
  const handOver = shell === undefined ? undefined : handOverOf(shell, write, busy);
  const pump =
    sleep === undefined || channel !== true
      ? undefined
      : new ChannelPump(clientChannelPort(client), write, {
          generation: generation ?? crypto.randomUUID(),
          sleep,
          ...(healthy === undefined ? {} : { healthy }),
          onError: message => {
            io.err(`${message}\n`);
          },
          ...(handOver === undefined
            ? {}
            : { handedOver: async (error: unknown) => handOver.wants(error) && (await handOver.pass(error)) === true }),
        });
  // Set when the daemon refuses this ferret's credential: the input is then cut off so the server ends, and fails.
  let ended: (() => void) | undefined;
  const revoked = new Promise<'revoked'>(resolve => {
    ended = () => {
      resolve('revoked');
    };
  });
  let credentialRevoked = false;
  const server = new McpServer(
    isOn === undefined ? clientToolsPort(client) : { ...clientToolsPort(client), isOn },
    {
      name: SERVER_NAME,
      version,
      instructions,
      channel: channel === true,
      ...(sleep === undefined ? {} : { sleep }),
    },
    () => {
      // Never awaited: it ends when stopped, and a poll still waiting at the daemon must not hold the process open.
      void pump
        ?.start()
        .then(outcome => {
          if (outcome !== 'credential_revoked') return;
          credentialRevoked = true;
          ended?.();
        })
        .catch(() => undefined);
    },
    handOver,
  );
  await serveMcpOverStdio(
    {
      // Counted, so a successor refused for another build can let the other requests it holds settle before it ends.
      handle: async message => {
        busy.requests += 1;
        try {
          return await server.handle(message);
        } finally {
          busy.requests -= 1;
        }
      },
    },
    endedBy(stdin(), revoked),
    write,
    undefined,
    handOver === undefined ? undefined : line => handOver.divert(line),
  );
  pump?.stop();
  // The harness closed standard input: a fresh server it was handed over to ends with it, and no process is left behind.
  await handOver?.close();
  // A server whose credential is gone exits non-zero, so Claude shows it as failed instead of a zombie that answers nothing.
  return credentialRevoked ? 1 : 0;
}
