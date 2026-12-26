import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
/**
 * A stand-in agent for the held-pipe readiness tests, by its first argument.
 * `env`: one line with its argv, its environment, its own command line and its parent's (the holder shell's); then holds stdin.
 * `log <file>`: says `{"ready":true}`, then appends every byte it reads on stdin to the file.
 * `slow <ms>`: does not read for that long, then answers each line it reads with `{"len":N}` (N = bytes of the line).
 * `tick`: one line every 200 ms, whatever is said to it.
 * `umask <file>`: makes the file the way any program does (mode 0666 less its mask), says `{"umask":N,"mode":M}`, then holds stdin.
 */
const [mode, argument] = process.argv.slice(2);
const out = (text: string): void => {
  process.stdout.write(text);
};
const cmdline = (pid: number | string): string[] => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1);
  } catch {
    return [];
  }
};
if (mode === 'env') {
  out(
    `${JSON.stringify({ argv: process.argv, env: process.env, cmdline: cmdline('self'), parent: cmdline(process.ppid) })}\n`,
  );
  setInterval(() => undefined, 1_000);
} else if (mode === 'log') {
  out('{"ready":true}\n');
  for await (const chunk of Bun.stdin.stream()) appendFileSync(argument as string, chunk);
} else if (mode === 'slow') {
  await Bun.sleep(Number(argument));
  let pending = 0;
  for await (const chunk of Bun.stdin.stream()) {
    for (const byte of chunk) {
      pending += 1;
      if (byte === 10) {
        if (pending > 1) out(`{"len":${pending}}\n`);
        pending = 0;
      }
    }
  }
} else if (mode === 'umask') {
  writeFileSync(argument as string, 'made', { mode: 0o666 });
  out(`${JSON.stringify({ umask: process.umask(), mode: statSync(argument as string).mode & 0o777 })}\n`);
  setInterval(() => undefined, 1_000);
} else if (mode === 'tick') {
  setInterval(() => out('{"tick":true}\n'), 200);
  for await (const _chunk of Bun.stdin.stream()) {
    /* never answers */
  }
}
