/** Small builders for scheduler tests: a card in one line, a graph in a few. */
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import {
  type Capacity,
  type ScheduleInput,
  type SchedulerBlock,
  type SchedulerCard,
} from '../../../daemon/lib/work/index.ts';

export const NOW: Instant = instantFromEpochMs(Date.UTC(2026, 11, 16, 12, 0, 0));
export const at = (hoursFromNow: number): Instant => instantFromEpochMs(Date.parse(NOW) + hoursFromNow * 3_600_000);

/** `age` is how many hours before NOW the card was created: a larger age is older. */
export function card(id: string, over: Partial<Omit<SchedulerCard, 'id'>> & { age?: number } = {}): SchedulerCard {
  const { age = 0, ...rest } = over;
  return {
    id,
    parent: null,
    project: 'p',
    priority: null,
    emergency: false,
    state: 'ready',
    leaf: true,
    deadline: null,
    blocks: [],
    createdAt: at(-age),
    ...rest,
  };
}

export const waitsOn = (on: string, kind = 'build-after', open = true): SchedulerBlock => ({
  kind,
  on,
  freedBy: 'built',
  open,
});

export const decision = (on: string | null = null, kind = 'decision'): SchedulerBlock => ({
  kind,
  on,
  freedBy: 'owner-decision',
  open: true,
});

export const cap = (maxRunning: number, rest: Partial<Capacity> = {}): Capacity => ({ maxRunning, ...rest });

export function input(cards: SchedulerCard[], over: Partial<ScheduleInput> = {}): ScheduleInput {
  return { cards, projects: { p: cap(10) }, machine: cap(10), running: [], ...over };
}
