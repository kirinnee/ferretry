import {
  BUS_ERROR_SENTENCES,
  BUS_PROTOCOL,
  HELLO_REFUSALS,
  type BuildHash,
  type BusPayload,
  type BusPeer,
  type HelloRefusalCode,
  type HostApi,
  type HostedProgramContext,
  type HostedProgramFactory,
  type ProcessIdentity,
  type ProcessToHostFrame,
} from '../../../contract/bus/index.ts';
import type { TailImplementation } from '../../../contract/kernel.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import { BusEngine, type FramedTransport, type SizedTransport } from '../../../bus/index.ts';
import { CHILD_EXIT } from './child.ts';

/** What carries the bus between the host and the daemon, kept alive by something else: a new transport per connection. */
interface LinkRunner {
  /** Starts walking to the daemon; `onConnected` is called with a fresh transport for every connection that opens. */
  start(): void;
  /** The daemon welcomed the current connection's hello. */
  welcomed(): void;
  /** Ends whatever is open and stops walking. */
  stop(): void;
}

export interface LinkedChildPorts {
  readonly program: HostedProgramFactory;
  readonly identity: ProcessIdentity;
  readonly build: BuildHash;
  readonly halves: readonly TailImplementation[];
  readonly environment: Readonly<Record<string, string>>;
  /** The worker threads this process may start, handed to the program. */
  readonly workers?: NonNullable<HostedProgramContext['workers']>;
  /** What this machine offers, handed to the program as its context's `offer`. */
  readonly offer?: NonNullable<HostedProgramContext['offer']>;
  /** What its owner allowed and asked to stop, handed to the program as its context's `consent`. */
  readonly consent?: NonNullable<HostedProgramContext['consent']>;
  readonly ferrets?: NonNullable<HostedProgramContext['ferrets']>;
  readonly clock: Clock;
  readonly say: (line: string) => void;
  /** Builds the runner for this host; `onConnected` is where each connection's bus is made. */
  readonly runner: (onConnected: (transport: FramedTransport<unknown>) => void) => LinkRunner;
  /** Resolves when the operator asks the host to stop. */
  readonly stopped: Promise<void>;
}

/** The link's transport, telling which refusal the daemon answered the hello with: the engine only says that it closed. */
function hearingRefusal(
  transport: SizedTransport<ProcessToHostFrame>,
  refused: (sentence: string) => void,
): SizedTransport<ProcessToHostFrame> {
  return {
    send: frame => transport.send(frame),
    measure: frame => transport.measure(frame),
    onFrame: listener =>
      transport.onFrame(raw => {
        const frame = raw as { readonly t?: unknown; readonly code?: unknown };
        // This build's own sentence for the code, never text off the wire.
        if (frame.t === 'refused' && Object.hasOwn(HELLO_REFUSALS, String(frame.code)))
          refused(HELLO_REFUSALS[frame.code as HelloRefusalCode]);
        listener(raw);
      }),
    onDrain: listener => transport.onDrain(listener),
    onClosed: listener => transport.onClosed(listener),
    close: closed => transport.close(closed),
  };
}

/**
 * THE PROCESS END OF A HOST THAT RAN ITSELF: the same program `fyd tails` runs under the daemon, with its bus carried by a link
 * to a daemon on another machine instead of by its stdio. The program is built ONCE, started at the first welcome, and kept
 * for the life of the process; each
 * connection gets a fresh process-side engine that says the SAME hello (same identity, same epoch), so a drop and a return
 * resume where the host stood and a request it repeats is answered from the daemon's ledger. A bus that closes does not end the
 * host: the link walks again after a backoff (`HostLink`); only the operator's stop does. `0` after a stop, `64` when the
 * program could not be built.
 */
export async function runLinkedChild(ports: LinkedChildPorts): Promise<number> {
  // The current connection's bus, and the same once the daemon welcomed it: only that one is spoken through.
  let engine: BusEngine | undefined;
  let live: BusEngine | undefined;
  let started = false;
  const host: BusPeer<HostApi>['call'] = (id, method, body, ...rest) =>
    live === undefined
      ? Promise.resolve({ ok: false, error: { code: 'closed', sentence: BUS_ERROR_SENTENCES.closed } })
      : live.peer<HostApi>({ caller: ports.identity.owner }).call(id, method, body, ...rest);
  const announce = (topic: string, body: BusPayload): void =>
    (live?.emitter() as { emit(topic: string, body: BusPayload): void } | undefined)?.emit(topic, body);
  const built = await ports.program.build({
    host,
    announce,
    clock: ports.clock,
    say: ports.say,
    identity: ports.identity,
    halves: ports.halves,
    environment: ports.environment,
    linked: true,
    ...(ports.workers === undefined ? {} : { workers: ports.workers }),
    ...(ports.offer === undefined ? {} : { offer: ports.offer }),
    ...(ports.consent === undefined ? {} : { consent: ports.consent }),
    ...(ports.ferrets === undefined ? {} : { ferrets: ports.ferrets }),
  });
  if ('refused' in built) {
    ports.say(built.refused);
    return CHILD_EXIT.notStarted;
  }
  // The refusal already said, so a daemon that keeps refusing is not repeated at each try.
  let told: string | undefined;
  const runner = ports.runner(transport => {
    let refusal: string | undefined;
    const next = new BusEngine({
      side: 'process',
      transport: hearingRefusal(transport as FramedTransport<ProcessToHostFrame>, sentence => (refusal = sentence)),
      clock: ports.clock,
      hello: { t: 'hello', protocol: BUS_PROTOCOL, build: ports.build, identity: ports.identity },
      methods: built.methods,
      handlers: built.handlers,
      ...(built.sources === undefined ? {} : { sources: built.sources }),
      ...(built.lanes === undefined ? {} : { lanes: built.lanes }),
    });
    engine = next;
    next.onClosed(closed => {
      if (engine === next) engine = undefined;
      if (live === next) live = undefined;
      if (refusal === undefined) ports.say(closed.sentence);
      else if (refusal !== told) ports.say(refusal);
      told = refusal ?? told;
    });
    void next.ready.then(welcome => {
      if (welcome === undefined || engine !== next) return;
      live = next;
      told = undefined;
      runner.welcomed();
      // The program starts once, at the first welcome: what it asks of the daemon at its start has someone to answer.
      if (started) return;
      started = true;
      built.start?.();
    });
    next.start();
  });
  runner.start();
  await ports.stopped;
  runner.stop();
  engine?.close('ended');
  await built.stop().catch(() => undefined);
  return CHILD_EXIT.drained;
}
