/**
 * What a `gh` run as an account may be, and what its output may say.
 *
 * The token IS in the child's environment (that is the design: `use`, never `read`), so what is narrowed is what that
 * child can be asked to do. The seam is for **GitHub API work only**: pull requests, runs, issues, search, the API
 * itself. Anything that starts `git` or reads or writes a local file is OUT: ferrets clone and push with `git` and the
 * account's SSH key, never through `gh`.
 *
 * So the argv is checked against a strict ALLOW-list of SUBCOMMAND (the one table, `contract/gh-acts.ts`;
 * for `api` the project fence asks it, `gh-write`, not this file) + FLAGS, never a deny-list: a command, subcommand or
 * flag nobody listed (`auth`, `extension`, `repo clone`, `pr checkout`, anything a later `gh` adds) is refused because it
 * is not named, not because someone remembered it. Formatting flags must never reach the token child: service.run
 * extracts jq for a separately bound child with an empty environment; templates have no safe stdin formatter here.
 * A repository is named `OWNER/REPO` or `github.com/OWNER/REPO` and nothing else (no SSH form, no other
 * host), and `github.localhost` / `*.ghe.com` appear nowhere, since gh would send the token there. On top of that, `--`, any short-flag cluster (`-dF`), any flag that
 * takes a file or directory (`--body-file`, `-F`, `--notes-file`, `--template`, `-T`, `--input`) and any argument that
 * looks like a local path are refused wherever they appear.
 *
 * Residual, said plainly (docs/secrets.md "A Git account's token"): an allowed command still acts with the token's
 * scopes (`repo` among them) on the GitHub API. No `git` child runs with a repository's hooks or config on this seam
 * (`pr merge --delete-branch` may run `git` in an empty scratch folder with an empty HOME).
 */
import { ApiError } from '@ferretry/kernel/contract';
import {
  closedRow,
  damagedWords,
  GH_ROWS,
  type GhRules,
  ghRows,
  GIT_ACCOUNT_CODES,
  MAX_GH_ARG_LENGTH,
  MAX_GH_ARGS,
} from '../../contract/index.ts';
import { textsIn } from './gh-flags.ts';
import { mergeMutation, mergeShaped, SYNC_MERGE } from './merge-shape.ts';

/** One argument of a Linux program holds 128 KiB; a longer one would fail with a sentence nobody understands. */
const MAX_ARG_BYTES = 128 * 1024 - 1;
/** Flags that read a local file or directory into a request, or aim the token at another host: refused everywhere. */
const REFUSED_FLAGS: ReadonlySet<string> = new Set([
  '--hostname',
  '--input',
  '--body-file',
  '-F',
  '--field',
  '--notes-file',
  '--template',
  '-T',
  // gh's jq (gojq) and Go templates can read the child's ENVIRONMENT (`env.GH_TOKEN`, `$ENV`, `env`), past any
  // scrub of the output. Only service.run's tokenless formatter may receive them, never this child.
  '--jq',
  '-q',
  '-t',
]);
/** `gh api`: the ONLY flags, each with whether it takes a value. Everything else is refused. */
const API_FLAGS: Readonly<Record<string, boolean>> = {
  '-X': true,
  '--method': true,
  '-H': true,
  '--header': true,
  '-f': true,
  '--raw-field': true,
  '--paginate': false,
};
/** The flags whose VALUE may look like a path (a header or a field is text, not a file). */
const TEXT_VALUED: ReadonlySet<string> = new Set(['-H', '--header', '-f', '--raw-field']);
const METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
/** An API endpoint: `graphql`, a REST path (`/repos/o/r`, `repos/o/r`), or an `api.github.com` address. */
const API_ENDPOINT =
  /^(?:https:\/\/api\.github\.com\/|\/)?[A-Za-z0-9._~!$&'()*+,;%/{}-]+(?:\?[A-Za-z0-9._~!$&'()*+,;=:@%/?{}-]{0,1024})?$/u;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;
const GITHUB_URL = /^https:\/\/(?:github\.com|api\.github\.com)\//u;
/** `OWNER/REPO` or `github.com/OWNER/REPO`: the only way a repository is named (no SSH form, no other host). */
const STRICT_REPO = /^(?:github\.com\/)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u;
/** An SSH-style address (`git@host:o/r`) anywhere in an argument. */
const SSH_ADDRESS = /[^\s@]+@[^\s@/:]+:/u;
/** The hosts gh sends a `GH_TOKEN` to over plain http or to a tenant: never named, in any argument. */
const REFUSED_HOSTS = /github\.localhost|ghe\.com/iu;
/** The flags that name a repository. */
const REPO_FLAGS: ReadonlySet<string> = new Set(['-R', '--repo']);
/** `HOST/OWNER/REPO`: a repository named with a host. */
const HOSTED_REPO = /^([^/\s]+)\/[^/\s]+\/[^/\s]+$/u;
/** A flag standing alone: `-x` or `--long` / `--long=value`. */
const SHORT_FLAG = /^-[A-Za-z]$/u;
const LONG_FLAG = /^--[A-Za-z][A-Za-z0-9-]*(?:=|$)/u;

const refuse = (why: string): never => {
  throw new ApiError(403, `gh is not run that way: ${why}`, GIT_ACCOUNT_CODES.invalidRequest);
};

/** An argument that names a place on this machine. */
const looksLocal = (arg: string): boolean =>
  arg.startsWith('/') ||
  arg.startsWith('~') ||
  arg.startsWith('./') ||
  arg.startsWith('../') ||
  arg === '.' ||
  arg === '..' ||
  arg.includes('/..');

/** Flag syntax every command shares: no `--`, no cluster, no file-valued flag, no other host. */
function checkShape(arg: string): void {
  if (arg === '--') refuse('-- is not allowed');
  if (arg.startsWith('--')) {
    if (!LONG_FLAG.test(arg)) refuse('a malformed flag');
    const name = arg.split('=', 1)[0] as string;
    if (REFUSED_FLAGS.has(name)) refuse(`${name} is not allowed`);
  } else if (arg.startsWith('-')) {
    // Only a single letter, given on its own: `-dF` hides `-F`, `-iFquery=@file` hides a file read.
    if (!SHORT_FLAG.test(arg)) refuse('a short-flag cluster or a lone dash');
    if (REFUSED_FLAGS.has(arg)) refuse(`${arg} is not allowed`);
  }
}

/** A repository, parsed strictly: `OWNER/REPO` or `github.com/OWNER/REPO` and nothing else. */
function checkRepo(value: string): void {
  const match = STRICT_REPO.exec(value);
  if (match === null || match[1] === '.' || match[1] === '..' || match[2] === '.' || match[2] === '..')
    refuse('a repository must be OWNER/REPO or github.com/OWNER/REPO');
}

function checkAddress(arg: string): void {
  if (SSH_ADDRESS.test(arg)) refuse('an SSH-style address');
  if (SCHEME.test(arg) && !GITHUB_URL.test(arg)) refuse('an address outside github.com');
  const hosted = HOSTED_REPO.exec(arg);
  if (hosted !== null && (hosted[1] as string).toLowerCase() !== 'github.com' && /[.:]/u.test(hosted[1] as string))
    refuse('a repository on another host');
}

function checkApi(args: readonly string[]): void {
  let endpoint: string | undefined;
  let method: string | undefined;
  let fields = false;
  for (let at = 1; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (arg.startsWith('@') || arg.includes('=@')) refuse('an argument that reads a file');
    checkShape(arg);
    if (arg.startsWith('-')) {
      const [name, inline] = arg.startsWith('--') ? (arg.split(/=(.*)/su, 2) as [string, string?]) : [arg, undefined];
      const takes = API_FLAGS[name];
      if (takes === undefined) refuse(`${name} is not a flag Ferretry runs gh api with`);
      if (takes === false) {
        if (inline !== undefined) refuse(`${name} takes no value`);
        continue;
      }
      if (inline === undefined) at += 1;
      const value = inline ?? args[at];
      if (value === undefined) refuse(`${name} needs a value`);
      const text = value as string;
      if (text.startsWith('@') || text.includes('=@')) refuse('an argument that reads a file');
      if (!TEXT_VALUED.has(name) && looksLocal(text)) refuse('a local path');
      if ((name === '-X' || name === '--method') && !METHODS.has(text)) refuse('an unknown method');
      if (name === '-X' || name === '--method') method = text;
      if (name === '-f' || name === '--raw-field') fields = true;
      if ((name === '-f' || name === '--raw-field') && !text.includes('=')) refuse('a field must be key=value');
      if ((name === '-H' || name === '--header') && /^host\s*:/iu.test(text)) refuse('the Host header is not set');
      continue;
    }
    if (endpoint !== undefined) refuse('more than one endpoint');
    endpoint = arg;
    // The one place a leading `/` is not a local path: the endpoint names an API path, and may only name one.
    if (!API_ENDPOINT.test(arg) || arg.includes('..') || arg.slice(8).includes('//') || arg.startsWith('//'))
      refuse('an endpoint that is not on api.github.com');
  }
  const selected = endpoint ?? refuse('gh api needs an endpoint');
  const resource =
    selected
      .replace(/^https:\/\/api\.github\.com\//u, '')
      .replace(/^\//u, '')
      .split('?')[0] ?? '';
  // The owner-only key routes retain the admin GPG scope. gh never receives a command that can use it, including
  // alternate percent encodings or a raw GraphQL mutation. Repository commands build their own narrowed requests.
  if (resource.includes('%') || resource.includes(';')) refuse('an encoded API resource');
  if (/^user\/(?:gpg_keys|keys|ssh_signing_keys)(?:\/|$)/u.test(resource))
    refuse('account keys are managed by the person on the Git accounts page');
  // A write that can merge or queue a merge is refused wherever it comes from, save the one resource a merge is written
  // to. Who may send that one is the caller's gate (a ferret's consent; a person's grant and passkey), never this seam's.
  if (
    (method ?? (fields ? 'POST' : 'GET')) !== 'GET' &&
    mergeShaped(resource) &&
    !(method === 'PUT' && SYNC_MERGE.test(resource))
  )
    refuse('a write that merges or queues a merge, other than the one pull request merge');
  if (resource === 'graphql' && args.some(mergeMutation)) refuse('a GraphQL merge');
  if (resource === 'graphql' && (selected.includes('?') || args.some(arg => /\bmutation\b/u.test(arg))))
    refuse('raw GraphQL mutations are not run as an account; use a repository command');
}

function checkCommand(command: string, args: readonly string[], rules: GhRules): void {
  const rows =
    ghRows(args) ?? refuse(`"${command.slice(0, 40)} ${(args[1] ?? '').slice(0, 40)}" is not run as an account`);
  const closed = closedRow(rows, rules);
  if (closed !== undefined) refuse(rules.damaged ? damagedWords(closed) : `"${GH_ROWS[closed].name}" is not open`);
  let repoNext = false;
  const texts = textsIn(args);
  for (let at = 2; at < args.length; at += 1) {
    const arg = args[at] as string;
    // A text is somebody's words: it may be a list, or name a path and an address.
    if (texts.has(at)) continue;
    checkShape(arg);
    const flag = arg.startsWith('--') ? (arg.split('=', 1)[0] as string) : arg;
    // A short flag has no value of its own; `--flag=value` carries one; anything else is a value or a positional.
    const value = arg.startsWith('--') ? arg.slice(arg.indexOf('=') + 1) : arg;
    if (repoNext || (REPO_FLAGS.has(flag) && arg.includes('='))) checkRepo(repoNext ? arg : value);
    else if (!arg.startsWith('-') && command === 'repo' && /[/:@]/u.test(arg)) checkRepo(arg);
    repoNext = REPO_FLAGS.has(flag) && !arg.includes('=');
    if (SHORT_FLAG.test(arg) || (arg.startsWith('--') && !arg.includes('='))) continue;
    if (looksLocal(value)) refuse('a local path');
    checkAddress(value);
  }
  if (repoNext) refuse('a repository flag needs a value');
}

/**
 * Throws a 403 unless every part of `args` is something a run as an account may do. `rules` are the person's choices for ferrets; they bind
 * a ferret (`ferret`) and, for every other caller, only the start values apply to a command and none to `gh api` (as before).
 */
export function checkGhArgs(args: readonly string[], rules: GhRules, ferret: boolean): void {
  if (args.length === 0 || args.length > MAX_GH_ARGS) refuse('wrong number of arguments');
  for (const arg of args)
    if (arg.length > MAX_GH_ARG_LENGTH || new TextEncoder().encode(arg).length > MAX_ARG_BYTES || arg.includes('\0'))
      refuse('an argument is too long or has a NUL');
  for (const arg of args) if (REFUSED_HOSTS.test(arg)) refuse('a host the token is not sent to');
  const command = args[0] as string;
  if (command === 'api') {
    checkApi(args);
    // The seam is the authority, so it asks the rows for `gh api` too (a ferret's; the person's own `fy gh api` is as it was). A GraphQL
    // text needs every row that looks, so one closed looking row closes it.
    const rows = ferret ? ghRows(args) : undefined;
    const closed = rows === undefined ? undefined : closedRow(rows, rules);
    if (closed !== undefined) refuse(rules.damaged ? damagedWords(closed) : `"${GH_ROWS[closed].name}" is not open`);
    return;
  }
  checkCommand(command, args, rules);
}

/** Every shape a GitHub token has, wherever it is printed: `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` and `github_pat_`. */
const TOKEN_SHAPE = /(?:gh[opsur]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})/gu;
const REDACTED = '[redacted]';

/** Output with the exact token and anything shaped like a GitHub token replaced. */
export function scrubToken(text: string, token: string): string {
  return (token === '' ? text : text.split(token).join(REDACTED)).replace(TOKEN_SHAPE, REDACTED);
}

/**
 * What a token (the account's own, or any GitHub shape) looks like when a cut ends it before `TOKEN_SHAPE` can match it:
 * `g`, `gh`, `ghp`, `ghp_` and up to 15 characters after it (`gh?_` needs 16), or the same for `github_pat_` (20).
 */
const TOKEN_START =
  /^(?:g(?:h(?:[opsur](?:_[A-Za-z0-9_]{0,15})?)?|i(?:t(?:h(?:u(?:b(?:_(?:p(?:a(?:t(?:_[A-Za-z0-9_]{0,19})?)?)?)?)?)?)?)?)?)?)$/u;
/** The longest shape above: `github_pat_` plus 19 characters. */
const LONGEST_TOKEN_START = 30;
const CUT_NOTE = '\n[output cut]';

/**
 * Bounded output with the same scrub, for a stream the reader CUT: a token the cut split in two never reaches the
 * caller, because scrubbing the kept text alone cannot see it. Scrub first, then drop whatever tail could be the start
 * of a token (the account's own, or any GitHub shape), then say so.
 */
export function scrubCut(text: string, token: string): string {
  const scrubbed = scrubToken(text, token);
  const first = Math.max(0, scrubbed.length - Math.max(token.length, LONGEST_TOKEN_START));
  for (let at = first; at < scrubbed.length; at++) {
    const tail = scrubbed.slice(at);
    if (token.startsWith(tail) || TOKEN_START.test(tail)) return `${scrubbed.slice(0, at)}${CUT_NOTE}`;
  }
  return `${scrubbed}${CUT_NOTE}`;
}
