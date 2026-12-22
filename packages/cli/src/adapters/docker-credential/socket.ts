/** Asks the daemon's helper socket one line and returns everything it wrote until it closed, or `undefined` on any failure. */
export async function askHelper(path: string, line: string): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  const done = Promise.withResolvers<string | undefined>();
  const timer = setTimeout(() => done.resolve(undefined), 10_000);
  try {
    await Bun.connect({
      unix: path,
      socket: {
        open: socket => void socket.write(`${line}\n`),
        data: (_socket, data) => void chunks.push(data),
        close: () => done.resolve(Buffer.concat(chunks).toString('utf8')),
        error: () => done.resolve(undefined),
      },
    });
  } catch {
    done.resolve(undefined);
  }
  try {
    return await done.promise;
  } finally {
    clearTimeout(timer);
  }
}
