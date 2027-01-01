import type { SocketListeners, TransportSocket } from '@ferretry/app/pair-client';
import {
  COMMANDS_OFFER,
  type CommandsOffer,
  LINK_CLOSES,
  REMOTES_PROTOCOL,
  WelcomeSchema,
  type Counts,
  type RemoteCapability,
} from '../contract/index.ts';

/**
 * ONE LINK, from the stream opening to its end: say hello, wait for the welcome, then hold the link until it ends.
 *
 * It decides nothing about what happens next: it reports HOW the link ended and `reconnect.ts` decides. What crosses the link
 * afterwards (the process bus) belongs to the pieces that use it, so binary frames are accepted and ignored here.
 */

/** The link route the worker dials. A worker is admitted nowhere else. */
export const LINK_PATH = '/v1/remotes/link';

/** A daemon that has not welcomed us this long after the stream opened is not going to. */
export const WELCOME_WAIT_MS = 15_000;

/** The port a link needs from the session layer: open one stream. The app's `SessionTransport` is exactly this. */
export interface LinkTransport {
  socket(path: string, listeners: SocketListeners): TransportSocket;
}

export interface LinkPorts {
  readonly transport: LinkTransport;
  readonly name: string;
  readonly offers: readonly RemoteCapability[];
  /** How many of each, for the offers that come in numbers (`android` × 3). */
  readonly counts?: Counts;
  /** Present when this worker was started to take commands. */
  readonly commands?: CommandsOffer;
  readonly now: () => number;
  /** Called once the daemon has welcomed this worker, with what it changed about the hello (a clipped count), if anything. */
  readonly onWelcome?: (notes: readonly string[]) => void;
  /** The bytes the daemon sends after the welcome (channel frames), as the session delivered them. */
  readonly onBinary?: (bytes: Uint8Array) => void;
  /** Runs `run` after `delayMs`; the returned function cancels it. */
  readonly after: (delayMs: number, run: () => void) => () => void;
}

/** How a link ended. `code` is the close the daemon (or the carrier) ended it with; absent when the stream never opened. */
export interface LinkEnd {
  /** Whether the daemon welcomed this worker before the end. */
  readonly welcomed: boolean;
  /** How long the link was up (welcome to end), 0 when it never was. */
  readonly upMs: number;
  readonly code?: number;
  readonly reason: string;
}

/** The link's end, plus a way to leave it on purpose. */
export interface RunningLink {
  readonly ended: Promise<LinkEnd>;
  /** Sends bytes to the daemon (after the welcome). */
  readonly send: (bytes: Uint8Array) => void;
  /** Bytes `send` accepted that the session has not sent yet (0 when the socket cannot say). */
  readonly queued: () => number;
  readonly leave: () => void;
}

const hello = (ports: LinkPorts): string =>
  JSON.stringify({
    t: 'hello',
    protocol: REMOTES_PROTOCOL,
    name: ports.name,
    capabilities: [...ports.offers, ...(ports.commands === undefined ? [] : [COMMANDS_OFFER])],
    ...(ports.counts === undefined || Object.keys(ports.counts).length === 0 ? {} : { counts: ports.counts }),
    ...(ports.commands === undefined ? {} : { commands: ports.commands }),
  });

/**
 * Whether a daemon ended the link because it is older than commands: it refuses the whole hello, with one of these two sentences
 * (the releases before commands say nothing else to a hello that is right in every other way).
 */
export const refusedForCommands = (end: LinkEnd): boolean =>
  !end.welcomed &&
  end.code === LINK_CLOSES.badHello.code &&
  /^(?:The first message must be a hello|This worker offers "terminal")/u.test(end.reason);

export function openLink(ports: LinkPorts): RunningLink {
  let socket: TransportSocket | undefined;
  let welcomedAt: number | undefined;
  let settle: (end: LinkEnd) => void = () => undefined;
  const ended = new Promise<LinkEnd>(resolve => {
    settle = resolve;
  });
  const finish = (reason: string, code?: number): void => {
    cancelWait();
    settle({
      welcomed: welcomedAt !== undefined,
      upMs: welcomedAt === undefined ? 0 : Math.max(0, ports.now() - welcomedAt),
      reason,
      ...(code === undefined ? {} : { code }),
    });
  };
  const cancelWait = ports.after(WELCOME_WAIT_MS, () => {
    if (welcomedAt === undefined) {
      socket?.close(LINK_CLOSES.helloLate.code, 'no welcome arrived in time');
      finish('the daemon did not welcome this worker in time');
    }
  });
  socket = ports.transport.socket(LINK_PATH, {
    onOpen: () => socket?.send(hello(ports)),
    onFrame: frame => {
      if (typeof frame !== 'string') {
        if (welcomedAt !== undefined) ports.onBinary?.(frame);
        return;
      }
      if (welcomedAt !== undefined) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(frame);
      } catch {
        parsed = undefined;
      }
      const welcome = WelcomeSchema.safeParse(parsed);
      if (welcome.success) {
        welcomedAt = ports.now();
        cancelWait();
        ports.onWelcome?.(welcome.data.notes ?? []);
      }
    },
    onClose: (reason, code) => finish(reason, code),
  });
  return {
    ended,
    send: bytes => socket?.send(bytes),
    queued: () => socket?.queued?.() ?? 0,
    leave: () => {
      socket?.close(1000, 'this worker stopped');
      finish('this worker stopped', 1000);
    },
  };
}
