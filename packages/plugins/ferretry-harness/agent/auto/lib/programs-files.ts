/** What writes, moves, removes and unpacks files: judged by where they lie. */
import type { Arg } from './judge.ts';
import { DEEP } from './pattern.ts';
import { UNKNOWN } from './places.ts';
import { leads, long, operands, operandsFrom, short, type Check, type Run, valuesOf } from './run.ts';

export const removes: Check = run => {
  const whole = short(run, 'r') || short(run, 'R') || long(run, '--recursive', '--dir');
  for (const path of operands(run.args)) run.judge.removes(path, whole);
};
/** `rimraf x`: everything beneath, always. */
export const removesWhole: Check = run => {
  for (const path of operands(run.args)) run.judge.removes(path, true);
};

export const copies: Check = run => {
  const into = valuesOf(run.args, '-t', '--target-directory');
  const paths = operands(run.args, ['-t', '--target-directory', '-m', '-o', '-g', '-S']);
  const sources = into.length > 0 ? paths : paths.slice(0, -1);
  if (run.name === 'mv') for (const path of sources) run.judge.moves(path);
  const makesLinks = run.name === 'cp' && (short(run, 's') || long(run, '--symbolic-link'));
  if (run.name === 'cp' && (short(run, 'l') || long(run, '--link'))) for (const path of sources) run.judge.shares(path);
  const keepsLinks =
    run.name === 'mv' ||
    ['a', 'd', 'r', 'R', 'P'].some(letter => short(run, letter)) ||
    long(run, '--archive', '--recursive', '--no-dereference', '--preserve');
  for (const to of into.length > 0 ? into : paths.slice(-1)) {
    if (makesLinks) run.judge.links(to);
    else if (run.name !== 'mv') run.judge.writes(to);
    else for (const from of sources) run.judge.writes(to, from);
    // `-n`: what stands there stays.
    if (!makesLinks && !short(run, 'n') && !long(run, '--no-clobber'))
      for (const from of sources) run.judge.lays(to, from);
    // Into a folder it keeps its name there.
    for (const from of sources) {
      run.judge.handsOn(to, from);
      if (keepsLinks) run.judge.carries(to, from);
    }
  }
};

export const modes: Check = run => {
  // `chmod -w x`: the mode looks like an option.
  const mode = run.args.some(arg => /^-[rwxXst]+$/u.test(arg.text)) || long(run, '--reference');
  for (const path of operands(run.args).slice(mode ? 0 : 1)) run.judge.writes(path);
};

export const links: Check = run => {
  const into = valuesOf(run.args, '-t', '--target-directory');
  const paths = operands(run.args, ['-t', '--target-directory', '-S']);
  const [first] = paths;
  // With nothing behind it the link stands here, by the last name of what it leads to.
  const here =
    first === undefined ? [] : [{ ...first, text: `./${first.text.slice(first.text.lastIndexOf('/') + 1)}` }];
  const names = into.length > 0 ? into : paths.length > 1 ? paths.slice(-1) : here;
  if (!short(run, 's') && !long(run, '--symbolic'))
    for (const path of into.length > 0 || paths.length < 2 ? paths : paths.slice(0, -1)) run.judge.shares(path);
  const targets = into.length > 0 || paths.length < 2 ? paths : paths.slice(0, -1);
  for (const name of names) {
    run.judge.links(name);
    for (const target of targets) {
      run.judge.handsOn(name, target);
      // `-f`: a file of that name gives way.
      if (short(run, 'f') || long(run, '--force')) run.judge.lays(name, target, true);
    }
  }
};

/** `sed -i`, `yq -i`: the script is no file; everything behind it is. */
export const editsInPlace: Check = run => {
  if (!run.args.some(arg => /^-[a-zA-Z]*i|^--in-place/u.test(arg.text))) return;
  const given = run.args.some(arg => /^(?:-e|-f|--expression|--file)/u.test(arg.text));
  const paths = operands(run.args, ['-e', '-f', '--expression', '--file']);
  for (const path of given ? paths : paths.slice(1)) if (path.text !== '') run.judge.writes(path);
};

const HERE: Arg = { text: '.', known: true };
/** Every file beneath: its name only the running program knows. */
const under = (root: Arg): Arg => ({ text: `${root.text}/${UNKNOWN}`, known: false });
/** A word with every mark in it taken for what only the running program will put there. */
const standsFor = (arg: Arg, mark: RegExp | string, by = UNKNOWN): Arg => {
  const text = arg.text.replaceAll(mark, by);
  return text === arg.text ? arg : { text, known: false };
};

/** A pattern that says something: `*` and `./*` stand for everything. */
const saysWhich = (arg: Arg | undefined): boolean => arg !== undefined && /[^*?./]/u.test(arg.text);

/** Where a `find` looks, and the files it means: `whole` when nothing says which, or only which not. `each`: a file of them, by its name if it has one. */
function found(all: readonly Arg[]): {
  roots: readonly Arg[];
  whole: boolean;
  /** It goes on through links: what lies behind one nobody has looked at. */
  follows: boolean;
  each: (root: Arg) => Arg;
  args: readonly Arg[];
} {
  const from = all.findIndex(arg => !/^-[HLPO]/u.test(arg.text));
  const args = from === -1 ? [] : all.slice(from);
  const end = args.findIndex(arg => /^[-(!]/u.test(arg.text));
  const named = end === -1 ? args : args.slice(0, end);
  // What stands before and behind an `-o`: each part must say which files it means.
  const parts: Arg[][] = [[]];
  const names: Arg[] = [];
  args.forEach((arg, at) => {
    if (/^-(?:o|or)$/u.test(arg.text)) parts.push([]);
    if (/^(?:-not|!)$/u.test(args[at - 1]?.text ?? '')) return;
    const value = args[at + 1];
    const says = /^-(?:i?name|i?path|i?wholename|i?regex)$/u.test(arg.text) && saysWhich(value);
    // An empty folder takes nothing with it.
    if (says || arg.text === '-empty') parts.at(-1)?.push(arg);
    if (!says) return;
    if (/^-i?name$/u.test(arg.text)) names.push(value as Arg);
  });
  const [name] = names;
  return {
    args,
    roots: named.length === 0 ? [HERE] : named,
    whole: parts.some(part => part.length === 0),
    follows: all.some(arg => /^-(?:[HP]*L[HLP]*|H|follow)$/u.test(arg.text)),
    each: root =>
      name === undefined || parts.length > 1
        ? under(root)
        : { text: `${root.text}/${DEEP}/${name.text}`, known: false },
  };
}

/** Whether these words remove what they are given (`rm`, `sh -c 'rm "$1"'`). */
const removesIt = (command: readonly Arg[]): boolean =>
  command.some(arg => /(?:^|[\s;/])(?:rm|unlink|shred|trash)(?:\s|$)/u.test(arg.text));

export const find: Check = run => {
  const { args, roots, whole, follows, each: nameIn } = found(run.args);
  args.forEach((arg, at) => {
    if (arg.text === '-delete')
      for (const root of roots) whole ? run.judge.removes(root, true) : run.judge.removes(nameIn(root), false);
    if (arg.text === '-delete' && follows) run.judge.stop('unread');
    const next = args[at + 1];
    if (/^-f(?:print|ls|printf|print0)$/u.test(arg.text) && next !== undefined) run.judge.writes(next);
    if (/^-(?:exec|execdir|ok|okdir)$/u.test(arg.text)) {
      const stop = args.findIndex((each, index) => index > at && (each.text === ';' || each.text === '+'));
      const command = args.slice(at + 1, stop === -1 ? undefined : stop);
      for (const root of roots) {
        if (whole && removesIt(command)) run.judge.removes(root, true);
        if (follows && removesIt(command)) run.judge.stop('unread');
        leads(
          run,
          command.map(each => standsFor(each, '{}', nameIn(root).text)),
        );
      }
    }
  });
};

export const fd: Check = run => {
  const at = run.args.findIndex(arg => /^(?:-x|-X|--exec|--exec-batch)$/u.test(arg.text));
  if (at === -1) return;
  const before = run.args.slice(0, at);
  const taking = ['-e', '--extension', '-t', '--type', '-E', '--exclude', '-d', '--max-depth', '-S', '-g', '-c'];
  const named = operands(before, taking).slice(1);
  const command = run.args.slice(at + 1);
  const marked = command.some(arg => /\{[/.]*\}/u.test(arg.text));
  const some = saysWhich(operands(before, taking)[0]) || valuesOf(before, '-e', '--extension').length > 0;
  for (const root of named.length === 0 ? [HERE] : named) {
    if (!some && removesIt(command)) run.judge.removes(root, true);
    const path = under(root);
    const words = command.map(arg => standsFor(arg, /\{[/.]*\}/gu, path.text));
    leads(run, marked ? words : [...words, path]);
  }
};

export const xargs: Check = run => {
  const taking = ['-I', '-n', '-P', '-L', '-d', '-a', '-s', '-E', '--max-args', '--max-procs', '--delimiter'];
  const rest = operandsFrom(run.args, taking);
  if (rest.length === 0) return;
  const options = run.args.slice(0, run.args.length - rest.length);
  const mark =
    valuesOf(options, '-I', '--replace')[0]?.text ??
    (options.some(arg => /^(?:-i|--replace)$/u.test(arg.text)) ? '{}' : undefined);
  // `git clean` by another name.
  const from = run.judge.pipedFrom ?? '';
  const files = from.startsWith('find ')
    ? found(
        from
          .split(' ')
          .slice(1)
          .map(text => ({ text, known: true })),
      )
    : undefined;
  if (removesIt(rest)) {
    if (/^git ls-files\b.* (?:-[a-z]*o[a-z]*|--others)(?: |$)/u.test(from)) run.judge.losesNew();
    else if (/^(?:git ls-files|ls(?: -\w+)?|rg --files)$/u.test(from)) run.judge.removes(HERE, true);
    else if (files?.whole === true) for (const root of files.roots) run.judge.removes(root, true);
    if (files?.follows === true) run.judge.stop('unread');
  }
  // Names listed from here lie here, and those a `find` looked for have the name it looked for.
  const names = files?.roots.map(root => files.each(root).text) ?? [
    run.judge.listsHere(from) ? `./${UNKNOWN}` : UNKNOWN,
  ];
  for (const each of names)
    leads(
      run,
      mark === undefined || mark === ''
        ? [...rest, { text: each, known: false }]
        : rest.map(word => standsFor(word, mark, each)),
    );
};

export const cd: Check = run => {
  const to = operands(run.args)[0];
  if (to === undefined) run.judge.enter(run.judge.place.home);
  else run.judge.enter(to.text === '-' ? undefined : run.judge.passes(to));
};

export const patch: Check = run => {
  const into = valuesOf(run.args, '-d', '--directory', '-o', '--output');
  for (const path of [...into, ...operands(run.args, ['-i', '-p', '-d', '-o']).slice(0, 1)]) run.judge.writes(path);
  // One made by git may hold links.
  run.judge.brings(HERE);
};

function unpacks(run: Run, into: Arg): void {
  run.judge.writes(into);
  run.judge.brings(into);
}

export const tar: Check = run => {
  const first = run.args[0]?.text ?? '';
  const mode = run.args.find(arg => /^--(?:extract|get|create|list|append|update)$/u.test(arg.text))?.text ?? first;
  const into = valuesOf(run.args, '-C', '--directory');
  if (/x|extract|get/u.test(mode) && !/^--(?:create|list)/u.test(mode)) {
    if (short(run, 'P') || /^[a-zA-Z]*P/u.test(first) || long(run, '--absolute-names')) run.judge.stop('write-outside');
    for (const path of into.length > 0 ? into : [HERE]) unpacks(run, path);
  } else if (/c|create|r|append/u.test(mode) && !/t|list/u.test(mode)) {
    const at = run.args.findIndex(arg => /^-?[a-zA-Z]*f$|^--file$/u.test(arg.text));
    const out = run.args[at + 1];
    if (at !== -1 && out !== undefined && out.text !== '-') run.judge.writes(out);
    // Packed, and then taken away.
    if (long(run, '--remove-files'))
      for (const path of operands(run.args, ['-f', '--file', '-C', '--directory', '--exclude']).slice(
        /^-/u.test(first) ? 0 : 1,
      ))
        if (path !== out) run.judge.removes(path, true);
  }
};

/** `zip -m`: packed, and then taken away. */
export const zip: Check = run => {
  const [out, ...paths] = operands(run.args, ['-x', '-i', '-b', '-t', '-n']);
  if (out !== undefined && out.text !== '-') run.judge.writes(out);
  if (short(run, 'm') || long(run, '--move')) for (const path of paths) run.judge.removes(path, true);
};

export const unzip: Check = run => {
  if (short(run, 'l') || short(run, 't') || short(run, 'p')) return;
  const into = valuesOf(run.args, '-d');
  for (const path of into.length > 0 ? into : [HERE]) unpacks(run, path);
};

/** `7z x`, and `cpio -i`, which unpacks what comes through the pipe. */
export const sevenZip: Check = run => {
  if (!/^[xe]$/u.test(run.args[0]?.text ?? '')) return;
  const into = run.args.find(arg => /^-o./u.test(arg.text));
  unpacks(run, into === undefined ? HERE : { ...into, text: into.text.slice(2) });
};
export const cpio: Check = run => {
  if (short(run, 'i') || long(run, '--extract')) unpacks(run, HERE);
};

/** `link a b`: a second name for the same file. */
export const sharesOne: Check = run => {
  const [from, to] = operands(run.args);
  if (from !== undefined) run.judge.shares(from);
  if (to !== undefined) run.judge.writes(to);
};

export const rsync: Check = run => {
  const taking = [
    '-e',
    '--rsh',
    '--exclude',
    '--include',
    '--exclude-from',
    '--files-from',
    '-f',
    '--filter',
    '--link-dest',
  ];
  const paths = operands(run.args, taking);
  if (paths.some(path => /^[^/]*:/u.test(path.text))) run.judge.stop('sends');
  const to = paths.at(-1);
  for (const from of valuesOf(run.args, '--link-dest')) run.judge.shares(from);
  if (paths.length > 1 && to !== undefined) unpacks(run, to);
  if (long(run, '--remove-source-files') && !long(run, '--dry-run') && !short(run, 'n'))
    for (const from of paths.slice(0, -1)) run.judge.removes(from, true);
  // What lies there and not at the source is removed.
  if (to !== undefined && run.args.some(arg => /^--(?:del|delete)(?:-|$)/u.test(arg.text)) && !long(run, '--dry-run'))
    run.judge.removes(to, true);
};

export const dd: Check = run => {
  for (const arg of run.args) {
    if (arg.text.startsWith('of=')) run.judge.replaces({ ...arg, text: arg.text.slice(3) });
    if (arg.text.startsWith('if=')) run.judge.reads({ ...arg, text: arg.text.slice(3) });
  }
};
