/** What writes, moves, removes and unpacks files. */
import type { Arg } from './judge.ts';
import { UNKNOWN } from './places.ts';
import { joined, leads, long, operands, operandsFrom, short, type Check, valuesOf } from './run.ts';
import { sedReaches } from './sed-read.ts';

export const removes: Check = run => {
  const whole = short(run, 'r') || short(run, 'R') || long(run, '--recursive', '--dir');
  for (const path of operands(run.args)) run.judge.removes(path, whole);
};

export const copies: Check = run => {
  const into = valuesOf(run.args, '-t', '--target-directory');
  const paths = operands(run.args, ['-t', '--target-directory', '-m', '-o', '-g', '-S']);
  const from = into.length > 0 ? paths : paths.slice(0, -1);
  if (run.name === 'mv') for (const path of from) run.judge.writes(path);
  for (const path of into.length > 0 ? into : paths.slice(-1)) run.judge.writes(path);
};

export const modes: Check = run => {
  for (const path of operands(run.args).slice(1)) run.judge.writes(path);
};

export const links: Check = run => {
  const paths = operands(run.args, ['-t', '-S']);
  const to = paths.length > 1 ? paths.at(-1) : undefined;
  if (to !== undefined) run.judge.links(to);
  for (const path of valuesOf(run.args, '-t', '--target-directory')) run.judge.writes(path);
};

export const editsInPlace: Check = run => {
  if (!run.args.some(arg => /^-[a-zA-Z]*i|^--in-place/u.test(arg.text))) return;
  // The script is no file; everything behind it is.
  const given = run.args.some(arg => /^(?:-e|-f|--expression|--file)/u.test(arg.text));
  const paths = operands(run.args, ['-e', '-f', '--expression', '--file']);
  for (const path of given ? paths : paths.slice(1)) if (path.text !== '') run.judge.writes(path);
};

export const sed: Check = run => {
  const given = valuesOf(run.args, '-e', '--expression');
  const fromFile = run.args.some(arg => /^(?:-[nErsuz]*f|--file)/u.test(arg.text));
  const scripts = given.length > 0 || fromFile ? given : operands(run.args, ['-l', '-e', '-f']).slice(0, 1);
  for (const script of scripts) if (sedReaches(script.text)) run.judge.stop('inline');
  editsInPlace(run);
};

export const find: Check = run => {
  const roots: Arg[] = [];
  for (const arg of run.args) {
    if (/^[-(!]/u.test(arg.text)) break;
    roots.push(arg);
  }
  const under = (roots.length === 0 ? [{ text: '.', known: true }] : roots).map(root => ({
    text: `${root.text}/${UNKNOWN}`,
    known: false,
  }));
  run.args.forEach((arg, at) => {
    if (arg.text === '-delete') for (const path of under) run.judge.removes(path, false);
    if (/^-f(?:print|ls|printf|print0)$/u.test(arg.text) && run.args[at + 1] !== undefined)
      run.judge.writes(run.args[at + 1] as Arg);
    if (/^-(?:exec|execdir|ok|okdir)$/u.test(arg.text)) {
      const end = run.args.findIndex((each, index) => index > at && (each.text === ';' || each.text === '+'));
      const command = run.args.slice(at + 1, end === -1 ? undefined : end);
      for (const path of under)
        leads(
          run,
          command.map(each =>
            each.text.includes('{}')
              ? { text: each.text.replaceAll('{}', path.text), known: each.text !== '{}' && path.known }
              : each,
          ),
        );
    }
  });
};

export const fd: Check = run => {
  const at = run.args.findIndex(arg => /^(?:-x|-X|--exec|--exec-batch)$/u.test(arg.text));
  if (at !== -1)
    leads(run, [
      ...run.args.slice(at + 1).filter(arg => !/^\{[/.]*\}$/u.test(arg.text)),
      { text: `./${UNKNOWN}`, known: false },
    ]);
};

export const xargs: Check = run => {
  const rest = operandsFrom(run.args, [
    '-I',
    '-n',
    '-P',
    '-L',
    '-d',
    '-a',
    '-s',
    '-E',
    '--max-args',
    '--max-procs',
    '--delimiter',
  ]);
  if (rest.length > 0)
    leads(run, [
      ...rest.map(each => (each.text === '{}' ? { text: UNKNOWN, known: false } : each)),
      { text: UNKNOWN, known: false },
    ]);
};

export const cd: Check = run => {
  const to = operands(run.args)[0];
  if (to === undefined) run.judge.cwd = run.judge.place.home;
  else run.judge.cwd = to.text === '-' ? undefined : run.judge.path(to);
};

export const tar: Check = run => {
  const first = run.args[0]?.text ?? '';
  const mode = run.args.find(arg => /^--(?:extract|get|create|list|append|update)$/u.test(arg.text))?.text ?? first;
  if (
    long(
      run,
      '--to-command',
      '--checkpoint-action',
      '--use-compress-program',
      '--remove-files',
      '--info-script',
      '--new-volume-script',
      '--rsh-command',
    ) ||
    run.args.some(arg => arg.text === '-I')
  )
    run.judge.stop('unread');
  const into = valuesOf(run.args, '-C', '--directory');
  if (/x|extract|get/u.test(mode) && !/^--(?:create|list)/u.test(mode)) {
    if (short(run, 'P') || first.includes('P') || long(run, '--absolute-names')) run.judge.stop('write-outside');
    for (const path of into.length > 0 ? into : [{ text: '.', known: true }]) run.judge.writes(path);
  } else if (/c|create|r|append/u.test(mode) && !/t|list/u.test(mode)) {
    const at = run.args.findIndex(arg => /^-?[a-zA-Z]*f$|^--file$/u.test(arg.text));
    const out = run.args[at + 1];
    if (at !== -1 && out !== undefined && out.text !== '-') run.judge.writes(out);
  }
};

export const unzip: Check = run => {
  if (short(run, 'l') || short(run, 't') || short(run, 'p')) return;
  const into = valuesOf(run.args, '-d');
  for (const path of into.length > 0 ? into : [{ text: '.', known: true }]) run.judge.writes(path);
};

export const rsync: Check = run => {
  const paths = operands(run.args, [
    '-e',
    '--rsh',
    '--exclude',
    '--include',
    '--exclude-from',
    '--files-from',
    '-f',
    '--filter',
  ]);
  if (paths.some(path => /^[^/]*:/u.test(path.text)) || long(run, '--rsh') || run.args.some(arg => arg.text === '-e'))
    run.judge.stop('sends');
  if (run.args.some(arg => arg.text.startsWith('--delete') || arg.text === '--remove-source-files'))
    run.judge.stop('delete-many');
  const to = paths.at(-1);
  if (paths.length > 1 && to !== undefined) run.judge.writes(to);
};

export const dd: Check = run => {
  for (const arg of run.args) if (arg.text.startsWith('of=')) run.judge.writes({ ...arg, text: arg.text.slice(3) });
};

export const sqlite: Check = run => {
  const base = operands(run.args, ['-cmd', '-separator', '-init'])[0];
  const said = `${joined(run.args)} ${run.heredoc ?? ''}`;
  if (/\.(?:shell|system|load|output|once|open)\b|\bwritefile\b/iu.test(said)) run.judge.stop('inline');
  if (base === undefined) return;
  if (
    long(run, '-readonly') ||
    !/\b(?:insert|update|delete|drop|alter|create|replace|vacuum|attach|pragma)\b/iu.test(said)
  )
    return run.judge.reads(base);
  run.judge.writes(base);
};
