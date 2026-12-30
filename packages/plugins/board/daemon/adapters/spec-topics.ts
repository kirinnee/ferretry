import { type AsksApiV2, AskIdSchema, clipText } from '@ferretry/core-asks/contract/v2';
import type { BoardProjectId } from '../../contract/index.ts';
import type { AskRef } from '../../contract/index.ts';
import type { SpecTopics, TopicFields } from '../lib/work/spec-service.ts';
import { STANDING_TOPIC_FERRET } from '../lib/work/topic-word-rule.ts';

/**
 * A topic's owner-written fields (his word on how it runs, and the suggestions he pinned), read from Asks, which owns the topic.
 * A read that fails, a topic that is gone or a build with no topics answers `undefined`: no word, no pins, which is the
 * direction that asks the owner (`autonomy` defaults to `ask`).
 */
/** The longest project name the topic's words carry: its title (`Approvals · …`) stays within what Asks allows for one line. */
const MAX_DISPLAY_NAME = 80;

/**
 * A project's name as the topic's words carry it: Projects accepts a name Asks refuses as a title (a line break inside it) or as a
 * premise (2,000 characters), and a refused topic strands every approval of the project. One line, no NUL or half character, bounded;
 * a name that is nothing after that is the project's id. The topic's KEY is always the id.
 */
const displayNameOf = (name: string, project: string): string => {
  const text = name
    .replaceAll('\u0000', '')
    .replace(/[\ud800-\udfff]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const line = clipText(text, MAX_DISPLAY_NAME).trim();
  return line === '' ? project : line;
};

export class AsksSpecTopics implements SpecTopics {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'topicFields' | 'readTopic' | 'standingTopic' | 'topicsOnFor' | 'topicEnd'>,
    private readonly projectName: (project: BoardProjectId) => Promise<string> = async project => project,
  ) {}

  /** With the Topics plugin off, Asks' view has no `standingTopic`. It comes and goes with the plugin, so it is looked at each time. */
  off(): boolean {
    return this.asks.standingTopic === undefined;
  }

  /**
   * The ONE standing topic of a project for the owner's approvals, made on first need and the same topic ever after (its key is the
   * project's id). With topics off, or when the write fails, it answers `undefined`.
   */
  async standing(project: BoardProjectId): Promise<AskRef | undefined> {
    try {
      const name = displayNameOf(await this.projectName(project).catch(() => project as string), project);
      const id = await this.asks.standingTopic?.({
        key: `board.approvals:${project}`,
        title: `Approvals · ${name}`,
        premise: `Where the board asks you to approve work on ${name} that was not started from a topic of its own.`,
      });
      return id === undefined ? undefined : { ferret: STANDING_TOPIC_FERRET, id };
    } catch {
      return undefined;
    }
  }

  /** Where a topic leads through joins: Asks' ONE function; an Asks that has none (an older build) joins nothing. */
  async endOf(topic: AskRef): Promise<AskRef> {
    const id = AskIdSchema.safeParse(topic.id);
    if (!id.success) return topic;
    const end = await this.asks.topicEnd?.(id.data);
    return end === undefined || end === topic.id ? topic : { ...topic, id: end };
  }

  async saidOn(topic: AskRef): Promise<TopicFields['autonomy']> {
    const id = AskIdSchema.safeParse(topic.id);
    return id.success ? (await this.asks.readTopic?.(id.data))?.topic.autonomy : undefined;
  }

  async fieldsOf(topic: AskRef, ferrets?: readonly string[]): Promise<TopicFields | undefined> {
    const id = AskIdSchema.safeParse(topic.id);
    if (!id.success) return undefined;
    try {
      const found = await this.asks.topicFields?.(id.data);
      if (found === undefined) return undefined;
      // The ferret that sends the plan has Topics off (or it cannot be read): the stored word reads as "ask", as with the plugin off.
      let shut = false;
      for (const ferret of ferrets ?? [])
        if (!((await this.asks.topicsOnFor?.(ferret).catch(() => false)) ?? true)) shut = true;
      return {
        title: found.title,
        autonomy: shut && found.autonomy === 'own' ? 'ask' : found.autonomy,
        pinned: found.pinned,
      };
    } catch {
      return undefined;
    }
  }
}
