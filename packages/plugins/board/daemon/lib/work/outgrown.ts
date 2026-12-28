/**
 * A TINY TASK THAT GROWS (docs/board.md "A tiny task that grows"). Tiny is what a ferret says BEFORE it changes a file, and such a task has no plan and no yes. When
 * it turns out larger there is a way back: its ferret triages it again and it stands at triage, on the way to its plan. What was changed stays. It is never a way to
 * something smaller, and it takes back no yes: a task with one is not here.
 *
 * AND ONE QUESTION, ONCE, before it counts as done: the Board counts what was really changed. Over the line, or in a file whose name speaks of the sign-in, money, going
 * live or stored data, or with a whole file deleted, its ferret is asked whether it is still the change it triaged. Done said again goes through: nothing is refused for its size, and the story keeps
 * the numbers. It is a net with holes: a name need not say what a file does, and nothing here sees that a program deletes something kept.
 *
 * Pure and total: no store, no clock. The service is `outgrown-service.ts`.
 */
import {
  formatTaskRef,
  MAX_TASK_NOTE_LENGTH,
  type Task,
  type TaskEvent,
  type TriageRecord,
} from '../../../contract/index.ts';
import { isTestPath, type NeverTiny, pathTouches, type Touched } from './never-small.ts';
import { type ChangedFile, named, plural, type RealChange } from './real-change.ts';

/**
 * WHERE TINY ENDS, in numbers. A first guess from about ten real runs in one small shop (28 Dec 2026): the right tiny ones changed 1 file and 2 to 6 lines, the
 * one that had grown 2 files and 21 lines. `docs/board.md` and the start text of a ferret say the same numbers, and a row reads them against these.
 */
export const TINY_LINES = 60;
/** More files than this AND more lines than {@link TINY_FILES_LINES}: together, for two files of one line each are still tiny. */
export const TINY_FILES = 1;
export const TINY_FILES_LINES = 15;

/** At work with no plan because its own triage called it tiny. A part was sized with the task it is a part of, and what stops a harm goes first. */
export const isTinyAtWork = (task: Task): boolean =>
  task.dropped === null &&
  task.work.stage === 'work' &&
  task.work.triage?.quick === true &&
  task.work.triage.size === 'tiny' &&
  (task.work.kind === 'make' || task.work.kind === 'act') &&
  task.work.origin?.kind !== 'part' &&
  task.work.origin?.kind !== 'mitigation' &&
  task.work.spec?.approved === undefined;

/** Whether a triage says more than "tiny, low risk, no loop": anything less would send the task straight back to work. */
const saysMore = (record: TriageRecord, looped: boolean): boolean =>
  looped || record.size !== 'tiny' || record.risk.level !== 'low' || record.risk.tags.length > 0;

/** Why it went back, as its story says it. */
export const GREW_REASON = 'it turned out larger than tiny: it gets a plan now, and what was changed stays';

/** `task` back at triage when `record` says that it grew; `undefined`: it is no tiny task at work, or the record says nothing larger. A done kept on it was one of the tiny task. */
export const backToTriage = (task: Task, record: TriageRecord, looped: boolean): Task | undefined => {
  if (!isTinyAtWork(task) || !saysMore(record, looped)) return undefined;
  const { doneSignalledAt: _done, ...work } = task.work;
  return { ...task, work: { ...work, stage: 'triage' } };
};

const LOCK_FILE =
  /(?:^|\/)(?:bun\.lockb?|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|deno\.lock|go\.sum|[^/]+\.lock)$/iu;
/** What a program writes: built output, generated code, a snapshot. */
const MADE_FILE =
  /(?:^|\/)(?:dist|build|out|coverage|node_modules|__generated__|generated)\/|\.(?:gen|generated|min)\.[^/]+$|\.(?:snap|map)$/iu;
const counts = (path: string): boolean => !isTestPath(path) && !LOCK_FILE.test(path) && !MADE_FILE.test(path);

/** What was really changed, without tests, lock files and made files. */
export interface Size {
  readonly files: readonly ChangedFile[];
  readonly lines: number;
  readonly touches?: { readonly what: Touches; readonly paths: readonly string[] };
}
type Touches = Touched | NeverTiny;

/** What it is asked about when it touches more than one. */
const TOUCHED_FIRST: readonly Touches[] = [
  'the sign-in',
  'money',
  'deleting something',
  'going live',
  'how data is stored',
];

/** The size of a change, committed or not; `undefined`: git could not count it, which is never "nothing changed". */
export const sizeOf = (change: RealChange): Size | undefined => {
  if (change.kind !== 'read') return undefined;
  const byPath = new Map<string, number>();
  for (const file of [...change.files, ...(change.loose ?? [])])
    if (counts(file.path)) byPath.set(file.path, (byPath.get(file.path) ?? 0) + file.lines);
  const files = [...byPath].map(([path, lines]) => ({ path, lines }));
  const touched: readonly { readonly path: string; readonly what: Touches | undefined }[] = [
    ...files.map(({ path }) => ({ path, what: pathTouches(path) })),
    ...(change.gone ?? []).filter(counts).map(path => ({ path, what: 'deleting something' as const })),
  ];
  const what = TOUCHED_FIRST.find(each => touched.some(file => file.what === each));
  return {
    files,
    lines: files.reduce((sum, file) => sum + file.lines, 0),
    ...(what === undefined
      ? {}
      : { touches: { what, paths: touched.filter(file => file.what === what).map(file => file.path) } }),
  };
};

/** Whether its ferret is asked about it. */
export const isOutgrown = ({ files, lines, touches }: Size): boolean =>
  lines > TINY_LINES || (files.length > TINY_FILES && lines > TINY_FILES_LINES) || touches !== undefined;

const inNumbers = ({ files, lines }: Size): string => `${plural(files.length, 'file')} and ${plural(lines, 'line')}`;

const TOUCHES_IT = (what: Touches): string =>
  what === 'deleting something' ? 'it deletes whole files' : `it touches ${what}`;
const ASKED = 'asked its ferret whether it is still tiny: ';
const UNCOUNTED = 'whether it is still tiny was not asked, for its change was not counted: ';
const isLine = (event: TaskEvent, begins: readonly string[]): boolean =>
  event.type === 'note' && event.actor.kind === 'daemon' && begins.some(each => event.text.startsWith(each));
const hasLine = ({ history }: Pick<Task, 'history'>, begins: readonly string[]): boolean =>
  history.some(event => isLine(event, begins));
/** The Board's question to its ferret, as it stands in the story. */
export const isAskedLine = (event: TaskEvent): boolean => isLine(event, [ASKED]);
export const askedNote = (size: Size): string =>
  `${ASKED}${inNumbers(size)} without tests (${named(size.files.map(file => file.path))})${size.touches === undefined ? '' : `; ${TOUCHES_IT(size.touches.what)}`}`.slice(
    0,
    MAX_TASK_NOTE_LENGTH,
  );
/** Whether its ferret got the question. */
export const wasAsked = (task: Pick<Task, 'history'>): boolean => hasLine(task, [ASKED]);
export const uncountedNote = (why: string): string => `${UNCOUNTED}${why}`.slice(0, MAX_TASK_NOTE_LENGTH);

/** Whether the question was asked already, or could not be: it is once a task, by the Board's own line in its story. */
export const wasLookedAt = (task: Pick<Task, 'history'>): boolean => hasLine(task, [ASKED, UNCOUNTED]);

/** Whether the owner sized it himself: then nobody asks whether it is tiny. */
export const sizedByOwner = (task: Pick<Task, 'history'>): boolean =>
  task.history.findLast(event => event.type === 'triaged')?.actor.kind === 'owner';

/** What a change there would mean, for the sharper question: the owner's four. How data is stored is as small as its ferret says. */
const MEANS: Readonly<Partial<Record<Touches, string>>> = {
  'the sign-in': 'Does it change who gets in?',
  money: 'Does it change what somebody pays or gets?',
  'deleting something': 'Does it take away something that somebody keeps or still uses?',
  'going live': 'Does it change what goes live, or how?',
};

/**
 * The question, with both commands. `loops`: loop or no loop is asked at a triage here. `ends`: it was about to end, so "done" once more is the answer; else it
 * still works, or the owner is still asked something about it, and "done" would end it too early.
 */
export const stillTinyWords = (
  task: Pick<Task, 'id' | 'work'>,
  size: Size,
  { loops, ends }: { readonly loops: boolean; readonly ends: boolean },
): string => {
  const { touches } = size;
  const means = touches === undefined ? undefined : MEANS[touches.what];
  const loop = loops && task.work.kind === 'make' ? ' --loop <yes|no> --loop-why "<one line>"' : '';
  const again = `\`fy task triage ${task.id} --kind ${task.work.kind} --size small --risk ${means === undefined ? 'low' : 'medium'}${loop}\``;
  const say = ends ? 'say done again' : 'say so';
  const answer = ends
    ? `\`fy task stage ${task.id} done --reason "still the change I triaged"\`.`
    : `\`fy task note ${task.id} "still the change I triaged"\`. That ends nothing yet.`;
  return [
    `You called ${formatTaskRef(task)} tiny. Since then git counts ${inNumbers(size)} in your folder, without tests, edits of others there too (${named(size.files.map(file => file.path))}).`,
    ...(touches === undefined ? [] : [`${TOUCHES_IT(touches.what).replace('it', 'It')} (${named(touches.paths)}).`]),
    ...(means === undefined
      ? [
          `Is it still the change you triaged? Then ${say}:`,
          answer,
          'Larger, or done another way than you meant? Triage',
        ]
      : [means, `If not, ${say}:`, answer, 'If it does, or it is larger than you meant: triage']),
    `it again and it gets its plan: ${again}. What you changed stays. You are asked this once.`,
  ].join(' ');
};

/** Why a triage that says "tiny" once more is refused at work. */
export const stillTinySentence = (task: Pick<Task, 'id'>): string =>
  `${formatTaskRef(task)} is at work as a tiny task already, so there is nothing to triage: go on with it. If it turned out larger, say so (at least --size small), and it gets its plan`;
