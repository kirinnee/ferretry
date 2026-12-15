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
  'run rerun': flags('--failed --debug -d', '--job -j'),
  'run cancel': flags('--force'),
};

export const commandFlags = (command: string): Flags | undefined => COMMAND_FLAGS[command];
