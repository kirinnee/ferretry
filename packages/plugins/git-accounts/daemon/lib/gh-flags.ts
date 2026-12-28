/** Flag arity belongs to the subcommand: -c, -m and -r do not share meanings across gh. */
interface Flags {
  readonly boolean: ReadonlySet<string>;
  readonly value: ReadonlySet<string>;
}

const flags = (boolean: string, value = ''): Flags => ({
  boolean: new Set(boolean.split(' ').filter(Boolean)),
  value: new Set(['-R', '--repo', ...value.split(' ').filter(Boolean)]),
});
const COMMENT = flags('--edit-last --create-if-none --delete-last --yes', '--body -b');
const EDIT =
  '--title --body -b --add-assignee --remove-assignee --add-label --remove-label --add-project --remove-project --milestone -m';
const CREATE = '--title --body -b --assignee -a --label -l --milestone -m --project -p --recover';
const COMMAND_FLAGS: Readonly<Record<string, Flags>> = {
  'pr create': flags(
    '--draft -d --maintainer-can-modify --no-maintainer-edit --fill -f --fill-first --fill-verbose --dry-run',
    `${CREATE} --head -H --base -B --reviewer -r --template -T`,
  ),
  'pr edit': flags('--remove-milestone', `${EDIT} --base -B --add-reviewer --remove-reviewer`),
  'pr close': flags('--delete-branch -d', '--comment -c'),
  'pr reopen': flags('', '--comment -c'),
  'pr merge': flags(
    '--admin --auto --disable-auto --delete-branch -d --merge -m --rebase -r --squash -s',
    '--author-email --body -b --match-head-commit --subject',
  ),
  'pr comment': COMMENT,
  'pr review': flags('--approve -a --request-changes -r --comment -c', '--body -b'),
  'pr ready': flags('--undo'),
  'pr update-branch': flags('--rebase'),
  'pr lock': flags('', '--reason -r'),
  'pr unlock': flags(''),
  'issue create': flags('', CREATE),
  'issue edit': flags('--remove-milestone', EDIT),
  'issue close': flags('', '--comment -c --reason -r'),
  'issue reopen': flags('', '--comment -c'),
  'issue comment': COMMENT,
  'issue delete': flags('--yes'),
  'issue lock': flags('', '--reason -r'),
  'issue unlock': flags(''),
  'issue pin': flags(''),
  'issue unpin': flags(''),
  'label create': flags('--force -f', '--color -c --description -d'),
  'label edit': flags('', '--color -c --description -d --name -n'),
  'run rerun': flags('--failed --debug -d', '--job -j'),
  'run cancel': flags('--force'),
  // Chosen one by one: no flag that reads a file, opens a browser or a template, reaches past the repository (an organization, an
  // environment), or takes everything at once (`cache delete --all`).
  'workflow run': flags('', '--ref -r -f --raw-field'),
  'workflow enable': flags(''),
  'workflow disable': flags(''),
  'release create': flags(
    '--draft -d --prerelease -p --generate-notes --latest --verify-tag',
    '--notes -n --title --target --notes-start-tag --discussion-category',
  ),
  'release edit': flags(
    '--draft --prerelease --latest --verify-tag',
    '--notes -n --title --tag --target --discussion-category',
  ),
  'release delete': flags('--yes -y --cleanup-tag'),
  'release delete-asset': flags('--yes -y'),
  'variable set': flags('', '--body -b'),
  'variable delete': flags(''),
  'secret delete': flags(''),
  'label delete': flags('--yes'),
};

/** How many words stand beside the flags. More is a file to upload or a second target, fewer is a question `gh` would ask at a terminal. */
const COMMAND_WORDS: Readonly<Record<string, number>> = {
  'workflow run': 1,
  'workflow enable': 1,
  'workflow disable': 1,
  'release create': 1,
  'release edit': 1,
  'release delete': 1,
  'release delete-asset': 2,
  'variable set': 1,
  'variable delete': 1,
  'secret delete': 1,
  'label delete': 1,
};
/** Whether as many words stand beside the flags as this command takes. A command nobody counted passes: its own rules hold. */
export const wordsFit = (argv: readonly string[]): boolean => {
  const takes = COMMAND_WORDS[`${argv[0]} ${argv[1]}`];
  return takes === undefined || positionals(argv)?.length === takes;
};

/** The flags whose value is a person's own words. */
const TEXTS: ReadonlySet<string> = new Set([
  '--body',
  '-b',
  '--title',
  '--comment',
  '-c',
  '--description',
  '-d',
  '--notes',
  '-n',
]);
export const commandFlags = (command: string): Flags | undefined => COMMAND_FLAGS[command];

/**
 * Where in the command a text stands, walked as `gh` walks it: a flag that takes a value takes the next word WHATEVER it is, so in
 * `--milestone --body --body-file=x` the last word is a flag and no text. After a flag nobody listed the walk may be out of step, so
 * nothing after it counts as a text. (`--comment` is a text for `pr close` and a plain switch for `pr review`.)
 */
export function textsIn(argv: readonly string[]): ReadonlySet<number> {
  const known = commandFlags(`${argv[0]} ${argv[1]}`);
  const found = new Set<number>();
  for (let at = 2; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (!arg.startsWith('-')) continue;
    const name = arg.split('=', 1)[0] as string;
    if (known?.boolean.has(name) === true) continue;
    if (known?.value.has(name) !== true) break;
    if (!arg.includes('=')) at += 1;
    if (TEXTS.has(name)) found.add(at);
  }
  return found;
}

/** What stands in a command beside its flags and their values (`gh pr ready 12 --undo` is `12`); `undefined` with a flag nobody listed. */
export function positionals(argv: readonly string[]): readonly string[] | undefined {
  const known = commandFlags(`${argv[0]} ${argv[1]}`);
  const found: string[] = [];
  for (let at = 2; at < argv.length; at++) {
    const arg = argv[at] as string;
    const name = arg.split('=', 1)[0] as string;
    if (!arg.startsWith('-')) found.push(arg);
    else if (known?.value.has(name) === true) at += arg.includes('=') ? 0 : 1;
    else if (known?.boolean.has(name) !== true) return undefined;
  }
  return found;
}
