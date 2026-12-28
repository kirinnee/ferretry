import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { apiCall, closedRow, type GhRules, ghRows, type GitAccount, onlyLooks } from '../../../contract/index.ts';
import { repositoryPath } from '../../../contract/repository.ts';
import { projectWriteRefusal } from './policy.ts';
import { commandFlags, wordsFit } from '../../lib/gh-flags.ts';
import { closedSentence } from '../gh-run/gh-policy.ts';

/** What a ferret may say beside its question. Another header can change what is asked (`X-HTTP-Method-Override` makes a DELETE of a POST). */
const PLAIN_HEADER = /^(?:accept|x-github-api-version|if-none-match)\s*:[^\r\n]*$/iu;
const ODD_HEADER =
  'Refused: with gh api a ferret sends only the headers Accept, X-GitHub-Api-Version and If-None-Match.';
const apiHeaders = (argv: readonly string[]): readonly string[] =>
  argv.flatMap((arg, at) =>
    arg === '-H' || arg === '--header' ? [argv[at + 1] ?? ''] : arg.startsWith('--header=') ? [arg.slice(9)] : [],
  );

const ONE_NAME =
  'Refused: this command names one thing beside its flags (for release delete-asset the tag and the file). It uploads no file.';
const UNKNOWN_WRITE =
  'Refused: this API write is not a supported project repository operation. Use a project PR, issue or CI command.';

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
export function commandTargets(argv: readonly string[], fallback: string | undefined): readonly string[] | undefined {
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
  rules: GhRules,
): string | undefined {
  if (argv[0] === 'api' && apiHeaders(argv).some(header => !PLAIN_HEADER.test(header))) return ODD_HEADER;
  const rows = ghRows(argv);
  const closed = rows === undefined ? undefined : closedRow(rows, rules);
  if (closed !== undefined) return closedSentence(closed, rules);
  if (rows !== undefined && onlyLooks(rows)) return undefined;
  if (!wordsFit(argv)) return ONE_NAME;
  const api = argv[0] === 'api';
  const path = api ? /^repos\/([^/]+\/[^/]+)\/./iu.exec(apiCall(argv)?.resource ?? '')?.[1] : undefined;
  const repository = path === undefined ? undefined : repositoryPath(path);
  if (rows === undefined && repository !== undefined) return UNKNOWN_WRITE;
  const targets = !api
    ? commandTargets(argv, fallback)
    : rows === undefined || repository === undefined
      ? undefined
      : [repository];
  if (project === undefined || targets === undefined)
    return 'Refused: this write must name a repo of this project. Use -R OWNER/REPO, or a repos/OWNER/REPO API endpoint.';
  for (const target of targets) {
    const refused = projectWriteRefusal(target, project, account, accounts);
    if (refused !== undefined) return refused;
  }
  return undefined;
}
