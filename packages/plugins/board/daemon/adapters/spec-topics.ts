import { type AsksApiV2, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import type { BoardProjectId } from '../../contract/index.ts';
import type { AskRef } from '../../contract/index.ts';
import type { SpecTopics, TopicFields } from '../lib/work/spec-service.ts';

/**
 * A topic's owner-written fields (his word on how it runs, and the suggestions he pinned), read from Asks, which owns the topic.
 * A read that fails, a topic that is gone or a build with no topics answers `undefined`: no word, no pins, which is the
 * direction that asks the owner (`autonomy` defaults to `ask`).
 */
/** The ferret name a standing topic of the board carries in a task's `work.topic` (the board is its raiser). */
export const STANDING_TOPIC_FERRET = 'board';

export class AsksSpecTopics implements SpecTopics {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'topicFields' | 'standingTopic'>,
    private readonly projectName: (project: BoardProjectId) => Promise<string> = async project => project,
  ) {}

  /**
   * The ONE standing topic of a project for the owner's approvals, made on first need and the same topic ever after (its key is the
   * project's id). A build with no topics, or a write that fails, answers `undefined`: the task then asks nothing and says why.
   */
  async standing(project: BoardProjectId): Promise<AskRef | undefined> {
    try {
      const name = await this.projectName(project).catch(() => project as string);
      const id = await this.asks.standingTopic?.({
        key: `board.approvals:${project}`,
        title: `Approvals · ${name}`.slice(0, 120),
        premise: `Where the board asks you to approve work on ${name} that was not started from a topic of its own.`,
      });
      return id === undefined ? undefined : { ferret: STANDING_TOPIC_FERRET, id };
    } catch {
      return undefined;
    }
  }

  async fieldsOf(topic: AskRef): Promise<TopicFields | undefined> {
    const id = AskIdSchema.safeParse(topic.id);
    if (!id.success) return undefined;
    try {
      const found = await this.asks.topicFields?.(id.data);
      return found === undefined ? undefined : { autonomy: found.autonomy, pinned: found.pinned };
    } catch {
      return undefined;
    }
  }
}
