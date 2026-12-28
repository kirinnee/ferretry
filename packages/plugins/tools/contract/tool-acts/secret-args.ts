/**
 * THE COMMAND AS IT IS SHOWN ON THE AGENDA. A password can stand in the command itself (`create secret generic a --from-literal=password=abc`,
 * `--docker-password`, `--token`, `set env PASSWORD=abc`, `run --env=PASSWORD=abc`, a patch of a Secret). The Vault's mask knows only what lies
 * in the Vault, so what is SHOWN writes "(hidden, N characters)" for those values; the act and the yes keep the real words.
 */

import { kubectlReading, namesSecrets } from './kubectl.ts';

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
  // The verb is what the table's own parser reads (a flag in front that takes a value is not the verb); where it is not sure, the value is hidden.
  const reading = kubectlReading(args);
  // `-p` is a patch only for `patch` (for `logs` it is a switch), and its text is hidden when what is patched is a Secret: a flag's value
  // (a namespace called secret-garden) is no word of the command.
  // Not sure of the verb: a `patch` anywhere is enough. A patch from a file (`-f key.yaml`) names its kind in the file, so no word says it: hidden.
  const patching = reading.verb === 'patch' || (!reading.sure && args.includes('patch'));
  const fromFile = args.some(arg => /^(-f|-k|--filename|--kustomize)(=|$)/u.test(arg.replaceAll('_', '-')));
  const names = patching && (!reading.sure || fromFile || reading.words.some(word => namesSecrets(word)));
  const setsEnv = !reading.sure
    ? args.some(arg => arg === 'env')
    : reading.verb === 'set' && reading.words[0] === 'env';
  const out: string[] = [];
  let changed = false;
  const put = (value: string, original: string): void => {
    if (value !== original) changed = true;
    out.push(value);
  };
  let afterDashes = false;
  for (let at = 0; at < args.length; at += 1) {
    const raw = args[at] as string;
    // pflag reads "_" as "-" in the flag's name (never in its value): the name is matched as kubectl reads it.
    const cutAt = raw.startsWith('--') ? (raw.indexOf('=') === -1 ? raw.length : raw.indexOf('=')) : 0;
    const arg = raw.startsWith('--') ? `${raw.slice(0, cutAt).replaceAll('_', '-')}${raw.slice(cutAt)}` : raw;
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
    out.push(raw);
  }
  return { args: out, changed };
}
