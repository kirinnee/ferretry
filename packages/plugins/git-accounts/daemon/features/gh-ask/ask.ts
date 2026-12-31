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
import type { AuditActor } from '@ferretry/core-gate/contract';
import {
  askedRows,
  ASKING_ROWS,
  type GhLeave,
  type GhRow,
  type GhRules,
  GH_ASK_HOURS,
  GH_ROWS,
  GH_YES_MINUTES,
  type GitAccountId,
  type GitApiAnswer,
  type GitApiCall,
  type GitRunPass,
  MAX_OPEN_GH_ASKS,
} from '../../../contract/index.ts';
import { zonedWords } from '@ferretry/std';
import { commandFlags } from '../../lib/gh-flags.ts';
import type { OwnerQuestions, QuestionBook, QuestionKind, QuestionWords } from '../owner-question/owner-question.ts';
import { type AskBook, type Entry, hashOf } from './book.ts';
import {
  askedMark,
  endOf,
  FOR_HOUR,
  FOR_TODAY,
  leaveFor,
  leaveKey,
  leaveLines,
  leaveScope,
  longButtons,
} from './leave.ts';
import type { AskPasses } from './passes.ts';
import { type Plan, planOf } from './plan.ts';
import { type ReadRepository, Refused, UNREADABLE } from './reader.ts';
import { code, commandText } from './text.ts';

export const GH_QUESTION: QuestionKind = {
  key: GH_QUESTION_KEY,
  name: 'gh-ask',
  yes: ['Allow once', FOR_HOUR, FOR_TODAY],
  no: ['No'],
  openMs: GH_ASK_HOURS * 3_600_000,
  answerMs: GH_YES_MINUTES * 60_000,
  tells: true,
  late: 'Nobody answered this question in time, so it expired. The ferret asks again when it still needs it.',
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
  /** It is a yes that lasts (`leave.ts`): nothing is used up, and right before the send it must still stand. */
  readonly lasting?: true;
}

/** A yes that lasts, as it stands now. */
export interface Standing {
  readonly ask: string;
  readonly ferret: string;
  readonly leave: GhLeave;
  readonly choice: string;
  readonly by: string;
  readonly at: number;
  readonly until: number;
}

export interface GhAskDeps {
  readonly questions: OwnerQuestions;
  readonly book: AskBook;
  readonly passes: AskPasses;
  readonly asks: () => AsksApiV2 | undefined;
  readonly api: (account: GitAccountId, call: GitApiCall) => Promise<GitApiAnswer>;
  /** The ferret's callsign; none: the question says "A ferret". */
  readonly nameOf: (ferret: string) => Promise<string | undefined>;
  /** Whether this device (`device:…`) is paired now. */
  readonly paired: (by: string) => Promise<boolean>;
  readonly midnight: (ms: number) => number;
  /** A line of the security log: a yes that lasts was given or taken back. */
  readonly log: (what: 'given' | 'taken-back', standing: Standing, actor: AuditActor) => Promise<void>;
  readonly nowMs: () => number;
  readonly waitMs: number;
}

const TITLE_CHARS = 50;
const TAB = 'Exact command';
const MORE = 'More about this';
const CHANGED =
  'What this command would change is not what the person was shown any more, so their yes does not count for it. Run the same command again: it asks them anew.';
const USED =
  "The person's yes was already used, or could not be written down. Run the same command again: it asks them anew.";
const NOT_WRITTEN = 'it could not be written down. Try again.';
const NO_AGENDA = 'the agenda is off or still starting. Try again.';
const ENDED =
  'The time the person allowed this for is over, or it was taken back. Run the same command again: it asks them anew.';
const NUMBER = /^\^?(A[1-9][0-9]*)$/u;

export class GhAsk {
  /** Questions whose answer a waiting command was told itself: the ferret is not told a second time. */
  readonly #heard = new Set<string>();
  /** When a row last left Ask me: a yes that lasts and is older ended for good, also when the row comes back. */
  readonly #left = new Map<GhRow, number>();
  /** The long yeses that were taken back, until each would have ended: none of them counts again. */
  readonly #back = new Map<string, number>();

  constructor(private readonly deps: GhAskDeps) {}

  /** The person's answer to this command: raises the question the first time and waits a moment on it. */
  async decide(
    command: AskedCommand,
  ): Promise<{ readonly allowed: Allowed } | { readonly refused: string; readonly unasked?: true }> {
    const plan = await this.#plan(command);
    if ('refused' in plan) return plan;
    const leave = await this.#leave(command, plan);
    if (leave !== undefined && 'refused' in leave) return leave;
    const standing = leave === undefined ? undefined : await this.#standing(command.ferret, leave);
    if (standing !== undefined)
      return { allowed: { identity: this.#identity(command, plan), ask: standing.ask, lasting: true } };
    const raise = await this.#words(command, plan, leave);
    if (raise === undefined)
      return {
        refused: 'Refused: this command is too long to be shown to the person whole, and it is never shown in part.',
        unasked: true,
      };
    const identity = this.#identity(command, plan);
    const answer = await this.deps.questions.ask({
      kind: GH_QUESTION,
      identity,
      book: this.#bookOf(command, identity, leave),
      ...(leave !== undefined
        ? { mark: askedMark(command.ferret, leave, this.deps.midnight(this.deps.nowMs())) }
        : plan.final === true
          ? { mark: GH_FINAL_QUESTION_KEY.slice(GH_QUESTION_KEY.length) }
          : {}),
      raise,
      waitMs: this.deps.waitMs,
      words: wordsOf(command),
    });
    if (answer.yes) {
      this.#heard.add(answer.ask);
      await this.#log(command.ferret, answer.ask);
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
    if (allowed.lasting === true) {
      // Not what is shown (nothing was), but the same question once more: this ferret, here, now, and may it still.
      const leave = await this.#leave(command, plan);
      if (leave !== undefined && 'refused' in leave) return leave;
      if (leave === undefined || (await this.#standing(command.ferret, leave)) === undefined) return { refused: ENDED };
    } else {
      if (this.#identity(command, plan) !== allowed.identity) return { refused: CHANGED };
      if (!(await this.#bookOf(command, allowed.identity).use(allowed.ask))) return { refused: USED };
    }
    return { argv: plan.argv, pass: this.deps.passes.make(command.account.id, plan.argv, command.rows) };
  }

  /** The owner let one refused command through on the card its ferret asked for (docs/bypass.md): its rows open for that very run. */
  letThrough(account: GitAccountId, argv: readonly string[], rows: readonly GhRow[]): GitRunPass {
    return this.deps.passes.make(account, argv, rows);
  }

  /** What a long yes to this command would open; `undefined`: it is asked every time. */
  async #leave(command: AskedCommand, plan: Plan): Promise<GhLeave | undefined | { readonly refused: string }> {
    if (plan.final === true) return undefined;
    try {
      return await leaveFor(command, this.#read(command));
    } catch (error) {
      return { refused: error instanceof Refused ? error.message : UNREADABLE };
    }
  }

  /** The yes that lets this through now, if one stands. */
  async #standing(ferret: string, leave: GhLeave): Promise<Standing | undefined> {
    const key = leaveKey(ferret, leave);
    for (const entry of await this.deps.book.of(ferret)) {
      if (entry.leave === undefined || leaveKey(ferret, entry.leave) !== key) continue;
      const standing = await this.#stands(ferret, entry);
      if (standing === undefined) continue;
      if (entry.logged !== true) await this.#log(ferret, entry.ask);
      return standing;
    }
    return undefined;
  }

  /**
   * THE LEAVE IS THE ANSWER, never the file: the agenda says that this question was asked about this ferret for exactly this, that a device
   * pressed a long button on it, and when. Its end is counted from that press.
   */
  async #stands(ferret: string, { ask, leave }: Entry): Promise<Standing | undefined> {
    const row = await this.deps.asks()?.show(ask as AskId);
    if (
      leave === undefined ||
      this.#back.has(ask) ||
      row?.state !== 'answered' ||
      row.about.kind !== 'ferret' ||
      row.about.ref !== ferret
    )
      return undefined;
    if (row.raiser !== 'git-accounts' || row.raiseKey?.startsWith(leaveKey(ferret, leave)) !== true) return undefined;
    const yes = await this.deps.questions.yes(GH_QUESTION, ask);
    const until = yes === undefined ? undefined : endOf(yes.choice, yes.at, this.deps.midnight);
    if (yes?.choice === undefined || until === undefined) return undefined;
    const now = this.deps.nowMs();
    if (!(yes.at <= now && now < until) || yes.at <= (this.#left.get(leave.row) ?? -1)) return undefined;
    if (!(await this.deps.paired(yes.by).catch(() => false))) return undefined;
    return { ask, ferret, leave, choice: yes.choice, by: yes.by, at: yes.at, until };
  }

  /** One line in the security log per long yes, whoever hears of it first. */
  async #log(ferret: string, ask: string): Promise<void> {
    let entry: Entry | undefined;
    await this.deps.book.change(ferret, all => {
      entry = all.find(each => each.ask === ask && each.leave !== undefined && each.logged !== true);
      return entry === undefined ? all : all.map(each => (each === entry ? { ...each, logged: true } : each));
    });
    const standing = entry === undefined ? undefined : await this.#stands(ferret, entry);
    if (standing !== undefined)
      await this.deps
        .log('given', standing, { kind: 'device', deviceId: standing.by.slice('device:'.length) })
        .catch(() => undefined);
  }

  /** The rows as they stand now: one that is no longer at Ask me ends every yes that lasts for it, also when it comes back. */
  async rows(rules: GhRules): Promise<void> {
    const gone = new Set<GhRow>(ASKING_ROWS.filter(row => askedRows([row], rules).length === 0));
    for (const row of gone) this.#left.set(row, this.deps.nowMs());
    const asks = this.deps.asks();
    // Without the agenda nobody can say which questions are still open; what was just noted holds until it is there.
    if (asks === undefined || gone.size === 0) return;
    for (const file of await this.deps.book.files())
      await this.deps.book.changeFile(file, async all => {
        const kept: Entry[] = [];
        for (const entry of all)
          if (
            entry.leave === undefined ||
            !gone.has(entry.leave.row) ||
            (await asks.show(entry.ask as AskId))?.state === 'open'
          )
            kept.push(entry);
        return kept.length === all.length ? all : kept;
      });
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
        const standing = await this.#stands(ferret, entry);
        if (standing !== undefined)
          open.push(`^${entry.ask}  Allowed until ${this.#when(standing)}: ${what(standing)}`);
      }
      return open.length === 0
        ? 'You have no open question about a gh command.\n'
        : `${open.join('\n')}\nTake one back with: gh ask back <number>\n`;
    }
    const ask = words[0] === 'back' && words.length === 2 ? NUMBER.exec(words[1] as string)?.[1] : undefined;
    if (ask === undefined) return 'Use: gh ask (your open questions), or gh ask back <number>.\n';
    const entry = entries.find(each => each.ask === ask);
    if (entry === undefined) return `^${ask} is no question of yours about a gh command.\n`;
    return (await this.#remove(ferret, entry, { kind: 'host' }))
      ? `^${ask} is taken back.\n`
      : `^${ask} is NOT taken back: ${NOT_WRITTEN}\n`;
  }

  /**
   * Takes one question or yes of a ferret away: it counts for the next command at once, and for the one that is about to be sent. `false`: it could
   * not be written down, so a yes still stands and nobody is told that it does not.
   */
  async #remove(ferret: string, entry: Entry, actor: AuditActor): Promise<boolean> {
    const standing = await this.#stands(ferret, entry);
    if (standing === undefined) await this.#close(entry.ask, 'withdrawn');
    else await this.#log(ferret, entry.ask);
    let first = false;
    const written = await this.deps.book.change(ferret, all => {
      first = all.some(each => each.ask === entry.ask);
      return all.filter(each => each.ask !== entry.ask);
    });
    if (written === undefined) return false;
    // Two presses at once: the one that took it out says so.
    if (standing === undefined || !first) return true;
    const now = this.deps.nowMs();
    for (const [ask, until] of this.#back) if (until <= now) this.#back.delete(ask);
    this.#back.set(entry.ask, standing.until);
    await this.deps.log('taken-back', standing, actor).catch(() => undefined);
    return true;
  }

  /** Every yes that lasts and stands now, of all ferrets, the one that ends first before the others. */
  async standings(): Promise<readonly (Standing & { readonly name?: string })[]> {
    const found: (Standing & { readonly name?: string })[] = [];
    for (const [ferret, entry] of await this.#lasting()) {
      const standing = await this.#stands(ferret, entry);
      if (standing === undefined) continue;
      const name = await this.deps.nameOf(ferret).catch(() => undefined);
      found.push({ ...standing, ...(name === undefined ? {} : { name }) });
    }
    return found.sort((one, other) => one.until - other.until);
  }

  /** The person takes one back: the ferret is told, so that it does not wonder why it is asked again. Gives why it could not. */
  async takeBack(ask: string, actor: AuditActor): Promise<string | undefined> {
    // Without the agenda nobody can say what stands, and it stands again when the agenda is back.
    if (this.deps.asks() === undefined) return NO_AGENDA;
    for (const [ferret, entry] of await this.#lasting()) {
      if (entry.ask !== ask) continue;
      // An open question is answered on its page, not here.
      const standing = await this.#stands(ferret, entry);
      if (standing === undefined) return undefined;
      if (!(await this.#remove(ferret, entry, actor))) return NOT_WRITTEN;
      const text = `The person took back what they allowed (^${ask}): what you do in ${what(standing)} is asked for again.`;
      await this.deps.asks()?.tell?.(ferret, text, `gh-ask-back-${ask}`);
    }
    return undefined;
  }

  /** The entries with the long buttons and whose they are. A file says nobody's name; the question knows its ferret, and the file's own name proves it. */
  async #lasting(): Promise<readonly (readonly [string, Entry])[]> {
    const asks = this.deps.asks();
    const found: [string, Entry][] = [];
    for (const file of await this.deps.book.files())
      for (const entry of await this.deps.book.read(file)) {
        if (entry.leave === undefined) continue;
        const about = (await asks?.show(entry.ask as AskId))?.about;
        if (about?.kind === 'ferret' && hashOf(about.ref) === file) found.push([about.ref, entry]);
      }
    return found;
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
    await this.#log(ferret, row.id);
    const entry = (await this.deps.book.of(ferret)).find(each => each.ask === row.id);
    if (entry === undefined || entry.used) return;
    const said = await this.deps.questions.said(GH_QUESTION, row.id);
    const about = `your question ^${row.id} (${row.title})`;
    const standing = await this.#stands(ferret, entry);
    const text =
      standing !== undefined
        ? `The person allowed it until ${this.#when(standing)}: ${about}. Run the same command again. Until then what you do in ${what(standing)} goes through without a question; ${EACH_TIME}`
        : said?.kind === 'yes'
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

  /** What stands under a long button: right whenever it is pressed, for a question can wait for hours. The page puts the end of the hour before it. */
  #opens(label: string, leave: GhLeave, repo: string): string | undefined {
    if (label === FOR_HOUR) return leaveScope(leave, repo);
    // No clock here: this computer can stand in another zone than the device that reads it, so the page tells the hour (`yes-end.ts` in Agenda).
    return label === FOR_TODAY ? 'The same, until midnight on its computer.' : undefined;
  }

  #when({ until }: Standing): string {
    return zonedWords(until, zoneHere());
  }

  #read(command: AskedCommand): ReadRepository {
    return async path => {
      const { status, body } = await this.deps.api(command.account.id, {
        method: 'GET',
        path: `/repos/${command.repo}${path}`,
      });
      return { status, body };
    };
  }

  async #plan(command: AskedCommand) {
    return await planOf(command.argv, this.#read(command));
  }

  /** What a yes is bound to: who, where, the final command as a list, and what GitHub had. */
  #identity(command: AskedCommand, plan: Plan): string {
    return hashOf(['gh', command.ferret, command.project, command.account.id, command.repo, plan.argv, plan.seen]);
  }

  #bookOf(command: AskedCommand, identity: string, leave?: GhLeave): QuestionBook {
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
          const entry = { act, identity, ask, at: this.deps.nowMs(), used: false };
          return [...others, leave === undefined ? entry : { ...entry, leave }];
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
  async #words(command: AskedCommand, plan: Plan, leave: GhLeave | undefined): Promise<RaiseInput | undefined> {
    const who = ferretInTitle(await this.deps.nameOf(command.ferret).catch(() => undefined));
    const { argv, account, repo } = { ...command, argv: plan.argv };
    const known = commandFlags(`${argv[0]} ${argv[1]}`);
    const text = commandText(argv, flag => known?.value.has(flag) === true);
    const row = command.rows.map(each => GH_ROWS[each].name).join(', ');
    const long = leave === undefined ? [] : longButtons(this.deps.nowMs(), this.deps.midnight);
    const facts = [
      ...(plan.first === undefined ? [] : [`**${plan.first}**\n`]),
      ...plan.facts,
      `- In ${code(repo)}, as ${code(`@${account.login}`)}`,
    ].join('\n');
    // What nobody needs before the press stands behind its own name, under the buttons.
    const more = [
      `- A yes lets only this one command through, within ${GH_YES_MINUTES} minutes. **No** lets nothing through.`,
      ...(leave === undefined ? [] : leaveLines(leave, long, code(repo))),
      `- Ferret: ${code(command.ferret)}`,
      `- Stands at Ask me: ${row}`,
    ].join('\n');
    const whole = `${facts}\n\n${text}`;
    const inside = whole.length <= MAX_WHY;
    const input: RaiseInput = {
      kind: 'choice',
      title: clipAtWord(`${who} wants to ${plan.deed}`, TITLE_CHARS),
      why: inside ? whole : `${facts}\n- **The command is long. It stands whole under “${TAB}”.**`,
      tabs: [...(inside ? [] : [{ name: TAB, body: text }]), { name: MORE, body: more }],
      // The no stands beside the plain yes, before the long ones: it is seen without a scroll whatever stands above it.
      options: ['Allow once', 'No', ...long].map(label => {
        const description = leave === undefined ? undefined : this.#opens(label, leave, repo);
        return description === undefined ? { label } : { label, description };
      }),
      urgency: 2,
      about: { kind: 'ferret', ref: command.ferret },
      raisedBy: 'daemon',
    };
    return input.why.length > MAX_WHY || text.length > MAX_TEXT ? undefined : input;
  }
}

/** What the tabs of one item hold together at most (Asks' own bound), with room for its bookkeeping. */
const MAX_TEXT = 190_000;

const zoneHere = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** What a yes that lasts is for. */
const what = ({ leave }: Standing): string => `“${GH_ROWS[leave.row].name}” in ${leave.repo}`;
const EACH_TIME = 'what cannot be allowed for a while is still asked each time.';

const wordsOf = (command: AskedCommand): QuestionWords => {
  const what = `gh ${command.argv[0]} ${command.argv[1]}`;
  return {
    noAgenda: `"${what}" needs the person's yes, and there is no agenda here to ask on. They can do it on GitHub.`,
    expired: 'Nobody answered that question in time, so it expired. Run the command again to ask anew.',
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
