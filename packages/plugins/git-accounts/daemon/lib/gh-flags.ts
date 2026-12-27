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
};

/** The flags whose value is a person's own words. */
const TEXTS: ReadonlySet<string> = new Set(['--body', '-b', '--title', '--comment', '-c', '--description', '-d']);
/** Whether the value of `flag` is a text in this command (`--comment` is one for `pr close` and a plain switch for `pr review`). */
export const takesText = (argv: readonly string[], flag: string): boolean =>
  TEXTS.has(flag) && commandFlags(`${argv[0]} ${argv[1]}`)?.value.has(flag) === true;

export const commandFlags = (command: string): Flags | undefined => COMMAND_FLAGS[command];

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
