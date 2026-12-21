/**
 * Reads a byte stream as lines, whole, until it ends. A character cut between two chunks is held until its rest arrives (the
 * decoder keeps the unfinished bytes), so a multi-byte character is never torn into two replacement marks.
 */
export async function eachLine(
  stream: AsyncIterable<Uint8Array | string>,
  onLine: (line: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of stream) {
    pending += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let end = pending.indexOf('\n');
    while (end >= 0) {
      onLine(pending.slice(0, end));
      pending = pending.slice(end + 1);
      end = pending.indexOf('\n');
    }
  }
}
