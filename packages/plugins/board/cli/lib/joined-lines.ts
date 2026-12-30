/** What `fy task show` says of the joins a task was in. */
import { formatTaskRef, type TaskView } from '../../contract/index.ts';

/** An instant as the owner reads it: the day and the time in their zone. */
const pacific = (at: string): string =>
  new Date(at).toLocaleString('en-US', {
    timeZone: 'America/Los_Angeles',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

/** The line over a task that was reached by the number of one that was joined into it. */
export const leadsHere = (old: TaskView, end: TaskView): string =>
  `${formatTaskRef(old)} was joined into ${formatTaskRef(end)}. ${formatTaskRef(old)} itself: fy task show ${old.id} --itself`;

/** What a task says of the joins it was in: where it went, and what came to it. */
export const joinedLines = (task: TaskView): readonly { readonly title: string; readonly body: string }[] => [
  ...(task.joinedInto === undefined
    ? []
    : [
        {
          title: `Joined into ${formatTaskRef(task.joinedInto)} "${task.joinedInto.title}"`,
          body: [
            `${task.joinedInto.by} on ${pacific(task.joinedInto.at)}: ${task.joinedInto.why}`,
            ...(task.joinedInto.first === undefined
              ? []
              : [`by way of ${formatTaskRef({ id: task.joinedInto.first })}`]),
            `to take it back until ${pacific(task.joinedInto.until)}: fy task merge --undo ${task.id}`,
          ].join('\n'),
        },
      ]),
  ...(task.joinedFrom ?? []).map(from => ({
    title: `From ${formatTaskRef(from)} "${from.title}"`,
    body: [
      `joined by ${from.by} on ${pacific(from.at)}: ${from.why}`,
      from.ask.text,
      `— ${from.ask.source}`,
      ...(from.brief === '' ? [] : ['brief:', from.brief]),
      ...(from.branch === undefined ? [] : [`branch  ${from.branch}`]),
      ...from.ended.map(pr => `pr      ${pr.url}  (${pr.state} before the join)`),
      `all of it: fy task show ${from.id} --itself · to take it back until ${pacific(from.until)}: fy task merge --undo ${from.id}`,
    ].join('\n'),
  })),
];
