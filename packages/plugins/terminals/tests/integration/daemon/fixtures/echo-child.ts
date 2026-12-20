/**
 * A stand-in agent for the held-pipe tests: one JSON object per stdin line. `{"id":N}` answers `{"re":N}`; `{"burst":N}`
 * answers N lines `{"n":i}`; `{"exit":N}` exits with N; `{"long":N}` writes N bytes with no newline; `{"hold":true}` writes
 * half a line and no more; `{"ignoreTerm":true}` makes it ignore SIGTERM and say so. A line that is not JSON answers `{"bad":true}` (a torn line reached it). It never reads to the end:
 * it must not see end-of-file, which is the whole point of a pipe the child holds itself.
 */
const decoder = new TextDecoder();
let pending = '';
const out = (text: string): void => {
  process.stdout.write(text);
};
let ignoreTerm = false;
for await (const chunk of Bun.stdin.stream()) {
  pending += decoder.decode(chunk, { stream: true });
  for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
    const line = pending.slice(0, end);
    pending = pending.slice(end + 1);
    if (line.trim() === '') continue;
    let message: Record<string, number | boolean> | undefined;
    try {
      message = JSON.parse(line) as Record<string, number | boolean>;
    } catch {
      out('{"bad":true}\n');
      continue;
    }
    if (typeof message.id === 'number') out(`{"re":${message.id}}\n`);
    else if (typeof message.burst === 'number') for (let i = 0; i < message.burst; i += 1) out(`{"n":${i}}\n`);
    else if (typeof message.exit === 'number') process.exit(message.exit);
    else if (typeof message.long === 'number') out('x'.repeat(message.long));
    else if (message.hold === true) out('{"half":');
    else if (message.ignoreTerm === true && !ignoreTerm) {
      ignoreTerm = true;
      process.on('SIGTERM', () => undefined);
      out('{"ignoring":true}\n');
    }
  }
}
