import {
  BUS_ERROR_SENTENCES,
  BUS_PROTOCOL,
  type BuildHash,
  type BusPayload,
  type BusPeer,
  type HostApi,
  type HostedProgramFactory,
  type ProcessIdentity,
  type ProcessToHostFrame,
} from '../../../contract/bus/index.ts';
import type { TailImplementation } from '../../../contract/kernel.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import { BusEngine, type FramedTransport } from '../../../bus/index.ts';
import { CHILD_EXIT } from './child.ts';

/** What carries the bus between the host and the daemon, kept alive by something else: a new transport per connection. */
interface LinkRunner {
  /** Starts walking to the daemon; `onConnected` is called with a fresh transport for every connection that opens. */
  start(): void;
  /** Ends whatever is open and stops walking. */
  stop(): void;
}

export interface LinkedChildPorts {
  readonly program: HostedProgramFactory;
  readonly identity: ProcessIdentity;
  readonly build: BuildHash;
  readonly halves: readonly TailImplementation[];
  readonly environment: Readonly<Record<string, string>>;
  readonly clock: Clock;
  readonly say: (line: string) => void;
  /** Builds the runner for this host; `onConnected` is where each connection's bus is made. */
  readonly runner: (onConnected: (transport: FramedTransport<unknown>) => void) => LinkRunner;
  /** Resolves when the operator asks the host to stop. */
  readonly stopped: Promise<void>;
}

/**
 * THE PROCESS END OF A HOST THAT RAN ITSELF: the same program `fyd tails` runs under the daemon, with its bus carried by a link
 * to a daemon on another machine instead of by its stdio. The program is built ONCE and kept for the life of the process; each
 * connection gets a fresh process-side engine that says the SAME hello (same identity, same epoch), so a drop and a return
 * resume where the host stood and a request it repeats is answered from the daemon's ledger. A bus that closes does not end the
 * host: the link walks again after a backoff (`HostLink`); only the operator's stop does. `0` after a stop, `64` when the
 * program could not be built.
 */
export async function runLinkedChild(ports: LinkedChildPorts): Promise<number> {
  let engine: BusEngine | undefined;
  const host: BusPeer<HostApi>['call'] = (id, method, body, ...rest) =>
    engine === undefined
      ? Promise.resolve({ ok: false, error: { code: 'closed', sentence: BUS_ERROR_SENTENCES.closed } })
      : engine.peer<HostApi>({ caller: ports.identity.owner }).call(id, method, body, ...rest);
  const announce = (topic: string, body: BusPayload): void =>
    (engine?.emitter() as { emit(topic: string, body: BusPayload): void } | undefined)?.emit(topic, body);
  const built = await ports.program.build({
    host,
    announce,
    clock: ports.clock,
    say: ports.say,
    identity: ports.identity,
    halves: ports.halves,
    environment: ports.environment,
  });
  if ('refused' in built) {
    ports.say(built.refused);
    return CHILD_EXIT.notStarted;
  }
  const runner = ports.runner(transport => {
    const next = new BusEngine({
      side: 'process',
      transport: transport as FramedTransport<ProcessToHostFrame>,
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
      ports.say(closed.sentence);
    });
    next.start();
  });
  runner.start();
  built.start?.();
  await ports.stopped;
  runner.stop();
  engine?.close('ended');
  await built.stop().catch(() => undefined);
  return CHILD_EXIT.drained;
}
