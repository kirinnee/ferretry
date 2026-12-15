import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../../contract/index.ts';
import { repositoryPath } from '../../../contract/repository.ts';
import { projectWriteRefusal } from './policy.ts';
import { commandFlags } from './gh-flags.ts';
import { projectRestWrite } from './rest-write.ts';

const READS: ReadonlySet<string> = new Set([
  'pr list',
  'pr view',
  'pr diff',
  'pr checks',
  'pr status',
  'issue list',
  'issue view',
  'issue status',
  'run list',
  'run view',
  'run watch',
  'workflow list',
  'workflow view',
  'release list',
  'release view',
  'repo view',
]);
interface ApiTarget {
  readonly write: boolean;
  readonly repository?: string;
  readonly refused?: string;
}

/** Mirrors gh's method selection. GraphQL queries read; raw mutations remain refused by the account seam. */
function apiTarget(argv: readonly string[]): ApiTarget {
  let method: string | undefined;
  let fields = false;
  let endpoint: string | undefined;
  for (let at = 1; at < argv.length; at++) {
    const arg = argv[at] as string;
    const [name, inline] = arg.startsWith('--') ? arg.split(/=(.*)/su, 2) : [arg, undefined];
    if (name === '-X' || name === '--method') method = inline ?? argv[++at];
    else if (name === '-f' || name === '--raw-field' || name === '-F' || name === '--field') {
      fields = true;
      if (inline === undefined) at++;
    } else if (name === '-H' || name === '--header' || name === '--input') {
      if (inline === undefined) at++;
    } else if (!arg.startsWith('-')) {
      if (endpoint !== undefined) return { write: true };
      endpoint = arg;
    }
  }
  const selectedMethod = method ?? (fields ? 'POST' : 'GET');
  const write = selectedMethod !== 'GET';
  const resource = (endpoint ?? '')
    .replace(/^https:\/\/api\.github\.com\//u, '')
    .replace(/^\//u, '')
    .split('?')[0];
  if (resource === 'graphql') return { write: argv.some(arg => /\bmutation\b/u.test(arg)) };
  const match = /^repos\/([^/]+)\/([^/]+)\/(.+)$/u.exec(resource ?? '');
  const repository = match === null ? undefined : repositoryPath(`${match[1]}/${match[2]}`);
  if (write && repository !== undefined && !projectRestWrite(selectedMethod, match?.[3] ?? ''))
    return {
      write,
      refused:
        'Refused: this API write is not a supported project repository operation. Use a project PR, issue or CI command.',
    };
  return { write, ...(repository === undefined ? {} : { repository }) };
}

/** Scan independently of flag arity. Even a token consumed as another flag's value must be fenced as a selector. */
function repositorySelectors(argv: readonly string[]): readonly string[] | undefined {
  const targets: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (arg !== '-R' && arg !== '--repo' && !arg.startsWith('--repo=')) continue;
    const value = arg.startsWith('--repo=') ? arg.slice(7) : argv[at + 1];
    const repository = value === undefined ? undefined : repositoryPath(value.replace(/^github\.com\//iu, ''));
    if (repository === undefined) return undefined;
    targets.push(repository);
  }
  return targets;
}

/** All repository selectors count: a PR/issue URL overrides -R in gh, so checking -R alone is insufficient. */
function commandTargets(argv: readonly string[], fallback: string | undefined): readonly string[] | undefined {
  const selectors = repositorySelectors(argv);
  const flags = commandFlags(`${argv[0]} ${argv[1]}`);
  if (selectors === undefined || flags === undefined) return undefined;
  const targets = [...selectors];
  for (let at = 2; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (arg.startsWith('-')) {
      const [name, inline] = arg.split(/=(.*)/su, 2);
      if (flags.boolean.has(name as string)) continue;
      if (!flags.value.has(name as string)) return undefined;
      const value = inline ?? argv[++at];
      if (value === undefined) return undefined;
    } else if (/^https?:/iu.test(arg)) {
      const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:pull|issues|actions\/runs)\/[0-9]+\/?$/iu.exec(arg);
      const repo = match === null ? undefined : repositoryPath(`${match[1]}/${match[2]}`);
      if (repo === undefined) return undefined;
      targets.push(repo);
    }
  }
  if (targets.length === 0 && fallback !== undefined) targets.push(fallback);
  return targets.length === 0 ? undefined : targets;
}

export function ghWriteRefusal(
  argv: readonly string[],
  fallback: string | undefined,
  project: ProjectInfo | undefined,
  account: GitAccount,
  accounts: readonly GitAccount[],
): string | undefined {
  if (argv[0] === 'search' || READS.has(`${argv[0]} ${argv[1]}`)) return undefined;
  const api = argv[0] === 'api' ? apiTarget(argv) : undefined;
  if (api !== undefined && !api.write) return undefined;
  if (api?.refused !== undefined) return api.refused;
  const targets =
    api === undefined ? commandTargets(argv, fallback) : api.repository === undefined ? undefined : [api.repository];
  if (project === undefined || targets === undefined)
    return 'Refused: this write must name a repo of this project. Use -R OWNER/REPO, or a repos/OWNER/REPO API endpoint.';
  for (const target of targets) {
    const refused = projectWriteRefusal(target, project, account, accounts);
    if (refused !== undefined) return refused;
  }
  return undefined;
}
