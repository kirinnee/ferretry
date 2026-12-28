/**
 * THE COMMAND AS IT IS SHOWN ON THE AGENDA. A password can stand in the command itself (`create secret generic a --from-literal=password=abc`,
 * `--docker-password`, `--token`, `set env PASSWORD=abc`, `run --env=PASSWORD=abc`, a patch of a Secret). The Vault's mask knows only what lies
 * in the Vault, so what is SHOWN writes "(hidden, N characters)" for those values; the act and the yes keep the real words.
 */

const hiddenWords = (value: string): string => `(hidden, ${[...value].length} characters)`;

/** Flags whose whole value is a secret. */
const WHOLE = new Set(['--docker-password', '--password', '--token', '--client-key-data', '--from-file-content']);
/** Flags whose value is `NAME=VALUE`: the value after the first `=` is hidden. */
const PAIRED = new Set(['--from-literal', '--env', '-e']);
const PATCH = new Set(['--patch', '-p']);

const afterFirstEquals = (pair: string): string => {
  const at = pair.indexOf('=');
  return at === -1 ? hiddenWords(pair) : `${pair.slice(0, at + 1)}${hiddenWords(pair.slice(at + 1))}`;
};

/** The arguments as they may be shown, and whether any was changed. */
export function shownArgs(args: readonly string[]): { readonly args: string[]; readonly changed: boolean } {
  const verb = args.filter(arg => !arg.startsWith('-')).slice(0, 2);
  // `-p` is a patch only for `patch` (for `logs` it is a switch, and the next word is the pod's name).
  const names = verb[0] === 'patch' && /secret/iu.test(args.join(' '));
  const setsEnv = verb[0] === 'set' && verb[1] === 'env';
  const out: string[] = [];
  let changed = false;
  const put = (value: string, original: string): void => {
    if (value !== original) changed = true;
    out.push(value);
  };
  let afterDashes = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg === '--') afterDashes = true;
    // A word NAME=VALUE of the command that is run inside (`exec pod -- env PASSWORD=abc mysql`) when NAME says what it holds.
    if (afterDashes && /^[A-Za-z0-9_]*(pass|token|secret|key)[A-Za-z0-9_]*=/iu.test(arg)) {
      put(afterFirstEquals(arg), arg);
      continue;
    }
    const glued = (name: string): string | undefined =>
      arg.startsWith(`${name}=`) ? arg.slice(name.length + 1) : undefined;
    const handle = (name: string, hide: (value: string) => string): boolean => {
      const inline = glued(name);
      if (inline !== undefined) {
        put(`${name}=${hide(inline)}`, arg);
        return true;
      }
      if (arg === name && at + 1 < args.length) {
        put(arg, arg);
        at += 1;
        put(hide(args[at] as string), args[at] as string);
        return true;
      }
      return false;
    };
    let done = false;
    for (const name of WHOLE) done = done || handle(name, hiddenWords);
    for (const name of PAIRED) done = done || handle(name, afterFirstEquals);
    if (!done && names)
      for (const name of PATCH) {
        if (handle(name, hiddenWords)) done = true;
        else if (
          name === '-p' &&
          arg.startsWith('-p') &&
          !arg.startsWith('--') &&
          arg.length > 2 &&
          !arg.startsWith('-p=')
        ) {
          put(`-p${hiddenWords(arg.slice(2))}`, arg);
          done = true;
        }
        if (done) break;
      }
    if (done) continue;
    // `set env NAME=VALUE ...`: every NAME=VALUE word after the verb.
    if (setsEnv && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(arg)) {
      put(afterFirstEquals(arg), arg);
      continue;
    }
    out.push(arg);
  }
  return { args: out, changed };
}
