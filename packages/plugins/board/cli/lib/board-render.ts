import {
  ADMIN_TOKEN_ACTOR_WORDS,
  type AskRef,
  boardEventActor,
  type BoardCounts,
  type BoardProject,
  type BoardResponse,
  type TaskEvent,
  type TaskRef,
  type TaskView,
  describeTaskEvent,
  formatAskRef,
  formatTaskRef,
  type Lane,
  type LaneSet,
  type PrLink,
  writtenProgressParts,
} from '../../contract/index.ts';
import { livePrs, prHistory } from '../../contract/pr-selection.ts';

/** How a ferret id reads: its name when the directory knows it, else the id itself. */
export type FerretNames = (ferretId: string) => string;

const ELLIPSIS = '…';

const clip = (text: string, width: number): string =>
  text.length <= width ? text : `${text.slice(0, Math.max(0, width - 1))}${ELLIPSIS}`;

const cell = (value: string): string => value.replace(/\|/gu, '\\|').replace(/\s*\n\s*/gu, ' ');

const refOf = (ref: TaskRef): string => formatTaskRef(ref);

const laneOf = (laneSet: LaneSet | null | undefined, id: string): Lane | undefined =>
  laneSet?.lanes.find(lane => lane.id === id);

/** A lane's display name, falling back to its id when the lane set no longer has it. */
export const laneName = (laneSet: LaneSet | null | undefined, id: string): string => laneOf(laneSet, id)?.name ?? id;

// ─── one task's face ───────────────────────────────────────────────────────────────────────────

/** The PR state a row shows: the newest linked PR, in the words the `--pr` filter uses. */
export function prLabel(prs: readonly PrLink[]): string {
  const pr = prs.at(-1);
  if (pr === undefined) return 'no PR';
  const base = `PR #${String(pr.number)}`;
  if (pr.state === 'merged')
    return pr.releasedIn === null ? `${base} merged` : `${base} released ${pr.releasedIn.version}`;
  if (pr.state === 'closed') return `${base} closed`;
  if (pr.state === 'unknown') return `${base} linked`;
  if (pr.draft) return `${base} draft`;
  return pr.checks === 'failing' ? `${base} open, CI red` : `${base} open`;
}

/** The one word for how the task is doing: a block beats the derived activity. A task never waits on the owner itself. */
export function activityLabel(task: TaskView): string {
  if (task.dropped !== null) return 'dropped';
  if (task.blocked !== null) return 'blocked';
  if (task.blockedBy.length > 0) return 'blocked by deps';
  return task.activity;
}

/** `owner→assignee`, or just the owner while nobody else has it. */
export function whoLabel(task: TaskView, names: FerretNames): string {
  const owner = names(task.owner);
  return task.assignee === null || task.assignee === task.owner ? owner : `${owner}→${names(task.assignee)}`;
}

// ─── the board ─────────────────────────────────────────────────────────────────────────────────

const countsLine = (counts: BoardCounts): string =>
  [
    `${String(counts.closedHidden)} closed hidden`,
    `${String(counts.stale)} stale`,
    `${String(counts.orphaned)} orphaned`,
    `${String(counts.active)} active`,
  ].join(' · ');

interface LaneGroup {
  readonly id: string;
  readonly name: string;
  readonly cards: readonly TaskView[];
}

interface ProjectGroup {
  readonly name: string;
  readonly lanes: readonly LaneGroup[];
}

const byOrder = (left: TaskView, right: TaskView): number =>
  (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER) ||
  Number(left.id.slice(1)) - Number(right.id.slice(1));

/** Tasks grouped by project, then by lane in the project's Kanban order; lanes with no task are left out. */
function groupBoard(response: BoardResponse, projects: readonly BoardProject[]): readonly ProjectGroup[] {
  const known = new Map(projects.map(project => [project.id, project]));
  const groups: ProjectGroup[] = [];
  const projectIds = [...new Set([...projects.map(project => project.id), ...response.cards.map(c => c.projectId)])];
  for (const projectId of projectIds) {
    const tasks = response.cards.filter(task => task.projectId === projectId);
    if (tasks.length === 0) continue;
    const laneSet =
      response.laneSet?.projectId === projectId ? response.laneSet : (known.get(projectId)?.laneSet ?? null);
    const ordered = (laneSet?.lanes ?? []).map(lane => lane.id);
    const stray = [...new Set(tasks.map(task => task.laneId))].filter(id => !ordered.includes(id));
    const lanes = [...ordered, ...stray]
      .map(id => ({
        id,
        name: laneName(laneSet, id),
        cards: tasks.filter(task => task.laneId === id).sort(byOrder),
      }))
      .filter(lane => lane.cards.length > 0);
    groups.push({ name: known.get(projectId)?.name ?? projectId, lanes });
  }
  return groups;
}

const headerLine = (response: BoardResponse, projects: readonly BoardProject[], label: string): string => {
  const scope = response.projectId === null ? label : (projects.find(p => p.id === response.projectId)?.name ?? label);
  return `${scope} — ${String(response.cards.length)} tasks · ${countsLine(response.counts)}`;
};

const quarantineNotes = (response: BoardResponse): string[] =>
  response.quarantined.map(task => `! ${task.id} could not be read (${task.reason})`);

/** The board as text: one header with the counts, then each lane with its tasks, one row per task. */
export function renderBoard(
  response: BoardResponse,
  projects: readonly BoardProject[],
  names: FerretNames,
  label: string,
): string {
  const lines = [headerLine(response, projects, label)];
  const groups = groupBoard(response, projects);
  const titleWidth = Math.min(48, Math.max(0, ...response.cards.map(task => task.title.length)));
  const idWidth = Math.max(0, ...response.cards.map(task => formatTaskRef(task).length));
  const showProject = groups.length > 1;
  for (const group of groups) {
    if (showProject) lines.push('', `# ${group.name}`);
    for (const lane of group.lanes) {
      lines.push('', `${lane.name} (${String(lane.cards.length)})`);
      for (const task of lane.cards) {
        lines.push(
          [
            `  ${formatTaskRef(task).padEnd(idWidth)}`,
            clip(task.title, titleWidth).padEnd(titleWidth),
            whoLabel(task, names),
            activityLabel(task),
            prLabel(livePrs(task)),
          ].join('  '),
        );
      }
    }
  }
  if (response.cards.length === 0) lines.push('', 'no tasks match');
  if (response.nextCursor !== null) lines.push('', 'more tasks exist than this page holds');
  lines.push(...quarantineNotes(response));
  return lines.join('\n');
}

/** The same board as a markdown status report: a heading per lane and a table of its tasks. */
export function renderBoardMarkdown(
  response: BoardResponse,
  projects: readonly BoardProject[],
  names: FerretNames,
  label: string,
): string {
  const lines = [`# ${headerLine(response, projects, label)}`];
  const groups = groupBoard(response, projects);
  const showProject = groups.length > 1;
  for (const group of groups) {
    if (showProject) lines.push('', `## ${group.name}`);
    for (const lane of group.lanes) {
      lines.push(
        '',
        `${showProject ? '###' : '##'} ${lane.name} (${String(lane.cards.length)})`,
        '',
        '| Task | Title | Who | Activity | PR |',
        '| --- | --- | --- | --- | --- |',
      );
      for (const task of lane.cards) {
        lines.push(
          `| ${formatTaskRef(task)} | ${cell(task.title)} | ${cell(whoLabel(task, names))} | ${activityLabel(task)} | ${prLabel(livePrs(task))} |`,
        );
      }
    }
  }
  if (response.cards.length === 0) lines.push('', 'No tasks match.');
  return lines.join('\n');
}

// ─── one task in full ──────────────────────────────────────────────────────────────────────────

/** Who a line is by: the reporter of a reported trigger, else the actor (`boardEventActor`). */
const actorLabel = (event: TaskEvent, names: FerretNames): string => {
  const actor = boardEventActor(event);
  if (actor.kind === 'ferret') return names(actor.ferret);
  // The daemon's own act, with the ferret whose session caused it: "daemon via lanie" (the id when unnamed).
  if (actor.kind === 'daemon')
    return actor.ferret === undefined ? actor.kind : `${actor.kind} via ${names(actor.ferret)}`;
  return actor.kind === 'owner' && actor.via === 'admin-token' ? ADMIN_TOKEN_ACTOR_WORDS : actor.kind;
};

/** One history line's wording, as the protocol spells it for every surface. */
export const describeEvent = (event: TaskEvent, laneSet: LaneSet | null, names: FerretNames): string =>
  describeTaskEvent(event, id => laneName(laneSet, id), names);

const section = (title: string, body: string): string[] => ['', title, ...body.split('\n').map(line => `  ${line}`)];

/** The written parts of a progress, each label above its text (indented), a blank line between parts. */
const renderProgressParts = (parts: ReturnType<typeof writtenProgressParts>): string =>
  parts
    .map(part =>
      [
        part.label,
        ...part.text
          .trim()
          .split('\n')
          .map(line => `  ${line}`),
      ].join('\n'),
    )
    .join('\n\n');

const agendaList = (refs: readonly AskRef[]): string => refs.map(formatAskRef).join(', ');

/** The terms table: the term column is as wide as the longest term, the meaning follows. */
export function renderTermsTable(terms: TaskView['terms']): string {
  const width = Math.max(...terms.map(entry => entry.term.length));
  return terms.map(entry => `${entry.term.padEnd(width)}  ${entry.meaning}`).join('\n');
}

/**
 * The whole task: its ask first (the owner's words, verbatim), then why it exists, what a newcomer needs,
 * the glossary, the brief, how the owner tests it, how it relates to other tasks, and its history. Empty parts
 * are left out.
 */
export function renderTask(
  task: TaskView,
  laneSet: LaneSet | null,
  children: readonly TaskView[],
  names: FerretNames,
): string {
  const lines: string[] = [
    `${formatTaskRef(task)}  ${task.title}  [${task.kind}]`,
    `lane      ${laneName(laneSet, task.laneId)}  ·  ${activityLabel(task)}  ·  workflow ${task.workflow}`,
    `who       ${whoLabel(task, names)}`,
    `project   ${task.projectId}`,
  ];
  if (task.summary !== '') lines.push(`summary   ${task.summary}`);
  if (task.parent !== null) lines.push(`parent    ${refOf(task.parent)}`);
  if (task.shippedIn !== null) lines.push(`shipped   ${task.shippedIn.version}`);
  if (task.suggestedLane !== null) lines.push(`suggests  ${laneName(laneSet, task.suggestedLane)}`);
  if (task.blocked !== null) lines.push(`blocked   ${task.blocked.reason}`);
  if (task.dropped !== null) lines.push(`dropped   ${task.dropped.reason}`);

  const progress = writtenProgressParts(task.progress);
  if (progress.length > 0) lines.push(...section('Progress', renderProgressParts(progress)));
  lines.push(...section('Ask', `${task.ask.text}\n— ${task.ask.source}`));
  for (const clarification of task.clarifications) {
    lines.push(...section('Clarified', `${clarification.text}\n— ${clarification.source}`));
  }
  if (task.premise !== '') lines.push(...section('Premise', task.premise));
  if (task.context !== '') lines.push(...section('Context', task.context));
  if (task.terms.length > 0) lines.push(...section('Terms', renderTermsTable(task.terms)));
  if (task.brief !== '') lines.push(...section('Brief', task.brief));
  if (task.howToTest !== '') lines.push(...section('How to test', task.howToTest));

  if (children.length > 0 || task.rollup.children > 0) {
    const roll = `${String(task.rollup.children)} children, ${String(task.rollup.active)} active`;
    const rows = children.map(
      child => `${formatTaskRef(child)}  ${child.title}  (${laneName(laneSet, child.laneId)}, ${activityLabel(child)})`,
    );
    lines.push(...section(`Children — ${roll}`, rows.length > 0 ? rows.join('\n') : 'not on this board'));
  }
  if (task.dependsOn.length > 0) {
    const waiting = new Set(task.blockedBy.map(refOf));
    const rows = task.dependsOn.map(dependency => {
      const flag =
        dependency.override === undefined ? (waiting.has(refOf(dependency.task)) ? 'waiting' : 'done') : 'overridden';
      return `${refOf(dependency.task)}  until ${dependency.until}  (${flag})`;
    });
    lines.push(...section('Depends on', rows.join('\n')));
  }
  if (task.blocks.length > 0) lines.push(...section('Blocks', task.blocks.map(refOf).join(', ')));

  const linkRows = [
    ...prHistory(task).map(pr => `pr      ${pr.url}  (${prLabel([pr])})`),
    ...(task.links.branch === null ? [] : [`branch  ${task.links.branch}`]),
    ...task.links.commits.map(commit => `commit  ${commit}`),
    ...task.links.docs.map(doc => `doc     ${doc}`),
  ];
  if (linkRows.length > 0) lines.push(...section('Links', linkRows.join('\n')));
  if (task.files.length > 0) lines.push(...section('Files', task.files.join('\n')));
  // The agenda items that carry the task: its asks ride them, the task only names them.
  if (task.openAsks.length > 0) lines.push(...section('On the agenda', agendaList(task.openAsks)));

  const history = task.history.map(
    event =>
      `${String(event.seq).padStart(3)}  ${event.at}  ${actorLabel(event, names)}  ${describeEvent(event, laneSet, names)}`,
  );
  lines.push(...section('History', history.join('\n')));
  return lines.join('\n');
}

// ─── what a write did ──────────────────────────────────────────────────────────────────────────

export type BoardVerb =
  | 'create'
  | 'move'
  | 'trigger'
  | 'focus'
  | 'block'
  | 'unblock'
  | 'depend'
  | 'undepend'
  | 'drop'
  | 'reopen'
  | 'clarify'
  | 'link'
  | 'patch'
  | 'assign'
  | 'claim'
  | 'adopt'
  | 'note'
  | 'order'
  | 'reparent'
  | 'file'
  | 'edit'
  | 'refile'
  | 'progress'
  | 'visibility';

const PAST: Readonly<Record<BoardVerb, string>> = {
  create: 'created',
  move: 'moved',
  trigger: 'event reported',
  focus: 'is now your focus',
  block: 'blocked',
  unblock: 'unblocked',
  depend: 'dependency recorded',
  undepend: 'dependency removed',
  drop: 'dropped',
  reopen: 'reopened',
  clarify: 'clarified',
  link: 'linked',
  assign: 'assigned',
  claim: 'claimed',
  adopt: 'adopted',
  note: 'noted',
  order: 'ranked',
  reparent: 're-parented',
  file: 'file recorded',
  edit: 'edited',
  patch: 'patched',
  refile: 'refiled',
  progress: 'progress written',
  visibility: 'visibility changed',
};

/** One line that says what the verb did and where the task stands now. */
export function renderActed(verb: BoardVerb, task: TaskView, laneSet: LaneSet | null, names: FerretNames): string {
  return `${formatTaskRef(task)} ${PAST[verb]} — ${laneName(laneSet, task.laneId)}, ${whoLabel(task, names)}, ${activityLabel(task)}`;
}
