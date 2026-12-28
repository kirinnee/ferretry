import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { topicReference } from '../snapshot/ask-reference.ts';
import { AskIdSchema } from './ids.ts';
import { MAX_CONTEXT, MAX_OPTION, MAX_OPTION_DETAIL, MAX_TITLE, MAX_WHY } from './input.ts';
import { UNSTORABLE_TEXT_MESSAGE, storableText } from './text.ts';
import {
  type AgendaAction,
  type AgendaBody,
  AgendaCreateSchema,
  AgendaFieldSchema,
  type AgendaLinks,
  AgendaLinksSchema,
  type AgendaRoundWrite,
  AgendaRoundWriteSchema,
  WriteEtagSchema,
} from './topics.ts';

/**
 * THE ITEM, as a ferret writes it, and the PAGE it is stored as (plan number 4, "one door").
 *
 * Every item is stored twice in ONE agenda document: today's fields hold a PLAIN version any older build reads, answers and rewrites, and ONE
 * extra key, `page`, holds the new shape. {@link projectItem} is the one pure function that makes the plain version from the item, and
 * {@link itemOfRead} is its reverse (what `show --yaml` prints and the app draws). A part the ferret leaves out is never stored empty: the
 * plain version carries a stand-in and `page.leftOut` names it, so the new app draws nothing and an older build still reads words.
 */

/** The word a ferret writes for a part that is not useful this time. It is never stored as his text and no app prints it. */
export const NOT_NEEDED = 'not-needed';
/** The longest `about`, `where` or `need`: past it the words belong in a tab. Characters, not sentences ("5.0" and file names break a sentence count). */
export const MAX_PART = 320;
/** The longest `context`: two or three short sentences for somebody who knows nothing of it, with room for a file from before. */
export const MAX_ITEM_CONTEXT = 600;
export const MAX_ITEM_TABS = 8;
export const MAX_ITEM_TAB_BODY = 20_000;
export const MAX_ITEM_STEPS = 12;
export const MAX_ITEM_SECTIONS = 12;
/** A choice offers two or three options, each a label short enough for one phone row. */
export const MAX_ITEM_OPTION_LABEL = 12;
export const MAX_ITEM_OPTIONS = 3;

export const ITEM_TYPES = ['todo', 'choice', 'form', 'long-form', 'got-it'] as const;
export const ItemTypeSchema = z.enum(ITEM_TYPES);
export type ItemType = z.infer<typeof ItemTypeSchema>;

const SLUG = /^[a-z][a-z0-9-]{0,39}$/u;
const FIELD_ID = /^[a-z][a-z0-9_]{0,23}$/u;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/u, 'one line')
    .refine(storableText, UNSTORABLE_TEXT_MESSAGE);

const prose = (max: number) => z.string().trim().min(1).max(max).refine(storableText, UNSTORABLE_TEXT_MESSAGE);

/** What to write into a part. An item that asks may not say `not-needed` for its context, so that word is not offered there. */
const howMuch = (name: string): string =>
  name === 'context' ? 'write 2 to 3 short sentences' : `write 1 to 3 sentences, or the word ${NOT_NEEDED}`;

/** `about`, `where`, `need`, `basis`, `context`: 1 to 320 characters (`context`: 600) or the word; each refusal names the field and the word to write. */
const part = (name: 'about' | 'where' | 'need' | 'basis' | 'context', max = MAX_PART) =>
  z
    .string({ error: () => `${name} is missing: ${howMuch(name)}` })
    .trim()
    .superRefine((value, context) => {
      if (value === NOT_NEEDED) return;
      if (value.length === 0)
        context.addIssue({
          code: 'custom',
          message: `${name} is empty: ${howMuch(name)}`,
        });
      else if (value.length > max)
        context.addIssue({ code: 'custom', message: `${name} is over ${max} characters: put it in a tab` });
      else if (!storableText(value)) context.addIssue({ code: 'custom', message: UNSTORABLE_TEXT_MESSAGE });
    });

const TabIdSchema = z.string().regex(SLUG, 'a tab id is lowercase letters, digits and - (up to 40)');

const OwnTabSchema = z.strictObject({
  id: TabIdSchema,
  title: oneLine(80),
  body: z.string().max(MAX_ITEM_TAB_BODY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
});
/** A page of the topic shown here: the words stay in the topic and go stale nowhere. */
const TopicTabRefSchema = z.strictObject({ id: TabIdSchema, 'from-topic': TabIdSchema });
/** What of a task a tab can show. The build before the documents stood here reads an item with one it does not know, and says so on that tab alone. */
export const ITEM_WORK_SHOWN = ['spec', 'cards', 'design', 'discovery', 'plans', 'result'] as const;
/** A document or the cards of a task, by reference only: the words stay on the board and go stale nowhere. */
const WorkTabRefSchema = z.strictObject({
  id: TabIdSchema,
  'from-work': z.enum(ITEM_WORK_SHOWN),
  task: z.string().regex(/^[BFIC][1-9][0-9]{0,8}$/u, 'a task is named like F12'),
});
export const ItemTabSchema = z.union([OwnTabSchema, TopicTabRefSchema, WorkTabRefSchema]);
export type ItemTab = z.infer<typeof ItemTabSchema>;

export const ItemOptionSchema = z.strictObject({
  label: oneLine(MAX_ITEM_OPTION_LABEL),
  detail: oneLine(MAX_OPTION_DETAIL).optional(),
});

export const ItemStepSchema = z.strictObject({
  id: z.string().regex(SLUG, 'a step id is lowercase letters, digits and - (up to 40)'),
  text: oneLine(MAX_OPTION),
  detail: prose(2_000).optional(),
});
export type ItemStep = z.infer<typeof ItemStepSchema>;

/** What a form field of a long form says; its id is the section's. */
const SectionFieldSchema = z.strictObject({
  type: z.enum(['one', 'many', 'yesno', 'text']),
  label: oneLine(MAX_TITLE).optional(),
  name: oneLine(40).optional(),
  options: z
    .array(z.strictObject({ label: oneLine(MAX_OPTION), description: oneLine(MAX_OPTION_DETAIL).optional() }))
    .min(2)
    .max(12)
    .optional(),
  recommended: z.array(oneLine(MAX_OPTION)).min(1).max(12).optional(),
});

export const ItemSectionSchema = z.strictObject({
  id: z.string().regex(FIELD_ID, 'a section id is a lowercase letter, then letters, digits or _ (up to 24)'),
  title: oneLine(80),
  body: z.string().max(8_000).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  field: SectionFieldSchema.optional(),
});
export type ItemSection = z.infer<typeof ItemSectionSchema>;

/** A form field a ferret writes: today's shape, but never `required`: nothing is required of him, and the daemon writes `required: false` itself. */
export const ItemFieldSchema = AgendaFieldSchema.refine(field => field.required === undefined, {
  path: ['required'],
  message: 'required is not yours to set: every field is optional to him, the daemon writes that',
});

const ItemLinksSchema = AgendaLinksSchema.default({ tasks: [], artifacts: [] });

const ItemShape = {
  /**
   * The topic this item is on; never together with `newTopic`. While topics are ON a new item names one of the two (the daemon refuses it
   * otherwise: only it knows whether they are on); while they are off an item has none.
   */
  topic: AskIdSchema.optional(),
  /** A topic to make with this item: one request makes both. */
  newTopic: oneLine(MAX_TITLE).optional(),
  title: oneLine(MAX_TITLE),
  type: ItemTypeSchema,
  /** What the owner wanted ("What you wanted"), or with `idea` the ferret's own idea. */
  about: part('about'),
  /** What this rests on ("Based on"), written only when it says something. */
  basis: part('basis').optional(),
  /**
   * "Context": what somebody who knows nothing of it has to know first. A ferret's item that asks is refused without it
   * (`daemon/lib/topics/context-needed.ts`). It is stored as `page.around`, and a file may still call it `around`.
   */
  context: part('context', MAX_ITEM_CONTEXT).optional(),
  /** The owner did not ask for this: it is the ferret's own idea. A fact, so no reader guesses it from how `about` begins. */
  idea: z.literal(true, { error: 'idea is true (your own idea), or left out (they asked for it)' }).optional(),
  where: part('where'),
  need: part('need'),
  tabs: z.union(
    [
      z.literal(NOT_NEEDED),
      z.array(ItemTabSchema).min(1, `tabs is empty: write the tabs, or the word ${NOT_NEEDED}`).max(MAX_ITEM_TABS),
    ],
    {
      // A union hides which branch failed: name the missing key, else the array branch's own first sentence.
      error: issue => {
        if (issue.input === undefined) return `tabs is missing: write the tabs, or the word ${NOT_NEEDED}`;
        const inner = issue.errors?.[1]?.[0];
        if (inner === undefined) return `tabs is the word ${NOT_NEEDED} or a list of tabs`;
        return inner.path.length === 0 ? inner.message : `tabs.${inner.path.join('.')}: ${inner.message}`;
      },
    },
  ),
  options: z.array(ItemOptionSchema).min(2).max(MAX_ITEM_OPTIONS).optional(),
  recommended: oneLine(MAX_ITEM_OPTION_LABEL).optional(),
  why: prose(MAX_WHY).optional(),
  steps: z.array(ItemStepSchema).min(1).max(MAX_ITEM_STEPS).optional(),
  fields: z.array(ItemFieldSchema).min(1).max(12).optional(),
  sections: z.array(ItemSectionSchema).min(1).max(MAX_ITEM_SECTIONS).optional(),
  after: prose(MAX_WHY),
  /**
   * Only for a `got-it` written on an item the owner answered: whether it waits for their press. Never stored: it decides whose turn it is now
   * (`daemon/lib/topics/new-need.ts`). Left out: an answer to their typed words waits for it, the result of what they pressed does not.
   */
  ack: z.boolean({ error: 'ack is true (they must see it: press Got it) or false (nothing to press yet)' }).optional(),
  links: ItemLinksSchema,
  urgency: z.number().int().min(0).max(3).optional(),
} as const;

/** What `part` left out, in the order a page names them. */
export const LEFT_OUT_PARTS = ['about', 'where', 'need', 'tabs'] as const;
export type LeftOut = (typeof LEFT_OUT_PARTS)[number];

const ItemBaseSchema = z.strictObject(ItemShape);
type ItemBase = z.infer<typeof ItemBaseSchema>;

/** The parts a type owns and the ones it must not carry. */
const TYPE_OWNS: Readonly<Record<ItemType, readonly ('options' | 'steps' | 'fields' | 'sections')[]>> = {
  choice: ['options'],
  todo: ['steps'],
  form: ['fields'],
  'long-form': ['sections'],
  'got-it': [],
};

/** The problems with an item's parts that no single key shows: pure, each one a sentence with the field named. */
export function itemProblems(item: ItemBase): readonly (readonly [path: string, message: string])[] {
  const problems: (readonly [string, string])[] = [];
  const both = item.topic !== undefined && item.newTopic !== undefined;
  if (both) problems.push(['newTopic', 'name `topic: T12` or `newTopic: "<title>"`, not both']);
  if (item.about === NOT_NEEDED && item.where === NOT_NEEDED && item.need === NOT_NEEDED)
    problems.push(['about', `about, where and need are all ${NOT_NEEDED}: say at least one`]);
  const owned = TYPE_OWNS[item.type];
  for (const key of ['options', 'steps', 'fields', 'sections'] as const) {
    const has = item[key] !== undefined;
    if (owned.includes(key) && !has)
      problems.push([
        key,
        `a ${item.type} item names its ${key}${key === 'options' ? ' (2 or 3) and `recommended` and `why`' : ''}`,
      ]);
    if (!owned.includes(key) && has)
      problems.push([key, `${key} belong to ${ownerOf(key)}, not to a ${item.type} item`]);
  }
  if (item.type === 'choice') {
    if (item.recommended === undefined) problems.push(['recommended', 'a choice names the option you recommend']);
    if (item.why === undefined) problems.push(['why', 'a choice says why you recommend it']);
    const labels = (item.options ?? []).map(option => option.label);
    if (new Set(labels).size !== labels.length) problems.push(['options', 'option labels must be unique']);
    if (item.recommended !== undefined && !labels.includes(item.recommended))
      problems.push(['recommended', 'the recommended option must be one of the option labels']);
  } else {
    for (const key of ['recommended', 'why'] as const)
      if (item[key] !== undefined) problems.push([key, `${key} belongs to a choice item`]);
  }
  if (item.ack !== undefined && item.type !== 'got-it')
    problems.push(['ack', `ack belongs to a got-it: a ${item.type} always waits for the owner`]);
  const steps = item.steps ?? [];
  if (new Set(steps.map(step => step.id)).size !== steps.length) problems.push(['steps', 'step ids must be unique']);
  if (new Set(steps.map(step => step.text)).size !== steps.length)
    problems.push(['steps', 'step texts must be unique']);
  const sections = item.sections ?? [];
  if (new Set(sections.map(section => section.id)).size !== sections.length)
    problems.push(['sections', 'section ids must be unique']);
  if (item.type === 'long-form' && !sections.some(section => section.field !== undefined))
    problems.push([
      'sections',
      'a long form has at least one section with a field to answer; otherwise it is a got-it',
    ]);
  const fields = item.fields ?? [];
  if (new Set(fields.map(field => field.id)).size !== fields.length)
    problems.push(['fields', 'field ids must be unique']);
  if (typeof item.tabs !== 'string') {
    const ids = item.tabs.map(tab => tab.id);
    if (new Set(ids).size !== ids.length) problems.push(['tabs', 'tab ids must be unique']);
    if (item.newTopic !== undefined && item.tabs.some(tab => 'from-topic' in tab))
      problems.push(['tabs', 'a new topic has no pages yet: `from-topic` needs `topic: T12`']);
    else if (item.topic === undefined && item.tabs.some(tab => 'from-topic' in tab))
      problems.push(['tabs', '`from-topic` shows a page of a topic: it needs `topic: T12`']);
  }
  return problems;
}

const ownerOf = (key: 'options' | 'steps' | 'fields' | 'sections'): string =>
  key === 'options' ? 'a choice' : key === 'steps' ? 'a todo' : key === 'fields' ? 'a form' : 'a long form';

/** The error `ticks` in a file gets: they are his, a file never carries them. */
const TICKS_REFUSAL = 'ticks are his: a file never carries them (they are printed as a comment, never written back)';

export const ItemDocumentSchema = z
  .custom<Record<string, unknown>>(value => typeof value === 'object' && value !== null && !Array.isArray(value), {
    error: 'an item is a file of keys: topic, title, type, about, where, need, tabs, after …',
  })
  .superRefine((value, context) => {
    if ('ticks' in value) context.addIssue({ code: 'custom', path: ['ticks'], message: TICKS_REFUSAL });
    if ('around' in value && 'context' in value)
      context.addIssue({
        code: 'custom',
        path: ['context'],
        message: 'context and around are the same part: write only context',
      });
  })
  .transform(({ around, ...item }) => (around === undefined ? item : { ...item, context: around }))
  .pipe(ItemBaseSchema)
  .superRefine((item, context) => {
    const problems = itemProblems(item);
    for (const [path, message] of problems) context.addIssue({ code: 'custom', path: [path], message });
    if (problems.length > 0) return;
    // The plain version must always be storable and readable by the build before this one: the same function that makes it checks it.
    const projected = projectItem(item, { topic: item.topic ?? 'A1', tabTitles: {} });
    if (projected.context.length > MAX_CONTEXT)
      context.addIssue({
        code: 'custom',
        path: ['tabs'],
        message: `the need, steps, sections and tabs together are ${projected.context.length} characters and the plain version holds at most ${MAX_CONTEXT}: put the long part in a topic page and show it with from-topic`,
      });
    for (const round of projected.rounds) {
      const checked = AgendaRoundWriteSchema.safeParse(round);
      if (!checked.success)
        context.addIssue({
          code: 'custom',
          path: ['type'],
          message: `${item.type} does not project to a round: ${checked.error.issues[0]?.message ?? 'refused'}`,
        });
    }
  });
/** The item as the schema hands it on (the base shape: the checks across its parts add no key). */
export type ItemDocument = ItemBase;

// ─── the page (stored) ───────────────────────────────────────────────────────────────────────────────────────

const StoredTabSchema = z.union([
  z.strictObject({ id: TabIdSchema, title: z.string(), body: z.string() }),
  z.strictObject({ id: TabIdSchema, fromTopic: TabIdSchema }),
  z.strictObject({ id: TabIdSchema, fromWork: z.enum(ITEM_WORK_SHOWN), task: z.string() }),
]);

export const PageTicksSchema = z.strictObject({
  /** The round these ticks belong to (1 for the first): a tick for another round is refused. */
  round: z.number().int().min(1),
  /** When the last tick was made: ticks have their own time and never move the item's version or its written time. */
  at: InstantSchema.optional(),
  /** The steps that are done, by id, and when each was ticked. */
  done: z.record(z.string(), InstantSchema),
});
export type PageTicks = z.infer<typeof PageTicksSchema>;

export const ItemPageBodySchema = z.strictObject({
  v: z.literal(1),
  type: ItemTypeSchema,
  /** The words of `need`, verbatim (the plain version holds them inside Markdown). Absent when `need` is left out. */
  need: z.string().optional(),
  leftOut: z.array(z.enum(LEFT_OUT_PARTS)),
  /** `basis`, `context` (stored as `around`) and `idea` as the item says them; a part not written has no key here (never named in `leftOut`, which older builds read). */
  basis: z.string().optional(),
  around: z.string().optional(),
  idea: z.literal(true).optional(),
  tabs: z.array(StoredTabSchema),
  steps: z.array(ItemStepSchema).optional(),
  sections: z.array(ItemSectionSchema).optional(),
});
export type ItemPageBody = z.infer<typeof ItemPageBodySchema>;

export const ItemPageSchema = ItemPageBodySchema.extend({ ticks: PageTicksSchema });
export type ItemPage = z.infer<typeof ItemPageSchema>;

// ─── the projection ──────────────────────────────────────────────────────────────────────────────────────────

export interface ProjectionContext {
  /** The topic the item is on (named in the line that stands for a page of it). */
  readonly topic: string;
  /** The titles of the topic's pages, by id, for the `from-topic` lines; an id with no title is named by its id. */
  readonly tabTitles: Readonly<Record<string, string>>;
}

export interface Projection {
  readonly premise: string;
  readonly whereWeAre: string;
  readonly context: string;
  readonly rounds: readonly [AgendaRoundWrite];
  readonly links: AgendaLinks;
  readonly page: ItemPageBody;
}

const slugOf = (label: string): string =>
  label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 36);

/** The option ids of a choice: the label's slug, `-2` after a collision, `option-N` when it has no letters. Same labels, same ids, every time. */
export function optionIds(labels: readonly string[]): readonly string[] {
  const taken = new Set<string>();
  return labels.map((label, index) => {
    let base = slugOf(label);
    if (!/^[a-z]/u.test(base)) base = `option-${index + 1}`;
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    taken.add(id);
    return id;
  });
}

const sectionField = (section: ItemSection) => {
  const { field } = section;
  if (field === undefined) return undefined;
  return {
    id: section.id,
    type: field.type,
    label: field.label ?? section.title,
    ...(field.name === undefined ? {} : { name: field.name }),
    ...(field.options === undefined ? {} : { options: field.options }),
    ...(field.recommended === undefined ? {} : { recommended: field.recommended }),
    required: false,
  };
};

/** Whether an optional part says something: written, and not the word for "of no use now". */
const said = (words: string | undefined): words is string => words !== undefined && words !== NOT_NEEDED;

/** The Markdown of the plain version's `context`: everything he must be able to read after going back, in one fixed order. */
export function plainContext(item: ItemDocument, projection: ProjectionContext): string {
  const blocks: string[] = [];
  if (item.need !== NOT_NEEDED) blocks.push(`**What I need from you:** ${item.need}`);
  if (said(item.basis)) blocks.push(`**Based on:** ${item.basis}`);
  if (said(item.context)) blocks.push(`**Context:** ${item.context}`);
  if (item.steps !== undefined)
    blocks.push(
      [
        '## Steps',
        ...item.steps.map(step =>
          step.detail === undefined ? `- ${step.text}` : `- **${step.text}**\n  ${step.detail.replace(/\n/gu, '\n  ')}`,
        ),
      ].join('\n\n'),
    );
  for (const section of item.sections ?? []) blocks.push(`## ${section.title}\n\n${section.body}`);
  if (item.tabs !== NOT_NEEDED)
    for (const tab of item.tabs)
      blocks.push(
        'from-topic' in tab
          ? `See the topic ${topicReference(projection.topic)}, page ${projection.tabTitles[tab['from-topic']] ?? tab['from-topic']}`
          : 'from-work' in tab
            ? `See the ${tab['from-work']} of &${tab.task}`
            : `## ${tab.title}\n\n${tab.body}`,
      );
  return blocks.join('\n\n');
}

function actionOf(item: ItemDocument): AgendaAction {
  switch (item.type) {
    case 'got-it':
      return { type: 'got-it' };
    case 'todo': {
      const steps = item.steps ?? [];
      // One step is an ordinary to-do ("Restart the laptop"): a Got it. Two or more are one pick-many field.
      if (steps.length < 2) return { type: 'got-it' };
      return {
        type: 'form',
        fields: [
          {
            id: 'steps',
            type: 'many',
            label: item.title,
            options: steps.map(step => ({
              label: step.text,
              ...(step.detail === undefined ? {} : { description: firstLine(step.detail, MAX_OPTION_DETAIL) }),
            })),
            required: false,
          },
        ],
      };
    }
    case 'choice': {
      const options = item.options ?? [];
      const ids = optionIds(options.map(option => option.label));
      const pick = Math.max(
        0,
        options.findIndex(option => option.label === item.recommended),
      );
      return {
        type: 'choice',
        options: options.map((option, index) => ({
          id: ids[index] as string,
          label: option.label,
          ...(option.detail === undefined ? {} : { detail: option.detail }),
        })),
        recommended: ids[pick] as string,
        why: item.why ?? item.title,
      };
    }
    case 'form':
      return { type: 'form', fields: (item.fields ?? []).map(field => ({ ...field, required: false })) };
    case 'long-form':
      return {
        type: 'form',
        fields: (item.sections ?? []).flatMap(section => {
          const field = sectionField(section);
          return field === undefined ? [] : [field];
        }),
      };
  }
}

/** An item's tab as the page stores it, and back. */
const storedTab = (tab: ItemTab): z.infer<typeof StoredTabSchema> =>
  'from-topic' in tab
    ? { id: tab.id, fromTopic: tab['from-topic'] }
    : 'from-work' in tab
      ? { id: tab.id, fromWork: tab['from-work'], task: tab.task }
      : tab;
const itemTab = (tab: z.infer<typeof StoredTabSchema>): ItemTab =>
  'fromTopic' in tab
    ? { id: tab.id, 'from-topic': tab.fromTopic }
    : 'fromWork' in tab
      ? { id: tab.id, 'from-work': tab.fromWork, task: tab.task }
      : tab;

const firstLine = (text: string, max: number): string => {
  const line = (text.split('\n', 1)[0] ?? '').trim();
  // cut on whole characters: a cut inside an emoji would leave half of one, which is not storable text
  if (line.length <= max) return line;
  // whole characters only, until the words and the closing mark fit the limit counted as the schema counts it (UTF-16 units)
  const chars = Array.from(line).slice(0, max - 1);
  while (chars.join('').length > max - 1) chars.pop();
  return `${chars.join('')}…`;
};

/**
 * THE ONE PROJECTION (pure and total): the plain version of an item that the build before this one reads, answers and rewrites, and the
 * page the new app reads. Total means every item that passes {@link ItemDocumentSchema} projects, and always to words: a part left out
 * is the words of `need`, else the title, and the page's `leftOut` names it.
 */
export function projectItem(item: ItemDocument, projection: ProjectionContext): Projection {
  const stand = item.need !== NOT_NEEDED ? item.need : item.title;
  const leftOut = LEFT_OUT_PARTS.filter(name =>
    name === 'tabs' ? item.tabs === NOT_NEEDED : item[name] === NOT_NEEDED,
  );
  const steps = item.steps;
  const sections = item.sections;
  return {
    premise: item.about !== NOT_NEEDED ? item.about : stand,
    whereWeAre: item.where !== NOT_NEEDED ? item.where : stand,
    context: plainContext(item, projection),
    rounds: [{ action: actionOf(item), after: item.after }],
    links: item.links,
    page: {
      v: 1,
      type: item.type,
      ...(item.need === NOT_NEEDED ? {} : { need: item.need }),
      ...(said(item.basis) ? { basis: item.basis } : {}),
      ...(said(item.context) ? { around: item.context } : {}),
      ...(item.idea === undefined ? {} : { idea: item.idea }),
      leftOut,
      tabs: item.tabs === NOT_NEEDED ? [] : item.tabs.map(tab => storedTab(tab)),
      ...(steps === undefined ? {} : { steps }),
      ...(sections === undefined ? {} : { sections }),
    },
  };
}

/** What a read of an item holds, in the words of the item file: enough to print the file and to draw the page. */
export interface ItemRead {
  /** The item's own id: given it, an item with no topic (its `topic` is its own id) is written without a topic line. */
  readonly id?: string;
  readonly topic: string;
  readonly agenda: Pick<AgendaBody, 'title' | 'premise' | 'whereWeAre' | 'links'> & {
    readonly rounds: readonly AgendaRoundWrite[];
  };
  readonly page: ItemPage;
}

/** The item a read stands for: the reverse of {@link projectItem} (urgency is the item's own and is not in a read). */
export function itemOfRead(read: ItemRead): Omit<ItemDocument, 'urgency' | 'newTopic'> {
  const { agenda, page } = read;
  const round = agenda.rounds.at(-1) as AgendaRoundWrite;
  const action = round.action;
  const out = (name: 'about' | 'where' | 'need'): boolean => page.leftOut.includes(name);
  const choice = action.type === 'choice' ? action : undefined;
  return {
    ...(read.topic === read.id ? {} : { topic: read.topic as never }),
    title: agenda.title,
    type: page.type,
    about: out('about') ? NOT_NEEDED : agenda.premise,
    ...(page.idea === undefined ? {} : { idea: page.idea }),
    ...(page.basis === undefined ? {} : { basis: page.basis }),
    ...(page.around === undefined ? {} : { context: page.around }),
    where: out('where') ? NOT_NEEDED : agenda.whereWeAre,
    need: page.need ?? NOT_NEEDED,
    tabs: page.leftOut.includes('tabs') ? NOT_NEEDED : page.tabs.map(tab => itemTab(tab)),
    ...(page.type === 'choice' && choice !== undefined
      ? {
          options: choice.options.map(option => ({
            label: option.label,
            ...(option.detail === undefined ? {} : { detail: option.detail }),
          })),
          recommended: (choice.options.find(option => option.id === choice.recommended) ?? choice.options[0])
            ?.label as string,
          why: choice.why,
        }
      : {}),
    ...(page.steps === undefined ? {} : { steps: page.steps }),
    ...(page.type === 'form' && action.type === 'form'
      ? { fields: action.fields.map(({ required: _required, ...field }) => field) }
      : {}),
    ...(page.sections === undefined ? {} : { sections: page.sections }),
    after: round.after,
    links: agenda.links,
  } as Omit<ItemDocument, 'urgency' | 'newTopic'>;
}

// ─── the wire ────────────────────────────────────────────────────────────────────────────────────────────────

/** `POST /v1/agendas` with an item. `newItem` is `--new --reason`: a different item from the near open one the daemon would refuse it for. */
export const ItemCreateSchema = z.strictObject({
  item: ItemDocumentSchema,
  newItem: z.strictObject({ reason: z.string().trim().min(1).max(240) }).optional(),
});
export type ItemCreate = z.output<typeof ItemCreateSchema>;

/** `PUT /v1/agendas/:id` with an item: the etag a read printed, and the fields the ferret says still hold. */
export const ItemReplaceSchema = z.strictObject({
  etag: WriteEtagSchema,
  item: ItemDocumentSchema,
  /** Field names (`premise`, `tab:plan`) and `step:<id>` for a ticked step reworded but the same job. */
  stillTrue: z.array(z.string().min(1).max(48)).max(16).optional(),
});
export type ItemReplace = z.output<typeof ItemReplaceSchema>;

/** `PUT /v1/agendas/:id/ticks`: one step of the current round, done or not. */
export const TickInputSchema = z.strictObject({
  round: z.number().int().min(1),
  step: z.string().regex(SLUG, 'a step id is lowercase letters, digits and - (up to 40)'),
  /** The step's words EXACTLY as the screen drew them: if the step says something else now (a rewrite came first) the tick is refused 409 and the app reads again. */
  text: z.string().min(1).max(MAX_OPTION),
  done: z.boolean(),
});
export type TickInput = z.infer<typeof TickInputSchema>;

export interface TickResult {
  readonly round: number;
  readonly step: string;
  readonly done: boolean;
  readonly changed: boolean;
  readonly at?: string;
}

/**
 * Tells today's body from an item: a body with `item` is an item and is checked as one; one with `agenda` is today's; one with both is
 * refused (a client cannot send two versions that disagree). Returns the parsed value tagged by which door it came through.
 */
/** What a null `after` is stored as: words the app already reads as "nothing follows" and draws no card for. */
export const NOTHING_FOLLOWS = 'Nothing follows.';

/**
 * EVERY PART MAY BE NULL: `null` is the word `not-needed` for `about`, `where`, `need` and `tabs`, no part for `basis` and `context`, and "nothing follows" for
 * `after` (which stays stored as words, so an older reader still reads the item). `after: not-needed` says the same. A null part is not drawn; an item stored before reads as it did.
 */
export function nullsAsWords(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !('item' in value)) return value;
  const item = (value as { readonly item: unknown }).item;
  if (typeof item !== 'object' || item === null) return value;
  const next: Record<string, unknown> = { ...(item as Record<string, unknown>) };
  for (const key of ['about', 'where', 'need', 'tabs'] as const) if (next[key] === null) next[key] = NOT_NEEDED;
  for (const key of ['basis', 'context'] as const) if (next[key] === null) delete next[key];
  if (next.after === null || next.after === NOT_NEEDED) next.after = NOTHING_FOLLOWS;
  return { ...(value as Record<string, unknown>), item: next };
}

export function eitherBody<Old extends z.ZodType, Item extends z.ZodType>(
  old: Old,
  item: Item,
): z.ZodType<
  { readonly door: 'old'; readonly body: z.output<Old> } | { readonly door: 'item'; readonly body: z.output<Item> }
> {
  return z.custom<unknown>().transform((value, context) => {
    const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    const fail = (message: string, path: readonly PropertyKey[] = []): never => {
      context.addIssue({ code: 'custom', message, path: [...path] });
      return z.NEVER;
    };
    if ('item' in record && 'agenda' in record) return fail('send the item OR the old document (`agenda`), not both');
    if ('item' in record && 'request' in record)
      return fail("an item cannot carry request fields (expiry, yes, match): those stay on today's body");
    if ('item' in record) {
      const parsed = item.safeParse(nullsAsWords(value));
      if (parsed.success) return { door: 'item' as const, body: parsed.data };
      for (const issue of parsed.error.issues)
        context.addIssue({ code: 'custom', message: issue.message, path: [...issue.path] });
      return z.NEVER;
    }
    const parsed = old.safeParse(value);
    if (parsed.success) return { door: 'old' as const, body: parsed.data };
    for (const issue of parsed.error.issues)
      context.addIssue({ code: 'custom', message: issue.message, path: [...issue.path] });
    return z.NEVER;
  }) as never;
}

/** What a rewrite does to his ticks: the ticks that stay, what refuses the rewrite, and what the answer of the put must say. */
export interface TickMerge {
  readonly ticks: PageTicks;
  /** Sentences that refuse the rewrite, each naming the step ids and the way out. */
  readonly problems: readonly string[];
  /** The words of the steps he had ticked that the rewrite takes out or rewords (allowed, and said in the answer). */
  readonly hadTicked: readonly string[];
  /** The ticked steps whose id and words stayed but whose detail changed: the tick stays and the answer names them. */
  readonly detailChanged: readonly string[];
}

/**
 * The ticks of a page after a put. His order: the status of the to-do list stays across rewrites, a new round included. A tick follows the id
 * AND the words: kept for the same id with the same words (in this round and in the next); within a round it is refused when the words of a stored
 * step sit under another id or the words of a TICKED step changed (unless `sameJob` names its id: the ferret says it is the same job reworded);
 * a ticked step taken out, or reworded in a new round, goes and its words are returned so the answer can say so.
 */
/**
 * THE ONE ANSWER TO "which steps did this answer finish": his ticks, the steps picked inside the reply (`values.steps`, by their words: what
 * `fy topic agenda answer --values` and the build before this one send), and the only step of a one-step list when the reply is its "Got it"
 * (a list of one step is a Got it in the plain version). Used for the message the ferret reads and for the round that comes next.
 */
export function doneStepsOf(
  steps: readonly ItemStep[] | undefined,
  ticks: PageTicks | undefined,
  answer:
    | { readonly effect?: string; readonly values?: Readonly<Record<string, string | readonly string[]>> }
    | undefined,
): ReadonlySet<string> {
  const done = new Set<string>(Object.keys(ticks?.done ?? {}));
  const list = steps ?? [];
  const picked = answer?.values?.steps;
  const words = typeof picked === 'string' ? [picked] : [...(picked ?? [])];
  for (const step of list) if (words.some(word => word.trim() === step.text)) done.add(step.id);
  if (answer?.effect === 'done' && list.length === 1) done.add((list[0] as ItemStep).id);
  return done;
}

/** The ticks of the round he answered with the steps that answer finished added (a tick he made keeps its instant). */
export function withAnswerDone(
  steps: readonly ItemStep[] | undefined,
  ticks: PageTicks,
  answer: Parameters<typeof doneStepsOf>[2],
  at: PageTicks['done'][string],
): PageTicks {
  const done = { ...ticks.done };
  for (const id of doneStepsOf(steps, ticks, answer)) if (!Object.hasOwn(done, id)) done[id] = at;
  return { ...ticks, done };
}

export function mergeTicks(
  stored: PageTicks | undefined,
  storedSteps: readonly ItemStep[] | undefined,
  round: number,
  steps: readonly ItemStep[] | undefined,
  sameJob: ReadonlySet<string> = new Set(),
): TickMerge {
  const empty: PageTicks = { round, done: {} };
  if (stored === undefined) return { ticks: empty, problems: [], hadTicked: [], detailChanged: [] };
  const sameRound = stored.round === round;
  const next = steps ?? [];
  const problems: string[] = [];
  const hadTicked: string[] = [];
  const detailChanged: string[] = [];
  const done: Record<string, PageTicks['done'][string]> = {};
  for (const old of storedSteps ?? []) {
    const ticked = Object.hasOwn(stored.done, old.id);
    const sameId = next.find(step => step.id === old.id);
    if (sameRound) {
      const elsewhere = next.find(step => step.text === old.text && step.id !== old.id);
      if (elsewhere !== undefined && sameId?.text !== old.text)
        problems.push(
          `the words «${old.text}» of step ${old.id} now sit under ${elsewhere.id}: keep the id ${old.id} for those words (a tick follows the id)`,
        );
    }
    if (!ticked) continue;
    if (sameId === undefined) {
      hadTicked.push(old.text);
      continue;
    }
    if (sameId.text !== old.text && !sameJob.has(old.id)) {
      if (sameRound)
        problems.push(
          `step ${old.id} («${old.text}») is ticked and now says «${sameId.text}»: if it is the same job, say \`--still-true step:${old.id}\`; if it is another job, give it a new id`,
        );
      else hadTicked.push(old.text);
      continue;
    }
    if ((sameId.detail ?? '') !== (old.detail ?? '')) detailChanged.push(old.text);
    done[old.id] = stored.done[old.id] as PageTicks['done'][string];
  }
  return {
    ticks: { round, ...(stored.at === undefined || Object.keys(done).length === 0 ? {} : { at: stored.at }), done },
    problems,
    hadTicked,
    detailChanged,
  };
}

/** The page as stored: the projection's page with its ticks. */
export const pageOf = (projection: Projection, ticks: PageTicks): ItemPage => ({ ...projection.page, ticks });

// ─── an agenda a plugin raises with tabs ─────────────────────────────────────────────────────────────────────

/** What a plugin raises: an agenda, and the long words as tabs of their own. With tabs, `context` is what the item needs from the owner. */
export const AgendaRaiseSchema = AgendaCreateSchema.extend({
  tabs: z
    .array(OwnTabSchema)
    .min(1)
    .max(MAX_ITEM_TABS)
    .refine(tabs => new Set(tabs.map(tab => tab.id)).size === tabs.length, 'tab ids must be unique')
    .optional(),
});
export type AgendaRaise = z.infer<typeof AgendaRaiseSchema>;

/** Such an agenda as it is stored: the page the app draws, and the same words in the plain `context` an older build reads. */
export const raisedWithTabs = (
  agenda: Pick<AgendaBody, 'context' | 'rounds'>,
  tabs: NonNullable<AgendaRaise['tabs']>,
): { readonly context: string; readonly page: ItemPage } => {
  const need = agenda.context.trim();
  const action = agenda.rounds[0]?.action.type;
  return {
    context: [
      ...(need === '' ? [] : [`**What I need from you:** ${need}`]),
      ...tabs.map(tab => `## ${tab.title}\n\n${tab.body}`),
    ].join('\n\n'),
    page: {
      v: 1,
      type: action === 'choice' || action === 'form' ? action : 'got-it',
      ...(need === '' ? {} : { need }),
      leftOut: need === '' ? ['need'] : [],
      tabs,
      ticks: { round: 1, done: {} },
    },
  };
};
