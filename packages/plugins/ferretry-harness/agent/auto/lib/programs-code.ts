/** Shells, package managers and what starts another program. What a script or a program text would do is not looked at: that is local work. */
import type { AutoRule as Rule } from '../../../contract/index.ts';
import type { Arg } from './judge.ts';
import { LOADED } from './places.ts';
import {
  isFlag,
  joined,
  leads,
  long,
  operands,
  operandsFrom,
  outputs,
  releases,
  resets,
  short,
  type Check,
  type Run,
  starter,
} from './run.ts';

export const shell: Check = run => {
  let isTold = false;
  let at = 0;
  for (; at < run.args.length && /^[-+]./u.test(run.args[at]?.text ?? ''); at += 1) {
    const { text } = run.args[at] as Arg;
    if (text === '--') break;
    // `-ce`, `-euxc`: its letter stands anywhere among the others.
    if (/^-[a-zA-Z]*c/u.test(text)) isTold = true;
    if (/^[-+][a-zA-Z]*[oO]$|^--(?:rcfile|init-file)$/u.test(text)) at += 1;
  }
  const [first, ...rest] = run.args.slice(at).filter(arg => arg.text !== '--');
  if (isTold) {
    if (first !== undefined) told({ ...run, args: [first] });
  } else if (first !== undefined && !short(run, 's')) file({ ...run, args: [first, ...rest] });
  else if (run.heredoc !== undefined) run.judge.inner(run.heredoc);
  else run.judge.fromPipe();
};

/** A text a shell is told to run: read when it stands here. What the web or another program answers was read by nobody. */
export const told = (run: Run): void => {
  const words = joined(run.args);
  if (words.includes(LOADED)) run.judge.stop('loaded');
  // Where a command stands: behind `echo` it is only a word.
  if (/(?:^|[;&|({\n])\s*\u{E000}\u{E004}/u.test(words)) run.judge.stop('unread');
  run.judge.inner(words);
};
/** `eval …`: in this very shell. */
export const evaluates: Check = run => {
  if (run.args.every(arg => arg.known)) run.judge.script(joined(run.args));
  else told(run);
};

/** A script by its file: only its name is read, and whether this ferret has just loaded it. */
export const file: Check = run => {
  const script = operands(run.args)[0];
  if (script === undefined || script.text === '-') {
    // It reads its program from the pipe: a page of the web is a stranger's.
    if (run.heredoc === undefined && /^(?:curl|wget)\b/u.test(run.judge.pipedFrom ?? '')) run.judge.stop('loaded');
    return;
  }
  if (releases(script.text)) run.judge.stop('publish');
  run.judge.starts(script);
};

/** `node x`, `python3 x`, `bun x`: a file of the project goes, one that says it releases asks. */
export const interpreter: Check = run => {
  // Text in the line, or a module by name: no file.
  if (run.args.some(arg => /^-[a-zA-Z]*[cemr]$|^--(?:eval|print)/u.test(arg.text))) return;
  file(run);
};

/** `python3 -m x`: pip is pip, and a web server opens the folder to the network. */
export const python: Check = run => {
  const at = run.args.findIndex(arg => /^-[bBdEhiIOPqsSuvVx]*m$/u.test(arg.text));
  const module = run.args[at + 1]?.text;
  if (at === -1 || module === undefined) return interpreter(run);
  if (module === 'pip') leads(run, run.args.slice(at + 1));
};

/** `npm run x`, `make x`, `task x`: goes, but for one whose name says that it releases or empties a database. */
export const tasks: Check = run => {
  for (const arg of run.args) {
    if (arg.text === '--') break;
    if (isFlag(arg) || arg.text.includes('=')) continue;
    if (releases(arg.text)) run.judge.stop('publish');
    if (resets(arg.text)) run.judge.stop('empties');
  }
  if (/^g?make$/u.test(run.name) && operands(run.args).some(arg => /^(?:un)?install$/u.test(arg.text)))
    run.judge.stop('system');
  outputs(run);
};

/** `concurrently 'a' 'b'`: every word is a command of its own. */
export const everyWord: Check = run => {
  for (const word of operands(run.args, ['-n', '--names', '-c', '--prefix-colors', '-p', '--prefix', '-m', '-l']))
    if (word.known) run.judge.inner(word.text);
};

/** What stands behind `--` is a command. */
export const behindDashes: Check = run => {
  const at = run.args.findIndex(arg => arg.text === '--');
  if (at !== -1) leads(run, run.args.slice(at + 1));
};

/** `npx x`, `bunx x`: a program by its name, whatever version. */
export const byName: Check = run => {
  const [first, ...rest] = operandsFrom(run.args, ['-p', '--package', '--with', '--from', '--python']);
  if (first !== undefined) leads(run, [{ ...first, text: first.text.replace(/^(.+)@[^/]*$/u, '$1') }, ...rest]);
};

const PACKAGE_ASKS: Readonly<Record<string, Rule>> = {
  publish: 'publish',
  unpublish: 'publish',

  'dist-tag': 'publish',
  owner: 'publish',
  access: 'publish',
  login: 'keys',
  logout: 'keys',
  adduser: 'keys',
  token: 'keys',
};

export const packages: Check = run => {
  const words = operands(run.args, [
    '-C',
    '--prefix',
    '--filter',
    '-F',
    '--cwd',
    '--dir',
    '-w',
    '--workspace',
    '--config',
    '-c',
  ]);
  const verb = words[0]?.text ?? '';
  // npm's verb for a remark on a version that is out.
  const rule = /^deprecate$/u.test(verb) ? 'publish' : PACKAGE_ASKS[verb];
  if (rule !== undefined) run.judge.stop(rule);
  if (['exec', 'x', 'dlx'].includes(verb))
    return byName({ ...run, args: run.args.slice(run.args.indexOf(words[0] as Arg) + 1).filter(isNoDash) });
  if (verb === 'upgrade' && run.name === 'bun') run.judge.stop('system');
  if (verb === 'config' && ['set', 'delete', 'edit'].includes(words[1]?.text ?? '')) run.judge.stop('system');
  if (['config', 'get'].includes(verb) && words.some(word => /_auth|token|password/iu.test(word.text)))
    run.judge.stop('keys');
  if (
    ['install', 'i', 'add', 'remove', 'uninstall', 'update', 'link'].includes(verb) &&
    (short(run, 'g') || long(run, '--global'))
  )
    run.judge.stop('system');
  tasks(run);
};
const isNoDash = (arg: Arg): boolean => arg.text !== '--';

/** `bun x.ts` is a file, `bun install` a package manager. */
export const bun: Check = run => {
  const first = operands(run.args, ['--cwd', '--filter', '-F', '--config', '-c', '--env-file', '--preload', '-r'])[0];
  if (first !== undefined && /[/.]/u.test(first.text)) interpreter(run);
  else packages(run);
};

/** `cross-env A=1 program …`: names for one program, and the program. */
export const withNames: Check = run =>
  starter()({ ...run, args: run.args.slice(run.args.findIndex(arg => !/^\w+=/u.test(arg.text))) });

/** `perl -pi -e … file`: the files are written. */
export const perl: Check = run => {
  const at = run.args.findIndex(arg => /^-(?![MmI])[a-zA-Z0-9]*[eE]/u.test(arg.text));
  if (at === -1) return interpreter(run);
  if (run.args.some(arg => /^-(?![MmI])[a-zA-Z0-9]*i/u.test(arg.text)))
    for (const path of operands(run.args.slice(at + 2))) run.judge.writes(path);
};
