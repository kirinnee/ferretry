import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import {
  AgendaFormFieldSchema,
  agendaTabNameProblem,
  MAX_AGENDA_FIELDS,
  MAX_AGENDA_TAB_NAME_LENGTH,
  MAX_AGENDA_TABS,
  MAX_AGENDA_TABS_LENGTH,
} from '../snapshot/agenda.ts';
import { AskIdSchema } from './ids.ts';
import { UNSTORABLE_TEXT_MESSAGE, storableText, unstorablePath } from './text.ts';

/** Limits are today's (`contract/index.ts` MAX_ASK_*): v2 changes where asks live, not how long their words may be. */
export const MAX_TITLE = 240;
export const MAX_WHY = 2_048;
/** What an ask says the owner is to do when its raiser named nothing: it tells a reader nothing about THIS ask, so a page may leave it out. */
export const DEFAULT_HOW_TO_RESOLVE = 'Answer this item on the agenda (it records who answered).';
/** The two stock sentences of a notice (`fy notify`, a rule's notice): they say nothing about THIS notice, so a page leaves them out. Any other words a notice carries are what the person has to do. */
export const NOTICE_READ_THEN_GOT_IT = 'Read it, then press Got it.';
export const NOTICE_ONLY_TO_READ = 'Only to read. It goes once you have seen it.';
/** The stock line a notice carried until opening it stopped clearing it: a notice still open from then holds it, and it says nothing to do. */
export const NOTICE_OLD_OPEN_CLEARS = 'Read it in the agenda; opening it clears it.';
export const MAX_CONTEXT = 64_000;
export const MAX_OPTIONS = 16;
export const MAX_OPTION = 120;
export const MAX_OPTION_DETAIL = 240;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/u, 'one line')
    .refine(storableText, UNSTORABLE_TEXT_MESSAGE);

/** What an ask wants back (today's `ASK_KINDS`; `info` is `notice`). */
export const ASK_KINDS = [
  'task',
  'yesno',
  'permission',
  'choice',
  'review',
  'notice',
  'reply',
  'form',
  'input',
  // The two objects of the Work model (`topics.ts`): stored as asks so an `AskRef` stays valid, written only by their own verbs.
  'topic',
  'agenda',
] as const;
type AskKindName = (typeof ASK_KINDS)[number];
/** What `agenda:summary` counts a request under that is stored as a notice (an approval on the phone, a login to sign in again): it has a line of its own, and it is no notice that asks nothing. */
export const ONE_OFF_COUNT = 'oneoff';

/**
 * The kinds a QUESTION is raised under, for the first page's one line "N questions wait for you" (`agenda:summary` counts open asks
 * on the owner by kind): a ferret's choice, yes/no, reply, form (the way Conversation raises a question) and review.
 * NOT here, because other raisers share them and the summary cannot tell them apart: `task` (a harness prompt, a sign-in, an SSH
 * key), `permission` (Warden's, a sign-in's); `input` (a typed code or password, a request card), `notice` (asks nothing), and the
 * two objects `topic` and `agenda` (a Request is stored as `agenda`).
 */
export const OWNER_QUESTION_KINDS = [
  'choice',
  'yesno',
  'reply',
  'form',
  'review',
] as const satisfies readonly AskKindName[];

/** The kinds a raise may name: every kind but the two objects, which have their own whole-document writes. */
export const RAISE_KINDS = ASK_KINDS.filter(kind => kind !== 'topic' && kind !== 'agenda');
export const AskKindSchema = z.enum(ASK_KINDS);
export type AskKind = z.infer<typeof AskKindSchema>;

/** Where an ask is in its life (§2.1). `archived` keeps only its last version (R1). */
export const ASK_STATES = ['open', 'answered', 'dismissed', 'archived'] as const;
export const AskStateSchema = z.enum(ASK_STATES);
export type AskState = z.infer<typeof AskStateSchema>;

/**
 * Who the ask waits on, derived from state: `owner` (needs you), `ferret` (resting on its ferret's turn) or `snoozed`
 * (parked until `snoozedUntil`: nobody's turn, never "needs you").
 */
export const AskWaitingSchema = z.enum(['owner', 'ferret', 'snoozed']);
export type AskWaiting = z.infer<typeof AskWaitingSchema>;

/** 0 = low … 3 = interrupt now. Open asks sort by it first. */
export const AskUrgencySchema = z.number().int().min(0).max(3);

/** What an ask is ABOUT: a task, a loop, a ferret, or the machine itself. A task or loop ask names the ref (`F12`, `L3`). */
export const AskAboutSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('task'), ref: z.string().regex(/^[BFIC][1-9][0-9]{0,8}$/u) }),
  z.strictObject({ kind: z.literal('loop'), ref: z.string().regex(/^L[1-9][0-9]*$/u) }),
  z.strictObject({
    kind: z.literal('ferret'),
    ref: z.string().min(1).max(128).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  }),
  z.strictObject({ kind: z.literal('machine') }),
]);
export type AskAbout = z.infer<typeof AskAboutSchema>;

/**
 * A form field as a WRITE states it. The shape is the snapshot's, which readers of OLD items also parse, so it cannot carry the text rule
 * itself: every string in it, nested labels, options and recommendations included, is checked here, at the write boundary.
 */
export const WrittenFormFieldSchema = AgendaFormFieldSchema.superRefine((field, context) => {
  const path = unstorablePath(field);
  if (path !== undefined) context.addIssue({ code: 'custom', path: [...path], message: UNSTORABLE_TEXT_MESSAGE });
});

/** The most a group name and each of an option's two short words may hold. */
export const MAX_OPTION_GROUP = 40;
export const MAX_OPTION_PICK = [24, 32] as const;

export const AskOptionSchema = z
  .strictObject({
    label: oneLine(MAX_OPTION),
    description: oneLine(MAX_OPTION_DETAIL).optional(),
    /**
     * Options that share a group fold behind ONE button of that name; pressed, the page shows the first words of each as a row of choices,
     * then the second words, and one button that carries the whole label. What is answered is the option's own label, so nothing that
     * checks an answer changes. A group and its two words come together or not at all.
     */
    group: oneLine(MAX_OPTION_GROUP).optional(),
    pick: z.tuple([oneLine(MAX_OPTION_PICK[0]), oneLine(MAX_OPTION_PICK[1])]).optional(),
  })
  .superRefine((option, context) => {
    if ((option.group === undefined) !== (option.pick === undefined))
      context.addIssue({
        code: 'custom',
        path: ['pick'],
        message: 'an option names its group and its two words, or neither',
      });
  });
export type AskOption = z.infer<typeof AskOptionSchema>;

/** One tab of the ferret's own: bounded as v1's (≤ 6 tabs, ≤ 200 KB together). */
export const RaiseTabSchema = z.strictObject({
  name: z
    .string()
    .max(MAX_AGENDA_TAB_NAME_LENGTH)
    .refine(storableText, UNSTORABLE_TEXT_MESSAGE)
    .superRefine((value, context) => {
      const problem = agendaTabNameProblem(value);
      if (problem !== undefined) context.addIssue({ code: 'custom', message: problem });
    }),
  body: z.string().max(MAX_AGENDA_TABS_LENGTH).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
});
export type RaiseTab = z.infer<typeof RaiseTabSchema>;

export const RAISERS = ['human', 'agent', 'daemon'] as const;
export const RaisedBySchema = z.enum(RAISERS);
export type RaisedBy = z.infer<typeof RaisedBySchema>;

/** What a raise carries. */
export const RaiseInputSchema = z
  .strictObject({
    kind: AskKindSchema,
    title: oneLine(MAX_TITLE),
    why: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
    recommendation: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    howToResolve: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    context: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    options: z.array(AskOptionSchema).min(2).max(MAX_OPTIONS).optional(),
    fields: z.array(WrittenFormFieldSchema).min(1).optional(),
    /** The ferret's own tabs, after the main tab and the full picture: point-read only, never in a list. */
    tabs: z.array(RaiseTabSchema).max(MAX_AGENDA_TABS).optional(),
    urgency: AskUrgencySchema.default(1),
    about: AskAboutSchema.default({ kind: 'machine' }),
    /** The ferret raising it (its own asks are the only ones it may touch). A daemon or owner raise names none. */
    from: z.string().min(1).max(128).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    raisedBy: RaisedBySchema,
  })
  .superRefine((input, context) => {
    if (input.kind === 'topic' || input.kind === 'agenda')
      context.addIssue({
        code: 'custom',
        path: ['kind'],
        message: `a ${input.kind} is written whole, with its own verb, never raised`,
      });
    if ((input.kind === 'form') !== (input.fields !== undefined))
      context.addIssue({ code: 'custom', path: ['fields'], message: 'a form names its fields, and only a form' });
    if ((input.kind === 'choice') !== (input.options !== undefined))
      context.addIssue({ code: 'custom', path: ['options'], message: 'a choice names its options, and only a choice' });
    const grouped = (input.options ?? []).filter(option => option.group !== undefined);
    const groups = new Set(grouped.map(option => option.group));
    const names = new Set((input.options ?? []).map(option => option.label.toLowerCase()));
    for (const name of groups) {
      if (grouped.filter(option => option.group === name).length < 2)
        context.addIssue({
          code: 'custom',
          path: ['options'],
          message: 'a group needs at least two options: one stands as itself',
        });
      if (names.has((name ?? '').toLowerCase()))
        context.addIssue({
          code: 'custom',
          path: ['options'],
          message: 'a group may not be named like one of the options: a press would be told apart from nothing',
        });
    }
    const pairs = (input.options ?? []).flatMap(option =>
      option.group === undefined ? [] : [`${option.group}\0${option.pick?.join('\0')}`],
    );
    if (new Set(pairs).size !== pairs.length)
      context.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'two options of one group may not have the same two words: a press could stand for the other sentence',
      });
    const labels = (input.options ?? []).map(option => option.label);
    if (new Set(labels).size !== labels.length)
      context.addIssue({ code: 'custom', path: ['options'], message: 'option labels must be unique' });
    const tabNames = (input.tabs ?? []).map(tab => tab.name.toLowerCase());
    if (new Set(tabNames).size !== tabNames.length)
      context.addIssue({ code: 'custom', path: ['tabs'], message: 'tab names must be unique' });
    if ((input.tabs ?? []).reduce((sum, tab) => sum + tab.body.length, 0) > MAX_AGENDA_TABS_LENGTH)
      context.addIssue({
        code: 'custom',
        path: ['tabs'],
        message: `the tabs together hold at most ${MAX_AGENDA_TABS_LENGTH} characters`,
      });
    if (input.raisedBy === 'agent' && input.from === undefined)
      context.addIssue({ code: 'custom', path: ['from'], message: 'an agent raise names its ferret' });
  });
export type RaiseInput = z.input<typeof RaiseInputSchema>;
export type RaiseParsed = z.output<typeof RaiseInputSchema>;

export const ANSWER_EFFECTS = [
  'choose',
  'approve',
  'reject',
  'good',
  'clarify',
  'done',
  'needs-info',
  'dismiss',
  // A late allow to a Request whose default already ran: recorded for its raiser, who must raise it again (never a second act after the default).
  'ask-again',
] as const;
export const AnswerEffectSchema = z.enum(ANSWER_EFFECTS);
export type AnswerEffect = z.infer<typeof AnswerEffectSchema>;

/** One answer. Never a secret: an input ask's value goes to its target through the Vault, never through here. */
export const AnswerInputSchema = z.strictObject({
  effect: AnswerEffectSchema,
  choice: oneLine(MAX_OPTION).optional(),
  text: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
  /** A form's values, by field id: one string, or (a pick-many) the LIST of the options picked, which stays a list everywhere it is kept. */
  values: z
    .record(
      z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u),
      z.union([
        z.string().max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
        z.array(z.string().max(MAX_OPTION).refine(storableText, UNSTORABLE_TEXT_MESSAGE)).max(MAX_OPTIONS),
      ]),
    )
    .optional(),
  /** The ids of the values that were filled in from an earlier round and sent untouched: his words of then, not of now. */
  fromBefore: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u))
    .max(MAX_AGENDA_FIELDS)
    .optional(),
  /** The ask's `version` the answerer read: refused `ask_changed` once the ferret replaced the ask. */
  version: z.number().int().positive().optional(),
});
export type AnswerInput = z.infer<typeof AnswerInputSchema>;

/**
 * Why an ask closed without an answer (`approved` / `refused`: its writer closed it because the thing it asked was settled another way,
 * the yes or the no). The last four are also how an agenda the owner ANSWERED came out ({@link OUTCOME_REASONS}).
 */
export const CLOSE_REASONS = [
  'withdrawn',
  'superseded',
  'source-gone',
  'expired',
  'dismissed',
  'approved',
  'refused',
  'changes-asked',
  'not-now',
] as const;
export const CloseReasonSchema = z.enum(CLOSE_REASONS);
export type CloseReason = z.infer<typeof CloseReasonSchema>;

/**
 * How an agenda the owner ANSWERED came out, said by its raiser once the answer is applied (`close` on an answered agenda): the answer
 * is the owner's and stays, and so does the time it ended; the reason is what the raiser did with it, so a list can say "approved",
 * "changes asked" or "not now" and not only "answered". Any other reason on an answered agenda changes nothing.
 */
export const OUTCOME_REASONS: readonly CloseReason[] = ['approved', 'refused', 'changes-asked', 'not-now'];

export const CloseInputSchema = z.strictObject({
  reason: CloseReasonSchema,
  note: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
});
export type CloseInput = z.infer<typeof CloseInputSchema>;

/** Snooze needs a future instant; unsnooze is `until: null`. */
export const SnoozeInputSchema = z.strictObject({ until: InstantSchema.nullable() });
export type SnoozeInput = z.infer<typeof SnoozeInputSchema>;

/**
 * The owner's verbs on the machine's own asks (v1 `AskOwnerAction`, with machine ids): the Agenda plugin speaks for the
 * owner. Snooze keeps today's required future `until`.
 */
export const OwnerActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('dismiss'),
    ask: AskIdSchema,
    note: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
  }),
  z.strictObject({
    action: z.literal('resolve'),
    ask: AskIdSchema,
    note: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
  }),
  z.strictObject({ action: z.literal('snooze'), ask: AskIdSchema, until: InstantSchema }),
  z.strictObject({ action: z.literal('unsnooze'), ask: AskIdSchema }),
]);
export type OwnerAction = z.infer<typeof OwnerActionSchema>;
