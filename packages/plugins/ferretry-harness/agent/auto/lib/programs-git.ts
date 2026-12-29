/** What git and gh would do. */
import type { Arg, Judge } from './judge.ts';
import { UNKNOWN } from './places.ts';
import { copies } from './programs-files.ts';
import {
  apart,
  isFlag,
  joined,
  leads,
  long,
  onlyHelp,
  operands,
  short,
  type Check,
  type Run,
  valuesOf,
} from './run.ts';

/** What prints what git holds: a file with a key stays one there. */
const PRINTS = /^(?:show|diff|log|blame|annotate|cat-file|grep|difftool)$/u;

/** What only looks, or changes nothing but what git has fetched. */
const GIT_LOOKS = new Set(
  'status log show diff blame annotate grep ls-files ls-tree ls-remote rev-parse rev-list cat-file merge-base merge-tree describe shortlog name-rev show-ref for-each-ref symbolic-ref reflog count-objects diff-tree diff-index diff-files whatchanged range-diff cherry var version help check-ignore check-attr show-branch fsck verify-commit verify-tag archive hash-object mktree patch-id interpret-trailers stripspace fetch clone format-patch bundle'.split(
    ' ',
  ),
);
/** The words of the other verbs that only look. */
const GIT_LISTS: Readonly<Record<string, RegExp>> = {
  stash: /^(?:list|show)$/u,
  remote: /^(?:show|get-url)$/u,
  worktree: /^list$/u,
  notes: /^(?:list|show)$/u,
  config: /^(?:get|list)$/u,
  submodule: /^(?:status|summary)$/u,
  bisect: /^(?:log|view|visualize)$/u,
  lfs: /^(?:ls-files|status|env)$/u,
};
function gitLooks(verb: string, run: Run): boolean {
  if (GIT_LOOKS.has(verb) || onlyHelp(run)) return true;
  const first = operands(run.args)[0]?.text;
  if (verb === 'branch' || verb === 'tag')
    return (
      (first === undefined && !long(run, '--unset-upstream', '--edit-description')) ||
      long(run, '--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--show-current') ||
      run.args.some(arg => arg.text === '-l')
    );
  if (verb === 'config' && long(run, '--get', '--get-all', '--get-regexp', '--list')) return true;
  if (verb === 'remote' && first === undefined) return true;
  return first !== undefined && GIT_LISTS[verb]?.test(first) === true;
}

export const git: Check = run => {
  const { judge } = run;
  const back = judge.cwd;
  let at = 0;
  for (; at < run.args.length; at += 1) {
    const arg = run.args[at] as Arg;
    if (arg.text === '-C') {
      at += 1;
      const to = run.args[at];
      judge.cwd = to === undefined ? undefined : judge.path(to);
    } else if (arg.text === '-c') at += 1;
    else if (!isFlag(arg)) break;
  }
  const verb = run.args[at]?.text;
  const rest: Run = { ...run, args: run.args.slice(at + 1) };
  if (verb !== undefined) {
    gitVerb(verb, rest);
    if (BRINGS.test(verb) && !onlyHelp(rest)) brings(verb, rest);
    if (!gitLooks(verb, rest)) judge.changesHere();
  }
  judge.cwd = back;
};

/** What may put files into the work tree that nobody has seen. */
const BRINGS =
  /^(?:pull|checkout|switch|merge|rebase|reset|restore|stash|cherry-pick|revert|am|apply|clone|worktree|submodule|read-tree|checkout-index|bisect)$/u;
const CLONE = ['-b', '--branch', '--depth', '-o', '--origin', '--reference', '-j', '-c'];

function brings(verb: string, run: Run): void {
  const { judge } = run;
  const words = operands(run.args, [
    '-b',
    '-B',
    '-c',
    '-C',
    '-m',
    '--orphan',
    '--create',
    '--reason',
    ...(verb === 'clone' ? CLONE : []),
  ]);
  const [first, second] = words;
  // A new branch from where it stands changes no file, and nor does a stash that is only made.
  if (/^(?:checkout|switch)$/u.test(verb) && first === undefined) return;
  // These touch git's own list alone without a word more.
  if (verb === 'reset' && !long(run, '--hard', '--merge', '--keep')) return;
  if (verb === 'read-tree' && !short(run, 'u')) return;
  if (verb === 'restore' && long(run, '--staged') && !long(run, '--worktree')) return;
  if (verb === 'stash' && !/^(?:pop|apply|branch)$/u.test(first?.text ?? '')) return;
  if (verb === 'worktree') {
    if (first?.text === 'add' && second !== undefined) judge.brings(second);
    return;
  }
  if (verb === 'clone' && first !== undefined) {
    const name = first.text
      .replace(/(?:\/|\.git)+$/u, '')
      .split(/[/:]/u)
      .at(-1) as string;
    judge.brings(second ?? { ...first, text: name });
    return;
  }
  judge.bringsHere();
}

function gitVerb(verb: string, run: Run): void {
  const { judge } = run;
  const taking = ['-m', '--message', '-b', '-B', '-c', '-C', '-F', '-s', '--source', '--format', '-u'];
  const words = operands(run.args, taking);
  const first = words[0]?.text;
  const dashes = run.args.findIndex(arg => arg.text === '--');
  // `git show HEAD:.env`, and a key file handed to git to keep.
  if (PRINTS.test(verb) && (verb !== 'log' || short(run, 'p') || long(run, '--patch')))
    for (const word of words) judge.showsKey({ ...word, text: word.text.slice(word.text.indexOf(':') + 1) });
  if (verb === 'add') for (const word of words) judge.showsKey(word);
  for (const path of valuesOf(run.args, '--output', '--output-directory')) judge.writes(path);
  switch (verb) {
    case 'push':
      push(run);
      return;
    case 'reset':
      if (long(run, '--hard', '--merge')) judge.losesUnsaved();
      return;
    case 'read-tree':
      if (long(run, '--reset') && short(run, 'u')) judge.losesUnsaved();
      return;
    case 'checkout':
      if (short(run, 'b') || short(run, 'B') || long(run, '--orphan')) {
        judge.changesBranch(valuesOf(run.args, '-b', '-B', '--orphan')[0]);
        return;
      }
      if (short(run, 'f') || long(run, '--force')) judge.losesUnsaved();
      if (dashes === -1 && words.length < 2 && first !== '.' && first !== './') {
        if (first !== undefined) judge.changesBranch(first === '-' || long(run, '--track') ? undefined : words[0]);
        // `git checkout a.ts`: the word may be a file.
        takesBack(run, words);
        return;
      }
      takesBack(run, words);
      return;
    case 'switch':
      if (short(run, 'f') || long(run, '--force', '--discard-changes')) judge.losesUnsaved();
      judge.changesBranch(
        valuesOf(run.args, '-c', '-C', '--create', '--orphan')[0] ??
          (long(run, '--track') || first === '-' ? undefined : words[0]),
      );
      return;
    case 'restore':
      if ((long(run, '--staged') || short(run, 'S')) && !long(run, '--worktree') && !short(run, 'W')) return;
      takesBack(run, words);
      return;
    case 'clean':
      if (!short(run, 'n') && !long(run, '--dry-run')) {
        const places = operands(apart(run.args, 'e'), ['-e', '--exclude']);
        if (places.length === 0) judge.losesNew();
        for (const place of places) judge.losesNew(place);
      }
      return;
    case 'rm':
      if (!long(run, '--cached')) for (const path of words) judge.removes(path, short(run, 'r'));
      return;
    case 'mv':
      if (!short(run, 'n') && !long(run, '--dry-run')) copies({ ...run, name: 'mv' });
      return;
    case 'stash':
      // Every worktree of the repository shares the one pile.
      if (first === 'drop' || first === 'clear') judge.stop('lose-work');
      if (first === 'branch') judge.changesBranch(words[1]);
      return;
    case 'branch':
      if (short(run, 'm') || short(run, 'M') || long(run, '--move')) judge.changesBranch(operands(run.args).at(-1));
      return;
    case 'reflog':
      if (first === 'expire' || first === 'delete') judge.stop('lose-work');
      return;
    case 'gc':
    case 'prune':
      if (verb === 'prune' || run.args.some(arg => /^--prune=(?:now|all)$/u.test(arg.text))) judge.stop('lose-work');
      return;
    case 'submodule':
      if (first === 'update' && (short(run, 'f') || long(run, '--force'))) judge.losesUnsaved();
      if (first === 'foreach' && words[1]?.known === true) judge.inner(joined(words.slice(1)));
      return;
    case 'config': {
      const takes =
        long(run, '--unset', '--unset-all', '--remove-section', '--rename-section', '--edit') || short(run, 'e');
      const reads = !takes && (gitLooks(verb, run) || words.length <= 1);
      if (!reads && long(run, '--global', '--system')) judge.stop('system');
      return;
    }
    case 'worktree': {
      const path = operands(run.args, ['-b', '-B', '--reason'])[first === 'move' ? 2 : 1];
      if (first === 'remove' && path !== undefined) judge.removes(path, true);
      if ((first === 'add' || first === 'move') && path !== undefined) judge.writes(path);
      return;
    }
    case 'clone': {
      const to = operands(run.args, ['-b', '--branch', '--depth', '-o', '--origin', '--reference', '-j', '-c'])[1];
      if (to !== undefined) judge.writes(to);
      return;
    }
    case 'send-email':
      judge.stop('sends');
      return;
    case 'credential':
      judge.stop('keys');
      return;
    case 'lfs':
      if (first === 'push') judge.stop('publish');
      return;
    case 'rebase':
      for (const text of valuesOf(run.args, '--exec', '-x')) if (text.known) judge.inner(text.text);
      return;
    case 'bisect':
      if (first === 'run') leads(run, run.args.slice(1));
      return;
    default:
  }
}

/** Files taken back to what git holds: asked when something in them is not saved. */
function takesBack(run: Run, words: readonly Arg[]): void {
  for (const word of words)
    if (/^(?:\.\/?|:\/|\*)$/u.test(word.text)) run.judge.losesUnsaved();
    else run.judge.putsBack(word);
}

/** A branch others live from: the main one, one whose name speaks of going public, a version, or no branch at all. */
export const goesPublic = (branch: string): boolean =>
  /^(?:main|master|trunk|develop)$|^refs\/|^v?\d+(?:\.\d+)+|^(?:releases?|prod|production|deploy|deployment|preview|staging|live|gh-pages|pages|publish)(?:[/-]|$)/iu.test(
    branch,
  );

/** A push that is not forced, to a remote the project has (the disk says so) and to a branch nobody lives from. Everything else asks. */
function push(run: Run): void {
  const judge: Judge = run.judge;
  if (long(run, '--dry-run') || short(run, 'n')) return;
  for (const arg of run.args)
    if (
      isFlag(arg) &&
      !/^(?:-u|--set-upstream|-q|--quiet|-v|--verbose|--progress|--no-progress|--porcelain|--no-verify|--verify|-4|-6)$/u.test(
        arg.text,
      )
    )
      judge.stop('publish');
  const [remote, ref, ...more] = operands(run.args);
  if (more.length > 0 || judge.cwd === undefined) judge.stop('publish');
  if (remote !== undefined && (!remote.known || !/^[\w.-]+$/u.test(remote.text) || remote.text === '.'))
    judge.stop('sends');
  let branch: string | undefined;
  let bare = false;
  if (ref !== undefined) {
    const named = /^([^:+]+)(?::(.+))?$/u.exec(ref.text);
    const to = named?.[2] ?? named?.[1] ?? '';
    if (to === '' || to.includes(UNKNOWN) || /[*?[]/u.test(to)) judge.stop('publish');
    branch = to === 'HEAD' ? undefined : to.replace(/^(?:refs\/)?heads\//u, '');
    bare = named?.[2] === undefined || !/^(?:refs\/)?heads\//u.test(to);
    if (branch !== undefined && goesPublic(branch)) judge.stop('publish');
  }
  judge.pushes.push({
    folder: judge.cwd,
    ...(remote === undefined ? {} : { remote: remote.text }),
    ...(branch === undefined ? {} : { branch }),
    ...(bare ? { bare: true as const } : {}),
    ...(judge.branch === undefined ? {} : { stands: judge.branch }),
  });
}

/** What only looks, or belongs to a pull request of the ferret's own. */
const GH_GOES =
  /^(?:pr (?:view|list|diff|checks|status|checkout|create|edit|ready)|run (?:view|list|watch|download|rerun|cancel)|issue (?:view|list|status)|repo (?:view|list|clone|set-default)|release (?:view|list|download)|(?:workflow|project|ruleset|gist|label|cache|extension|alias|config) (?:view|list|check|get|item-list|field-list)|search \w+|auth status|(?:status|version|help|completion|browse)\b.*)$/u;

export const gh: Check = run => {
  const [area, verb = ''] = operands(run.args, ['-R', '--repo']).map(arg => arg.text);
  if (area === undefined || onlyHelp(run)) return;
  if (area === 'auth' && (verb !== 'status' || short(run, 't') || long(run, '--show-token'))) run.judge.stop('keys');
  if (area === 'api') {
    const text = joined(run.args);
    const method = valuesOf(run.args, '-X', '--method')[0]?.text.toUpperCase();
    const fields = run.args.some(arg => /^(?:-f|-F|--field|--raw-field|--input)/u.test(arg.text));
    const changes = /\bgraphql\b/u.test(text)
      ? /\bmutation\b/iu.test(text) || /=@/u.test(text)
      : method === undefined
        ? fields
        : method !== 'GET';
    if (changes) run.judge.stop('sends');
    return;
  }
  if (GH_GOES.test(`${area} ${verb}`)) {
    if (area === 'pr' && verb === 'checkout') {
      run.judge.changesBranch(undefined);
      run.judge.bringsHere();
    }
    if (area === 'repo' && verb === 'clone')
      brings('clone', { ...run, args: operands(run.args, ['-R', '--repo']).slice(2) });
    return;
  }
  run.judge.stop(/^(?:release|workflow)$/u.test(area) || verb === 'merge' ? 'publish' : 'sends');
};
