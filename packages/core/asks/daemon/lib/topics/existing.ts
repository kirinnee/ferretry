import type {
  AskDocument,
  AskId,
  AgendaAction,
  AgendaRead,
  AgendaRound,
  AgendaSummary,
  TopicBody,
  TopicRead,
} from '../../../contract/v2/index.ts';
import { AskDocumentSchema, etagOf, TopicBodySchema } from '../../../contract/v2/index.ts';
import { type AskDb, idText, waitingOf } from '../store/rows.ts';
import { storedGoal, type TopicProjection } from './statements.ts';

/**
 * EXISTING ITEMS READ AS THE TWO OBJECTS (no row is rewritten; the old rows are read through these parse steps):
 *
 * - every existing agenda item reads as a TOPIC: its words are the premise and context, its tabs the topic's tabs;
 * - every existing ask reads as an AGENDA linked to the item it belongs to, which is itself (its topic is its own id),
 *   with the action its kind implies.
 *
 * A read is permissive where a write is strict: an old choice that never named a recommendation reads with its first option
 * recommended, and says so, because the old row cannot be asked again.
 */

const NO_ADVICE = 'The ferret that asked gave no recommendation; the first option stands in for one.';
const AFTER = 'Your reply goes to the ferret that asked.';

const slug = (text: string, taken: ReadonlySet<string>): string => {
  const base =
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 30) || 'tab';
  const start = /^[a-z]/u.test(base) ? base : `t-${base}`;
  let id = start;
  for (let n = 2; taken.has(id); n += 1) id = `${start}-${n}`;
  return id;
};

/**
 * The old row as a topic: premise and context are its words, and each tab comes over as it was last written whole (its own id and
 * type, found by its place and name in `projection`), or, never written, under an id made from its name and the type `tab`.
 */
export function existingTopic(
  row: AskDb,
  document: Pick<AskDocument, 'tabs'>,
  projection: TopicProjection = { tabs: [], pinned: [] },
): TopicBody {
  const written = document.tabs.map((tab, at) =>
    projection.tabs[at]?.title === tab.name ? projection.tabs[at] : undefined,
  );
  const taken = new Set(written.flatMap(tab => (tab === undefined ? [] : [tab.id])));
  return {
    ...(projection.autonomy === undefined ? {} : { autonomy: projection.autonomy }),
    pinned: projection.pinned,
    title: row.title,
    ...goalOf(projection),
    premise: row.why,
    context: row.context ?? '',
    tabs: document.tabs.map((tab, at) => {
      const known = written[at];
      if (known !== undefined) return { id: known.id, title: tab.name, type: known.type, body: tab.body };
      const id = slug(tab.name, taken);
      taken.add(id);
      return { id, title: tab.name, type: 'tab', body: tab.body };
    }),
  };
}

const goalOf = (stored: Pick<TopicProjection, 'premise'>): Pick<TopicBody, 'goal'> => {
  const goal = storedGoal(stored);
  return goal === undefined ? {} : { goal };
};

/** The stored document of a topic (its row holds the title, the premise and the context) as the body it was written from. */
export const storedTopic = (row: Pick<AskDb, 'title' | 'why' | 'context'>, bodyJson: string): TopicBody => {
  const stored = JSON.parse(bodyJson) as TopicProjection;
  return TopicBodySchema.parse({
    ...stored,
    ...goalOf(stored),
    title: row.title,
    premise: row.why,
    context: row.context ?? '',
  });
};

/** A whole write that says nothing of the goal keeps the stored one; an empty goal takes it away. */
export const keepingGoal = (topic: TopicBody, stored: Pick<TopicProjection, 'premise'>): TopicBody =>
  topic.goal === undefined ? { ...topic, ...goalOf(stored) } : topic;

/** The body as a read answers it: the goal beside the topic (see `TopicRead.goal`). */
export const topicAndGoal = ({ goal, ...topic }: TopicBody): Pick<TopicRead, 'topic' | 'goal'> =>
  goal === undefined ? { topic } : { goal, topic };

/** What a whole write of a topic gives the tabs of an old item: each tab's id, title and type as accepted. */
export const projectionOfTopic = (topic: TopicBody): TopicProjection => ({
  ...(topic.autonomy === undefined ? {} : { autonomy: topic.autonomy }),
  pinned: topic.pinned,
  ...(topic.goal === undefined || topic.goal === '' ? {} : { premise: { goal: topic.goal } }),
  tabs: topic.tabs.map(tab => ({ id: tab.id, title: tab.title, type: tab.type })),
});

/** The action an old kind implies: a notice and a task are "got it", a question with options is a choice, a form is a form. */
function existingAction(row: AskDb): AgendaAction {
  const options =
    row.options_json === null ? [] : (JSON.parse(row.options_json) as { label: string; description?: string }[]);
  switch (row.kind) {
    case 'choice': {
      const choices = options.map((option, index) => ({
        id: `option-${index + 1}`,
        label: option.label,
        ...(option.description === undefined ? {} : { detail: option.description }),
      }));
      const advised = choices.find(choice => row.recommendation?.includes(choice.label) === true);
      return {
        type: 'choice',
        options: choices,
        recommended: (advised ?? choices[0] ?? { id: 'option-1' }).id,
        why: row.recommendation ?? NO_ADVICE,
      };
    }
    case 'yesno':
    case 'permission': {
      const [yes, no] = row.kind === 'yesno' ? ['Yes', 'No'] : ['Approve', 'Reject'];
      return {
        type: 'choice',
        options: [
          { id: 'yes', label: yes as string },
          { id: 'no', label: no as string },
        ],
        recommended: 'yes',
        why: row.recommendation ?? NO_ADVICE,
      };
    }
    case 'form':
      return { type: 'form', fields: row.fields_json === null ? [] : (JSON.parse(row.fields_json) as never) };
    case 'reply':
    case 'review':
    case 'input':
      return { type: 'form', fields: [{ id: 'answer', type: 'text', label: row.title }] as never };
    default:
      return { type: 'got-it' };
  }
}

/** The old ask as an agenda: itself its own topic, one round, its words as the premise. */
export function existingAgenda(row: AskDb, now: string): AgendaRead {
  const id: AskId = idText(row.id);
  const round: AgendaRound = { action: existingAction(row), after: AFTER };
  return {
    id,
    etag: etagOf(id, row.version),
    state: row.state,
    waiting: waitingOf(row, now),
    ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
    topic: id,
    agenda: {
      title: row.title,
      topic: id,
      premise: row.why,
      context: row.context ?? '',
      whereWeAre: row.summary === '' ? row.why : row.summary,
      rounds: [round],
      links: {
        tasks: row.about_kind === 'task' && row.about_ref !== null ? [row.about_ref] : [],
        artifacts: [],
      },
    },
    action: round.action,
  };
}

/** The old ask as one row of its topic's agendas (its own pending ask): the same summary an agenda row is. */
export const existingSummary = (row: AskDb, now: string): AgendaSummary => ({
  id: idText(row.id),
  title: row.title,
  state: row.state,
  waiting: waitingOf(row, now),
  action: existingAction(row).type,
  urgency: row.urgency,
  at: row.raised_at,
  ...(whoseOf(row) === undefined ? {} : { whose: whoseOf(row) }),
});

/** Whose an old row is: the ferret that raised it, else the ferret it is about (a yes of the Board's about its task's ferret), else nobody's. */
const whoseOf = (row: Pick<AskDb, 'from_ferret' | 'about_kind' | 'about_ref'>): string | undefined =>
  row.from_ferret ?? (row.about_kind === 'ferret' && row.about_ref !== null ? row.about_ref : undefined);

/** What an old row is read as a topic with: its own pending ask is its one agenda, then the agendas written on it (read at the same id). */
export const existingTopicRead = (
  row: AskDb,
  body: TopicBody,
  agendas: readonly AgendaSummary[],
  updatedAt: string,
): TopicRead => ({
  id: idText(row.id),
  etag: etagOf(idText(row.id), row.version),
  state: 'open',
  ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
  ...topicAndGoal(body),
  agendas,
  updatedAt,
});

/**
 * A topic written whole onto an old item, as the document its own patch takes: the words and the tabs are the topic's, and everything
 * the topic has no place for (its options, its fields, its recommendation) stays what the item already says. Its tab `title` is the
 * old tab's name; the tab `id` and `type` are kept beside it (see {@link projectionOfTopic}). `problem` is the sentence when the
 * document is not one the old item could hold.
 */
export function existingPatch(
  current: AskDocument,
  topic: TopicBody,
  etag: string,
): { readonly document: AskDocument } | { readonly problem: string } {
  const parsed = AskDocumentSchema.safeParse({
    ...current,
    etag,
    title: topic.title,
    why: topic.premise,
    ...(topic.context === '' ? { context: undefined } : { context: topic.context }),
    tabs: topic.tabs.map(tab => ({ name: tab.title, body: tab.body })),
  });
  return parsed.success
    ? { document: parsed.data }
    : {
        problem: `this item cannot hold that topic: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
      };
}

/** Whether an item is one of the OLD kind (neither of the two objects): it reads as a topic under its own id. */
export const isExisting = (row: AskDb): boolean => row.kind !== 'topic' && row.kind !== 'agenda';
