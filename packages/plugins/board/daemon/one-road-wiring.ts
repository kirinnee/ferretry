/** How the one road (`lib/work/one-road.ts`) meets the board's ports: ONE of it, made once, for everything the Board has to say about a ferret's work. */
import { createHash } from 'node:crypto';
import { type FerretsApi, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { TaskId } from '../contract/index.ts';
import type { LeadsAbove } from './adapters/asks.ts';
import { stoppedLead } from './adapters/stopped-lead.ts';
import type { StoryLines } from './adapters/store/story-lines.ts';
import { type AlertAbout, type HelperDirectory, nudgeTarget } from './lib/board/index.ts';
import { oneRoad, type RoadPorts, type RoadWord, toldLineOf } from './lib/work/one-road.ts';

export interface RoadNeeds {
  readonly ferrets: Pick<FerretsApi, 'list' | 'get' | 'causes' | 'rosterComplete'>;
  readonly helpers: HelperDirectory;
  readonly above: LeadsAbove;
  readonly story: Pick<StoryLines, 'at' | 'has'>;
  /** A line into the story as the daemon, once per request. */
  readonly note: (task: TaskId, text: string, requestId: string) => Promise<void>;
  /** The Board's own sending: with `start` it starts a ferret that ended by itself, once for these words. */
  readonly send: (ferret: string, text: string, key: string, about: AlertAbout) => Promise<'stopped' | undefined>;
  /** Who would not hear a word now (`ConversationMessages.deaf`). */
  readonly deaf: (ferret: string) => Promise<string | undefined>;
  readonly nowMs: () => number;
  readonly warn: (message: string) => void;
}

export interface Road {
  /** One look for everything a caller has to say; what goes to one ferret is one message. */
  readonly look: ReturnType<typeof oneRoad>;
  /** Whether somebody was told this before the program ended, so that the road goes on after a start. */
  readonly begun: (word: Pick<RoadWord, 'task' | 'what' | 'since'>) => Promise<boolean>;
}

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24);

export const roadWiring = (needs: RoadNeeds): Road => {
  const recordOf = async (ferret: string) => {
    const id = FerretIdSchema.safeParse(ferret);
    return id.success ? await needs.ferrets.get(id.data) : undefined;
  };
  const ports: RoadPorts = {
    hears: async ferret => await nudgeTarget(needs.helpers, ferret),
    above: async ferret => {
      // Before all ferrets are read a missing lead only looks as if there were none, and the owner would be asked too early.
      if ((await needs.ferrets.rosterComplete?.()) === false) throw new Error('not all ferrets could be read yet');
      return await needs.above(ferret);
    },
    nameOf: async ferret => (await recordOf(ferret))?.name ?? ferret,
    // One of which there is no record cannot be sent to at all, and the sending says nothing of it.
    deaf: async ferret => {
      const lead = await stoppedLead(needs.ferrets, ferret);
      return lead !== 'running' && (lead.ended === 'gone' || (await needs.deaf(ferret)) !== undefined);
    },
    notedAt: async (task, text, since) => await needs.story.at(task, text, since),
    // The words are part of the key: a ferret that has another name since is a line of its own and no refusal.
    note: async (task, text, key) => await needs.note(task, text, `board.${key}.${digestOf(text)}`),
    readAt: async (ferret, at) => {
      const record = await recordOf(ferret);
      if (record === undefined) return at;
      const changed = Date.parse(record.stateAt);
      return record.state === 'working' && changed < at ? undefined : Math.max(at, changed);
    },
    tell: async (ferret, text, key, task) => await needs.send(ferret, text, key, { task, start: true }),
    now: needs.nowMs,
    warn: needs.warn,
  };
  return {
    look: oneRoad(ports),
    begun: async ({ task, what, since }) => await needs.story.has(task, toldLineOf(what), since),
  };
};
