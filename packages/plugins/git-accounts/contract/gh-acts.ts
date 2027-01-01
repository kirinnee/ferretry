/**
 * WHAT FERRETS MAY DO ON GITHUB: one table. Every `gh` command and every REST write has its row here, and a row says whether it goes by
 * itself, asks the person, or is off. The sentences (`gh-policy`), the seam's allow-list (`gh-guard`) and the project fence (`gh-write`)
 * all ask this table, and `gh api` follows the same rows as the command, reading and writing, so no switch can be walked around.
 *
 * WHAT NO ROW NAMES IS REFUSED: a command a later `gh` adds, a path nobody read, a GraphQL mutation (it can name anything). A read is a read
 * by what it does (a GET, a GraphQL query), never by what it is called. A GraphQL query can ask for everything in one text and nobody takes
 * it apart, so it needs EVERY row that looks.
 *
 * Pure, and in the contract: the page that shows the rows and the question that names one read the same table.
 */
export type ActSetting = 'off' | 'ask' | 'on';

export interface ActRow {
  readonly name: string;
  readonly start: ActSetting;
}

/** Order and names are the page's (natalie, Dec 26). `work`, `merge` and `read` stand for what ferrets could do before the table. */
export const GH_ROWS = {
  work: { name: 'Pull requests, issues and CI', start: 'on' },
  // Its own gate decides (merge-consent), so nothing here lets a merge go; the page names no setting for it.
  merge: { name: 'Merge a PR', start: 'ask' },
  workflow: { name: 'Start a workflow', start: 'ask' },
  release: { name: 'Make or change a release', start: 'ask' },
  repository: { name: 'Make a repository', start: 'ask' },
  variable: { name: 'Set a variable', start: 'ask' },
  secret: { name: 'Set a secret', start: 'ask' },
  delete: { name: 'Delete on GitHub', start: 'ask' },
  gist: { name: 'Gists', start: 'off' },
  project: { name: 'GitHub projects', start: 'off' },
  draft: { name: 'Mark a draft as ready', start: 'on' },
  branch: { name: 'Update a branch', start: 'on' },
  label: { name: 'Labels, pin and lock', start: 'on' },
  read: { name: 'Read repositories', start: 'on' },
  lists: { name: 'Read gists and projects', start: 'on' },
  settings: { name: 'Workflows, rules and caches', start: 'on' },
  variables: { name: 'Variables', start: 'on' },
  secrets: { name: 'Names of secrets', start: 'on' },
} as const satisfies Record<string, ActRow>;
export type GhRow = keyof typeof GH_ROWS;

/** Rows that only look. */
const LOOKING = ['read', 'lists', 'settings', 'variables', 'secrets'] as const satisfies readonly GhRow[];

/** `gh <command> <subcommand>`, by row. */
const COMMANDS: Readonly<Record<GhRow, string>> = {
  work: 'pr create, pr edit, pr comment, pr review, pr close, pr reopen, issue create, issue comment, issue edit, issue close, issue reopen, run rerun, run cancel',
  merge: 'pr merge',
  workflow: 'workflow run, workflow enable, workflow disable',
  release: 'release create, release edit, release upload',
  repository: 'repo create',
  variable: 'variable set',
  secret: 'secret set',
  delete:
    'issue delete, label delete, cache delete, release delete, release delete-asset, variable delete, secret delete, gist delete',
  gist: 'gist create, gist edit, gist rename',
  project:
    'project create, project edit, project close, project copy, project field-create, project item-add, project item-create, project item-edit, project item-archive, project link, project unlink',
  draft: 'pr ready',
  branch: 'pr update-branch',
  label: 'label create, label edit, issue pin, issue unpin, issue lock, issue unlock, pr lock, pr unlock',
  read: 'pr list, pr view, pr diff, pr checks, pr status, issue list, issue view, issue status, run list, run view, run watch, release list, release view, repo view, repo list, label list, search repos, search issues, search prs, search code, search commits',
  lists: 'gist list, gist view, project list, project view, project field-list, project item-list',
  settings: 'workflow list, workflow view, ruleset list, ruleset view, ruleset check, cache list',
  variables: 'variable list, variable get',
  secrets: 'secret list',
};
const ROW_OF: ReadonlyMap<string, GhRow> = new Map(
  (Object.entries(COMMANDS) as [GhRow, string][]).flatMap(([row, words]) =>
    words.split(', ').map(command => [command, row] as const),
  ),
);
export const ghCommands = (): readonly string[] => [...ROW_OF.keys()];
/** Every command as the table writes it: a name standing in two rows would show here. */
export const ghCommandNames = (): readonly string[] => Object.values(COMMANDS).flatMap(words => words.split(', '));

/** What a flag of an everyday command does on top of it: a label put on with `pr edit` is a label. */
const FLAGS: readonly (readonly [RegExp, GhRow])[] = [
  [/^--(?:add-|remove-)?label$/u, 'label'],
  [/^--(?:add-|remove-)?project$/u, 'project'],
];
/** `gh pr create -l bug`, `gh issue create -p Board`: the short forms, where they mean that. */
const SHORT: Readonly<Record<string, GhRow>> = { '-l': 'label', '-p': 'project' };

/** REST writes that stay inside `repos/OWNER/REPO/…`, by row. No commit status and no check run: a result a ferret wrote itself would count for a merge. */
const N = '[0-9]+';
const WRITES: readonly (readonly [GhRow, string, string])[] = [
  ['work', 'POST', 'pulls'],
  ['work', 'POST', `pulls/${N}/(?:reviews|comments|requested_reviewers)`],
  ['work', 'POST', `pulls/${N}/comments/${N}/replies`],
  ['work', 'POST', `pulls/${N}/reviews/${N}/events`],
  ['work', 'POST', 'issues'],
  ['work', 'POST', `issues/${N}/(?:comments|assignees)`],
  ['work', 'POST', `actions/runs/${N}/(?:rerun|rerun-failed-jobs|cancel)`],
  ['work', 'POST', `actions/jobs/${N}/rerun`],
  ['work', 'POST', `check-runs/${N}/rerequest`],
  ['work', 'PATCH', `(?:pulls|issues)/${N}`],
  ['work', 'PATCH', `(?:pulls|issues)/comments/${N}`],
  ['work', 'PUT', `pulls/${N}/reviews/${N}(?:/dismissals)?`],
  ['work', 'DELETE', `(?:pulls|issues)/comments/${N}`],
  ['work', 'DELETE', `pulls/${N}/reviews/${N}`],
  ['work', 'DELETE', `pulls/${N}/requested_reviewers`],
  ['work', 'DELETE', `issues/${N}/assignees`],
  ['merge', 'PUT', `pulls/${N}/merge`],
  ['branch', 'PUT', `pulls/${N}/update-branch`],
  ['label', 'POST', `issues/${N}/labels`],
  ['label', 'PUT', `issues/${N}/(?:labels|lock)`],
  ['label', 'DELETE', `issues/${N}/(?:labels|lock)`],
  ['label', 'DELETE', `issues/${N}/labels/[^/?%]+`],
  ['label', 'POST', 'labels'],
  ['label', 'PATCH', 'labels/[^/?%]+'],
  ['delete', 'DELETE', 'labels/[^/?%]+'],
  ['workflow', 'POST', 'actions/workflows/[^/?%]+/dispatches'],
  ['workflow', 'PUT', 'actions/workflows/[^/?%]+/(?:enable|disable)'],
  ['workflow', 'POST', 'dispatches'],
  ['release', 'POST', 'releases'],
  ['release', 'PATCH', `releases/${N}`],
  ['release', 'PATCH', `releases/assets/${N}`],
  ['delete', 'DELETE', `releases/(?:assets/)?${N}`],
  ['delete', 'DELETE', `actions/caches(?:/${N})?`],
  ['variable', 'POST', 'actions/variables'],
  ['variable', 'PATCH', 'actions/variables/[^/?%]+'],
  ['delete', 'DELETE', 'actions/variables/[^/?%]+'],
  ['secret', 'PUT', 'actions/secrets/[^/?%]+'],
  ['delete', 'DELETE', 'actions/secrets/[^/?%]+'],
];
const REST = WRITES.map(([row, method, path]) => ({ row, method, path: new RegExp(`^${path}$`, 'iu') }));

/** What a GET looks at, when it is more than a repository's own pages: the same rows as `gh secret list` and its neighbours. */
const LOOKS: readonly (readonly [GhRow, RegExp])[] = [
  ['secrets', /^(?:actions|dependabot|codespaces|environments\/[^/]+)\/(?:organization-)?secrets(?:\/|$)/iu],
  ['variables', /^(?:actions|environments\/[^/]+)\/(?:organization-)?variables(?:\/|$)/iu],
  ['settings', /^(?:actions\/(?:workflows|caches?)|rulesets|rules|branches\/.+\/protection)(?:\/|$)/iu],
  ['lists', /^(?:gists|projects|projectsv2)(?:\/|$)/iu],
];
const lookRow = (resource: string): GhRow => {
  // Whose it is says nothing (a repository may be called "secrets"), only what comes after it.
  const what = resource.replace(
    /^(?:repos\/[^/]+\/[^/]+|(?:repositories|users|orgs|organizations)\/[^/]+|user)\//iu,
    '',
  );
  return LOOKS.find(([, pattern]) => pattern.test(what))?.[0] ?? 'read';
};

/** The row of a REST write under `repos/OWNER/REPO/`, or `undefined`: nobody read it. */
export const restRow = (method: string, path: string): GhRow | undefined =>
  REST.find(each => each.method === method && each.path.test(path))?.row;

/** The same for the few writes that name no repository. */
const elsewhere = (method: string, resource: string): GhRow | undefined => {
  if (method === 'POST' && /^(?:user|orgs\/[^/]+)\/repos$/iu.test(resource)) return 'repository';
  if (/^gists(?:\/|$)/iu.test(resource)) return method === 'DELETE' ? 'delete' : 'gist';
  return undefined;
};

export interface ApiCall {
  readonly method: string;
  /** Without the host, the leading `/` and the query. */
  readonly resource: string;
  readonly fields: readonly string[];
}

/** What `gh api …` is asked to do, by `gh`'s own rule: POST once it has a field, else GET. `undefined`: more than one endpoint, none, or a flag it does not know. */
export function apiCall(argv: readonly string[]): ApiCall | undefined {
  let method: string | undefined;
  let endpoint: string | undefined;
  const fields: string[] = [];
  for (let at = 1; at < argv.length; at++) {
    const arg = argv[at] as string;
    const [name, inline] = arg.startsWith('--') ? (arg.split(/=(.*)/su, 2) as [string, string?]) : [arg, undefined];
    if (name === '-X' || name === '--method') method = inline ?? argv[++at];
    else if (name === '-f' || name === '--raw-field' || name === '-F' || name === '--field')
      fields.push(inline ?? argv[++at] ?? '');
    else if (name === '-H' || name === '--header' || name === '--input') {
      if (inline === undefined) at++;
    } else if (name === '--paginate') continue;
    else if (arg.startsWith('-') || endpoint !== undefined) return undefined;
    else endpoint = arg;
  }
  if (endpoint === undefined) return undefined;
  const resource = endpoint.replace(/^https:\/\/api\.github\.com\//iu, '').replace(/^\//u, '');
  return {
    method: (method ?? (fields.length > 0 ? 'POST' : 'GET')).toUpperCase(),
    resource: resource.split('?')[0] ?? '',
    fields,
  };
}

/** The rows one command needs, all of them, or `undefined` when no row names it. */
export function ghRows(argv: readonly string[]): readonly GhRow[] | undefined {
  if (argv[0] === 'api') {
    const call = apiCall(argv);
    // `actions/./secrets` is `actions/secrets` to GitHub and something else to a pattern: such a path has no row.
    if (call === undefined || call.resource.split('/').some(part => part === '' || part === '.' || part === '..'))
      return undefined;
    if (/^graphql$/iu.test(call.resource)) return argv.some(arg => /\bmutation\b/u.test(arg)) ? undefined : LOOKING;
    if (call.method === 'GET') return [lookRow(call.resource)];
    const path = /^repos\/[^/]+\/[^/]+\/(.+)$/iu.exec(call.resource)?.[1];
    const row = path === undefined ? elsewhere(call.method, call.resource) : restRow(call.method, path);
    if (row === undefined) return undefined;
    return row === 'work' && call.fields.some(field => /^labels\b/u.test(field)) ? ['work', 'label'] : [row];
  }
  const row = ROW_OF.get(`${argv[0]} ${argv[1]}`);
  if (row !== 'work') return row === undefined ? undefined : [row];
  const rows = new Set<GhRow>([row]);
  for (const arg of argv.slice(2)) {
    const flag = arg.split('=', 1)[0] as string;
    for (const [pattern, other] of FLAGS) if (pattern.test(flag)) rows.add(other);
    if (argv[1] === 'create' && Object.hasOwn(SHORT, arg)) rows.add(SHORT[arg] as GhRow);
  }
  return [...rows];
}

/** Whether every row only looks. */
export const onlyLooks = (rows: readonly GhRow[]): boolean =>
  rows.every(row => (LOOKING as readonly GhRow[]).includes(row));

/** What somebody chose for a row; one they never touched stands at its start value. */
export type RowSettings = Readonly<Partial<Record<GhRow, ActSetting>>>;

/**
 * THE RULES A RUN IS JUDGED BY: what was chosen for each row, and whether the settings file is DAMAGED (it is there, it does not
 * check and no version of it is in effect: not the start values, nothing is known). Damaged closes every row that writes and leaves
 * the rows that only look as they start. Every judge takes this, and none has a default: a caller that forgets it does not compile.
 */
export interface GhRules {
  readonly rows: RowSettings;
  readonly damaged: boolean;
}

/** The start values: no file, and what the person's own `fy gh` is judged by (the rows are for ferrets). */
export const START_RULES: GhRules = { rows: {}, damaged: false };

/** The first row that does not let the command go by itself. A merge goes on: its own gate asks the person (but not while the file is damaged). */
export const closedRow = (rows: readonly GhRow[], rules: GhRules): GhRow | undefined =>
  rows.find(row => {
    if (rules.damaged && !onlyLooks([row])) return true;
    return row !== 'merge' && (rules.rows[row] ?? GH_ROWS[row].start) !== 'on';
  });
