/** What git and gh would do. */
import type { Arg, Judge } from './judge.ts';
import { UNKNOWN } from './places.ts';
import { isFlag, joined, leads, long, operands, short, type Check, type Run, valuesOf } from './run.ts';

const GIT_READS = new Set(
  'status log show diff blame annotate grep ls-files ls-tree ls-remote rev-parse rev-list cat-file merge-base merge-tree describe shortlog name-rev show-ref for-each-ref symbolic-ref reflog count-objects diff-tree diff-index diff-files whatchanged range-diff cherry var version help check-ignore check-attr show-branch fsck verify-commit verify-tag bisect archive hash-object mktree write-tree commit-tree read-tree patch-id interpret-trailers stripspace fetch pull clone init add commit switch merge rebase cherry-pick revert am apply mv notes submodule sparse-checkout maintenance gc pack-refs rerere bundle format-patch difftool mergetool worktree stash branch tag remote config checkout restore reset clean rm push update-ref prune filter-branch filter-repo update-index lfs'.split(
    ' ',
  ),
);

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
    } else if (arg.text === '-c' || arg.text === '--config-env') {
      at += 1;
      const set = run.args[at]?.text ?? '';
      if (
        !/^(?:user\.(?:name|email)|color\.\w+|core\.(?:quotepath|pager=(?:cat)?$|autocrlf|abbrev)|advice\.\w+|commit\.gpgsign|gc\.auto|protocol\.version|init\.defaultbranch|diff\.\w+|merge\.conflictstyle|safe\.directory|log\.\w+)/iu.test(
          set,
        )
      )
        judge.stop('steers');
    } else if (/^--(?:git-dir|work-tree|exec-path|namespace)/u.test(arg.text)) judge.stop('steers');
    else if (!isFlag(arg)) break;
  }
  const verb = run.args[at]?.text;
  const rest: Run = { ...run, args: run.args.slice(at + 1) };
  if (verb !== undefined) {
    if (!GIT_READS.has(verb)) judge.stop('unknown');
    gitVerb(verb, rest);
  }
  judge.cwd = back;
};

function gitVerb(verb: string, run: Run): void {
  const { judge } = run;
  if (
    run.args.some(arg =>
      /^--(?:upload-pack|receive-pack|exec|ext-diff|extcmd|open-files-in-pager|config|unsafe-paths|template)\b/u.test(
        arg.text,
      ),
    ) &&
    verb !== 'rebase'
  )
    judge.stop('steers');
  for (const path of valuesOf(run.args, '--output')) judge.writes(path);
  if (/^(?:clone|fetch|pull|ls-remote|submodule)$/u.test(verb))
    for (const { text } of run.args) {
      if (text.includes('::')) judge.stop('steers');
      if (/:\/\/|@.*:/u.test(text) && text.includes(UNKNOWN)) judge.stop('sends');
    }
  const words = operands(run.args, [
    '-m',
    '--message',
    '-b',
    '-B',
    '-c',
    '-C',
    '-F',
    '-s',
    '--source',
    '--format',
    '-u',
  ]);
  const first = words[0]?.text;
  const dashes = run.args.findIndex(arg => arg.text === '--');
  if (verb === 'difftool' || verb === 'mergetool') judge.stop('unread');
  if (verb === 'prune' || verb.startsWith('filter-')) judge.stop('lose-work');
  switch (verb) {
    case 'push':
      push(run);
      return;
    case 'commit':
    case 'merge':
    case 'pull':
    case 'tag':
      if (verb === 'tag' && (short(run, 'd') || long(run, '--delete') || short(run, 'f'))) judge.stop('lose-work');
      return;
    case 'reset':
      if (long(run, '--hard', '--merge', '--keep')) judge.stop('lose-work');
      return;
    case 'checkout':
      if (short(run, 'f') || long(run, '--force', '--ours', '--theirs')) judge.stop('lose-work');
      if (short(run, 'b') || short(run, 'B') || (dashes === -1 && words.length < 2 && first !== '.')) return;
      takesBack(run, dashes === -1 ? words.slice(words.length > 1 ? 1 : 0) : run.args.slice(dashes + 1));
      return;
    case 'switch':
      if (short(run, 'f') || long(run, '--force', '--discard-changes')) judge.stop('lose-work');
      return;
    case 'restore':
      if ((long(run, '--staged') || short(run, 'S')) && !long(run, '--worktree') && !short(run, 'W')) return;
      takesBack(run, words);
      return;
    case 'clean':
      if (!short(run, 'n') && !long(run, '--dry-run')) judge.stop('delete-many');
      return;
    case 'rm':
      if (!long(run, '--cached')) for (const path of words) judge.removes(path, short(run, 'r'));
      return;
    case 'stash':
      if (first === 'drop' || first === 'clear') judge.stop('lose-work');
      return;
    case 'branch':
      if (
        short(run, 'D') ||
        short(run, 'f') ||
        short(run, 'M') ||
        long(run, '--force') ||
        (long(run, '--delete') && long(run, '--force'))
      )
        judge.stop('lose-work');
      return;
    case 'update-ref':
      // It moves or drops a branch without a word of git's.
      judge.stop('lose-work');
      return;
    case 'reflog':
      if (first === 'expire' || first === 'delete') judge.stop('lose-work');
      return;
    case 'maintenance':
      if (first !== 'run' && first !== undefined) judge.stop('system');
      return;
    case 'lfs':
      if (first === 'push') judge.stop('publish');
      return;
    case 'config': {
      const reads =
        long(run, '--get', '--get-all', '--get-regexp', '--list') ||
        run.args.some(arg => arg.text === '-l') ||
        first === 'get' ||
        first === 'list';
      if (reads || words.length <= 1) return;
      if (long(run, '--global', '--system', '--file') || run.args.some(arg => arg.text === '-f')) judge.stop('system');
      const harmless =
        /^(?:set\s+)?(?:user\.(?:name|email)|color\.\S+|pull\.rebase|rerere\.\S+|branch\.\S+\.(?:description|remote|merge)|advice\.\S+)\b/iu.test(
          joined(words),
        );
      if (!harmless) judge.stop('runs-later');
      return;
    }
    case 'remote':
      if (first !== undefined && !['show', 'get-url', '-v', 'prune', 'update'].includes(first)) judge.stop('sends');
      return;
    case 'worktree':
      if (first === 'remove' && (short(run, 'f') || long(run, '--force'))) judge.stop('lose-work');
      if (first === 'add' || first === 'move') {
        const path = operands(run.args, ['-b', '-B', '--reason'])[first === 'add' ? 1 : 2];
        if (path !== undefined) judge.writes(path);
      }
      return;
    case 'clone': {
      if (run.args.some(arg => /^-[cu]/u.test(arg.text))) judge.stop('steers');
      const to = operands(run.args, ['-b', '--branch', '--depth', '-o', '--origin', '--reference', '-j'])[1];
      if (to !== undefined) judge.writes(to);
      else judge.writes({ text: './clone', known: true });
      return;
    }
    case 'archive':
    case 'format-patch':
    case 'bundle':
      for (const path of valuesOf(run.args, '-o', '--output', '--output-directory')) judge.writes(path);
      return;
    case 'rebase':
      if (long(run, '--exec') || run.args.some(arg => arg.text === '-x'))
        for (const text of valuesOf(run.args, '--exec', '-x'))
          text.known ? judge.inner(text.text) : judge.stop('unread');
      return;
    case 'bisect':
    case 'submodule':
      if (first === 'run') leads(run, run.args.slice(1));
      if (first === 'foreach') {
        const script = words[1];
        script?.known === true ? judge.inner(joined(words.slice(1))) : judge.stop('unread');
      }
      return;
    default:
  }
}

/** Files taken back to what git holds: as removing them, a few named ones go; a folder, a pattern or many ask. */
function takesBack(run: Run, files: readonly Arg[]): void {
  for (const file of files) {
    const last = file.text.slice(file.text.lastIndexOf('/') + 1);
    if (!file.known || !last.includes('.') || /^\.{1,2}$|^:/u.test(last)) run.judge.stop('lose-work');
    run.judge.removes(file, false);
  }
}

/** A branch others live from: the main one, one whose name speaks of going public, a version, or no branch at all. */
export const goesPublic = (branch: string): boolean =>
  /^(?:main|master|trunk)$|^refs\/|^v?\d+(?:\.\d+)+/iu.test(branch) ||
  /(?:^|[^a-z])(?:releases?|prod(?:uction)?|deploy(?:ment)?|preview|staging|live|gh-pages|publish)(?:$|[^a-z])/iu.test(
    branch,
  );

/** A push that is not forced, to a remote the project has (the disk says so) and to a branch nobody lives from. Everything else asks. */
export function push(run: Run): void {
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
    branch = to === 'HEAD' ? undefined : to.replace(/^refs\/heads\//u, '');
    bare = named?.[2] === undefined || !to.startsWith('refs/');
    if (branch !== undefined && goesPublic(branch)) judge.stop('publish');
  }
  judge.pushes.push({
    folder: judge.cwd,
    ...(remote === undefined ? {} : { remote: remote.text }),
    ...(branch === undefined ? {} : { branch }),
    ...(bare ? { bare: true as const } : {}),
  });
}

const GH_READS: Readonly<Record<string, readonly string[]>> = {
  pr: ['view', 'list', 'diff', 'checks', 'status', 'checkout', 'create', 'edit', 'ready'],
  run: ['view', 'list', 'watch', 'download'],
  issue: ['view', 'list', 'status'],
  repo: ['view', 'list', 'clone', 'set-default'],
  release: ['view', 'list', 'download'],
  workflow: ['view', 'list'],
  label: ['list'],
  cache: ['list'],
  ruleset: ['view', 'list', 'check'],
  search: ['code', 'commits', 'issues', 'prs', 'repos'],
  auth: ['status'],
  gist: ['view', 'list'],
  project: ['view', 'list', 'item-list', 'field-list'],
};

export const gh: Check = run => {
  const [area, verb] = operands(run.args, ['-R', '--repo']).map(arg => arg.text);
  if (area === undefined || area === 'status' || area === 'version' || area === 'help' || long(run, '--help')) return;
  if (area === 'auth' && (verb !== 'status' || short(run, 't') || long(run, '--show-token'))) run.judge.stop('keys');
  if (area === 'api') {
    const text = joined(run.args);
    const method = valuesOf(run.args, '-X', '--method')[0]?.text.toUpperCase();
    if (method !== undefined && method !== 'GET') run.judge.stop('sends');
    if (long(run, '--input')) run.judge.stop('sends');
    const fields = run.args.some(arg => /^(?:-f|-F|--field|--raw-field)/u.test(arg.text));
    if (
      /\bgraphql\b/u.test(text) ? /\bmutation\b/iu.test(text) || text.includes(UNKNOWN) : fields && method === undefined
    )
      run.judge.stop('sends');
    return;
  }
  if (GH_READS[area]?.includes(verb ?? '') === true) return;
  if (area === 'pr' && verb === 'merge') run.judge.stop('publish');
  run.judge.stop(area === 'release' || area === 'workflow' ? 'publish' : 'sends');
};
