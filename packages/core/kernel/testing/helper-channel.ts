import type { FencedPath } from '../contract/bound.ts';
import type {
  HelperChannel,
  HelperChannelPort,
  HelperChannelSpec,
  HelperRequest,
  HelperSeal,
  ScratchDirectory,
  ScratchPort,
} from '../contract/ports.ts';
import { hostProcessFacts } from '../host/adapters/process-facts.ts';
import { helperChannelPort } from '../host/helper-channel.ts';
import { judgeRequest, parseRequest } from '../host/lib/helper-attest.ts';
import { scratchPort } from '../host/scratch.ts';

/** One channel the fake opened, and what the plugin did with it. */
export interface FakeChannel {
  readonly spec: HelperChannelSpec;
  readonly path: string;
  /** What the plugin sealed, once it did: the fake records it and checks nothing (the kernel's own tests prove the seal). */
  sealed: HelperSeal | undefined;
  /** The pid the plugin named with `parent()`, once it did. */
  parent: number | undefined;
  closed: boolean;
  /**
   * Plays an ATTESTED helper's request line (`get <server>`, `list`…) with the real channel's request and delivery
   * rules, and answers what the real one would write (`undefined`: nothing). It attests nothing — a plugin's tests use
   * it to drive the plugin's own answer; the attestation is the kernel's, proved in the kernel's own tests.
   */
  ask(line: string): Promise<Uint8Array | undefined>;
}

export interface FakeHelperChannel extends HelperChannelPort {
  readonly channels: readonly FakeChannel[];
}

/** The port a plugin's tests hand `testHost({ helperChannel })`. */
export function fakeHelperChannel(): FakeHelperChannel {
  const channels: FakeChannel[] = [];
  return {
    channels,
    open: async (folder: ScratchDirectory, spec: HelperChannelSpec): Promise<HelperChannel> => {
      let answer: ((request: HelperRequest) => Promise<Uint8Array | undefined>) | undefined;
      let delivered = 0;
      const record: FakeChannel = {
        spec,
        path: folder.anchored('h.sock'),
        sealed: undefined,
        parent: undefined,
        closed: false,
        ask: async line => {
          const verdict = judgeRequest(parseRequest(line), {
            server: spec.server,
            delivered,
            max: spec.maxDeliveries,
            closed: record.closed,
            served: answer !== undefined,
          });
          if (verdict.kind === 'refuse') {
            spec.refused(verdict.reason, 1);
            return undefined;
          }
          if (verdict.kind === 'empty') return undefined;
          delivered += 1;
          const bytes = await answer?.({ verb: 'get', server: verdict.server });
          return record.closed ? undefined : bytes;
        },
      };
      channels.push(record);
      return {
        path: record.path as FencedPath,
        program: `${folder.anchored()}/fake-helper-program` as FencedPath,
        seal: async seal => {
          record.sealed = seal;
        },
        parent: child => {
          record.parent = child.pid;
        },
        serve: callback => {
          answer = callback;
        },
        close: async () => {
          record.closed = true;
        },
      };
    },
  };
}

/** The kernel's REAL scratch port (private `0700` folders under the OS temp root, held by descriptor), for a plugin's installed-program fixture. */
export function realScratch(prefix = 'fy-test-'): ScratchPort {
  return scratchPort(prefix);
}

/**
 * The REAL channel (a real socket, real `/proc` reads) for a test that runs real processes against it: a plugin's
 * installed-program fixture, not its unit tests (those take {@link fakeHelperChannel}).
 */
export function realHelperChannel(options: { readonly parentWaitMs?: number } = {}): HelperChannelPort {
  return helperChannelPort({
    uid: process.getuid?.() ?? -1,
    facts: hostProcessFacts(),
    ...(options.parentWaitMs === undefined ? {} : { parentWaitMs: options.parentWaitMs }),
  });
}
