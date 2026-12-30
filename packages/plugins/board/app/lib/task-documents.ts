/**
 * THE DOCUMENTS OF A TASK, as the text a reader is shown: what discovery found, the plans, the result. (The spec is its own text and has
 * versions: `views/spec-document.tsx`.) Each is Markdown made from what the task ALREADY holds, so nothing is stored twice and a document can
 * never say something the task does not; `null` where the task has nothing of it. Pure.
 */
import {
  type CardStage,
  DONE_PREFIX,
  formatTaskRef,
  type InconclusiveOption,
  type InquiryKind,
  specSectionScan,
  type TaskView,
} from '../../contract/index.ts';

/** The documents a task's page and an item of the Agenda can show, by name. */
export const TASK_DOCUMENTS = ['spec', 'plans', 'discovery', 'result'] as const;
export type TaskDocumentKind = (typeof TASK_DOCUMENTS)[number];
export const DOCUMENT_NAMES: Readonly<Record<TaskDocumentKind, string>> = {
  spec: 'Spec',
  plans: 'Plans',
  discovery: 'Discovery',
  result: 'Result',
};

/** A task under this one, as its line needs it. */
export interface ChildOf {
  readonly task: Pick<TaskView, 'id' | 'title'>;
  readonly laneName: string;
}

const INQUIRY_WORDS: Readonly<Record<InquiryKind, string>> = {
  investigation: 'why something is the way it is',
  survey: 'what is there today',
  scoping: 'what exactly is wanted',
  evaluation: 'which way is the best one',
  spike: 'whether it works at all, by a quick try',
  'risk-review': 'what could go wrong',
};
const NEXT_WORDS: Readonly<Record<InconclusiveOption, string>> = {
  'widen-bound': 'look longer or wider',
  'change-approach': 'look another way',
  park: 'put it aside for now',
  drop: 'give it up',
};

const section = (heading: string, body: string): string => `## ${heading}\n\n${body.trim()}\n`;
const bullets = (lines: readonly string[]): string => lines.map(line => `- ${line}`).join('\n');
const childLines = (children: readonly ChildOf[]): string =>
  bullets(children.map(({ task, laneName }) => `${formatTaskRef({ id: task.id })} ${task.title} · ${laneName}`));

/** The parts a spec splits the work into, and the tasks that were made from them; none for work that is done in one piece. */
export const plansText = (task: Pick<TaskView, 'work'>, children: readonly ChildOf[]): string | null => {
  // A block keeps its marks: without them a diagram, and any code, would run on as words.
  const parts = (specSectionScan(task.work?.spec?.markdown ?? '', 'Plans') ?? [])
    .map(line => (line.fenced || line.delimiter ? line.source : line.text))
    .join('\n')
    .trim();
  if (parts === '') return null;
  return [
    section('The parts', parts),
    ...(children.length === 0 ? [] : [section('The tasks made from them', childLines(children))]),
  ].join('\n');
};

const REACHED_ITS_END: ReadonlySet<CardStage> = new Set(['built', 'proven', 'done']);
const STOPPED: ReadonlySet<CardStage> = new Set(['superseded', 'dropped', 'failed']);

const STILL_RUNS = 'It is still running.';

/** How a record that nobody closed reads: before answers were stored, a Discovery was ended by a move alone, and what was found stands with that move. */
const unclosedWords = ({ kind, stage }: Pick<TaskView['work'], 'kind' | 'stage'>): string => {
  if (kind === 'find-out' && REACHED_ITS_END.has(stage)) return 'It is done. What was found stands in its History.';
  return REACHED_ITS_END.has(stage) || STOPPED.has(stage) ? 'It ended without an answer.' : STILL_RUNS;
};

/**
 * What a Discovery found: its answer first, then how it ended, what was looked into and what it settled. A task that is no Discovery and whose own
 * record is empty (nothing ended, asked or assumed) has none: it never looked into anything.
 */
export const discoveryText = (task: Pick<TaskView, 'work'>): string | null => {
  const { discovery, triage, kind } = task.work;
  const answer = task.work.answer?.text.trim() ?? '';
  if (discovery === undefined && answer === '') return null;
  const { outcome, assumptions } = discovery ?? { outcome: null, assumptions: [] };
  const asked = triage?.discovery ?? [];
  const empty = outcome === null && answer === '' && asked.length === 0 && assumptions.length === 0;
  if (empty && kind !== 'find-out') return null;
  const settled = assumptions.filter(each => each.status === 'settled');
  const open = assumptions.filter(each => each.status === 'open');
  const ended =
    outcome === null
      ? unclosedWords(task.work)
      : outcome.outcome === 'clear'
        ? 'Clear: everything that had to be known is known.'
        : outcome.outcome === 'inconclusive'
          ? 'It ended without a clear answer.'
          : `It was split into tasks of its own:\n\n${bullets(outcome.children.map(id => formatTaskRef({ id })))}`;
  return [
    ...(answer === '' ? [] : [section('The answer', answer)]),
    // The yes to its design was given on the first words: what came after them stands apart.
    ...(task.work.answer?.later ?? []).map(each => section('Added after the yes to its design', each.text)),
    // The answer is the end of it: a record that was never closed beside one does not say that it still runs.
    ...(answer !== '' && outcome === null
      ? []
      : [section(ended === STILL_RUNS ? 'Where it stands' : 'How it ended', ended)]),
    ...(outcome?.outcome === 'inconclusive'
      ? [
          section('What was learned', outcome.learned),
          section('What can be done next', bullets(outcome.options.map(option => NEXT_WORDS[option]))),
        ]
      : []),
    ...(asked.length === 0 ? [] : [section('What was looked into', bullets(asked.map(kind => INQUIRY_WORDS[kind])))]),
    ...(settled.length === 0 ? [] : [section('Settled', bullets(settled.map(each => each.text)))]),
    ...(open.length === 0
      ? []
      : [
          section(
            'Still open',
            bullets(open.map(each => (each.blocking ? `${each.text} (the work waits for this)` : each.text))),
          ),
        ]),
  ].join('\n');
};

/** The stages at which what was done so far is the result. */
const FINISHED: ReadonlySet<string> = new Set(['built', 'proven', 'done']);

/**
 * What came out: the words the ferret finished with, and what its status says was done. A task still at work has a result only once
 * its ferret said it was done (its status is on the page anyway).
 */
export const resultText = (task: Pick<TaskView, 'work' | 'history' | 'progress'>): string | null => {
  const note = task.history.findLast(event => event.type === 'note' && event.text.startsWith(DONE_PREFIX));
  const said = note?.type === 'note' ? note.text.slice(DONE_PREFIX.length).trim() : '';
  const done = FINISHED.has(task.work?.stage ?? '') ? (task.progress?.doneSoFar.trim() ?? '') : '';
  if (said === '' && done === '') return null;
  return [
    ...(said === '' ? [] : [section('What came out', said)]),
    ...(done === '' || done === said ? [] : [section('What was done', done)]),
  ].join('\n');
};
