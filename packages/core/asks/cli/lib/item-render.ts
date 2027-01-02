import { ANSWER_ON_ITEM } from '../../contract/snapshot/agenda-message.ts';
import { clipText } from '../../contract/v2/text.ts';
import {
  type AgendaDirection,
  type AgendaId,
  type AgendaItem,
  type AgendaListSnapshot,
  agendaAnswerText,
  agendaTaskAnswers,
  agendaInDiscussion,
  agendaShape,
  agendaStage,
  agendaTabs,
  agendaState,
  agendaTurn,
  agendaWakeAt,
  hasOwnTitle,
  type AgendaListRecord,
  unswipedChoices,
} from '@ferretry/core-asks/contract';
import { describeAnswer } from './answer.ts';
import type { OpenItem, OpenItems } from '@ferretry/core-asks/contract/v2';
import type { OpenCount } from './ports.ts';
import { agendaOrdinal, agendaReference } from './reference.ts';

/** Widest a field is printed at before it is elided. */
const BODY_WIDTH = 84;
const SHORT_WIDTH = 60;
const SUBJECT_WIDTH = 56;
const OPTION_WIDTH = 32;

const INDENT = '      ';

const compact = (value: string, width = BODY_WIDTH): string => {
  const line = value.replaceAll(/\s+/gu, ' ').trim();
  return line.length > width ? `${clipText(line, width - 1)}…` : line;
};

const pluralItems = (count: number): string => (count === 1 ? '1 open item' : `${count} open items`);

/** Who acted: an agent is named where the daemon knows the name. */
function actor(by: 'human' | 'agent' | 'daemon', name: string | null): string {
  if (by !== 'agent') return by;
  return name === null ? 'agent' : `agent ${name}`;
}

const ARROWS: Readonly<Record<AgendaDirection, string>> = { left: '←', up: '↑', right: '→' };

/**
 * The answers a task gives, laid out as the swipes point — `← No · → Yes`, each in its button's words
 * (`agendaAnswerText`). An old item's options past the third have no swipe; they are named after the arrows so
 * nothing the owner could pick is hidden.
 */
function answersLine(item: AgendaItem): string {
  const answers = agendaTaskAnswers(item);
  // Only a task asked in words has no answers to swipe: one question, or several answered as a numbered list.
  if (answers.length === 0) {
    return agendaShape(item) === 'answers' ? 'answer: one reply, each answer numbered' : 'answer: write a full answer';
  }
  const swipes = answers.map(answer => `${ARROWS[answer.direction]} ${agendaAnswerText(answer.label, answers.length)}`);
  const rest = unswipedChoices(item).map(option => `"${compact(option.label, OPTION_WIDTH)}"`);
  return `answers: ${swipes.join(' · ')}${rest.length === 0 ? '' : ` · also ${rest.join(' | ')}`}`;
}

/** Newest first: a resolution audit is read from the most recent entry back. */
function newestFirst(left: AgendaListRecord, right: AgendaListRecord): number {
  if (left.resolvedAt !== right.resolvedAt) return left.resolvedAt < right.resolvedAt ? 1 : -1;
  return agendaOrdinal(right.id) - agendaOrdinal(left.id);
}

function itemLines(item: AgendaItem, now?: string): string[] {
  // A task with a title of its own is headed by it, the ask under it; an old item's ask is its heading.
  const titled = hasOwnTitle(item);
  const lines = [
    `  ${agendaReference(item.id)}  [${item.source}]  ${compact(titled ? (item.title ?? '') : item.subject)}`,
  ];
  if (titled) lines.push(`${INDENT}ask: ${compact(item.subject)}`);
  lines.push(`${INDENT}${answersLine(item)}`);
  if (item.premise !== undefined && item.premise.trim() !== '') {
    lines.push(`${INDENT}premise: ${compact(item.premise)}`);
  }
  if (item.context !== null && item.context !== undefined && item.context.trim() !== '') {
    lines.push(`${INDENT}context: ${compact(item.context)}`);
  }
  if (item.decided !== undefined && item.decided.trim() !== '') {
    lines.push(`${INDENT}decided: ${compact(item.decided)}`);
  }
  if (item.stillOpen !== undefined && item.stillOpen.trim() !== '') {
    lines.push(`${INDENT}still open: ${compact(item.stillOpen)}`);
  }
  if (item.questionAnswer !== undefined && item.questionAnswer.trim() !== '') {
    lines.push(`${INDENT}answer to the owner's question: ${compact(item.questionAnswer)} (the options are still open)`);
  }
  lines.push(...agendaLines(item), ...briefLines(item), ...instructionLines(item));
  if (item.why.trim() !== item.subject.trim()) lines.push(`${INDENT}why: ${compact(item.why)}`);
  lines.push(`${INDENT}resolve: ${compact(item.howToResolve)}`);
  if (item.whereWeAre !== undefined && item.whereWeAre.trim() !== '') {
    lines.push(`${INDENT}where we are: ${compact(item.whereWeAre)}`);
  }
  lines.push(
    `${INDENT}stage: ${agendaStage(item)} · since ${item.waitingSince} · raised by ${actor(item.raisedBy, item.raisedByName)}`,
  );
  if (item.notice === true) {
    lines.push(`${INDENT}notice: read, not answered${item.ping === true ? ' (pinged)' : ''}`);
  } else if (item.parked?.reason === 'snoozed') {
    lines.push(`${INDENT}snoozed by the owner until ${agendaWakeAt(item) ?? item.parked.until}: it comes back then`);
  } else if (item.parked?.reason === 'replied') {
    lines.push(...restingLines(item, now));
  } else if (agendaInDiscussion(item)) {
    lines.push(
      `${INDENT}${restedPrefix(item, now)}ferret's turn: the owner wrote about this — rewrite it with \`agenda put\`, ${ANSWER_ON_ITEM}, or \`agenda done\` it ${item.askedAt ?? ''}`.trimEnd(),
    );
  } else if (item.waitingOn !== undefined) {
    lines.push(
      `${INDENT}${restedPrefix(item, now)}ferret's turn: more information asked ${item.askedAt ?? ''}`.trimEnd(),
    );
  } else if (agendaTurn(item) === 'owner') {
    lines.push(`${INDENT}owner's turn`);
  }
  return lines;
}

/** How long ago `since` was, as a person says it ("45m", "3h", "2d"); empty when it cannot be told. */
function ageOf(since: string, now: string | undefined): string {
  const elapsed = now === undefined ? Number.NaN : Date.parse(now) - Date.parse(since);
  if (!Number.isFinite(elapsed) || elapsed < 0) return '';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** "resting 2h (since …), " for an item that derives as Resting but is not the replied kind; empty otherwise. */
function restedPrefix(item: AgendaItem, now: string | undefined): string {
  const view = agendaState(item);
  if (view.state !== 'resting') return '';
  const age = ageOf(view.since, now);
  return `resting${age === '' ? '' : ` ${age}`} (since ${view.since}), `;
}

/**
 * A RESTING item's lines (docs/agenda.md § States): how long it has rested, so a finished one gets closed, and what
 * the ferret does next — answer on it (back to the owner), take it on, or mark it done.
 */
function restingLines(item: AgendaItem, now: string | undefined): string[] {
  const view = agendaState(item);
  if (view.state !== 'resting') return [];
  const age = ageOf(view.since, now);
  const rested = `resting${age === '' ? '' : ` ${age}`} (since ${view.since})`;
  if (view.sub === 'working') {
    return [
      `${INDENT}${rested}, working: ${compact(item.resting?.why ?? '', SHORT_WIDTH)} — \`agenda put ${item.id}\` when you need the owner, \`agenda done ${item.id}\` when nothing more is expected`,
    ];
  }
  return [
    `${INDENT}${rested}, waiting on you: the owner replied — \`agenda put ${item.id}\` ${ANSWER_ON_ITEM} brings it back to their list, \`agenda done ${item.id}\` when nothing more is expected`,
  ];
}

/** What the item blocks: stopped now, a named thing, and when it is needed — each only when set. */
function agendaLines(item: AgendaItem): string[] {
  return [
    ...(item.blockingNow === true ? [`${INDENT}blocking now: the ferret is stopped until this is answered`] : []),
    ...(item.willBlock === undefined ? [] : [`${INDENT}will block: ${compact(item.willBlock, SHORT_WIDTH)}`]),
    ...(item.neededBy === undefined ? [] : [`${INDENT}needed by: ${item.neededBy}`]),
  ];
}

/** The structured brief, one line per part: questions, the recommendation, the stakes, terms and links. */
function briefLines(item: AgendaItem): string[] {
  const lines: string[] = [];
  const questions = item.questions ?? [];
  questions.forEach((question, index) => {
    const label = questions.length === 1 ? 'question' : `q${index + 1}`;
    lines.push(`${INDENT}${label}: ${compact(question.question)}`);
    if (question.options !== undefined) {
      const picks = question.options.map(option => `"${compact(option.label, OPTION_WIDTH)}"`).join(' | ');
      lines.push(`${INDENT}  options: ${picks}`);
    }
    if (question.recommended !== undefined) {
      const why = question.why === undefined ? '' : ` — ${compact(question.why, SHORT_WIDTH)}`;
      lines.push(`${INDENT}  recommended: ${compact(question.recommended, SHORT_WIDTH)}${why}`);
    }
  });
  for (const [index, field] of (item.fields ?? []).entries()) {
    const options = field.options?.map(option => `"${compact(option.label, OPTION_WIDTH)}"`).join(' | ');
    const picks = options === undefined ? '' : `: ${options}`;
    lines.push(
      `${INDENT}field ${field.id} (${field.type}): ${index + 1}. ${compact(field.label, SHORT_WIDTH)}${picks}`,
    );
  }
  for (const each of item.optionDetails ?? []) {
    lines.push(`${INDENT}option "${compact(each.label, OPTION_WIDTH)}": ${compact(each.detail)}`);
  }
  if (item.recommendation !== undefined) {
    const why = item.recommendation.why === undefined ? '' : ` — ${compact(item.recommendation.why, SHORT_WIDTH)}`;
    lines.push(`${INDENT}recommend: ${compact(item.recommendation.decision, SHORT_WIDTH)}${why}`);
  }
  if (item.impact !== undefined || item.urgency !== undefined) {
    const by = item.urgency === undefined ? '' : `by ${compact(item.urgency, SHORT_WIDTH)}`;
    const impact = item.impact === undefined ? '' : compact(item.impact);
    lines.push(`${INDENT}impact: ${[impact, by].filter(part => part !== '').join(' — ')}`);
  }
  if (item.terms !== undefined) {
    lines.push(`${INDENT}terms: ${compact(item.terms.map(term => `${term.term} = ${term.meaning}`).join('; '))}`);
  }
  if (item.links !== undefined) {
    lines.push(
      `${INDENT}links: ${compact(
        item.links
          .map(link => {
            const name = link.label ?? link.target;
            return link.meaning === undefined ? name : `${name} (${link.meaning})`;
          })
          .join(' · '),
      )}`,
    );
  }
  return lines;
}

/** The instructions the owner follows: the steps numbered from 1 with a tick on the done ones, then the body. */
function instructionLines(item: AgendaItem): string[] {
  const lines: string[] = [];
  const done = new Set(item.stepsDone ?? []);
  const steps = item.steps ?? [];
  if (steps.length > 0) {
    lines.push(`${INDENT}steps (${done.size}/${steps.length} done):`);
    steps.forEach((step, index) => {
      lines.push(`${INDENT}  ${index + 1}. ${done.has(index) ? '✓' : '·'} ${compact(step)}`);
    });
  }
  if (item.body !== undefined) lines.push(`${INDENT}body: ${compact(item.body)}`);
  for (const tab of item.tabs ?? []) lines.push(`${INDENT}tab ${tab.name}: ${compact(tab.body)}`);
  const tabs = agendaTabs(item);
  if (tabs.length > 1)
    lines.push(
      `${INDENT}tabs: ${tabs.map(tab => tab.name).join(' · ')} (one in full: agenda show ${agendaReference(item.id)} --tab <name>)`,
    );
  return lines;
}

/**
 * A warning about unreadable entries, which never replaces the readable ones.
 *
 * kteam returned only this warning and dropped the whole list, so one corrupt record hid every valid
 * item on the board — exactly when a human most needs to see what is waiting.
 */
function parseErrorWarning(snapshot: AgendaListSnapshot): string | undefined {
  if (snapshot.parseErrors === 0) return undefined;
  const entries = snapshot.parseErrors === 1 ? '1 entry' : `${snapshot.parseErrors} entries`;
  return `Warning: ${entries} on this agenda could not be read; the list below may be incomplete.`;
}

/** How many items stand open in a ferret, and how many are put off: the Agenda's own number, never the board's `count`. */
const openWords = (open: OpenCount, ferret: string): string =>
  `${pluralItems(open.open)} in ${ferret}${open.putOff === 0 ? '' : `, ${open.putOff} put off`}`;

/** Whose move an item of the list is. */
const turnWords = ({ waiting, snoozedUntil, reply }: OpenItem): string =>
  waiting === 'ferret'
    ? `${reply === undefined ? '' : 'the owner replied, '}ferret's turn`
    : waiting === 'snoozed'
      ? `put off by the owner${snoozedUntil === undefined ? '' : ` until ${snoozedUntil}`}`
      : "owner's turn";

/** An item written on the Agenda, in two lines: the whole of it is one `show` away. What the program asks about the ferret is the owner's alone. */
const shortLines = (item: OpenItem): string[] => [
  `  ${agendaReference(item.id)}  [${item.raisedBy === 'daemon' ? 'Ferretry' : item.type === 'agenda' ? 'item' : item.type}]  ${compact(item.title)}`,
  `${INDENT}${turnWords(item)}${item.raisedBy === 'daemon' ? '. Ferretry asks it about this ferret: the owner alone answers it, the ferret cannot close it' : ''}`,
  `${INDENT}whole: fy agenda show ${item.id}`,
];

/** What the list says when the Agenda could not be asked: the board alone leaves out every item written there. */
const UNREAD = 'The items written on the agenda could not be read now, so this list is not whole. Run it again.';

/**
 * The open agenda as a human reads it: every open item of the ferret, oldest first, the same rows the app lists in its chat, under their number.
 * `open`: those rows; `unread`: they could not be read; `undefined`: there are none to ask for (the machine's own agenda).
 */
export function renderAgendaList(snapshot: AgendaListSnapshot, now?: string, open?: OpenItems | 'unread'): string {
  const warning = parseErrorWarning(snapshot);
  const unread = open === 'unread';
  const preamble = [...(warning === undefined ? [] : [warning]), ...(unread ? [UNREAD] : [])];
  const rows = open === undefined || unread ? undefined : open;
  const whole = new Map(snapshot.items.map(item => [item.id as string, item]));
  const listed = new Set(rows?.items.map(item => item.id as string) ?? []);
  // The board's own detail where it has one; what stands on the board alone is never left out.
  const body = [
    ...(rows?.items ?? []).map(item => {
      const known = whole.get(item.id);
      return {
        id: item.id,
        at: item.at as string,
        lines: known === undefined ? shortLines(item) : itemLines(known, now),
      };
    }),
    ...snapshot.items
      .filter(item => !listed.has(item.id))
      .map(item => ({ id: item.id, at: item.waitingSince as string, lines: itemLines(item, now) })),
  ].sort((left, right) =>
    left.at === right.at ? agendaOrdinal(left.id) - agendaOrdinal(right.id) : left.at < right.at ? -1 : 1,
  );
  if (body.length === 0) return [...preamble, ...(unread ? [] : ['Nothing on the agenda.'])].join('\n');
  const head = rows === undefined ? `Open items in ${snapshot.sessionId}` : openWords(rows, snapshot.sessionId);
  return [...preamble, `${head} — oldest first`, ...body.flatMap(item => item.lines)].join('\n');
}

/** One item as `agenda show` prints it: the open item's full brief, or the line its resolution left. */
export function renderAgendaItem(item: AgendaItem | AgendaListRecord, now?: string): string {
  return 'resolvedAt' in item ? resolutionLine(item) : itemLines(item, now).join('\n');
}

/** A ferret closed a question the owner never answered: it was withdrawn, not settled. */
export function wasWithdrawn(item: AgendaListRecord): boolean {
  const shape = agendaShape(item);
  return (
    item.disposition === 'done' &&
    item.resolvedBy === 'agent' &&
    item.response === undefined &&
    shape !== 'info' &&
    shape !== 'input'
  );
}

function resolutionLine(item: AgendaListRecord): string {
  const verb = item.disposition === 'dismissed' ? 'dismissed' : wasWithdrawn(item) ? 'withdrawn' : 'resolved';
  const answer =
    item.response === undefined ? '' : ` — ${compact(describeAnswer(item.response, item.fields), SHORT_WIDTH)}`;
  const note =
    item.resolutionNote === null || item.resolutionNote.trim() === ''
      ? ''
      : ` — ${compact(item.resolutionNote, SHORT_WIDTH)}`;
  const who = actor(item.resolvedBy, item.resolvedByName);
  return `  ${agendaReference(item.id)}  ${compact(item.subject, SUBJECT_WIDTH)} · ${verb} by ${who} at ${item.resolvedAt}${answer}${note}`;
}

/** The resolution audit, newest first. */
export function renderAgendaHistory(snapshot: AgendaListSnapshot): string {
  const warning = parseErrorWarning(snapshot);
  const preamble = warning === undefined ? [] : [warning];
  if (snapshot.resolved.length === 0) return [...preamble, 'No recorded resolutions.'].join('\n');
  const header = `Recent resolutions in ${snapshot.sessionId} — newest first`;
  return [...preamble, header, ...[...snapshot.resolved].sort(newestFirst).map(resolutionLine)].join('\n');
}

/**
 * Confirmation for a mutation: what happened, and what stands open after it. The number is the Agenda's own (`openCount`), never the board's
 * `count`, which leaves out the items written on the Agenda; one that could not be read is left out.
 */
export function renderAgendaMutation(
  verb: string,
  reference: string | undefined,
  snapshot: AgendaListSnapshot,
  open: OpenCount | undefined,
  raised?: AgendaId,
): string {
  const subject = reference === undefined ? verb : `${verb} ${reference}`;
  const line =
    open === undefined ? `${subject} in ${snapshot.sessionId}` : `${subject} — ${openWords(open, snapshot.sessionId)}`;
  return [
    line,
    ...(snapshot.notes ?? []).map(note => `Note: ${note}`),
    ...enrolmentWarning(snapshot.enrolled),
    ...writingAdvice(snapshot.warnings, raised ?? undefined),
  ].join('\n');
}

/**
 * Said when the raise reached nobody. The daemon counts the enrolled devices only on the response to a
 * raise, so an absent count is "not this response", never zero.
 */
function enrolmentWarning(enrolled: number | undefined): string[] {
  if (enrolled !== 0) return [];
  return [
    'Warning: no device will be notified (0 enrolled). The item is on the agenda, but nobody was told — the owner turns notifications on in the app, under Settings › Notifications.',
  ];
}

/**
 * The daemon's advice on how the item reads. Never a refusal — the owner has already been told — so it
 * says what to change and how: withdraw it with `agenda dismiss` and raise it again in plainer words.
 */
function writingAdvice(warnings: readonly string[] | undefined, id: AgendaId | undefined): string[] {
  if (warnings === undefined || warnings.length === 0) return [];
  const fix = id === undefined ? 'agenda dismiss <id>' : `agenda dismiss ${agendaReference(id)}`;
  return [
    `Reads hard for someone who hasn't followed — withdraw it with \`${fix}\` and raise it again:`,
    ...warnings.map(warning => `  - ${warning}`),
  ];
}
