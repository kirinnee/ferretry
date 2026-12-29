/**
 * The file server of the download-memory rig (`measure.ts` starts it as a child process, so its own memory is never counted).
 *   bun serve.ts            prints `PORT <n>` and serves `GET /<MiB>?mbps=<n>`: MiB mebibytes of a fixed pattern, as fast as the reader takes them
 *                           (no `mbps`) or paced to about `mbps` megabytes a second. A `Range: bytes=a-b` is answered with that part, unless `norange=1`.
 * The pattern is {@link block} repeated, so the reader can compute the SHA-256 it should see without a second copy of the file.
 */
export const BLOCK_BYTES = 65_536;

/** One 64 KiB block of the pattern. */
export const block = (): Uint8Array => {
  const bytes = new Uint8Array(BLOCK_BYTES);
  for (let at = 0; at < BLOCK_BYTES; at += 1) bytes[at] = at % 251;
  return bytes;
};

if (import.meta.main) {
  const pattern = block();
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const mebibytes = Number(url.pathname.slice(1));
      const mbps = Number(url.searchParams.get('mbps') ?? '0');
      const size = Math.floor((mebibytes * 1_048_576) / BLOCK_BYTES) * BLOCK_BYTES;
      const asked = url.searchParams.has('norange')
        ? null
        : /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '');
      const from = asked === null ? 0 : Number(asked[1]);
      const to = asked === null ? size : Math.min(size, Number(asked[2]) + 1);
      let sent = 0;
      const started = performance.now();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (from + sent >= to) {
            controller.close();
            return;
          }
          if (mbps > 0) {
            const due = started + ((sent + BLOCK_BYTES) / (mbps * 1_000_000)) * 1000;
            const wait = due - performance.now();
            if (wait > 1) await Bun.sleep(wait);
          }
          // A fresh copy each time, as a network read gives; a part may begin and end inside a block.
          const at = (from + sent) % BLOCK_BYTES;
          const part = pattern.slice(at, Math.min(BLOCK_BYTES, at + (to - from - sent)));
          sent += part.byteLength;
          controller.enqueue(part);
        },
      });
      return new Response(body, {
        status: asked === null ? 200 : 206,
        headers: {
          'content-length': String(to - from),
          ...(asked === null ? {} : { 'content-range': `bytes ${String(from)}-${String(to - 1)}/${String(size)}` }),
        },
      });
    },
  });
  console.log(`PORT ${String(server.port)}`);
}
