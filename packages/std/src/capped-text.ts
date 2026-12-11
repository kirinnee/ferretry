/**
 * Reads a response body as text, up to `limit` bytes, streaming: the body is counted as it arrives, so a server that
 * sends no `content-length` (or lies about it) cannot make a reader hold more than the cap. The one owner of that rule
 * (the release check and the model feed both read through it).
 *
 * `undefined` when the body is larger than `limit`; the rest of it is cancelled unread.
 */
export async function readCappedText(response: Response, limit: number): Promise<string | undefined> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(part.value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
