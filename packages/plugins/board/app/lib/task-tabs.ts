/**
 * THE TABS OF A TASK'S PAGE: which there are, in the one order every task draws them, and which is open first. A tab is there only when the task
 * has something for it. The one open first is the one that matters where the task stands: its spec while the spec is made, its plans (or, for
 * work in one piece, where the work stands) while it is worked on, its result once it is built. Pure.
 */
export const TASK_TABS = [
  { key: 'task', title: 'Task' },
  { key: 'design', title: 'Design' },
  { key: 'spec', title: 'Spec' },
  { key: 'plans', title: 'Plans' },
  { key: 'from-discovery', title: 'From discovery' },
  { key: 'discovery', title: 'Discovery' },
  { key: 'result', title: 'Result' },
  { key: 'triage', title: 'Triage' },
  { key: 'related', title: 'Related' },
  { key: 'history', title: 'History' },
  { key: 'fields', title: 'All fields' },
] as const;
export type TaskTabKey = (typeof TASK_TABS)[number]['key'];

/** What each stage wants to show, the best first; a stage that is not here opens the first tab there is. */
const WANTED: Readonly<Record<string, readonly TaskTabKey[]>> = {
  discovery: ['design', 'discovery'],
  spec: ['spec', 'from-discovery'],
  plans: ['plans', 'spec'],
  work: ['plans', 'task', 'spec'],
  built: ['result', 'task', 'spec'],
  proven: ['result', 'task', 'spec'],
  done: ['result', 'task', 'spec'],
};

/** What a finished Discovery wants to show: its answer, whichever stage it ended at. */
const ANSWERED: readonly TaskTabKey[] = ['discovery', 'design'];
const ENDED: ReadonlySet<string> = new Set(['built', 'proven', 'done']);

export const firstTab = (stage: string, there: readonly TaskTabKey[], isDiscovery = false): TaskTabKey =>
  [...(isDiscovery && ENDED.has(stage) ? ANSWERED : []), ...(WANTED[stage] ?? [])].find(key => there.includes(key)) ??
  there[0] ??
  'fields';
