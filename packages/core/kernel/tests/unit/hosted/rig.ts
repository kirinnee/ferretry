import type { BuildHash, ProcessInstance } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';
import type { ByteLink } from '../../../bus/index.ts';
import { HOSTED_ENVIRONMENT, planLaunch, type LaunchPlan } from '../../../host/hosted/lib/launch.ts';
import { hostedKindForWord, type HostedKind } from '../../../host/hosted/lib/kinds.ts';
import type { HostedChild, HostedSpawn } from '../../../host/hosted/lib/supervisor.ts';
import { fixedClock, type DrivenClock } from '../../../testing/clock.ts';

export const OWNER = 'claude-code' as PluginId;
export const INSTANCE = 'main' as ProcessInstance;
export const BUILD = 'b'.repeat(64) as BuildHash;
export const TAILS = hostedKindForWord('tails') as HostedKind;

/** Lets every queued microtask and message run. */
export const settle = async (turns = 4): Promise<void> => {
  for (let turn = 0; turn < turns; turn += 1) await new Promise(resolve => setImmediate(resolve));
};

/** Two ends of one in-memory pipe: what one writes the other hears one microtask later; closing either ends both. */
export function linkPair(): readonly [ByteLink, ByteLink] {
  const ends = [makeEnd(), makeEnd()] as const;
  ends[0].peer = ends[1];
  ends[1].peer = ends[0];
  return [ends[0].link, ends[1].link];
}

interface End {
  link: ByteLink;
  peer: End | undefined;
  hear(bytes: Uint8Array): void;
  end(): void;
}

function makeEnd(): End {
  const data = new Set<(chunk: Uint8Array) => void>();
  const closers = new Set<() => void>();
  let closed = false;
  // A pipe holds what was written before anyone listened, as a real one does.
  const early: Uint8Array[] = [];
  const end: End = {
    peer: undefined,
    hear: bytes => {
      if (closed) return;
      if (data.size === 0) early.push(bytes);
      for (const listener of [...data]) listener(bytes);
    },
    end: () => {
      if (closed) return;
      closed = true;
      for (const listener of [...closers]) listener();
    },
    link: {
      write: bytes => {
        if (closed) return 0;
        const copy = bytes.slice();
        queueMicrotask(() => end.peer?.hear(copy));
        return bytes.length;
      },
      onData: (listener): Cancel => {
        data.add(listener);
        // Delivered a turn later, as a stream does, so the transport's own listeners are in place first.
        queueMicrotask(() => {
          for (const bytes of early.splice(0)) listener(bytes);
        });
        return () => data.delete(listener);
      },
      onWritable: (): Cancel => () => undefined,
      onClose: (listener): Cancel => {
        closers.add(listener);
        return () => closers.delete(listener);
      },
      close: () => {
        const peer = end.peer;
        end.end();
        queueMicrotask(() => peer?.end());
      },
    },
  };
  return end;
}

export interface Started {
  readonly plan: LaunchPlan;
  /** The process's end of the pipe. */
  readonly link: ByteLink;
  /** Makes the fake process exit with this code. */
  exit(code: number | string): void;
  readonly killed: () => boolean;
}

/**
 * A spawn port whose "process" is whatever `behave` does with its end of an in-memory pipe. Every start is recorded.
 * `behave` returns nothing: it may call `started.exit(code)` when the process ends.
 */
export class FakeSpawn implements HostedSpawn {
  readonly starts: Started[] = [];
  failNext = false;

  constructor(
    private readonly behave: (started: Started) => void,
    private readonly exitOnKill = true,
  ) {}

  async verify(): Promise<{ readonly kind: 'verified'; readonly sha256: BuildHash }> {
    return { kind: 'verified', sha256: BUILD };
  }

  async start(plan: LaunchPlan): Promise<HostedChild> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('no such program');
    }
    const [hostEnd, processEnd] = linkPair();
    let resolveExit!: (code: number | string) => void;
    const exited = new Promise<number | string>(resolve => {
      resolveExit = resolve;
    });
    let killed = false;
    const started: Started = {
      plan,
      link: processEnd,
      exit: code => {
        processEnd.close();
        resolveExit(code);
      },
      killed: () => killed,
    };
    this.starts.push(started);
    this.behave(started);
    return {
      link: hostEnd,
      exited,
      kill: () => {
        killed = true;
        if (this.exitOnKill) started.exit('SIGKILL');
      },
    };
  }
}

export const planFor = async (launched: Parameters<typeof planLaunch>[0]['launched']): Promise<LaunchPlan> =>
  planLaunch({
    kind: TAILS,
    launched,
    executable: ['/opt/fyd'],
    product: 'ferretry',
    platform: 'linux',
    userManager: false,
    environment: { PATH: '/usr/bin' },
  });

export const clockAt = (): DrivenClock => fixedClock();

/** The identity text a plan hands its process (the environment variable the child reads). */
export const identityOf = (started: Started): string | undefined => started.plan.env[HOSTED_ENVIRONMENT];
