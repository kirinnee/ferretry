import { type CallContext, defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { TaskRef } from './snapshot/board-refs.ts';

/**
 * The agenda's lineage and card context (docs/agenda.md § Sub-ferret agenda, § One ask per thing): what Asks cannot
 * know itself because another subsystem owns it. Ferrets knows who started whom; Board knows a session's focus card.
 * Asks reads both lazily at each call.
 *
 * SECURITY PATH: lineage decides whether a sub-ferret's `fy agenda add` is refused, so each key has one named taker
 * (`takers`), and an answer that cannot be had reads as the SAFE side (an unknown ferret is refused, an unreadable
 * lineage is refused).
 */

/** What the home rule reads of one session: its configuration document (the shape `AgendaHomes` reads). */
export interface AgendaContextSession {
  readonly id: string;
  readonly parent?: string;
  readonly origin?: 'human' | 'session' | 'warden';
  readonly mode: string;
  readonly projectId?: string;
  /** `config.updatedAt`: the recency the owner's latest interactive session is picked by. */
  readonly updatedAt: string;
  /** It works on its own (`auto`) and an agent or the daemon started it, never a person. A record that does not say who started it is not one. */
  readonly background?: boolean;
  /** Whether the session still runs. Unknown reads as live. */
  readonly live?: boolean;
  /**
   * The session has ENDED FOR GOOD: it left the live set and is read from the archive, stopped. Only that says so: a ferret that is asleep,
   * restarting, moving or cannot be read is living. Absent reads as living.
   */
  readonly ended?: true;
  /** Since when it is stopped, from its record (a start takes it away, the next stop writes a new one). Absent while it runs, sleeps or restarts. */
  readonly stoppedAt?: string;
}

/** Ferrets' half (key `ferrets`): which sessions exist and who started whom. */
export interface AgendaFerretsContext {
  /** Whether the ferret exists. */
  has(ferret: string): Promise<boolean>;
  /** The ferret that started this one (`parent`); `undefined` for a lead or an unknown ferret. */
  leadOf(ferret: string): Promise<string | undefined>;
  /** What `fy send` takes to reach a ferret: its callsign when it has one, else its id. */
  addressOf(ferret: string): Promise<string>;
  /** One ferret's configuration as the home rule reads it; `undefined` for one that cannot be read. */
  get(ferret: string): Promise<AgendaContextSession | undefined>;
  /** Every ferret id. */
  all(): Promise<readonly string[]>;
  /**
   * The ferret in whose terminal, job or command this call was typed, where no ferret is behind the call itself; `undefined` for a person. It rejects
   * where nobody can say: nothing is written then.
   */
  typedIn?(call: CallContext): Promise<string | undefined>;
}

/** Board's half (key `board`): a ferret's focus card, and the ferrets of a task. */
export interface AgendaBoardContext {
  /** The card the ferret works on (`config.focusTask`); `null` for none. */
  focusOf(ferret: string): Promise<TaskRef | null>;
  /** The ferrets of a task: the one that holds it and the one that works on it. What is asked about the task shows in their chats. */
  ferretsOf?(task: string): Promise<readonly string[]>;
  /** The tasks a ferret holds or works on (none that is archived). What the owner is asked about them is what the ferret is told. */
  tasksOf?(ferret: string): Promise<readonly string[]>;
  /**
   * The project a ferret works in, worked out from the folder its record names and from the ferret that started it. The Board's id for work
   * outside every project is no project: whoever reads this turns it into none.
   */
  projectOf?(ferret: string): Promise<string>;
}

export interface AgendaContextSources {
  readonly ferrets: AgendaFerretsContext;
  readonly board: AgendaBoardContext;
}

/** The two keys `agenda.context` is provided under. */
export const AGENDA_CONTEXT_KEYS = ['ferrets', 'board'] as const;

export const AgendaContext = defineHook('agenda.context', {
  mode: 'provide',
  key: z.enum(AGENDA_CONTEXT_KEYS),
  value: z.custom<AgendaFerretsContext | AgendaBoardContext>(),
  takers: ['ferrets', 'board'],
});

/**
 * What still runs on a topic, asked of the plugins that own the running things (the Work model: a topic is archived only "if no
 * task or watch still runs on it"). Asks cannot know either itself, so each owner provides ONE source under its own key and Asks
 * reads both afresh at each pruning decision:
 *
 * - `loops`: the tasks whose watch is still ACTIVE (a watch is one row per card id; the card may have left every open lane).
 * - `board`: counts what runs on a topic: the open tasks whose EFFECTIVE topic it is (a child holds its top task's topic, whichever
 *   ferret wrote it), PLUS every task of that topic's tree whose id Asks names in `watches` (the active watches), whatever lane the
 *   card is in now: a watch keeps probing on a card that was closed.
 *
 * SAFE SIDE: a `board` or `loops` that cannot answer keeps the topic.
 */
export interface TopicActivitySource {
  /**
   * How many things of this owner's still run on the topic. Ask ids are unique on a machine, so the id alone names the topic
   * (no ferret: whoever wrote the topic, a task may name it under another ferret's key). `watches` are the ids of the tasks with an
   * active watch: each one that is in the topic's tree counts, open lane or not.
   */
  runningOn(topic: string, watches?: readonly string[]): Promise<number>;
}

/** Loops' half (key `loops`): which tasks have a watch that still runs. */
export interface WatchActivitySource {
  /** The ids of the tasks whose watch is active (never more than the machine's cap of watches). */
  active(): Promise<readonly string[]>;
}

export const TOPIC_ACTIVITY_KEYS = ['board', 'loops'] as const;

export const TopicActivity = defineHook('topic.activity', {
  mode: 'provide',
  key: z.enum(TOPIC_ACTIVITY_KEYS),
  value: z.custom<TopicActivitySource | WatchActivitySource>(),
  takers: ['board', 'loops'],
});

/**
 * Whether the Topics plugin is on. It takes this hook while it runs and gives nothing to look at; Asks asks at EACH call and, while no
 * one answers, reads no topic permission: a stored `own` then counts as `ask` (a merge or a plan is asked about, never let through),
 * and the owner's autonomy answer is not applied. The rows stay as they were; on again, they are all there.
 */
export interface TopicsLiveSource {
  readonly live: true;
}

/**
 * Whether agenda mode is on for ONE ferret, asked of the Agenda plugin at each raise of a ferret. Off: that ferret's new item is refused and
 * it says it in its chat. While no one answers (the plugin is off) nothing is refused.
 */
export interface AgendaModesSource {
  on(ferret: string): Promise<boolean>;
}

export const AgendaModes = defineHook('agenda.modes', {
  mode: 'provide',
  key: z.literal('agenda'),
  value: z.custom<AgendaModesSource>(),
  takers: ['agenda'],
});

/**
 * Whether topics are on for ONE ferret, asked of the Topics plugin at each topic a ferret makes. Off: its new topic is refused (also `newTopic` inside an
 * item) and it says it in its chat. While no one answers (the plugin is off) nothing is refused.
 */
export interface TopicsModesSource {
  on(ferret: string): Promise<boolean>;
}

export const TopicsModes = defineHook('topics.modes', {
  mode: 'provide',
  key: z.literal('topics'),
  value: z.custom<TopicsModesSource>(),
  takers: ['topics'],
});

export const TopicsLive = defineHook('topics.live', {
  mode: 'provide',
  key: z.literal('topics'),
  value: z.custom<TopicsLiveSource>(),
  takers: ['topics'],
});
