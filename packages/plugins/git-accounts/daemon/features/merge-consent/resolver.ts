/**
 * Whether a ferret may merge (owner, Q4; point 21: "only LEAD ferrets merge, never helpers"; D18: the grant is per topic):
 * consent, found in one place, with where it came from.
 *
 * In this order, and each refusal ends it:
 * 1. the project's setting `consent.merge` is `never`: refused;
 * 2. the ferret has a lead (it is a helper): refused, and told to hand the pull request to that lead;
 * 3. the owner let the pull request's TOPIC run on its own (source `topic-grant`; `lib/merge-grant/topic-grant.ts`);
 * 4. NOTHING the owner wrote asks for his yes (the project does not say "Ask me first" and no topic of the pull request says it):
 *    the lead decides (source `lead`), with or without a task on the board;
 * 5. else the owner's yes to THIS merge: one agenda question, bound to the pull request and its head commit (`owner-yes`).
 *
 * The judge's pass on the head is NOT a condition of any of it: the rounds are a tool a lead may use, and `reviewed` only says
 * for the merge card whether they passed (`lib/merge-grant/review-proof.ts`).
 *
 * A push straight to the default branch is a merge with no pull request: no task and no topic, so
 * it is 1, 2, then the lead's own decision unless the project says "Ask me first", and then the owner's yes to THAT push (bound to
 * the branch and the two commits).
 *
 * A project with nothing written, or `consent.merge: always`, leaves the decision to the lead; `ask` is "Ask me first". A "may merge"
 * line in CLAUDE.md or AGENTS.md ON THE DEFAULT BRANCH (never a file in a ferret's folder, which the ferret can edit) is shown to the
 * owner and changes nothing.
 *
 * Nothing here holds a token: GitHub is read through the account seam. A read that fails is "no standing consent", never a
 * yes, so every doubt falls to the owner's question.
 */
import type { StatePort } from '@ferretry/kernel/contract';
import {
  type AsksApiV2,
  clipAtWord,
  MERGE_QUESTION_KEY,
  ferretInTitle,
  pullMark,
  type RaiseInput,
} from '@ferretry/core-asks/contract/v2';
import { type GrantRequest, type ReviewProof, UNREAD } from '../../lib/merge-grant/review-proof.ts';
import type { TopicGrant } from '../../lib/merge-grant/topic-grant.ts';
import { mergeIdentity, pushIdentity } from './claims.ts';
import type {
  GitAccountId,
  GitApiAnswer,
  GitApiCall,
  MergeConsentRepo,
  MergeConsentSource,
  MergeConsentStatus,
  MergedByPerson,
  StandingConsent,
} from '../../../contract/index.ts';
import { MERGE_ASK_MINUTES, MergeRequestsState } from '../../../contract/index.ts';
import {
  oneLine,
  OwnerQuestions,
  type QuestionBook,
  type QuestionKind,
  type QuestionWords,
} from '../owner-question/owner-question.ts';
import { readMergeLines } from './phrases.ts';
import type { Lineage } from './grants.ts';

export type MergeSetting = 'ask' | 'always' | 'never';

export interface MergeConsentDeps {
  readonly state: StatePort;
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
  /** Runs `fn` once, `ms` from now (the kernel's clock): what closes an unanswered ask at its deadline. */
  readonly after: (ms: number, fn: () => void) => void;
  /** Who started this ferret: a helper never merges. `unknown` is never read as a lead. */
  readonly lineage: (ferret: string) => Promise<Lineage>;
  /** The ferret's callsign for the owner's question ("Willow wants to merge …"); none: the question says "A ferret". Never rejects. */
  readonly nameOf?: (ferret: string) => Promise<string | undefined>;
  /** Whether the judge passed this head, for the merge card to say so; it gates nothing. Never rejects. */
  readonly reviewProof: (request: GrantRequest) => Promise<ReviewProof>;
  /** Whether the owner's word on the pull request's topic covers this merge now (D18). Never rejects. */
  readonly topicGrant: (request: GrantRequest) => Promise<TopicGrant>;
  /** The sentence when a topic of the pull request says "Ask me first" (or cannot be read); `undefined`: nothing written. Never rejects. */
  readonly topicAsks: (request: GrantRequest) => Promise<string | undefined>;
  /** Whether the Topics plugin is on, asked at each refusal: off, the words name no topic. Absent: on. */
  readonly topicsLive?: () => boolean;
  /** Whether a push overwrites what the branch holds (its old commit is no ancestor of the new one); `undefined` and a failure count as overwriting. */
  readonly overwrites?: (push: PushTarget) => Promise<boolean>;
  /** Atomic durable claim of one yes for one merge or push; absent means one-time consent cannot dispatch. */
  readonly claim?: (identity: string, ask: string) => Promise<boolean>;
  /** Whether that yes was already spent: then the next call asks the owner anew. */
  readonly claimed?: (identity: string, ask: string) => Promise<boolean>;
  /** The machine's one asker, when other questions share it (Asks takes one answer check per plugin). Absent: its own. */
  readonly questions?: OwnerQuestions;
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

/** A push that changes the default branch, as git is about to send it. */
export interface PushTarget {
  readonly project: string;
  readonly account: GitAccountId;
  readonly repo: string;
  readonly ferret: string;
  /** The full ref name (`refs/heads/main`). */
  readonly ref: string;
  /** All zeros: the branch is being made. */
  readonly oldSha: string;
  /** All zeros: the branch is being deleted. */
  readonly newSha: string;
}

/** One yes-or-no for the owner: what it is bound to, the words it is named by, and how long this call waits. */
interface Question {
  readonly identity: string;
  /** The pull request it is about ({@link pullMark}); a push has none. */
  readonly mark?: string;
  readonly project: string;
  readonly where: string;
  readonly raise: RaiseInput;
  readonly waitMs: number;
}

/** Why a merge was refused, in one word for the audit line (`helper` is the point-21 rule). */
export type MergeRefusal = 'never' | 'helper' | 'no-grant' | 'owner' | 'consent' | 'merged';

export type MergeVerdict =
  | { readonly allowed: true; readonly source: MergeConsentSource }
  | { readonly allowed: false; readonly sentence: string; readonly reason?: MergeRefusal };

const FILES = ['CLAUDE.md', 'AGENTS.md'] as const;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/u;
const MAX_FILE_BYTES = 256 * 1024;
const MEMO_MS = 60_000;
const MAX_MEMO = 200;
/** A standing line is looked for at most this often per repository; in between the answer is the last one. */
interface Memo {
  readonly at: number;
  readonly value: { readonly source?: StandingConsent; readonly note?: string };
}

/**
 * A merge's question, and a push's to the default branch. Until the press on one was heard they were raised under `merge:`, and a yes given to such a
 * question did nothing: it must not merge something later, so a question whose key does not start with this one is never read, only replaced.
 */
export const MERGE_QUESTION: QuestionKind = {
  key: MERGE_QUESTION_KEY,
  name: 'merge',
  /** The title every merge question has. */
  title: { search: 'wants to merge', pattern: / wants to merge /u },
  yes: ['Yes', 'yes'],
  no: ['No', 'no'],
  openMs: MERGE_ASK_MINUTES * 60_000,
  late: 'Nobody answered this merge question in time, so it expired. Run the command again to ask a new question.',
};

/** What the ferret is told about its merge, one sentence per outcome. */
const wordsOf = (where: string): QuestionWords => ({
  noAgenda: `Merging ${where} needs the owner's yes, and there is no agenda here to ask on. The owner can merge it on GitHub.`,
  expired: MERGE_QUESTION.late,
  closed: 'The owner closed this merge question. Ask them before trying again.',
  notOwner: 'Only the owner can approve this merge.',
  waiting: ask => waiting(where, ask),
  no: (ask, words) =>
    `The owner said no to merging ${where} (^${ask}). Do not try again unless they say otherwise.${words === undefined ? '' : ` They said: “${words}”`}`,
  unclear: (ask, words) =>
    `The owner gave no plain yes to merging ${where} (^${ask}), so it was not merged. They said: “${words}” Do what they ask, then run the same command again: it asks them anew.`,
});

export class MergeConsent {
  readonly #memo = new Map<string, Memo>();
  readonly #etags = new Map<string, { readonly etag: string; readonly body: unknown }>();
  readonly #questions: OwnerQuestions;
  /** The pull requests known to be merged since this daemon started, with what a ferret that asks about one hears. */
  readonly #merged = new Map<string, string>();

  constructor(private readonly deps: MergeConsentDeps) {
    this.#questions = deps.questions ?? new OwnerQuestions(deps, [MERGE_QUESTION]);
  }

  /** What the project page shows: the setting and the standing consent in force. Raises no question. */
  async status(
    project: string,
    repos: readonly { readonly repo: string; readonly account: GitAccountId | undefined }[],
  ): Promise<MergeConsentStatus> {
    const setting = await this.deps.setting(project);
    if (setting === 'never' || setting === 'always')
      return {
        setting,
        repos: repos.map(({ repo }) => ({ repo, standing: { kind: 'settings', value: setting } })),
      };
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
    const refused = await this.refusal({
      ferret: target.ferret,
      project: target.project,
      where: `${target.repo}#${target.number}`,
    });
    if (refused !== undefined) return refused;
    const grant = await this.deps.topicGrant(target);
    if (grant.granted)
      return { allowed: true, source: { kind: 'topic-grant', tasks: [...grant.tasks], topics: [...grant.topics] } };
    // Nothing the owner wrote asks for his yes: the lead decides.
    const wording = await this.#asksFirst(target);
    if (wording === undefined) return { allowed: true, source: { kind: 'lead' } };
    if (options.standingOnly === true)
      return {
        allowed: false,
        reason: 'no-grant',
        sentence:
          this.deps.topicsLive?.() === false
            ? "Merging through the API needs the owner's yes, and there is none for this. Use `gh pr merge <number>` and the owner will be asked, or ask the owner to merge it."
            : `The owner wants to be asked first (${wording}), so this merge does not go through the API. Use \`gh pr merge <number>\` and the owner will be asked, or ask the owner to merge it.`,
      };
    const where = `${target.repo}#${target.number}`;
    const mark = pullMark(target.repo, target.number);
    const merged = this.#merged.get(mark);
    if (merged !== undefined) return { allowed: false, reason: 'merged', sentence: merged };
    const answer = await this.#ask({
      identity: mergeIdentity(target),
      mark,
      project: target.project,
      where,
      raise: askOf(target, where, await this.#who(target.ferret)),
      waitMs: this.deps.waitMs,
    });
    if ((await this.deps.setting(target.project)) === 'never')
      return { allowed: false, reason: 'never', sentence: 'This project is now set to never let ferrets merge.' };
    // Said with the waiting sentence, so the lead knows what a topic grant still needs.
    return !answer.allowed && answer.sentence.startsWith('Still waiting') && this.deps.topicsLive?.() !== false
      ? {
          ...answer,
          sentence: `${answer.sentence} (Asked because ${wording}. No topic grant covers it: ${grant.why}.)`,
        }
      : answer;
  }

  async #overwrites(push: PushTarget): Promise<boolean> {
    return (await this.deps.overwrites?.(push).catch(() => true)) ?? true;
  }

  /** Why the owner is asked about this merge (the project or a topic says "Ask me first", or it cannot be read), or `undefined`: the lead decides. */
  async #asksFirst(target: MergeTarget): Promise<string | undefined> {
    if ((await this.deps.setting(target.project)) === 'ask') return 'the project says "Ask me first"';
    return await this.deps.topicAsks(target);
  }

  /**
   * Whether this ferret may push straight to the default branch now. There is no pull request, so no topic covers it: the
   * same two refusals, then the owner's yes to this one push, spent by this answer. It never waits: the push is holding a
   * connection to GitHub, so an unanswered question refuses it and the ferret pushes again once he has answered.
   */
  async decidePush(push: PushTarget): Promise<MergeVerdict> {
    const refused = await this.refusal({ ferret: push.ferret, project: push.project });
    if (refused !== undefined) return refused;
    // Nothing written asks for the owner's yes: the lead decides, as for a merge. Deleting the branch is deleting for good, so it asks
    // always, and so does a push that overwrites what the branch holds (its old commit is no ancestor of the new one, or that is not known).
    const deleting = /^0+$/u.test(push.newSha);
    const overwriting = !deleting && (await this.#overwrites(push));
    if (!deleting && !overwriting && (await this.deps.setting(push.project)) !== 'ask')
      return { allowed: true, source: { kind: 'lead' } };
    const branch = push.ref.replace(/^refs\/heads\//u, '');
    const where = `a direct push to ${branch} of ${push.repo}`;
    const identity = pushIdentity(push);
    const answer = await this.#ask({
      identity,
      project: push.project,
      where,
      raise: askOfPush(push, branch, await this.#who(push.ferret), overwriting),
      waitMs: 0,
    });
    if (!answer.allowed || answer.source.kind !== 'owner-yes') return answer;
    if ((await this.deps.claim?.(identity, answer.source.ask)) !== true)
      return {
        allowed: false,
        sentence: "The owner's yes was already used or could not be recorded. Ask again before pushing.",
      };
    const after = await this.refusal({ ferret: push.ferret, project: push.project });
    return after ?? answer;
  }

  /**
   * The two refusals nothing outranks: the project says never, or this ferret is a helper (or cannot be placed). Needs no
   * GitHub read, so the merge gate asks it FIRST, before anything about the pull request is looked up. `project` is
   * `undefined` for a ferret that works in none: only the lineage rule applies then. `where` names the pull request in the
   * hand-over sentence, when the caller knows it yet.
   */
  async refusal(subject: {
    readonly ferret: string;
    readonly project: string | undefined;
    readonly where?: string;
  }): Promise<MergeVerdict | undefined> {
    if (subject.project !== undefined && (await this.deps.setting(subject.project)) === 'never')
      return {
        allowed: false,
        reason: 'never',
        sentence:
          'This project is set to never let ferrets merge. The owner can change it under Merging in the project settings, or merge it themselves.',
      };
    const lineage = await this.deps.lineage(subject.ferret).catch((): Lineage => ({ kind: 'unknown' }));
    if (lineage.kind === 'helper')
      return {
        allowed: false,
        reason: 'helper',
        sentence: `A helper ferret never merges. Hand this pull request to your lead, ${lineage.lead}: \`fy send ${lineage.lead} "${subject.where === undefined ? 'my pull request' : `PR ${subject.where}`} is ready to merge"\`. Only a lead merges.`,
      };
    if (lineage.kind === 'unknown')
      return {
        allowed: false,
        reason: 'helper',
        sentence:
          'Ferretry could not tell yet whether this ferret is a lead (Ferrets may still be starting), so it was not merged. Run the command again in a moment; if it stays so, ask your lead.',
      };
    return undefined;
  }

  /** Whether the judge passed this head, for a card that says so; `undefined` where no rounds run here, no task holds it or none could be read. */
  async reviewed(pull: Omit<MergedByPerson, 'ferret'>): Promise<boolean | undefined> {
    const proof = await this.deps.reviewProof({ ...pull, ferret: '' }).catch(() => undefined);
    if (proof === undefined || proof.passed) return proof?.passed;
    return proof.loopsOff === true || proof.nobody === true || proof.why === UNREAD ? undefined : false;
  }

  /** The person merged it by a press on a card: its open questions close, and each ferret it concerns is told, once. */
  async mergedByPerson(merged: MergedByPerson): Promise<void> {
    await this.#over(merged, 'approved', mergedWords(`${merged.repo}#${String(merged.number)}`));
  }

  /** GitHub says it is merged and no press here did it: its open questions close by themselves, never as a yes of the person. */
  async mergedAtGithub(merged: Omit<MergedByPerson, 'ferret'>): Promise<void> {
    if (this.#merged.has(pullMark(merged.repo, merged.number))) return;
    await this.#over(
      merged,
      'source-gone',
      `${merged.repo}#${String(merged.number)} is merged already. Nothing is left to merge.`,
    );
  }

  async #over(
    { repo, number, headSha, ferret }: MergedByPerson,
    reason: 'approved' | 'source-gone',
    words: string,
  ): Promise<void> {
    const mark = pullMark(repo, number);
    if (this.#merged.size >= MAX_MEMO) this.#merged.clear();
    this.#merged.set(mark, words);
    const asks = this.deps.asks();
    if (asks === undefined) return;
    const told = new Set(ferret === undefined ? [] : [ferret]);
    const open = await asks
      .find({ state: ['open'], keyPrefix: `${MERGE_QUESTION.key}${mark}`, limit: 100 })
      .catch(() => undefined);
    for (const row of open?.rows ?? []) {
      if (row.about.kind === 'ferret') told.add(row.about.ref);
      await asks.close(row.id, { reason }, { requestId: `merge-by-person:${row.id}` }).catch(() => undefined);
    }
    for (const each of told)
      await asks
        .tell?.(each, words, `merged:${mark}${headSha.slice(0, 12)}:${each}`, { hold: true })
        .catch(() => undefined);
  }

  /** The answer check and the deadlines of the questions ({@link OwnerQuestions.attach}). */
  async attach(): Promise<boolean> {
    return await this.#questions.attach();
  }

  /**
   * The LAST look before a send: lineage, the topic grant and then the project setting, all as they are
   * now. The setting is read last and nothing is awaited after it, so the caller sends in the very next step.
   */
  async verify(target: MergeTarget, source: MergeConsentSource): Promise<MergeVerdict> {
    const lineage = await this.deps.lineage(target.ferret).catch((): Lineage => ({ kind: 'unknown' }));
    if (lineage.kind !== 'lead')
      return { allowed: false, reason: 'helper', sentence: 'This ferret is not a lead, so it does not merge.' };
    if (source.kind === 'topic-grant' && !(await this.deps.topicGrant(target)).granted)
      return {
        allowed: false,
        reason: 'no-grant',
        sentence: 'The topic grant no longer covers this pull request; check consent again.',
      };
    if (source.kind === 'lead' && (await this.#asksFirst(target)) !== undefined)
      return {
        allowed: false,
        reason: 'no-grant',
        sentence:
          'The owner now wants to be asked first about this pull request, so it was not merged. Run the merge again to ask.',
      };
    if ((await this.deps.setting(target.project)) === 'never')
      return { allowed: false, reason: 'never', sentence: 'This project is now set to never let ferrets merge.' };
    return { allowed: true, source };
  }

  /** Revalidate and durably spend one approval BEFORE sending, including uncertain delivery. */
  async dispatch(target: MergeTarget, source: MergeConsentSource): Promise<MergeVerdict> {
    // Recheck the topic grant, lineage and settings at the last boundary; nothing earlier authorizes a dispatch.
    const live = await this.decide(target, { standingOnly: source.kind !== 'owner-yes' });
    if (!live.allowed) return live;
    if (source.kind === 'owner-yes') {
      if (live.source.kind !== 'owner-yes' || live.source.ask !== source.ask)
        return { allowed: false, sentence: 'Consent changed; run the merge again to check it.' };
      if ((await this.deps.claim?.(mergeIdentity(target), source.ask)) !== true)
        return {
          allowed: false,
          sentence: "The owner's yes was already used or could not be recorded. Ask again before merging.",
        };
    }
    return live;
  }

  /** The ferret as the question's title names it. */
  async #who(ferret: string): Promise<string> {
    return ferretInTitle(await this.deps.nameOf?.(ferret).catch(() => undefined));
  }

  async #ask(question: Question): Promise<MergeVerdict> {
    const answer = await this.#questions.ask({
      kind: MERGE_QUESTION,
      identity: question.identity,
      ...(question.mark === undefined ? {} : { mark: question.mark }),
      book: this.#bookOf(question.identity),
      raise: question.raise,
      waitMs: question.waitMs,
      words: wordsOf(question.where),
      ended: async () =>
        (question.mark === undefined ? undefined : this.#merged.get(question.mark)) ??
        ((await this.deps.setting(question.project)) === 'never'
          ? 'This project is now set to never let ferrets merge.'
          : undefined),
    });
    return answer.yes
      ? { allowed: true, source: { kind: 'owner-yes', ask: answer.ask } }
      : { allowed: false, sentence: answer.sentence };
  }

  /** The state update serializes creation per requester/PR/head and remembers the current ask across restarts. */
  #bookOf(identity: string): QuestionBook {
    return {
      hold: async next => {
        const slot = await this.deps.state.update(
          MergeRequestsState,
          async current => {
            const ask = await next(current?.ask);
            return ask === current?.ask ? current : { format: 1 as const, ask };
          },
          identity,
        );
        return slot.ok
          ? { ask: slot.value.ask }
          : { refused: 'The merge question could not be recorded, so nothing was merged.' };
      },
      used: async ask => (await this.deps.claimed?.(identity, ask)) === true,
      use: async ask => (await this.deps.claim?.(identity, ask)) === true,
    };
  }

  /** The leave CLAUDE.md or AGENTS.md gives on the default branch, as GitHub has it (memoised for a minute). */
  async #standingLine(account: GitAccountId, repo: string, fresh = false): Promise<Memo['value']> {
    const memoKey = `${account}:${repo}`;
    const hit = this.#memo.get(memoKey);
    if (!fresh && hit !== undefined && this.deps.nowMs() - hit.at < MEMO_MS) return hit.value;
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
    let granted: StandingConsent | undefined;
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

/** What a ferret hears when the person pressed Merge on the card. */
const mergedWords = (where: string): string => `The person merged ${where} themselves. Nothing is left to merge.`;

const waiting = (where: string, ask: string): string =>
  `Still waiting for the owner to say yes to merging ${where} (^${ask}). Run the same command again once they have answered; they have ${MERGE_ASK_MINUTES} minutes.`;

/** The most a question's title says (the owner's rule for a notice). */
const TITLE_CHARS = 50;

/** What comes after "wants to merge": cut at a word so the whole title fits; the full words are in the details. */
const inTitle = (who: string, what: string): string =>
  `${who} wants to merge ${clipAtWord(what, Math.max(12, TITLE_CHARS - who.length - ' wants to merge '.length))}`;

/** What fits after "<who> wants to merge " in a title. */
const roomFor = (who: string): number => Math.max(12, TITLE_CHARS - who.length - ' wants to merge '.length);

/**
 * The pull request as a title holds it: `owner/repo#12` while it fits, then `repo#12`, then the repo's name cut at a word; the
 * number is never cut. The whole `owner/repo#12` is in the second line and the details.
 */
function placeInTitle(repo: string, number: number, room: number): string {
  const tail = `#${String(number)}`;
  const whole = `${repo}${tail}`;
  if (whole.length <= room) return whole;
  const name = repo.slice(repo.lastIndexOf('/') + 1);
  if (name.length + tail.length <= room) return `${name}${tail}`;
  return `${clipAtWord(name, Math.max(1, room - tail.length))}${tail}`;
}

/** The longest the first line of a question says. */
const LINE_CHARS = 160;

/** The first line of a merge question: what is approved, in full where it fits; the pull request's title gives way first. */
function mergeWhy(prTitle: string, where: string): string {
  const tail = ` in ${where}. Only this one merge goes through.`;
  const room = LINE_CHARS - tail.length - 2;
  const quoted = room >= 12 ? `“${clipAtWord(oneLine(prTitle, 300), Math.min(70, room))}”` : '';
  const line = `${quoted}${tail}`.trim();
  return line.length <= LINE_CHARS ? line : clipAtWord(line, LINE_CHARS);
}

function askOf(target: MergeTarget, where: string, who: string): RaiseInput {
  return {
    kind: 'yesno',
    title: `${who} wants to merge ${placeInTitle(target.repo, target.number, roomFor(who))}`,
    // The ask page draws `why` only: the short first line, then the details as points under it.
    why: [
      mergeWhy(target.title, where),
      `- Pull request: ${where}`,
      `- Ferret: \`${target.ferret}\``,
      `- Title: “${oneLine(target.title, 300)}”`,
      `- Commit: \`${target.headSha}\``,
    ].join('\n'),
    recommendation: 'Check the pull request first.',
    urgency: 2,
    about: { kind: 'ferret', ref: target.ferret.slice(0, 128) },
    raisedBy: 'daemon',
  };
}

/** The words of a direct push's question. They keep "wants to merge", which is how a restart finds the open ones again. */
/** The first line of a direct push's question: the branch and the whole repository. */
function pushWhy(repo: string, branch: string, gone: boolean, overwriting: boolean): string {
  const line = overwriting
    ? `No pull request: this replaces what ${branch} of ${repo} holds now, and commits on it may be lost. A yes lets only this one push through.`
    : `No pull request: ${gone ? 'deletes' : 'pushes to'} ${branch} of ${repo}. A yes lets only this one ${gone ? 'deletion' : 'push'} through.`;
  return line.length <= LINE_CHARS ? line : clipAtWord(line, LINE_CHARS);
}

function askOfPush(push: PushTarget, branch: string, who: string, overwriting: boolean): RaiseInput {
  const gone = /^0+$/u.test(push.newSha);
  return {
    kind: 'yesno',
    title: inTitle(who, `by ${gone ? 'deleting' : overwriting ? 'overwriting' : 'pushing to'} ${branch}`),
    // The ask page draws `why` only: the short first line, then the details as points under it.
    why: [
      pushWhy(push.repo, branch, gone, overwriting),
      `- A direct push, with no pull request, in ${push.repo}`,
      `- Ferret: \`${push.ferret}\``,
      `- ${gone ? 'Deletes' : 'Pushes to'} \`${push.ref}\``,
      `- From \`${push.oldSha}\` to \`${push.newSha}\``,
    ].join('\n'),
    recommendation: 'Ask for a pull request unless you expected this push.',
    urgency: 2,
    about: { kind: 'ferret', ref: push.ferret.slice(0, 128) },
    raisedBy: 'daemon',
  };
}
