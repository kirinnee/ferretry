import type { CauseActor, CauseRecord } from '../../../contract/causes.ts';
import {
  endedWhy as sharedEndedWhy,
  type FerretLiveRead,
  type FerretSummary,
  ferretHeadline,
} from '../../../contract/index.ts';
import type { ICellColour } from './ports.ts';

/** The one state a ferret leaves only by a resume; `ps` hides it unless asked for everything. */
export const TERMINAL_STATUSES: readonly string[] = ['stopped'];

/** `hadi` → `Hadi`, `mary-jane` → `Mary-Jane`: how every surface shows a first name. */
export function displayName(callsign: string): string {
  return callsign
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('-');
}

/**
 * Why a stopped ferret ended, as lines a person reads, when nobody chose it to: the terminal vanished, a signal or a
 * non-zero exit ended the agent, or the harness left on its own; and what the harness said last, when the caller read
 * it (`lastWords`: the stored last screen, read through its gated, re-masked route; it is never on the record).
 * A stop, a `signal done` and a launch that never ran say nothing here (the state already does). Empty for a live ferret.
 */
function endedLines(view: FerretSummary, lastWords: string | undefined): string[] {
  const why = endedWhy(view);
  if (why === undefined) return [];
  const words =
    lastWords === undefined ? [] : [`  its last words:`, ...lastWords.split('\n').map(line => `    ${line}`)];
  return [`  ended: ${why}`, ...words];
}

/** Who a cause was by, in the words a person reads: the owner is "you". */
function causeWho(actor: CauseActor): string {
  switch (actor.kind) {
    case 'owner':
      return 'you';
    case 'ferret':
      return `ferret ${actor.id}`;
    case 'warden':
      return 'the Warden';
    case 'plugin':
      return `the ${actor.id} plugin`;
    case 'daemon':
      return 'the daemon';
    case 'reboot':
      return 'a reboot';
  }
}

/** The latest starts, stops and revives of a ferret, each with who asked and why (empty when none is kept). */
function causeLines(causes: readonly CauseRecord[] | undefined): string[] {
  if (causes === undefined || causes.length === 0) return [];
  return [
    '  latest starts and stops:',
    ...causes.map(cause => `    ${cause.at}  ${cause.act} by ${causeWho(cause.actor)}: ${cause.reason}`),
  ];
}

/** The short reason a stopped ferret's end was nobody's choice (the contract's one sentence), or `undefined` (a live ferret, a stop, a finish). */
const endedWhy = (view: FerretSummary): string | undefined =>
  view.state === 'stopped' ? sharedEndedWhy(view.cause) : undefined;

/**
 * The `ps` STATE cell: the state, and in a few words what sets it apart: an idle ferret that declared a wait is
 * `waiting`; a stopped one that said `signal done` (`finishedAt`) is `completed`, one whose launch never ran is `failed`, one that
 * ended by itself says how; an ordinary stop stays bare.
 */
function stateCell(view: FerretSummary): string {
  const cause = view.cause;
  if (view.state === 'idle') return view.waiting === undefined ? view.state : `${view.state} (waiting)`;
  // Still `starting` with a wait: it is in the start line, and says what it waits for and where it stands.
  if (view.state === 'starting' && view.waiting?.condition !== undefined) return view.waiting.condition;
  if (view.state !== 'stopped') return view.state;
  if (view.finishedAt !== undefined) return `${view.state} (completed)`;
  if (cause === undefined) return view.state;
  switch (cause.kind) {
    // Only `signal done` stamps this cause, and a failure by `signal help` is a plain `stopped`. A `completed` cause with no
    // `finishedAt` is a done whose write was interrupted: only `finishedAt` (above) is evidence of a finish, so the bare state.
    case 'completed':
      return view.state;
    case 'start_failed':
      return `${view.state} (failed)`;
    case 'stopped':
      return view.state;
    case 'signal':
      return `${view.state} (signal ${cause.signal})`;
    case 'agent_crashed':
      return `${view.state} (exit ${cause.exitCode})`;
    case 'clean_exit':
      return `${view.state} (exited)`;
    case 'login_ended':
      return `${view.state} (login ended)`;
    case 'tmux_crashed':
      return `${view.state} (terminal crashed)`;
    default:
      return `${view.state} (terminal gone)`;
  }
}

/** `84000` → `84K`, `1200000` → `1.2M`: how a token count reads in one line. */
function tokens(count: number): string {
  if (count >= 1_000_000) return `${Number((count / 1_000_000).toFixed(1))}M`;
  return count >= 1_000 ? `${Math.round(count / 1_000)}K` : String(count);
}

/** One quiet line when the start went past the model advice: "Opus 5.6 instead of Sonnet 5.5: <reason>", the reason as the ferret wrote it. */
function modelCheckLine(view: FerretSummary): string[] {
  const note = view.modelCheck;
  if (note === undefined) return [];
  return [`  ${note.asked ?? 'a model of its own'} instead of ${note.recommended ?? 'the recommended one'}: ${note.reason}`];
}

/** What `status` says beside the record: the model it runs, how many turns, how full its context is, what it waits on. */
function detailLines(view: FerretSummary, live: FerretLiveRead | undefined): string[] {
  const model = view.observedModel ?? view.model;
  const how = [view.effort === undefined ? '' : `effort ${view.effort}`, view.fast === true ? 'fast' : ''].filter(
    part => part !== '',
  );
  const context =
    live?.contextPercent === null || live?.contextPercent === undefined
      ? undefined
      : `context ${Math.round(live.contextPercent)}%${
          live.contextTokens === null || live.contextWindow === null
            ? ''
            : ` (${tokens(live.contextTokens)} of ${tokens(live.contextWindow)})`
        }`;
  const turns = live?.turns === null || live?.turns === undefined ? undefined : `turn ${live.turns}`;
  const wait = view.waiting;
  return [
    ...(model === undefined ? [] : [`  model ${model}${how.length === 0 ? '' : ` (${how.join(', ')})`}`]),
    ...(turns === undefined && context === undefined ? [] : [`  ${[turns, context].filter(Boolean).join('; ')}`]),
    ...(wait === undefined
      ? []
      : view.state === 'starting' && wait.condition !== undefined
        ? [`  ${wait.condition}`]
        : [
            `  waiting${wait.condition === undefined ? '' : ` on ${wait.condition}`}${
              wait.peerName === undefined ? '' : ` for ${wait.peerName}`
            }${wait.until === undefined ? '' : ` until ${wait.until}`}`,
          ]),
    ...(view.task === undefined && view.title === undefined
      ? []
      : [`  task ${[view.task, view.title].filter(Boolean).join(': ')}`]),
    ...modelCheckLine(view),
  ];
}

/** The one line that says a ferret is parked on a question, beside its state (`idle` alone would read as "nothing needed"). */
const QUESTION_LINE = '  waiting for you: a question stands';

/** The single-ferret detail block printed by `status`, `start`, `resume` and `rename --json`-less answers. */
export function renderFerret(
  view: FerretSummary,
  lastWords?: string,
  live?: FerretLiveRead,
  causes?: readonly CauseRecord[],
  parked?: boolean,
): string[] {
  return [
    ferretHeadline(view),
    `  ${view.folder ?? `${view.machineFolder ?? ''} on a linked machine`}`,
    `  ${view.state} since ${view.stateAt}; started ${view.createdAt}`,
    ...(parked === true ? [QUESTION_LINE] : []),
    ...detailLines(view, live),
    ...endedLines(view, lastWords),
    ...causeLines(causes),
  ];
}

const TABLE_HEADER = [
  'TEAMMATE',
  'ID',
  'STATE',
  'HARNESS',
  'RUNTIME',
  'MODEL',
  'MODE',
  'ROLE',
  'PACK',
  'PARENT',
  'TASK',
  'LABEL',
] as const;

/** The PIN column's mark: this ferret is pinned to the top of the sidebar. */
const PINNED_MARK = '*';

/** A listed ferret, with the pin mark the fleet list may carry. */
export type ListedFerret = FerretSummary;

/**
 * The `ps` table.
 *
 * Column widths are measured from the data — fixed widths misalign the moment a value outgrows them — and the
 * variable-length column sits last, where it is never padded. A leading PIN column marks the pinned ferrets and
 * appears only while one is listed, so a fleet with no pins reads exactly as it always has. A running ferret with no
 * runtime of its own is the cell a reader must notice, painted amber after padding.
 */
export function renderSessionTable(views: readonly ListedFerret[], colour: ICellColour): string[] {
  const showPins = views.some(view => view.pinnedAt !== undefined);
  const header: readonly string[] = showPins ? ['PIN', ...TABLE_HEADER] : TABLE_HEADER;
  const rows = views.map(view => [
    ...(showPins ? [view.pinnedAt === undefined ? '' : PINNED_MARK] : []),
    view.name,
    view.id,
    stateCell(view),
    view.harness,
    view.runtime ?? '-',
    view.observedModel ?? view.model ?? '-',
    view.mode ?? '-',
    view.role,
    view.pack ?? '-',
    view.parent ?? '-',
    view.task ?? '-',
    view.label ?? '-',
  ]);
  const runtimeColumn = header.indexOf('RUNTIME');
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map(cells => (cells[column] ?? '').length)),
  );
  const render = (cells: readonly string[], amber: boolean): string =>
    cells
      .map((cell, column) => {
        const padded = column === cells.length - 1 ? cell : cell.padEnd(widths[column] ?? 0);
        return column === runtimeColumn && amber ? colour.amber(padded) : padded;
      })
      .join('  ');
  return [
    render(header, false),
    ...rows.map((cells, index) => {
      const view = views[index];
      return render(cells, view !== undefined && view.runtime === undefined && !TERMINAL_STATUSES.includes(view.state));
    }),
  ];
}
