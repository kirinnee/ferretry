import type { Archivable, RetentionAction, RetentionCandidate, RetentionOutcome } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { AskId } from '../../../contract/v2/index.ts';

/** What the pruning of topics needs of the topics service (`TopicsService` implements it). */
export interface TopicPruning {
  dueTopics(cutoff: string, limit: number): Promise<readonly { readonly id: string; readonly at: string }[]>;
  isTopic(id: string): Promise<boolean>;
  archiveTopic(id: string, cutoff: string): Promise<'archived' | 'already' | 'gone' | 'in_use'>;
}

/**
 * The Work model prunes a topic: it is archived 7 days after its last agenda closes, ONLY IF no task or watch still runs on it.
 * It rides the kernel's retention runner (docs/retention.md) as part of kind `ask`: the runner's `archiveAfter` for asks (7 d by
 * default) is the age, and the plugin's own `archive` re-asks the board (and, from E12, the watch store) at that moment and refuses (`in_use`,
 * asked again in an hour) while anything runs. Nothing is deleted: an archived topic is read like any other and a write brings it back.
 */
export function withTopics(
  base: Archivable,
  topics: TopicPruning,
  publish: { changed(payload: { readonly ask: AskId }): void; archived(payload: { readonly ask: AskId }): void },
): Archivable {
  // The cutoff each listed topic was due by: the archive decides again against it, inside its own transaction.
  const cutoffs = new Map<string, string>();
  return {
    ...base,
    due: async (action: RetentionAction, cutoff: Instant, limit: number): Promise<readonly RetentionCandidate[]> => {
      const [asks, due] = await Promise.all([
        base.due(action, cutoff, limit),
        action === 'archive' ? topics.dueTopics(cutoff as string, limit) : Promise.resolve([]),
      ]);
      for (const topic of due) cutoffs.set(topic.id, cutoff as string);
      return [...asks, ...due.map(topic => ({ id: topic.id, due: topic.at as Instant }))]
        .sort((a, b) => (a.due === b.due ? (a.id < b.id ? -1 : 1) : a.due < b.due ? -1 : 1))
        .slice(0, limit);
    },
    archive: async (id: string): Promise<RetentionOutcome> => {
      if (!(await topics.isTopic(id))) return await base.archive(id);
      // A topic this job never listed has no cutoff: the empty one is older than every instant, so it is never archived on this word.
      const outcome = await topics.archiveTopic(id, cutoffs.get(id) ?? '');
      switch (outcome) {
        case 'archived':
          publish.archived({ ask: id as AskId });
          return { done: true };
        case 'already':
          return { done: true };
        case 'gone':
          return { done: false, why: 'gone', sentence: `${id} is not a topic on this machine` };
        case 'in_use':
          return {
            done: false,
            why: 'in_use',
            sentence: `${id} still has an open agenda, an open task or watch, or a recent agenda`,
          };
      }
    },
  };
}
