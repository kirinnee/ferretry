/**
 * Whether a ferret may merge (owner, Q4): consent, found in one place, with where it came from.
 *
 * In this order, and `never` ends it:
 * 1. the project's setting `consent.merge`: `never` refuses, `always` allows (source `settings`);
 * 2. a standing line in CLAUDE.md or AGENTS.md ON THE DEFAULT BRANCH, as GitHub has it (source `claude-md`, with the line
 *    and the commit). Never a file in a ferret's folder or branch, which the ferret itself can edit (lead ruling);
 * 3. the owner's yes to THIS merge: one agenda question, bound to the pull request and its head commit (source `owner-yes`).
 *
 * Nothing here holds a token: GitHub is read through the account seam. A read that fails is "no standing consent", never a
 * yes, so every doubt falls to the owner's question.
 */
import { createHash } from 'node:crypto';
import type { AsksApiV2, AskId, RaiseInput } from '@ferretry/core-asks/contract/v2';
import type {
  GitAccountId,
  GitApiAnswer,
  GitApiCall,
  MergeConsentRepo,
  MergeConsentSource,
  MergeConsentStatus,
} from '../../../contract/index.ts';
import { MERGE_ASK_MINUTES } from '../../../contract/index.ts';
import { readMergeLines } from './phrases.ts';

export type MergeSetting = 'ask' | 'always' | 'never';

export interface MergeConsentDeps {
  /** What the project's settings say (`ProjectsApi.mergeConsent`). */
  readonly setting: (project: string) => Promise<MergeSetting>;
  /** Reads GitHub as the account. GET only is ever asked. */
  readonly api: (account: GitAccountId, call: GitApiCall) => Promise<GitApiAnswer>;
  /** The machine's agenda; `undefined` when there is none, and then only standing consent can allow a merge. */
  readonly asks: () => AsksApiV2 | undefined;
  readonly nowMs: () => number;
  /** How long one call waits for the owner before it answers "still waiting"; a retry waits again. */
  readonly waitMs: number;
  readonly sleep: (ms: number) => Promise<void>;
}

/** The pull request a merge is of, as GitHub has it right now. */
export interface MergeTarget {
  readonly project: string;
  readonly account: GitAccountId;
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly headSha: string;
  readonly ferret: string;
}

export type MergeVerdict =
  | { readonly allowed: true; readonly source: MergeConsentSource }
  | { readonly allowed: false; readonly sentence: string };

const WINDOW_MS = MERGE_ASK_MINUTES * 60_000;
const POLL_MS = 2_000;
const FILES = ['CLAUDE.md', 'AGENTS.md'] as const;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/u;
const MAX_FILE_BYTES = 256 * 1024;
const MEMO_MS = 60_000;
const MAX_MEMO = 200;
/** A standing line is looked for at most this often per repository; in between the answer is the last one. */
interface Memo {
  readonly at: number;
  readonly value: { readonly source?: MergeConsentSource; readonly note?: string };
}

const oneLine = (text: string, max: number): string =>
  text
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, max);

const isOwner = (by: string): boolean => by === 'host' || by.startsWith('device:');

export class MergeConsent {
  readonly #memo = new Map<string, Memo>();
  readonly #etags = new Map<string, { readonly etag: string; readonly body: unknown }>();
  readonly #used = new Set<string>();

  constructor(private readonly deps: MergeConsentDeps) {}

  /** What the project page shows: the setting and the standing consent in force. Raises no question. */
  async status(
    project: string,
    repos: readonly { readonly repo: string; readonly account: GitAccountId | undefined }[],
  ): Promise<MergeConsentStatus> {
    const setting = await this.deps.setting(project);
    if (setting === 'never' || setting === 'always')
      return { setting, repos: repos.map(({ repo }) => ({ repo, standing: { kind: 'settings', value: setting } })) };
    const out: MergeConsentRepo[] = [];
    for (const { repo, account } of repos) {
      if (account === undefined) {
        out.push({ repo, standing: null, note: 'Link a GitHub account to see whether CLAUDE.md gives leave.' });
        continue;
      }
      const found = await this.#standingLine(account, repo);
      out.push({
        repo,
        standing: found.source ?? null,
        ...(found.note === undefined ? {} : { note: found.note }),
      });
    }
    return { setting, repos: out };
  }

  /** Whether this ferret may merge this pull request now. May raise (and wait a moment on) the owner's question. */
  async decide(target: MergeTarget, options: { readonly standingOnly?: boolean } = {}): Promise<MergeVerdict> {
    const setting = await this.deps.setting(target.project);
    if (setting === 'never')
      return {
        allowed: false,
        sentence:
          'This project is set to never let ferrets merge. The owner can change it under Merging in the project settings, or merge it themselves.',
      };
    if (setting === 'always') return { allowed: true, source: { kind: 'settings', value: 'always' } };
    const standing = await this.#standingLine(target.account, target.repo);
    if (standing.source !== undefined) return { allowed: true, source: standing.source };
    if (options.standingOnly === true)
      return {
        allowed: false,
        sentence:
          'Merging through the API needs standing consent, and this project has none. Use `gh pr merge <number>` and the owner will be asked, or ask the owner to merge it.',
      };
    return await this.#ask(target);
  }

  /** The owner's yes was used by a merge that went through: it covers no second one. */
  spent(target: MergeTarget): void {
    this.#used.add(this.#id(target));
  }

  #id(target: MergeTarget): string {
    return createHash('sha256').update(`${target.repo}#${target.number}@${target.headSha}`).digest('hex').slice(0, 24);
  }

  async #ask(target: MergeTarget): Promise<MergeVerdict> {
    const asks = this.deps.asks();
    const where = `${target.repo}#${target.number}`;
    if (asks === undefined)
      return {
        allowed: false,
        sentence: `Merging ${where} needs the owner's yes, and there is no agenda here to ask on. The owner can merge it on GitHub, or write "Ferrets may merge pull requests." in the repository's CLAUDE.md on its default branch.`,
      };
    const id = this.#id(target);
    const bucket = Math.floor(this.deps.nowMs() / WINDOW_MS);
    const key = (at: number): string => `merge:${target.project.slice(0, 8)}:${id}:${at}`;
    const asked = async (): Promise<MergeVerdict | undefined> => {
      for (const at of [bucket, bucket - 1]) {
        const [row] = (await asks.find({ key: key(at), state: ['open', 'answered', 'dismissed', 'archived'] })).rows;
        if (row === undefined) continue;
        const [answer] = (await asks.answers({ ask: row.id as AskId })).rows;
        if (answer !== undefined) {
          const fresh = this.deps.nowMs() - Date.parse(answer.at) <= WINDOW_MS;
          if (!isOwner(answer.by) || !fresh) continue;
          if (answer.answer.effect === 'approve')
            return this.#used.has(id)
              ? {
                  allowed: false,
                  sentence: `The owner's yes for ${where} was already used. Ask again if it needs another merge.`,
                }
              : { allowed: true, source: { kind: 'owner-yes', ask: row.id } };
          if (answer.answer.effect === 'reject')
            return {
              allowed: false,
              sentence: `The owner said no to merging ${where} (^${row.id}). Do not try again unless they say otherwise.`,
            };
        }
        if (row.state === 'open') return { allowed: false, sentence: waiting(where, row.id) };
      }
      return undefined;
    };
    const first = await asked();
    if (first !== undefined) return first;
    const raised = await asks.raise(askOf(target, where), { requestId: key(bucket), raiseKey: key(bucket) });
    // A short wait, so a ferret that asked and an owner who is looking agree in one call; otherwise the ferret runs it again.
    for (let waited = 0; waited < this.deps.waitMs; waited += POLL_MS) {
      await this.deps.sleep(Math.min(POLL_MS, this.deps.waitMs - waited));
      const verdict = await asked();
      if (verdict !== undefined && (verdict.allowed || !verdict.sentence.includes('Still waiting'))) return verdict;
    }
    return { allowed: false, sentence: waiting(where, raised) };
  }

  /** The leave CLAUDE.md or AGENTS.md gives on the default branch, as GitHub has it (memoised for a minute). */
  async #standingLine(account: GitAccountId, repo: string): Promise<Memo['value']> {
    const memoKey = `${account}:${repo}`;
    const hit = this.#memo.get(memoKey);
    if (hit !== undefined && this.deps.nowMs() - hit.at < MEMO_MS) return hit.value;
    const value = await this.#fetchStanding(account, repo).catch((): Memo['value'] => ({
      note: 'GitHub could not be asked for CLAUDE.md just now, so it counts as no leave.',
    }));
    if (this.#memo.size >= MAX_MEMO) this.#memo.clear();
    this.#memo.set(memoKey, { at: this.deps.nowMs(), value });
    return value;
  }

  async #fetchStanding(account: GitAccountId, repo: string): Promise<Memo['value']> {
    const meta = await this.#get(account, `/repos/${repo}`);
    const branch = (meta as { default_branch?: unknown } | undefined)?.default_branch;
    if (typeof branch !== 'string' || !BRANCH.test(branch))
      return { note: 'GitHub did not name this repository’s default branch, so CLAUDE.md counts as no leave.' };
    const head = (await this.#get(account, `/repos/${repo}/branches/${branch}`)) as
      | { commit?: { sha?: unknown } }
      | undefined;
    const sha = head?.commit?.sha;
    if (typeof sha !== 'string' || !/^[0-9a-f]{40,64}$/u.test(sha))
      return { note: 'GitHub did not name the default branch’s latest commit, so CLAUDE.md counts as no leave.' };
    let granted: MergeConsentSource | undefined;
    for (const path of FILES) {
      const file = (await this.#get(account, `/repos/${repo}/contents/${path}?ref=${sha}`, true)) as
        | { type?: unknown; encoding?: unknown; content?: unknown; size?: unknown }
        | undefined;
      if (file === undefined || file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string')
        continue;
      if (typeof file.size === 'number' && file.size > MAX_FILE_BYTES) continue;
      const read = readMergeLines(Buffer.from(file.content, 'base64').toString('utf8'));
      // A line that says no, in either file, ends it.
      if (read.veto) return {};
      if (read.grant !== undefined && granted === undefined)
        granted = { kind: 'claude-md', repo, path, line: read.grant.line, text: read.grant.text, sha };
    }
    return granted === undefined ? {} : { source: granted };
  }

  /** One GET with its ETag remembered; a 304 answers what was last read; a 404 or anything odd is "not there". */
  async #get(account: GitAccountId, path: string, optional = false): Promise<unknown> {
    const before = this.#etags.get(`${account}:${path}`);
    const answer = await this.deps.api(account, {
      method: 'GET',
      path,
      ...(before === undefined ? {} : { ifNoneMatch: before.etag }),
    });
    if (answer.status === 304 && before !== undefined) return before.body;
    if (answer.status === 404 && optional) return undefined;
    if (answer.status !== 200) throw new Error(`GitHub answered ${answer.status}`);
    if (answer.headers.etag !== undefined) {
      if (this.#etags.size >= MAX_MEMO) this.#etags.clear();
      this.#etags.set(`${account}:${path}`, { etag: answer.headers.etag, body: answer.body });
    }
    return answer.body;
  }
}

const waiting = (where: string, ask: string): string =>
  `Still waiting for the owner to say yes to merging ${where} (^${ask}). Run the same command again once they have answered; they have ${MERGE_ASK_MINUTES} minutes.`;

function askOf(target: MergeTarget, where: string): RaiseInput {
  return {
    kind: 'yesno',
    title: oneLine(`${target.ferret} wants to merge ${where}`, 200),
    why: oneLine(
      `“${target.title}” at commit ${target.headSha.slice(0, 7)}. Yes lets this one merge go through; it covers nothing else.`,
      600,
    ),
    recommendation: 'Check the pull request first.',
    urgency: 2,
    about: { kind: 'ferret', ref: target.ferret.slice(0, 128) },
    raisedBy: 'daemon',
  };
}
