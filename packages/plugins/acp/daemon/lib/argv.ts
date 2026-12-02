/**
 * THE ARGV GUARD. An ACP agent is spoken to over its stdin and stdout and nothing else, so a command that would make it
 * serve a web page, bind a port or run headless is not one this runner starts, whoever composed it (the harness is a
 * different plugin: this is the runner's own closed list, checked on every start and resume).
 *
 * Pure and total: a command in, the first refusing token's reason out, or `undefined`.
 */

/** Bare words that are the serve-and-listen modes of the agents this runner is meant for (`dsh web`, `dsh headless`, `sdk`). */
const FORBIDDEN_WORDS: ReadonlySet<string> = new Set(['web', 'headless', 'sdk', 'serve', 'server', 'daemon']);

/** Flags (and `--flag=value` spellings) that name an address, a port, a tunnel or a listener. */
const FORBIDDEN_FLAGS: readonly string[] = [
  '--host',
  '--port',
  '--public-url',
  '--trusted-host',
  '--tls',
  '--listen',
  '--bind',
  '--web',
  '--http',
  '--server',
  '--serve',
  '--headless',
  '--sdk',
];

const flagName = (token: string): string => {
  const equals = token.indexOf('=');
  return (equals < 0 ? token : token.slice(0, equals)).toLowerCase();
};

export function refusedArgv(command: readonly string[]): string | undefined {
  if (command.length === 0) return 'the agent command is empty';
  for (const token of command.slice(1)) {
    const lower = token.toLowerCase();
    if (FORBIDDEN_WORDS.has(lower)) return `the agent command names a serving mode (${lower})`;
    if (!lower.startsWith('-')) continue;
    const flag = flagName(token);
    if (FORBIDDEN_FLAGS.some(forbidden => flag === forbidden || flag.startsWith(`${forbidden}-`)))
      return `the agent command names a listener flag (${flag})`;
  }
  return undefined;
}
