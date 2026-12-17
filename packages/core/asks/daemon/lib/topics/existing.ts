import type {
  AskDocument,
  AskId,
  AgendaAction,
  AgendaRead,
  AgendaRound,
  TopicBody,
  TopicRead,
} from '../../../contract/v2/index.ts';
import { etagOf } from '../../../contract/v2/index.ts';
import { type AskDb, idText } from '../store/rows.ts';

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

/** The old row as a topic: premise and context are its words, and its tabs come over under the type `tab`. */
export function existingTopic(row: AskDb, document: Pick<AskDocument, 'tabs'>): TopicBody {
  const taken = new Set<string>();
  return {
    title: row.title,
    premise: row.why,
    context: row.context ?? '',
    tabs: document.tabs.map(tab => {
      const id = slug(tab.name, taken);
      taken.add(id);
      return { id, title: tab.name, type: 'tab', body: tab.body };
    }),
  };
}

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
export function existingAgenda(row: AskDb): AgendaRead {
  const id: AskId = idText(row.id);
  const round: AgendaRound = { action: existingAction(row), after: AFTER };
  return {
    id,
    etag: etagOf(id, row.version),
    state: row.state,
    waiting: row.waiting,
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

/** What an old row is read as a topic with: no agendas are listed (its own ask is the one agenda, read at the same id). */
export const existingTopicRead = (row: AskDb, body: TopicBody): TopicRead => ({
  id: idText(row.id),
  etag: etagOf(idText(row.id), row.version),
  state: 'open',
  ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
  topic: body,
  agendas: [],
});
