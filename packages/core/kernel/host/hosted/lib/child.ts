import { BUS_LIMITS, BUS_PROTOCOL, type ProcessToHostFrame } from '../../../contract/bus/index.ts';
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
}

/**
 * THE PROCESS END of a hosted process: say hello with the identity the daemon launched it with, beat, and drain when
 * asked. Nothing runs in it yet (the Tail host's work arrives with the code that registers handlers); it is a bus peer
 * that holds still and answers every request `unknown-method`. It ends when the bus does: `0` after a drain, `1` for any
 * other close, `64` when it was not started by the daemon at all.
 */
export async function runHostedChild(ports: ChildPorts): Promise<number> {
  const decoded = decodeLaunched(ports.identity);
  if (!decoded.ok) {
    ports.say(decoded.sentence);
    return CHILD_EXIT.notStarted;
  }
  const { launched } = decoded;
  const engine = new BusEngine({
    side: 'process',
    transport: new FramedTransport<ProcessToHostFrame>(ports.link, BUS_LIMITS.maxFrameBytes),
    clock: ports.clock,
    hello: { t: 'hello', protocol: BUS_PROTOCOL, build: launched.build, identity: launched.identity },
  });
  const closed = new Promise<number>(resolve => {
    engine.onClosed(why => {
      if (why.code === 'drained') resolve(CHILD_EXIT.drained);
      else {
        ports.say(why.sentence);
        resolve(CHILD_EXIT.busClosed);
      }
    });
  });
  engine.start();
  return await closed;
}
