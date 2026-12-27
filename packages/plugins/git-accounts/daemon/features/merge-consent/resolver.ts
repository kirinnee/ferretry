/**
 * Whether a ferret may merge (owner, Q4; point 21: "only LEAD ferrets merge, never helpers"; D18: the grant is per topic):
 * consent, found in one place, with where it came from.
 *
 * In this order, and each refusal ends it:
 * 1. the project's setting `consent.merge` is `never`: refused;
 * 2. the ferret has a lead (it is a helper): refused, and told to hand the pull request to that lead;
 * 3. the judge has not passed this exact head: refused, whoever would say yes (`lib/merge-grant/review-proof.ts`);
 * 4. the owner let the pull request's TOPIC run on its own (source `topic-grant`; `lib/merge-grant/topic-grant.ts`);
 * 5. else the owner's yes to THIS merge: one agenda question, bound to the pull request and its head commit (`owner-yes`).
 *
 * 3 is proof and 4 and 5 are consent: consent says WHO may allow a merge, and never stands in for the proof.
 *
 * A push straight to the default branch is a merge with no pull request: no task, no topic and no rounds to have passed, so
 * it is 1, 2 and then the owner's yes to THAT push (bound to the branch and the two commits).
 *
 * `consent.merge: always` and a "may merge" line in CLAUDE.md or AGENTS.md ON THE DEFAULT BRANCH (never a file in a
 * ferret's folder, which the ferret can edit) are STANDING consent: shown to the owner, but they allow nothing by
 * themselves. That is a tightening, so it applies at once.
 *
 * Nothing here holds a token: GitHub is read through the account seam. A read that fails is "no standing consent", never a
 * yes, so every doubt falls to the owner's question.
 */
import { randomUUID } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import {
  ANSWER_IN_APP,
  type AnswerInput,
  type AsksApiV2,
  type AskId,
  clipAtWord,
  isDevice,
  MERGE_QUESTION_KEY,
  ferretInTitle,
  type RaiseInput,
} from '@ferretry/core-asks/contract/v2';
import type { GrantRequest, ReviewProof } from '../../lib/merge-grant/review-proof.ts';
import type { TopicGrant } from '../../lib/merge-grant/topic-grant.ts';
import { mergeIdentity, pushIdentity } from './claims.ts';
import type {
  GitAccountId,
  GitApiAnswer,
  GitApiCall,
  MergeConsentRepo,
  MergeConsentSource,
  MergeConsentStatus,
  StandingConsent,
} from '../../../contract/index.ts';
import { MERGE_ASK_MINUTES, MergeRequestsState } from '../../../contract/index.ts';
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
  /** Whether the judge passed what is being merged on this head (D18). Never rejects. */
  readonly reviewProof: (request: GrantRequest) => Promise<ReviewProof>;
  /** Whether the owner's word on the pull request's topic covers this merge now (D18). Never rejects. */
  readonly topicGrant: (request: GrantRequest) => Promise<TopicGrant>;
  /** Whether the Topics plugin is on, asked at each refusal: off, the words name no topic. Absent: on. */
  readonly topicsLive?: () => boolean;
  /** Atomic durable claim of one yes for one merge or push; absent means one-time consent cannot dispatch. */
  readonly claim?: (identity: string, ask: string) => Promise<boolean>;
  /** Whether that yes was already spent: then the next call asks the owner anew. */
  readonly claimed?: (identity: string, ask: string) => Promise<boolean>;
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
  readonly project: string;
  readonly where: string;
  readonly raise: RaiseInput;
  readonly waitMs: number;
}

/** Why a merge was refused, in one word for the audit line (`helper` is the point-21 rule). */
export type MergeRefusal = 'never' | 'helper' | 'unreviewed' | 'no-grant' | 'owner' | 'consent';

export type MergeVerdict =
  | { readonly allowed: true; readonly source: MergeConsentSource }
  | { readonly allowed: false; readonly sentence: string; readonly reason?: MergeRefusal };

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
  readonly value: { readonly source?: StandingConsent; readonly note?: string };
}

const oneLine = (text: string, max: number): string =>
  text
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, max);

/**
 * What the key of every merge question starts with (Asks takes its yes from a paired device alone by it). Until the press on one was heard they were
 * raised as `merge:`, and a yes given to such a question did nothing: it must not merge something later, so a question without this start is
 * never read, only replaced.
 */
const RAISED_AS = MERGE_QUESTION_KEY;

/** The longest part of the owner's words a refusal carries (a whole refusal is at most 1,000 characters). */
const MAX_WORDS = 500;

/** What an answer says about the merge. Only a plain yes is a yes; `nothing` is an answer that says neither (a Done, another option). */
type Said =
  | { readonly kind: 'yes' | 'nothing' }
  | { readonly kind: 'no'; readonly words?: string }
  | { readonly kind: 'words'; readonly words: string };

/**
 * The owner's answer to a merge question. It is raised as a yes-or-no, so a press is `choose` with that very label (`Yes`, or the option's id `yes`);
 * `approve` and `reject` say the same. WORDS BESIDE A YES are no yes: they may hold a condition ("yes, but first …"), and a condition must not be lost.
 */
function saidBy(answer: Pick<AnswerInput, 'effect' | 'choice' | 'text'>): Said {
  const { effect, choice, text } = answer;
  // Blanks alone are no words.
  const words = clipAtWord(oneLine(text ?? '', 2 * MAX_WORDS), MAX_WORDS) || undefined;
  if (effect === 'reject' || (effect === 'choose' && (choice === 'No' || choice === 'no')))
    return { kind: 'no', ...(words === undefined ? {} : { words }) };
  if (words !== undefined) return { kind: 'words', words };
  return {
    kind: effect === 'approve' || (effect === 'choose' && (choice === 'Yes' || choice === 'yes')) ? 'yes' : 'nothing',
  };
}

const isOwner = (by: string): boolean => by === 'host' || by.startsWith('device:');
const EXPIRED = 'This merge question expired. Run the command again to ask a new question.';
/** The title every merge question has: how a restart finds the open ones again. */
const ASK_TITLE = / wants to merge /u;

export class MergeConsent {
  readonly #memo = new Map<string, Memo>();
  readonly #etags = new Map<string, { readonly etag: string; readonly body: unknown }>();
  /** Asks with a deadline timer running in this process. */
  readonly #armed = new Set<string>();
  /** The agenda handles this consent has registered its answer check on. */
  readonly #attached = new WeakSet<object>();

  constructor(private readonly deps: MergeConsentDeps) {}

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
    // Before anyone is asked: the owner is never asked about a commit his yes could not merge.
    const unreviewed = await this.#unreviewed(target);
    if (unreviewed !== undefined) return unreviewed;
    const grant = await this.deps.topicGrant(target);
    if (grant.granted)
      return { allowed: true, source: { kind: 'topic-grant', tasks: [...grant.tasks], topics: [...grant.topics] } };
    if (options.standingOnly === true)
      return {
        allowed: false,
        reason: 'no-grant',
        sentence:
          this.deps.topicsLive?.() === false
            ? "Merging through the API needs the owner's yes, and there is none for this. Use `gh pr merge <number>` and the owner will be asked, or ask the owner to merge it."
            : `Merging through the API needs the owner's topic grant, and it does not cover this: ${grant.why}. Use \`gh pr merge <number>\` and the owner will be asked, or ask the owner to merge it.`,
      };
    const where = `${target.repo}#${target.number}`;
    const answer = await this.#ask({
      identity: mergeIdentity(target),
      project: target.project,
      where,
      raise: askOf(target, where, await this.#who(target.ferret)),
      waitMs: this.deps.waitMs,
    });
    if ((await this.deps.setting(target.project)) === 'never')
      return { allowed: false, reason: 'never', sentence: 'This project is now set to never let ferrets merge.' };
    // Said with the waiting sentence, so the lead knows what a topic grant still needs.
    return !answer.allowed && answer.sentence.startsWith('Still waiting') && this.deps.topicsLive?.() !== false
      ? { ...answer, sentence: `${answer.sentence} (No topic grant covers it: ${grant.why}.)` }
      : answer;
  }

  /**
   * Whether this ferret may push straight to the default branch now. There is no pull request, so no topic covers it: the
   * same two refusals, then the owner's yes to this one push, spent by this answer. It never waits: the push is holding a
   * connection to GitHub, so an unanswered question refuses it and the ferret pushes again once he has answered.
   */
  async decidePush(push: PushTarget): Promise<MergeVerdict> {
    const refused = await this.refusal({ ferret: push.ferret, project: push.project });
    if (refused !== undefined) return refused;
    const branch = push.ref.replace(/^refs\/heads\//u, '');
    const where = `a direct push to ${branch} of ${push.repo}`;
    const identity = pushIdentity(push);
    const answer = await this.#ask({
      identity,
      project: push.project,
      where,
      raise: askOfPush(push, branch, await this.#who(push.ferret)),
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
          'Ferretry could not tell whether this ferret is a lead, so it was not merged. Ask your lead to merge it, or the owner.',
      };
    return undefined;
  }

  /**
   * Takes the deadline into the ask's own life, so it does not depend on anybody running the command again:
   * - a timer closes each merge question at its deadline (30 minutes from when it was raised), with no second command;
   * - an answer that arrives after the deadline is refused where it is given, so the owner is told instead of approving
   *   something that does nothing;
   * - after a restart, the questions still open are found again and given their timers.
   * Safe to call as often as you like; it does nothing the second time for the same agenda.
   */
  async attach(): Promise<boolean> {
    const asks = this.deps.asks();
    if (asks === undefined) return false;
    if (this.#attached.has(asks)) return true;
    this.#attached.add(asks);
    asks.registerSource({
      apply: async answer => {
        const row = await asks.show(answer.ask);
        const age = row === undefined ? 0 : this.deps.nowMs() - Date.parse(row.at);
        if (row === undefined || (Number.isFinite(age) && age < WINDOW_MS)) return 'applied';
        // Closing waits for the answer call to finish: the store is mid-answer right now.
        this.deps.after(0, () => void this.#expire(asks, row.id));
        return { refused: EXPIRED };
      },
    });
    try {
      const open = await asks.find({ state: ['open'], search: 'wants to merge', limit: 100 });
      for (const row of open.rows)
        if (ASK_TITLE.test(row.title) && (row.raiser === undefined || row.raiser === 'git-accounts'))
          this.#arm(asks, row.id, Date.parse(row.at));
    } catch {
      // The scan is a courtesy; every ask is armed when it is raised, and an answer is checked either way.
    }
    return true;
  }

  #arm(asks: AsksApiV2, id: string, raisedAt: number): void {
    if (this.#armed.has(id) || !Number.isFinite(raisedAt)) return;
    this.#armed.add(id);
    this.deps.after(Math.max(0, raisedAt + WINDOW_MS - this.deps.nowMs()), () => void this.#expire(asks, id));
  }

  /** The timer: closes the ask when it is still open at its deadline. A clock that fired early arms it again. */
  async #expire(asks: AsksApiV2, id: string): Promise<void> {
    this.#armed.delete(id);
    try {
      const row = await asks.show(id as AskId);
      if (row === undefined || row.state !== 'open') return;
      const left = Date.parse(row.at) + WINDOW_MS - this.deps.nowMs();
      if (left > 0) return this.#arm(asks, id, Date.parse(row.at));
      await asks.close(row.id, { reason: 'expired' }, { requestId: `merge-expired:${row.id}` });
    } catch {
      // A close that failed is tried again when the question is next looked at; it is never answerable late (see attach).
    }
  }

  /**
   * The LAST look before a send: lineage, the judge's pass, the topic grant and then the project setting, all as they are
   * now. The setting is read last and nothing is awaited after it, so the caller sends in the very next step.
   */
  async verify(target: MergeTarget, source: MergeConsentSource): Promise<MergeVerdict> {
    const lineage = await this.deps.lineage(target.ferret).catch((): Lineage => ({ kind: 'unknown' }));
    if (lineage.kind !== 'lead')
      return { allowed: false, reason: 'helper', sentence: 'This ferret is not a lead, so it does not merge.' };
    const unreviewed = await this.#unreviewed(target);
    if (unreviewed !== undefined) return unreviewed;
    if (source.kind === 'topic-grant' && !(await this.deps.topicGrant(target)).granted)
      return {
        allowed: false,
        reason: 'no-grant',
        sentence: 'The topic grant no longer covers this pull request; check consent again.',
      };
    if ((await this.deps.setting(target.project)) === 'never')
      return { allowed: false, reason: 'never', sentence: 'This project is now set to never let ferrets merge.' };
    return { allowed: true, source };
  }

  /** The refusal when the judge has not passed this head, or `undefined` when it has. */
  async #unreviewed(target: MergeTarget): Promise<MergeVerdict | undefined> {
    const proof = await this.deps.reviewProof(target);
    if (proof.passed) return undefined;
    return {
      allowed: false,
      reason: 'unreviewed',
      sentence:
        proof.loopsOff === true
          ? `No ferret merges this pull request: ${proof.why}. Ask the owner to merge it on GitHub.`
          : `The judge has not passed this commit, so no ferret merges it, whoever says yes: ${proof.why}. Run the rounds on this head, or ask the owner to merge it on GitHub.`,
    };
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
    await this.attach();
    const asks = this.deps.asks();
    const { where } = question;
    if (asks === undefined)
      return {
        allowed: false,
        sentence: `Merging ${where} needs the owner's yes, and there is no agenda here to ask on. The owner can merge it on GitHub.`,
      };
    // The state update serializes creation per requester/PR/head and remembers the current ask across restarts.
    const slot = await this.deps.state.update(
      MergeRequestsState,
      async current => {
        const row = current === undefined ? undefined : await asks.show(current.ask as AskId);
        // A yes already spent buys nothing more (the send may have failed): he is asked again.
        const spent = row !== undefined && (await this.deps.claimed?.(question.identity, row.id)) === true;
        if (row !== undefined && row.raiseKey?.startsWith(RAISED_AS) !== true) {
          // Asked before a press was heard ({@link RAISED_AS}): whatever lies on it lets nothing through, he is asked anew.
          if (row.state === 'open')
            await asks.close(row.id, { reason: 'superseded' }, { requestId: `merge-superseded:${row.id}` });
        } else if (row !== undefined && !spent) {
          const age = this.deps.nowMs() - Date.parse(row.at);
          if (Number.isFinite(age) && age < WINDOW_MS) return current!;
          if (row.state === 'open')
            await asks.close(row.id, { reason: 'expired' }, { requestId: `merge-expired:${row.id}` });
        }
        const id = `${RAISED_AS}${question.identity}:${randomUUID()}`;
        const ask = await asks.raise(question.raise, { requestId: id, raiseKey: id });
        return { format: 1 as const, ask: String(ask) };
      },
      question.identity,
    );
    if (!slot.ok)
      return { allowed: false, sentence: 'The merge question could not be recorded, so nothing was merged.' };
    const raised = slot.value.ask;
    // The deadline timer: the question closes itself 30 minutes after it was raised, whoever is or is not asking again.
    const created = await asks.show(raised as AskId).catch(() => undefined);
    if (created !== undefined) this.#arm(asks, created.id, Date.parse(created.at));
    const asked = async (): Promise<MergeVerdict | undefined> => {
      const row = await asks.show(raised as AskId);
      if (row !== undefined) {
        const age = this.deps.nowMs() - Date.parse(row.at);
        if (!Number.isFinite(age) || age >= WINDOW_MS) {
          if (row.state === 'open')
            await asks.close(row.id, { reason: 'expired' }, { requestId: `merge-expired:${row.id}` });
          return { allowed: false, sentence: EXPIRED };
        }
        if (row.state === 'dismissed' || row.state === 'archived')
          return { allowed: false, sentence: 'The owner closed this merge question. Ask them before trying again.' };
        // The answer that CLOSED the question is its last: a question asked back leaves it open and comes before.
        const answer = (await asks.answers({ ask: row.id as AskId })).rows.at(-1);
        if (answer !== undefined && row.state !== 'open') {
          if (!isOwner(answer.by)) return { allowed: false, sentence: 'Only the owner can approve this merge.' };
          const said = saidBy(answer.answer);
          // Asks already refuses a yes that is no paired device's; said once more where it is read.
          if (said.kind === 'yes' && !isDevice(answer.by))
            return { allowed: false, sentence: `${ANSWER_IN_APP} (^${row.id})` };
          if (said.kind === 'yes') return { allowed: true, source: { kind: 'owner-yes', ask: row.id } };
          if (said.kind === 'no')
            return {
              allowed: false,
              sentence: `The owner said no to merging ${where} (^${row.id}). Do not try again unless they say otherwise.${said.words === undefined ? '' : ` They said: “${said.words}”`}`,
            };
          if (said.kind === 'words') {
            // Told once: the question is spent by it, so the next try asks the owner anew.
            await this.deps.claim?.(question.identity, row.id);
            return {
              allowed: false,
              sentence: `The owner gave no plain yes to merging ${where} (^${row.id}), so it was not merged. They said: “${said.words}” Do what they ask, then run the same command again: it asks them anew.`,
            };
          }
        }
        if (row.state === 'open') return { allowed: false, sentence: waiting(where, row.id) };
      }
      return undefined;
    };
    const first = await asked();
    if (first !== undefined && (first.allowed || !first.sentence.startsWith('Still waiting'))) return first;
    // A short wait, so a ferret that asked and an owner who is looking agree in one call; otherwise the ferret runs it again.
    for (let waited = 0; waited < question.waitMs; waited += POLL_MS) {
      await this.deps.sleep(Math.min(POLL_MS, question.waitMs - waited));
      if ((await this.deps.setting(question.project)) === 'never')
        return { allowed: false, sentence: 'This project is now set to never let ferrets merge.' };
      const verdict = await asked();
      if (verdict !== undefined && (verdict.allowed || !verdict.sentence.startsWith('Still waiting'))) return verdict;
    }
    return { allowed: false, sentence: waiting(where, raised) };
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
  const tail = ` in ${where}. Yes lets only this one merge through.`;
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
function pushWhy(repo: string, branch: string, gone: boolean): string {
  const line = `No pull request: ${gone ? 'deletes' : 'pushes to'} ${branch} of ${repo}. Yes lets only this one ${gone ? 'deletion' : 'push'} through.`;
  return line.length <= LINE_CHARS ? line : clipAtWord(line, LINE_CHARS);
}

function askOfPush(push: PushTarget, branch: string, who: string): RaiseInput {
  const gone = /^0+$/u.test(push.newSha);
  return {
    kind: 'yesno',
    title: inTitle(who, `by ${gone ? 'deleting' : 'pushing to'} ${branch}`),
    // The ask page draws `why` only: the short first line, then the details as points under it.
    why: [
      pushWhy(push.repo, branch, gone),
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
