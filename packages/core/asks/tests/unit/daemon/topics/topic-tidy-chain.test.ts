/**
 * A CHAIN OF JOINS, what the machine says of the first topic at each moment: T9 into T4 (why 1), then T4 into T2 (why 2). The line of T9 stays T9's own
 * (who, why, into which) while the topic read leads to the END of the chain, and it stays so after the second join is taken back.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 27, 9, 0, 0) + tick * 1000).toISOString() };
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async () => false,
    isLeadOf: async (lead: string, ferret: string) => lead === 'lead-up' && ferret.startsWith('ferret-'),
    nameOf: async (ferret: string) => `Name-${ferret}`,
    projectOf: async () => 'garden',
    tell: async () => undefined,
  });
});
afterAll(async () => await rig.dispose());

const meta = (by: string) => ({ requestId: crypto.randomUUID(), by });
const made = async (title: string): Promise<AskId> => {
  tick += 1;
  return (
    await topics.createTopic(
      'asks',
      { topic: { title: `${title} ${crypto.randomUUID().slice(0, 8)}`, premise: 'About it', tabs: [] } },
      meta('ferret-a'),
      undefined,
      { near: false },
    )
  ).id;
};
const number = (id: AskId): number => Number(id.slice(1));
const lineOf = async (id: AskId) => (await topics.tidyLines({ ask: number(id) })).lines[0];
const reachOf = async (id: AskId) => (await topics.readTopic(id, { existing: false }))?.joinedInto;

describe('a chain of joins', () => {
  test('the line of the first topic is its own join all the way, and the read leads to the end', async () => {
    const nine = await made('Nine');
    const four = await made('Four');
    const two = await made('Two');

    tick += 1;
    await topics.joinTopics('lead-up', four, { from: [nine], why: 'WHY ONE' });
    const first = await lineOf(nine);
    expect([first?.kind, first?.into, first?.why, first?.byName]).toEqual(['joined', four, 'WHY ONE', 'Name-lead-up']);
    expect(await reachOf(nine)).toBe(four);

    tick += 1;
    await topics.joinTopics('lead-up', two, { from: [four], why: 'WHY TWO' });
    const second = await lineOf(nine);
    // Printed for the reader of a failure: what the machine says of T9 at the third moment.
    const said = JSON.stringify(second);
    expect([second?.kind, second?.into, second?.why], said).toEqual(['joined', four, 'WHY ONE']);
    expect(await reachOf(nine)).toBe(two);
    expect((await lineOf(four))?.why).toBe('WHY TWO');

    tick += 1;
    await topics.unjoinTopic('lead-up', four);
    expect((await lineOf(nine))?.why).toBe('WHY ONE');
    expect(await reachOf(nine)).toBe(four);
  });
});
