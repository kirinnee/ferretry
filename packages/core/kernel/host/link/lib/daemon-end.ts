/**
 * THE DAEMON'S SIDE OF A LINK SESSION (docs/relay-protocol.md §18): the sealed session the layer proved, as a {@link ByteLink} for
 * the bus. The layer hands over a {@link LinkDownstream} and takes back a {@link LinkEndpoint}; this joins the two to a byte link
 * so a bus transport sits on it exactly as it sits on a socket.
 */
import { BUS_LIMITS } from '../../../contract/bus/index.ts';
import type { LinkDispatch, LinkDownstream, LinkEndpoint, LinkOpen } from '../../../contract/session.ts';
import { type ByteLink, FramedTransport } from '../../../bus/lib/framed.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';

export interface LinkEnd {
  readonly link: ByteLink;
  /** What the layer feeds: the bytes the peer sent, and the end. */
  readonly endpoint: LinkEndpoint;
}

export function linkEnd(downstream: LinkDownstream): LinkEnd {
  const data = new Set<(bytes: Uint8Array) => void>();
  const closed = new Set<() => void>();
  let ended = false;
  const add = <T>(set: Set<T>, listener: T): Cancel => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const link: ByteLink = {
    write: bytes => (ended ? 0 : downstream.write(bytes)),
    onData: listener => add(data, listener),
    onWritable: listener => downstream.onWritable(listener),
    onClose: listener => add(closed, listener),
    close: () => downstream.close(),
  };
  const endpoint: LinkEndpoint = {
    receive: bytes => {
      for (const listener of [...data]) listener(bytes);
    },
    closed: () => {
      if (ended) return;
      ended = true;
      for (const listener of [...closed]) listener();
      closed.clear();
      data.clear();
    },
  };
  return { link, endpoint };
}

/** One accepted link: who opened it and the bus transport (the HOST's end of the bus) riding it. */
export interface AcceptedLink {
  readonly open: LinkOpen;
  readonly transport: FramedTransport<unknown>;
}

export interface LinkDispatchOptions {
  /** Whether this proven holder may link now (the gate's host identity, FT-5). `false` is the one refusal an unknown holder gets. */
  readonly admit: (open: LinkOpen, signal?: AbortSignal) => boolean | Promise<boolean>;
  /** A link was accepted: build the host end of a bus on its transport, HERE: nothing can arrive on it before this returns. */
  readonly attach: (accepted: AcceptedLink) => void;
  /** The bus's frame cap; a frame past it closes the bus `too-large` before it is allocated. Defaults to the bus's own. */
  readonly maxFrameBytes?: number;
}

/** The layer's `links` dependency: admit a proven holder, then hand its bus transport to whoever builds the bus. */
export function createLinkDispatch(options: LinkDispatchOptions): LinkDispatch {
  return {
    accept: async (open, downstream) => {
      if (!(await options.admit(open, downstream.signal)) || downstream.signal?.aborted) return undefined;
      const { link, endpoint } = linkEnd(downstream);
      const transport = new FramedTransport<unknown>(link, options.maxFrameBytes ?? BUS_LIMITS.maxFrameBytes);
      options.attach({ open, transport });
      return endpoint;
    },
  };
}
