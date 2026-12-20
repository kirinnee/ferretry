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
  /**
   * What may follow the tail, each at most once and in any order. Absent: nothing may follow it. A closed list, never a pattern
   * over flags: a serve or listener flag (`--port`) is not on it, so it is refused like any other word.
   */
  readonly options?: readonly ShapeOption[];
}

/** One option a shape allows: a bare flag, `--flag=value`, or `--flag value`, the value matching `pattern` in full. */
type ShapeOption =
  | { readonly flag: string; readonly form: 'bare' }
  | { readonly flag: string; readonly form: 'joined' | 'next'; readonly pattern: RegExp };

/** The variable names `--secret-env-vars` may list (the child's own environment names), comma-separated. */
const SECRET_NAMES = /^[A-Z][A-Z0-9_]{0,63}(?:,[A-Z][A-Z0-9_]{0,63}){0,15}$/u;

/**
 * The agents this runner is built for. `node-entry-profile`: `<runtime> <entry> --profile acp` (a Node CLI whose ACP mode
 * is a profile). `cli-acp`: `<cli> acp` (a CLI with an `acp` subcommand). `cli-flag-acp`: `<cli> --acp [options]` (GitHub
 * Copilot, whose ACP mode is a flag; its few launch options are the closed list, and `--port` is not one of them).
 */
const LAUNCH_SHAPES: readonly LaunchShape[] = [
  { name: 'node-entry-profile', programs: 2, tail: ['--profile', 'acp'] },
  { name: 'cli-acp', programs: 1, tail: ['acp'] },
  {
    name: 'cli-flag-acp',
    programs: 1,
    tail: ['--acp'],
    options: [
      { flag: '--no-auto-update', form: 'bare' },
      { flag: '--no-ask-user', form: 'bare' },
      { flag: '--yolo', form: 'bare' },
      { flag: '--secret-env-vars', form: 'joined', pattern: SECRET_NAMES },
      { flag: '--model', form: 'next', pattern: /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,100}$/u },
      { flag: '--effort', form: 'next', pattern: /^(?:low|medium|high|xhigh|max)$/u },
    ],
  },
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

/** Whether `rest` is every word of `words` taken from the allowed options, none twice. */
function onlyOptions(words: readonly string[], options: readonly ShapeOption[]): boolean {
  const used = new Set<string>();
  for (let at = 0; at < words.length; ) {
    const word = words[at] as string;
    const option = options.find(item =>
      item.form === 'joined' ? word.startsWith(`${item.flag}=`) : word === item.flag,
    );
    if (option === undefined || used.has(option.flag)) return false;
    used.add(option.flag);
    if (option.form === 'bare') at += 1;
    else if (option.form === 'joined') {
      if (!option.pattern.test(word.slice(option.flag.length + 1))) return false;
      at += 1;
    } else {
      if (!option.pattern.test(words[at + 1] ?? '')) return false;
      at += 2;
    }
  }
  return true;
}

const sameTail = (rest: readonly string[], shape: LaunchShape): boolean =>
  rest.length >= shape.tail.length &&
  shape.tail.every((token, index) => token === rest[index]) &&
  (shape.options === undefined
    ? rest.length === shape.tail.length
    : onlyOptions(rest.slice(shape.tail.length), shape.options));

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
  const matched = shapes.some(shape => shape.programs === programs.length && sameTail(rest, shape));
  if (!matched) return 'the agent command is not a known ACP launch shape';
  return programs.every(program => trusted.has(program))
    ? undefined
    : 'the agent command names an executable no harness registered';
}
