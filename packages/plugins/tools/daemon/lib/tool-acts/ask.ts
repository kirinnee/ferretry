import {
  type AsksApiV2,
  type OwnerQuestion,
  type OwnerQuestions,
  type QuestionKind,
  type QuestionWords,
  TOOL_FINAL_QUESTION_KEY,
  TOOL_QUESTION_KEY,
} from '@ferretry/core-asks/contract/v2';
import { longerChoices, longerOf, TOOL_NO, TOOL_ONCE } from '../../../contract/tool-acts/choices.ts';
import { raiseOf } from '../../../contract/tool-acts/question-text.ts';
import { shownArgs } from '../../../contract/tool-acts/secret-args.ts';
import { shownFile } from '../../../contract/tool-acts/secret-files.ts';
import type { ToolAnswer, ToolQuestion } from './check.ts';
import { hashOf, type ToolAskBook } from './ask-book.ts';

/** How long a question stays open, and how long a plain yes counts from the press (it is used by the next run of the same command). */
const TOOL_ASK_HOURS = 24;
const TOOL_YES_MINUTES = 30;
/** The most text the tabs of one question may hold together (Asks takes 200 KB; some room is left for the words). */
const TABS_BYTES = 190_000;

/** The kind of every question here; the buttons of a yes are added per question (their words name where). */
export const TOOL_KIND: QuestionKind = {
  key: TOOL_QUESTION_KEY,
  name: 'tool-ask',
  yes: [TOOL_ONCE],
  no: [TOOL_NO],
  openMs: TOOL_ASK_HOURS * 3_600_000,
  answerMs: TOOL_YES_MINUTES * 60_000,
  late: 'That question expired. The ferret asks again if it still needs it.',
};

/** A yes is spent by the one run that takes it: a second run of the same command meets this and is asked anew. */
const SPENT =
  "The person's yes was already used by another run of this command, or could not be written down, so nothing was run. Run it again: it asks them anew.";

export interface ToolAskDeps {
  readonly questions: OwnerQuestions;
  readonly book: ToolAskBook;
  readonly asks: () => AsksApiV2 | undefined;
  /** The ferret's callsign; none: the question says "A ferret". */
  readonly nameOf: (ferret: string) => Promise<string | undefined>;
  /** The project's name for its id (absent: the id is shown). */
  readonly projectNameOf?: (project: string) => Promise<string | undefined>;
  /** The computer's next midnight after `ms`. */
  readonly midnight: (ms: number) => number;
  readonly nowMs: () => number;
  readonly waitMs: number;
  /** The Vault's mask for a text: every secret value it holds is replaced. A throw means nothing may be shown. */
  readonly mask: (text: string) => Promise<string>;
}

/**
 * THE QUESTION about one command of a tool with a login. The same command about the same things is the SAME question, so a ferret that runs it
 * again finds the person's answer; a yes counts for this command, where it acts and what its files held, and is used by the next run.
 */
export class ToolAsk {
  constructor(private readonly deps: ToolAskDeps) {}

  async ask(question: ToolQuestion): Promise<ToolAnswer> {
    const { run } = question;
    const choices =
      question.longer && question.target !== undefined
        ? longerChoices(run.program, question.kind, question.target)
        : undefined;
    const kind: QuestionKind = { ...TOOL_KIND, yes: [TOOL_ONCE, ...(choices ?? []).map(choice => choice.label)] };
    // Where it runs counts: the same words in another folder are another command.
    const act = hashOf([
      'tool-act',
      run.project,
      run.tool,
      run.install,
      run.ferret,
      run.program,
      run.args,
      run.cwd ?? null,
    ]);
    const identity = hashOf([
      act,
      question.target ?? null,
      question.cluster ?? null,
      question.files.map(file => [file.name, file.bound ? hashOf(file.text ?? '') : null]),
    ]);
    const once = choices === undefined;
    // What is stored on the agenda is masked first: a secret that stands in the command or in a file is never written there.
    let shown: { args: readonly string[]; files: ToolQuestion['files']; masked: boolean };
    try {
      // What looks like a password in the command is hidden first (the Vault's mask knows only what lies in the Vault).
      const cut = shownArgs(run.args);
      const args = await Promise.all(cut.args.map(arg => this.deps.mask(arg)));
      // A Secret in a file is shown with its values hidden (or not at all); the yes is bound to the real text, hashed above.
      const cleaned = question.files.map(file => {
        if (!file.bound || file.text === undefined) return { file, changed: false };
        const result = shownFile(file.text);
        return 'hidden' in result
          ? { file: { name: file.name, bound: false, secret: true }, changed: true }
          : {
              file: { ...file, text: result.text, ...(result.changed ? { secret: true } : {}) },
              changed: result.changed,
            };
      });
      const files = await Promise.all(
        cleaned.map(async ({ file }) =>
          file.text === undefined ? file : { ...file, text: await this.deps.mask(file.text) },
        ),
      );
      const masked =
        cut.changed ||
        args.some((arg, at) => arg !== cut.args[at]) ||
        cleaned.some(({ changed }) => changed) ||
        files.some((file, at) => file.text !== cleaned[at]?.file.text);
      shown = { args, files, masked };
    } catch {
      return { no: 'The command could not be shown to the person safely, so nothing was asked and nothing was run.' };
    }
    const raise = raiseOf({
      program: run.program,
      args: shown.args,
      project: run.project,
      projectName: await this.deps.projectNameOf?.(run.project).catch(() => undefined),
      install: run.install,
      ferretName: await this.deps.nameOf(run.ferret).catch(() => undefined),
      kind: question.kind,
      words: question.words,
      target: question.target,
      files: shown.files,
      cluster: question.cluster,
      masked: shown.masked,
      longer: choices,
    });
    // Asks holds only so much in the tabs of one question: files too large to show whole are never asked about (a yes over text nobody saw is no yes).
    const size = (raise.tabs ?? []).reduce((total, tab) => total + new TextEncoder().encode(tab.body).length, 0);
    if (size > TABS_BYTES)
      return {
        no: 'The files this command names are too large to show to the person whole, so nothing was asked and nothing was run. Name fewer or smaller files.',
      };
    const asked: OwnerQuestion = {
      kind,
      identity,
      book: this.deps.book.of(act, identity),
      mark: once ? TOOL_FINAL_QUESTION_KEY.slice(TOOL_QUESTION_KEY.length) : '',
      raise: { ...raise, about: { kind: 'ferret', ref: run.ferret } } as OwnerQuestion['raise'],
      waitMs: this.deps.waitMs,
      words: wordsOf(run.program, run.args),
    };
    const answer = await this.deps.questions.ask(asked);
    if (!answer.yes) return { no: answer.sentence };
    // The yes is spent here, once: whatever the run does next, the same press never lets a second run through.
    if (!(await asked.book.use(answer.ask))) return { no: SPENT };
    const yes = await this.deps.questions.yes(kind, answer.ask);
    const chosen =
      yes?.choice === undefined ? undefined : longerOf(yes.choice, choices ?? [], yes.at, this.deps.midnight);
    return chosen === undefined ? { yes: 'once' } : { yes: 'longer', scope: chosen.whom, longer: chosen.longer };
  }
}

const wordsOf = (program: string, args: readonly string[]): QuestionWords => {
  const what = `${program} ${args.slice(0, 2).join(' ')}`.trim();
  return {
    noAgenda: `"${what}" needs the person's yes, and there is no agenda here to ask on.`,
    expired:
      'Nobody answered in time, so nothing was allowed and nothing was run. That is not a no: run the command again to ask anew.',
    closed: 'The person closed this question without an answer. Ask them before trying again.',
    notOwner: 'Only the person can allow this.',
    waiting: ask =>
      `Still waiting for the person to allow "${what}" (^${ask}). It stays open for up to ${TOOL_ASK_HOURS} hours: run the same command again after they answer.`,
    no: (ask, words) =>
      `The person said no to "${what}" (^${ask}). Do not try again unless they say otherwise.${words === undefined ? '' : ` They said: “${words}”`}`,
    unclear: (ask, words) =>
      `The person gave no plain yes to "${what}" (^${ask}), so nothing was done. They said: “${words}” Do what they ask, then run the same command again: it asks them anew.`,
  };
};
