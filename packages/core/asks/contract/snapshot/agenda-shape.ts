/**
 * ONE CLEAR ANSWER SHAPE PER KIND — the words every surface says it with, in ONE place: the line a ferret's prompt
 * carries (`AGENDA_SHAPE_LINE`), the `fy agenda add --help` table with an example per kind (`AGENDA_SHAPE_HELP`),
 * the refusals the CLI and the daemon give when a raise mixes shapes (`AGENDA_SHAPE_ERRORS`), and what the owner's
 * card says in its "What I need from you" segment (`AGENDA_NEED_HEADING`, `AGENDA_SHAPE_LEADS`).
 *
 * The owner's rule (docs/agenda.md, "What I need from you"):
 *
 * | the ferret wants           | the card shows                                        | the buttons                |
 * | -------------------------- | ----------------------------------------------------- | -------------------------- |
 * | one option picked          | the question, then each option with what it means     | the options (≤3 on the row)|
 * | an open answer             | the question                                          | none: the reply box        |
 * | several answers, or a mix  | a numbered list of each answer wanted                 | none: the reply box        |
 * | several STRUCTURED answers | a form: radios, checkboxes, yes/no, one reply box    | none: the form's Send      |
 * | steps followed             | the steps, numbered, each ticked                      | Mark as done               |
 * | to be read                 | the message                                           | Got it                     |
 * | permission                 | what is approved, and its effect                      | Approve · Deny             |
 * | a review                   | what to review                                        | Approve · Request changes  |
 *
 * The shape itself is `agendaShape` (agenda-card.ts), read from an item's stored fields, so an item raised before
 * this rule reads in its shape too; this module only says it and refuses a new raise that does not fit one.
 */

import type { AgendaAsk, AgendaFormField, AgendaKind, AgendaQuestion } from './agenda.ts';
import { kindOfAsk } from './agenda-task.ts';

/**
 * The refusals a raise that mixes shapes gets, from the CLI and from the daemon alike: each says what was wrong
 * AND the shape to write instead, so a ferret fixes the item in one go.
 */
/**
 * What `--kind` and `--field` of `fy agenda add` and `edit` (and the same words in a request body) are answered: one sentence that shows
 * the item form and the line to type. `--kind info` (a notice) is never refused: `fy notify` goes through the same door.
 */
export const KIND_GONE =
  '--kind and --field are gone. Write the item as a file with a type (todo, choice, form, long-form or got-it) and add it: fy agenda add --file item.yaml (the parts are in docs/agenda.md, "Put: the item as one document"). To ask for a yes: type: choice, options Approve and Deny, and in need exactly what you will do. For a password or a code use terminal_request_input or browser_request_input. A notice stays: fy notify.';

export const AGENDA_SHAPE_ERRORS = {
  severalQuestions:
    'several questions → write them as a numbered list for the owner to answer in the reply: one --question each; no --option',
  optionsOnlyChoice:
    '--option is only for a choice: ONE question, 2–3 options, each explained. Several questions or a mix → one --question each, the owner answers in the reply',
  stepsOnlyTodo:
    '--step is only for a to-do: steps, then Mark as done. Steps AND a question are a mix → put each answer you need in a --question and the instructions in --body-file',
  todoAsksNothing:
    'a to-do asks nothing: steps, then Mark as done. To ask something as well → one --question each (the instructions in --body-file)',
  formNeedsFields: 'a form is its list of fields: write it as an item with type: form (fy agenda add --file item.yaml)',
  fieldsOnlyForm:
    'fields are only for a form (type: form): several structured answers, free text in the reply. One choice → --option; open questions → --question',
  formAsksInFields:
    'a form asks in its fields: no --question, --option or --step. Anything free-form is one "text" field, answered in the reply box',
  infoAsksNothing:
    'an info item only tells: no --question, --option or --step; the owner taps Got it. To ask, write an item with a type (fy agenda add --file item.yaml)',
} as const;

/**
 * The one line a ferret's prompt carries (`AGENDA_INSTRUCTION`): kind → shape, short on purpose — it is in every
 * prompt that turns Agenda mode on.
 */
export const AGENDA_SHAPE_LINE =
  'Kinds: choice=ONE question+2–3 `-o "Label: why"`, `--recommend`; reply=open or several asks (one `-q` each); form=several structured answers (`--field`); todo=`--step`s; info=Got it; permission=Approve/Deny.';

/** What a new raise says about its shape: the fields `agendaShapeProblems` reads. */
export interface AgendaShapeRaise {
  readonly kind?: AgendaKind | undefined;
  readonly ask?: AgendaAsk | undefined;
  readonly questions?: readonly AgendaQuestion[] | undefined;
  readonly steps?: readonly string[] | undefined;
  readonly fields?: readonly AgendaFormField[] | undefined;
  readonly notice?: true | undefined;
  readonly confirms?: unknown;
}

const OPTION_KINDS: ReadonlySet<AgendaKind> = new Set(['choice', 'yesno']);

/**
 * Everything wrong with a NEW ferret raise's shape, each with the shape to write instead — empty when it fits one.
 * A notice and a confirmation have their own fixed shapes (`agendaNoticeProblems`, `agendaConfirmsProblems`), and
 * an item already on the board is never re-read through this: only a raise is.
 */
export const agendaShapeProblems = (raise: AgendaShapeRaise): string[] => {
  if (raise.notice === true || raise.confirms !== undefined) return [];
  const kind = raise.kind ?? kindOfAsk(raise.ask);
  const questions = raise.questions ?? [];
  const hasOptions = raise.ask?.kind === 'multiple-choice' || questions.some(each => each.options !== undefined);
  const problems = new Set<string>();
  if (kind === 'form') {
    if ((raise.fields?.length ?? 0) === 0) problems.add(AGENDA_SHAPE_ERRORS.formNeedsFields);
    if (questions.length > 0 || hasOptions || (raise.steps?.length ?? 0) > 0) {
      problems.add(AGENDA_SHAPE_ERRORS.formAsksInFields);
    }
    return [...problems];
  }
  if ((raise.fields?.length ?? 0) > 0) problems.add(AGENDA_SHAPE_ERRORS.fieldsOnlyForm);
  if (questions.length > 1 && (kind !== 'reply' || hasOptions)) problems.add(AGENDA_SHAPE_ERRORS.severalQuestions);
  else if (hasOptions && !OPTION_KINDS.has(kind)) problems.add(AGENDA_SHAPE_ERRORS.optionsOnlyChoice);
  if (kind === 'info' && (questions.length > 0 || (raise.steps?.length ?? 0) > 0)) {
    problems.add(AGENDA_SHAPE_ERRORS.infoAsksNothing);
  } else if (kind === 'task' && questions.length > 0) problems.add(AGENDA_SHAPE_ERRORS.todoAsksNothing);
  else if ((raise.steps?.length ?? 0) > 0 && kind !== 'task') problems.add(AGENDA_SHAPE_ERRORS.stepsOnlyTodo);
  return [...problems];
};

/** What an EDIT may not do to an item's shape: give steps to anything but a to-do. */
export const agendaEditShapeProblems = (
  item: { readonly kind?: AgendaKind | undefined; readonly ask?: AgendaAsk | undefined },
  edit: { readonly steps?: readonly string[] | undefined },
): string[] =>
  edit.steps !== undefined && (item.kind ?? kindOfAsk(item.ask)) !== 'task' ? [AGENDA_SHAPE_ERRORS.stepsOnlyTodo] : [];
