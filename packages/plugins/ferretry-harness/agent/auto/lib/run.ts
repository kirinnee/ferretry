/** ONE PROGRAM WITH ITS WORDS, and the small ways every rule reads them. Pure. */
import type { AutoRule as Rule } from '../../../contract/index.ts';
import type { Arg, Judge } from './judge.ts';

export interface Run {
  readonly name: string;
  readonly args: readonly Arg[];
  readonly heredoc?: string;
  readonly judge: Judge;
}

export type Check = (run: Run) => void;

export const goes: Check = () => undefined;

export const asks =
  (rule: Rule): Check =>
  ({ judge }) =>
    judge.stop(rule);

export const texts = (run: Run): readonly string[] => run.args.map(arg => arg.text);

export const isFlag = (arg: Arg): boolean => arg.text.startsWith('-') && arg.text !== '-';

/** `-rf` holds `r`; a long option never does. */
export const short = (run: Run, letter: string): boolean =>
  run.args.some(arg => /^-[A-Za-z0-9]+$/u.test(arg.text) && arg.text.includes(letter));

export const long = (run: Run, ...names: readonly string[]): boolean =>
  run.args.some(arg => names.some(name => arg.text === name || arg.text.startsWith(`${name}=`)));

/** The words that are no option, past the options that take the next word (`taking`). */
export function operands(args: readonly Arg[], taking: readonly string[] = []): readonly Arg[] {
  const found: Arg[] = [];
  let ended = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as Arg;
    if (ended || !isFlag(arg)) found.push(arg);
    else if (arg.text === '--') ended = true;
    else if (taking.includes(arg.text)) at += 1;
  }
  return found;
}

/** From the first word that is no option on. */
export function operandsFrom(args: readonly Arg[], taking: readonly string[]): readonly Arg[] {
  let at = 0;
  while (at < args.length && isFlag(args[at] as Arg)) at += taking.includes((args[at] as Arg).text) ? 2 : 1;
  return args.slice(at);
}

/** The value of an option in either spelling (`-o x`, `-ox`, `--out x`, `--out=x`). */
export function valuesOf(args: readonly Arg[], ...names: readonly string[]): readonly Arg[] {
  const found: Arg[] = [];
  args.forEach((arg, at) => {
    for (const name of names) {
      const next = args[at + 1];
      if (arg.text === name && next !== undefined) found.push(next);
      else if (name.startsWith('--') && arg.text.startsWith(`${name}=`))
        found.push({ ...arg, text: arg.text.slice(name.length + 1) });
      else if (
        !name.startsWith('--') &&
        arg.text.startsWith(name) &&
        arg.text.length > name.length &&
        !arg.text.startsWith('--')
      )
        found.push({ ...arg, text: arg.text.slice(name.length) });
    }
  });
  return found;
}

/** `-sLo x` as `-s -L -o x`: `taking` are the letters whose value follows. */
export const apart = (args: readonly Arg[], taking: string): readonly Arg[] =>
  args.flatMap(each => {
    if (!/^-[A-Za-z0-9#]./u.test(each.text)) return [each];
    const letters = [...each.text.slice(1)];
    const at = letters.findIndex(letter => taking.includes(letter));
    if (at === -1) return letters.map(letter => ({ ...each, text: `-${letter}` }));
    const value = letters.slice(at + 1).join('');
    return [
      ...letters.slice(0, at + 1).map(letter => ({ text: `-${letter}`, known: true })),
      ...(value === '' ? [] : [{ ...each, text: value }]),
    ];
  });

export const joined = (args: readonly Arg[]): string => args.map(arg => arg.text).join(' ');

/** Runs what follows as a command of its own. */
export function leads(run: Run, rest: readonly Arg[]): void {
  const [name, ...args] = rest;
  if (name !== undefined) run.judge.run(name, args, run.heredoc);
}

/** A program that only starts another: past its options (and `fixed` words of its own), the command. */
export const starter =
  (taking: readonly string[] = [], fixed = 0): Check =>
  run => {
    let at = 0;
    while (at < run.args.length) {
      const arg = run.args[at] as Arg;
      if (arg.text === '--') {
        at += 1;
        break;
      }
      if (!isFlag(arg)) break;
      at += taking.includes(arg.text) ? 2 : 1;
    }
    leads(run, run.args.slice(at + fixed));
  };

/** A program with verbs: the listed ones go, every other asks by `rule`. */
export const verbs =
  (reads: string, rule: Rule, taking: readonly string[] = [], more: Readonly<Record<string, Check>> = {}): Check =>
  run => {
    const words = operands(run.args, taking);
    const verb = words[0]?.text;
    if (
      verb === undefined ||
      long(run, '--help', '--version') ||
      run.args.some(arg => arg.text === '-h' || arg.text === '-V')
    )
      return;
    const own = more[verb];
    if (own !== undefined) return own({ ...run, args: run.args.slice(run.args.indexOf(words[0] as Arg) + 1) });
    if (!new RegExp(`^(?:${reads})$`, 'u').test(verb)) run.judge.stop(rule);
  };

export const writesAll: Check = run => {
  for (const path of operands(run.args, ['-m', '--mode', '-d', '-t', '-r', '--reference', '-s', '--size']))
    run.judge.writes(path);
};

export const outputs =
  (...flags: readonly string[]): Check =>
  run => {
    for (const path of valuesOf(run.args, ...flags)) if (path.text !== '-') run.judge.writes(path);
  };

/** A script or task whose name says that it releases. */
export const releases = (name: string): boolean =>
  /(?:^|[^a-z])(?:deploy|release|publish|ship|rollout|promote)(?:$|[^a-z])/iu.test(
    name.replace(/([a-z])([A-Z])/gu, '$1-$2'),
  );
