import type { FencedPath } from '../contract/bound.ts';
import type {
  HelperChannel,
  HelperChannelPort,
  HelperChannelSpec,
  HelperRequest,
  ScratchDirectory,
} from '../contract/ports.ts';
import { judgeRequest, parseRequest } from '../host/lib/helper-attest.ts';

/** One channel the fake opened, and what the plugin did with it. */
export interface FakeChannel {
  readonly spec: HelperChannelSpec;
  readonly path: string;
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
        path: `${folder.path}/h.sock`,
        parent: undefined,
        closed: false,
        ask: async line => {
          const verdict = judgeRequest(parseRequest(line), {
            server: spec.server,
            delivered,
            max: spec.maxDeliveries,
            closed: record.closed,
          });
          if (verdict.kind === 'refuse') {
            spec.refused?.(verdict.reason);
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
