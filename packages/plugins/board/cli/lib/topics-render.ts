import {
  type DecisionsResponse,
  type TopicMoveResponse,
  type TopicTreeResponse,
  formatTaskRef,
} from '../../contract/index.ts';
import { askReference, topicReference } from '@ferretry/core-asks/contract/v2';

const waitsText = (waits: TopicTreeResponse['todo'][number]['waits']): string =>
  waits.length === 0
    ? ''
    : `  waits: ${waits.map(wait => (wait.on === undefined ? (wait.note ?? wait.kind) : `${wait.kind} ${formatTaskRef({ id: wait.on })}`)).join(', ')}`;

/** The topic, its counts and its live to-do list: the same list an agent and the topic page draw. */
export const renderTopicTasks = (tree: TopicTreeResponse): string => {
  const { topic, counts } = tree;
  const lines = [
    `${topicReference(topic.id)} ${topic.title}${topic.state === 'archived' ? ' (archived)' : ''}${topic.lead === undefined ? '' : ` · lead ${topic.lead}`}`,
    `${counts.open} open · ${counts.closed} closed · ${counts.total} in all${tree.truncated ? ' (cut: more tasks hang on this topic than are listed)' : ''}`,
    `lanes: ${
      Object.entries(tree.lanes)
        .map(([lane, count]) => `${lane} ${count}`)
        .join(' · ') || 'none'
    }`,
    '',
    tree.todo.length === 0 ? 'nothing open' : 'to do:',
    ...tree.todo.map(
      item =>
        `  ${formatTaskRef(item)} [${item.stage ?? item.lane}] ${item.title}${item.who === null ? '' : ` — ${item.who}`}${waitsText(item.waits)}`,
    ),
  ];
  return lines.join('\n');
};

export const renderDecisions = (answer: DecisionsResponse): string => {
  if (answer.decisions.length === 0)
    return answer.topic === undefined
      ? 'no owner decisions are open'
      : `no owner decisions are open on ${topicReference(answer.topic)}`;
  return answer.decisions
    .map((decision, at) => {
      const asked =
        decision.ask === null
          ? `${decision.kind}, asked nowhere yet`
          : `${askReference(decision.ask.id)} ${decision.ask.title}`;
      return `${at + 1}. ${asked}\n   frees ${decision.frees.length} (weight ${decision.weight}): ${decision.frees.map(id => formatTaskRef({ id })).join(' ')}`;
    })
    .join('\n');
};

export const renderMove = (answer: TopicMoveResponse): string => {
  const names = (ids: readonly string[]): string => ids.map(id => formatTaskRef({ id })).join(' ');
  return [
    `${answer.moved.length === 0 ? 'moved nothing' : `moved ${names(answer.moved)}`} from ${topicReference(answer.from)} to ${topicReference(answer.to)}`,
    ...(answer.already.length === 0 ? [] : [`already there: ${names(answer.already)}`]),
  ].join('\n');
};
