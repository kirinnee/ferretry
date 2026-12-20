import { isSettableName } from './argv.ts';

/** Registry commands grant one exact argv. The env prefix still follows the runner's variable policy. */
export function refusedRegisteredArgv(
  command: readonly string[],
  registered: readonly string[],
  settable: ReadonlySet<string>,
): string | undefined {
  if (command[0] !== 'env') return 'the agent command does not start with env';
  let at = 1;
  for (;;) {
    if (command[at] === '-u') {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(command[at + 1] ?? ''))
        return 'the agent command has an unset that names no variable';
      at += 2;
      continue;
    }
    const assigned = /^([A-Za-z_][A-Za-z0-9_]*)=([^\0\r\n]{0,4096})$/u.exec(command[at] ?? '');
    if (assigned === null) break;
    const name = assigned[1] as string;
    if (!isSettableName(name) || !settable.has(name)) return 'the agent command sets a variable no harness registered';
    at += 1;
  }
  return command.length - at === registered.length && registered.every((word, index) => command[at + index] === word)
    ? undefined
    : 'the agent command differs from its registered argv';
}
