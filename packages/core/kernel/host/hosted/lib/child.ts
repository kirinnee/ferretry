import {
  BUS_LIMITS,
  BUS_PROTOCOL,
  type HostedProgramContext,
  BUS_ERROR_SENTENCES,
  type BusPayload,
  type BusPeer,
  type HostApi,
  type HostedProgramFactory,
  type ProcessToHostFrame,
} from '../../../contract/bus/index.ts';
import type { TailImplementation } from '../../../contract/kernel.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import { BusEngine, FramedTransport, type ByteLink } from '../../../bus/index.ts';
import { decodeLaunched } from './launch.ts';

/** The exit codes of a hosted process: it ended well, or the bus ended it, or it could not start. */
export const CHILD_EXIT = { drained: 0, busClosed: 1, notStarted: 64 } as const;

export interface ChildPorts {
  /** The value of the identity environment variable the daemon wrote (`HOSTED_ENVIRONMENT`), or `undefined`. */
  readonly identity: string | undefined;
  /** The process's own stdin and stdout, as a byte link. NOTHING else may write to stdout: it is the bus. */
  readonly link: ByteLink;
  readonly clock: Clock;
  /** A line for the operator's terminal (stderr); never the bus. */
  readonly say: (line: string) => void;
  /** The program this process runs, if its word has one (the generated registry's). Absent: it holds still. */
  readonly program?: HostedProgramFactory;
  /** Every plugin's `tail` half, handed to the program. */
  readonly halves?: readonly TailImplementation[];
  /** What the daemon put in the launch environment for the program. */
  readonly environment?: Readonly<Record<string, string>>;
  /** The worker threads this process may start, handed to the program. */
  readonly workers?: NonNullable<HostedProgramContext['workers']>;
  /** Reading folders with the daemon's fence, handed to the program. */
  readonly reading?: NonNullable<HostedProgramContext['reading']>;
}

/**
 * THE PROCESS END of a hosted process: say hello with the identity the daemon launched it with, beat, and drain when
 * asked. With a `program` it answers and serves what the program gives the engine and stops it when the bus ends; without
 * one it is a bus peer that holds still and answers every request `unknown-method`. It ends when the bus does: `0` after a
 * drain, `1` for any other close, `64` when it was not started by the daemon at all or its program could not be built.
 */
export async function runHostedChild(ports: ChildPorts): Promise<number> {
  const decoded = decodeLaunched(ports.identity);
  if (!decoded.ok) {
    ports.say(decoded.sentence);
    return CHILD_EXIT.notStarted;
  }
  const { launched } = decoded;
  // The program is built before the engine exists (it supplies the engine's methods), so its way to the daemon is bound late.
  let engine: BusEngine | undefined;
  // True once the host has welcomed this process: before that the host has not said it will listen, so nothing is sent to it.
  let welcomed = false;
  const host: BusPeer<HostApi>['call'] = (id, method, body, ...rest) =>
    engine === undefined || !welcomed
      ? Promise.resolve({ ok: false, error: { code: 'closed', sentence: BUS_ERROR_SENTENCES.closed } })
      : engine.peer<HostApi>({ caller: launched.identity.owner }).call(id, method, body, ...rest);
  const announce = (topic: string, body: BusPayload): void => {
    if (welcomed) (engine?.emitter() as { emit(topic: string, body: BusPayload): void } | undefined)?.emit(topic, body);
  };
  const context: HostedProgramContext = {
    host,
    announce,
    clock: ports.clock,
    say: ports.say,
    identity: launched.identity,
    halves: ports.halves ?? [],
    environment: ports.environment ?? {},
    ...(ports.workers === undefined ? {} : { workers: ports.workers }),
    ...(ports.reading === undefined ? {} : { reading: ports.reading }),
  };
  const built = ports.program === undefined ? undefined : await ports.program.build(context);
  if (built !== undefined && 'refused' in built) {
    ports.say(built.refused);
    return CHILD_EXIT.notStarted;
  }
  // ONE cleanup, shared by a drain and by a bus that ends: the program saves what waits exactly once.
  let cleanup: Promise<void> | undefined;
  const stopProgram = (): Promise<void> => {
    cleanup ??= built === undefined ? Promise.resolve() : built.stop().catch(() => undefined);
    return cleanup;
  };
  engine = new BusEngine({
    side: 'process',
    transport: new FramedTransport<ProcessToHostFrame>(ports.link, BUS_LIMITS.maxFrameBytes),
    clock: ports.clock,
    hello: { t: 'hello', protocol: BUS_PROTOCOL, build: launched.build, identity: launched.identity },
    ...(built === undefined
      ? {}
      : {
          methods: built.methods,
          handlers: built.handlers,
          ...(built.sources === undefined ? {} : { sources: built.sources }),
          ...(built.lanes === undefined ? {} : { lanes: built.lanes }),
        }),
    // The program saves what waits BEFORE the process says it is drained: the host ends it right after.
    hooks: { beforeDrained: stopProgram },
  });
  const running = engine;
  const closed = new Promise<number>(resolve => {
    running.onClosed(why => {
      // A drain already ran the cleanup; any other end runs it now. A program that fails to stop changes nothing.
      void stopProgram().then(() => {
        if (why.code === 'drained') resolve(CHILD_EXIT.drained);
        else {
          ports.say(why.sentence);
          resolve(CHILD_EXIT.busClosed);
        }
      });
    });
  });
  running.start();
  // The program starts once the host has welcomed this process, and only then may it call the daemon or announce.
  void running.ready.then(welcome => {
    if (welcome === undefined) return;
    welcomed = true;
    built?.start?.();
  });
  return await closed;
}
