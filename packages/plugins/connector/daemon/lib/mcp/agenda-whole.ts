/**
 * ONE AGENDA ITEM READ WHOLE (`GET /v1/agendas/:id`), as the connector gives it out: what the daemon answers, the same with every text masked,
 * and the masked item as the named sections `get_attention` prints and the line `list_attention` prints.
 *
 * MASKED WHOLE, THEN CUT. Every text a person or a ferret wrote goes through the redaction door by itself and in full, before any of it is put
 * into a line or a section, so no cut can leave half a credential. {@link Masked} is what the door returns: the sections and the line take
 * nothing else, so a field that is added and not masked does not compile.
 *
 * Every other item (one from before) has no whole read: the daemon says 404, and it is read from its list as it always was.
 */
import { createHash } from 'node:crypto';
import { itemWords, saysHeavy, topicReference } from '@ferretry/core-asks/contract/v2';
import { z } from 'zod';
import { type AttentionSection, field, namer } from './agenda-read.ts';
import { ago, clip, oneLine } from './format.ts';

const OptionSchema = z.object({ label: z.string(), description: z.string().optional() });
const FieldSchema = z.object({
  id: z.string(),
  type: z.string(),
  label: z.string().optional(),
  name: z.string().optional(),
  options: z.array(OptionSchema).optional(),
  recommended: z.array(z.string()).optional(),
});
type FormField = z.infer<typeof FieldSchema>;

const ActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('got-it') }),
  z.object({ type: z.literal('later') }),
  z.object({
    type: z.literal('choice'),
    options: z.array(z.object({ id: z.string(), label: z.string(), detail: z.string().optional() })),
    recommended: z.string(),
    why: z.string(),
  }),
  z.object({ type: z.literal('form'), fields: z.array(FieldSchema) }),
]);

const ReplySchema = z.object({
  at: z.string(),
  answer: z.object({
    effect: z.string(),
    choice: z.string().optional(),
    text: z.string().optional(),
    values: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  }),
});

const PageSchema = z.object({
  type: z.string(),
  overview: z.array(z.object({ label: z.string(), text: z.string(), more: z.string().optional() })).optional(),
  need: z.string().optional(),
  leftOut: z.array(z.string()),
  basis: z.string().optional(),
  around: z.string().optional(),
  idea: z.literal(true).optional(),
  tabs: z.array(
    z.union([
      z.object({ id: z.string(), title: z.string(), body: z.string() }),
      z.object({ id: z.string(), fromTopic: z.string() }),
      z.object({ id: z.string(), fromWork: z.string(), task: z.string() }),
    ]),
  ),
  steps: z.array(z.object({ id: z.string(), text: z.string(), detail: z.string().optional() })).optional(),
  sections: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        body: z.string(),
        field: FieldSchema.omit({ id: true }).optional(),
      }),
    )
    .optional(),
  ticks: z.object({ done: z.record(z.string(), z.string()) }).optional(),
});

/** What the daemon answers. Only what is read here is asked for: a key it learns later is dropped, never printed. */
export const WholeAgendaSchema = z.object({
  id: z.string().regex(/^A[1-9][0-9]*$/u),
  etag: z.string().regex(/^A[1-9][0-9]*\.v[1-9][0-9]*$/u),
  state: z.string(),
  topic: z.string(),
  agenda: z.object({
    title: z.string(),
    premise: z.string(),
    context: z.string(),
    whereWeAre: z.string(),
    rounds: z.array(z.object({ action: ActionSchema, after: z.string(), reply: ReplySchema.optional() })).min(1),
    links: z.object({
      tasks: z.array(z.string()),
      artifacts: z.array(z.object({ kind: z.string(), title: z.string(), ref: z.string() })),
    }),
  }),
  action: ActionSchema,
  page: PageSchema.optional(),
  /** Whether it may be answered outside the app: the daemon's own word, by the rule it answers by. Left out reads as no. */
  answeredInChat: z.boolean().default(false),
});
export type WholeAgenda = z.infer<typeof WholeAgendaSchema>;

/** The version an answer names: what stands behind the `.v` of the etag. */
export const versionOf = (whole: Pick<WholeAgenda, 'etag'>): number =>
  Number(whole.etag.slice(whole.etag.indexOf('.v') + 2));

/** Where the list cuts a question. */
const QUESTION_CUT = 240;

export const READ_FIRST = 'Read it whole first: an answer has a consequence.';

declare const masked: unique symbol;
/** A text the redaction door returned. */
type Masked = string & { readonly [masked]: true };
type Clean = (text: string) => Promise<string>;

interface MaskedOption {
  readonly label: Masked;
  readonly detail?: Masked;
}
interface MaskedField {
  readonly type: string;
  readonly label?: Masked;
  readonly name?: Masked;
  readonly options: readonly MaskedOption[];
  readonly recommended: readonly Masked[];
}
interface MaskedTab {
  readonly id: string;
  readonly name: Masked;
  /** Its words; a page that is shown from elsewhere says where it stands. */
  readonly body: Masked | { readonly shownFrom: string };
}
interface MaskedReply {
  readonly at: string;
  readonly choice?: Masked;
  readonly text?: Masked;
  readonly values: readonly { readonly id: string; readonly said: Masked }[];
}
export interface MaskedWhole {
  readonly id: string;
  readonly version: number;
  readonly answeredInChat: boolean;
  readonly type: string;
  readonly idea: boolean;
  readonly title: Masked;
  /** The short lines over its tabs. */
  readonly overview: readonly { readonly label: Masked; readonly text: Masked; readonly more?: Masked | undefined }[];
  /** The first tab, whole. */
  readonly now: Masked;
  /** What it asks: the last paragraph of `now`. */
  readonly need?: Masked;
  readonly after: Masked;
  readonly options: readonly MaskedOption[];
  /**
   * What is written about an answer and not said in the list (what an option means, what happens after, a question that is cut there) says that it
   * costs money, deletes something or goes public. Such an item is answered only by the {@link markOf} its whole read gives, never from the list.
   */
  readonly heavy: boolean;
  readonly recommended?: Masked;
  readonly why?: Masked;
  readonly fields: readonly MaskedField[];
  readonly steps: readonly { readonly text: Masked; readonly detail?: Masked; readonly done: boolean }[];
  readonly sections: readonly {
    readonly id: string;
    readonly title: Masked;
    readonly body: Masked;
    readonly field?: MaskedField;
  }[];
  readonly tabs: readonly MaskedTab[];
  readonly tasks: readonly string[];
  readonly artifacts: readonly { readonly title: Masked; readonly ref: Masked }[];
  readonly replies: readonly MaskedReply[];
}

/** The item with every text of it masked, each one whole and by itself. */
export async function maskWhole(whole: WholeAgenda, clean: Clean): Promise<MaskedWhole> {
  const mask = async (text: string): Promise<Masked> => (await clean(text)) as Masked;
  const maskMaybe = async (text: string | undefined): Promise<Masked | undefined> =>
    text === undefined || text.trim() === '' ? undefined : await mask(text);
  const all = async <T, R>(list: readonly T[] | undefined, one: (each: T) => Promise<R>): Promise<R[]> =>
    await Promise.all((list ?? []).map(one));

  const optionOf = async (option: { label: string; detail?: string | undefined }): Promise<MaskedOption> => {
    const detail = await maskMaybe(option.detail);
    return { label: await mask(option.label), ...(detail === undefined ? {} : { detail }) };
  };
  const fieldOf = async (entry: Omit<FormField, 'id'>): Promise<MaskedField> => {
    const label = await maskMaybe(entry.label);
    const name = await maskMaybe(entry.name);
    return {
      type: entry.type,
      ...(label === undefined ? {} : { label }),
      ...(name === undefined ? {} : { name }),
      options: await all(
        entry.options,
        async option => await optionOf({ label: option.label, detail: option.description }),
      ),
      recommended: await all(entry.recommended, mask),
    };
  };
  const tabOf = async (tab: NonNullable<WholeAgenda['page']>['tabs'][number]): Promise<MaskedTab> => {
    if ('body' in tab) return { id: tab.id, name: await mask(tab.title), body: await mask(tab.body) };
    const shownFrom =
      'fromTopic' in tab ? `a page of the topic ${topicReference(whole.topic)}` : `the ${tab.fromWork} of &${tab.task}`;
    return { id: tab.id, name: await mask('fromTopic' in tab ? tab.fromTopic : tab.fromWork), body: { shownFrom } };
  };
  const replyOf = async (round: WholeAgenda['agenda']['rounds'][number]): Promise<MaskedReply[]> => {
    if (round.reply === undefined) return [];
    const { at, answer } = round.reply;
    // A choice is kept by its id: what was read then is its label.
    const picked =
      round.action.type === 'choice' ? round.action.options.find(each => each.id === answer.choice) : undefined;
    const choice = await maskMaybe(picked?.label ?? answer.choice);
    const text = await maskMaybe(answer.text);
    const values = await all(Object.entries(answer.values ?? {}), async ([id, value]) => ({
      id,
      said: await mask(typeof value === 'string' ? value : value.join(', ')),
    }));
    return [{ at, ...(choice === undefined ? {} : { choice }), ...(text === undefined ? {} : { text }), values }];
  };

  const { agenda, page, action } = whole;
  const picked = action.type === 'choice' ? action : undefined;
  // Every part is masked whole, and only then put into the words a reader gets: a cut never runs through a secret.
  const words = itemWords({
    premise: await mask(agenda.premise),
    whereWeAre: await mask(agenda.whereWeAre),
    context: await maskMaybe(agenda.context),
    page:
      page === undefined
        ? undefined
        : {
            ...(page.overview === undefined
              ? {}
              : {
                  overview: await all(page.overview, async line => ({
                    label: await mask(line.label),
                    text: await mask(line.text),
                    more: await maskMaybe(line.more),
                  })),
                }),
            need: await maskMaybe(page.need),
            basis: await maskMaybe(page.basis),
            around: await maskMaybe(page.around),
            idea: page.idea,
            type: page.type,
            leftOut: page.leftOut,
          },
  });
  const recommended = await maskMaybe(picked?.options.find(each => each.id === picked.recommended)?.label);
  const why = await maskMaybe(picked?.why);
  return {
    id: whole.id,
    version: versionOf(whole),
    answeredInChat: whole.answeredInChat,
    type: page?.type ?? action.type,
    idea: page?.idea === true,
    title: await mask(agenda.title),
    overview: words.overview as MaskedWhole['overview'],
    now: words.now as Masked,
    ...(words.need === undefined ? {} : { need: words.need as Masked }),
    after: await mask((agenda.rounds.at(-1) as (typeof agenda.rounds)[number]).after),
    options: await all(picked?.options, optionOf),
    heavy: saysHeavy([
      ...(picked?.options ?? []).map(option => option.detail),
      (agenda.rounds.at(-1) as (typeof agenda.rounds)[number]).after,
      ...[words.need ?? words.overview[0]?.text ?? ''].filter(question => oneLine(question).length > QUESTION_CUT),
    ]),
    ...(recommended === undefined ? {} : { recommended }),
    ...(why === undefined ? {} : { why }),
    // A to-do's and a long form's fields say their steps and sections again.
    fields: await all(
      action.type === 'form' && (page === undefined || page.type === 'form') ? action.fields : [],
      fieldOf,
    ),
    steps: await all(page?.steps, async step => {
      const detail = await maskMaybe(step.detail);
      return {
        text: await mask(step.text),
        ...(detail === undefined ? {} : { detail }),
        done: Object.hasOwn(page?.ticks?.done ?? {}, step.id),
      };
    }),
    sections: await all(page?.sections, async section => ({
      id: section.id,
      title: await mask(section.title),
      body: await mask(section.body),
      ...(section.field === undefined ? {} : { field: await fieldOf(section.field) }),
    })),
    tabs: await all(page?.tabs, tabOf),
    tasks: agenda.links.tasks,
    artifacts: await all(agenda.links.artifacts, async each => ({
      title: await mask(each.title),
      ref: await mask(each.ref),
    })),
    replies: (await all(agenda.rounds, replyOf)).flat(),
  };
}

/**
 * What shows that the item was READ WHOLE before it is answered: made of its version, of what each option says and of what happens after, as it was
 * read out (masked, so it tells nothing of a secret). Nothing is kept: the answer reads the item again and makes it again, so it goes stale with the words, and
 * unlike a version it cannot be guessed.
 */
export const markOf = (item: Pick<MaskedWhole, 'id' | 'version' | 'options' | 'after'>): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        item.id,
        item.version,
        item.options.map(option => [option.label, option.detail ?? '']),
        item.after,
      ]),
    )
    .digest('hex')
    .slice(0, 12);

/** What the item asks: the last paragraph of its first tab, else the first line over its tabs. */
const questionOf = (item: MaskedWhole): Masked | undefined => item.need ?? item.overview[0]?.text;

export interface WholeContext {
  /** Who raised it, as the connector says it. */
  readonly asker: string;
  /** What the list says of it: its state in words and since when it waits. */
  readonly state: string;
  readonly waitingSince: string;
  readonly now: number;
}

const under = (text: Masked | undefined): string[] =>
  text === undefined
    ? []
    : text
        .trim()
        .split('\n')
        .map(line => `    ${line}`);

const fieldLine = (entry: MaskedField): string => {
  const picks = entry.options.map(option =>
    option.detail === undefined ? option.label : `${option.label} — ${option.detail}`,
  );
  return `${entry.name ?? entry.label ?? 'Answer'} (${entry.type})${entry.name !== undefined && entry.label !== undefined ? `: ${entry.label}` : ''}${picks.length === 0 ? '' : ` [${picks.join(' | ')}]`}${entry.recommended.length === 0 ? '' : ` Recommended: ${entry.recommended.join(', ')}`}`;
};

function overviewOf(item: MaskedWhole, who: WholeContext): string {
  const question = questionOf(item);
  return [
    `Title: ${item.title}`,
    `Raised by: ${who.asker}${item.idea ? ' (its own idea)' : ''}`,
    `State: ${who.state}. Kind: ${item.type}.${item.version > 1 ? ` Revised: version ${String(item.version)}.` : ''}`,
    `Waiting since: ${who.waitingSince} (${ago(who.now, who.waitingSince)}).`,
    ...(item.answeredInChat ? [] : ['Only the Ferretry app can answer this one.']),
    ...field('The question', question),
    // The line that IS the question is not said twice; the words behind it are said all the same.
    ...item.overview.flatMap(line => [
      ...(line.text === question ? [] : field(line.label, line.text)),
      ...field(`${line.label}, in their words`, line.more),
    ]),
    ...(item.options.length === 0 ? [] : ['Options:']),
    ...item.options.map(option => `- ${option.label}${option.detail === undefined ? '' : ` — ${option.detail}`}`),
    ...(item.recommended === undefined
      ? []
      : field('Recommended', `${item.recommended}${item.why === undefined ? '' : ` — ${item.why}`}`)),
    ...item.fields.map(entry => `Form field ${fieldLine(entry)}`),
    ...(item.steps.length === 0 ? [] : ['Steps:']),
    ...item.steps.flatMap((step, index) => [
      `${index + 1}. [${step.done ? 'x' : ' '}] ${step.text}`,
      ...under(step.detail),
    ]),
    ...field('After the answer', item.after),
    // Behind all that an answer means, so whoever has it was given that.
    ...(item.heavy && item.answeredInChat
      ? [`An answer has a consequence. Give this mark with it: ${markOf(item)}`]
      : []),
    ...(item.tasks.length === 0 ? [] : [`Tasks: ${item.tasks.map(task => `&${task}`).join(', ')}`]),
    ...(item.artifacts.length === 0 ? [] : ['Links:']),
    ...item.artifacts.map(each => `- ${each.title}: ${each.ref}`),
  ].join('\n');
}

const repliesOf = (item: MaskedWhole, now: number): string =>
  item.replies
    .map(reply => {
      const said = [
        ...(reply.choice === undefined ? [] : [`chose "${reply.choice}"`]),
        ...reply.values.map(value => `${value.id} = ${value.said}`),
        ...(reply.text === undefined ? [] : [reply.text]),
      ];
      return `[the owner, ${ago(now, reply.at)}] ${said.length === 0 ? 'Got it' : said.join(' — ')}`;
    })
    .join('\n');

/** The masked item as named sections, in the order a reader wants them; an empty one is left out. */
export function wholeSections(item: MaskedWhole, who: WholeContext): readonly AttentionSection[] {
  const named = namer(new Set());
  const own = [
    ...item.sections.map(section => ({
      id: section.id,
      name: section.title,
      text: [section.body, ...(section.field === undefined ? [] : [`Form field ${fieldLine(section.field)}`])]
        .filter(part => part.trim() !== '')
        .join('\n\n'),
    })),
    ...item.tabs.map(tab => ({
      id: tab.id,
      name: tab.name,
      text:
        typeof tab.body === 'string' ? tab.body : `This tab shows ${tab.body.shownFrom}. Read it in the Ferretry app.`,
    })),
  ].flatMap(each => named(each.id, each.name, each.text));
  return [
    ...named('overview', 'Overview', overviewOf(item, who)),
    ...named('replies', 'Replies', repliesOf(item, who.now)),
    ...named('now', 'Now', item.now),
    ...own,
  ];
}

/** Its line in the list, after who asks: the title, the question, the options with the recommended one. Each was masked whole and is cut only here. */
export function wholeLine(item: MaskedWhole): string {
  const options = item.options.map(option => option.label);
  const advice = item.recommended === undefined ? '' : ` (recommended: ${item.recommended})`;
  return [
    clip(oneLine(item.title), 80),
    ' — ',
    clip(oneLine(questionOf(item) ?? item.title), QUESTION_CUT),
    options.length === 0 ? '' : ` Options: ${options.join(', ')}${advice}.`,
    item.heavy ? ` ${READ_FIRST}` : '',
    item.answeredInChat ? '' : ' Only the Ferretry app can answer this one.',
  ].join('');
}
