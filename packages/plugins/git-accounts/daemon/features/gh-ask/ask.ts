/**
 * THE QUESTION AT "ASK ME" (docs/secrets.md): a ferret's command that stands at Ask me is planned (`plan.ts`), shown to the person whole, and
 * goes through once when they say yes on a paired device. What is shown, what the yes is bound to and what is sent are the same list.
 *
 * Who may run what is not decided here: the runner asks this only after every refusal of today, and runs all of them again before the send.
 */
import {
  type AskFull,
  type AsksApiV2,
  type AskId,
  clipAtWord,
  ferretInTitle,
  GH_FINAL_QUESTION_KEY,
  GH_QUESTION_KEY,
  MAX_WHY,
  type RaiseInput,
} from '@ferretry/core-asks/contract/v2';
import type { FerretChangedPayload } from '@ferretry/core-ferrets/contract';
import {
  type GhRow,
  GH_ASK_HOURS,
  GH_ROWS,
  GH_YES_MINUTES,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
  type GitRunPass,
  MAX_OPEN_GH_ASKS,
} from '../../../contract/index.ts';
import { commandFlags } from '../../lib/gh-flags.ts';
import type { OwnerQuestions, QuestionBook, QuestionKind, QuestionWords } from '../owner-question/owner-question.ts';
import { type AskBook, hashOf } from './book.ts';
import type { AskPasses } from './passes.ts';
import { type Plan, planOf } from './plan.ts';
import { code, commandText } from './text.ts';

export const GH_QUESTION: QuestionKind = {
  key: GH_QUESTION_KEY,
  name: 'gh-ask',
  yes: ['Allow once'],
  no: ['No'],
  openMs: GH_ASK_HOURS * 3_600_000,
  answerMs: GH_YES_MINUTES * 60_000,
  tells: true,
  late: 'This question expired. The ferret asks again when it still needs it.',
};

/** One command as the runner settled it: who asks, as which account, and the command with its repository named. */
export interface AskedCommand {
  readonly ferret: string;
  readonly project: string;
  readonly account: { readonly id: GitAccountId; readonly login: string };
  /** The one repository it names. */
  readonly repo: string;
  readonly argv: readonly string[];
  readonly rows: readonly GhRow[];
}

/** A yes, for the send that follows. */
export interface Allowed {
  readonly identity: string;
  readonly ask: string;
}

export interface GhAskDeps {
  readonly questions: OwnerQuestions;
  readonly book: AskBook;
  readonly passes: AskPasses;
  readonly asks: () => AsksApiV2 | undefined;
  readonly api: (account: GitAccountId, call: GitApiCall) => Promise<GitApiAnswer>;
  /** The ferret's callsign; none: the question says "A ferret". */
  readonly nameOf: (ferret: string) => Promise<string | undefined>;
  readonly nowMs: () => number;
  readonly waitMs: number;
}

const TITLE_CHARS = 50;
const LINE_CHARS = 160;
const TAB = 'Exact command';
const CHANGED =
  'What this command would change is not what the person was shown any more, so their yes does not count for it. Run the same command again: it asks them anew.';
const USED =
  "The person's yes was already used, or could not be written down. Run the same command again: it asks them anew.";
const NUMBER = /^\^?(A[1-9][0-9]*)$/u;

export class GhAsk {
  /** Questions whose answer a waiting command was told itself: the ferret is not told a second time. */
  readonly #heard = new Set<string>();

  constructor(private readonly deps: GhAskDeps) {}

  /** The person's answer to this command: raises the question the first time and waits a moment on it. */
  async decide(command: AskedCommand): Promise<{ readonly allowed: Allowed } | { readonly refused: string }> {
    const plan = await this.#plan(command);
    if ('refused' in plan) return plan;
    const raise = await this.#words(command, plan);
    if (raise === undefined)
      return {
        refused: 'Refused: this command is too long to be shown to the person whole, and it is never shown in part.',
      };
    const identity = this.#identity(command, plan);
    const answer = await this.deps.questions.ask({
      kind: GH_QUESTION,
      identity,
      book: this.#bookOf(command, identity),
      ...(plan.final === true ? { mark: GH_FINAL_QUESTION_KEY.slice(GH_QUESTION_KEY.length) } : {}),
      raise,
      waitMs: this.deps.waitMs,
      words: wordsOf(command),
    });
    if (answer.yes) {
      this.#heard.add(answer.ask);
      return { allowed: { identity, ask: answer.ask } };
    }
    if (answer.waiting !== true && answer.ask !== undefined) this.#heard.add(answer.ask);
    return { refused: answer.sentence };
  }

  /**
   * Right before the send: the command is planned again, must be what was allowed, and the yes is written down as used. The pass opens the
   * rows for that very command, once; the seam reads the rows a last time.
   */
  async spend(
    command: AskedCommand,
    allowed: Allowed,
  ): Promise<{ readonly pass: GitRunPass; readonly argv: readonly string[] } | { readonly refused: string }> {
    const plan = await this.#plan(command);
    if ('refused' in plan) return plan;
    if (this.#identity(command, plan) !== allowed.identity) return { refused: CHANGED };
    if (!(await this.#bookOf(command, allowed.identity).use(allowed.ask))) return { refused: USED };
    return { argv: plan.argv, pass: this.deps.passes.make(command.account.id, plan.argv, command.rows) };
  }

  /** `gh ask`: the ferret's open questions; `gh ask back A12`: takes one back. Only its own, by the file that holds them. */
  async own(ferret: string, words: readonly string[]): Promise<string> {
    const asks = this.deps.asks();
    const entries = await this.deps.book.of(ferret);
    if (words.length === 0) {
      const open: string[] = [];
      for (const entry of entries) {
        const row = await asks?.show(entry.ask as AskId);
        if (row?.state === 'open') open.push(`^${row.id}  ${row.title}`);
      }
      return open.length === 0
        ? 'You have no open question about a gh command.\n'
        : `${open.join('\n')}\nTake one back with: gh ask back <number>\n`;
    }
    const ask = words[0] === 'back' && words.length === 2 ? NUMBER.exec(words[1] as string)?.[1] : undefined;
    if (ask === undefined) return 'Use: gh ask (your open questions), or gh ask back <number>.\n';
    if (!entries.some(entry => entry.ask === ask)) return `^${ask} is no question of yours about a gh command.\n`;
    await this.#close(ask, 'withdrawn');
    await this.deps.book.change(ferret, all => all.filter(entry => entry.ask !== ask));
    return `^${ask} is taken back.\n`;
  }

  /** What Ferrets says of a ferret. One that is replaced (a restart, another login) goes on, and so do its questions. */
  changed({ ferret, change, replacing }: Pick<FerretChangedPayload, 'ferret' | 'change' | 'replacing'>): void {
    if (['stopped', 'archived', 'removed'].includes(change) && replacing !== true)
      void this.ended(ferret).catch(() => undefined);
  }

  /** The ferret ended: nobody would use a yes any more, so its questions close. */
  async ended(ferret: string): Promise<void> {
    const entries = await this.deps.book.of(ferret);
    if (entries.length === 0) return;
    for (const entry of entries) await this.#close(entry.ask, 'source-gone');
    await this.deps.book.forget(ferret);
  }

  /** The person answered while no command waited: the ferret is told once, and runs its command again itself. */
  async tell(row: AskFull): Promise<void> {
    if (this.#heard.delete(row.id) || row.about.kind !== 'ferret') return;
    const ferret = row.about.ref;
    const entry = (await this.deps.book.of(ferret)).find(each => each.ask === row.id);
    if (entry === undefined || entry.used) return;
    const said = await this.deps.questions.said(GH_QUESTION, row.id);
    const about = `your question ^${row.id} (${row.title})`;
    const text =
      said?.kind === 'yes'
        ? `The person allowed it once: ${about}. Run the same command again within ${GH_YES_MINUTES} minutes.`
        : said?.kind === 'no'
          ? `The person said no to ${about}. Do not try again unless they say otherwise.${said.words === undefined ? '' : ` They said: “${said.words}”`}`
          : said?.kind === 'words'
            ? `The person gave no plain yes to ${about}. They said: “${said.words}” Do what they ask, then run the command again: it asks them anew.`
            : undefined;
    if (text !== undefined) await this.deps.asks()?.tell?.(ferret, text, `gh-ask-${row.id}`);
  }

  async #close(ask: string, reason: 'withdrawn' | 'source-gone' | 'superseded'): Promise<void> {
    const asks = this.deps.asks();
    const row = await asks?.show(ask as AskId);
    if (row?.state === 'open') await asks?.close(row.id, { reason }, { requestId: `gh-ask-${reason}:${row.id}` });
  }

  async #plan(command: AskedCommand) {
    return await planOf(command.argv, async path => {
      const { status, body } = await this.deps.api(command.account.id, {
        method: 'GET',
        path: `/repos/${command.repo}${path}`,
      });
      return { status, body };
    });
  }

  /** What a yes is bound to: who, where, the final command as a list, and what GitHub had. */
  #identity(command: AskedCommand, plan: Plan): string {
    return hashOf(['gh', command.ferret, command.project, command.account.id, command.repo, plan.argv, plan.seen]);
  }

  #bookOf(command: AskedCommand, identity: string): QuestionBook {
    const act = hashOf(['gh-act', command.ferret, command.project, command.account.id, command.argv]);
    const { book } = this.deps;
    let full: string | undefined;
    return {
      hold: async next => {
        let ask: string | undefined;
        const written = await book.change(command.ferret, async all => {
          const mine = all.find(entry => entry.act === act);
          // The same command about something else than before: the old question can let nothing through any more.
          if (mine !== undefined && mine.identity !== identity) await this.#close(mine.ask, 'superseded');
          const others = all.filter(entry => entry !== mine);
          full = await this.#full(others.map(entry => entry.ask));
          const same = mine?.identity === identity ? mine : undefined;
          ask = await next(same?.ask);
          if (same?.ask === ask) return all;
          return [...others, { act, identity, ask, at: this.deps.nowMs(), used: false }];
        });
        if (written !== undefined && ask !== undefined) return { ask };
        // A question nobody wrote down could let nothing through: it does not stay on the agenda.
        if (ask !== undefined) await this.#close(ask, 'withdrawn');
        return { refused: 'The question could not be written down, so nothing was done. Try again in a moment.' };
      },
      full: () => full,
      used: async ask => (await book.of(command.ferret)).some(entry => entry.ask === ask && entry.used),
      use: async ask => {
        let won = false;
        const written = await book.change(command.ferret, all => {
          const entry = all.find(each => each.ask === ask && each.identity === identity && !each.used);
          won = entry !== undefined;
          return entry === undefined ? all : all.map(each => (each === entry ? { ...each, used: true } : each));
        });
        return won && written !== undefined;
      },
    };
  }

  /** The sentence when as many questions of this ferret are open as may be. */
  async #full(others: readonly string[]): Promise<string | undefined> {
    const asks = this.deps.asks();
    const open: string[] = [];
    for (const ask of others) if ((await asks?.show(ask as AskId))?.state === 'open') open.push(`^${ask}`);
    return open.length < MAX_OPEN_GH_ASKS
      ? undefined
      : `You already have ${open.length} open questions about gh commands (${open.join(', ')}). Wait for an answer, or take one back with: gh ask back <number>.`;
  }

  /** The question, or `undefined` when it cannot be shown whole. The daemon's own lines come first; everything of the ferret's is code. */
  async #words(command: AskedCommand, plan: Plan): Promise<RaiseInput | undefined> {
    const who = ferretInTitle(await this.deps.nameOf(command.ferret).catch(() => undefined));
    const { argv, account, repo } = { ...command, argv: plan.argv };
    const known = commandFlags(`${argv[0]} ${argv[1]}`);
    const text = commandText(argv, flag => known?.value.has(flag) === true);
    const row = command.rows.map(each => GH_ROWS[each].name).join(', ');
    const facts = [
      ...(plan.first === undefined ? [] : [`**${plan.first}**\n`]),
      clipAtWord(
        `Allow once lets only this one command through, within ${GH_YES_MINUTES} minutes. “No” lets nothing through.`,
        LINE_CHARS,
      ),
      `- Repository: ${code(repo)}`,
      `- As the account: ${code(`@${account.login}`)}`,
      ...plan.facts,
      `- Ferret: ${code(command.ferret)}`,
      `- Stands at Ask me: ${row}`,
    ].join('\n');
    const whole = `${facts}\n\n${text}`;
    const inside = whole.length <= MAX_WHY;
    const input: RaiseInput = {
      kind: 'choice',
      title: clipAtWord(`${who} wants to ${plan.deed}`, TITLE_CHARS),
      why: inside ? whole : `${facts}\n- **The command is long. It stands whole under “${TAB}”.**`,
      ...(inside ? {} : { tabs: [{ name: TAB, body: text }] }),
      options: [{ label: 'Allow once' }, { label: 'No' }],
      urgency: 2,
      about: { kind: 'ferret', ref: command.ferret },
      raisedBy: 'daemon',
    };
    return input.why.length > MAX_WHY || text.length > MAX_TEXT ? undefined : input;
  }
}

/** What the tabs of one item hold together at most (Asks' own bound), with room for its bookkeeping. */
const MAX_TEXT = 190_000;

const wordsOf = (command: AskedCommand): QuestionWords => {
  const what = `gh ${command.argv[0]} ${command.argv[1]}`;
  return {
    noAgenda: `"${what}" needs the person's yes, and there is no agenda here to ask on. They can do it on GitHub.`,
    expired: 'That question expired. Run the command again to ask anew.',
    closed: 'The person closed this question without an answer. Ask them before trying again.',
    notOwner: 'Only the person can allow this.',
    waiting: ask =>
      `Still waiting for the person to allow "${what}" (^${ask}). It stays open for up to ${GH_ASK_HOURS} hours, and you are told here when they answer: then run the same command again. To take it back: gh ask back ${ask}.`,
    no: (ask, words) =>
      `The person said no to "${what}" (^${ask}). Do not try again unless they say otherwise.${words === undefined ? '' : ` They said: “${words}”`}`,
    unclear: (ask, words) =>
      `The person gave no plain yes to "${what}" (^${ask}), so nothing was done. They said: “${words}” Do what they ask, then run the same command again: it asks them anew.`,
  };
};
