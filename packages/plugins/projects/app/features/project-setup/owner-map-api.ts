/**
 * WHAT THE GITHUB STEP READS AND WRITES OF GIT ACCOUNTS' OWNER MAP (B5-19 S6). Projects does not depend on `git-accounts`:
 * like `accounts-api.ts` these are that plugin's routes and its config file called by key, and only the fields the step
 * draws are read. A daemon with Git accounts off answers a refusal the step words, and the rest of the wizard works.
 *
 * NOTHING SECRET CAN BE HERE: an owner name, a login, an account id, an SSH host name, a sentence.
 *
 * The map is `config/git-owners.yaml` (`owners: { <GitHubOwner>: <accountId> }`). It is read and written as exactly that
 * and no more: a file this reader does not understand (a flow mapping, an anchor, a nested value) is NEVER rewritten, and
 * a save edits the text line by line so every comment and the order of the lines stay.
 */
import { z } from 'zod';
import type { ProjectsClient } from '../../lib/client.ts';

const PROPOSE = 'POST /v1/git-accounts/owner-map/proposals';
const FETCH = 'GET /v1/git-accounts/owner-map/proposals/:id';
const READ = 'GET /v1/config/file' as const;
const WRITE = 'PUT /v1/config/file' as const;
const OWNER_MAP_PATH = 'git-owners.yaml';

/** A GitHub user or organization name; owners are matched without case. */
export const ownerKey = (owner: string): string => owner.toLowerCase();

const ProblemSchema = z.looseObject({ code: z.string(), message: z.string().min(1) });
const CheckSchema = z.looseObject({
  alias: z.string().min(1),
  state: z.enum(['waiting', 'checking', 'done']),
  login: z.string().min(1).optional(),
  problem: ProblemSchema.optional(),
});
const RowSchema = z.looseObject({
  owner: z.string().min(1),
  login: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  repos: z.number().int().min(1),
  via: z.string().min(1),
  problem: ProblemSchema.optional(),
});
const ProposalSchema = z.looseObject({
  id: z.string().min(1),
  status: z.enum(['running', 'done']),
  checks: z.array(CheckSchema),
  rows: z.array(RowSchema),
});
export type OwnerCheck = z.infer<typeof CheckSchema>;
export type OwnerRow = z.infer<typeof RowSchema>;
export type OwnerProposal = z.infer<typeof ProposalSchema>;

/** One GitHub repository and the SSH nickname its remote was written with (absent: github.com). */
export interface ProposalRepo {
  readonly owner: string;
  readonly name: string;
  readonly alias?: string;
}

const PROPOSAL_POLL_MS = 1000;
const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export interface ProposalFollow {
  readonly onProgress?: (proposal: OwnerProposal) => void;
  readonly signal?: AbortSignal;
  readonly pollMs?: number;
  readonly wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Asks Git accounts who each SSH nickname signs in as (one `ssh -T` per nickname, never a prompt) and follows the answer
 * about once a second, so the step can say "Checking github-atomi…" and then the login. Throws the daemon's sentence.
 */
export const proposeOwners = async (
  client: ProjectsClient,
  repos: readonly ProposalRepo[],
  { onProgress, signal, pollMs = PROPOSAL_POLL_MS, wait = sleep }: ProposalFollow = {},
): Promise<OwnerProposal> => {
  let proposal = ProposalSchema.parse(await client.call(PROPOSE, { body: { repos } }));
  for (;;) {
    onProgress?.(proposal);
    if (proposal.status === 'done') return proposal;
    await wait(pollMs, signal);
    if (signal?.aborted === true) throw new Error('Stopped waiting for the check.');
    proposal = ProposalSchema.parse(await client.call(FETCH, { params: { id: proposal.id } }));
  }
};

// ─── the map file ─────────────────────────────────────────────────────────────────────────────────────────────────

const FileViewSchema = z.looseObject({ exists: z.boolean(), text: z.string(), etag: z.string().min(1) });
const PutResultSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

/** Said when the file holds something this screen cannot rewrite without losing it. */
export const OWNER_MAP_NOT_UNDERSTOOD =
  'The owner map was edited by hand in a way this screen cannot change. Edit it under Settings › Config files.';

const OWNERS = /^owners:[ \t]*(\{\})?[ \t]*(#.*)?$/u;
const ENTRY = /^([ \t]+)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[A-Za-z0-9][A-Za-z0-9-]*):[ \t]*(.*)$/u;

const unquote = (raw: string): string =>
  raw.startsWith('"')
    ? (JSON.parse(raw) as string)
    : raw.startsWith("'")
      ? raw.slice(1, -1).replaceAll("''", "'")
      : raw;
const plainValue = (raw: string): string => {
  const text = raw.replace(/\s+#.*$/u, '').trim();
  const value = unquote(text);
  if (value === '' || /^[[{&*!|>%@`]/u.test(value)) throw new Error('not a plain scalar');
  return value;
};

/** `{ owner: accountId }` in the file's own spelling of each owner. Throws {@link OWNER_MAP_NOT_UNDERSTOOD} for anything else. */
export function parseOwnerMapText(text: string): Readonly<Record<string, string>> {
  const owners: Record<string, string> = {};
  let inside = false;
  try {
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '' || line.trim().startsWith('#') || line.trim() === '{}') continue;
      if (OWNERS.test(line)) {
        inside = true;
        continue;
      }
      const entry = ENTRY.exec(line);
      if (!inside || entry?.[2] === undefined) throw new Error('shape');
      owners[unquote(entry[2])] = plainValue(entry[3] ?? '');
    }
  } catch {
    throw new Error(OWNER_MAP_NOT_UNDERSTOOD);
  }
  return owners;
}

/**
 * The file's text with these owners set, line by line: a line the person wrote stays where it is (comments included);
 * only an owner whose account changed has its value replaced; a new owner is added at the end of `owners:`.
 * `text` must be a file {@link parseOwnerMapText} understood.
 */
export function renderOwnerMapText(set: Readonly<Record<string, string>>, text = ''): string {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === '') lines.pop();
  const head = lines.findIndex(line => OWNERS.test(line));
  const out = [...lines];
  if (head === -1) out.push('owners:');
  else if (/^owners:[ \t]*\{\}/u.test(out[head] ?? '')) out[head] = 'owners:';
  const start = head === -1 ? out.length - 1 : head;
  const seen = new Set<string>();
  let last = start;
  out.forEach((line, index) => {
    if (index <= start) return;
    const entry = ENTRY.exec(line);
    if (entry?.[2] === undefined) return;
    last = index;
    const key = ownerKey(unquote(entry[2]));
    const wanted = Object.entries(set).find(([owner]) => ownerKey(owner) === key)?.[1];
    seen.add(key);
    if (wanted === undefined || plainValue(entry[3] ?? '') === wanted) return;
    const rest = entry[3] ?? '';
    const comment = /\s+#.*$/u.exec(rest)?.[0] ?? '';
    out[index] = `${line.slice(0, line.length - rest.length)}${JSON.stringify(wanted)}${comment}`;
  });
  const added = Object.entries(set)
    .filter(([owner]) => !seen.has(ownerKey(owner)))
    .map(([owner, account]) => `  ${JSON.stringify(owner)}: ${JSON.stringify(account)}`);
  out.splice(last + 1, 0, ...added);
  return `${out.join('\n')}\n`;
}

export interface OwnerMapView {
  readonly owners: Readonly<Record<string, string>>;
  readonly etag: string;
  readonly text: string;
}

export const readOwnerMap = async (client: ProjectsClient): Promise<OwnerMapView> => {
  const view = FileViewSchema.parse(await client.call(READ, { query: { path: OWNER_MAP_PATH } }));
  const text = view.exists ? view.text : '';
  return { owners: parseOwnerMapText(text), etag: view.etag, text };
};

/** `applied`, or `held`: written, and waiting for the owner to confirm it (a change of the map is always a loosening). */
export type OwnerMapWrite = 'applied' | 'held' | 'unchanged';

/** Sets these owners to these accounts in one write against the etag it read, so a file that moved meanwhile is refused. */
export const saveOwnerMap = async (
  client: ProjectsClient,
  set: Readonly<Record<string, string>>,
): Promise<OwnerMapWrite> => {
  const before = await readOwnerMap(client);
  const known = new Map(Object.entries(before.owners).map(([owner, account]) => [ownerKey(owner), account]));
  if (Object.entries(set).every(([owner, account]) => known.get(ownerKey(owner)) === account)) return 'unchanged';
  const result = PutResultSchema.parse(
    await client.call(WRITE, {
      body: { path: OWNER_MAP_PATH, text: renderOwnerMapText(set, before.text), etag: before.etag },
    }),
  );
  return result.outcome === 'pending' ? 'held' : 'applied';
};
