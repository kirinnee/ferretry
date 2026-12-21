import type { ByteLink } from '../../contract/index.ts';

/** Two ends of an in-memory byte pipe: what one writes the other hears at once, and closing either ends both. */
export function pipePair(options: { readonly takes?: number } = {}): [ByteLink, ByteLink] {
  const make = (): {
    pipe: ByteLink;
    data: Set<(chunk: Uint8Array) => void>;
    writable: Set<() => void>;
    closed: Set<() => void>;
  } => {
    const data = new Set<(chunk: Uint8Array) => void>();
    const writable = new Set<() => void>();
    const closed = new Set<() => void>();
    const pipe: ByteLink = {
      write: () => 0,
      bufferedBytes: () => 0,
      onData: l => {
        data.add(l);
        return () => data.delete(l);
      },
      onWritable: l => {
        writable.add(l);
        return () => writable.delete(l);
      },
      onClose: l => {
        closed.add(l);
        return () => closed.delete(l);
      },
      close: () => undefined,
    };
    return { pipe, data, writable, closed };
  };
  const a = make();
  const b = make();
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    for (const side of [a, b]) for (const l of [...side.closed]) l();
  };
  const wire = (from: ReturnType<typeof make>, to: ReturnType<typeof make>): void => {
    Object.assign(from.pipe, {
      write: (bytes: Uint8Array): number => {
        if (over) return 0;
        const taken = Math.min(bytes.length, options.takes ?? bytes.length);
        for (const l of [...to.data]) l(bytes.slice(0, taken));
        // A pipe that took less says when it can take more, as a real one does.
        if (taken < bytes.length)
          queueMicrotask(() => {
            for (const l of [...from.writable]) l();
          });
        return taken;
      },
      close: end,
    });
  };
  wire(a, b);
  wire(b, a);
  return [a.pipe, b.pipe];
}
