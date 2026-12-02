/**
 * THE LAUNCH GUARD. An ACP agent is spoken to over its stdin and stdout and nothing else, so the runner starts only a
 * command of a CLOSED SHAPE it knows is an ACP entry point in its stdio mode, whoever composed it (a harness is a different
 * plugin: this is the runner's own table, checked on every start and resume). It is an allowlist: a command that matches
 * no shape is refused, so a serve mode, a listener flag or a spelling nobody thought of never gets as far as `env`.
 *
 * A shape is `env`, then any number of `-u NAME` (variables the agent must not inherit) and `NAME=value` (variables a harness
 * REGISTERED by name, see `AcpApi.trustEnvironment`, and never one that changes what a runtime loads or opens), then one or two
 * ABSOLUTE program paths (a runtime and its entry, or a CLI), then the shape's tail EXACTLY. Nothing else is accepted: no other
 * assignment, no other `env` option, no relative path, no extra argument. Every program path must also be one a harness REGISTERED (the
 * exact string, see `AcpApi.trust`): a path nobody registered is refused whatever its shape, so a shape can never be filled
 * with an executable that ignores the ACP arguments and starts a listener.
 *
 * Pure and total: a command in, the reason it is refused out, or `undefined` when it is a known shape.
 */

/** One accepted launch: how many absolute program paths lead, and the exact arguments that follow them. */
export interface LaunchShape {
  readonly name: string;
  readonly programs: 1 | 2;
  readonly tail: readonly string[];
}

/**
 * The agents this runner is built for. `node-entry-profile`: `<runtime> <entry> --profile acp` (a Node CLI whose ACP mode
 * is a profile). `cli-acp`: `<cli> acp` (a CLI with an `acp` subcommand).
 */
const LAUNCH_SHAPES: readonly LaunchShape[] = [
  { name: 'node-entry-profile', programs: 2, tail: ['--profile', 'acp'] },
  { name: 'cli-acp', programs: 1, tail: ['acp'] },
];

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=([^\0\r\n]{0,4096})$/u;

/**
 * Variables no harness may ever set, whatever it registers: they change what a runtime or the dynamic loader loads or opens (a
 * debugger port, a preloaded library), so one assignment could start a listener or run foreign code with no flag in the argv.
 */
const FORBIDDEN_NAME =
  /^(?:PATH|NODE_.*|NPM_.*|BUN_.*|LD_.*|DYLD_.*|ELECTRON_.*|PYTHON.*|GCONV_PATH|LOCPATH|IFS|ENV|BASH_ENV)$/u;

/** Whether a harness may register `name` as a variable its command sets (`AcpApi.trustEnvironment`). */
export const isSettableName = (name: string): boolean => VARIABLE.test(name) && !FORBIDDEN_NAME.test(name);
const ABSOLUTE = /^\/[^\0]*$/u;

const sameTail = (rest: readonly string[], tail: readonly string[]): boolean =>
  rest.length === tail.length && rest.every((token, index) => token === tail[index]);

export function refusedArgv(
  command: readonly string[],
  trusted: ReadonlySet<string>,
  shapes: readonly LaunchShape[] = LAUNCH_SHAPES,
  settable: ReadonlySet<string> = new Set(),
): string | undefined {
  if (command.length === 0) return 'the agent command is empty';
  if (command[0] !== 'env') return 'the agent command does not start with env';
  let at = 1;
  for (;;) {
    if (command[at] === '-u') {
      const name = command[at + 1];
      if (name === undefined || !VARIABLE.test(name)) return 'the agent command has an unset that names no variable';
      at += 2;
      continue;
    }
    const assigned = ASSIGNMENT.exec(command[at] ?? '');
    if (assigned === null) break;
    const name = assigned[1] as string;
    if (!isSettableName(name) || !settable.has(name)) return 'the agent command sets a variable no harness registered';
    at += 1;
  }
  const programs: string[] = [];
  while (at < command.length && ABSOLUTE.test(command[at] as string) && programs.length < 2) {
    programs.push(command[at] as string);
    at += 1;
  }
  const rest = command.slice(at);
  const matched = shapes.some(shape => shape.programs === programs.length && sameTail(rest, shape.tail));
  if (!matched) return 'the agent command is not a known ACP launch shape';
  return programs.every(program => trusted.has(program))
    ? undefined
    : 'the agent command names an executable no harness registered';
}
